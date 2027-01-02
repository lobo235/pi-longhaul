/**
 * The `remember` tool: one verified write into the Session state, sequential so two calls in one
 * turn never race the fold. Quotes only, resolved newest-first; the store's commitRemember is the
 * whole policy. Argument repair: a quote passed as `text` (or the reverse) is swapped with a Note,
 * because a model that got the field wrong got the intent right. A decision or dead end is the
 * model's own words, so one that carries a credential value (credential-scrub.ts, with the
 * credentials of the messages still in context, the kept window included) is refused, never stored (security.md T3).
 */
import { REMEMBER_TOOL } from "./tool-names.ts";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { readConfigFile, resolveStateConfig, type ReadFileFn, type StateConfig } from "./config.ts";
import type { MessageIndex } from "./intent.ts";
import { oneLine } from "./one-line.ts";
import { CREDENTIAL_RULE, scrubCredentials } from "./credential-scrub.ts";
import { spanCredentials } from "./span-credentials.ts";
import { askKept, asksForLesson, LESSON_CHANNEL, LESSON_ENTRY_TYPE, LESSON_TEXT_CHANNEL, lessonBodyOf, repeatOf, sentAsRule, sentFrom, lessonsWritten, lessonWriteOf, marksLesson, otherRepository, whereOf, type LessonEvent, type LessonRequest, type LessonTextQuery } from "./lessons.ts";
import { sessionFields } from "./session.ts";
import { commitRemember, type CommitOutcome } from "./store/commit.ts";
import { EVENT_ENTRY_TYPE, type PersistedEvent } from "./store/events.ts";
import { liftTarget, project } from "./store/project.ts";
import type { Proposal } from "./store/verify.ts";
import { buildToolContext, messagesInContext } from "./tool-context.ts";
import { formatRemember } from "./tool-text.ts";

export const REMEMBER_KINDS = ["correction", "lift", "decision", "dead-end", "done-when"] as const;
type RememberKind = (typeof REMEMBER_KINDS)[number];

export interface RememberParams { kind: RememberKind; quote?: string; text?: string; evidence?: string; target?: string }

const QUOTED: ReadonlySet<RememberKind> = new Set(["correction", "lift", "done-when"]);

export function proposalOf(params: RememberParams): { proposal: Proposal; note?: string } | { error: string } {
  if (!REMEMBER_KINDS.includes(params.kind)) return { error: `kind must be one of ${REMEMBER_KINDS.join(", ")}.` };
  const quote = params.quote?.trim() || undefined;
  const text = params.text?.trim() || undefined;
  if (QUOTED.has(params.kind)) {
    const words = quote ?? text;
    if (params.kind === "lift" && (!params.target || !words)) return { error: "lift needs `target` (a correction id such as R2) and `quote` (the user's withdrawing words)." };
    if (!words) return { error: `${params.kind} needs \`quote\`: the user's exact words.` };
    const note = quote ? undefined : `Note: quote taken from \`text\`; ${params.kind === "correction" ? "corrections quote the user" : `${params.kind} quotes the user`}, pass \`quote\`.`;
    if (params.kind === "lift") return { proposal: { kind: "lift", target: params.target!, text: words }, note };
    if (params.kind === "done-when") return { proposal: { kind: "done-when", text: words }, note };
    return { proposal: { kind: "correction", text: words }, note };
  }
  const words = text ?? quote;
  if (!words) return { error: `${params.kind} needs \`text\`: one sentence in your own words.` };
  const note = text ? undefined : `Note: text taken from \`quote\`; ${params.kind === "decision" ? "decisions" : "dead ends"} are your own words, pass \`text\`.`;
  if (params.kind === "decision") return { proposal: { kind: "decision", text: words, evidence: params.evidence }, note };
  return { proposal: { kind: "dead-end", text: words, evidence: params.evidence }, note };
}

/** Why a decision or dead end is refused, or undefined: the model's own words may not hold a credential the span showed or one shaped as one. */
function credentialRefusal(proposal: Proposal, branch: Parameters<typeof messagesInContext>[0]): string | undefined {
  if (proposal.kind !== "decision" && proposal.kind !== "dead-end") return undefined;
  if (scrubCredentials(proposal.text, spanCredentials(messagesInContext(branch))).redacted === 0) return undefined;
  return `the text carries a credential. ${CREDENTIAL_RULE}`;
}

