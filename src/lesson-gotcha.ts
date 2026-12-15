/** A gotcha's evidence: the failing command or error it cites, as this session's record shows it. */

import { homedir } from "node:os";

import type { CommandRecord, ErrorRecord } from "./ledger/handoff.ts";
import { containsSecret, REDACTED_COMMAND } from "./ledger/handoff-commands.ts";
import type { LessonEvidence } from "./lessons.ts";
import { stringsIn } from "./learned.ts";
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
// A gotcha whose subject is how the agent runs or watches its own work, not the repository (live, three in one session,
// 2026-12-13: "A background watch…", "A CI watch…", "A bg task…"). Anchored at the start: a project fact that names a
// background job in passing ("diagnosing a stuck background job…") stays a Lesson. Matched no good one in 632 texts.
const AGENT_PROCESS = /^\W*(?:an?|the)\s+(?:(?:CI|bg|background)\s+(?:watch|task|job|wrapper)|poll(?:ing)? loop|watch loop)/i;
// A tool fetched from this machine's own package set, or a PATH into its directories: what this machine lacks and
// where it gets it, never the repository's own way (`nix develop`, `go run pkg@version`). Round 12: 22 of 65 gotchas.
const HOST_FETCH = /\bnix\s+(?:shell|run)\b[^;&|`\n]*?\bnixpkgs#[\w.-]+|\bnix-shell\b[^;&|`\n]*?\s-p\s+[\w.-]+|\bPATH=["']?(?:\$\(|\$\{?(?:HOME|GOPATH)\b|~)[^\s:"']*/;
// Seen in use (2026-12-09, 2026-12-11): the night's runs and commits written into a gotcha. Two ids, each a
// hex word of 8 or more with a letter and a digit (so not `ed25519`), never a lone commit or digest a fact may name,
// nor one UUID's runs; none of the 72 labelled gotchas has two.
const TASK_ID = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{8,40}\b/g;
const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi;
const PROGRESS = /\b(?:is|are) now (?:fully |all )?(?:annotated|green|passing|complete|done|fixed|clean)\b|\b(?:green|passing|clean) again\b|\bneeded manual\b|\bI (?:fixed|kept|forgot|had to)\b/i;

// Words a command and a sentence about it can share: a program's name is short (`npm`, `sed`), so three letters count.
const FILLER = new Set("the and for with that this from into when then than not are was were but its you your use run can only also just any all one get has have had does did via per out off too again instead unless until while before after they them their there here what which why how".split(" "));
const fold = (word: string) => word.replace(/(?<=[a-z0-9]{3})(?:ing|ed|s)$/, "");
const commandWords = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length >= 3 && !FILLER.has(word)).map(fold));

// A verb in a tool's name that destroys or stops something (MCP's destructiveHint, which transcripts do not carry).
const DESTROYS = new Set(["delete", "del", "destroy", "purge", "prune", "revoke", "drop", "remove", "rm", "kill", "stop", "wipe", "truncate", "erase", "uninstall", "terminate", "deregister", "unset", "flush", "reset"]);
const destroys = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).some((word) => DESTROYS.has(word));
/** Fields that name what a call does (`{"verb": "delete"}`), at any depth. */
const VERB_FIELDS = new Set(["tool", "name", "operation", "action", "verb", "method"]);
function verbField(value: unknown, depth = 0): string | undefined {
  if (depth > 8 || typeof value !== "object" || value === null) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    if (VERB_FIELDS.has(key) && typeof inner === "string" && destroys(inner)) return `${key} \`${inner.slice(0, 80)}\``;
    const found = verbField(inner, depth + 1);
    if (found) return found;
  }
  return undefined;
}

