/**
 * Observation for the handoff ledger: what ran and what failed in the messages a compaction
 * covers. Bash tool calls are paired with their results by tool call id; `!command` executions
 * carry their own exit code. A call of another tool is a run too, `<tool> <arguments as JSON>`, its
 * error flag as exit 1: in a session that works through tools (a deploy, a wiki write) that is
 * where the work happens. Nothing here reads prose: a command the assistant merely mentioned
 * is not a run, and an error quoted in a reply is not an error.
 */
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { scrubCredentials } from "../credential-scrub.ts";
import { CREDENTIAL_NAME } from "../learned-secrets.ts";
import { contentText as textOf } from "../message-text.ts";
import { containsSecret, REDACTED_COMMAND } from "./handoff-commands.ts";

/** One command that ran: a `bash` tool call with its result, or a `!command` from the TUI. */
export interface ObservedRun {
  command: string;
  /** Exit code when known; null for a timeout, a cancelled execution, or a result not yet seen. */
  exitCode: number | null;
  /** When it ran (epoch ms): its result's time, else the call's; undefined when the message has none. */
  at?: number;
  /** A call of a tool other than bash. */
  tool?: true;
}

/** One failure signature in a tool result, tied to the run (index into the runs) that produced it. */
export interface ObservedError {
  signature: string;
  /** The run whose result carried it; undefined for an error of pi's file tools. */
  sourceCommand?: string;
  /** Position of the source run among the pass's runs; -1 when there is none. */
  runIndex: number;
}

export interface ObservedEvents {
  runs: ObservedRun[];
  errors: ObservedError[];
}

/** pi's bash tool ends a non-zero result with this line (dist/core/tools/bash.js). */
const EXIT_CODE_RE = /\n?Command exited with code (\d+)\s*$/;

/** The error line pattern, at a line start, plus tsc's own `file(line,col): error TSnnnn` line. */
const ERROR_LINE_RE = /^(Error|error:|Traceback|Exception|FAILED|panic:|fatal:|npm ERR!|tsc.*error TS|\S+\(\d+,\d+\): error TS\d+)/;

/** A signature is the matching line plus up to this many following lines, capped in chars. */
const SIGNATURE_FOLLOWING_LINES = 3;
export const SIGNATURE_CAP = 400;

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec | undefined {
  return typeof value === "object" && value !== null ? (value as Rec) : undefined;
}

/** A tool result's text split into the output and the exit code pi appended (null when absent). */
function splitExit(text: string): { output: string; exitCode: number | null } {
  const match = EXIT_CODE_RE.exec(text);
  if (!match) return { output: text, exitCode: null };
  return { output: text.slice(0, match.index), exitCode: Number(match[1]) };
}

/**
 * The failure signature of a tool result, or undefined when it holds none: the first line
 * matching the error pattern plus up to three following lines; for a non-zero exit with no such
 * line, the last lines of output.
 */
export function errorSignature(output: string, exitCode: number | null): string | undefined {
  const lines = output.trimEnd().split("\n");
  const at = lines.findIndex((line) => ERROR_LINE_RE.test(line));
  let picked: string[];
  if (at >= 0) picked = lines.slice(at, at + 1 + SIGNATURE_FOLLOWING_LINES);
  else if (exitCode !== null && exitCode !== 0) picked = lines.filter((line) => line.trim() !== "").slice(-(1 + SIGNATURE_FOLLOWING_LINES));
  else return undefined;
  const signature = picked.join("\n").trim();
  if (signature === "") return undefined;
  return signature.length > SIGNATURE_CAP ? `${signature.slice(0, SIGNATURE_CAP - 3)}...` : signature;
}

/** pi's file tools: their calls would crowd out the runs that matter, and their errors are recorded without them. */
const FILE_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);
/**
 * Recorded only when a call fails: bookkeeping (Longhaul's own tools, a todo list, a goal), talk with the user and with
 * peers, and background tasks, whose call succeeds when a job starts, not when its command works.
 */
const QUIET_TOOLS = /^(?:longhaul_|todo$|ask_user_question$|goal_|marshal_|bg_)/;