const KINDS_TEXT = "correction: a standing rule the user gave, still binding after the current task (quote). lift: the user withdrew a correction (target + quote). decision / dead-end: your own one sentence (text, evidence). done-when: the user's acceptance words (quote).";
const QUOTE = Type.Optional(Type.String({ description: "The user's exact words, a substring of one user message (12+ chars). Example: \"never use mocks in these tests\"." }));
const TEXT = Type.Optional(Type.String({ description: "Your own sentence for a decision or dead end. Example: \"Copied the ledger modules instead of importing them across extensions\"." }));
const EVIDENCE = Type.Optional(Type.String({ description: "C<n>, E<n>, u<n>, \"last command\" or \"last error\"." }));

const PARAMETERS = Type.Object({
  kind: Type.Union(REMEMBER_KINDS.map((kind) => Type.Literal(kind)), { description: KINDS_TEXT }),
  quote: QUOTE,
  text: TEXT,
  evidence: EVIDENCE,
  target: Type.Optional(Type.String({ description: "For lift: the correction id, e.g. R2." })),
});

/** The schema with lessons on; with them off the model sees PARAMETERS, unchanged, so no cached prefix moves. */
const LESSON_PARAMETERS = Type.Object({
  kind: Type.Union([...REMEMBER_KINDS, "obsolete"].map((kind) => Type.Literal(kind)), { description: `${KINDS_TEXT} obsolete: a Lesson that no longer holds (target L<n> + evidence).` }),
  quote: QUOTE,
  text: TEXT,
  evidence: EVIDENCE,
  target: Type.Optional(Type.String({ description: "For lift: the correction id, e.g. R2, or a rule Lesson, e.g. L3. For obsolete: the Lesson id." })),
  lesson: Type.Optional(Type.Boolean({ description: "true: also keep this correction or dead end as a project Lesson, shown to every later session in this project." })),
  fix: Type.Optional(Type.String({ description: "For a dead-end Lesson: the C<n> of the command or tool call that worked instead." })),
  supersedes: Type.Optional(Type.String({ description: "The Lesson this one replaces, e.g. L3. Your quote becomes the whole rule: join (with …) any part of L3 that still holds." })),
});

const lessonGuideline = (perSession: number) =>
  `With \`lesson: true\` a correction or dead end is also kept as a project Lesson, shown to every later session in this project (at most ${perSession} new Lessons and ${perSession} changes to Lessons per session). Mark one only if a session here on a different task would act differently: a standing project rule (correction), or a tool or environment gotcha with its working alternative (dead-end: \`evidence\` the failing C<n> or E<n>, \`fix\` the C<n> that worked, which must work from inside the repository: no sudo, no install, no write outside it). A decision is never a Lesson, and neither are progress, results, hashes, a ruling for one task, an approval, a tool install (setup, done once), or a slip of your own (a pipe that hid an exit code, shell quoting). Good: "plain \`npm ci\` fails EUSAGE on this lock; \`npm ci --legacy-peer-deps\` works". Bad: "deployed v1.4 to staging". A Lesson stands on its own: its text names no other L<n>. When the user revises or replaces a rule a listed Lesson holds, record their new rule with \`supersedes: L<n>\`, and quote the whole rule that now binds: their new words, joined with … to what still holds from an earlier message; a Lesson that stopped holding: kind obsolete, target L<n>, evidence C<n>/E<n>; a rule Lesson the user withdrew: kind lift, target L<n>, quote.`;

type RememberDeps = { readConfig: ReadFileFn; now: () => Date };

