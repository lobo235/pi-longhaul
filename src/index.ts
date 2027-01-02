/**
 * Longhaul, the State compactor (ADR 0001; CONTEXT.md *State compactor*).
 *
 * Carries a Session state across compactions instead of a rewritten summary. This file is wiring
 * only: hooks, tool registration, notices. The pass itself is pass.ts; the store is store/; the
 * narrative call is narrative/; the tools are remember-tool.ts and recall-tool.ts.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";
import { getAgentDir, SettingsManager, VERSION as PI_VERSION, type ContextEvent, type ExtensionAPI, type ExtensionContext, type SessionBeforeCompactEvent, type SessionCompactEvent, type SessionCompactFailedEvent } from "@earendil-works/pi-coding-agent";

import { buildSpanRecord } from "./cold.ts";
import { compactionLineFor, LINE_ENTRY_TYPE, renderCompactionLine } from "./compaction-line.ts";
import { appendJsonl, defaultLogPath, privateLogDir, resolveLogPath } from "./log.ts";
import { registryCall } from "./narrative/call.ts";
import { homeDirectory } from "./narrative/route-config.ts";
import { withSummarizerHeaders } from "./narrative/summarizer-headers.ts";
import { createRouteHealth, type RouteHealthState } from "./narrative/route-health.ts";
import { resolveStateConfig, warmModeNotice, type StateConfig } from "./config.ts";
import { readConfigFile, runStatePass, type PassDeps, type PendingSpan } from "./pass.ts";
import { piVersionStatus, readPiCompat, unverifiedPiVersionNotice } from "./pi-compat.ts";
import { api, createWarner } from "./pi-guard.ts";
import { isNearLimit, PrepareAhead, type Ready } from "./prepare-ahead.ts";
import { registerRecallTool } from "./recall-tool.ts";
import { registerRememberTool } from "./remember-tool.ts";
import { registerConfigureCommand, unconfiguredNotice } from "./configure-command.ts";
import { registerReportCommand } from "./report-command.ts";
import { selectCompactor, STATE_LOADED_ENV, stateLoadedMarker, stateStandsDown } from "./select.ts";
import { sessionFields, tryRead, type SessionFields } from "./session.ts";
import { logOptionsOf, logSafeError } from "./log-safe.ts";
import { stripKeptWindowContext, type KeptWindowThinking } from "./kept-window.ts";
import { foreignCompactionNotice, localOnlyRootsNotice, smallWindowNotice } from "./notices.ts";
import { requestRunningTasks } from "./tasks.ts";
import { EVENT_ENTRY_TYPE, SPAN_ENTRY_TYPE, STATE_FORMAT } from "./store/events.ts";
import { answersFromDetails, answerEvents, ASK_TOOL } from "./operator-answers.ts";
import { messagesInContext } from "./tool-context.ts";
import { spanCredentials } from "./span-credentials.ts";
import { project } from "./store/project.ts";
import { buildToolContext } from "./tool-context.ts";

/** One compaction Longhaul's hook took, read back once by session_compact or session_compact_failed. */
interface InFlight {
  /** When it reached the hook: the Compaction line's duration. */
  started: number;
  /** The pass's span record, appended once pi has written the compaction entry. */
  pending?: PendingSpan;
  notice?: string;
  /** Set when the pass failed and said so: pi's summarizer then made it, and the warning already ran. */
  fallback?: { errorClass: string; error: string };
}

type Notify = { ui: { notify?: (text: string, level?: "info" | "warning" | "error") => void } };

/** What the hooks share for the life of the extension. */
interface Runtime {
  pi: ExtensionAPI;
  /** Warnings said once per session; session_start clears them. */
  warned: Set<string>;
  routeHealth: RouteHealthState;
  ahead: PrepareAhead;
  inFlight?: InFlight;
  /** longhaul.json's keptWindowThinking, read at session start and at every compaction (the kept window only changes at one). */
  keptWindowThinking?: KeptWindowThinking;
  /** The last kept-window cutoff logged, so the log gets one record per cutoff. */
  announcedCutoff?: number;
  piVersionNotice?: string;
}

const PREPARED_TASKS_TIMEOUT_MS = 200;

const logPath = () => resolveLogPath(process.env.PI_COMPACT_STATE_DEBUG, defaultLogPath());
const standsDown = () => stateStandsDown(selectCompactor(process.env));

