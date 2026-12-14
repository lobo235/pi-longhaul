/**
 * Lessons (CONTEXT.md *Lesson*), off unless `lessons.enabled`: a remember write the agent marks as a Lesson also goes
 * out on pi's event bus as `longhaul:lesson`, for another extension to keep across sessions. Longhaul makes no network
 * call and keeps no Lesson store: one `compaction-state.lesson` entry per Lesson write is what the per-session cap
 * counts. A Lesson outlives the session that wrote it, so it rests on evidence code can see -- the user's own words,
 * a command's exit code, an error the ledger recorded -- resolved here to its text, and anything carrying a credential
 * is refused, never sent (security.md T3).
 */
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { REDACTED_VALUE, scrubCredentials, type SpanCredentials } from "./credential-scrub.ts";
import { GIT_OPTIONS } from "./ledger/handoff-workspace.ts";
import { citable, cut, evidenceOf, gotchaProblem, notAFailure, notAFix, PIPE_HIDES, repoRelative, unrelated } from "./lesson-gotcha.ts";
import { addsLimit, meaningWords, partsOf, quotedParts, sliceOf, userWords, widened } from "./lesson-quote.ts";
import { limiting, supersedeRefusal } from "./lesson-supersede.ts";
import { liftNamesRule, withdrawsSomething } from "./store/lift-words.ts";
import type { ToolContext } from "./tool-context.ts";

export const LESSON_CHANNEL = "longhaul:lesson";
export const LESSON_ENTRY_TYPE = "compaction-state.lesson";
/** The longest Lesson text, and the longest evidence or fix text before it is cut. */
export const LESSON_TEXT_MAX = 2000;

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

type Branch = ReadonlyArray<{ type: string; customType?: string; data?: unknown }>;
const isEvidence = (item: unknown) => typeof item === "object" && item !== null && typeof (item as LessonEvidence).id === "string"
  && typeof (item as LessonEvidence).kind === "string" && ["string", "undefined"].includes(typeof (item as LessonEvidence).text);
/**
 * The Lesson records on the branch that have the shape this extension writes: a transcript is read back, and one
 * another writer or a hand edit malformed must be skipped, never thrown on (security.md T1).
 */
function lessonEntries(branch: Branch): Array<Partial<LessonBody>> {
  return branch.flatMap((entry) => {
    const data = entry.type === "custom" && entry.customType === LESSON_ENTRY_TYPE ? (entry.data as Partial<LessonBody> | null | undefined) : undefined;
    const wellFormed = typeof data === "object" && data !== null && typeof data.action === "string"
      && ["string", "undefined"].includes(typeof data.text) && ["string", "undefined"].includes(typeof data.supersedes)
      && (data.evidence === undefined || (Array.isArray(data.evidence) && data.evidence.every(isEvidence)));
    return wellFormed ? [data] : [];
  });
}

/** Lesson writes of one kind already on the branch. */
export function lessonsWritten(branch: Branch, write: LessonWrite): number {
  return lessonEntries(branch).filter((data) => writeOfAction(data.action) === write).length;
}

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}./%-]+/gu, " ").trim();
/** The newest user message a Lesson this session sent with `text` was quoted from, by its number. */
export function sentFrom(branch: Branch, text: string): number | undefined {
  const mine = words(text);
  const numbers = lessonEntries(branch).flatMap((data) => {
    return data.text && words(data.text) === mine ? (data.evidence ?? []).filter((item) => item.kind === "user").map((item) => Number(item.id.slice(1))) : [];
  });
  return numbers.length ? numbers.reduce((highest, number) => Math.max(highest, number)) : undefined; // no spread: a hand-edited record can hold any count
}

/**
 * Whether a rule Lesson this session sent came from the user message `quote` is in: a lift of that correction then
 * withdraws it in this session only. The keeper numbers a Lesson after it is sent, so this session cannot name its L<n>
 * (eval, 2026-12-10: a lift of R1 left its Lesson injected as current in every later session).
 */
