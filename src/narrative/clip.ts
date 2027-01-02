/** White space, or a character outside ASCII (not a low surrogate, which is half of one). */
const CUT_BEFORE = /[\s\u0080-\udbff\ue000-\uffff]/;

/** Between words, or between two characters outside ASCII: text such as Chinese has no spaces to cut at. */
const canCut = (text: string, at: number): boolean => CUT_BEFORE.test(text[at]) && (/\s/.test(text[at]) || text[at - 1] > "\x7f");

/**
 * `text` in at most `max` characters, cut between words, with a mark that stands apart from the last one. Credentials
 * are taken out of an answer only later, by whole values and shapes (credential-scrub.ts): a piece of one, or one with
 * the mark attached, would not be recognized (security.md T3). Only a passphrase with spaces, or with two neighboring
 * characters outside ASCII, can still be split. A single ASCII word longer than `max` leaves only the mark.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 2;
  while (end > 0 && !canCut(text, end)) end--;
  return `${text.slice(0, end).trimEnd()} …`.trimStart();
}
