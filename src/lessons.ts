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
import { machineChange, outsidePath, packageInstall } from "./machine-change.ts";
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

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}./%-]+/gu, " ").trim();
/** The text of a Lesson this session already sent that holds every word of `body`'s, or undefined. */
export function repeatOf(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>, body: LessonBody): string | undefined {
  if (body.action === "obsolete" || !body.text) return undefined;
  const mine = words(body.text);
  const sentHere = branch.flatMap((entry) => (entry.type === "custom" && entry.customType === LESSON_ENTRY_TYPE ? [entry.data as Partial<LessonBody>] : []));
  // A change names an L<n> this session cannot map to what it sent, so it may have retired anything sent before it.
  const lastChange = sentHere.map((earlier) => earlier.action !== "record").lastIndexOf(true);
  // The change itself was not followed by one: it is compared too (the same supersede sent twice).
  // A supersede repeats only the same supersede: one narrowing a rule this session sent quotes part of it (code review).
  const comparable = (earlier: Partial<LessonBody>) => body.action !== "supersede" || (earlier.action === "supersede" && earlier.supersedes === body.supersedes);
  return sentHere.slice(Math.max(lastChange, 0)).find((earlier) => comparable(earlier) && earlier.type === body.type && earlier.text && words(earlier.text).includes(mine))?.text;
}

/**
 * A supersede whose words this session already sent superseding another rule: one statement of the user's replaced
 * both (rounds 9-11 kept two identical rules). It goes out as the target's retirement with the same evidence: the
 * supersede checks already held each of the target's parts against the user's words. Not when the target is a rule
 * this session sent, which a supersede quoting part of it narrows.
 */
export function retiredAlongside(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>, body: LessonBody, lookup?: LessonLookup): LessonBody | undefined {
  if (body.action !== "supersede" || !body.text || !body.supersedes) return undefined;
  const target = lookup?.(body.supersedes)?.text;
  const sentHere = branch.flatMap((entry) => (entry.type === "custom" && entry.customType === LESSON_ENTRY_TYPE ? [entry.data as Partial<LessonBody>] : []));
  if (target === undefined || sentHere.some((earlier) => earlier.text !== undefined && words(earlier.text) === words(target))) return undefined;
  const lastChange = sentHere.map((earlier) => earlier.action !== "record").lastIndexOf(true);
  const mine = words(body.text);
  const covering = sentHere.slice(Math.max(lastChange, 0)).find((earlier) => earlier.action === "supersede" && earlier.supersedes !== body.supersedes && earlier.type === body.type && earlier.text && words(earlier.text).includes(mine));
  return covering && { action: "obsolete", quote: body.quote, evidence: body.evidence, target: body.supersedes };
}

/**
 * A question to whatever keeps the project's Lessons (a wiki adapter, say): it sets `text` in place, synchronously, when it
 * knows the Lesson. Longhaul never fetches a Lesson itself; with no listener the text stays unknown.
 */
export const LESSON_TEXT_CHANNEL = "longhaul:lesson-text";
export type LessonTextQuery = { v: 1; id: string; text?: string; type?: string };
/** What the listener said about a Lesson: its words and its type, each only if it knows them. */
export type LessonLookup = (id: string) => { text?: string; type?: string } | undefined;

const COMMON = new Set("about after again also always before both but can does each every from gave give goes have here into just keep like more must need never none not now only over said same says should some stay still such than that the their them then there these they this those under until used uses want when where which while will with without would your".split(" "));
/** The words that carry a rule's meaning: four letters or more, not common, a plural or third-person -s folded. */
const meaningWords = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu) ?? []).flatMap((word) => [word, ...(word.includes("-") ? word.split("-").filter((piece) => piece.length >= 4) : [])]).filter((word) => !COMMON.has(word)).map((word) => word.replace(/ies$/, "y").replace(/(?<=[^s])s$/, "")).filter((word) => !COMMON.has(word)));

/**
 * The parts of a rule that can be carried on their own: its sentences, its ;-separated parts, and the two sides of
 * ", but". Never a split at a comma, a colon or a dash, which bind a "never", a condition or an example to what it
 * governs (security re-reviews, 2026-12-10). A part that opens with a condition ("only …", "but only …", "except …"),
 * a short restriction ("Hotfixes only."), and one with no words of its own ("No."), belongs to the part before it; a separator inside
 * quotes or backticks is the quoted text's.
 */