export function sentAsRule(branch: Branch, quote: { ordinal: string; text: string }): boolean {
  // `words` keeps a dot inside a word (a version, a path); a sentence's final period is not part of its last word.
  const bare = (text: string) => ` ${words(text).replace(/\.+(?= |$)/g, "")} `;
  const mine = bare(quote.text);
  return lessonEntries(branch).some((data) => data.action === "record" && data.type === "rule"
    && (data.evidence ?? []).some((item) => item.kind === "user" && (item.id === quote.ordinal || (mine.trim() !== "" && bare(item.text ?? "").includes(mine)))));
}

/** The text of a Lesson this session already sent that holds every word of `body`'s, or undefined. */
export function repeatOf(branch: Branch, body: LessonBody): string | undefined {
  if (body.action === "obsolete" || !body.text) return undefined;
  const mine = words(body.text);
  const sentHere = lessonEntries(branch);
  // A change names an L<n> this session cannot map to what it sent, so it may have retired anything sent before it.
  const lastChange = sentHere.map((earlier) => earlier.action !== "record").lastIndexOf(true);
  // The change itself was not followed by one: it is compared too (the same supersede sent twice).
  // A supersede repeats only the same supersede: one narrowing a rule this session sent quotes part of it (code review).
  const comparable = (earlier: Partial<LessonBody>) => body.action !== "supersede" || (earlier.action === "supersede" && earlier.supersedes === body.supersedes);
  return sentHere.slice(Math.max(lastChange, 0)).find((earlier) => comparable(earlier) && earlier.type === body.type && earlier.text && ` ${words(earlier.text)} `.includes(` ${mine} `) && !addsLimit(earlier.text, mine))?.text;
}

/**
 * A question to whatever keeps the project's Lessons (a wiki adapter, say): it sets `text` in place, synchronously, when it
 * knows the Lesson. Longhaul never fetches a Lesson itself; with no listener the text stays unknown.
 */
export const LESSON_TEXT_CHANNEL = "longhaul:lesson-text";
export type LessonTextQuery = { v: 1; id: string; text?: string; type?: string };
/** What the listener said about a Lesson: its words and its type, each only if it knows them. */
export type LessonLookup = (id: string) => { text?: string; type?: string } | undefined;

/**
 * Asked before a Lesson goes out: will the listener keep Lessons from this working directory? It answers in place,
 * synchronously, like the text question: `kept: true`, or `kept: false` with a short `why`. Unanswered means no listener
 * said, so the Lesson still goes out (a version-1 listener predates the question).
 */
export const LESSON_KEPT_CHANNEL = "longhaul:lesson-kept";
export type LessonKeptQuery = { v: 1; cwd: string; kept?: boolean; why?: string };
export type LessonKept = { kept: true } | { kept: false; why: string } | undefined;
// The reason is shown to the model, so it is one short line whatever the listener wrote.
const WHY_MAX = 160;

export function askKept(emit: (channel: string, data: unknown) => void, cwd: string): LessonKept {
  const query: LessonKeptQuery = { v: 1, cwd };
  emit(LESSON_KEPT_CHANNEL, query);
  if (query.kept === true) return { kept: true };
  if (query.kept !== false) return undefined;
  // Control, format, private-use and unassigned characters, variation selectors and the Hangul fillers render as nothing.
  const why = typeof query.why === "string" ? query.why.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}\u115F\u1160\u3164\uFFA0]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, WHY_MAX) : "";
  return { kept: false, why: why || "the listener keeps no Lessons here" };
}


export type Resolved<T> = { ok: true; value: T } | { ok: false; error: string; code?: string; target?: string; named?: string[] };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });



/** The key a one-off question is recorded under; no Lesson id. */
const ONE_OFF_TARGET = "one-off";
const CREDENTIAL_REFUSAL = "carries a credential; a Lesson is kept beyond this session, so it is never sent.";
/** What the Lessons store keeps of a Lesson's evidence (the wiki: 10 items). */
const EVIDENCE_ITEMS = 10;
/** What the rule checks can ask: the old rule's words, and whether the model already confirmed a supersede. */
export type RuleChecks = { lookup?: LessonLookup; confirmed?: (target: string, parts: readonly string[]) => boolean; sentFrom?: (text: string) => number | undefined; carries?: (text: string) => boolean };

