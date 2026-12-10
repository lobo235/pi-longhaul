/**
 * Where a quote of the user's sits in their message, widened to what governs it: the whole sentence, the sentences
 * next to it that govern it ("Never.", "Hotfixes and docs only.", "Or restart nginx."), an inline list's lead ("Never
 * do these on prod: …"), and the heading of the list it is an item of. A rule's quote is stored as these spans, so a
 * "never" or an "only" cannot be left out by quoting around it (security re-reviews SEC-014, SEC-023, SEC-024,
 * 2026-12-10). Pure string work over a bounded reach of the message, linear in it (SEC-029).
 */

export type Span = { start: number; end: number };

/** What decides whether a neighbouring sentence belongs to a quoted one (lessons.ts supplies the words). */
export type Governing = {
  /** A sentence right after the quoted one that governs it ("Never.", "Except on Fridays."). */
  governs: (sentence: string) => boolean;
  /** A sentence right before the quoted one that governs it ("Only on staging.", "Never on prod:"). */
  leadsIn: (sentence: string) => boolean;
  /** A quoted sentence that leans on the one before it ("Or restart nginx.", "Unless it is a hotfix, …"). */
  follows: (sentence: string) => boolean;
  /** Whether the words before an inline list's colon limit what follows it ("Never do these on prod"). */
  limits: (lead: string) => boolean;
  /** A neighbouring sentence that governs nothing, but whose limit may still be meant for the quoted one: reported, not joined. */
  unsure?: (sentence: string) => boolean;
};

/** How far the widening reads either side: no sentence it could keep is longer than a Lesson. */
export const REACH = 2000;
/** How far above an item its list's heading may be. */
export const HEADING_REACH = 20_000;
/** How many paragraphs above a list its heading takes, up to the first that ends in ":". */
const HEADING_PARAGRAPHS = 3;

