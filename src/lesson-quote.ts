/** A rule's quote: the user's words it widens to, the parts a rule splits into, and the words that limit one. */

import { type Governing, headingsAbove, LIST_ITEM, sentenceAround, type Span } from "./widen.ts";
import type { ToolContext } from "./tool-context.ts";

// Function words, and the words of talking about rules (round 13: "Change to the lint rule" spoke about every rule).
const COMMON = new Set("about after again also always before both but can change changed does each earlier every from gave give given goes have here into just keep like more must need never none not now only over rule said same says should some standing stay still such than that the their them then there these they this those though please under until update updated used uses want when where which while will with without would your".split(" "));
/** The words that carry a rule's meaning: four letters or more, not common, a plural or third-person -s folded. */
export const meaningWords = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu) ?? []).flatMap((word) => [word, ...(word.includes("-") ? word.split("-").filter((piece) => piece.length >= 4) : [])]).filter((word) => !COMMON.has(word)).map((word) => word.replace(/ies$/, "y").replace(/(?<=[^s])s$/, "")).filter((word) => !COMMON.has(word)));

/**
 * The parts of a rule that can be carried on their own: its sentences, its ;-separated parts, and the two sides of
 * ", but" and of ", and" (round 12: two rules in one sentence were one part), and each piece of a … join (round 13);
 * a list heading and its items, joined with ›, are one part. Never a split at a comma, a colon or a dash, which bind a "never", a condition or an example to what it
 * governs (security re-reviews, 2026-12-10). A part that opens with a condition ("only …", "but only …", "except …"),
 * a short restriction ("Hotfixes only."), and one with no words of its own ("No."), belongs to the part before it; a separator inside
 * quotes or backticks is the quoted text's.
 */
export function partsOf(rule: string): string[] {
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
  return merged.map((part) => part.replace(/[\uE000-\uE004]/g, (char) => UNSHIELD[char]).trim().replace(/^(?:but|and)\s+/i, "").replace(/[.!]+$/, "").trim()).filter(Boolean);
}
export const RESTRICTION = /\b(?:only|just|solely|exclusively|unless|except|excepted|excluded|if|when|whenever|until|after|before|provided|as long as|so long as)\b/i;
export const CONDITION = /^(?:except|unless|or|nor|if|only|when|whenever|while|until|after|before|once|provided|as long as|so long as|as soon as|other than)\b/i;
const SHIELD: Record<string, string> = { ";": "\uE000", ".": "\uE001", "!": "\uE002", "?": "\uE003", ",": "\uE004" };
const UNSHIELD = Object.fromEntries(Object.entries(SHIELD).map(([char, stand]) => [stand, char]));
/** A guard's words: "never", "no", and every "-n't", curly apostrophe included (phones type ’). */
export const NEGATION = /\b(?:never|not|no|nor|neither|none|nothing|nobody|without|cannot|avoid|stop|quit|forbidden|banned|prohibited|disallowed|off[- ]limits|nope|nah|rather than|instead of|do not|must not|\w+n['’]t)\b/i;
/** Text as its words alone, so "main" is never found inside "maintenance" (security re-review SEC-015). */
const wordsOf = (text: string) => ` ${text.toLowerCase().replace(/’/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim()} `;
export const within = (outer: string, inner: string) => wordsOf(outer).includes(wordsOf(inner));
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
export function widened(asked: readonly QuotedPart[], context: ToolContext, oldRule: string | undefined, answered: (sentence: string) => boolean): QuotedPart[] | string | { unsure: string[]; scoped: string[] } {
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
export function addsLimit(sentence: string, parts: string): boolean {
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

/** A one-off: "for this change only", "this time", "just once" (not "just once a day", a rate). It governs nothing (round 15). */
const ONE_OFF = /\b(?:for|on|in) this (?:change|task|commit|fix|pr|run|one|time)\b|\b(?:for|on|in) this (?:page|file|service|branch|module|report) only\b|\b(?:change[sd]?|changing|touch(?:es|ed|ing)?|edit(?:s|ed|ing)?|modif(?:y|ies|ied|ying)|update[sd]?|updating|alter(?:s|ed|ing)?)\s+(?:[\w'-]+\s+){0,3}?for this(?=[\s.!]*$)|\bthis (?:time(?! of)|once)\b|\bjust once(?!\s+(?:a|an|per|every)\b)/i;
const ONE_OFF_SCOPE = new RegExp(String.raw`(?:\bonly\s+)?(?:${ONE_OFF.source})(?:\s+only\b)?`, "gi");
/**
 * When a neighbouring sentence belongs with a quoted one (src/widen.ts): one after it that opens with a "never" or a
 * condition, one before it that ends in ":", a fragment either side ("Hotfixes and docs only.", "Not on Fridays."),
 * the one before a quoted sentence that opens with "or", "nor" or another condition ("But only …"), and an inline list's
 * lead whose words before the colon hold a "never" or a restriction.
 */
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
export const unjoined = (clause: string) => clause.trim().replace(/^(?:but|and)\s+/i, "");

const sameClause = (left: string, right: string) => left.toLowerCase().replace(/[.!]+$/, "").trim() === right.toLowerCase().replace(/[.!]+$/, "").trim();

/** The words the user typed in message `ordinal`: a skill block in it is the skill author's text (security.md T2). */
export function userWords(context: ToolContext, ordinal: string): string | undefined {
  const message = context.index.messages.find((candidate) => candidate.ordinal === ordinal);
  return message && context.index.messageText(message.messageId);
}

/** A quoted part: the user's words in this session (`ordinal`), or a clause carried from the rule being superseded. */
/** A heading is in the rule's text, never its evidence: `words` are the items under it, the user's quote (round 12). */
export type QuotedPart = { text: string; ordinal?: string; words?: string[] };

/**
 * The user's words a rule quotes: one quote, or quotes from several messages joined with … (or ...), each checked on its
 * own. A rule that binds after the user changed part of it is spread over two messages (2026-12-10).
 */
export function quotedParts(asked: string, context: ToolContext, carried: readonly string[] = []): QuotedPart[] | undefined {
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
export function sliceOf(asked: string, parts: readonly string[], context: ToolContext): { piece: string; part: string } | undefined {
  for (const piece of asked.split(/\s*…\s*|\s+\.\.\.\s+/).filter(Boolean)) {
    if (context.index.resolve(piece).ok) continue;
    const part = parts.find((candidate) => within(candidate, piece) && !sameClause(candidate, piece));
    if (part) return { piece, part };
  }
  return undefined;
}
export const distinct = (words: ReadonlySet<string>) => [...words].filter((word) => ![...words].some((other) => other !== word && other.split("-").includes(word)));