export function registerRememberTool(pi: ExtensionAPI, deps: RememberDeps = { readConfig: readConfigFile, now: () => new Date() }): void {
  // Read once: the schema is what the model was shown, so a config edit reaches it at the next start.
  const lessons = resolveStateConfig(deps.readConfig).lessons;
  const credentialCache: CredentialCache = { count: 0, values: new Set() };
  pi.registerTool({
    name: REMEMBER_TOOL,
    label: "Remember",
    description: `Write one verified item into the session state that survives compaction: a user correction (their exact words), a lift, a decision, a dead end, or the acceptance criterion.${lessons.enabled ? " A marked item is also kept as a project Lesson." : ""} Rejections say why and whether to retry.`,
    promptGuidelines: [
      `Call \`${REMEMBER_TOOL}\` the moment the user states a standing rule, one that still binds once the current task is done (kind correction, quote their exact words; a request for the task at hand is not one), or when you settle a decision or abandon an approach (kind decision / dead-end, one sentence with evidence C<n>/E<n>/u<n>).`,
      "Never paraphrase a correction: the quote must be a substring of a user message, at least 12 characters, or it is rejected with the closest match.",
      "An answer to `ask_user_question` is recorded as a decision when it lands; cite it as evidence `q<n>` (q1, q2, ... in order) when you record a decision of your own on top of it. Its words are never a rule: they arrive as a tool result, so a standing rule the operator typed there is carried by your own decision sentence, not by a correction quote.",
      ...(lessons.enabled ? [lessonGuideline(lessons.perSession)] : []),
    ],
    parameters: lessons.enabled ? LESSON_PARAMETERS : PARAMETERS,
    executionMode: "sequential",
    async execute(_toolCallId, raw, signal, _onUpdate, ctx: ExtensionContext) {
      const params = { ...raw, evidence: refOf(raw.evidence), ...((raw as LessonRequest).fix === undefined ? {} : { fix: refOf((raw as LessonRequest).fix) }) };
      const config = resolveStateConfig(deps.readConfig);
      const lessonCall = config.lessons.enabled && asksForLesson(params as LessonRequest);
      // Asked only where the answer changes the reply: a Lesson call, a marked item, or a rule the nudge would mark.
      const kept = config.lessons.enabled && (lessonCall || marksLesson(params as LessonRequest) || params.kind === "correction") ? askKept((channel, data) => pi.events.emit(channel, data), ctx.cwd) : undefined;
      // Over the cap a correction or dead end is still kept for the session, like one the listener will not keep.
      const notKeptWhy = kept?.kept === false ? kept.why : undefined;
      const capped = lessonCall && kept?.kept !== false ? overCap(ctx.sessionManager.getBranch(), params as LessonRequest, config) : undefined;
      if (lessonCall && kept?.kept !== false && !capped) return rememberLesson(pi, deps, params as RememberParams & LessonRequest, ctx, config, signal, kept === undefined, credentialCache);
      if (lessonCall && (params.kind === "obsolete" || params.kind === "lift")) return capped ? refused(`${capped}; do not retry.`, "lesson-cap") : refused(`${notKeptWhy}; no Lesson change is sent from here.`, "lesson-not-kept");
      const notSentWhy = capped ?? notKeptWhy;
      const branch = ctx.sessionManager.getBranch();
      const context = buildToolContext(branch);
      const cited = evidenceFor(raw.evidence, context.index);
      const mapped = proposalOf({ ...(params as RememberParams), evidence: cited.evidence });
      if ("error" in mapped) return { content: [{ type: "text", text: `not remembered: ${mapped.error}` }], details: { ok: false, remaining: undefined, rejection: { code: "schema", detail: mapped.error } } };
      const refusal = credentialRefusal(mapped.proposal, branch);
      if (refusal) return { content: [{ type: "text", text: `not remembered: ${refusal}` }], details: { ok: false, remaining: undefined, rejection: { code: "credential", detail: refusal } } };
      const outcome = commitRemember(mapped.proposal, {
        log: context.log, resolver: context.index, caps: config.caps, nearDuplicateThreshold: config.nearDuplicateThreshold, rememberCap: config.rememberPerSpan,
        now: () => deps.now().toISOString(), appendEntry: (customType: string, data: PersistedEvent) => pi.appendEntry(customType, data),
      });
      // A Lesson asked for on a kind that makes none (a decision, chiefly): say so, or the model thinks it sent one.
      // A Lesson kind the listener will not keep says why, and "kept" only when the state took it (SEC-001).
      const notKept = notSentWhy !== undefined && asksForLesson({ ...(params as LessonRequest), lesson: true }) ? `\nnot sent as a Lesson: ${notSentWhy}.${outcome.ok ? " Kept for this session only." : ""}` : undefined;
      const declined = !config.lessons.enabled || !marksLesson(params as LessonRequest) ? "" : notKept ?? "\nnot sent as a Lesson: only a correction or a dead end can be one.";
      // Seen in use (2026-12-10): a session kept the user's standing rules for itself only; the next one never saw them.
      const sessionOnly = config.lessons.enabled && kept?.kept !== false && outcome.ok && params.kind === "correction" && !marksLesson(params as LessonRequest) ? "\nKept for this session only. If this rule binds later sessions on this project too, send it again with `lesson: true`." : "";
      const lifted = config.lessons.enabled && outcome.ok && params.kind === "lift" ? liftTarget(project(context.log, config.caps).corrections, params.target!.trim()) : undefined;
      const stillShown = lifted && sentAsRule(branch, lifted.quote) ? `\n${lifted.id} also went out as a project Lesson this session: this lift withdraws it here only, and later sessions are still shown it. Tell the user; in a later session lift it by its L<n> from the Memory brief.` : "";
      const text = `${mapped.note ? `${mapped.note}\n` : ""}${formatRemember(outcome)}${outcome.ok && !QUOTED.has(params.kind) ? cited.dropped : ""}${declined}${sessionOnly}${stillShown}`;
      return { content: [{ type: "text", text }], details: outcome.ok ? { ok: true, remaining: outcome.remaining, event: outcome.event } : { ok: false, remaining: outcome.remaining, rejection: outcome.rejection } };
    },
  });
}