function recordBody(params: LessonRequest, context: ToolContext, cwd: string, checks: RuleChecks = {}): Resolved<LessonBody> {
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
    const why = evidence ? undefined : notAFailure(evidenceId, context, checks.carries);
    if (!evidence) return fail(`${why?.endsWith(PIPE_HIDES) ? why : `${why ? `${why.replace(/\.$/, "")}; ` : ""}a gotcha Lesson needs \`evidence\`: the failure, an E<n>, or a C<n> that failed (a non-zero exit, a tool call that errored).`}${citable(context, "failure", checks.carries)}`);
    const fixNamed = params.fix?.trim() ?? "";
    const fix = evidenceOf(fixNamed, context, { worked: true });
    if (!fix) return fail(`${notAFix(fixNamed, context)}a gotcha Lesson needs \`fix\`: the C<n> of the command or tool call that worked instead (exit 0, no error).${citable(context, "fix", checks.carries)}`);
    // A run the ledger redacted, or one that carries a span credential, is never sent: say so before any check that
    // would read `<redacted>` as words or quote the run.
    const redacted = ([[evidence, "the evidence"], [fix, "the fix"]] as const).find(([item]) => item.text === REDACTED_VALUE || checks.carries?.(item.text));
    if (redacted) return fail(`${redacted[0].id} (${redacted[1]}) ${CREDENTIAL_REFUSAL}`);
    // The checks below quote the text, so a credential in it is refused as one first (review of v1.7.5, SEC-001).
    if (checks.carries?.(text)) return fail(`the Lesson's text ${CREDENTIAL_REFUSAL}`);
    const problem = gotchaProblem(text, evidence, fix, context, cwd);
    if (problem) return fail(problem);
    const off = unrelated(text, evidence, fix, cwd);
    if (off) return fail(`${off.text}${citable(context, off.cite, checks.carries)}`);
    return { ok: true, value: { action, type, text, evidence: [evidence], fix: { id: fix.id, text: fix.text }, supersedes } };
  }
  // A rule: the words the correction itself is verified on, so a rule is only ever the user's.
  const old = supersedes ? checks.lookup?.(supersedes) : undefined;
  // Only a rule's clauses are checked or carried: a gotcha's sentence is the agent's, and must not become a rule.
  const oldRule = old?.type === "rule" && typeof old.text === "string" ? old.text.slice(0, LESSON_TEXT_MAX) : undefined;
  const oldClauses = oldRule ? partsOf(oldRule) : [];
  const asked = quotedParts((params.quote ?? params.text ?? "").trim(), context, oldClauses);
  const sliced = !asked && oldRule ? sliceOf((params.quote ?? params.text ?? "").trim(), oldClauses, context) : undefined;
  if (sliced) return fail(`"${sliced.piece.slice(0, 160)}" is a piece of ${supersedes}'s part "${sliced.part.slice(0, 300)}": carry that whole part, in ${supersedes}'s words, or leave it out.`);
  if (!asked) return fail(`a rule Lesson quotes the user: \`quote\` must be a substring of one user message, 12+ characters (or such quotes from several messages, joined with …${oldRule ? `; a whole clause of ${supersedes} may be joined in its own words` : ""}).`);
  const parts = widened(asked, context, oldRule, (sentence) => checks.confirmed?.(ONE_OFF_TARGET, [sentence]) ?? false);
  if (typeof parts === "string") return fail(parts);
  if (!Array.isArray(parts)) {
    const listed = (list: string[]) => list.map((sentence) => `"${sentence.slice(0, 200)}"`).join(" and ");
    const { unsure, scoped } = parts;
    const sentences = [
      unsure.length && `the user's ${unsure.length > 1 ? "sentences" : "sentence"} ${listed(unsure)} beside your quote ${unsure.length > 1 ? "limit" : "limits"} it for this change, and may limit it for good: if a limit there stands beyond this change, quote it too; if not, send your quote again as it is and it is left out.`,
      scoped.length && `the user's words ${listed(scoped)} are scoped to this change, and a Lesson is read in later sessions: if they stand beyond this change, send your quote again and they are kept; if not, leave them out.`,
    ].filter(Boolean);
    return { ok: false, error: sentences.join(" "), code: "lesson-drops", target: ONE_OFF_TARGET, named: [...unsure, ...scoped] };
  }
  // Round 19: "Then add Uptime Kuma … on host port 3002" superseded a rule. A step of the task holds for the task.
  // One with a limit or an "always" is a rule ("Finally, never commit generated files.").
  const step = parts.find((part) => part.ordinal && /^(?:and\s+)?(?:then|next(?! time)|afterwards|after that|finally)\b/i.test(part.text) && !limiting(part.text) && !/\b(?:always|every|each|from now on)\b/i.test(part.text));
  if (step) return fail(`"${step.text.slice(0, 160)}" is a step of the user's task, not a standing rule: a rule is what holds beyond this task. If the user states it as one, quote it with the sentence before that says so; if not, record nothing.`);
  // A live rule Lesson (2026-12-14) was only "Shouldn't it be doing that itself?": a question asks, and read alone it instructs
  // nothing. A request asked politely ("Can you always…?") is still an instruction.
  if (parts.every((part) => part.text.trim().endsWith("?") && !/^(?:please,?\s+)?(?:can|could|would|will)\s+you\b/i.test(part.text.trim()))) return fail(`"${parts.map((part) => part.text).join(" … ").slice(0, 160)}" is a question, and a rule says what to do: quote the user's words that say it, or record nothing.`);
  const pronoun = /^(it|it's|its|they|they're|that's|that is|this is)\b/i.exec(parts[0].text)?.[1];
  if (pronoun) return fail(`a Lesson is read on its own, where "${pronoun.toLowerCase()}" names nothing: quote from where the user names what the rule is about, or join their earlier words with ….`);
  const quoted = parts.map((part) => part.text).join(" … ");
  if (quoted.length > LESSON_TEXT_MAX) return fail(`the user's whole sentences around your quote are longer than a Lesson (${LESSON_TEXT_MAX} characters): quote fewer of them.`);
  // The old rule re-quoted from the user's own words was made its whole parts by `widened`: carried, like any.
  const fresh = parts.filter((part) => part.ordinal);
  if (oldRule && !fresh.length) return fail(`your quote only repeats ${supersedes}: quote the user's words that change it, or there is nothing to supersede.`);
  // Round 14: re-quoted from the user's first message, an old clause came back as their new words beside the change
  // that replaced it. What a message before the old rule's said, the old rule holds or a later message changed.
  const since = oldRule && checks.sentFrom?.(oldRule);
  const stale = since ? fresh.find((part) => Number(part.ordinal!.slice(1)) < since) : undefined;
  if (stale) return fail(`"${(stale.words?.join(" … ") ?? stale.text).slice(0, 160)}" is from the user's message ${stale.ordinal}, before the words ${supersedes} was sent with (u${since}): ${supersedes} holds what that message said, or a later one changed it. Quote the user's words that change ${supersedes}, and carry its parts in its own words.`);
  // A carry is questioned on everything the user's messages say (round 10); a drop is allowed only on the words quoted.
  const messages = [...new Set(fresh.map((part) => userWords(context, part.ordinal!) ?? part.text))];
  const heard = new Set(messages.flatMap((message) => [...meaningWords(message)]));
  // Round 12: a part the user's message withdraws by name ("Forget the thousands-separator part") is theirs: never
  // carried, dropped without a question.
  const withdrawal = new Map(oldClauses.flatMap((part) => { const message = messages.find((text) => liftNamesRule(text, part)); return message ? [[part, message] as const] : []; })); // narrowed in supersedeRefusal
  const refusal = oldRule && supersedeRefusal(supersedes!, oldRule, oldClauses, parts.filter((part) => !part.ordinal), fresh, heard, withdrawal, parts.map((part) => part.text), checks);
  if (refusal) return refusal;
  if (fresh.flatMap((part) => part.words ?? [part.text]).length > EVIDENCE_ITEMS) return fail(`your quote cites more than ${EVIDENCE_ITEMS} of the user's words (a list item is one): a Lesson keeps at most ${EVIDENCE_ITEMS}, so quote fewer.`);
  // The quote and the evidence are the user's new words alone; carried parts are in `text`, for the listener to compare.
  return { ok: true, value: { action, type, text: quoted, quote: fresh.flatMap((part) => part.words ?? [part.text]).join(" … "), evidence: fresh.flatMap((part) => (part.words ?? [part.text]).map((text) => ({ id: part.ordinal!, kind: "user" as const, text }))), supersedes } };
}