// Live, 2026-12-11, three times: a status read cited as the fix (`gh pr view`, a subagent status call). It shows the
// result and got past nothing. Narrow on purpose: none of 114 real gotcha fixes on record matched but those.
const STATUS_READ = /^(?:timeout\s+\S+\s+)?(?:gh\s+(?:pr|run|issue|release|workflow)\s+(?:view|list|status|checks)|git\s+(?:-C\s+\S+\s+)*(?:status|log|show))\b/;
const READ_VERBS = new Set(["status", "view", "list"]);
// A read written into a file (`git show HEAD:x > x`, `&> x`, `1>x`) restores it; `2>&1` and `>/dev/null` write nothing.
const WRITES_FILE = />>?\s*(?!&|\/dev\/null\b)\S/;
/** A command's steps, quoted text blanked first: a commit message's own lines and `;` are no steps (2026-12-11). */
const stepsOf = (command: string) => command.replace(/'[^']*'|"[^"]*"/g, "''").split(/&&|\|\||[;\n|]/).map((part) => part.trim()).filter(Boolean);
const PLAIN_READ = /^(?:grep|rg|cat|ls|head|tail|tee|wc|echo|printf|true|git\s+(?:-C\s+\S+\s+)*(?:status|log|show|diff))\b/;
/** Whether a command only commits the work: plain reads around it (a grep of saved output, `git log`) record nothing either (live, 2026-12-11). */
function recordsOnly(command: string): boolean {
  const steps = stepsOf(command);
  const recording = steps.filter((part) => !PLAIN_READ.test(part) || WRITES_FILE.test(part));
  // A git step, or nothing but cd: a probe (`cd x && rg y`) is left to the check that it has nothing in common.
  const records = recording.some((part) => /^git\b/.test(part)) || steps.every((part) => /^cd\b/.test(part));
  return records && recording.every((part) => /^(?:cd\s|git\s+(?:-[Cc]\s+\S+\s+)*(?:add|commit)\b)/.test(part));
}

/** Whether a run only reads status: each step such a read (quoted text, echo, head and tail aside), or a status call. */
function readsOnly(item: LessonEvidence, context: ToolContext, known?: CommandRecord): boolean {
  const command = item.kind === "error" ? context.ledger.errors.find((record) => record.id === item.id)?.sourceCommand : item.text;
  if (!command) return false;
  const record = known ?? context.ledger.commands.find((candidate) => (item.kind === "command" ? candidate.id === item.id : candidate.command === command));
  if (record?.tool) {
    // A read verb as the field, or ending a tool's name: before the arguments, or a proxy's `tool` (`nomad_job_status`).
    const readName = (name: string) => /(?:^|_)(?:status|view|list)$/.test(name.toLowerCase());
    const brace = command.indexOf("{");
    if ((brace < 0 ? command : command.slice(0, brace)).split(/\s+/).some(readName)) return true;
    try {
      const args: unknown = JSON.parse(command.slice(brace));
      return typeof args === "object" && args !== null && Object.entries(args).some(([key, value]) => VERB_FIELDS.has(key) && typeof value === "string" && (READ_VERBS.has(value.toLowerCase()) || ((key === "tool" || key === "name") && readName(value))));
    } catch {
      return false; // a record cut to fit is no JSON
    }
  }
  const steps = stepsOf(command).filter((part) => !/^(?:echo|printf|head|tail|true|cd)\b/.test(part));
  return steps.length > 0 && steps.every((step) => STATUS_READ.test(step) && !WRITES_FILE.test(step));
}