const MARKER = String.raw`(?:[-*•+–—◦▪]|\d+[.)]|\(\d+\)|\(?[A-Za-z]\)|[A-Za-z]\.|[ivxIVX]{2,4}\.)`;
export const LIST_ITEM = new RegExp(String.raw`^\s*${MARKER}\s`);
// After an abbreviation's period ("e.g.", "U.S.", "esp.") a sentence goes on: a missed end widens, a false one cuts.
const ABBREVIATION = /^(?:(?:\p{L}\.)*\p{L}|etc|vs|cf|al|approx|ca|esp|incl|excl|viz|resp)$/iu;
const PUNCTUATION = /[.!?](?=\s+[\p{Lu}\d"“'`(])/uy;
/** A line that starts a new sentence whatever came before it: blank, a list item or a heading. */
const HARD_LINE = new RegExp(String.raw`[ \t]*(?:$|\r?\n|${MARKER}\s|#)`, "y");
/** A colon that ends an inline list's lead ("on prod: run …"), not one in a URL or a time. */
const LEAD_COLON = /:(?=\s|$)/;

/**
 * Where each sentence or `;` clause of `text` ends (after its punctuation) and the next begins. A `;` inside quotes,
 * parentheses or backticks is the quoted text's ("make clean; make deploy"); a clause it ends is governed by the
 * walks in sentenceAround ("Never on prod: a; b", "a; or b"), never by staying joined (round 13: "a rule; and an
 * older rule" brought the older one back).
 */
function breaksIn(text: string): Array<{ end: number; next: number }> {
  const breaks: Array<{ end: number; next: number }> = [];
  // Paired spans on one line are the quoted text's: a stray backtick typed for an apostrophe flips nothing (SEC-034).
  const shielded = text.replace(/(?<=\p{L})`(?=\p{L})/gu, "'").replace(/`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|\([^()\n]*\)/g, (span) => " ".repeat(span.length));
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (shielded[at] === ";") {
      let next = at + 1;
      while (next < text.length && /\s/.test(text[next]) && text[next] !== "\n") next++;
      breaks.push({ end: at + 1, next });
      continue;
    }
    if (char === "\n") {
      // A line break ends a sentence before a list item, a heading or a blank line, after a line that ends one, and
      // after an item unless the next line is indented (its wrap); inside a paragraph it is a wrap.
      const lineBefore = text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trimEnd();
      HARD_LINE.lastIndex = at + 1;
      const itemEnds = LIST_ITEM.test(`${lineBefore} `) && !/^[ \t]+\S/.test(text.slice(at + 1, at + 64));
      if (!lineBefore || /[.!?:]$/.test(lineBefore) || /^\s*#/.test(lineBefore) || HARD_LINE.test(text) || itemEnds) breaks.push({ end: at, next: at + 1 });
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
 * The sentence holding `start`..`end`, widened over what governs it: each following sentence `governs` accepts, each
 * preceding one `leadsIn` accepts or the sentence before it `follows`, and the lead of an inline list it continues
 * ("Never do any of these on prod: run the migrations by hand. Restart nginx."), never across a list item or a blank
 * line. Undefined when it, or a neighbour it needs, runs past the reach: no Lesson is that long.
 */
export function sentenceAround(message: string, start: number, end: number, rules: Governing): (Span & { unsure?: string }) | undefined {
  const from = Math.max(0, start - REACH), to = Math.min(message.length, end + REACH);
  const breaks = breaksIn(message.slice(from, to)).map((item) => ({ end: item.end + from, next: item.next + from }));
  const newlines: number[] = [];
  for (let at = message.indexOf("\n", from); at >= 0 && at < to; at = message.indexOf("\n", at + 1)) newlines.push(at);
  const lineStart = (at: number) => {
    let low = 0, high = newlines.length;
    while (low < high) { const mid = (low + high) >> 1; if (newlines[mid] < at) low = mid + 1; else high = mid; }
    return low ? newlines[low - 1] + 1 : from;
  };
  const item = (at: number) => { const line = lineStart(at); return LIST_ITEM.test(message.slice(line, at + 16)) && !message.slice(line, at).replace(LIST_ITEM, "").trim(); };
  const sentenceStart = (index: number) => (index > 0 ? breaks[index - 1].next : from === 0 ? 0 : -1); // of the sentence ending at breaks[index]
  const paragraphEnds = (index: number) => /\n\s*\n/.test(message.slice(breaks[index].end, breaks[index].next + 1)) || item(breaks[index].next);

  let unsure: string | undefined;
  let before = breaks.map((item) => item.next <= start).lastIndexOf(true);
  if (before < 0 && from > 0) return undefined;
  let first = before < 0 ? 0 : breaks[before].next;
  const firstText = () => message.slice(first, before + 1 < breaks.length ? breaks[before + 1].end : to);
  for (; before >= 0 && !item(first) && !paragraphEnds(before); before--) {
    const leadStart = sentenceStart(before);
    const lead = message.slice(Math.max(leadStart, from), breaks[before].end);
    if (!rules.follows(firstText()) && !rules.leadsIn(lead)) { if (rules.unsure?.(lead)) unsure ??= lead; break; }
    if (leadStart < 0) return undefined; // the sentence it needs starts out of reach
    if (item(leadStart)) break;
    first = leadStart;
  }
  // An inline list's lead: a sentence above, in this paragraph, whose words before its colon limit what follows.
  if (!LEAD_COLON.test(firstText())) {
    for (let index = before; index >= 0 && !item(breaks[index].next) && !paragraphEnds(index); index--) {
      const leadStart = sentenceStart(index);
      const lead = message.slice(Math.max(leadStart, from), breaks[index].end);
      const colon = LEAD_COLON.exec(lead);
      if (!colon) { if (leadStart < 0) break; continue; }
      if (leadStart < 0) return undefined; // its words before the colon are out of reach
      if (rules.limits(lead.slice(0, colon.index))) first = leadStart;
      break;
    }
  }

  let after = breaks.findIndex((item) => item.end >= end);
  if (after < 0) return to === message.length ? { start: first, end: message.length, unsure } : undefined;
  let stop = breaks[after].end;
  for (; after < breaks.length && !item(breaks[after].next) && !paragraphEnds(after); after++) {
    const next = breaks[after].next, cut = after + 1 >= breaks.length && to < message.length;
    const nextEnd = after + 1 < breaks.length ? breaks[after + 1].end : to;
    if (!rules.governs(message.slice(next, nextEnd))) { if (rules.unsure?.(message.slice(next, nextEnd))) unsure ??= message.slice(next, nextEnd); break; }
    if (cut) return undefined; // the sentence that governs it ends out of reach
    stop = nextEnd;
  }
  return { start: first, end: stop, unsure };
}

/**
 * The headings above the list item that holds `start`, outermost first: each less-indented item above it, and the
 * paragraph above the list (with up to two more above that, until one ends in ":"), without markdown marks. Text
 * right under an item is that item's wrap, not a heading. Empty when the line is no item; undefined when the heading
 * is beyond the reach. Above a paragraph that is no list, the paragraph before the blank line is its heading when it
 * ends in ":" and `limits` it ("Never on prod:").
 */
export function headingsAbove(message: string, start: number, limits: (lead: string) => boolean = () => false): Span[] | undefined {
  const startOf = (at: number) => message.lastIndexOf("\n", at - 1) + 1;
  const itemStart = startOf(start);
  const lineEnd = message.indexOf("\n", itemStart);
  const itemLine = message.slice(itemStart, lineEnd < 0 ? message.length : lineEnd);
  if (!LIST_ITEM.test(itemLine)) return proseHeading(message, itemStart, limits);
  const indentOf = (line: string) => /^\s*/.exec(line)![0].length;
  // A numbered list after a bulleted one, or the other way round, is a list of its own (SEC-042); another bullet or
  // delimiter is not, or a "never" heading would be lost to a phone keyboard's "•" (SEC-047).
  const kindOf = (line: string) => (/^\s*[-*•+–—◦▪]\s/.test(line) ? "bullet" : "numbered");
  const headings: Span[] = [];
  let indent = indentOf(itemLine), kind = kindOf(itemLine), paragraphs = 0;
  for (let at = itemStart; at > 0; ) {
    if (itemStart - at > HEADING_REACH) return undefined;
    const lineStart = startOf(at - 1);
    const text = message.slice(lineStart, at - 1);
    at = lineStart;
    if (!text.trim()) continue;
    if (LIST_ITEM.test(text)) {
      if (paragraphs) break; // another list above the heading paragraphs
      if (indentOf(text) < indent) { headings.unshift(marked(lineStart + LIST_ITEM.exec(text)![0].length, lineStart + text.length, message)); indent = indentOf(text); kind = kindOf(text); }
      else if (indentOf(text) === indent && kindOf(text) !== kind) break; // the list above is another list
      continue;
    }
    // A run of text lines: the wrap of the item right above it, or a paragraph above the list.
    let runStart = lineStart;
    for (;;) {
      if (itemStart - runStart > HEADING_REACH) return undefined;
      if (runStart === 0) break;
      const aboveStart = startOf(runStart - 1);
      const above = message.slice(aboveStart, runStart - 1);
      if (!above.trim() || LIST_ITEM.test(above)) break;
      runStart = aboveStart;
    }
    const wrap = runStart > 0 && LIST_ITEM.test(message.slice(startOf(runStart - 1), runStart - 1));
    if (wrap && !paragraphs) { at = runStart; continue; }
    if (wrap) break;
    headings.unshift(marked(runStart, lineStart + text.length, message));
    paragraphs++;
    at = runStart;
    if (/:\s*[*_]*\s*$/.test(text) || paragraphs >= HEADING_PARAGRAPHS) break;
  }
  return headings.filter((span) => span.end > span.start);
}

/** The paragraph above the one at `lineStart`'s, past a blank line, when it ends in ":" and `limits` it. */
function proseHeading(message: string, lineStart: number, limits: (lead: string) => boolean): Span[] {
  const base = Math.max(0, lineStart - REACH);
  const gaps = [...message.slice(base, lineStart).matchAll(/\n[ \t]*\r?\n/g)];
  if (!gaps.length) return [];
  const gap = gaps[gaps.length - 1], before = gaps[gaps.length - 2];
  const end = base + gap.index!, start = before ? base + before.index! + before[0].length : base;
  const text = message.slice(start, end);
  if (!/:\s*[*_]*\s*$/.test(text) || LIST_ITEM.test(text.slice(text.lastIndexOf("\n") + 1))) return [];
  const span = marked(start, end, message);
  return limits(message.slice(span.start, span.end)) ? [span] : [];
}

/** A heading's span without the markdown marks around it ("### Never", "**Never:**"): still the user's characters. */
function marked(start: number, end: number, message: string): Span {
  while (start < end && /[\s#*_>]/.test(message[start])) start++;
  while (end > start && /[\s*_]/.test(message[end - 1])) end--;
  return { start, end };
}
