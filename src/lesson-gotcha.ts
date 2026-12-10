/** A gotcha's evidence: the failing command or error it cites, as this session's record shows it. */

import { homedir } from "node:os";

import type { CommandRecord, ErrorRecord } from "./ledger/handoff.ts";
import type { LessonEvidence } from "./lessons.ts";
import { machineChange, outsidePath, packageInstall } from "./machine-change.ts";
import type { ToolContext } from "./tool-context.ts";

const EVIDENCE_TEXT_MAX = 4000;
/** `text` with the checkout's own path made relative, and a leading `cd` into it dropped: where it is checked out is this machine's. */
export const repoRelative = (text: string, cwd: string) => text.replace(new RegExp(`${cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[/\\s\`'")])`, "g"), ".").replace(/^cd\s+\.\/?\s*(?:&&|;)\s*/, "");

/** Cut only after the credential check has seen the whole text: a value split by the cut is no longer recognised. */
export const cut = (text: string) => (text.length > EVIDENCE_TEXT_MAX ? `${text.slice(0, EVIDENCE_TEXT_MAX - 1)}…` : text);

const exited = (record: CommandRecord, ok: boolean) => typeof record.lastExitCode === "number" && (record.lastExitCode === 0) === ok;

/** The record that ran last: an id is issued at a command's first run, so a later re-run keeps an older id. */
const ranLast = (records: CommandRecord[]) =>
  records.reduce<CommandRecord | undefined>((best, record) => (!best || (record.lastRanAt ?? "") >= (best.lastRanAt ?? "") ? record : best), undefined);
const highestId = (records: ErrorRecord[]) =>
  records.reduce<ErrorRecord | undefined>((best, record) => (!best || Number(record.id.slice(1)) > Number(best.id.slice(1)) ? record : best), undefined);

/**
 * "last command" and "last error", which the evidence field offers, as the id of the record they name. An error seen
 * again keeps its first id too and carries no time, so "last error" is found through the command that failed last; an
 * error no command produced falls back to the newest id.
 */
function namedId(id: string, ledger: ToolContext["ledger"]): string {
  if (id === "last command") return ranLast(ledger.commands)?.id ?? id;
  if (id !== "last error") return /^[CEuq]\d+$/.test(id) ? id : ranLast(ledger.commands.filter((record) => record.command.trim() === id))?.id ?? id;
  const failed = ranLast(ledger.commands.filter((record) => exited(record, false)));
  const hit = failed && highestId(ledger.errors.filter((record) => record.sourceCommand === failed.command));
  return (hit ?? highestId(ledger.errors))?.id ?? id;
}

/** The evidence one id names, if it is of a kind `allowed` accepts. */
export function evidenceOf(named: string, context: ToolContext, allowed: { failed?: boolean; worked?: boolean; anyCommand?: boolean; error?: boolean }): LessonEvidence | undefined {
  const id = namedId(named, context.ledger);
  if (/^C\d+$/.test(id)) {
    const record = context.ledger.commands.find((candidate) => candidate.id === id);
    const fits = record && (allowed.anyCommand || (allowed.failed && exited(record, false)) || (allowed.worked && exited(record, true)));
    return fits ? { id, kind: "command", text: record.command } : undefined;
  }
  if (/^E\d+$/.test(id) && allowed.error) {
    const record = context.ledger.errors.find((candidate) => candidate.id === id);
    return record && { id, kind: "error", text: record.signature };
  }
  return undefined;
}

