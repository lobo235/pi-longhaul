/** A supersede: which of the old rule's parts the new rule drops, and the questions that decide each. */

import { CONDITION, distinct, meaningWords, NEGATION, partsOf, type QuotedPart, RESTRICTION, unjoined, within } from "./lesson-quote.ts";
import type { LessonBody, Resolved, RuleChecks } from "./lessons.ts";
import { NAMED_RULE } from "./store/lift-vocabulary.ts";
import { JUDGED_CHARS, liftNamesRule, stemsOf, wordsOf as liftWordsOf } from "./store/lift-words.ts";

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
  // Withdrawn by name in the quote, it is spoken about, so asked: "never-deploy-on-Fridays" is one word to `touches` (SEC-056).
  const spoken = (part: string) => touches(part, said) || units.some((unit) => within(unit, part) && liftNamesRule(unit, part));
  return { touched: missing.filter(spoken), untouched: missing.filter((part) => !spoken(part)) };
}
// A guard leaves only when the model, asked, leaves it out: word overlap cannot tell "force-push to feature branches is
// fine" from withdrawing "never force-push to main" (security re-review SEC-010). Other parts the quoted words mostly
// restate ("Last reviewed: YYYY-MM" beside "Reviewed: YYYY-MM-DD") are the user's to decide.
/** A guard or a limit: what it forbids or bounds leaves only by the two-way question, never on shared words. */
export const limiting = (part: string) => NEGATION.test(part) || RESTRICTION.test(part) || CONDITION.test(unjoined(part));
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

/** The sentence of `message` that withdraws `part` by name, as the question quotes it; the message's start if none does. */
const withdrawingSentence = (message: string, part: string) =>
  message.slice(0, JUDGED_CHARS).split(/(?<=[.!?])\s+|\n+/).find((sentence) => liftNamesRule(sentence, part)) ?? message;

/**
 * Why a superseding rule cannot go yet, naming every part of the old rule it leaves out or carries against the user's
 * quoted words. Seen in every round (2026-12-10): a revision quoted alone lost the rest of the old rule; rounds 8 and 9:
 * the old format, the old "no jargon", carried back beside the words that changed it. A part the quoted words never
 * mention must be carried. One they speak about is the model's to decide, once a refusal has named it: left out, it
 * is dropped; carried, it is kept.
 */
export function supersedeRefusal(target: string, oldRule: string, oldParts: string[], carried: QuotedPart[], fresh: QuotedPart[], heard: ReadonlySet<string>, withdrawal: ReadonlyMap<string, string>, pieces: string[], checks: RuleChecks): Resolved<LessonBody> | undefined {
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
    against.length && `Your quote carries ${listed(against)}, which the user's message may withdraw ("${withdrawingSentence(withdrawal.get(against[0])!, against[0]).slice(0, 160)}"): if it does, leave ${g(against).it} out, and the user's own words keep what of ${g(against).it} still holds; if it does not, send ${g(against).it} again and ${g(against).they} ${g(against).is} kept.`,
    ...negated.map(([part, words]) => `Your quote carries "${part.slice(0, 160)}", which the user's words put under "${words}": if that withdraws it, leave it out and it is dropped; if it still holds beside their words, send it again and it is kept.`),
    spoken.length && `Your quote carries ${listed(spoken)}, which the user's words speak about (${words(spoken, heard)}): if the user changed or withdrew ${g(spoken).it}, ${spoken.every((part) => touches(part, said)) ? `leave ${g(spoken).it} out and ${g(spoken).they} ${g(spoken).is} dropped` : `quote their words that say so, and leave ${g(spoken).it} out`}; if ${g(spoken).they} still ${g(spoken).holds} as written, send ${g(spoken).it} again and ${g(spoken).they} ${g(spoken).is} kept.`,
  ].filter(Boolean);
  return { ok: false, error: `${target} says "${oldRule.slice(0, 300).replace(/[.!]+$/, "")}". ${sentences.join(" ")}`, code: "lesson-drops", target, named: [...unnamed, ...spoken, ...decided, ...against.map((part) => `keep:${part}`), ...negated.map(([part]) => `answer:${part}`), ...answered] }; // an untouched part earns no drop credit (SEC-019)
}
