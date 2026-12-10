/**
 * Lessons (CONTEXT.md *Lesson*), off unless `lessons.enabled`: a remember write the agent marks as a Lesson also goes
 * out on pi's event bus as `longhaul:lesson`, for another extension to keep across sessions. Longhaul makes no network
 * call and keeps no Lesson store: one `compaction-state.lesson` entry per Lesson write is what the per-session cap
 * counts. A Lesson outlives the session that wrote it, so it rests on evidence code can see -- the user's own words,
 * a command's exit code, an error the ledger recorded -- resolved here to its text, and anything carrying a credential
 * is refused, never sent (security.md T3).
 */
import { homedir } from "node:os";

import { REDACTED_VALUE, scrubCredentials, type SpanCredentials } from "./credential-scrub.ts";
import type { CommandRecord, ErrorRecord } from "./ledger/handoff.ts";
import { GIT_OPTIONS } from "./ledger/handoff-workspace.ts";
import { machineChange } from "./machine-change.ts";
import { withdrawsSomething } from "./store/lift-words.ts";
import type { ToolContext } from "./tool-context.ts";

export const LESSON_CHANNEL = "longhaul:lesson";
export const LESSON_ENTRY_TYPE = "compaction-state.lesson";
/** The longest Lesson text, and the longest evidence or fix text before it is cut. */
export const LESSON_TEXT_MAX = 2000;
export const EVIDENCE_TEXT_MAX = 4000;

export type LessonType = "rule" | "gotcha";
export interface LessonEvidence { id: string; kind: "command" | "error" | "user"; text: string }

/** What a Lesson write says, before where and when are added. */
export interface LessonBody {
  action: "record" | "supersede" | "obsolete";
  type?: LessonType;
  text?: string;
  quote?: string;
  evidence: LessonEvidence[];
  fix?: { id: string; text: string };
  target?: string;
  supersedes?: string;
}

/** The `longhaul:lesson` event, version 1. `branch` and `commit` are absent outside a git repository with a commit. */
export interface LessonEvent extends LessonBody { v: 1; cwd: string; branch?: string; commit?: string; transcriptId?: string; at: string }

export interface LessonRequest { kind: string; lesson?: boolean; quote?: string; text?: string; evidence?: string; fix?: string; target?: string; supersedes?: string }

const LESSON_ID = /^L\d+$/;
/** Why `value` is not a Lesson id; one of this session's own ids (R2, D1, X1, C3) says so, since the model mixes the two. */
const notLessonId = (field: string, value: string) =>
  /^[A-Z]\d+$/.test(value) ? `${value} is this session's own record, not a Lesson: \`${field}\` takes the L<n> a Lesson is listed under.` : `\`${field}\` names a Lesson id, such as L3.`;
// No decision: one is this task's by nature, and its evidence (any command that worked) let status reports through as
// Lessons (2026-12-09). A gotcha needs the failure it records; a rule, the user's own words.
const TYPE_OF: Readonly<Record<string, LessonType>> = { correction: "rule", "dead-end": "gotcha" };

/** A Lesson asked for by `lesson: true` or by `supersedes`, which only a Lesson can do. */
export const marksLesson = (params: LessonRequest) => params.lesson === true || Boolean(params.supersedes?.trim());

/** A call that asks for a Lesson: a marked correction or dead end, an `obsolete`, or a lift of a Lesson. */
export function asksForLesson(params: LessonRequest): boolean {
  if (params.kind === "obsolete") return true;
  if (params.kind === "lift") return LESSON_ID.test(params.target?.trim() ?? "");
  return marksLesson(params) && Object.hasOwn(TYPE_OF, params.kind);
}

/**
 * A Lesson write adds a Lesson, or changes one already kept (supersede, obsolete, a lift). Each has its own cap, so
 * retiring a wrong Lesson never costs the session the one that replaces it.
 */
export type LessonWrite = "new" | "change";
const writeOfAction = (action: unknown): LessonWrite => (action === "supersede" || action === "obsolete" ? "change" : "new");
export const lessonWriteOf = (params: LessonRequest): LessonWrite =>
  params.kind === "obsolete" || params.kind === "lift" || params.supersedes?.trim() ? "change" : "new";

/** Lesson writes of one kind already on the branch. */
export function lessonsWritten(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>, write: LessonWrite): number {
  return branch.filter((entry) => entry.type === "custom" && entry.customType === LESSON_ENTRY_TYPE && writeOfAction((entry.data as { action?: unknown } | undefined)?.action) === write).length;
}