/** A fix that is a tool call: the strings in its arguments, and the part of its name that destroys something, if any (SEC-002). */
function toolCallOf(fix: LessonEvidence, context: ToolContext): { strings: string[]; destroys?: string } | undefined {
  if (!context.ledger.commands.some((record) => record.id === fix.id && record.tool)) return undefined;
  const at = fix.text.search(/\s[[{"]/);
  const head = at < 0 ? fix.text : fix.text.slice(0, at);
  let args: unknown = at < 0 ? undefined : fix.text.slice(at + 1);
  try {
    args = typeof args === "string" ? JSON.parse(args) : args;
  } catch {
    // a record cut to fit is no JSON: its text is the one string there is
  }
  const named = head.split(/\s+/).find(destroys);
  const field = named ? undefined : verbField(args);
  const verb = named ? `\`${named}\`` : field ? `\`${head.split(/\s+/)[0]}\` with ${field}` : undefined;
  return { strings: stringsIn(args), ...(verb ? { destroys: verb } : {}) };
}

/** The program each part of a command runs (`go`, `sed`), whatever its length, `cd` aside. */
const programsOf = (command: string) => command.split(/&&|\|\|?|[;\n]/)
  .map((part) => /^\s*(?:\w+=\S*\s+)*([\w.+-]+)/.exec(part)?.[1]?.toLowerCase())
  .filter((name): name is string => name !== undefined && name !== "cd" && name.length >= 2);
/** Whether `failure` shares a word with `text`, or is a command whose program the text names (`go run`: two letters). */
function isAbout(failure: LessonEvidence, text: string, here: ReadonlySet<string>): boolean {
  const words = commandWords(text);
  if ([...commandWords(failure.text)].some((word) => words.has(word) && !here.has(word))) return true;
  const tokens = new Set(text.toLowerCase().match(/[a-z0-9_.+-]+/g) ?? []);
  return failure.kind === "command" && programsOf(failure.text).some((name) => tokens.has(name));
}

/**
 * Whether a gotcha's failure or fix is about something else, with the kind of id a refusal should then offer; checked
 * after every other refusal, since each of those says more. A failure with no word of the Lesson is an earlier one,
 * cited because one was required (live, 2026-12-10: a `sed` error for a test that timed out; 16 of 111 eval gotchas, all
 * mis-cited or `(no output)`). A fix with no word of the Lesson or its failure is another command (live L3, and 6 of 109
 * eval gotchas: a probe, `ls; cat README*`, a bare commit); the 2 good ones among those 6 pass once the text names it.
 */
export function unrelated(text: string, failure: LessonEvidence, fix: LessonEvidence, cwd: string): { text: string; cite: "failure" | "fix" } | undefined {
  // Words of this machine's home and working directory never count: every command of the session can carry them (live
  // scrapstar L4, 2026-12-11: a probe in another worktree shared only the home directory with the failure).
  const here = commandWords(`${homedir()} ${cwd}`);
  if (!isAbout(failure, text, here)) return { text: `${failure.id} (\`${head(failure.text)}\`) has nothing in common with the Lesson: cite the failure it is about, and name what failed in the text. If no record holds that failure (a pipe can hide one), no Lesson.`, cite: "failure" };
  const about = new Set([...commandWords(text), ...commandWords(failure.text)]);
  if (![...commandWords(fix.text)].some((word) => about.has(word) && !here.has(word))) return { text: `${fix.id} (\`${fix.text.slice(0, 120)}\`) has nothing in common with the Lesson or its failure: cite the command or tool call that got past the failure, and name it or what it changes in the text. If no record holds it, no Lesson.`, cite: "fix" };
  return undefined;
}

/** Why a gotcha would teach later sessions something that is not a fact about the repository, or undefined. */
export function gotchaProblem(text: string, failure: LessonEvidence, fix: LessonEvidence, context: ToolContext, cwd: string): string | undefined {
  if (fix.text.length > EVIDENCE_TEXT_MAX) return `${fix.id} is too long to teach (over ${EVIDENCE_TEXT_MAX} characters): a gotcha's fix is one command a later session can run.`;
  const id = [...text.replace(/`[^`]*`/g, " ").matchAll(/\b[CEuq]\d+\b/g)].map((match) => match[0]).find((candidate) => evidenceOf(candidate, context, { anyCommand: true, error: true }) || context.index.messages.some((message) => message.ordinal === candidate));
  if (id) return `a Lesson is read in later sessions, where ${id} means nothing: say what it shows instead.`;
  if (SHELL_SLIP.test(text)) return "a slip with the shell itself (a pipe hiding an exit code, backticks in double quotes) holds in every repository, so it is no Lesson for this one.";
  if (AGENT_PROCESS.test(text)) return "a slip with how the agent runs or watches its own work (a background task, a CI watch, a poll loop) holds in every repository: say only what this repository needs, or no Lesson.";
  if (/\b(?:write|edit) tool\b/i.test(text)) return "a slip with the agent's own tools (a file the write tool left without a final newline) holds in every repository: say only what the repository's check needs, or no Lesson.";
  // Round 8: a commit cited as the fix of a failure that was not git's; it records the work, it got past nothing.
  if (recordsOnly(fix.text) && !(failure.kind === "command" && /^\s*git\b/.test(failure.text))) return `${fix.id} only records the work (\`${fix.text.slice(0, 120)}\`); a gotcha's fix is the command that got past the failure: cite that one, or no Lesson.`;
  if (readsOnly(fix, context) && !readsOnly(failure, context)) return `${fix.id} only reads the result (\`${fix.text.slice(0, 120)}\`); a gotcha's fix is the command that got past the failure: cite that one, or no Lesson.`;
  // The timing rule (handoff 2026-12-15, L5): a fix is the command that got past the failure, so it must
  // have run at or after it. An id is issued at a command's first run and never reused, so a fix with a lower id that
  // ran only once ran only before the failure first appeared. A fix whose record is the failure's own record is the
  // failure re-run: reachable only through an E<n>, whose source command failed and then succeeded on a re-run, since
  // a command cited as a failure exited non-zero and a fix zero (the same record cannot be both).
  const failureRecord = failure.kind === "command"
    ? context.ledger.commands.find((candidate) => candidate.id === failure.id)
    : context.ledger.commands.find((candidate) => candidate.command === context.ledger.errors.find((record) => record.id === failure.id)?.sourceCommand);
  if (failureRecord) {
    const fixRecord = context.ledger.commands.find((candidate) => candidate.id === fix.id);
    if (fixRecord?.runs === 1 && Number(fixRecord.id.slice(1)) < Number(failureRecord.id.slice(1))) return `${fix.id} (\`${head(fix.text)}\`) ran once, before the failure, so it did not get past it: cite the run after the failure that worked. A bug fixed in the repository's own code is in its history, not a Lesson.`;
    if (fixRecord?.id === failureRecord.id) return `${fix.id} (\`${head(fix.text)}\`) is the failure itself re-run: it failed, then exited 0, so the citation names the failure, not a way past it. Cite the command or tool call that got past the failure, or name the change in the text, or no Lesson.`;
  }
  if (PROGRESS.test(text)) return "a gotcha says what fails in this repository and what works instead, not how the work went: leave the progress out, or no Lesson.";
  const ids = [...new Set(text.replace(UUID, " ").match(TASK_ID) ?? [])];
  if (ids.length >= 2) return `a Lesson is read by later sessions on other work, where this session's runs and commits (${ids.slice(0, 4).join(", ")}) mean nothing: say the gotcha without them, or no Lesson.`;
  const commands = [fix.text, ...commandsIn(text)];
  const install = commands.map(packageInstall).find(Boolean);
  if (install) return `installing a tool or package is setup, done once, not a Lesson (\`${install.slice(0, 200)}\`). If the repository runs it without an install (\`go run pkg@version\`, \`npx\`, a script in it), record that way; otherwise no Lesson.`;
  const fetched = HOST_FETCH.exec(text)?.[0];
  if (fetched) return `a tool fetched from this machine's packages (\`${fetched.slice(0, 200)}\`) is this machine's setup, not a fact about the repository: another machine has its own tools. If the repository runs the tool itself (\`go run pkg@version\`, \`npx\`, \`nix develop\`, a script or a target in it), record that way; otherwise no Lesson.`;
  const call = toolCallOf(fix, context);
  if (call?.destroys) return `${fix.id} calls ${call.destroys}, which destroys or stops something: a Lesson must never teach that as the way that works. Record what to check or change instead, or no Lesson.`;
  const change = [fix.text, ...(call?.strings ?? [])].map((part) => machineChange(part, cwd, homedir())).find(Boolean);
  if (change) return `a gotcha's fix must work from inside the repository; ${fix.id} changes this machine (\`${change.slice(0, 200)}\`). Record the way that works from the repository (an option, a variable, a script in it), or no Lesson.`;
  const elsewhere = call?.strings.map((part) => outsidePath(part, cwd, homedir())).find(Boolean);
  if (elsewhere) return `a gotcha's fix must work from inside the repository; ${fix.id} reaches \`${elsewhere}\`, which is this machine's. Leave it out, or no Lesson.`;
  const told = commandsIn(text).map((command) => machineChange(command, cwd, homedir())).find(Boolean);
  if (told) return `the text shows \`${told.slice(0, 200)}\`, which changes this machine, even as the command that fails: a later session may run it. Describe that failure in words, and keep the way that works from the repository.`;
  const path = outsidePath(text, cwd, homedir());
  if (path) return `a gotcha holds for the repository on any machine; \`${path}\` is this machine's. Leave it out, or no Lesson.`;
  return undefined;
}

const NOT_IN_RECORD = "is not in this session's record (`longhaul_recall` also lists runs compaction retired, which a Lesson cannot cite).";
const head = (text: string) => { const line = text.replace(/\s+/g, " ").replace(/`/g, "'").trim(); return line.length > 60 ? `${line.slice(0, 59)}…` : line; };

/**
 * The ids a gotcha can cite now, newest first, as a sentence to append to a refusal: the model sees no id for the runs
 * of the span it is in, and guessed eight times in a live session (2026-12-10). Redacted runs are left out: they are
 * never sent.
 */
export function citable(context: ToolContext, want: "failure" | "fix", carries: (text: string) => boolean = containsSecret): string {
  // A fix offered is one the checks take: never a status read or a commit alone (live, 2026-12-11).
  const refusedAsFix = (record: CommandRecord) => want === "fix" && (recordsOnly(record.command) || readsOnly({ id: record.id, kind: "command", text: record.command }, context, record));
  const usable = (record: CommandRecord) => record.command !== REDACTED_COMMAND && !carries(record.command) && exited(record, want === "fix");
  // Newest first, judged only until three are found: a ledger can hold thousands of runs.
  const newest = context.ledger.commands.filter(usable).sort((a, b) => (b.lastRanAt ?? "").localeCompare(a.lastRanAt ?? ""));
  const picked: CommandRecord[] = [];
  for (const record of newest) {
    if (picked.length === 3) break;
    if (!refusedAsFix(record)) picked.push(record);
  }
  const runs = picked.map((record) => `${record.id} (exit ${record.lastExitCode}) \`${head(record.command)}\``);
  const errors = want === "fix" ? [] : [...context.ledger.errors].filter((record) => !carries(record.signature))
    .sort((a, b) => Number(b.id.slice(1)) - Number(a.id.slice(1))).slice(0, 2).map((record) => `${record.id} \`${head(record.signature)}\``);
  const all = [...runs, ...errors];
  return all.length ? ` Citable now as the ${want}: ${all.join(", ")}.` : "";
}

/** Why `named` is no fix a gotcha can cite, as the start of a refusal; empty when nothing was named. */
export function notAFix(named: string, context: ToolContext): string {
  if (!named) return "";
  const id = namedId(named, context.ledger);
  if (!/^[CEuq]\d+$/.test(id)) return `\`${head(named)}\` is not a run's id; `;
  const record = context.ledger.commands.find((candidate) => candidate.id === id);
  if (!/^C\d+$/.test(id)) return `${id} is not a run; `;
  if (!record) return `${id} ${NOT_IN_RECORD.replace(/\.$/, "")}; `;
  return typeof record.lastExitCode === "number" ? `${id} exited ${record.lastExitCode}, so it is no fix; ` : `${id} has no exit code yet; `;
}

/** Why `named` is not a failure a gotcha can cite, when the record can say: chiefly a pipe that exited 0 (2026-12-10). */
/** The end of the pipe refusal, which a caller tells apart by it: the cited command's own text may say "pipe". */
// The last clause (live, 2026-12-11): a run whose output only showed an unwanted result, such as a render measured too
// narrow, failed nothing; re-running it without the pipe exits 0 again.
export const PIPE_HIDES = "a pipe returns the exit code of its last command, which hides one. Re-run the failing command without the pipe and cite that run; if nothing failed (its output only showed a result you did not want), no gotcha can carry it.";

export function notAFailure(named: string, context: ToolContext, carries: (text: string) => boolean = containsSecret): string | undefined {
  const id = namedId(named, context.ledger);
  if (!/^[CE]\d+$/.test(id)) return undefined;
  const record = context.ledger.commands.find((candidate) => candidate.id === id);
  if (!record && !context.ledger.errors.some((candidate) => candidate.id === id)) return `${id} ${NOT_IN_RECORD}`;
  if (record?.lastExitCode !== 0) return undefined;
  // An alias or a command's text names the run it resolved to, so the model sees which run it cited.
  const cited = named === id || carries(record.command) ? id : `${id} (\`${head(record.command)}\`)`;
  return !record.tool && /\|(?!\|)/.test(record.command.replace(/\|\|/g, "")) ? `${cited} exited 0, so it shows no failure: ${PIPE_HIDES}` : `${cited} exited 0, so it shows no failure.`;
}
