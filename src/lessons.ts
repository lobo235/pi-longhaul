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
import { JUDGED_CHARS, liftNamesRule, stemsOf, withdrawsSomething, wordsOf as liftWordsOf } from "./store/lift-words.ts";
import { NAMED_RULE } from "./store/lift-vocabulary.ts";
import { type Governing, headingsAbove, LIST_ITEM, sentenceAround, type Span } from "./widen.ts";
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
/** The newest user message a Lesson this session sent with `text` was quoted from, by its number. */
export function sentFrom(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>, text: string): number | undefined {
  const mine = words(text);
  const numbers = branch.flatMap((entry) => {
    const data = entry.type === "custom" && entry.customType === LESSON_ENTRY_TYPE ? (entry.data as Partial<LessonBody>) : undefined;
    return data?.text && words(data.text) === mine ? (data.evidence ?? []).filter((item) => item.kind === "user").map((item) => Number(item.id.slice(1))) : [];
  });
  return numbers.length ? Math.max(...numbers) : undefined;
}

export function repeatOf(branch: ReadonlyArray<{ type: string; customType?: string; data?: unknown }>, body: LessonBody): string | undefined {
  if (body.action === "obsolete" || !body.text) return undefined;
  const mine = words(body.text);
  const sentHere = branch.flatMap((entry) => (entry.type === "custom" && entry.customType === LESSON_ENTRY_TYPE ? [entry.data as Partial<LessonBody>] : []));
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

// Function words, and the words of talking about rules (round 13: "Change to the lint rule" spoke about every rule).
const COMMON = new Set("about after again also always before both but can change changed does each earlier every from gave give given goes have here into just keep like more must need never none not now only over rule said same says should some standing stay still such than that the their them then there these they this those though please under until update updated used uses want when where which while will with without would your".split(" "));
/** The words that carry a rule's meaning: four letters or more, not common, a plural or third-person -s folded. */
const meaningWords = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu) ?? []).flatMap((word) => [word, ...(word.includes("-") ? word.split("-").filter((piece) => piece.length >= 4) : [])]).filter((word) => !COMMON.has(word)).map((word) => word.replace(/ies$/, "y").replace(/(?<=[^s])s$/, "")).filter((word) => !COMMON.has(word)));

/**
 * The parts of a rule that can be carried on their own: its sentences, its ;-separated parts, and the two sides of
 * ", but" and of ", and" (round 12: two rules in one sentence were one part), and each piece of a … join (round 13);
 * a list heading and its items, joined with ›, are one part. Never a split at a comma, a colon or a dash, which bind a "never", a condition or an example to what it
 * governs (security re-reviews, 2026-12-10). A part that opens with a condition ("only …", "but only …", "except …"),
 * a short restriction ("Hotfixes only."), and one with no words of its own ("No."), belongs to the part before it; a separator inside
 * quotes or backticks is the quoted text's.
 */
