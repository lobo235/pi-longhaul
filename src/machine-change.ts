/**
 * Whether a shell command changes the machine outside the repository it ran in. A gotcha's fix is taught to every later
 * session in the project, so a fix that symlinks into the developer's bin directory, installs a package or rewrites a
 * global setting would be repeated on whatever machine reads it (seen in use, 2026-12-10). A lexical check: it reads
 * the command as written, so a write hidden in a script, a variable or an alias is not seen.
 */
import { posix } from "node:path";

/** Commands whose last path argument is where they write, and commands that write every path they are given. */
const WRITES_LAST = new Set(["ln", "cp", "mv", "install", "rsync"]);
const WRITES_ALL = new Set(["rm", "rmdir", "mkdir", "touch", "chmod", "chown", "tee"]);
/** Commands that change the machine wherever they run: privilege, package managers, global installs and settings. */
const MACHINE_WIDE: RegExp[] = [
  /^(?:sudo|doas)\b/,
  /^(?:apt|apt-get|dnf|yum|zypper|brew|snap|apk)\s+(?:-\S+\s+)*(?:install|add|reinstall)\b/,
  /^pacman\s+-S/,
  /^(?:npm|pnpm)\s.*\s(?:-g|--global)\b/,
  /^yarn\s+global\b/,
  /^(?:pip3?|pipx)\s+install\b/,
  /^python[\d.]*\s+-m\s+pip\s+install\b/,
  /^(?:go|cargo|gem)\s+install\b/,
  /^uv\s+tool\s+install\b/,
  /^git\s+config\s+(?:--global|--system)\b/,
];
const PIPED_INSTALL = /\b(?:curl|wget)\b[^;&|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/;
const REDIRECT = />>?\s*([^\s<>|;]+)/g;

const unquote = (word: string) => word.replace(/^['"]|['"]$/g, "");

/** A path the command writes that resolves outside the repository, /tmp and /dev. Another variable is not resolved. */
function outside(word: string, cwd: string, home: string): boolean {
  const expanded = unquote(word).replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, home);
  if (expanded.startsWith("$") || expanded.startsWith("&")) return false;
  const resolved = posix.resolve(cwd, expanded);
  return ![cwd, "/tmp", "/dev"].some((root) => resolved === root || resolved.startsWith(`${root}/`));
}

function changesMachine(segment: string, cwd: string, home: string): boolean {
  if ([...segment.matchAll(REDIRECT)].some((match) => outside(match[1], cwd, home))) return true;
  let command = segment.replace(/\s*\d*>>?\s*\S+/g, "");
  while (ASSIGNMENT.test(command)) command = command.replace(ASSIGNMENT, "");
  if (MACHINE_WIDE.some((pattern) => pattern.test(command))) return true;
  const [word, ...rest] = command.split(/\s+/);
  const paths = rest.filter((arg) => !arg.startsWith("-"));
  if (WRITES_LAST.has(word)) return paths.length >= 2 && outside(paths[paths.length - 1], cwd, home);
  return WRITES_ALL.has(word) && paths.some((arg) => outside(arg, cwd, home));
}

/** The part of `command` that changes the machine outside `cwd`, or undefined when it stays in the repository. */
export function machineChange(command: string, cwd: string, home: string): string | undefined {
  const piped = PIPED_INSTALL.exec(command);
  if (piped) return piped[0];
  return command.split(/&&|\|\||[;|\n]/).map((segment) => segment.trim()).find((segment) => segment && changesMachine(segment, cwd, home));
}