/** A notice that can never affect the session it is shown in. */
function notifySafely(ctx: Notify, text: string, level: "info" | "warning"): void {
  try {
    ctx.ui.notify?.(text, level);
  } catch {
    // a failed notice must never affect the session
  }
}

function warnOnce(rt: Runtime, ctx: Notify, key: string, text: string | undefined): void {
  if (!text || rt.warned.has(key)) return;
  rt.warned.add(key);
  notifySafely(ctx, text, "warning");
}

// Keyed by the text, so an entry added mid-session is named at the next compaction, and each wording once.
function warnUnusableRoots(rt: Runtime, ctx: Notify, config: StateConfig): void {
  const notice = localOnlyRootsNotice(config.localOnlyRoots, homeDirectory());
  warnOnce(rt, ctx, `local-only-roots:${notice}`, notice);
}

/** `piVersion` is for tests: pi passes only `pi`, and the running pi is the one Longhaul is checked against. */
/** Warnings raised before a session context exists to notify through; flushed by onSessionStart. */
const pendingWarnings: Array<[string, "info" | "warning" | "error"]> = [];

export default function compactionStateExtension(pi: ExtensionAPI, options?: { piVersion?: string } | null) {
  const piVersion = options?.piVersion ?? PI_VERSION;
  // The marker a compactor that defers to Longhaul reads (select.ts): set at LOAD, which is earlier
  // than session_start and strictly safer -- no compaction can precede the load, and a
  // factory re-invoked per session sets it again harmlessly. The value is this process's pid, so a
  // child pi that inherits the variable without loading this extension does not count it.
  process.env[STATE_LOADED_ENV] = stateLoadedMarker();
  const piCompat = readPiCompat();
  const piStatus = piVersionStatus(piVersion, piCompat);
  const loadDefaultLog = defaultLogPath();
  const loadLogPath = resolveLogPath(process.env.PI_COMPACT_STATE_DEBUG, loadDefaultLog);
  // The default directory is the extension's own, so it is tightened; a path the user chose keeps its mode.
  if (loadLogPath === loadDefaultLog) privateLogDir(path.dirname(loadDefaultLog));
  if (loadLogPath) appendJsonl(loadLogPath, { event: "extension-loaded", piVersion, piVersionVerified: piStatus === "exact" ? true : piStatus === "line" ? "line" : false });
  registerReportCommand(pi, piStatus);
  registerConfigureCommand(pi);
  // Load-time registrations are feature-detected: a pi that moved one of these would otherwise abort the whole
  // extension before any handler could speak (ADR 0009). A missing registrar is announced once and skipped.
  const guard = createWarner((message, level) => pendingWarnings.push([message, level ?? "warning"]));
  const register = (name: "registerEntryRenderer" | "registerTool", registrar: unknown, ...args: unknown[]): void => {
    if (typeof registrar === "function") {
      (registrar as (...a: unknown[]) => void).apply(pi, args);
      return;
    }
    api(guard, `pi.${name}`, undefined as unknown, undefined);
  };
  register("registerEntryRenderer", pi.registerEntryRenderer, LINE_ENTRY_TYPE, renderCompactionLine);

  const rt: Runtime = { pi, warned: new Set(), routeHealth: createRouteHealth(), ahead: new PrepareAhead(), piVersionNotice: unverifiedPiVersionNotice(piVersion, piCompat) ?? undefined };
  pi.on("session_start", async (event, ctx) => onSessionStart(rt, event.reason, ctx));
  pi.on("context", async (event, ctx) => keptWindowContext(rt, event, ctx));
  pi.on("model_select", async (event, ctx) => {
    rt.ahead.discard();
    if (!standsDown()) warnOnce(rt, ctx, "small-window", smallWindowNotice(event.model));
  });
  pi.on("turn_end", async (_event, ctx) => prepareAhead(rt, ctx));
  pi.on("session_tree", async () => void rt.ahead.discard());
  pi.on("session_shutdown", async () => void rt.ahead.discard());

  // An answered `ask_user_question` is the operator's own decision at a fork in the road, and it reaches the transcript
  // as a TOOL RESULT: pi's own compaction would keep it only as the summarizer's discretion, and a quote of it can never
  // be a rule (intent.ts). Record each answer as a decision the moment it lands, through the store's own gate
  // (operator-answers.ts). Never throws: a capture that fails must not cost the tool its result.
  pi.on("tool_result", async (event, ctx) => {
    if (event.toolName !== ASK_TOOL || event.isError || standsDown()) return undefined;
    try {
      captureAnswers(rt, event.details, ctx);
    } catch (error) {
      const log = logPath();
      if (log) appendJsonl(log, { ...sessionFields(ctx), event: "answer-capture-failed", ...logSafeError(error, logOptionsOf(process.env)) });
    }
    return undefined;
  });

  // Registered in every session (not only a state-selected one): a stood-down session can still
  // remember, and its writes ride the branch until the next state pass folds them in.
  if (typeof (pi as unknown as { registerTool?: unknown }).registerTool === "function") {
    registerRememberTool(pi);
    registerRecallTool(pi);
  } else {
    api(guard, "pi.registerTool", undefined as unknown, undefined);
  }

  pi.on("session_before_compact", async (event, ctx) => beforeCompact(rt, event, ctx));
  pi.on("session_compact", async (event, ctx) => afterCompact(rt, event, ctx));
  pi.on("session_compact_failed", async (event, ctx) => compactFailed(rt, event, ctx));
}