/** The words the user typed in message `ordinal`: a skill block in it is the skill author's text (security.md T2). */
function userWords(context: ToolContext, ordinal: string): string | undefined {
  const message = context.index.messages.find((candidate) => candidate.ordinal === ordinal);
  return message && context.index.messageText(message.messageId);
}

type Resolved<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
/** Cut only after the credential check has seen the whole text: a value split by the cut is no longer recognised. */
const cut = (text: string) => (text.length > EVIDENCE_TEXT_MAX ? `${text.slice(0, EVIDENCE_TEXT_MAX - 1)}…` : text);

const exited = (record: CommandRecord, ok: boolean) => typeof record.lastExitCode === "number" && (record.lastExitCode === 0) === ok;

/** The record that ran last: an id is issued at a command's first run, so a later re-run keeps an older id. */
const ranLast = (records: CommandRecord[]) =>
  records.reduce<CommandRecord | undefined>((best, record) => (!best || (record.lastRanAt ?? "") >= (best.lastRanAt ?? "") ? record : best), undefined);
const highestId = (records: ErrorRecord[]) =>
  records.reduce<ErrorRecord | undefined>((best, record) => (!best || Number(record.id.slice(1)) > Number(best.id.slice(1)) ? record : best), undefined);

/**
 * "last command" and "last error", which the evidence field offers, as the id of the record they name. An error seen
 * again keeps its first id too and carries no time, so "last error" is found through the command that failed last; an
 * error no command produced falls back to the newest id.
 */
function namedId(id: string, ledger: ToolContext["ledger"]): string {
  if (id === "last command") return ranLast(ledger.commands)?.id ?? id;
  if (id !== "last error") return id;
  const failed = ranLast(ledger.commands.filter((record) => exited(record, false)));
  const hit = failed && highestId(ledger.errors.filter((record) => record.sourceCommand === failed.command));
  return (hit ?? highestId(ledger.errors))?.id ?? id;
}

/** The evidence one id names, if it is of a kind `allowed` accepts. */
function evidenceOf(named: string, context: ToolContext, allowed: { failed?: boolean; worked?: boolean; anyCommand?: boolean; error?: boolean }): LessonEvidence | undefined {
  const id = namedId(named, context.ledger);
  if (/^C\d+$/.test(id)) {
    const record = context.ledger.commands.find((candidate) => candidate.id === id);
    const fits = record && (allowed.anyCommand || (allowed.failed && exited(record, false)) || (allowed.worked && exited(record, true)));
    return fits ? { id, kind: "command", text: record.command } : undefined;
  }
  if (/^E\d+$/.test(id) && allowed.error) {
    const record = context.ledger.errors.find((candidate) => candidate.id === id);
    return record && { id, kind: "error", text: record.signature };
  }
  return undefined;
}

function recordBody(params: LessonRequest, context: ToolContext, cwd: string): Resolved<LessonBody> {
  const type = TYPE_OF[params.kind];
  const supersedes = params.supersedes?.trim() || undefined;
  if (supersedes && !LESSON_ID.test(supersedes)) return fail(notLessonId("supersedes", supersedes));
  const action = supersedes ? "supersede" : "record";
  const evidenceId = params.evidence?.trim() ?? "";
  // The words the carrying remember write records (remember-tool.ts proposalOf), so the check sees what is stored.
  const text = params.text?.trim() || params.quote?.trim() || "";
  if (type === "gotcha") {
    const named = /\bL\d+\b/.exec(text)?.[0];
    if (named) return fail(`a Lesson stands on its own: say what it teaches without naming ${named}, which can be retired later. To replace ${named}, pass \`supersedes: ${named}\`.`);
    const evidence = evidenceOf(evidenceId, context, { failed: true, error: true });
    if (!evidence) return fail("a gotcha Lesson needs `evidence`: the failure, an E<n> or a C<n> that exited non-zero.");
    const fix = evidenceOf(params.fix?.trim() ?? "", context, { worked: true });
    if (!fix) return fail("a gotcha Lesson needs `fix`: the C<n> of the command that worked instead (exit 0).");
    const change = machineChange(fix.text, cwd, homedir());
    if (change) return fail(`a gotcha's fix must work from inside the repository; ${fix.id} changes this machine (\`${change.slice(0, 200)}\`). Record the way that works from the repository (an option, a variable, a script in it), or no Lesson.`);
    return { ok: true, value: { action, type, text, evidence: [evidence], fix: { id: fix.id, text: fix.text }, supersedes } };
  }
  // A rule: the words the correction itself is verified on, so a rule is only ever the user's.
  const resolved = context.index.resolve((params.quote ?? params.text ?? "").trim());
  if (!resolved.ok) return fail("a rule Lesson quotes the user: `quote` must be a substring of one user message, 12+ characters.");
  const { text: quoted, ordinal } = resolved.quote;
  return { ok: true, value: { action, type, text: quoted, quote: quoted, evidence: [{ id: ordinal, kind: "user", text: quoted }], supersedes } };
}