// A lookahead, so every tool name starts its own run: "make lint fails until you pip install mypy" holds two.
const TOOL_RUN = /\b(?=((?:curl|wget|(?:sudo|doas)(?=\s+(?:-\S+\s+)*[a-z][\w.-]*\s+\S)|pip3?|pipx|python[\d.]*\s+-m\s+pip|uv|npm|pnpm|yarn|bun|go|cargo|gem|bundle|composer|make|brew|apt(?:-get)?|dnf|yum|pacman|apk|nix|nix-env)\s[^`;,()]*))/g;
/** The commands a gotcha's text shows: its code spans, and any run of words that starts with a tool's name. */
const commandsIn = (text: string) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]).concat([...text.matchAll(TOOL_RUN)].map((match) => match[1].split(/\.(?:\s|$)/)[0].trim()));

// Narrow on purpose, each a shape seen more than once (2026-12-10); a small local model tried in their place rejected a
// fifth of the good gotchas (evaluated 2026-12-10).
const SHELL_SLIP = /\bpip(?:e|es|ed|ing)\b[^.;]{0,60}\b(?:tail|head|grep|tee)\b|\b(?:tail|head)'s (?:exit )?status\b|\bbackticks?\b[^.;]{0,80}\b(?:double quotes|command[- ]substitut)|\bcommand[- ]substitut\w*[^.;]{0,40}\bbackticks?\b/i;
// A tool fetched from this machine's own package set, or a PATH into its directories: what this machine lacks and
// where it gets it, never the repository's own way (`nix develop`, `go run pkg@version`). Round 12: 22 of 65 gotchas.
const HOST_FETCH = /\bnix\s+(?:shell|run)\b[^;&|`\n]*?\bnixpkgs#[\w.-]+|\bnix-shell\b[^;&|`\n]*?\s-p\s+[\w.-]+|\bPATH=["']?(?:\$\(|\$\{?(?:HOME|GOPATH)\b|~)[^\s:"']*/;
const PROGRESS = /\b(?:is|are) now (?:fully |all )?(?:annotated|green|passing|complete|done|fixed|clean)\b|\b(?:green|passing|clean) again\b|\bneeded manual\b|\bI (?:fixed|kept|forgot|had to)\b/i;

/** Why a gotcha would teach later sessions something that is not a fact about the repository, or undefined. */
export function gotchaProblem(text: string, failure: LessonEvidence, fix: LessonEvidence, context: ToolContext, cwd: string): string | undefined {
  if (fix.text.length > EVIDENCE_TEXT_MAX) return `${fix.id} is too long to teach (over ${EVIDENCE_TEXT_MAX} characters): a gotcha's fix is one command a later session can run.`;
  const id = [...text.replace(/`[^`]*`/g, " ").matchAll(/\b[CEuq]\d+\b/g)].map((match) => match[0]).find((candidate) => evidenceOf(candidate, context, { anyCommand: true, error: true }) || context.index.messages.some((message) => message.ordinal === candidate));
  if (id) return `a Lesson is read in later sessions, where ${id} means nothing: say what it shows instead.`;
  if (SHELL_SLIP.test(text)) return "a slip with the shell itself (a pipe hiding an exit code, backticks in double quotes) holds in every repository, so it is no Lesson for this one.";
  if (/\b(?:write|edit) tool\b/i.test(text)) return "a slip with the agent's own tools (a file the write tool left without a final newline) holds in every repository: say only what the repository's check needs, or no Lesson.";
  // Round 8: a commit cited as the fix of a failure that was not git's; it records the work, it got past nothing.
  const recordsOnly = fix.text.split(/&&|\|\||[;\n]/).map((part) => part.trim()).filter(Boolean).every((part) => /^(?:cd\s|git\s+(?:-[Cc]\s+\S+\s+)*(?:add|commit)\b)/.test(part));
  if (recordsOnly && !(failure.kind === "command" && /^\s*git\b/.test(failure.text))) return `${fix.id} only records the work (\`${fix.text.slice(0, 120)}\`); a gotcha's fix is the command that got past the failure: cite that one, or no Lesson.`;
  if (PROGRESS.test(text)) return "a gotcha says what fails in this repository and what works instead, not how the work went: leave the progress out, or no Lesson.";
  const commands = [fix.text, ...commandsIn(text)];
  const install = commands.map(packageInstall).find(Boolean);
  if (install) return `installing a tool or package is setup, done once, not a Lesson (\`${install.slice(0, 200)}\`). If the repository runs it without an install (\`go run pkg@version\`, \`npx\`, a script in it), record that way; otherwise no Lesson.`;
  const fetched = HOST_FETCH.exec(text)?.[0];
  if (fetched) return `a tool fetched from this machine's packages (\`${fetched.slice(0, 200)}\`) is this machine's setup, not a fact about the repository: another machine has its own tools. If the repository runs the tool itself (\`go run pkg@version\`, \`npx\`, \`nix develop\`, a script or a target in it), record that way; otherwise no Lesson.`;
  const change = machineChange(fix.text, cwd, homedir());
  if (change) return `a gotcha's fix must work from inside the repository; ${fix.id} changes this machine (\`${change.slice(0, 200)}\`). Record the way that works from the repository (an option, a variable, a script in it), or no Lesson.`;
  const told = commandsIn(text).map((command) => machineChange(command, cwd, homedir())).find(Boolean);
  if (told) return `the text shows \`${told.slice(0, 200)}\`, which changes this machine, even as the command that fails: a later session may run it. Describe that failure in words, and keep the way that works from the repository.`;
  const path = outsidePath(text, cwd, homedir());
  if (path) return `a gotcha holds for the repository on any machine; \`${path}\` is this machine's. Leave it out, or no Lesson.`;
  return undefined;
}

/** Why `named` is not a failure a gotcha can cite, when the record can say: chiefly a pipe that exited 0 (2026-12-10). */
export function notAFailure(named: string, context: ToolContext): string | undefined {
  const id = namedId(named, context.ledger);
  if (!/^[CE]\d+$/.test(id)) return undefined;
  const record = context.ledger.commands.find((candidate) => candidate.id === id);
  if (!record && !context.ledger.errors.some((candidate) => candidate.id === id)) return `${id} is not in this session's record.`;
  if (record?.lastExitCode !== 0) return undefined;
  return /\|(?!\|)/.test(record.command.replace(/\|\|/g, "")) ? `${id} exited 0, so it shows no failure: a pipe returns the exit code of its last command, which hides one. Re-run the failing command without the pipe and cite that run.` : `${id} exited 0, so it shows no failure.`;
}