/**
 * Record every answered question of one `ask_user_question` result as a decision (operator-answers.ts). The tool result
 * is not on the branch yet -- pi runs the `tool_result` hook before appending it -- so the answers are read from the
 * event's own `details`, and their `q<n>` ordinals are assigned later, when the index reads the branch.
 */
function captureAnswers(rt: Runtime, details: unknown, ctx: ExtensionContext): void {
  const answers = answersFromDetails(details);
  if (answers.length === 0) return;
  const config = resolveStateConfig(readConfigFile);
  const context = buildToolContext(ctx.sessionManager.getBranch());
  const credentials = spanCredentials(messagesInContext(ctx.sessionManager.getBranch()));
  const events = answerEvents(answers, { state: project(context.log, config.caps), resolver: context.index, caps: config.caps, span: context.log.openSpan, at: new Date().toISOString(), credentials });
  for (const event of events) rt.pi.appendEntry(EVENT_ENTRY_TYPE, { ...event, stateFormat: STATE_FORMAT });
}

function onSessionStart(rt: Runtime, reason: string, ctx: ExtensionContext): void {
  rt.warned.clear();
  rt.ahead.discard();
  rt.announcedCutoff = undefined;
  process.env[STATE_LOADED_ENV] = stateLoadedMarker();
  // The notice is about compactions Longhaul makes, so a session that opted out of them is not told.
  if (standsDown()) return;
  // Anything the load found missing (a moved registrar, an absent pi internal) is said once, here, where there is a
  // context to say it through. They are the same warnings the version notice is: pi moved, this degraded, it still runs.
  for (const [message, level] of pendingWarnings.splice(0)) ctx.ui.notify?.(message, level);
  if (rt.piVersionNotice) ctx.ui.notify?.(rt.piVersionNotice, "warning");
  const config = resolveStateConfig(readConfigFile);
  rt.keptWindowThinking = config.keptWindowThinking;
  const warmNotice = warmModeNotice(config);
  if (warmNotice) ctx.ui.notify?.(warmNotice, "warning");
  warnUnusableRoots(rt, ctx, config);
  warnOnce(rt, ctx, "small-window", smallWindowNotice(ctx.model));
  const unconfigured = reason === "startup" && ctx.mode === "tui" ? unconfiguredNotice() : undefined;
  if (unconfigured) notifySafely(ctx, unconfigured, "info");
}

// Kept-window strip (kept-window.ts): the same messages lose their thinking on every request until the next
// compaction, so the prefix stays stable. Never throws; undefined leaves pi's own array.
function keptWindowContext(rt: Runtime, event: ContextEvent, ctx: ExtensionContext) {
  if (standsDown()) return undefined;
  const outcome = stripKeptWindowContext(event, tryRead(() => ctx.model, undefined), rt.keptWindowThinking);
  if (!outcome) return undefined;
  const log = logPath();
  if (outcome.cutoff !== rt.announcedCutoff) {
    rt.announcedCutoff = outcome.cutoff;
    if (log) appendJsonl(log, { ...sessionFields(ctx), event: "kept-window-strip", cutoff: outcome.cutoff, strippedBlocks: outcome.strippedBlocks, strippedChars: outcome.strippedChars, contextMessages: event.messages.length });
  }
  return outcome.result;
}