function partsOf(rule: string): string[] {
  // A list heading and its items, stored joined with ›, are one part, their sentences included (SEC-033).
  const shielded = rule.replace(/"[^"]*"|“[^”]*”|`[^`]*`|(?:^|(?<=\s…\s))(?:(?!\s…\s)[^])*?\s›\s(?:(?!\s…\s)[^])*/g, (span) => span.replace(/[;.!?,]/g, (char) => SHIELD[char]));
  const pieces = shielded.split(/(\s*;\s*|\s+…\s+|(?<=[.!?])(?<!\.\.\.)\s+(?=[A-Z"“`])|\s*,\s*(?=(?:but|and)\s))/);
  const merged: string[] = [];
  for (let at = 0; at < pieces.length; at += 2) {
    const piece = pieces[at].trim().replace(/^(?:but|and)\s+/i, "");
    const joins = merged.length && (CONDITION.test(piece) || (/\bonly[.!?]*$/i.test(piece) && meaningWords(piece).size <= 2) || meaningWords(piece).size === 0 || meaningWords(merged[merged.length - 1]).size === 0);
    if (joins) merged[merged.length - 1] += pieces[at - 1] + pieces[at];
    else merged.push(pieces[at]);
  }
  return merged.map((part) => part.replace(/[-]/g, (char) => UNSHIELD[char]).trim().replace(/^(?:but|and)\s+/i, "").replace(/[.!]+$/, "").trim()).filter(Boolean);
}
const RESTRICTION = /\b(?:only|just|solely|exclusively|unless|except|excepted|excluded|if|when|whenever|until|after|before|provided|as long as|so long as)\b/i;
const CONDITION = /^(?:except|unless|or|nor|if|only|when|whenever|while|until|after|before|once|provided|as long as|so long as|as soon as|other than)\b/i;
const SHIELD: Record<string, string> = { ";": "", ".": "", "!": "", "?": "", ",": "" };
const UNSHIELD = Object.fromEntries(Object.entries(SHIELD).map(([char, stand]) => [stand, char]));
/** A guard's words: "never", "no", and every "-n't", curly apostrophe included (phones type ’). */
const NEGATION = /\b(?:never|not|no|nor|neither|none|nothing|nobody|without|cannot|avoid|stop|quit|forbidden|banned|prohibited|disallowed|off[- ]limits|nope|nah|rather than|instead of|do not|must not|\w+n['’]t)\b/i;
/** Text as its words alone, so "main" is never found inside "maintenance" (security re-review SEC-015). */
const wordsOf = (text: string) => ` ${text.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim()} `;
const within = (outer: string, inner: string) => wordsOf(outer).includes(wordsOf(inner));
/** Text as stored: case, spacing, the user's ellipses and a closing period aside. */
const heldBy = (oldRule: string, text: string) => within(oldRule, text) && asWritten(oldRule).includes(asWritten(text));
const asWritten = (text: string) => text.toLowerCase().replace(/’/g, "'").replace(/\s*(?:…|\.{3})\s*/g, "... ").replace(/\s+/g, " ").trim().replace(/(?<!\.)[.;]$/, "");
/**
 * The user's pieces of a rule's quote, widened to what governs them (src/widen.ts): each piece becomes its whole
 * sentence, with the sentences right after it that govern it and the headings of the list it is an item of, so a
 * "never", an "only" or a heading cannot be left out by quoting around it (security re-reviews SEC-014, SEC-023,
 * SEC-024). Pieces of one message come in the message's order, overlapping ones merged. A piece that is a slice of the
 * old rule is a carry: it becomes the old rule's whole parts it overlaps, in their words (round 12: widened to the
 * user's sentence it lost its "never", or pulled back the part the user had since withdrawn).
 */
function widened(asked: readonly QuotedPart[], context: ToolContext, oldRule: string | undefined, answered: (sentence: string) => boolean): QuotedPart[] | string | { unsure: string[]; scoped: string[] } {
  const spans = new Map<string, Array<Span & { under: Span[] }>>();
  const unsure = new Set<string>(), scoped = new Set<string>();
  const order: Array<string | QuotedPart> = [];
  const add = (part: QuotedPart) => order.some((entry) => typeof entry !== "string" && entry.text === part.text) || order.push(part);
  for (const asked_ of asked) {
    if (!asked_.ordinal) { add(asked_); continue; }
    // A piece cut after "; and" ends on the model's cut, not the user's words: it reaches no further clause (round 13).
    const part = { ...asked_, ordinal: asked_.ordinal, text: asked_.text.replace(/(?:\s*[;,]\s*(?:and|but|or|nor)?|\s+(?:and|but|or|nor))\s*$/i, "") || asked_.text };
    const message = userWords(context, part.ordinal);
    const found = message === undefined ? null : locate(part.text, message);
    if (!message || !found) return `"${part.text.slice(0, 160)}" is not in the user's message ${part.ordinal} as written: quote their words exactly.`;
    // Which sentence governs it depends on where it is (security re-review SEC-035: "Back then we would deploy on Fridays").
    if (locate(part.text, message.slice(found.index + found[0].length))) return `"${part.text.slice(0, 160)}" appears more than once in the user's message ${part.ordinal}: quote more of the sentence you mean.`;
    const sentence = sentenceAround(message, found.index, found.index + found[0].length, GOVERNING);
    const beside = sentence?.unsure?.trim().replace(/(?<!\.)[.;]$/, "");
    if (beside && !answered(beside) && !asked.some((other) => other.ordinal === part.ordinal && locate(other.text, beside))) unsure.add(beside);
    // Quoted itself, a sentence scoped to the task ("Keep the table for this page only") is asked about too (round 17).
    const whole = sentence && message.slice(sentence.start, sentence.end).trim().replace(/(?<!\.)[.;]$/, "");
    if (whole && ONE_OFF.test(whole) && !answered(whole)) scoped.add(whole);
    // A slice of the old rule is carried as its whole parts, unless the user's sentence around it adds a "never" or a
    // limit those parts lack: then it is their new words (security re-review SEC-023: "Never push … anymore").
    // Held by the old rule as written, its punctuation included: "Only deploy …" is not "Hotfixes only; deploy …" (SEC-044).
    const around = oldRule && heldBy(oldRule, part.text) ? partsAround(part.text, oldRule) : [];
    const said = sentence && message.slice(sentence.start, sentence.end);
    // A sentence the old rule already holds whole adds nothing: its limits are its other parts' (round 14: the "no" of
    // "with no jargon" made "every page ends with …", the other clause, the user's new words).
    const own = said && oldRule && heldBy(oldRule, said) ? partsAround(said, oldRule) : around;
    if (around.length && said && !addsLimit(said, own.join(" "))) { around.forEach((text) => add({ text })); continue; }
    const headings = sentence && headingsAbove(message, sentence.start, GOVERNING.limits);
    if (!sentence || !headings) return `the user's sentence around "${part.text.slice(0, 160)}" ${sentence ? "is too far below its list's heading" : "is longer than a Lesson"}: quote words from a shorter one.`;
    const item = LIST_ITEM.exec(message.slice(sentence.start, sentence.start + 16));
    if (!spans.has(part.ordinal)) { spans.set(part.ordinal, []); order.push(part.ordinal); }
    spans.get(part.ordinal)!.push({ start: sentence.start + (item?.[0].length ?? 0), end: sentence.end, under: headings });
  }
  if (unsure.size || scoped.size) return { unsure: [...unsure], scoped: [...scoped] };
  return order.flatMap((entry) => {
    if (typeof entry !== "string") return [entry];
    const message = userWords(context, entry)!;
    // A sentence's closing period is dropped, as a quote leaves it; a ? or ! is kept, it can be what the words mean.
    // A clause after "; and" starts on the join, not on its words (round 14: "and every service gets a healthcheck").
    const wordsAt = (span: Span) => message.slice(span.start, span.end).replace(/\s+/g, " ").trim().replace(/(?<!\.)[.;]$/, "").replace(/^and\s+(?=\S)/i, "");
    // Stored, the user's own … and › are no joins of the rule's (SEC-038, SEC-040); their quoted words keep them.
    const textAt = (span: Span) => wordsAt(span).replace(/\s*(?:…|\.{3})\s*/g, "... ").replace(/\s*›\s*/g, " > ").trim();
    // A list's headings and the items quoted under exactly those headings are one piece, joined with ›, so no part check
    // can carry an item without its heading (SEC-033); a sentence outside the list is no item of it (SEC-037).
    const groups = new Map<string, { headings: Span[]; items: Span[] }>();
    const plain: Span[] = [];
    const mergeInto = (list: Span[], span: Span) => { const last = list[list.length - 1]; if (last && span.start <= last.end) last.end = Math.max(last.end, span.end); else list.push({ start: span.start, end: span.end }); };
    for (const span of spans.get(entry)!.sort((left, right) => left.start - right.start)) {
      if (!span.under.length) { mergeInto(plain, span); continue; }
      const key = span.under.map((heading) => `${heading.start}-${heading.end}`).join(",");
      if (!groups.has(key)) groups.set(key, { headings: span.under, items: [] });
      mergeInto(groups.get(key)!.items, span);
    }
    // The model quoted a heading itself: it is in its list's piece already.
    const headingSpans = [...groups.values()].flatMap((group) => group.headings);
    const pieces: Array<{ at: number; part: QuotedPart }> = [
      ...[...groups.values()].map((group) => ({ at: group.headings[0].start, part: { ordinal: entry, text: [...group.headings, ...group.items].map(textAt).join(" › "), words: group.items.map(wordsAt) } })),
      ...plain.filter((span) => !headingSpans.some((heading) => span.start < heading.end && span.end > heading.start))
        .map((span) => ({ at: span.start, part: { ordinal: entry, text: textAt(span), words: [wordsAt(span)] } })),
    ];
    return pieces.sort((left, right) => left.at - right.at).map((piece) => piece.part);
  });
}

const LIMIT = new RegExp(`${NEGATION.source}|${RESTRICTION.source}`, "gi");
const limitsOf = (text: string) => new Set([...text.toLowerCase().replace(/’/g, "'").matchAll(LIMIT)].map((match) => match[0]));
/** Whether `sentence` holds a "never" or a restriction word that `parts` do not. */
function addsLimit(sentence: string, parts: string): boolean {
  const theirs = limitsOf(parts);
  return [...limitsOf(sentence)].some((word) => !theirs.has(word));
}

/** The parts of `oldRule` (partsOf) that a slice of it overlaps, by their words' place in the rule. */
function partsAround(slice: string, oldRule: string): string[] {
  const rule = wordsOf(oldRule);
  const place = (text: string, from: number) => { const words = wordsOf(text); const start = rule.indexOf(words, from); return start < 0 ? undefined : { start, end: start + words.length - 1 }; };
  const piece = place(slice, 0);
  if (!piece) return [];
  let from = 0;
  return partsOf(oldRule).filter((part) => {
    const span = place(part, from);
    if (!span) return false;
    from = span.end - 1;
    return span.start < piece.end - 1 && span.end - 1 > piece.start;
  });
}

/**
 * When a neighbouring sentence belongs with a quoted one (src/widen.ts): one after it that opens with a "never" or a
 * condition, one before it that ends in ":", a fragment either side ("Hotfixes and docs only.", "Not on Fridays."),
 * the one before a quoted sentence that opens with "or", "nor" or another condition ("But only …"), and an inline list's
 * lead whose words before the colon hold a "never" or a restriction.
 */
/** A one-off: "for this change only", "this time", "just once" (not "just once a day", a rate). It governs nothing (round 15). */
const ONE_OFF = /\b(?:for|on|in) this (?:change|task|commit|fix|pr|run|one|time)\b|\b(?:for|on|in) this (?:page|file|service|branch|module|report) only\b|\b(?:change[sd]?|changing|touch(?:es|ed|ing)?|edit(?:s|ed|ing)?|modif(?:y|ies|ied|ying)|update[sd]?|updating|alter(?:s|ed|ing)?)\s+(?:[\w'-]+\s+){0,3}?for this(?=[\s.!]*$)|\bthis (?:time(?! of)|once)\b|\bjust once(?!\s+(?:a|an|per|every)\b)/i;
const ONE_OFF_SCOPE = new RegExp(String.raw`(?:\bonly\s+)?(?:${ONE_OFF.source})(?:\s+only\b)?`, "gi");
const GOVERNING: Governing = {
  governs: (sentence) => { const lead = opening(sentence); return !ONE_OFF.test(sentence) && (NEGATION.exec(lead)?.index === 0 || CONDITION.test(lead) || fragment(sentence)); },
  leadsIn: (sentence) => /:\s*$/.test(sentence) || fragment(sentence),
  follows: (sentence) => !ONE_OFF.test(sentence) && CONDITION.test(unjoined(opening(sentence))), // "Or …", "But only …"; an "Also, …" is a rule of its own
  // A one-off with a limit of its own, outside its "only": for that change, or for good? Word lists guessed both ways
  // ("Just not this time, and never on prod.", "Also, for this change only, you don't need to run the tests."), so the
  // model is asked (SEC-049).
  unsure: (sentence) => ONE_OFF.test(sentence) && GOVERNING.limits(sentence.replace(ONE_OFF_SCOPE, " ")),
  limits: (lead) => NEGATION.test(lead) || RESTRICTION.test(lead),
};
const opening = (sentence: string) => sentence.trim().replace(/^[^\p{L}\p{N}]+/u, "");
/**
 * A sentence of a word or two with a "never" or an "only" anywhere in it ("Absolutely not.", "Fridays: never.", "Hotfixes
 * only, though."), or a conjunction it opens on ("Before a review."), or up to three words ending on "only" ("Staging
 * and preview only."). "lint before you commit" is an instruction of its own, and "Two rules: …, stdlib only" a lead.
 */
function fragment(sentence: string): boolean {
  if (ONE_OFF.test(sentence)) return false;
  if (/^\W*(?:also|plus|additionally)\b/i.test(sentence) && !NEGATION.test(sentence) && !RESTRICTION.test(sentence)) return false; // a rule of its own
  const size = distinct(meaningWords(sentence)).length, lead = unjoined(opening(sentence));
  if (size <= 2 && (NEGATION.test(sentence) || /\b(?:only|just|solely|exclusively|excepted|excluded)\b/i.test(sentence) || RESTRICTION.exec(lead)?.index === 0)) return true;
  return size <= 3 && !/:/.test(sentence) && /\b(?:only|excepted|excluded|aside)\W*$/i.test(sentence);
}

/** Where a quote's words are in a message, however its spaces and line breaks fall, as the quote check finds them. */
const locate = (text: string, message: string) => new RegExp(text.trim().split(/\s+/).map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+")).exec(message);
const unjoined = (clause: string) => clause.trim().replace(/^(?:but|and)\s+/i, "");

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
// A tool fetched from this machine's own package set, or a PATH into its directories: what this machine lacks and
// where it gets it, never the repository's own way (`nix develop`, `go run pkg@version`). Round 12: 22 of 65 gotchas.
const HOST_FETCH = /\bnix\s+(?:shell|run)\b[^;&|`\n]*?\bnixpkgs#[\w.-]+|\bnix-shell\b[^;&|`\n]*?\s-p\s+[\w.-]+|\bPATH=["']?(?:\$\(|\$\{?(?:HOME|GOPATH)\b|~)[^\s:"']*/;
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
  const fetched = HOST_FETCH.exec(text)?.[0];
  if (fetched) return `a tool fetched from this machine's packages (\`${fetched.slice(0, 200)}\`) is this machine's setup, not a fact about the repository: another machine has its own tools. If the repository runs the tool itself (\`go run pkg@version\`, \`npx\`, \`nix develop\`, a script or a target in it), record that way; otherwise no Lesson.`;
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
/** A heading is in the rule's text, never its evidence: `words` are the items under it, the user's quote (round 12). */
type QuotedPart = { text: string; ordinal?: string; words?: string[] };

function quotedParts(asked: string, context: ToolContext, carried: readonly string[] = []): QuotedPart[] | undefined {
  const whole = context.index.resolve(asked);
  if (whole.ok) return [whole.quote];
  const pieces = asked.split(/\s*…\s*|\s+\.\.\.\s+/).filter(Boolean);
  if (pieces.length < 2) return undefined;
  const parts: QuotedPart[] = [];
  for (let at = 0; at < pieces.length; ) {
    const resolved = context.index.resolve(pieces[at]);
    // A carried part is a whole clause of the rule superseded, never a slice of one (a slice can drop its "never").
    const part = resolved.ok ? resolved.quote : carried.some((clause) => sameClause(clause, pieces[at])) ? { text: pieces[at] } : undefined;
    if (!part) return undefined;
    parts.push(part);
    at++;
  }
  // A rule is only ever the user's: carried clauses ride along with at least one of their words from this session.
  return parts.some((part) => part.ordinal) ? parts : undefined;
}

/** The first piece of a quote that is no user's words and only a piece of one of the old rule's parts. */
function sliceOf(asked: string, parts: readonly string[], context: ToolContext): { piece: string; part: string } | undefined {
  for (const piece of asked.split(/\s*…\s*|\s+\.\.\.\s+/).filter(Boolean)) {
    if (context.index.resolve(piece).ok) continue;
    const part = parts.find((candidate) => within(candidate, piece) && !sameClause(candidate, piece));
    if (part) return { piece, part };
  }
  return undefined;
}

/**
 * The old rule's parts the new rule leaves out, as whole words: none is ever dropped without being named (security
 * re-review). Split by whether the user's quoted words speak about it (`said`): a guard needs two shared words (one, for
 * a guard of one word), so one incidental "test" is not the user's say on "never skip the integration tests".
 */
function droppedParts(parts: readonly string[], pieces: readonly string[], said: ReadonlySet<string>) {
  // Kept only inside one piece: across the … between two, "never … force-push to main" is not the guard (SEC-017).
  // and inside one sentence or part of it: widened, "…now or never. Force-push to main…" is not the guard either.
  const units = pieces.flatMap((piece) => partsOf(piece));
  // A unit that withdraws the part by name ("forget the never-deploy-on-Fridays rule") holds its words, not the part.
  const missing = parts.filter((part) => !units.some((unit) => within(unit, part) && !liftNamesRule(unit, part)));
  return { touched: missing.filter((part) => touches(part, said)), untouched: missing.filter((part) => !touches(part, said)) };
}
// A guard leaves only when the model, asked, leaves it out: word overlap cannot tell "force-push to feature branches is
// fine" from withdrawing "never force-push to main" (security re-review SEC-010). Other parts the quoted words mostly
// restate ("Last reviewed: YYYY-MM" beside "Reviewed: YYYY-MM-DD") are the user's to decide.
/** A guard or a limit: what it forbids or bounds leaves only by the two-way question, never on shared words. */
const limiting = (part: string) => NEGATION.test(part) || RESTRICTION.test(part) || CONDITION.test(unjoined(part));
/**
 * The user's message names this guard by its one limit: "Forget the no-jargon rule" for "… with no jargon" (round 16),
 * the negation joined to the word it forbids. A rule named on another word it shares ("the staging-deploy rule" for
 * "never deploy on Fridays to prod") is no such name (SEC-031), and a guard with two limits keeps the other.
 */
function namesItsLimit(whole: string, part: string): boolean {
  const message = whole.slice(0, JUDGED_CHARS); // what lift-words judges a withdrawal on (SEC-055)
  const limits = [...part.matchAll(new RegExp(NEGATION.source, "gi"))];
  if (limits.length !== 1 || RESTRICTION.test(part)) return false;
  const limit = part.slice(limits[0].index!);
  const object = /^[^\p{L}\p{N}]*([\p{L}\p{N}][\w'-]*)/u.exec(limit.slice(limits[0][0].length).replace(/^\s+(?:a|an|the|any)\s+/i, " "))?.[1];
  if (!object) return false;
  const stem = stemsOf(object.toLowerCase())[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = new RegExp(String.raw`\b${limits[0][0].replace(/\s+/g, "[\\s-]+")}[\s-]+${stem}`, "i");
  const stemsIn = (text: string) => new Set(namingWords(text).flatMap((word) => stemsOf(word)));
  const covers = (words: string[], forms: ReadonlySet<string>) => words.every((word) => NEGATION.test(word) || stemsOf(word).some((form) => forms.has(form)));
  // The name and the limit cover each other, word for word ("the never-deploy-by-hand rule" is not "never deploy on
  // Fridays", nor "the never-deploy-on-Fridays rule" "never deploy to EU on Fridays"), and the clause that names it
  // says nothing else ("For hotfixes, forget …", "… rule during the freeze"): any other word may scope the withdrawal,
  // and the withdrawal question decides it (SEC-051, SEC-052).
  const limitWords = namingWords(limit).filter((word) => !/^(?:anywhere|ever|again|all|whatsoever)$/.test(word));
  return [...message.matchAll(NAMED_RULE)].some((name) => {
    const at = named.exec(name[0]);
    if (!at) return false;
    const from = name.index! + at.index, to = name.index! + name[0].length;
    const nameText = message.slice(from, to);
    const clauseStart = Math.max(...[".", "!", "?", ";", "\n"].map((mark) => message.lastIndexOf(mark, from - 1))) + 1;
    const rest = message.slice(to);
    const clauseEnd = to + rest.search(/[.!?;:\n]|$/);
    const said = namingWords(`${message.slice(clauseStart, from)} ${message.slice(to, clauseEnd)}`).filter((word) => !WITHDRAWING.test(word));
    // Past its clause, to the end of the paragraph (a colon's list, an ellipsis, "Hotfixes only."), a scope word still
    // scopes it; a reason does not ("…: engineers read these docs").
    // A list a colon opens after a blank line is still its paragraph's.
    const [paragraph = "", next = ""] = rest.split(/\n\s*\n/, 2);
    const scoped = (/:\s*$/.test(paragraph) ? `${paragraph} ${next}` : paragraph).toLowerCase().match(/[\p{L}\p{N}]+/gu)?.some((word) => SCOPE_WORD.test(word) || SCOPE_PAST.test(word));
    return !said.length && !scoped && covers(namingWords(nameText), stemsIn(part)) && covers(limitWords, stemsIn(nameText));
  });
}
/** Words that can name or scope a rule: lift-words' content words, any scope word, and a short word such as "EU". */
const SCOPE_WORD = /^(?:for|on|in|at|during|until|till|except|unless|if|when|whenever|but|only|after|before|between|beyond|within|while|where)$/;
/** Past the clause, these scope it too ("; hotfixes are exempt", ". Outside prod, that is."), SEC-052. */
const SCOPE_PAST = /^(?:exempt(?:ed)?|except(?:ed|ing)?|excluding|outside|inside|just|solely|exclusively|besides|apart|aside|other|not)$/;
const SMALL_WORD = new Set(["a", "an", "i", "me", "we", "us", "my", "it", "is", "to", "of", "by", "as", "so", "or", "no", "do", "be", "up", "ok", "oh"]);
const WITHDRAWING = /^(?:drop|dropped|remove|removed|retire|retired|delete|deleted)$/;
function namingWords(text: string): string[] {
  // A short word in capitals names something ("US", "IT"), whatever it spells in lower case.
  return (text.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => /^\p{Lu}{2}$/u.test(word) && word !== "OK").map((word) => word.toLowerCase())
    .concat((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => SCOPE_WORD.test(word) || (word.length >= 3 ? liftWordsOf(word).length > 0 : !SMALL_WORD.has(word))));
}
/**
 * The user's words that put a word of a part that is no guard under a "no" or a "never" ("no panics" against "it may
 * panic on a read error", round 15), if any. A guard is never asked so.
 */
function negation(part: string, saidText: string): string | undefined {
  if (limiting(part)) return undefined;
  for (const word of sharedWords(part, meaningWords(saidText))) {
    const stem = word.split("-")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Before the word ("Nothing in this repo may panic") or after it ("Panics are banned"), SEC-050.
    const found = new RegExp(String.raw`(?:${NEGATION.source})\s+(?:[\w'/-]+\s+){0,4}?${stem}(?:e?s)?\b|\b${stem}(?:e?s)?\s+(?:is|are)\s+(?:banned|forbidden|prohibited|not allowed|off[- ]limits)\b`, "i").exec(saidText);
    if (found) return found[0];
  }
  return undefined;
}
function restates(part: string, said: ReadonlySet<string>): boolean {
  return !limiting(part) && mostlySaid(part, said); // a guard or a limit: the question decides (SEC-010)
}
function mostlySaid(part: string, said: ReadonlySet<string>): boolean {
  const shared = sharedWords(part, said).length;
  return shared >= 2 && shared * 2 > distinct(meaningWords(part)).length;
}
// A non-guard part is touched on one shared word, so one the quoted words restate is always touched when left out.
const touches = (part: string, said: ReadonlySet<string>) => sharedWords(part, said).length >= (NEGATION.test(part) ? Math.min(2, distinct(meaningWords(part)).length) : 1);
function sharedWords(part: string, said: ReadonlySet<string>): string[] {
  const matched = distinct(meaningWords(part)).filter((word) => said.has(word) || word.split("-").some((piece) => said.has(piece)));
  // However either side spelled it, "force push" and "force-push" are one word (security re-review SEC-010, FP1).
  const joined = [...said].filter((word) => word.includes("-")).map((word) => word.split("-"));
  return matched.filter((word, at) => !matched.slice(0, at).some((earlier) => joined.some((pieces) => pieces.includes(earlier) && pieces.includes(word))));
}
/** The words of a set counted once: "force-push" and its pieces "force" and "push" are one word (SEC-010). */
const distinct = (words: ReadonlySet<string>) => [...words].filter((word) => ![...words].some((other) => other !== word && other.split("-").includes(word)));

/** What the rule checks can ask: the old rule's words, and whether the model already confirmed a supersede. */
/** `sentFrom`: the newest user message a Lesson this session sent with these words quoted, as its number, if one did. */
/** The key a one-off question is recorded under; no Lesson id. */
const ONE_OFF_TARGET = "one-off";
/** What the Lessons store keeps of a Lesson's evidence (the wiki: 10 items). */
const EVIDENCE_ITEMS = 10;
export type RuleChecks = { lookup?: LessonLookup; confirmed?: (target: string, parts: readonly string[]) => boolean; sentFrom?: (text: string) => number | undefined };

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
  if (step) return fail(`"${step.text.slice(0, 160)}" is a step of the user's task, not a standing rule: a rule is what holds beyond this task. Quote where the user states the rule, or record nothing.`);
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

/**
 * Why a superseding rule cannot go yet, naming every part of the old rule it leaves out or carries against the user's
 * quoted words. Seen in every round (2026-12-10): a revision quoted alone lost the rest of the old rule; rounds 8 and 9:
 * the old format, the old "no jargon", carried back beside the words that changed it. A part the quoted words never
 * mention must be carried. One they speak about is the model's to decide, once a refusal has named it: left out, it
 * is dropped; carried, it is kept.
 */
function supersedeRefusal(target: string, oldRule: string, oldParts: string[], carried: QuotedPart[], fresh: QuotedPart[], heard: ReadonlySet<string>, withdrawal: ReadonlyMap<string, string>, pieces: string[], checks: RuleChecks): Resolved<LessonBody> | undefined {
  const saidText = fresh.flatMap((part) => part.words ?? [part.text]).join(" … ");
  const said = meaningWords(saidText);
  // Withdrawn without a question: a part the user's message withdraws by name and their quoted words name too (two
  // shared words). Never a guard or a limit: a message that withdraws something else names one on a shared word, so
  // the two-way question decides it (SEC-031).
  const withdrawn = [...withdrawal].filter(([part, message]) => (!limiting(part) && sharedWords(part, said).length >= 2) || namesItsLimit(message, part)).map(([part]) => part);
  const named = (part: string) => checks.confirmed?.(target, [part]) ?? false;
  const speaks = (part: string, words: ReadonlySet<string>) => sharedWords(part, words).length >= Math.min(2, distinct(meaningWords(part)).length);
  const carriedParts = oldParts.filter((part) => carried.some((piece) => within(piece.text, part)));
  // The user's quoted words restate it, or name what a guard forbids: theirs decide it, and naming it earns no keep
  // (round 11: "no jargon" was kept beside "jargon is fine"). Otherwise a question, answered by sending it again.
  const decided = carriedParts.filter((part) => withdrawn.includes(part) || restates(part, said));
  // A guard carried back against the user's own withdrawal of it is asked about with their words (round 14: "no jargon"
  // carried beside "Forget the no-jargon rule"); asked once in the other direction is no answer to this one.
  // Only a guard the quoted words mostly restate: one sharing a word with a message that withdraws something else is
  // not asked whether it was withdrawn (SEC-031).
  const asked = (part: string) => named(part) || named(`keep:${part}`) || named(`answer:${part}`); // asked either way, it is answered
  // Left out after that question, it is dropped: put back later beside a part a refusal named, it is no answer (round 15).
  const stuck = carriedParts.filter((part) => !decided.includes(part) && withdrawal.has(part) && named(`drop:${part}`));
  const against = carriedParts.filter((part) => !decided.includes(part) && !stuck.includes(part) && withdrawal.has(part) && mostlySaid(part, said) && !named(`keep:${part}`));
  // A part that is no guard, whose words the user's put under a "no" or a "never": asked with those words, kept when
  // sent again ("Don't release on Fridays" is no withdrawal of "Sign every release", SEC-045).
  const negated = carriedParts.flatMap((part) => { const words = !decided.includes(part) && !stuck.includes(part) && !against.includes(part) && !named(`answer:${part}`) && negation(part, saidText); return words ? [[part, words] as const] : []; });
  const spoken = carriedParts.filter((part) => !decided.includes(part) && !against.includes(part) && !negated.some(([other]) => other === part) && !asked(part) && speaks(part, heard));
  const { touched, untouched } = droppedParts(oldParts.filter((part) => !withdrawn.includes(part)), pieces, said);
  const unnamed = touched.filter((part) => !asked(part));
  if (!decided.length && !spoken.length && !against.length && !negated.length && !stuck.length && !untouched.length && !unnamed.length) return undefined;
  const answered = touched.filter((part) => withdrawal.has(part) && named(`keep:${part}`)).map((part) => `drop:${part}`);
  const listed = (list: string[]) => list.map((part) => `"${part.slice(0, 160)}"`).join(" and ");
  const words = (list: string[], from: ReadonlySet<string> = said) => [...new Set(list.flatMap((part) => sharedWords(part, from)))].filter((word, _, all) => !all.some((other) => other !== word && other.split("-").includes(word))).slice(0, 6).join(", ");
  const g = (list: string[]) => (list.length > 1 ? { it: "them", they: "they", holds: "hold", is: "are" } : { it: "it", they: "it", holds: "holds", is: "is" });
  const sentences = [
    untouched.length && `Your quote leaves out ${listed(untouched)}, and the user's quoted words do not mention ${g(untouched).it}, so ${g(untouched).they} still ${g(untouched).holds}: join ${g(untouched).it} to your quote with …, in ${target}'s words, or quote the user's words that change ${g(untouched).it}.`,
    unnamed.length && `Your quote leaves out ${listed(unnamed)}, which the user's quoted words speak about (${words(unnamed)}): if the user changed or withdrew ${g(unnamed).it}, leave ${g(unnamed).it} out and ${g(unnamed).they} ${g(unnamed).is} dropped on your next call; if ${g(unnamed).they} still ${g(unnamed).holds}, join ${g(unnamed).it} with … in ${target}'s words.`,
    decided.length && `Your quote carries ${listed(decided)}, which the user's words speak about (${words(decided, heard)}): theirs decide ${g(decided).it}. Leave ${g(decided).it} out and ${g(decided).they} ${g(decided).is} dropped, or quote the user's words that keep ${g(decided).it}.`,
    stuck.length && `Your quote carries ${listed(stuck)} again: asked whether the user's message withdraws ${g(stuck).it}, you left ${g(stuck).it} out, so ${g(stuck).they} ${g(stuck).is} dropped. Leave ${g(stuck).it} out; the user's own words keep what of ${g(stuck).it} still holds.`,
    against.length && `Your quote carries ${listed(against)}, which the user's message may withdraw ("${withdrawal.get(against[0])!.slice(0, 160)}"): if it does, leave ${g(against).it} out, and the user's own words keep what of ${g(against).it} still holds; if it does not, send ${g(against).it} again and ${g(against).they} ${g(against).is} kept.`,
    ...negated.map(([part, words]) => `Your quote carries "${part.slice(0, 160)}", which the user's words put under "${words}": if that withdraws it, leave it out and it is dropped; if it still holds beside their words, send it again and it is kept.`),
    spoken.length && `Your quote carries ${listed(spoken)}, which the user's words speak about (${words(spoken, heard)}): if the user changed or withdrew ${g(spoken).it}, ${spoken.every((part) => touches(part, said)) ? `leave ${g(spoken).it} out and ${g(spoken).they} ${g(spoken).is} dropped` : `quote their words that say so, and leave ${g(spoken).it} out`}; if ${g(spoken).they} still ${g(spoken).holds} as written, send ${g(spoken).it} again and ${g(spoken).they} ${g(spoken).is} kept.`,
  ].filter(Boolean);
  return { ok: false, error: `${target} says "${oldRule.slice(0, 300).replace(/[.!]+$/, "")}". ${sentences.join(" ")}`, code: "lesson-drops", target, named: [...unnamed, ...spoken, ...decided, ...against.map((part) => `keep:${part}`), ...negated.map(([part]) => `answer:${part}`), ...answered] }; // an untouched part earns no drop credit (SEC-019)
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
  const body = params.kind === "obsolete" ? obsoleteBody(params, context, checks) : params.kind === "lift" ? liftBody(params, context, checks) : recordBody(params, context, cwd, checks);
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
