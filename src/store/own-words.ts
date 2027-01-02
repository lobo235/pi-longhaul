/** What a message says itself, apart from what it quotes: a suggestion to lift a rule is made on these words only. */

/** A quoted passage this many words long or more is someone else's text; a shorter one names a thing ("the "tabs" rule"). */
const QUOTED_PASSAGE_WORDS = 6;

/** A message is masked on this many characters: a rule's words past it are not asked about (security.md T4). */
export const OWN_WORDS_CHARS = 32_000;

/**
 * A message with what it quotes blanked: fenced blocks, blockquoted lines, and quoted passages in straight, curly,
 * German or guillemet marks, or inline code. A heuristic, not a boundary: a stray mark shifts the pairing. Each quoted
 * class excludes its own opening mark, so an unmatched one fails at the next and the scan stays linear.
 */
export function ownWords(text: string): string {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/^[ \t]*>.*$/gm, " ")
    .replace(/"[^"]*"|\u201c[^\u201c\u201d]*\u201d|\u201e[^\u201e\u201c\u201d]*[\u201c\u201d]|\u00ab[^\u00ab\u00bb]*\u00bb|`[^`]*`/g, (quoted) => (quoted.trim().split(/\s+/).length >= QUOTED_PASSAGE_WORDS ? " " : quoted));
}