function passDepsOf(rt: Runtime, ctx: ExtensionContext, configText: string | undefined, config: StateConfig, tasksTimeoutMs?: number): PassDeps {
  const { sessionId } = sessionFields(ctx);
  return { readConfig: () => configText, exec: (c, a, o) => rt.pi.exec(c, a, o), call: registryCall(ctx.modelRegistry, (o, m) => withSummarizerHeaders(o, config.summarizerHeaders, { provider: m.provider, sessionId })), find: (provider, id) => ctx.modelRegistry.find(provider, id), routeHealth: rt.routeHealth, now: () => new Date(), runningTasks: () => requestRunningTasks(rt.pi.events, { requestId: `compaction-state-${randomUUID()}`, ...(tasksTimeoutMs === undefined ? {} : { timeoutMs: tasksTimeoutMs }) }) };
}

/** Near pi's limit, asks the summarizer in the background (prepare-ahead.ts). Never throws, and never waits. */
function prepareAhead(rt: Runtime, ctx: ExtensionContext): void {
  if (rt.ahead.active || standsDown()) return;
  const log = logPath();
  const fields = sessionFields(ctx);
  const failed = (error: unknown) => { if (log) appendJsonl(log, { ...fields, event: "prepare-ahead-failed", ...logSafeError(error, logOptionsOf(process.env)) }); };
  try {
    const usage = ctx.getContextUsage();
    if (!usage?.tokens || !usage.contextWindow) return;
    const configText = readConfigFile();
    const config = resolveStateConfig(() => configText);
    if (!config.prepareAhead || config.narrativeMode !== "single") return;
    const settings = SettingsManager.create(ctx.cwd, getAgentDir(), { projectTrusted: ctx.isProjectTrusted() }).getCompactionSettings(ctx.model);
    if (!isNearLimit(usage.tokens, usage.contextWindow, settings)) return;
    const deps = passDepsOf(rt, ctx, configText, config);
    const { model, cwd } = ctx;
    rt.ahead.start({ contextWindow: usage.contextWindow, branch: ctx.sessionManager.getBranch(), settings, tokens: usage.tokens, model, pass: async ({ preparation, branchEntries, signal, record }) => {
      const started = performance.now();
      const passed = await runStatePass({ preparation, branchEntries, reason: "threshold", signal, sessionModel: model, cwd, env: process.env }, { ...deps, call: record(deps.call) }).catch((error) => void (signal.aborted || failed(error)));
      // A call that was stopped can come back as half an answer: that is no failure to report.
      if (!passed || signal.aborted) return false;
      rt.routeHealth = passed.routeHealth;
      const { outcome } = passed;
      if (log) appendJsonl(log, { ...fields, event: "prepared-ahead", tokensBefore: preparation.tokensBefore, outcome: outcome.kind, ...(outcome.reason ? { reason: outcome.reason } : {}), verdicts: outcome.calls.map((call) => call.verdict), calls: outcome.usage.calls, usage: outcome.usage, durationMs: Math.round(performance.now() - started) });
      return outcome.kind === "diff" && outcome.missingChunks.length === 0;
    } });
  } catch (error) {
    failed(error);
  }
}