function partsOf(rule: string): string[] {
  const shielded = rule.replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, (span) => span.replace(/[;.!?,]/g, (char) => SHIELD[char]));
  const pieces = shielded.split(/(\s*;\s*|(?<=[.!?])\s+(?=[A-Z"“`])|\s*,\s*(?=but\s))/);
  const merged: string[] = [];
  for (let at = 0; at < pieces.length; at += 2) {
    const piece = pieces[at].trim().replace(/^(?:but|and)\s+/i, "");
    const joins = merged.length && (CONDITION.test(piece) || (/\bonly[.!?]*$/i.test(piece) && meaningWords(piece).size <= 2) || meaningWords(piece).size === 0 || meaningWords(merged[merged.length - 1]).size === 0);
    if (joins) merged[merged.length - 1] += pieces[at - 1] + pieces[at];
    else merged.push(pieces[at]);
  }
  return merged.map((part) => part.replace(/[-]/g, (char) => UNSHIELD[char]).trim().replace(/^(?:but|and)\s+/i, "").replace(/[.!]+$/, "").trim()).filter(Boolean);
}
const RESTRICTION = /\b(?:only|unless|except|if|when|whenever|until|after|before|provided|as long as|so long as)\b/i;
const CONDITION = /^(?:except|unless|or|nor|if|only|when|whenever|while|until|after|before|once|provided|as long as|so long as|as soon as|other than)\b/i;
const SHIELD: Record<string, string> = { ";": "", ".": "", "!": "", "?": "", ",": "" };
const UNSHIELD = Object.fromEntries(Object.entries(SHIELD).map(([char, stand]) => [stand, char]));
/** A guard's words: "never", "no", and every "-n't", curly apostrophe included (phones type ’). */
const NEGATION = /\b(?:never|not|no|nor|neither|none|nothing|nobody|without|cannot|avoid|stop|quit|forbidden|rather than|instead of|do not|must not|\w+n['’]t)\b/i;
/** Text as its words alone, so "main" is never found inside "maintenance" (security re-review SEC-015). */
const wordsOf = (text: string) => ` ${text.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim()} `;
const within = (outer: string, inner: string) => wordsOf(outer).includes(wordsOf(inner));
/** Whether `text` is whole parts of a rule, one or several in a row: a slice of one can leave its "never" behind. */
/**
 * What the user said around a quoted part that the quote leaves out and that changes it: a "never" anywhere in its
 * sentence ("force-push to the main branch" from "Never force-push to the main branch", security re-review SEC-014), a
 * restriction in its own clause or a clause that opens with one ("Push to main" from "… only after a review"), a short
 * "Never." or a condition right after it, and the heading of the list it is an item of. Sentences end at . ! ? or a
 * line break; a ; or a colon does not end one ("Force-push to main; never."). The quote's other pieces from the same
 * message count as quoted, so a heading quoted with its item ("Never do these: … force-push") goes through.
 */
function contextLeftOut(quote: readonly QuotedPart[], context: ToolContext): string | undefined {
  // Each piece found once, and each message's quoted pieces blanked once (150 pieces in a 200k message: 1.3 s otherwise).
  const messages = new Map<string, { message: string; masked: string }>();
  const found = quote.map((part) => {
    const message = part.ordinal ? userWords(context, part.ordinal) : undefined;
    const hit = message === undefined ? null : locate(part.text, message);
    if (message === undefined || !hit) return hit;
    const entry = messages.get(part.ordinal!) ?? { message, masked: message };
    entry.masked = `${entry.masked.slice(0, hit.index)}${" ".repeat(hit[0].length)}${entry.masked.slice(hit.index + hit[0].length)}`;
    messages.set(part.ordinal!, entry);
    return hit;
  });
  for (const [at, part] of quote.entries()) {
    if (!part.ordinal) continue;
    const hit = found[at], entry = messages.get(part.ordinal);
    const cut = hit && entry ? leftOutAround(part, hit, entry.message, entry.masked) : `"${part.text.slice(0, 160)}" is not in the user's message ${part.ordinal} as written: quote their words exactly.`;
    if (cut) return cut;
  }
  return undefined;
}

function leftOutAround(part: QuotedPart, found: RegExpExecArray, message: string, masked: string): string | undefined {
  const start = found.index, end = start + found[0].length;
  // No quote is longer than a Lesson, so nothing past this reach is a sentence it could take whole (SEC-020: linear).
  const before = masked.slice(Math.max(0, start - LESSON_TEXT_MAX), start), after = masked.slice(end, end + LESSON_TEXT_MAX);
  const span = (from: number, to: number) => `"${message.slice(from, to).replace(/\s+/g, " ").trim().slice(0, 300)}"`;
  const quoted = `"${part.text.slice(0, 160)}"`;

  const lines = before.split("\n");
  if (LIST_ITEM.test(`${lines[lines.length - 1]}${part.text}`)) {
    let at = lines.length - 2;
    while (at >= 0 && (LIST_ITEM.test(lines[at]) || !lines[at].trim())) at--;
    const heading = at >= 0 ? lines[at].trim() : "";
    if (heading.endsWith(":") && (NEGATION.test(heading) || RESTRICTION.test(heading))) return `${quoted} leaves out the heading of the user's list, "${heading.slice(0, 160)}": quote it with the item ("${heading.slice(0, 160)} … ${part.text.slice(0, 160)}").`;
  }

  // A ; ends the reach too, as it ends a part, unless the clause across it has no words of its own or opens with a
  // condition: "Force-push to main; never." and "never push to main; except for hotfixes" stay one rule.
  const bound = (clause: string) => meaningWords(clause).size === 0 || opens(clause);
  const heads = before.split(SENTENCE_END).pop()!.split(";");
  let head = heads.pop()!;
  for (let lead = head.trim() ? head : part.text; heads.length && (opens(lead) || bound(heads[heads.length - 1])); head = `${lead};${head}`) lead = heads.pop()!;
  const [sentenceRest, next = ""] = after.split(SENTENCE_END);
  const tails = sentenceRest.split(";");
  let tail = tails[0];
  for (let at = 1; at < tails.length && bound(tails[at]); at++) tail += `;${tails[at]}`;
  const clausesBefore = head.split(/[,:;]/), clausesAfter = tail.split(/[,:;]/);
  const condition = [...clausesBefore.slice(0, -1), ...clausesAfter.slice(1)].map((clause) => CONDITION.exec(unjoined(clause))?.[0]).find(Boolean);
  const word = NEGATION.exec(head)?.[0] ?? NEGATION.exec(tail)?.[0] ?? RESTRICTION.exec(`${clausesBefore[clausesBefore.length - 1]} ${clausesAfter[0]}`)?.[0] ?? condition;
  if (word) return `${quoted} leaves the user's "${word}" out of the same sentence: quote the whole sentence (${span(start - head.length, end + tail.length)}).`;
  const short = meaningWords(next).size <= 2 && (NEGATION.test(next) || RESTRICTION.test(next));
  if (next.trim() && (short || opens(next))) return `${quoted} leaves out the user's "${next.trim().slice(0, 160)}" right after it: quote both (${span(start, end + sentenceRest.length + 1 + next.length)}).`;
  return undefined;
}

/** Where a quote's words are in a message, however its spaces and line breaks fall, as the quote check finds them. */
const locate = (text: string, message: string) => new RegExp(text.trim().split(/\s+/).map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")).exec(message);
const unjoined = (clause: string) => clause.trim().replace(/^(?:but|and)\s+/i, "");
const opens = (clause: string) => CONDITION.test(unjoined(clause));
const SENTENCE_END = /[.!?](?=\s|$)|\n/;
const LIST_ITEM = /^\s*(?:[-*•+]|\d+[.)])\s/;

const sameClause = (left: string, right: string) => left.toLowerCase().replace(/[.!]+$/, "").trim() === right.toLowerCase().replace(/[.!]+$/, "").trim();

/** The words the user typed in message `ordinal`: a skill block in it is the skill author's text (security.md T2). */
function userWords(context: ToolContext, ordinal: string): string | undefined {
  const message = context.index.messages.find((candidate) => candidate.ordinal === ordinal);
  return message && context.index.messageText(message.messageId);
}

type Resolved<T> = { ok: true; value: T } | { ok: false; error: string; code?: string; target?: string; named?: string[] };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
/** `text` with the checkout's own path made relative, and a leading `cd` into it dropped: where it is checked out is this machine's. */
const repoRelative = (text: string, cwd: string) => text.replace(new RegExp(`${cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[/\\s\`'")])`, "g"), ".").replace(/^cd\s+\.\/?\s*(?:&&|;)\s*/, "");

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
  if (id !== "last error") return /^[CEuq]\d+$/.test(id) ? id : ranLast(ledger.commands.filter((record) => record.command.trim() === id))?.id ?? id;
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

// A lookahead, so every tool name starts its own run: "make lint fails until you pip install mypy" holds two.
const TOOL_RUN = /\b(?=((?:curl|wget|(?:sudo|doas)(?=\s+(?:-\S+\s+)*[a-z][\w.-]*\s+\S)|pip3?|pipx|python[\d.]*\s+-m\s+pip|uv|npm|pnpm|yarn|bun|go|cargo|gem|bundle|composer|make|brew|apt(?:-get)?|dnf|yum|pacman|apk|nix|nix-env)\s[^`;,()]*))/g;
/** The commands a gotcha's text shows: its code spans, and any run of words that starts with a tool's name. */
const commandsIn = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]).concat([...text.matchAll(TOOL_RUN)].map((match) => match[1].split(/\.(?:\s|$)/)[0].trim()));

// Narrow on purpose, each a shape seen more than once (2026-12-10); a small local model tried in their place rejected a
// fifth of the good gotchas (evaluated 2026-12-10).
const SHELL_SLIP = /\bpip(?:e|es|ed|ing)\b[^.;]{0,60}\b(?:tail|head|grep|tee)\b|\b(?:tail|head)'s (?:exit )?status\b|\bbackticks?\b[^.;]{0,80}\b(?:double quotes|command[- ]substitut)|\bcommand[- ]substitut\w*[^.;]{0,40}\bbackticks?\b/i;
const PROGRESS = /\b(?:is|are) now (?:fully |all )?(?:annotated|green|passing|complete|done|fixed|clean)\b|\b(?:green|passing|clean) again\b|\bneeded manual\b|\bI (?:fixed|kept|forgot|had to)\b/i;

/** Why a gotcha would teach later sessions something that is not a fact about the repository, or undefined. */
function gotchaProblem(text: string, failure: LessonEvidence, fix: LessonEvidence, context: ToolContext, cwd: string): string | undefined {
  if (fix.text.length > EVIDENCE_TEXT_MAX) return `${fix.id} is too long to teach (over ${EVIDENCE_TEXT_MAX} characters): a gotcha's fix is one command a later session can run.`;
  const id = [...text.replace(/`[^`]*`/g, " ").matchAll(/\b[CEuq]\d+\b/g)].map((match) => match[0]).find((candidate) => evidenceOf(candidate, context, { anyCommand: true, error: true }) || context.index.messages.some((message) => message.ordinal === candidate));
  if (id) return `a Lesson is read in later sessions, where ${id} means nothing: say what it shows instead.`;
  if (SHELL_SLIP.test(text)) return "a slip with the shell itself (a pipe hiding an exit code, backticks in double quotes) holds in every repository, so it is no Lesson for this one.";
  if (/\b(?:write|edit) tool\b/i.test(text)) return "a slip with the agent's own tools (a file the write tool left without a final newline) holds in every repository: say only what the repository's check needs, or no Lesson.";
  // Round 8: a commit cited as the fix of a failure that was not git's; it records the work, it got past nothing.
  const recordsOnly = fix.text.split(/&&|\|\||[;\n]/).map((part) => part.trim()).filter(Boolean).every((part) => /^(?:cd\s|git\s+(?:-[Cc]\s+\S+\s+)*(?:add|commit)\b)/.test(part));
  if (recordsOnly && !(failure.kind === "command" && /^\s*git\b/.test(failure.text))) return `${fix.id} only records the work (\`${fix.text.slice(0, 120)}\`); a gotcha's fix is the command that got past the failure: cite that one, or no Lesson.`;
  if (PROGRESS.test(text)) return "a gotcha says what fails in this repository and what works instead, not how the work went: leave the progress out, or no Lesson.";
  const commands = [fix.text, ...commandsIn(text)];
  const install = commands.map(packageInstall).find(Boolean);
  if (install) return `installing a tool or package is setup, done once, not a Lesson (\`${install.slice(0, 200)}\`). If the repository runs it without an install (\`go run pkg@version\`, \`npx\`, a script in it), record that way; otherwise no Lesson.`;
  const change = machineChange(fix.text, cwd, homedir());
  if (change) return `a gotcha's fix must work from inside the repository; ${fix.id} changes this machine (\`${change.slice(0, 200)}\`). Record the way that works from the repository (an option, a variable, a script in it), or no Lesson.`;
  const told = commandsIn(text).map((command) => machineChange(command, cwd, homedir())).find(Boolean);
  if (told) return `the text shows \`${told.slice(0, 200)}\`, which changes this machine, even as the command that fails: a later session may run it. Describe that failure in words, and keep the way that works from the repository.`;
  const path = outsidePath(text, cwd, homedir());
  if (path) return `a gotcha holds for the repository on any machine; \`${path}\` is this machine's. Leave it out, or no Lesson.`;
  return undefined;
}

/** Why `named` is not a failure a gotcha can cite, when the record can say: chiefly a pipe that exited 0 (2026-12-10). */
function notAFailure(named: string, context: ToolContext): string | undefined {
  const id = namedId(named, context.ledger);
  if (!/^[CE]\d+$/.test(id)) return undefined;
  const record = context.ledger.commands.find((candidate) => candidate.id === id);
  if (!record && !context.ledger.errors.some((candidate) => candidate.id === id)) return `${id} is not in this session's record.`;
  if (record?.lastExitCode !== 0) return undefined;
  return /\|(?!\|)/.test(record.command.replace(/\|\|/g, "")) ? `${id} exited 0, so it shows no failure: a pipe returns the exit code of its last command, which hides one. Re-run the failing command without the pipe and cite that run.` : `${id} exited 0, so it shows no failure.`;
}

/**
 * The user's words a rule quotes: one quote, or quotes from several messages joined with … (or ...), each checked on its
 * own. A rule that binds after the user changed part of it is spread over two messages (2026-12-10).
 */
/** A quoted part: the user's words in this session (`ordinal`), or a clause carried from the rule being superseded. */
type QuotedPart = { text: string; ordinal?: string };

function quotedParts(asked: string, context: ToolContext, carried: readonly string[] = []): QuotedPart[] | undefined {
  const whole = context.index.resolve(asked);
  if (whole.ok) return [whole.quote];
  const pieces = asked.split(/\s*…\s*|\s+\.\.\.\s+/).filter(Boolean);
  if (pieces.length < 2) return undefined;
  const parts: QuotedPart[] = [];
  for (const piece of pieces) {
    const resolved = context.index.resolve(piece);
    // A carried part is a whole clause of the rule superseded, never a slice of one (a slice can drop its "never").
    const part = resolved.ok ? resolved.quote : carried.some((clause) => sameClause(clause, piece)) ? { text: piece } : undefined;
    if (!part) return undefined;
    parts.push(part);
  }
  // A rule is only ever the user's: carried clauses ride along with at least one of their words from this session.
  return parts.some((part) => part.ordinal) ? parts : undefined;
}

/**
 * The old rule's parts the new rule leaves out, as whole words: none is ever dropped without being named (security
 * re-review). Split by whether the user's quoted words speak about it (`said`): a guard needs two shared words (one, for
 * a guard of one word), so one incidental "test" is not the user's say on "never skip the integration tests".
 */
function droppedParts(parts: readonly string[], pieces: readonly string[], said: ReadonlySet<string>) {
  // Kept only inside one piece: across the … between two, "never … force-push to main" is not the guard (SEC-017).
  const missing = parts.filter((part) => !pieces.some((piece) => within(piece, part)));
  return { touched: missing.filter((part) => touches(part, said)), untouched: missing.filter((part) => !touches(part, said)) };
}
function restates(part: string, said: ReadonlySet<string>): boolean {
  const guard = NEGATION.exec(part);
  if (guard) return said.has([...meaningWords(part.slice(guard.index + guard[0].length))][0] ?? "");
  const shared = sharedWords(part, said).length;
  return shared >= 2 && shared * 2 > meaningWords(part).size;
}
// What the quoted words decide is always touched, so "theirs decide it" and "it still holds" never alternate.
const touches = (part: string, said: ReadonlySet<string>) => restates(part, said) || sharedWords(part, said).length >= (NEGATION.test(part) ? Math.min(2, meaningWords(part).size) : 1);
const sharedWords = (part: string, said: ReadonlySet<string>) => [...meaningWords(part)].filter((word) => said.has(word));

/** What the rule checks can ask: the old rule's words, and whether the model already confirmed a supersede. */
export type RuleChecks = { lookup?: LessonLookup; confirmed?: (target: string, parts: readonly string[]) => boolean };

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
    const why = evidence ? undefined : notAFailure(evidenceId, context);
    if (!evidence) return fail(why?.includes("pipe") ? why : `${why ? `${why.replace(/\.$/, "")}; ` : ""}a gotcha Lesson needs \`evidence\`: the failure, an E<n> or a C<n> that exited non-zero.`);
    const fix = evidenceOf(params.fix?.trim() ?? "", context, { worked: true });
    if (!fix) return fail("a gotcha Lesson needs `fix`: the C<n> of the command that worked instead (exit 0).");
    const problem = gotchaProblem(text, evidence, fix, context, cwd);
    if (problem) return fail(problem);
    return { ok: true, value: { action, type, text, evidence: [evidence], fix: { id: fix.id, text: fix.text }, supersedes } };
  }
  // A rule: the words the correction itself is verified on, so a rule is only ever the user's.
  const old = supersedes ? checks.lookup?.(supersedes) : undefined;
  // Only a rule's clauses are checked or carried: a gotcha's sentence is the agent's, and must not become a rule.
  const oldRule = old?.type === "rule" && typeof old.text === "string" ? old.text.slice(0, LESSON_TEXT_MAX) : undefined;
  const oldClauses = oldRule ? partsOf(oldRule) : [];
  const parts = quotedParts((params.quote ?? params.text ?? "").trim(), context, oldClauses);
  if (!parts) return fail(`a rule Lesson quotes the user: \`quote\` must be a substring of one user message, 12+ characters (or such quotes from several messages, joined with …${oldRule ? `; a whole clause of ${supersedes} may be joined in its own words` : ""}).`);
  const pronoun = /^(it|it's|its|they|they're|that's|that is|this is)\b/i.exec(parts[0].text)?.[1];
  if (pronoun) return fail(`a Lesson is read on its own, where "${pronoun.toLowerCase()}" names nothing: quote from where the user names what the rule is about, or join their earlier words with ….`);
  const cut = contextLeftOut(parts, context);
  if (cut) return fail(cut);
  const quoted = parts.map((part) => part.text).join(" … ");
  // Round 9: the old rule re-quoted from the user's own earlier message is carried too, whoever's words it was once,
  // and as whole parts only, like any carried part: a slice can leave its "never" behind (security re-review SEC-014).
  const repeated = (part: QuotedPart) => Boolean(part.ordinal) && oldRule !== undefined && within(oldRule, part.text);
  const fresh = parts.filter((part) => part.ordinal && !repeated(part));
  if (oldRule && !fresh.length) return fail(`your quote only repeats ${supersedes}: quote the user's words that change it, or there is nothing to supersede.`);
  // A carry is questioned on everything the user's messages say (round 10); a drop is allowed only on the words quoted.
  const heard = new Set(fresh.flatMap((part) => [...meaningWords(userWords(context, part.ordinal!) ?? part.text)]));
  const refusal = oldRule && supersedeRefusal(supersedes!, oldRule, oldClauses, parts.filter((part) => !part.ordinal || repeated(part)), fresh, heard, parts.map((part) => part.text), checks);
  if (refusal) return refusal;
  // The quote and the evidence are the user's new words alone; carried parts are in `text`, for the listener to compare.
  return { ok: true, value: { action, type, text: quoted, quote: fresh.map((part) => part.text).join(" … "), evidence: fresh.map((part) => ({ id: part.ordinal!, kind: "user" as const, text: part.text })), supersedes } };
}

/**
 * Why a superseding rule cannot go yet, naming every part of the old rule it leaves out or carries against the user's
 * quoted words. Seen in every round (2026-12-10): a revision quoted alone lost the rest of the old rule; rounds 8 and 9:
 * the old format, the old "no jargon", carried back beside the words that changed it. A part the quoted words never
 * mention must be carried. One they speak about is the model's to decide, once a refusal has named it: left out, it
 * is dropped; carried, it is kept.
 */
function supersedeRefusal(target: string, oldRule: string, oldParts: string[], carried: QuotedPart[], fresh: QuotedPart[], heard: ReadonlySet<string>, pieces: string[], checks: RuleChecks): Resolved<LessonBody> | undefined {
  const said = meaningWords(fresh.map((part) => part.text).join(" "));
  const named = (part: string) => checks.confirmed?.(target, [part]) ?? false;
  const speaks = (part: string, words: ReadonlySet<string>) => sharedWords(part, words).length >= Math.min(2, meaningWords(part).size);
  const carriedParts = oldParts.filter((part) => carried.some((piece) => within(piece.text, part)));
  // The user's quoted words restate it, or name what a guard forbids: theirs decide it, and naming it earns no keep
  // (round 11: "no jargon" was kept beside "jargon is fine"). Otherwise a question, answered by sending it again.
  const decided = carriedParts.filter((part) => restates(part, said));
  const spoken = carriedParts.filter((part) => !decided.includes(part) && !named(part) && speaks(part, heard));
  const { touched, untouched } = droppedParts(oldParts, pieces, said);
  const unnamed = touched.filter((part) => !named(part));
  if (!decided.length && !spoken.length && !untouched.length && !unnamed.length) return undefined;
  const listed = (list: string[]) => list.map((part) => `"${part.slice(0, 160)}"`).join(" and ");
  const words = (list: string[], from: ReadonlySet<string> = said) => [...new Set(list.flatMap((part) => sharedWords(part, from)))].filter((word, _, all) => !all.some((other) => other !== word && other.split("-").includes(word))).slice(0, 6).join(", ");
  const g = (list: string[]) => (list.length > 1 ? { it: "them", they: "they", holds: "hold", is: "are" } : { it: "it", they: "it", holds: "holds", is: "is" });
  const sentences = [
    untouched.length && `Your quote leaves out ${listed(untouched)}, and the user's quoted words do not mention ${g(untouched).it}, so ${g(untouched).they} still ${g(untouched).holds}: join ${g(untouched).it} to your quote with …, in ${target}'s words, or quote the user's words that change ${g(untouched).it}.`,
    unnamed.length && `Your quote leaves out ${listed(unnamed)}, which the user's quoted words speak about (${words(unnamed)}): if the user changed or withdrew ${g(unnamed).it}, leave ${g(unnamed).it} out and ${g(unnamed).they} ${g(unnamed).is} dropped on your next call; if ${g(unnamed).they} still ${g(unnamed).holds}, join ${g(unnamed).it} with … in ${target}'s words.`,
    decided.length && `Your quote carries ${listed(decided)}, which the user's words speak about (${words(decided)}): theirs decide ${g(decided).it}. Leave ${g(decided).it} out and ${g(decided).they} ${g(decided).is} dropped, or quote the user's words that keep ${g(decided).it}.`,
    spoken.length && `Your quote carries ${listed(spoken)}, which the user's words speak about (${words(spoken, heard)}): if the user changed or withdrew ${g(spoken).it}, ${spoken.every((part) => touches(part, said)) ? `leave ${g(spoken).it} out and ${g(spoken).they} ${g(spoken).is} dropped` : `quote their words that say so, and leave ${g(spoken).it} out`}; if ${g(spoken).they} still ${g(spoken).holds} as written, send ${g(spoken).it} again and ${g(spoken).they} ${g(spoken).is} kept.`,
  ].filter(Boolean);
  return { ok: false, error: `${target} says "${oldRule.slice(0, 300).replace(/[.!]+$/, "")}". ${sentences.join(" ")}`, code: "lesson-drops", target, named: [...unnamed, ...spoken, ...decided] }; // an untouched part earns no drop credit (SEC-019)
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
export function lessonBodyOf(params: LessonRequest, context: ToolContext, credentials: () => SpanCredentials, cwd: string, checks: RuleChecks = {}): Resolved<LessonBody> {
  // Before any check: they are not all linear, and 120k characters once held pi for 42 s (security review SEC-003).
  if (Math.max((params.text ?? "").trim().length, (params.quote ?? "").trim().length) > LESSON_TEXT_MAX) return fail(`a Lesson is at most ${LESSON_TEXT_MAX} characters.`);
  const body = params.kind === "obsolete" ? obsoleteBody(params, context, checks) : params.kind === "lift" ? liftBody(params, context) : recordBody(params, context, cwd, checks);
  if (!body.ok) return body;
  const value = body.value;
  if (Math.max(value.text?.length ?? 0, value.quote?.length ?? 0) > LESSON_TEXT_MAX) return fail(`a Lesson is at most ${LESSON_TEXT_MAX} characters.`);
  const texts = [value.text, value.quote, value.fix?.text, ...value.evidence.map((item) => item.text)].filter((text): text is string => text !== undefined);
  const known = credentials();
  if (texts.some((text) => text === REDACTED_VALUE || scrubCredentials(text, known).redacted > 0)) return fail("the Lesson or its evidence carries a credential; a Lesson is kept beyond this session, so it is never sent.");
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
