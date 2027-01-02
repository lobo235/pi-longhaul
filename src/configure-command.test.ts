import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { configure, unconfiguredNotice, type ConfigureContext } from "./configure-command.ts";
import compactionStateExtension from "./index.ts";
import { fakeCtx, fakePi, withEnv } from "./test-support.ts";

/** Answers are matched by how the option starts; undefined is Esc. A dialog with no answer left fails the test. */
function dialogs(answers: Array<string | boolean | undefined>, over: Partial<ConfigureContext> = {}) {
  const notices: string[] = [];
  const shown: string[] = [];
  const next = (title: string) => {
    shown.push(title);
    assert.ok(answers.length, `unexpected dialog: ${title}`);
    return answers.shift();
  };
  const ctx: ConfigureContext = {
    hasUI: true,
    model: { provider: "local" },
    modelRegistry: { getAvailable: () => [{ provider: "local", id: "big" }, { provider: "example", id: "cheap" }] },
    ui: {
      select: async (title, options) => {
        const answer = next(title);
        if (answer === undefined) return undefined;
        const option = options.find((each) => each.startsWith(String(answer)));
        assert.ok(option, `no option ${String(answer)} in ${options.join(" | ")}`);
        return option;
      },
      input: async (title) => next(title) as string | undefined,
      confirm: async (title, message) => next(`${title}\n${message}`) as boolean,
      notify: (message) => void notices.push(message),
    },
    ...over,
  };
  return { ctx, notices, shown, answers };
}

function scratch(t: TestContext, text?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "longhaul-configure-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "longhaul.json");
  if (text !== undefined) fs.writeFileSync(file, text);
  return file;
}
const read = (file: string): unknown => JSON.parse(fs.readFileSync(file, "utf8"));
const siblings = (file: string) => fs.readdirSync(path.dirname(file)).sort();

test("keeping the defaults saves an empty config, which ends the reminder", async (t) => {
  const file = scratch(t);
  assert.match(unconfiguredNotice(file) ?? "", /\/longhaul-configure/);
  await configure(dialogs(["Keep the defaults"]).ctx, file);
  assert.deepEqual(read(file), {});
  assert.equal(unconfiguredNotice(file), undefined);
  assert.deepEqual(siblings(file), ["longhaul.json"]);
});

test("Esc on a first run saves nothing, so the reminder stays", async (t) => {
  const file = scratch(t);
  const { ctx, notices } = dialogs([undefined]);
  await configure(ctx, file);
  assert.equal(fs.existsSync(file), false);
  assert.match(notices.at(-1) ?? "", /nothing was changed/);
});

test("a change keeps every other key and leaves a copy of the old file", async (t) => {
  const old = '{"caps":{"hardChars":20000},"lessons":{"enabled":false,"perSession":9},"future":[1]}';
  const file = scratch(t, old);
  const { ctx, shown } = dialogs(["Prepare", "On", "Lessons", "On", "Save", true]);
  await configure(ctx, file);
  assert.deepEqual(read(file), { caps: { hardChars: 20000 }, lessons: { enabled: true, perSession: 9 }, future: [1], prepareAhead: true });
  assert.match(shown.at(-1) ?? "", /prepareAhead: not set -> true/);
  const [backup] = siblings(file).filter((name) => name.includes(".bak-"));
  assert.equal(fs.readFileSync(path.join(path.dirname(file), backup), "utf8"), old);
  assert.equal(siblings(file).length, 2);
});

test("declining the diff, or closing without a change, leaves the file's bytes alone", async (t) => {
  const old = '{ "prepareAhead":   false }';
  const file = scratch(t, old);
  await configure(dialogs(["Prepare", "On", "Save", false]).ctx, file);
  await configure(dialogs(["Close"]).ctx, file);
  assert.equal(fs.readFileSync(file, "utf8"), old);
  assert.deepEqual(siblings(file), ["longhaul.json"]);
});

test("a route is saved with the providers allowed to use it and the folders kept off it; an unusable folder is asked again", async (t) => {
  const file = scratch(t);
  const { ctx, notices } = dialogs(["Summarizer", "example/cheap", "Only sessions on local", "relative/dir", "~/no-such-longhaul-folder", os.homedir(), "", "Save", true]);
  await configure(ctx, file);
  assert.deepEqual(read(file), { model: "example/cheap", routeProviders: ["local"], localOnlyRoots: ["~/no-such-longhaul-folder", os.homedir()] });
  assert.match(notices[0], /relative\/dir/);
  assert.match(notices[1], /does not exist yet/);
  assert.equal(notices.length, 3, "a folder that exists gets no warning");
});

