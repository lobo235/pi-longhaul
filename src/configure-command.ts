/**
 * `/longhaul-configure`: pi's own menus for the three settings whose right answer depends on the person
 * (`prepareAhead`, the Summarizer route, Lessons), written to longhaul.json. No model call. Every other key in the
 * file is kept as it is. Saving always leaves a file, defaults or not, because a missing one is what the startup
 * reminder goes by.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import { configPath, resolveStateConfig } from "./config.ts";
import { localOnlyRootsNotice } from "./notices.ts";
import { homeDirectory } from "./narrative/route-config.ts";

export const CONFIGURE_COMMAND = "longhaul-configure";
type Source = Record<string, unknown>;
type Ui = Pick<ExtensionCommandContext["ui"], "select" | "confirm" | "input" | "notify">;
export interface ConfigureContext {
  hasUI: boolean;
  ui: Ui;
  model: { provider: string } | undefined;
  modelRegistry: { getAvailable(): Array<{ provider: string; id: string }> };
}

/** The line shown when pi starts and there is no longhaul.json yet. */
export function unconfiguredNotice(file: string = configPath()): string | undefined {
  if (fs.lstatSync(file, { throwIfNoEntry: false })) return undefined;
  return `longhaul: running on its defaults. /${CONFIGURE_COMMAND} takes about a minute: have compactions prepared in the background, choose the summarizer, or keep the defaults (which ends this reminder).`;
}

/** The file's text, undefined when there is none; any other failure throws, so an unreadable file is never overwritten. */
function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // Taken for a missing file, a link whose target is away (an unmounted dotfiles volume) would be replaced by one.
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("it is a link to a file that does not exist");
    return undefined;
  }
}

function parseSource(text: string | undefined): Source {
  let parsed: unknown;
  try {
    parsed = text === undefined ? {} : JSON.parse(text);
  } catch {
    // JSON.parse's own message quotes the text around the error, which can be a header's secret.
    throw new Error("it is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("it does not hold a JSON object");
  return parsed as Source;
}

const configOf = (source: Source) => resolveStateConfig(() => JSON.stringify(source));

async function askPrepareAhead(ui: Ui, source: Source): Promise<Source> {
  const on = "On: the model is hosted, or my own server handles two or more requests at once";
  const off = "Off: my server handles one request at a time, or I am not sure (default)";
  const choice = await ui.select(
    "Prepare compactions in the background? Shortly before the context is full, Longhaul asks the summarizer while the agent goes on working, so the compaction hardly waits. An answer that goes unused costs that model call.",
    [on, off],
  );
  return choice === undefined ? source : { ...source, prepareAhead: choice === on };
}

/** The folders never sent to the route, asked one at a time; undefined when the person backed out. */
async function askLocalOnlyRoots(ui: Ui, roots: string[]): Promise<string[] | undefined> {
  for (;;) {
    const listed = roots.length ? ` Now: ${roots.join(", ")}.` : "";
    const answer = await ui.input(`A folder whose conversations must never go to that model, such as ~/work/client. Leave it empty when there are no more.${listed}`, "~/work/client");
    if (answer === undefined) return undefined;
    const root = answer.trim();
    if (!root) return roots;
    const unusable = localOnlyRootsNotice([root], homeDirectory());
    if (unusable) ui.notify(unusable, "warning");
    else if (!roots.includes(root)) {
      roots = [...roots, root];
      if (!fs.existsSync(root.replace(/^~(?=$|[\\/])/, homeDirectory() ?? "~"))) ui.notify(`${CONFIGURE_COMMAND}: ${root} does not exist yet; check the spelling`, "warning");
    }
  }
}

/** Nothing of the route is taken until every question is answered: a model without the privacy answers is no route. */
async function askSummarizer(ui: Ui, source: Source, ctx: ConfigureContext): Promise<Source> {
  const own = "The session's own model (default)";
  const models = ctx.modelRegistry.getAvailable().map((model) => `${model.provider}/${model.id}`);
  const model = await ui.select("Which model summarizes? With another model, the compacted part of each conversation is sent to that model's provider.", [own, ...models]);
  if (model === undefined) return source;
  if (model === own) {
    const { model: _route, ...rest } = source;
    return rest;
  }
  const current = configOf(source).routeProviders;
  const providers = [...new Set(ctx.modelRegistry.getAvailable().map((each) => each.provider))];
  const choices = new Map<string, string[]>();
  if (current.length) choices.set(`As now: ${current.join(", ")}`, current);
  if (ctx.model) choices.set(`Only sessions on ${ctx.model.provider}`, [ctx.model.provider]);
  if (providers.some((each) => each !== ctx.model?.provider)) choices.set(`Sessions on any of these: ${providers.join(", ")}`, providers);
  const picked = await ui.select(`Whose conversations may be sent to ${model}? Sessions on any other provider keep summarizing on their own model.`, [...choices.keys()]);
  const routeProviders = picked === undefined ? undefined : choices.get(picked);
  if (!routeProviders) return source;
  const localOnlyRoots = await askLocalOnlyRoots(ui, configOf(source).localOnlyRoots);
  return localOnlyRoots ? { ...source, model, routeProviders, ...(localOnlyRoots.length ? { localOnlyRoots } : {}) } : source;
}

async function askLessons(ui: Ui, source: Source): Promise<Source> {
  const on = "On: I have an extension that stores Lessons";
  const choice = await ui.select(
    "Lessons: let the agent mark a rule or a working fix for later sessions in the project? Longhaul only passes them on. Without another extension that stores and shows them, this does nothing.",
    [on, "Off (default)"],
  );
  if (choice === undefined) return source;
  const block = typeof source.lessons === "object" && source.lessons !== null && !Array.isArray(source.lessons) ? source.lessons : {};
  return { ...source, lessons: { ...block, enabled: choice === on } };
}

function changedLines(before: Source, after: Source): string[] {
  const shown = (value: unknown) => (value === undefined ? "not set" : JSON.stringify(value));
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => shown(before[key]) !== shown(after[key])).map((key) => `${key}: ${shown(before[key])} -> ${shown(after[key])}`);
}

/**
 * Replace the file in one step, keeping its mode, after copying the old one next to it. A symlinked longhaul.json
 * (a dotfiles repository) keeps its link: the file it points to is the one replaced. Returns the copy's path.
 */
function save(file: string, previous: string | undefined, next: Source): string | undefined {
  if (readText(file) !== previous) throw new Error("the file changed while the menu was open; nothing was saved");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const target = previous === undefined ? file : fs.realpathSync(file);
  const mode = previous === undefined ? 0o600 : fs.statSync(target).mode & 0o777;
  const backup = previous === undefined ? undefined : `${target}.bak-${new Date().toISOString().replace(/\D/g, "").slice(0, 17)}`;
  if (backup) fs.copyFileSync(target, backup, fs.constants.COPYFILE_EXCL);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode, flag: "wx" });
    fs.chmodSync(temporary, mode);
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return backup;
}