// The model often explains an id in the same field ("E1: open testdata/…", 2026-12-10): the id is what it cites.
const REF_HEAD = /^(C\d+|E\d+|u\d+|q\d+|last command|last error)\b/;
const refOf = (value: string | undefined) => value?.trim().match(REF_HEAD)?.[1] ?? value;

/** The literals as models also write them. */
const LOOSE_REFS: Record<string, string | undefined> = { "c-last": "last command", "c-latest": "last command", "e-last": "last error", "e-latest": "last error" };

/**
 * What a decision or dead end cites, from what the model wrote: an id, a list (the first that exists), or a loose form
 * of the literals. Anything else is dropped and said so: the note is worth more than its pointer, and it was always
 * accepted with none. A Lesson keeps the strict check (lesson-gotcha.ts): later sessions act on its evidence.
 */
function evidenceFor(value: string | undefined, index: MessageIndex): { evidence?: string; dropped: string } {
  const given = value?.trim();
  if (!given) return { dropped: "" };
  const named = given.toLowerCase() === "last message" ? index.messages.at(-1)?.ordinal : LOOSE_REFS[given.toLowerCase()] ?? refOf(given);
  const parts = given.split(/[\s,;/+&]+/).filter((part) => part !== "" && part !== "and");
  const listed = parts.every((part) => /^[CEuq]\d+$/.test(part)) ? parts : []; // a list only: an id in prose may be a contrast
  const evidence = [named, ...listed].find((ref) => ref !== undefined && index.hasEvidence(ref));
  return evidence === undefined ? { dropped: `\nkept without evidence: "${oneLine(given).slice(0, 60)}" is not a command, error or message ref here (C<n>, E<n>, u<n>, "last command", "last error"). Do not retry.` } : { evidence, dropped: "" };
}

type ToolAnswer = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown> };
const refused = (detail: string, code: string): ToolAnswer => ({ content: [{ type: "text", text: `not remembered: ${detail}` }], details: { ok: false, remaining: undefined, rejection: { code, detail } } });