/** Equal arguments give equal text whatever order the model wrote their keys in (RFC 8785's idea, without its number rules). */
function sorted(value: unknown, depth = 0): unknown {
  if (depth > 32 || typeof value !== "object" || value === null) return value; // deeper is left as written: no recursion limit to hit
  if (Array.isArray(value)) return value.map((item) => sorted(item, depth + 1));
  const record = value as Rec;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sorted(record[key], depth + 1)]));
}

const PROXY_FIELDS = new Set(["tool", "arguments", "args", "operation", "server"]);

/** A proxy's call of another tool (`{tool, arguments | args, operation: "call", server?}`) as that tool and its arguments; judged by shape, never by name. */
function proxied(args: Rec): { target: string; inner: unknown } | undefined {
  if (typeof args.tool !== "string" || (args.operation !== undefined && args.operation !== "call")) return undefined;
  if (Object.keys(args).some((key) => !PROXY_FIELDS.has(key)) || (args.arguments !== undefined && args.args !== undefined)) return undefined;
  if (args.server !== undefined && typeof args.server !== "string") return undefined;
  const target = typeof args.server === "string" ? `${args.server} ${args.tool}` : args.tool;
  const inner = args.arguments ?? args.args ?? {};
  if (typeof inner !== "string") return { target, inner };
  try {
    return { target, inner: JSON.parse(inner) as unknown };
  } catch {
    return { target, inner };
  }
}

/**
 * A credential's name anywhere in a tool's arguments. Structured arguments put a value beside the field that names it
 * (`{"name": "Password", "value": …}`, `{"key": "db_password", "value": …}`), which the command patterns cannot pair, so
 * the whole call is redacted: over-redacting a call that only mentions one costs a record, a missed one leaks (SEC-001).
 */
// `auth` but not an author: `Authorization` and `authority` count (SEC-005: a bare key in that header leaked).
// A signed URL's signature, and a write to Vault, whose values are secrets whatever their keys are called.
const LOGIN_NAME = /auth(?!or(?:s|ed|ing|ship)?\b)|bearer|cookie|pwd|session[-_ ]?(?:id|key)|\botp\b|[?&](?:sig|signature|x-(?:amz|goog)-(?:signature|credential))=|vault[\w ]{0,40}(?:put|patch|write|create)/i; // bounded: an open `[\w ]*` before a literal is quadratic (T4)

/** The text a call of another tool is recorded under, `<tool> [<target tool>] <arguments, keys sorted>`, or `<redacted>`; none for pi's file tools. */
export function toolRunText(name: string, args: unknown): string | undefined {
  if (FILE_TOOLS.has(name)) return undefined;
  const record = asRecord(args);
  const call = record && proxied(record);
  const head = call ? `${name} ${call.target}` : name;
  let json: string | undefined;
  try {
    json = JSON.stringify(sorted(call ? call.inner : (args ?? {})));
  } catch {
    return REDACTED_COMMAND; // nesting deeper than the engine can write (Node 22, SEC-009): fail closed, never throw (T1)
  }
  return redactToolRun(`${head} ${json ?? "{}"}`);
}

/** A tool call's record text, or `<redacted>` when anything in it names or holds a credential; also for a carried one (handoff.ts). */
export function redactToolRun(text: string): string {
  return CREDENTIAL_NAME.test(text) || LOGIN_NAME.test(text) || containsSecret(text) || scrubCredentials(text).redacted > 0 ? REDACTED_COMMAND : text;
}

/** A tool call; `command` is its run's text, none for a call that is no run (pi's file tools, a bash call with no command). */
type ToolCall = { id: string; name: string; command?: string; bash: boolean; quiet: boolean };

/** Every tool call in an assistant message: each takes its id, so a later call that reuses one cannot be answered for it. */
function toolCalls(message: Rec): ToolCall[] {
  if (message.role !== "assistant" || !Array.isArray(message.content)) return [];
  const calls: ToolCall[] = [];
  for (const raw of message.content) {
    const block = asRecord(raw);
    if (block?.type !== "toolCall" || typeof block.name !== "string") continue;
    const args = asRecord(block.arguments);
    const bash = block.name === "bash";
    const command = bash ? (typeof args?.command === "string" ? args.command : undefined) : toolRunText(block.name, block.arguments);
    calls.push({ id: String(block.id), name: block.name, command, bash, quiet: !bash && QUIET_TOOLS.test(block.name) });
  }
  return calls;
}