function obsoleteBody(params: LessonRequest, context: ToolContext, checks: RuleChecks): Resolved<LessonBody> {
  const target = params.target?.trim() ?? "";
  if (!LESSON_ID.test(target)) return fail(target ? notLessonId("target", target) : "obsolete needs `target`: the Lesson id, such as L3.");
  const evidence = evidenceOf(params.evidence?.trim() ?? "", context, { anyCommand: true, error: true });
  if (!evidence) return fail(`obsolete needs \`evidence\`: the C<n> or E<n> that shows ${target} no longer holds. A rule the user withdrew is a lift (target ${target}, quote); one they replaced is their new rule, a correction with \`supersedes: ${target}\`.`);
  // Seen in use (2026-12-10): rules retired on a commit; the wiki refuses that after "Lesson sent", and nobody knows.
  if (checks.lookup?.(target)?.type === "rule") return fail(`${target} is a rule, and only the user retires a rule: a lift (target ${target}) quoting their words that withdraw it, or their new rule as a correction with \`supersedes: ${target}\`.`);
  return { ok: true, value: { action: "obsolete", text: params.text?.trim() || undefined, evidence: [evidence], target } };
}

/**
 * A lift of a rule Lesson: the user's words, verified as a quote, mark it obsolete. Longhaul never sees the Lesson's
 * rule, so it cannot check that they name it (security.md T2); the message must withdraw something, and goes out whole
 * as the evidence, for the listener to judge against the rule it holds.
 */