/** The remember write a Lesson rides on, or, for one that only changes a Lesson, nothing. */
function commitCarrier(pi: ExtensionAPI, deps: RememberDeps, params: RememberParams, branch: SessionEntry[], config: StateConfig): { ok: true; text: string; outcome?: CommitOutcome } | { ok: false; answer: ToolAnswer } {
  const mapped = proposalOf(params);
  if ("error" in mapped) return { ok: false, answer: refused(mapped.error, "schema") };
  const refusal = credentialRefusal(mapped.proposal, branch);
  if (refusal) return { ok: false, answer: refused(refusal, "credential") };
  const context = buildToolContext(branch);
  const outcome = commitRemember(mapped.proposal, {
    log: context.log, resolver: context.index, caps: config.caps, nearDuplicateThreshold: config.nearDuplicateThreshold, rememberCap: config.rememberPerSpan,
    now: () => deps.now().toISOString(), appendEntry: (customType: string, data: PersistedEvent) => pi.appendEntry(customType, data),
  });
  const note = mapped.note ? `${mapped.note}\n` : "";
  if (outcome.ok) return { ok: true, text: `${note}${formatRemember(outcome)}`, outcome };
  // Already in the state is no reason to refuse the Lesson: it is how an item recorded earlier gets marked.
  if (outcome.rejection.code === "near-duplicate") return { ok: true, text: `${note}${outcome.rejection.earlierId} is already in the state.`, outcome };
  return { ok: false, answer: { content: [{ type: "text", text: `${note}${formatRemember(outcome)}` }], details: { ok: false, remaining: outcome.remaining, rejection: outcome.rejection } } };
}

type CredentialCache = { firstId?: string; lastId?: string; count: number; values: Set<string> };
/** Rescanned behind the cached end, for a secret store's call that came before its output. */
const CREDENTIAL_OVERLAP = 200;

/**
 * The branch's span credentials, rescanning only what was appended since the last call (and CREDENTIAL_OVERLAP before
 * it): a branch only grows, and a whole scan of a long one took about 30 s on every Lesson call (2026-12-10). A branch
 * that does not extend the cached one (a /tree move) is scanned whole.
 * shortcut: a secret store's output more than CREDENTIAL_OVERLAP entries after its call is missed once cached; widen
 * the overlap if a background read ever lands that late.
 */
function branchCredentials(cache: CredentialCache, branch: SessionEntry[]): Set<string> {
  const grows = cache.count > 0 && branch.length >= cache.count && branch[0]?.id === cache.firstId && branch[cache.count - 1]?.id === cache.lastId;
  const values = grows ? cache.values : new Set<string>();
  const scanned = branch.slice(grows ? Math.max(0, cache.count - CREDENTIAL_OVERLAP) : 0);
  for (const value of spanCredentials(scanned.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])))) values.add(value);
  Object.assign(cache, { firstId: branch[0]?.id, lastId: branch.at(-1)?.id, count: branch.length, values });
  return values;
}

const dropUndefined = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;

/** Why a Lesson call is over this session's cap, or undefined while it is under. */
function overCap(branch: SessionEntry[], params: LessonRequest, config: StateConfig): string | undefined {
  const write = lessonWriteOf(params);
  const cap = config.lessons.perSession;
  if (lessonsWritten(branch, write) < cap) return undefined;
  return write === "new" ? `this session has written its ${cap} new Lessons` : `this session has changed ${cap} Lessons`;
}

