import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import compactionStateExtension from "./index.ts";
import { isNearLimit } from "./prepare-ahead.ts";
import { prepareNow } from "./preparation.ts";
import { EVENT_ENTRY_TYPE } from "./store/events.ts";
import { REQUEST_CHANNEL, RESPONSE_CHANNEL } from "./tasks.ts";
import { assistantEntry, chain, compactionEntry, fakeCtx, fakePi, modelWith, NOT_RULES, textResponse, toolResultEntry, userEntry, withEnv } from "./test-support.ts";

const SETTINGS = { enabled: true, reserveTokens: 30_000, keepRecentTokens: 300 };
const WINDOW = 130_000;
const answerOf = (narrative: string, more: object = {}) => textResponse("```json\n" + JSON.stringify({ narrative, labels: NOT_RULES, corrections: [], lifts: [], decisions: [], deadEnds: [], now: { inProgress: [], next: [], blocked: [], resume: "r" }, ...more }) + "\n```");

const turns = (from: number, to: number): SessionEntry[] => Array.from({ length: to - from }, (_, i) => i + from).flatMap((i) => [
  userEntry(`m${i}`, `Request number ${i}: change the parser module`),
  assistantEntry(`a${i}`, "reading", [{ name: "bash", arguments: { command: `cat src/f${i}.ts` } }]),
  toolResultEntry(`t${i}`, `a${i}-t0`, "bash", "line of code\n".repeat(60)),
]);

interface Harness {
  models: () => string[];
  calls: Array<{ model: string; prompt: string; signal?: AbortSignal; answer: (message: AssistantMessage) => void; fail: (error: Error) => void }>;
  branch: SessionEntry[];
  turnEnd: (tokens?: number | null) => Promise<void>;
  compact: (overrides?: Record<string, unknown>) => Promise<{ compaction: { summary: string; firstKeptEntryId: string; tokensBefore: number; usage?: unknown } } | undefined>;
  emit: (event: string, payload?: Record<string, unknown>) => Promise<unknown>;
  log: () => Array<Record<string, any>>;
  ctx: any;
}