function obsoleteBody(params: LessonRequest, context: ToolContext): Resolved<LessonBody> {
  const target = params.target?.trim() ?? "";
  if (!LESSON_ID.test(target)) return fail(target ? notLessonId("target", target) : "obsolete needs `target`: the Lesson id, such as L3.");
  const evidence = evidenceOf(params.evidence?.trim() ?? "", context, { anyCommand: true, error: true });
  if (!evidence) return fail(`obsolete needs \`evidence\`: the C<n> or E<n> that shows ${target} no longer holds. A rule the user withdrew is a lift (target ${target}, quote); one they replaced is their new rule, a correction with \`supersedes: ${target}\`.`);
  return { ok: true, value: { action: "obsolete", text: params.text?.trim() || undefined, evidence: [evidence], target } };
}

/**
 * A lift of a rule Lesson: the user's words, verified as a quote, mark it obsolete. Longhaul never sees the Lesson's
 * rule, so it cannot check that they name it (security.md T2); the message must withdraw something, and goes out whole
 * as the evidence, for the listener to judge against the rule it holds.
 */
function liftBody(params: LessonRequest, context: ToolContext): Resolved<LessonBody> {
  const resolved = context.index.resolve((params.quote ?? params.text ?? "").trim());
  if (!resolved.ok) return fail("a lift quotes the user's withdrawing words: `quote` must be a substring of one user message, 12+ characters.");
  const { text, ordinal } = resolved.quote;
  const message = userWords(context, ordinal) ?? text;
  const target = params.target!.trim();
  if (!withdrawsSomething(message)) return fail(`a lift needs the user's words withdrawing a rule; this message withdraws nothing. If it replaces ${target} with a new rule, record that rule as a correction with \`supersedes: ${target}\`.`);
  return { ok: true, value: { action: "obsolete", quote: text, evidence: [{ id: ordinal, kind: "user", text: message }], target } };
}

/** The Lesson a call asks for, resolved and checked; the error says what to fix. */
export function lessonBodyOf(params: LessonRequest, context: ToolContext, credentials: () => SpanCredentials, cwd: string): Resolved<LessonBody> {
  const body = params.kind === "obsolete" ? obsoleteBody(params, context) : params.kind === "lift" ? liftBody(params, context) : recordBody(params, context, cwd);
  if (!body.ok) return body;
  const value = body.value;
  if (Math.max(value.text?.length ?? 0, value.quote?.length ?? 0) > LESSON_TEXT_MAX) return fail(`a Lesson is at most ${LESSON_TEXT_MAX} characters.`);
  const texts = [value.text, value.quote, value.fix?.text, ...value.evidence.map((item) => item.text)].filter((text): text is string => text !== undefined);
  const known = credentials();
  if (texts.some((text) => text === REDACTED_VALUE || scrubCredentials(text, known).redacted > 0)) return fail("the Lesson or its evidence carries a credential; a Lesson is kept beyond this session, so it is never sent.");
  return { ok: true, value: { ...value, evidence: value.evidence.map((item) => ({ ...item, text: cut(item.text) })), ...(value.fix ? { fix: { ...value.fix, text: cut(value.fix.text) } } : {}) } };
}

type Exec = (command: string, args: string[], options: { cwd: string; timeout: number; signal?: AbortSignal }) => Promise<{ stdout: string; code: number }>;

/**
 * The branch and full commit of `cwd`, or neither outside a git repository with a commit; git as the snapshot runs it
 * (security.md T8). The branch name is the repository's, so it loses control and format characters and is left out
 * past 255 characters.
 */
export async function whereOf(exec: Exec, cwd: string, signal?: AbortSignal): Promise<{ branch?: string; commit?: string }> {
  try {
    // `--abbrev-ref` applies to every revision after it, so the full sha comes first. Detached, the branch is `HEAD`.
    const result = await exec("git", [...GIT_OPTIONS, "rev-parse", "HEAD", "--abbrev-ref", "HEAD"], { cwd, timeout: 5000, signal });
    const [commit, name] = result.stdout.split("\n");
    if (result.code !== 0 || !/^[0-9a-f]{7,64}$/.test(commit?.trim() ?? "")) return {};
    const branch = (name ?? "").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
    return { commit: commit.trim(), ...(branch && branch.length <= 255 ? { branch } : {}) };
  } catch {
    return {};
  }
}
