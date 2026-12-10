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
/** Commands that change the machine wherever they run: privilege, package managers, global installs and settings.
 * A nix profile install persists; `nix shell` / `nix-shell -p` / `nix run` last one command, so they are not listed. */
const MACHINE_WIDE: RegExp[] = [
  /^(?:sudo|doas|pkexec|run0|sudoedit|su)\b/,
  /^(?:apt|apt-get|dnf|yum|zypper|brew|snap|apk)\s+(?:-\S+\s+)*(?:install|add|reinstall)\b/,
  /^pacman\s+-S/,
  /^(?:npm|pnpm)\s.*\s(?:-g|--global)\b/,
  /^yarn\s+global\b/,
  /^(?:pip[\d.]*|pipx)\s+install\b/,
  /^python[\d.]*\s+-m\s+pip\s+install\b/,
  /^(?:go|cargo|gem)\s+install\b/,
  /^uv\s+tool\s+install\b/,
  /^nix\s+profile\s+(?:install|add)\b/,
  /^nix-env\s+(?:-[a-zA-Z]*i[a-zA-Z]*|--install)\b/,
  /^git\b.*\sconfig\s+(?:--global|--system)\b/,
];
const PIPED_INSTALL = /\b(?:curl|wget)\b[^;&|]*\|\s*(?:sudo\s+)?(?:env\s+)?(?:\/\S*\/)?(?:(?:ba|z|da)?sh|python[\d.]*|perl|ruby|node)\b/;
/** A script fetched and run in one go: `$(curl …)`, `<(curl …)` or backticks. */
const FETCH_RUN = /(?:\$\(|<\(|`)\s*(?:curl|wget)\b/;
/** What runs a command without being it: a subshell or group opener, `!`, a shell keyword, a wrapper, or `sh -c '…'`. */
const WRAPPER = /^(?:[({!]\s*|(?:if|elif|while|until|then|do|else|exec|command|nohup|time|xargs(?:\s+-\S+)*|nice(?:\s+-n\s*-?\d+|\s+-\d+)?|env(?:\s+-\S+)*|(?:ba|z|da)?sh\s+(?:-[a-zA-Z]+\s+)*-[a-zA-Z]*c)\s+['"]?)/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/;
const REDIRECT = />>?\s*([^\s<>|;]+)/g;

const unquote = (word: string) => word.replace(/['"]/g, "");

/** The command a segment runs: wrappers and assignments taken off, the program named by its basename. */
function bare(segment: string): string {
  let command = segment.trim();
  for (let before = ""; before !== command; ) {
    before = command;
    command = command.replace(WRAPPER, "").replace(ASSIGNMENT, "").replace(/^\\(?=\w)/, "").replace(/^(['"])([^'"\s]+)\1(?=\s|$)/, "$2").trim();
  }
  // An absolute path names the program (/usr/bin/sudo); a relative one is the repository's own (.venv/bin/pip).
  return command.replace(/^\/\S*\//, "");
}

/** A path the command writes that resolves outside the repository, /tmp and /dev. Another variable is not resolved. */
function outside(word: string, cwd: string, home: string): boolean {
  const expanded = drivePath(unquote(word).replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, drivePath(home)));
  if (expanded.startsWith("$") || expanded.startsWith("&")) return false;
  const repository = drivePath(cwd), resolved = posix.resolve(repository, expanded);
  return ![repository, "/tmp", "/dev"].some((root) => resolved === root || resolved.startsWith(`${root}/`));
}

/** A Windows drive path (`C:\Users\x`) as an absolute POSIX path (`/C:/Users/x`), which posix.resolve otherwise reads as relative. */
const drivePath = (path: string) => (/^[A-Za-z]:[\\/]/.test(path) ? `/${path.replace(/\\/g, "/")}` : path);

function changesMachine(segment: string, cwd: string, home: string): boolean {
  if ([...segment.matchAll(REDIRECT)].some((match) => outside(match[1], cwd, home))) return true;
  const command = bare(segment.replace(/\s*\d*>>?\s*\S+/g, ""));
  if (MACHINE_WIDE.some((pattern) => pattern.test(command))) return true;
  const [word, ...rest] = command.split(/\s+/).map((part) => part.replace(/[)}]+;?$/, ""));
  // -t DIR (also -rt, -Dt) and --target-directory[=]DIR name where cp, mv, ln and install write; rsync's -t is times.
  const target = word === "rsync" ? -1 : rest.findIndex((arg) => /^-[a-zA-Z]*t$/.test(arg) || arg === "--target-directory");
  const targetDir = rest.find((arg) => arg.startsWith("--target-directory="))?.slice("--target-directory=".length) ?? (target >= 0 ? rest[target + 1] : undefined);
  if (WRITES_LAST.has(word) && targetDir) return outside(targetDir, cwd, home);
  const paths = rest.filter((arg) => !arg.startsWith("-"));
  if (WRITES_LAST.has(word)) return paths.length >= 2 && outside(paths[paths.length - 1], cwd, home);
  return WRITES_ALL.has(word) && paths.some((arg) => outside(arg, cwd, home));
}

/** Where one command ends and another starts: && || ; | & (not in 2>&1 or &>), a newline, $( <( and a backtick. */
const SEGMENTS = /&&|\|\||(?<![>&])&(?![>&])|\$\(|<\(|`|[;|\n]/;
const isPath = (word: string) => word === "." || /^\.{0,2}\//.test(word);
/** Flags whose value is a file of requirements or the project itself, not a package. */
const FILE_FLAGS = new Set(["-r", "--requirement", "-c", "--constraint", "-e", "--editable"]);

/** The package or tool names an install names: arguments that are neither options, nor the values of FILE_FLAGS, nor paths. */
function named(args: string[]): string[] {
  return args.filter((arg, index) => !arg.startsWith("-") && !FILE_FLAGS.has(args[index - 1] ?? "") && !isPath(unquote(arg)));
}

/** Whether one segment installs a named package or tool. */
function installs(segment: string): boolean {
  const words = bare(bare(segment).replace(/^(?:sudo|doas)(?:\s+-\S+)*\s+/, "")).split(/\s+/).map(unquote);
  const program = words[0].split("/").pop() ?? "";
  let [tool, ...rest] = [/^pip[\d.]*$/.test(program) ? "pip" : program, ...words.slice(1)];
  if (/^python[\d.]*$/.test(tool) && rest[0] === "-m") [tool, ...rest] = rest.slice(1);
  if (tool === "uv" && rest[0] === "pip") [tool, ...rest] = rest;
  const at = rest.findIndex((word) => !word.startsWith("-"));
  const [verb, args] = [rest[at] ?? "", rest.slice(at + 1)];
  if (tool === "make") return verb === "install";
  if (tool === "yarn") return verb === "add" || (verb === "global" && args[0] === "add");
  if (tool === "pipx" || (tool === "uv" && verb === "tool")) return verb === "install" || args[0] === "install";
  const verbs: Record<string, string[]> = { pip: ["install"], pip3: ["install"], uv: ["add"], npm: ["i", "install", "add"], pnpm: ["i", "install", "add"], bun: ["i", "install", "add"], go: ["install", "get"], cargo: ["install", "add"], gem: ["install"], bundle: ["add"], composer: ["require"] };
  return (verbs[tool] ?? []).includes(verb) && (tool === "go" && verb === "install" ? true : named(args).length > 0);
}

/**
 * The part of `command` that installs a named package or tool, wherever it lands: done once, an install holds for every
 * later session, so it is never a Lesson. Installing from the repository's own lockfile or manifest (`npm ci`,
 * `pip install -r requirements.txt`, `uv sync`) is repeated in every checkout, and running a tool without installing
 * it (`go run pkg@v`, `npx`, `nix shell`) installs nothing; neither is named.
 */
export function packageInstall(command: string): string | undefined {
  return command.split(SEGMENTS).map((segment) => segment.trim()).find((segment) => segment && installs(segment));
}

/** The part of `command` that changes the machine outside `cwd`, or undefined when it stays in the repository. */
export function machineChange(command: string, cwd: string, home: string): string | undefined {
  const piped = PIPED_INSTALL.exec(command) ?? FETCH_RUN.exec(command);
  if (piped) return piped[0];
  return command.split(SEGMENTS).map((segment) => segment.trim()).find((segment) => segment && changesMachine(segment, cwd, home));
}

const PROSE_PATH = /(?:^|[\s`'"(=,])((?:~(?=\/|[\s`'")\],;]|$)|\$HOME|\$\{HOME\})(?:\/[^\s`'")\],;]*)?|\/(?:usr|opt|etc|var|home|root|bin|sbin|lib|lib64|srv|mnt|media|snap|nix)(?:\/[^\s`'")\],;]*)?)/g;

/**
 * The first path in `text` that lies outside the repository, /tmp and /dev: a gotcha naming one describes this machine,
 * which a later session on another machine, or after the machine changed, cannot rely on (seen in use, 2026-12-10).
 */
export function outsidePath(text: string, cwd: string, home: string): string | undefined {
  return [...text.matchAll(PROSE_PATH)].map((match) => match[1].replace(/[.:]$/, "")).find((path) => outside(path, cwd, home));
}