async function beforeCompact(rt: Runtime, event: SessionBeforeCompactEvent, ctx: ExtensionContext) {
  rt.inFlight = undefined;
  const selection = selectCompactor(process.env);
  if (stateStandsDown(selection)) return undefined;
  const flight: InFlight = { started: performance.now() };
  rt.inFlight = flight;
  // One read per compaction: the headers below and the pass see the same file even if it is edited meanwhile.
  const configText = readConfigFile();
  const config = resolveStateConfig(() => configText);
  rt.keptWindowThinking = config.keptWindowThinking;
  warnUnusableRoots(rt, ctx, config);
  const fields = sessionFields(ctx);
  const log = logPath();
  try {
    const ahead = await rt.ahead.take(event, ctx.model);
    const ready: Ready | undefined = typeof ahead === "object" ? ahead : undefined;
    // With an answer at hand, nothing else may hold the compaction up: a background-task service that runs answers at once.
    const deps = passDepsOf(rt, ctx, configText, config, ready ? PREPARED_TASKS_TIMEOUT_MS : undefined);
    const result = await runStatePass(
      { preparation: ready?.preparation ?? event.preparation, branchEntries: event.branchEntries, customInstructions: event.customInstructions, reason: event.reason, signal: event.signal, sessionModel: ctx.model, cwd: ctx.cwd, env: process.env },
      ready ? { ...deps, call: ready.call(deps.call) } : deps,
    );
    rt.routeHealth = result.routeHealth;
    flight.pending = result.pending;
    flight.notice = result.notice;
    const preparedAhead = ready ? { used: true, waitedMs: Math.round(ready.waitedMs), ageMs: Math.round(ready.ageMs) } : { used: false, reason: ahead };
    if (log) appendJsonl(log, { ...fields, ...result.log, ...(ahead ? { preparedAhead } : {}) });
    return { compaction: result.compaction };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const logged = logSafeError(error, logOptionsOf(process.env));
    if (event.signal.aborted) {
      rt.inFlight = undefined;
      if (log) appendJsonl(log, { ...fields, event: "aborted", reason: event.reason, ...logged });
      return undefined;
    }
    flight.fallback = { errorClass: logged.errorClass, error: logged.error };
    if (log) appendJsonl(log, { ...fields, event: "fallback", reason: event.reason, ...logged });
    notifySafely(ctx, `longhaul: the compaction failed (${message}); pi's own compaction was used instead`, "warning");
    return undefined;
  }
}

async function afterCompact(rt: Runtime, event: SessionCompactEvent, ctx: ExtensionContext) {
  rt.ahead.discard();
  const fields = sessionFields(ctx);
  const log = logPath();
  const flight = rt.inFlight;
  rt.inFlight = undefined;
  const record = flight?.pending;
  if (event.fromExtension && record) {
    try {
      rt.pi.appendEntry(SPAN_ENTRY_TYPE, buildSpanRecord({ span: record.span, compactionEntryId: event.compactionEntry.id, events: record.events, ledger: record.ledger, snapshot: record.snapshot, usage: record.usage, caps: record.caps }));
    } catch (error) {
      if (log) appendJsonl(log, { ...fields, event: "span-record-failed", span: record.span, ...logSafeError(error, logOptionsOf(process.env)) });
    }
  }
  if (flight) appendCompactionLine(rt.pi, event, flight, fields, log);
  if (log) appendJsonl(log, { ...fields, event: "compacted", fromExtension: event.fromExtension, reason: event.reason, span: record?.span, summaryChars: event.compactionEntry.summary.length, tokensBefore: event.compactionEntry.tokensBefore });
  if (!flight?.fallback && !standsDown()) warnOnce(rt, ctx, "foreign-compaction", foreignCompactionNotice(event.compactionEntry.details, event.fromExtension));
  if (flight?.notice && event.fromExtension) notifySafely(ctx, flight.notice, "info");
}

// The Compaction line (compaction-line.ts) for this compaction, if it was Longhaul's or its fallback. Never throws.
function appendCompactionLine(pi: ExtensionAPI, event: SessionCompactEvent, flight: InFlight, fields: SessionFields, log: string | undefined): void {
  const record = flight.pending;
  const line = compactionLineFor({ durationMs: performance.now() - flight.started, tokensBefore: event.compactionEntry.tokensBefore, summaryChars: event.compactionEntry.summary.length,
    fromExtension: event.fromExtension, pass: record ? { span: record.span, usage: record.usage } : undefined, fallback: flight.fallback });
  if (!line) return;
  // pi emits compaction_end right after session_compact returns, and the TUI then clears the chat and draws its
  // compaction block last: appended now, the line would sit above that block. One turn later it lands under it.
  setImmediate(() => {
    try {
      pi.appendEntry(LINE_ENTRY_TYPE, line);
    } catch (error) {
      if (log) appendJsonl(log, { ...fields, event: "compaction-line-failed", ...logSafeError(error, logOptionsOf(process.env)) });
    }
  });
}

async function compactFailed(rt: Runtime, event: SessionCompactFailedEvent, ctx: ExtensionContext) {
  const log = logPath();
  if (log) appendJsonl(log, { ...sessionFields(ctx), event: "compact-failed", reason: event.reason, span: rt.inFlight?.pending?.span });
  rt.inFlight = undefined;
}