test("with one provider there is one choice of sessions, and no folder list is written when none was named", async (t) => {
  const file = scratch(t);
  const { ctx } = dialogs(["Summarizer", "local/big", "Only", "", "Save", true], { modelRegistry: { getAvailable: () => [{ provider: "local", id: "big" }] } });
  const select = ctx.ui.select;
  ctx.ui.select = async (title, options) => {
    if (title.startsWith("Whose")) assert.deepEqual(options, ["Only sessions on local"]);
    return select(title, options);
  };
  await configure(ctx, file);
  assert.deepEqual(read(file), { model: "local/big", routeProviders: ["local"] });
});

test("backing out of the route's privacy questions sets no route", async (t) => {
  for (const back of [["Only", undefined], [undefined]]) {
    const file = scratch(t);
    await configure(dialogs(["Summarizer", "example/cheap", ...back, "Keep the defaults"]).ctx, file);
    assert.deepEqual(read(file), {});
  }
});

test("going back to the session's own model drops the route and keeps the folder list", async (t) => {
  const file = scratch(t, JSON.stringify({ model: "example/cheap", routeProviders: ["local"], localOnlyRoots: ["~/work"] }));
  await configure(dialogs(["Summarizer: example/cheap", "The session's own", "Save", true]).ctx, file);
  assert.deepEqual(read(file), { routeProviders: ["local"], localOnlyRoots: ["~/work"] });
});

test("a file that is not a JSON object is reported and never overwritten", async (t) => {
  for (const text of ['{"summarizerHeaders":{"x":{api-key: FAKEKEY-01"}}}', "[]", "null"]) {
    const file = scratch(t, text);
    const { ctx, notices } = dialogs([]);
    await configure(ctx, file);
    assert.match(notices[0], /cannot read/);
    assert.doesNotMatch(notices[0], /FAKEKEY/);
    assert.equal(fs.readFileSync(file, "utf8"), text);
  }
});

test("a file another session wrote while the menu was open is not overwritten", async (t) => {
  const file = scratch(t, "{}");
  const { ctx, notices } = dialogs(["Prepare", "On", "Save", true]);
  const confirm = ctx.ui.confirm;
  ctx.ui.confirm = async (...args) => {
    fs.writeFileSync(file, '{"narrativeMode":"turns"}');
    return confirm(...args);
  };
  await configure(ctx, file);
  assert.deepEqual(read(file), { narrativeMode: "turns" });
  assert.match(notices.at(-1) ?? "", /changed while the menu was open/);
});

test("a symlinked config keeps its link and its mode", { skip: process.platform === "win32" }, async (t) => {
  const file = scratch(t);
  const real = path.join(path.dirname(file), "dotfiles.json");
  fs.writeFileSync(real, "{}", { mode: 0o640 });
  fs.chmodSync(real, 0o640);
  fs.symlinkSync(real, file);
  await configure(dialogs(["Prepare", "On", "Save", true]).ctx, file);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
  assert.deepEqual(read(real), { prepareAhead: true });
  assert.equal(fs.statSync(real).mode & 0o777, 0o640);
});

test("a link whose target is missing is reported and kept, and brings no reminder", { skip: process.platform === "win32" }, async (t) => {
  const file = scratch(t);
  fs.symlinkSync(path.join(path.dirname(file), "away.json"), file);
  assert.equal(unconfiguredNotice(file), undefined);
  const { ctx, notices } = dialogs([]);
  await configure(ctx, file);
  assert.match(notices[0], /link to a file that does not exist/);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true);
});

test("without dialogs the command says so and writes nothing", async (t) => {
  const file = scratch(t);
  const { ctx, notices } = dialogs([], { hasUI: false });
  await configure(ctx, file);
  assert.match(notices[0], /interactive/);
  assert.equal(fs.existsSync(file), false);
});

test("the reminder shows only when pi starts in a terminal, without a config, with Longhaul compacting", async (t) => {
  const file = scratch(t);
  const reminded = async (reason: string, mode: string, compactor?: string) =>
    withEnv({ PI_CODING_AGENT_DIR: path.dirname(file), PI_COMPACT_STATE_DEBUG: "off", PI_COMPACTOR: compactor }, async () => {
      const { pi, emit, commands } = fakePi();
      compactionStateExtension(pi);
      assert.ok(commands.get("longhaul-configure"), "the command is registered");
      const { ctx, notices } = fakeCtx();
      await emit("session_start", { type: "session_start", reason }, Object.assign(ctx, { mode }));
      return notices.some((notice) => notice.text.includes("/longhaul-configure"));
    });
  assert.equal(await reminded("startup", "tui"), true);
  for (const reason of ["reload", "new", "resume", "fork"]) assert.equal(await reminded(reason, "tui"), false, reason);
  for (const mode of ["rpc", "json", "print"]) assert.equal(await reminded("startup", mode), false, mode);
  assert.equal(await reminded("startup", "tui", "pi"), false, "stood down");
  fs.writeFileSync(file, "{}");
  assert.equal(await reminded("startup", "tui"), false, "configured");
});