interface ToolOutcome {
  exitCode: number | null;
  signature: string | undefined;
  at?: number;
  /** pi's error flag: a tool other than bash fails by it alone. */
  isError: boolean;
}

/** What a tool result amounts to: its exit code (0 unless pi flagged an error) and any failure signature. */
function toolOutcome(result: Rec): ToolOutcome {
  const { output, exitCode } = splitExit(textOf(result.content));
  const effective = exitCode ?? (result.isError ? null : 0);
  return { exitCode: effective, signature: errorSignature(output, effective ?? (result.isError ? 1 : 0)), at: timeOf(result), isError: result.isError === true };
}

const timeOf = (message: Rec): number | undefined => (typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : undefined);

function bashExecution(message: Rec): { run: ObservedRun; signature: string | undefined } | undefined {
  if (message.role !== "bashExecution" || typeof message.command !== "string") return undefined;
  if (message.excludeFromContext) return undefined;
  const exitCode = !message.cancelled && typeof message.exitCode === "number" ? message.exitCode : null;
  const output = typeof message.output === "string" ? message.output : "";
  return { run: { command: message.command, exitCode, at: timeOf(message) }, signature: message.cancelled ? undefined : errorSignature(output, exitCode) };
}

/**
 * Every run and every failure in `messages`, in order. A `!!` execution excluded from the model's
 * context is not recorded. An error of pi's file tools (a read of a missing file, say) is an error
 * with no source command.
 */
export function observeEvents(messages: AgentMessage[]): ObservedEvents {
  const runs: ObservedRun[] = [];
  const errors: ObservedError[] = [];
  // A result answers the latest call with its id seen before it, of its own tool, once; an id one message repeats answers
  // neither call (null). A provider that reuses ids cannot hand one call's result to another (security.md T1, SEC-007).
  const waiting = new Map<string, { call: ToolCall; at?: number; runIndex?: number } | null>();
  for (const raw of messages) {
    const message = raw as unknown as Rec;
    const execution = bashExecution(message);
    if (execution) {
      runs.push(execution.run);
      if (execution.signature) errors.push({ signature: execution.signature, sourceCommand: execution.run.command, runIndex: runs.length - 1 });
    }
    const calls = toolCalls(message);
    const repeated = new Set(calls.map((call) => call.id).filter((id, index, ids) => ids.indexOf(id) !== index));
    for (const call of calls) {
      // A quiet tool's call is a run only once its result says it failed.
      const runIndex = call.command === undefined || call.quiet ? undefined : runs.push({ command: call.command, exitCode: null, at: timeOf(message), ...(call.bash ? {} : { tool: true as const }) }) - 1;
      waiting.set(call.id, repeated.has(call.id) ? null : { call, at: timeOf(message), runIndex });
    }
    if (message.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    const outcome = toolOutcome(message);
    const pending = waiting.get(message.toolCallId);
    if (!pending || pending.call.name !== message.toolName) {
      // A result whose call is outside the range, repeated, or of another tool: an error with no source, never a bash one.
      if (outcome.signature && message.toolName !== "bash") errors.push({ signature: outcome.signature, runIndex: -1 });
      continue;
    }
    waiting.delete(message.toolCallId);
    const { call } = pending;
    const runIndex = call.quiet && outcome.isError && call.command !== undefined ? runs.push({ command: call.command, exitCode: 1, at: outcome.at ?? pending.at, tool: true }) - 1 : pending.runIndex;
    if (runIndex === undefined || call.command === undefined) {
      // A file tool's error, or a quiet call that worked: no run, so an error with no source; never a bash one.
      if (outcome.signature && !call.bash) errors.push({ signature: outcome.signature, runIndex: -1 });
      continue;
    }
    // A tool's error flag is its exit status; bash's is the code pi appended.
    runs[runIndex].exitCode = call.bash ? outcome.exitCode : outcome.isError ? 1 : 0;
    if (outcome.at !== undefined) runs[runIndex].at = outcome.at;
    if (outcome.signature) errors.push({ signature: outcome.signature, sourceCommand: call.command, runIndex });
  }
  return { runs, errors };
}