function liftBody(params: LessonRequest, context: ToolContext, checks: RuleChecks): Resolved<LessonBody> {
  const resolved = context.index.resolve((params.quote ?? params.text ?? "").trim());
  if (!resolved.ok) return fail("a lift quotes the user's withdrawing words: `quote` must be a substring of one user message, 12+ characters.");
  const { text, ordinal } = resolved.quote;
  const message = userWords(context, ordinal) ?? text;
  const target = params.target!.trim();
  if (!withdrawsSomething(message)) return fail(`a lift needs the user's words withdrawing a rule; this message withdraws nothing. If it replaces ${target} with a new rule, record that rule as a correction with \`supersedes: ${target}\`.`);
  // Round 12: "Forget the pytest allowance" lifted all of "stdlib only, but the tests may use pytest". A lift retires
  // every part of the rule, so with the rule's words known, each part must be one the user's message withdraws.
  const old = checks.lookup?.(target);
  if (old?.type === "rule" && typeof old.text === "string") {
    const rule = old.text.slice(0, LESSON_TEXT_MAX);
    const kept = partsOf(rule).filter((part) => !liftNamesRule(message, part));
    if (kept.length === partsOf(rule).length) return fail(`the user's words do not withdraw ${target} ("${rule.slice(0, 300)}"): a lift quotes the words that withdraw the rule it names.`);
    if (kept.length) return fail(`${target} also says ${kept.map((part) => `"${part.slice(0, 160)}"`).join(" and ")}, which the user's words do not withdraw, and a lift retires all of ${target}: record their words as a correction with \`supersedes: ${target}\`, joining what still holds with … in ${target}'s words.`);
  }
  return { ok: true, value: { action: "obsolete", quote: text, evidence: [{ id: ordinal, kind: "user", text: message }], target } };
}

