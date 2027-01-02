import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import { prepareNow, type Preparation, type Settings } from "./preparation.ts";
import { assistantEntry, chain, compactionEntry, customEntry, toolResultEntry, userEntry } from "./test-support.ts";

// pi does not export prepareCompaction; its file is read from the vendored pi so a change there fails here, not in a session.
const compactionModule = pathToFileURL(path.join(import.meta.dirname, "..", "node_modules", "@earendil-works", "pi-coding-agent", "dist", "core", "compaction", "compaction.js")).href;
const { prepareCompaction } = (await import(compactionModule)) as { prepareCompaction: (entries: SessionEntry[], settings: Settings) => Preparation | undefined };
const settings = (keepRecentTokens: number): Settings => ({ enabled: true, reserveTokens: 1000, keepRecentTokens });

/** A session of `turns` user turns, each with reads, an edit and a long result. */
function session(turns: number, from = 0): SessionEntry[] {
  return Array.from({ length: turns }, (_, i) => i + from).flatMap((i) => [
    userEntry(`u${i}`, `Request number ${i}: change the parser`),
    assistantEntry(`a${i}`, "reading", [{ name: "read", arguments: { path: `src/f${i}.ts` } }, { name: "edit", arguments: { path: `src/e${i}.ts` } }]),
    toolResultEntry(`r${i}`, `a${i}-t0`, "read", "line of code\n".repeat(60)),
    toolResultEntry(`s${i}`, `a${i}-t1`, "edit", "ok"),
    customEntry(`c${i}`, "note", { i }),
    assistantEntry(`b${i}`, "writing", [{ name: "write", arguments: { path: `src/w${i}.ts` } }]),
    toolResultEntry(`w${i}`, `b${i}-t0`, "write", "written"),
  ]);
}

function same(branch: SessionEntry[], keep: number): Preparation | undefined {
  const theirs = prepareCompaction(branch, settings(keep));
  const ours = prepareNow(branch, settings(keep), theirs?.tokensBefore ?? 0);
  // A key whose value is undefined is no difference.
  const plain = (value: Preparation | undefined) => value && { ...value, previousSummary: value.previousSummary ?? null };
  assert.deepEqual(plain(ours), plain(theirs), `keepRecentTokens ${keep}, ${branch.length} entries`);
  return ours;
}

test("prepareNow cuts where pi's own prepareCompaction does, at every size, in the middle of a turn or between turns", () => {
  const branch = chain(session(8));
  let split = 0, whole = 0;
  for (let length = 1; length <= branch.length; length += 3) for (const keep of [1, 100, 300, 700, 1500, 50_000]) {
    const prepared = same(branch.slice(0, length), keep);
    if (prepared) prepared.isSplitTurn ? split++ : whole++;
  }
  assert.ok(split > 5 && whole > 1, `${split} split, ${whole} whole`);
});

test("prepareNow after an earlier compaction starts at what that one kept, by pi or by an extension", () => {
  for (const fromHook of [true, false]) {
    const before = session(4);
    const compaction = { ...(compactionEntry("k1", { readFiles: ["src/old.ts"], modifiedFiles: ["src/was-edited.ts"] }, fromHook) as object), summary: "earlier work", firstKeptEntryId: "a3" } as SessionEntry;
    const branch = chain([...before, compaction, ...session(4, 4)]);
    for (const keep of [1, 300, 900]) {
      const prepared = same(branch, keep);
      assert.equal(prepared?.previousSummary, "earlier work");
      assert.equal(prepared?.fileOps.read.has("src/old.ts"), !fromHook);
    }
    same(branch.slice(0, before.length + 1), 1);
  }
});

test("prepareNow reads the calls a codemode script made, and the setup guide's session", () => {
  const nested = toolResultEntry("n1", "x-t0", "codemode", "done") as SessionEntry & { message: Record<string, unknown> };
  nested.message.nestedCalls = { calls: [{ name: "read", arguments: { path: "src/inner.ts" } }, { name: "bash", arguments: { command: "ls" } }, { name: "read", arguments: {} }] };
  const branch = chain([userEntry("u", "go"), assistantEntry("x", "run", [{ name: "codemode", arguments: { code: "1" } }]), nested, ...session(3)]);
  assert.ok(same(branch, 300)?.fileOps.read.has("src/inner.ts"));
  const lines = fs.readFileSync(path.join(import.meta.dirname, "..", "fixtures", "setup-check-session.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as SessionEntry);
  for (const keep of [2000, 20_000]) assert.ok(same(lines.slice(1), keep));
});

test("prepareNow leaves a branch with a context edit to pi, and an empty one", () => {
  const edit = { type: "context_edit", id: "e1", parentId: null, timestamp: new Date(0).toISOString(), targetId: "r1", replacement: { content: [{ type: "text", text: "cut" }] } } as unknown as SessionEntry;
  assert.equal(prepareNow(chain([...session(4), edit]), settings(100), 1), undefined);
  assert.equal(prepareNow([], settings(100), 1), undefined);
});