// The caller has checked overCap: this writes the Lesson whatever the count.
async function rememberLesson(pi: ExtensionAPI, deps: RememberDeps, params: RememberParams & LessonRequest, ctx: ExtensionContext, config: StateConfig, signal: AbortSignal | undefined, unconfirmed: boolean, credentialCache: CredentialCache): Promise<ToolAnswer> {
  const branch = ctx.sessionManager.getBranch();
  const write = lessonWriteOf(params);
  const cap = config.lessons.perSession;
  const written = lessonsWritten(branch, write);
  // A Lesson can cite any message on the branch, so the whole branch's credentials: a value shown as a credential
  // before a compaction is still one (security.md T3). Scanned for a Lesson call only, and incrementally (branchCredentials).
  const credentials = () => branchCredentials(credentialCache, branch);
  const lookup = (id: string) => {
    const query: LessonTextQuery = { v: 1, id };
    pi.events.emit(LESSON_TEXT_CHANNEL, query);
    return { text: typeof query.text === "string" ? query.text : undefined, type: typeof query.type === "string" ? query.type : undefined };
  };
  // Confirmed: every clause now dropped was named by an earlier refusal for that target, so the model has seen each one.
  const namedBefore = (target: string) => branch.flatMap((entry) => {
    const rejection = entry.type === "message" && entry.message.role === "toolResult" && (entry.message as { toolName?: string }).toolName === "longhaul_remember" ? (entry.message as { details?: { rejection?: { code?: string; target?: string; named?: unknown } } }).details?.rejection : undefined;
    return rejection?.code === "lesson-drops" && rejection.target === target && Array.isArray(rejection.named) ? rejection.named.map(String) : [];
  });
  const confirmed = (target: string, clauses: readonly string[]) => { const seen = namedBefore(target); return clauses.every((clause) => seen.includes(clause)); };
  const context = buildToolContext(branch);
  const body = lessonBodyOf(params, context, credentials, ctx.cwd, { lookup, confirmed, sentFrom: (text) => sentFrom(branch, text) });
  if (!body.ok) return body.code ? { content: [{ type: "text", text: `not remembered: ${body.error}` }], details: { ok: false, remaining: undefined, rejection: { code: body.code, detail: body.error, target: body.target, ...(body.named && { named: body.named }) } } } : refused(body.error, "lesson");
  const value = body.value;
  const repeat = repeatOf(branch, value);
  if (repeat) return refused(`this repeats a Lesson this session already sent ("${repeat.slice(0, 200)}"); it is kept once.`, "lesson-repeat");
  // The carrying write cites what the Lesson resolved to: a command named by its text is a C<n> there too.
  // A rule joined from several messages is carried by its newest part, the one the session state does not hold yet.
  const newest = value.evidence.reduce((best, item) => (Number(item.id.slice(1)) > Number(best.id.slice(1)) ? item : best), value.evidence[0]);
  const cited = value.type === "gotcha" ? { ...params, evidence: value.evidence[0].id } : (params.quote ?? params.text ?? "").trim() !== newest.text ? { ...params, quote: newest.text, text: undefined } : params;
  const exec: Parameters<typeof whereOf>[0] = (command, args, options) => pi.exec(command, args, options);
  // The failing commands: an error stands for the command that hit it (live, 2026-12-14: an E<n> whose command was a
  // `cd` into another project's worktree went out under this one).
  const failing = value.evidence.map((item) => (item.kind === "error" ? context.ledger.errors.find((record) => record.id === item.id)?.sourceCommand : item.kind === "command" ? item.text : undefined)).filter((command): command is string => Boolean(command));
  const elsewhere = value.action !== "obsolete" && value.type === "gotcha" ? await otherRepository(exec, ctx.cwd, failing, signal) : undefined;
  const carrier = value.action === "obsolete" ? { ok: true as const, text: "" } : commitCarrier(pi, deps, cited, branch, config);
  if (!carrier.ok) return carrier.answer;
  if (elsewhere) return { content: [{ type: "text", text: `${carrier.text}\nnot sent as a Lesson: its failing command ran in another repository (${elsewhere}), and a Lesson is kept for this session's own project. Kept for this session only.` }], details: { ok: true, remaining: carrier.outcome?.remaining } };
  const event: LessonEvent = dropUndefined({ v: 1, ...value, cwd: ctx.cwd, ...(await whereOf(exec, ctx.cwd, signal)), transcriptId: sessionFields(ctx).sessionId, at: deps.now().toISOString() });
  pi.appendEntry(LESSON_ENTRY_TYPE, event);
  pi.events.emit(LESSON_CHANNEL, event);
  const what = event.action === "obsolete" ? `obsolete ${event.target}` : `${event.type}${event.supersedes ? ` superseding ${event.supersedes}` : ""}`;
  const text = `${carrier.text ? `${carrier.text}\n` : ""}Lesson sent: ${what} (${written + 1} of ${cap} ${write === "new" ? "new" : "changes"} this session).${unconfirmed ? " Nothing on this host said it keeps Lessons, so later sessions may not see it." : ""}`;
  return { content: [{ type: "text", text }], details: { ok: true, remaining: carrier.outcome?.remaining, lesson: event } };
}

export { EVENT_ENTRY_TYPE };