async function menu(ui: Ui, original: Source, ctx: ConfigureContext, isNew: boolean): Promise<Source | undefined> {
  let source = original;
  for (;;) {
    const config = configOf(source);
    const prepare = `Prepare compactions in the background: ${config.prepareAhead ? "on" : "off"}`;
    const summarizer = `Summarizer: ${config.modelSpec ?? "the session's own model"}`;
    const lessons = `Lessons for later sessions: ${config.lessons.enabled ? "on" : "off"}`;
    const changed = changedLines(original, source).length > 0;
    const done = changed ? "Save" : isNew ? "Keep the defaults" : "Close without changes";
    const choice = await ui.select("Longhaul settings", [prepare, summarizer, lessons, done]);
    if (choice === prepare) source = await askPrepareAhead(ui, source);
    else if (choice === summarizer) source = await askSummarizer(ui, source, ctx);
    else if (choice === lessons) source = await askLessons(ui, source);
    else return choice === done && (changed || isNew) ? source : undefined;
  }
}

export async function configure(ctx: ConfigureContext, file: string = configPath()): Promise<void> {
  const { ui } = ctx;
  if (!ctx.hasUI) return ui.notify(`${CONFIGURE_COMMAND}: needs pi's interactive mode; the settings are in ${file}`, "warning");
  let previous: string | undefined;
  let original: Source;
  try {
    previous = readText(file);
    original = parseSource(previous);
  } catch (error) {
    return ui.notify(`${CONFIGURE_COMMAND}: cannot read ${file}: ${(error as Error).message}. Fix or move it first; nothing was changed.`, "error");
  }
  const next = await menu(ui, original, ctx, previous === undefined);
  if (!next) return ui.notify(`${CONFIGURE_COMMAND}: nothing was changed`, "info");
  const lines = changedLines(original, next);
  if (lines.length && !(await ui.confirm(`Save to ${file}?`, lines.join("\n")))) return ui.notify(`${CONFIGURE_COMMAND}: nothing was changed`, "info");
  try {
    const backup = save(file, previous, next);
    const reload = configOf(original).lessons.enabled === configOf(next).lessons.enabled ? "" : " Lessons change after /reload.";
    ui.notify(`${CONFIGURE_COMMAND}: saved ${file}${backup ? `; the old one is ${backup}` : ""}.${reload}`, "info");
  } catch (error) {
    ui.notify(`${CONFIGURE_COMMAND}: could not save ${file}: ${(error as Error).message}`, "error");
  }
}

export function registerConfigureCommand(pi: ExtensionAPI): void {
  pi.registerCommand(CONFIGURE_COMMAND, {
    description: "Choose Longhaul's settings: background preparation, the summarizer model, Lessons",
    handler: async (_args, ctx) => configure(ctx),
  });
}
