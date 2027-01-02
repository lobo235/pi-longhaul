/**
 * Malformed items of a readable answer, folded into the schema one by one, so a slip in an optional list costs that item
 * and not the whole answer with a second full call. What a second call can fix and is worth one is a rule or a lift: a
 * malformed one is kept with `UNKNOWN_REF`, which validation looks up by its words or reports. Everything else is
 * repaired or dropped. The bounds stay the schema's own (security.md T2).
 */
import { clip } from "./clip.ts";
import { deadEndOf } from "./dead-ends.ts";
import { LIST_ITEMS, NOW_ITEM_CHARS, NOW_ITEMS, REF_CHARS, TEXT_CHARS, VALUE_ITEMS, VALUE_TEXT_CHARS } from "./types.ts";

export type Loose = Record<string, unknown>;
export const isObject = (value: unknown): value is Loose => typeof value === "object" && value !== null && !Array.isArray(value);

/** A reference no message or rule has: the words are looked up instead. */
const UNKNOWN_REF = "?";

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const wordsOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** The one message a ref starts with (`[u7]`, `U7`, `u7: fix it`), else the ref as written when it can be one, else the one message it names, else unknown. */
function refOf(value: unknown): string {
  const ref = wordsOf(value).trim();
  const named = new Set(ref.slice(0, TEXT_CHARS).toLowerCase().match(/\bu\d{1,6}\b/g));
  const lead = /^\W?(u\d{1,6})\b/i.exec(ref);
  if (lead && named.size === 1 && ref.length <= REF_CHARS) return lead[1].toLowerCase();
  if (ref && ref.length <= REF_CHARS) return ref;
  return named.size === 1 ? [...named][0] : UNKNOWN_REF;
}

/** A decision: its text, and its evidence when that can be a pointer. */
function recordOf(item: unknown): { text: string; evidence?: string } | undefined {
  const { text, evidence } = isObject(item) ? item : { text: item, evidence: undefined };
  if (!wordsOf(text).trim()) return undefined;
  const pointer = wordsOf(evidence);
  return { text: clip(wordsOf(text), TEXT_CHARS), ...(pointer && pointer.length <= REF_CHARS ? { evidence: pointer } : {}) };
}

function quoteOf(item: unknown): { messageRef: string; text: string } {
  const { messageRef, text } = isObject(item) ? item : { messageRef: undefined, text: item };
  return { messageRef: refOf(messageRef), text: clip(wordsOf(text), TEXT_CHARS) };
}

function valueOf(item: unknown): { name: string; value: string; ref: string } | undefined {
  if (!isObject(item)) return undefined;
  const name = wordsOf(item.name);
  const value = typeof item.value === "number" ? String(item.value) : wordsOf(item.value);
  // A cut value would be another value, so an over-long one is dropped.
  return name && value && name.length <= VALUE_TEXT_CHARS && value.length <= VALUE_TEXT_CHARS ? { name, value, ref: refOf(item.ref) } : undefined;
}

const isQuote = (value: unknown): value is Loose => isObject(value) && wordsOf(value.messageRef) !== "" && wordsOf(value.messageRef).length <= REF_CHARS && wordsOf(value.text) !== "" && wordsOf(value.text).length <= TEXT_CHARS;

/** The request by its message; its words are optional, and a bare "u12" names one too. */
function objectiveOf(value: unknown): Loose | undefined {
  const { messageRef, text, doneWhen } = isObject(value) ? value : { messageRef: value, text: undefined, doneWhen: undefined };
  const words = wordsOf(text).trim();
  const ref = refOf(messageRef);
  if (!words && !/^u\d+$/.test(ref)) return undefined;
  return { messageRef: ref, ...(words && words.length <= TEXT_CHARS ? { text: words } : {}), ...(isQuote(doneWhen) ? { doneWhen } : {}) };
}

function nowList(value: unknown): string[] {
  const items = typeof value === "string" ? [value] : listOf(value);
  return items.filter((item): item is string => typeof item === "string").slice(0, NOW_ITEMS).map((item) => clip(item, NOW_ITEM_CHARS));
}

const nowOf = (now: unknown): unknown => (isObject(now) ? { ...now, inProgress: nowList(now.inProgress), next: nowList(now.next), blocked: nowList(now.blocked), resume: clip(wordsOf(now.resume), NOW_ITEM_CHARS) } : now);

const kept = <T>(items: unknown, read: (item: unknown) => T | undefined, max: number): T[] => listOf(items).map(read).filter((item): item is T => item !== undefined).slice(0, max);

/** The answer with every item in the schema's shape; only a missing narrative or Now still fails it. */
export function normalizeDiffShape(value: Loose): Loose {
  const { objective, labels, values, oneOffs, ...rest } = value;
  const request = objectiveOf(objective);
  return {
    ...rest,
    ...(typeof rest.narrative === "string" ? { narrative: clip(rest.narrative, TEXT_CHARS) } : {}),
    ...(request ? { objective: request } : {}),
    corrections: kept(rest.corrections, quoteOf, LIST_ITEMS),
    lifts: kept(rest.lifts, (item) => ({ target: refOf(isObject(item) ? item.target : undefined), ...quoteOf(item) }), LIST_ITEMS),
    decisions: kept(rest.decisions, recordOf, LIST_ITEMS),
    deadEnds: kept(rest.deadEnds, deadEndOf, LIST_ITEMS),
    now: nowOf(rest.now),
    // Labels in any other shape are dropped, not the answer: validation then asks for them by ordinal.
    ...(isObject(labels) ? { labels } : {}),
    ...(Array.isArray(values) ? { values: kept(values, valueOf, VALUE_ITEMS) } : {}),
    ...(Array.isArray(oneOffs) ? { oneOffs: oneOffs.filter((ref) => typeof ref === "string" && ref !== "" && ref.length <= REF_CHARS).slice(0, 64) } : {}),
  };
}
