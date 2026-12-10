/**
 * Where a quote of the user's sits in their message, widened to what governs it: the whole sentence, the sentences
 * right after it that govern it ("Never.", "Only for hotfixes."), and the headings of the list it is an item of. A
 * rule's quote is stored as these spans, so a "never" or an "only" can no longer be left out by quoting around it
 * (security re-reviews SEC-014, SEC-023, SEC-024, 2026-12-10). Pure string work over a bounded reach of the message.
 */

export type Span = { start: number; end: number };

/** How far the widening reads either side: no sentence it could keep is longer than a Lesson. */
export const REACH = 2000;
/** How far above an item its list's heading may be. */
export const HEADING_REACH = 20_000;

export const LIST_ITEM = /^\s*(?:[-*•+]|\d+[.)])\s/;
// After an abbreviation's period ("e.g.", "U.S.", "etc.") a sentence goes on: a missed end widens, a false one cuts.
const ABBREVIATION = /^(?:(?:\p{L}\.)*\p{L}|etc|vs|cf|al|approx|ca)$/iu;
const PUNCTUATION = /[.!?](?=\s+[\p{Lu}\d"“'`(])/uy;
const HARD_LINE = /\s*(?:$|\n|[-*•+]\s|\d+[.)]\s|#)/y;

/** Where each sentence or `;` clause of `text` ends (after its punctuation) and the next begins. */
function breaksIn(text: string): Array<{ end: number; next: number }> {
  const breaks: Array<{ end: number; next: number }> = [];
  let code = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === "`") code = !code;
    if (char === ";" && !code) {
      // A ; ends a clause as it ends a rule's part; what governs across it is taken back by sentenceAround.
      let next = at + 1;
      while (next < text.length && text[next] === " ") next++;
      breaks.push({ end: at + 1, next });
      continue;
    }
    if (char === "\n") {
      // A line break ends a sentence before a list item, a heading or a blank line, and after a line that ends one;
      // inside a paragraph it is a wrap.
      const lineBefore = text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trimEnd();
      HARD_LINE.lastIndex = at + 1;
      if (!lineBefore || /[.!?:]$/.test(lineBefore) || /^\s*#/.test(lineBefore) || LIST_ITEM.test(`${lineBefore} `) || HARD_LINE.test(text)) breaks.push({ end: at, next: at + 1 });
      continue;
    }
    if (char !== "." && char !== "!" && char !== "?") continue;
    PUNCTUATION.lastIndex = at;
    if (!PUNCTUATION.test(text)) continue;
    const word = /\S*$/.exec(text.slice(Math.max(0, at - 16), at))![0].replace(/^[("'`“]+/, "");
    if (char === "." && ABBREVIATION.test(word)) continue;
    let next = at + 1;
    while (next < text.length && /\s/.test(text[next]) && text[next] !== "\n") next++;
    if (text[next] !== "\n") breaks.push({ end: at + 1, next }); // before a line break, the break is the line's
  }
  return breaks;
}

/**
 * The sentence or `;` clause holding `start`..`end`, widened over what governs it: each following one `governs`
 * accepts ("Force-push to the main branch? Never.", "; except for hotfixes"), and each preceding one `leadsIn` accepts
 * ("Only on staging. Run the migrations by hand."), never across into a list item. Undefined when it runs past the
 * reach: it is longer than any Lesson.
 */
export function sentenceAround(message: string, start: number, end: number, governs: (sentence: string) => boolean, leadsIn: (sentence: string) => boolean): Span | undefined {
  const from = Math.max(0, start - REACH), to = Math.min(message.length, end + REACH);
  const breaks = breaksIn(message.slice(from, to)).map((item) => ({ end: item.end + from, next: item.next + from }));
  const item = (at: number) => LIST_ITEM.test(message.slice(message.lastIndexOf("\n", at - 1) + 1, at + 16)) && /^\s*$/.test(message.slice(message.lastIndexOf("\n", at - 1) + 1, at).replace(LIST_ITEM, ""));
  let before = breaks.map((item) => item.next <= start).lastIndexOf(true);
  if (before < 0 && from > 0) return undefined;
  let first = before < 0 ? 0 : breaks[before].next;
  for (; before >= 0 && !item(first); before--) {
    const leadStart = before > 0 ? breaks[before - 1].next : from === 0 ? 0 : -1;
    if (leadStart < 0 || item(leadStart) || !leadsIn(message.slice(leadStart, breaks[before].end))) break;
    first = leadStart;
  }
  let after = breaks.findIndex((item) => item.end >= end);
  if (after < 0) return to === message.length ? { start: first, end: message.length } : undefined;
  let stop = breaks[after].end;
  for (; after < breaks.length; after++) {
    const next = breaks[after].next, nextEnd = after + 1 < breaks.length ? breaks[after + 1].end : to === message.length ? message.length : -1;
    if (nextEnd < 0 || item(next) || !governs(message.slice(next, nextEnd))) break;
    stop = nextEnd;
  }
  return { start: first, end: stop };
}

/**
 * The headings above the list item that holds `start`, outermost first: the nearest line that is not an item (its
 * last sentence, without markdown marks) and each less-indented item between. Empty when the line is no item;
 * undefined when the heading is beyond the reach.
 */
export function headingsAbove(message: string, start: number): Span[] | undefined {
  const lineStart = message.lastIndexOf("\n", start - 1) + 1;
  const line = message.slice(lineStart, message.indexOf("\n", start) < 0 ? message.length : message.indexOf("\n", start));
  if (!LIST_ITEM.test(line)) return [];
  const headings: Span[] = [];
  let indent = /^\s*/.exec(line)![0].length;
  for (let lineEnd = lineStart - 1; lineEnd >= 0; ) {
    if (lineStart - lineEnd > HEADING_REACH) return undefined;
    const from = message.lastIndexOf("\n", lineEnd - 1) + 1;
    const text = message.slice(from, lineEnd);
    lineEnd = from - 1;
    if (!text.trim()) continue;
    const ownIndent = /^\s*/.exec(text)![0].length;
    if (LIST_ITEM.test(text)) {
      if (ownIndent < indent) { headings.unshift(marked(from + LIST_ITEM.exec(text)![0].length, from + text.length, message)); indent = ownIndent; }
      continue;
    }
    if (ownIndent > indent) continue; // an item's wrapped text
    const last = /(?:^|[.!?]\s+)([^.!?]*[.!?:]?\s*)$/.exec(text);
    headings.unshift(marked(from + (last ? last.index + last[0].length - last[1].length : 0), from + text.length, message));
    return headings.filter((span) => span.end > span.start);
  }
  return headings.filter((span) => span.end > span.start);
}

/** A heading's span without the markdown marks around it ("### Never", "**Never:**"): still the user's characters. */
function marked(start: number, end: number, message: string): Span {
  while (start < end && /[\s#*_>]/.test(message[start])) start++;
  while (end > start && /[\s*_]/.test(message[end - 1])) end--;
  return { start, end };
}
