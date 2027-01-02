/**
 * The second call of a readable answer: it asks only for the rules that failed, and the reply is merged into the answer,
 * which is kept as it stands otherwise. A full second answer cost as much time as the first and could break what was
 * right. The merged answer goes through the whole validation again, so the reply is trusted no more than the answer was.
 */
import { extractJsonCandidate } from "./parse.ts";
import { isObject, normalizeDiffShape, type Loose } from "./salvage.ts";
import { LIST_ITEMS, type NarrativeDiff } from "./types.ts";
import { isWorthAsking, type FieldError } from "./validate.ts";

/** `base` unchanged first, so a prefix cache serves it. */
export function renderRuleFix(base: string, note: string): string {
  return `${base}\n<rule-fix>\nYour answer is kept as it stands, except for these errors in it:\n${note}\nDo not answer again in full. Answer with ONE JSON object that holds only the corrected entries, each in its own field and in the same form as before: {"labels": {"u2": "rule"}}, {"corrections": [...]} or {"lifts": [...]}, and nothing else. An entry you leave out is dropped.\n</rule-fix>\n`;
}

const ORDINAL = /^u\d+$/;

/** The messages whose label was asked for again. */
function askedLabels(asked: readonly FieldError[]): string[] {
  return asked.flatMap(({ path, rejection }) => (rejection.code === "unlabelled" ? [...rejection.refs] : path.startsWith("labels.") ? [path.slice("labels.".length)] : []));
}

/** An entry by its words alone: a repeat may differ in case, punctuation or how it writes its reference. */
const wordsOf = (item: unknown): string => JSON.stringify(item).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** `items` without the ones asked about, then as many of the reply's that are not kept already (a reply may repeat the whole list); as they were when none was asked about or the reply has no list. */
function mergeList<T>(field: "corrections" | "lifts", items: T[], asked: readonly FieldError[], reply: Loose, replied: T[]): T[] {
  const failed = new Set(asked.filter(({ path }) => path.startsWith(`${field}[`)).map(({ path }) => path));
  if (failed.size === 0 || !Array.isArray(reply[field])) return items;
  const kept = items.filter((_, i) => !failed.has(`${field}[${i}]`));
  const held = new Set(kept.map((item) => wordsOf(item)));
  return [...kept, ...replied.filter((item) => !held.has(wordsOf(item))).slice(0, failed.size)].slice(0, LIST_ITEMS);
}

function replyOf(text: string): Loose | undefined {
  const candidate = extractJsonCandidate(text);
  if (!candidate) return undefined;
  try {
    const parsed: unknown = JSON.parse(candidate.json);
    return isObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The kept answer with the reply's entries in place of the failed ones; undefined when the reply answers none of them. */
export function mergeRuleFix(kept: NarrativeDiff, errors: readonly FieldError[], text: string): NarrativeDiff | undefined {
  const reply = replyOf(text);
  if (!reply) return undefined;
  const asked = errors.filter(isWorthAsking);
  const given = isObject(reply.labels) ? reply.labels : reply;
  const labels = askedLabels(asked).filter((ordinal) => ORDINAL.test(ordinal) && Object.hasOwn(given, ordinal)).map((ordinal) => [ordinal, given[ordinal]]);
  const shaped = normalizeDiffShape({ corrections: reply.corrections, lifts: reply.lifts }) as Pick<NarrativeDiff, "corrections" | "lifts">;
  const corrections = mergeList("corrections", kept.corrections, asked, reply, shaped.corrections);
  const lifts = mergeList("lifts", kept.lifts, asked, reply, shaped.lifts);
  if (labels.length === 0 && corrections === kept.corrections && lifts === kept.lifts) return undefined;
  return { ...kept, labels: { ...kept.labels, ...Object.fromEntries(labels) }, corrections, lifts };
}
