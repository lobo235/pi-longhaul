/**
 * Dead ends (CONTEXT.md): an approach dropped for another one, so it has three parts, what was tried, why it failed and
 * what is done instead. Without all three it was most often a slip fixed on the spot, and a slip warns the next reader
 * off an approach that still stands. What is kept is one line of text, as the store records it.
 */
import { withoutTrailing } from "../credential-scrub.ts";
import type { CommandRecord } from "../ledger/handoff.ts";
import type { StateEvent } from "../store/events.ts";
import { clip } from "./clip.ts";

/** Room for three parts and their labels inside one record (store/events.ts itemChars). */
const PART_CHARS = 320;
const WHY = ". Why it failed: ";

/** Nothing but a mistake in the doing: a misspelling, an edit that matched no text, a port still in use. */
const SLIP = /\b(typo|misspel\w*|mistyped|old_?(text|string)|EADDRINUSE|address already in use)\b/i;
const EDIT_CALL = /\bedit (call|tool)\b|\b(multi|two|three|\d+)-edit\b/i;

/** One part, or "" when nothing is said in it ("none", "n/a", "-"). */
function partOf(value: unknown): string {
  const words = typeof value === "string" ? withoutTrailing(value, ".; \t\r\n").trimStart() : "";
  if (!/\p{L}{2}/u.test(words) || /^(none|n\/?a|nothing|unknown|not applicable|null|undefined|tbd)$/i.test(words)) return "";
  return clip(words, PART_CHARS);
}

/** The record for one dead end of an answer, or undefined for one that is not a dead end. */
export function deadEndOf(item: unknown): { text: string } | undefined {
  if (typeof item !== "object" || item === null) return undefined;
  const given = item as { tried?: unknown; failed?: unknown; instead?: unknown };
  const [tried, failed, instead] = [partOf(given.tried), partOf(given.failed), partOf(given.instead)];
  if (!tried || !failed || !instead || SLIP.test(failed) || EDIT_CALL.test(tried)) return undefined;
  return { text: `${tried}${WHY}${failed}. Used instead: ${instead}.` };
}

const bare = (text: string): string => text.replace(/^(re-?)?(running|ran|calling|executing)\s+/i, "").replace(/[`"']/g, "").replace(/\s+/g, " ").trim();

/** Without the dead ends that only name a command which failed and then, run again as it was, succeeded. */
export function withoutRetried(events: StateEvent[], commands: readonly CommandRecord[]): StateEvent[] {
  const succeeded = new Set(commands.filter((record) => record.failedThenSucceeded).map((record) => bare(record.command)));
  return events.filter((event) => event.kind !== "deadEnd.add" || !succeeded.has(bare(event.text.split(WHY)[0])));
}