/** The Lesson a call asks for, resolved and checked; the error says what to fix. */
export function lessonBodyOf(params: LessonRequest, context: ToolContext, credentials: () => SpanCredentials, cwd: string, checks: RuleChecks = {}): Resolved<LessonBody> {
  // Before any check: they are not all linear, and 120k characters once held pi for 42 s (security review SEC-003).
  if (Math.max((params.text ?? "").trim().length, (params.quote ?? "").trim().length) > LESSON_TEXT_MAX) return fail(`a Lesson is at most ${LESSON_TEXT_MAX} characters.`);
  let known: SpanCredentials | undefined;
  // One credential check for the refusal below and for the ids a refusal offers, so it never offers one this refuses.
  const carries = (text: string) => text === REDACTED_VALUE || scrubCredentials(text, (known ??= credentials())).redacted > 0;
  const body = params.kind === "obsolete" ? obsoleteBody(params, context, checks) : params.kind === "lift" ? liftBody(params, context, checks) : recordBody(params, context, cwd, { ...checks, carries });
  if (!body.ok) return body;
  const value = body.value;
  if (Math.max(value.text?.length ?? 0, value.quote?.length ?? 0) > LESSON_TEXT_MAX) return fail(`a Lesson is at most ${LESSON_TEXT_MAX} characters.`);
  // Each part by name, so a refused model changes the part that carries it rather than retrying the same one.
  const parts: [string, string | undefined][] = [["the Lesson's text", value.text], ["its quote", value.quote], [`${value.fix?.id} (the fix)`, value.fix?.text], ...value.evidence.map((item): [string, string] => [`${item.id} (the evidence)`, item.text])];
  const carrier = parts.find(([, text]) => text !== undefined && carries(text));
  if (carrier) return fail(`${carrier[0]} ${CREDENTIAL_REFUSAL}`);
  const command = (text: string) => cut(repoRelative(text, cwd));
  return { ok: true, value: {
    ...value, ...(value.type === "gotcha" && value.text ? { text: repoRelative(value.text, cwd) } : {}),
    evidence: value.evidence.map((item) => ({ ...item, text: item.kind === "command" ? command(item.text) : cut(item.text) })),
    ...(value.fix ? { fix: { ...value.fix, text: command(value.fix.text) } } : {}),
  } };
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

/** The folder a command ran in: a leading `cd`'s, else the session's, since pi runs every command from that one. */
export function commandDir(text: string, cwd: string): string {
  const match = /^\s*cd\s+(?:"([^"$`\\]+)"|'([^']+)'|([^\s;&|$`"'\\]+))\s*(?:$|&&|;|\n)/.exec(text);
  const target = match?.[1] ?? match?.[2] ?? match?.[3];
  return !target || target === "-" ? cwd : resolve(cwd, target.replace(/^~(?=$|\/)/, homedir()));
}

/**
 * The folder of another repository a gotcha's failing command ran in, or undefined: a Lesson is kept for the session's
 * own project, and one about another repository briefs the wrong sessions (live, 2026-12-13: one
 * project's session filed a gotcha about another project's worktree). A folder under the session's own is its own, a nested clone included; a folder in no
 * repository (a dependency's source) stays a Lesson here. git runs only for a folder outside the session's.
 */
export async function otherRepository(exec: Exec, cwd: string, commands: readonly string[], signal?: AbortSignal): Promise<string | undefined> {
  const outside = [...new Set(commands.map((command) => commandDir(command, cwd)))]
    .filter((dir) => {
      // relative(), not a "/" prefix test: Windows paths use "\\" and may name another drive.
      const rel = relative(cwd, dir);
      return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
    });
  if (!outside.length) return undefined;
  const commonDir = async (dir: string) => {
    try {
      const result = await exec("git", [...GIT_OPTIONS, "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: dir, timeout: 5000, signal });
      return result.code === 0 ? result.stdout.trim() || undefined : undefined;
    } catch {
      return undefined;
    }
  };
  const own = await commonDir(cwd);
  for (const dir of outside) {
    const theirs = await commonDir(dir);
    if (!theirs || theirs === own) continue;
    // Shown to the model: a folder name, so it loses control and format characters.
    const folder = basename(theirs) === ".git" ? basename(dirname(theirs)) : basename(theirs).replace(/\.git$/, "");
    return folder.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, 100) || "another folder";
  }
  return undefined;
}