/** The extension in a session of six turns, its model answering only when the test says so. */
async function inSession(config: object, run: (session: Harness) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "longhaul-ahead-"));
  const logFile = path.join(dir, "log.jsonl");
  fs.writeFileSync(path.join(dir, "longhaul.json"), JSON.stringify(config));
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ compaction: SETTINGS }));
  try {
    await withEnv({ PI_CODING_AGENT_DIR: dir, PI_COMPACTOR: undefined, PI_COMPACT_STATE_DEBUG: logFile, PI_COMPACT_STATE_MODEL: undefined }, async () => {
      const { pi, emit } = fakePi();
      compactionStateExtension(pi);
      // A background-task service that answers at once, as on a pi that has one.
      pi.events.on(REQUEST_CHANNEL, (request) => pi.events.emit(RESPONSE_CHANNEL, { request_id: (request as { request_id: string }).request_id, ok: true, result: { tasks: [] } }));
      const calls: Harness["calls"] = [];
      const branch = chain(turns(0, 6));
      const complete = (...args: unknown[]) => new Promise<AssistantMessage>((answer, fail) => {
        const signal = (args[2] as { signal?: AbortSignal }).signal;
        signal?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError")), { once: true });
        calls.push({ model: `${(args[0] as { provider: string }).provider}/${(args[0] as { id: string }).id}`, prompt: (args[1] as { messages: Array<{ content: string }> }).messages[0].content, signal, answer, fail });
      });
      const { ctx } = fakeCtx({ branch, model: modelWith({ contextWindow: WINDOW }), cwd: dir, complete });
      let tokens: number | null = 90_000;
      Object.assign(ctx, { isProjectTrusted: () => false, getContextUsage: () => ({ tokens, contextWindow: WINDOW, percent: 1 }) });
      await run({
        calls, branch, ctx,
        models: () => calls.map((call) => call.model),
        emit: (event, payload = {}) => emit(event, payload, ctx),
        turnEnd: async (now = 90_000) => { tokens = now; await emit("turn_end", {}, ctx); await settle(); },
        compact: (overrides = {}) => emit("session_before_compact", { preparation: prepareNow(branch, SETTINGS, 101_000), branchEntries: [...branch], reason: "threshold", willRetry: false, signal: new AbortController().signal, ...overrides }, ctx) as never,
        log: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
      });
      await emit("session_shutdown", {}, ctx);
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Lets everything that waits on no model run. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate); };
const add = (branch: SessionEntry[], entries: SessionEntry[]) => { const linked = chain([branch.at(-1)!, ...entries]).slice(1); branch.push(...linked); };
const compactionLog = (session: Harness) => session.log().filter((line) => line.event === "compaction").at(-1);

test("isNearLimit: within 16,000 tokens of pi's limit, less on a small window, never over it or with compaction off", () => {
  const big = { enabled: true, reserveTokens: 32_768, keepRecentTokens: 20_000 };
  const at = (tokens: number, window = 163_840, settings = big) => isNearLimit(tokens, window, settings);
  assert.deepEqual([115_000, 115_073, 131_072, 131_073].map((tokens) => at(tokens)), [false, true, true, false]);
  assert.equal(at(120_000, 163_840, { ...big, enabled: false }), false);
  const small = { ...big, reserveTokens: 12_000 };
  assert.deepEqual([15_900, 16_100, 20_001].map((tokens) => at(tokens, 32_000, small)), [false, true, false]);
});

test("near the limit the answer is made in the background, and the compaction uses it without a call of its own", () => inSession({ prepareAhead: true }, async (session) => {
  await session.turnEnd(60_000);
  assert.equal(session.calls.length, 0, "far from the limit");
  await session.turnEnd();
  assert.equal(session.calls.length, 1);
  const cut = prepareNow(session.branch, SETTINGS, 1)!.firstKeptEntryId;
  await session.turnEnd(95_000);
  assert.equal(session.calls.length, 1, "one is enough");
  session.calls[0].answer(answerOf("prepared early"));
  await settle();
  add(session.branch, turns(6, 9));
  const result = await session.compact();
  assert.equal(session.calls.length, 1, "no second call");
  assert.match(result!.compaction.summary, /prepared early/);
  assert.equal(result!.compaction.firstKeptEntryId, cut, "everything since the prepared cut stays, word for word");
  assert.equal(result!.compaction.tokensBefore, 101_000);
  assert.deepEqual([compactionLog(session)?.preparedAhead?.used, compactionLog(session)?.narrative?.kind], [true, "diff"]);
  assert.equal(session.log().filter((line) => line.event === "prepared-ahead").length, 1);
}));

test("what was remembered while the answer was made is in the state, under an id of its own", () => inSession({ prepareAhead: true }, async (session) => {
  await session.turnEnd();
  session.calls[0].answer(answerOf("prepared early", { decisions: [{ text: "Chose sqlite for the cache index" }] }));
  await settle();
  add(session.branch, [userEntry("m9", "From now on never touch the vendored parser"), { type: "custom", id: "x1", parentId: null, timestamp: new Date().toISOString(), customType: EVENT_ENTRY_TYPE, data: { kind: "decision.add", id: "D1", text: "Kept the old tokenizer in place", source: "remember", span: 1, at: "2026-10-01T00:00:00.000Z", seq: 1, stateFormat: 1 } } as SessionEntry]);
  const result = await session.compact();
  assert.equal(session.calls.length, 1);
  assert.match(result!.compaction.summary, /D1 Decided[^\n]*Kept the old tokenizer/);
  assert.match(result!.compaction.summary, /D2 Decided[^\n]*Chose sqlite/);
}));

test("a compaction that arrives early waits for the answer in progress, and a cancel ends the wait and the call", () => inSession({ prepareAhead: true }, async (session) => {
  await session.turnEnd();
  const waiting = session.compact();
  await settle();
  assert.equal(session.calls.length, 1);
  session.calls[0].answer(answerOf("just in time"));
  assert.match((await waiting)!.compaction.summary, /just in time/);
  await session.emit("session_compact", { compactionEntry: compactionEntry("k", {}), fromExtension: true, reason: "threshold", willRetry: false });
  await session.turnEnd();
  const cancel = new AbortController();
  const cancelled = session.compact({ signal: cancel.signal });
  await settle();
  cancel.abort();
  assert.equal(await cancelled, undefined);
  assert.equal(session.calls.at(-1)!.signal?.aborted, true);
  assert.equal(session.log().at(-1)?.event, "aborted");
}));

test("a prepared answer that failed or was unreadable costs nothing but its call: the compaction asks anew, at pi's own cut", () => inSession({ prepareAhead: true, narrativePolicy: { transportRetry: { maxRetries: 0 } } }, async (session) => {
  await session.turnEnd();
  for (let i = 0; i < 300 && !session.log().some((line) => line.event === "prepared-ahead"); i++) { session.calls.at(-1)!.answer(textResponse("no json here")); await new Promise((resolve) => setTimeout(resolve, 10)); }
  const asked = session.calls.length;
  add(session.branch, turns(6, 9));
  const waiting = session.compact();
  await settle();
  assert.equal(session.calls.length, asked + 1);
  session.calls.at(-1)!.answer(answerOf("asked anew"));
  const result = await waiting;
  assert.match(result!.compaction.summary, /asked anew/);
  assert.equal(result!.compaction.firstKeptEntryId, prepareNow(session.branch, SETTINGS, 1)!.firstKeptEntryId);
  assert.deepEqual(compactionLog(session)?.preparedAhead, { used: false, reason: "failed" });
}));

for (const [reason, change] of Object.entries({
  instructions: async () => ({ customInstructions: "keep the parser work" }),
  overflow: async () => ({ reason: "overflow" }),
  model: async (session: Harness) => { session.ctx.model = modelWith({ id: "model-b", contextWindow: WINDOW }); return {}; },
  moved: async (session: Harness) => { session.branch.splice(12); return {}; },
  grown: async (session: Harness) => ({ preparation: prepareNow(session.branch, SETTINGS, 90_000 + 32_001) }),
} satisfies Record<string, (session: Harness) => Promise<object>>)) {
  test(`a prepared answer is dropped, and a new one asked, when it does not fit the compaction: ${reason}`, () => inSession({ prepareAhead: true }, async (session) => {
    await session.turnEnd();
    session.calls[0].answer(answerOf("prepared early"));
    await settle();
    const waiting = session.compact(await change(session));
    await settle();
    assert.equal(session.calls.length, 2);
    session.calls[1].answer(answerOf("asked anew"));
    assert.match((await waiting)!.compaction.summary, /asked anew/);
    assert.deepEqual(compactionLog(session)?.preparedAhead, { used: false, reason });
  }));
}

test("a model change, a move in the tree, a new session and the end of one each stop the call", async () => {
  for (const event of ["model_select", "session_tree", "session_start", "session_shutdown"]) await inSession({ prepareAhead: true }, async (session) => {
    await session.turnEnd();
    await session.emit(event, { model: modelWith() });
    assert.equal(session.calls[0].signal?.aborted, true, event);
    await settle();
    assert.deepEqual(session.log().filter((line) => line.event !== "extension-loaded"), [], "stopping it is no failure");
  });
});

test("a route the background pass found dead is not waited for again at the compaction", () => inSession({ prepareAhead: true, model: "cheap/small", routeProviders: ["example"] }, async (session) => {
  const small = modelWith({ provider: "cheap", id: "small", contextWindow: WINDOW });
  const find = session.ctx.modelRegistry.find;
  session.ctx.modelRegistry.find = (provider: string, id: string) => (provider === "cheap" ? small : find(provider, id));
  await session.turnEnd();
  assert.equal(session.models()[0], "cheap/small");
  session.calls[0].fail(new Error("401 unauthorized"));
  await settle();
  assert.deepEqual(session.models(), ["cheap/small", "example/model-a"]);
  session.calls[1].answer(answerOf("from the session's own model"));
  await settle();
  const result = session.compact();
  await settle();
  assert.equal(session.calls.length, 2, "the dead route is not asked again");
  assert.match((await result)!.compaction.summary, /own model/);
}));

test("on a small window less may come since the answer was asked for", () => inSession({ prepareAhead: true }, async (session) => {
  session.ctx.getContextUsage = () => ({ tokens: 45_000, contextWindow: 80_000, percent: 1 });
  await session.turnEnd();
  session.calls[0].answer(answerOf("prepared early"));
  await settle();
  void session.compact({ preparation: prepareNow(session.branch, SETTINGS, 45_000 + 20_001) });
  await settle();
  assert.equal(session.calls.length, 2);
}));

test("nothing is prepared unless it is turned on, in the turns mode, or for a session that opted out", async () => {
  for (const config of [{}, { prepareAhead: "yes" }, { prepareAhead: true, narrativeMode: "turns" }]) await inSession(config, async (session) => {
    await session.turnEnd();
    assert.equal(session.calls.length, 0, JSON.stringify(config));
  });
  await inSession({ prepareAhead: true }, async (session) => withEnv({ PI_COMPACTOR: "pi" }, async () => {
    await session.turnEnd();
    await session.turnEnd(null);
    assert.equal(session.calls.length, 0);
  }));
});
