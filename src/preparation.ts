/**
 * What pi would hand the compactor if it compacted this branch now. pi does not export its own `prepareCompaction`, so
 * this follows it with the parts pi does export; preparation.test.ts holds it to pi's own function. A branch with
 * context edits is left alone: pi cuts those by rules that are its own.
 */
import { buildSessionProjection, findCutPoint, type SessionBeforeCompactEvent, type SessionEntry } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";

export type Preparation = SessionBeforeCompactEvent["preparation"];
export type Settings = Preparation["settings"];

interface ToolUse { name?: unknown; arguments?: { path?: unknown } }

function addFileOps(message: AgentMessage, ops: Preparation["fileOps"]): void {
  const { role, content, nestedCalls } = message as { role: string; content?: unknown; nestedCalls?: { calls?: ToolUse[] } };
  const calls = role === "toolResult" ? (nestedCalls?.calls ?? []) : role === "assistant" && Array.isArray(content) ? content.filter((block) => block?.type === "toolCall") : [];
  const into: Record<string, Set<string>> = { read: ops.read, write: ops.written, edit: ops.edited };
  for (const { name, arguments: args } of calls as ToolUse[]) if (typeof args?.path === "string" && args.path) into[String(name)]?.add(args.path);
}

/** The files pi's own last compaction listed; an extension's compaction keeps its lists itself (carry.ts). */
function fileOpsOf(messages: AgentMessage[], last: SessionEntry | undefined): Preparation["fileOps"] {
  const details = last?.type === "compaction" && !last.fromHook ? (last.details as { readFiles?: unknown; modifiedFiles?: unknown } | undefined) : undefined;
  const ops = { read: new Set<string>(Array.isArray(details?.readFiles) ? details.readFiles : []), written: new Set<string>(), edited: new Set<string>(Array.isArray(details?.modifiedFiles) ? details.modifiedFiles : []) };
  for (const message of messages) addFileOps(message, ops);
  return ops;
}

export function prepareNow(branch: SessionEntry[], settings: Settings, tokensBefore: number): Preparation | undefined {
  if (branch.length === 0 || branch.at(-1)!.type === "compaction") return undefined;
  const entries = buildSessionProjection(branch).entries;
  const sources = entries.map((entry) => entry.sourceEntry);
  const edited = new Set(branch.flatMap((entry) => (entry.type === "context_edit" ? [entry.targetId] : [])));
  if (sources.some((entry) => entry.type === "context_edit" || edited.has(entry.id))) return undefined;
  const at = entries.findIndex((entry) => entry.sourceEntry.type === "compaction" && entry.messages.length > 0);
  const last = at < 0 ? undefined : sources[at];
  const cut = findCutPoint(sources, at + 1, sources.length, settings.keepRecentTokens);
  const firstKept = sources[cut.firstKeptEntryIndex];
  if (!firstKept?.id) return undefined;
  const between = (from: number, to: number) => entries.slice(from, to).flatMap((entry) => (entry.sourceEntry.type === "compaction" ? [] : entry.messages.filter((message) => (message as { role: string }).role !== "system")));
  const historyEnd = cut.isSplitTurn ? cut.turnStartIndex : cut.firstKeptEntryIndex;
  const messagesToSummarize = between(at + 1, historyEnd);
  const turnPrefixMessages = cut.isSplitTurn ? between(historyEnd, cut.firstKeptEntryIndex) : [];
  if (messagesToSummarize.length + turnPrefixMessages.length === 0) return undefined;
  return {
    firstKeptEntryId: firstKept.id, messagesToSummarize, turnPrefixMessages, isSplitTurn: cut.isSplitTurn, tokensBefore, settings,
    ...(last?.type === "compaction" ? { previousSummary: last.summary } : {}),
    fileOps: fileOpsOf([...messagesToSummarize, ...turnPrefixMessages], last),
  };
}
