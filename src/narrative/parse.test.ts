import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_CAPS } from "../store/events.ts";

import { ANSWER_SCAN_CHARS, extractJsonCandidate, missingJsonShape, parseNarrativeAnswer } from "./parse.ts";

const diff = { narrative: "n", corrections: [], lifts: [], decisions: [], deadEnds: [], now: { inProgress: [], next: [], blocked: [], resume: "r" } };
const fenced = "```json\n" + JSON.stringify(diff) + "\n```";

test("parseNarrativeAnswer: a fenced block, a bare object, and an object with prose around it all parse (trailing prose is tolerated, not an error)", () => {
  for (const text of [fenced, JSON.stringify(diff), `Here is the state:\n${fenced}\nLet me know if you want changes.`, `${JSON.stringify(diff)}\n\nDone.`]) {
    const result = parseNarrativeAnswer(text);
    assert.equal(result.ok, true, text.slice(0, 30));
    if (result.ok) assert.deepEqual(result.diff, diff);
  }
  const withProse = parseNarrativeAnswer(`intro\n${fenced}\noutro`);
  assert.ok(withProse.ok && withProse.prose === "intro\n\noutro");
});

test("parseNarrativeAnswer: the not-a-diff ladder (table; valid JSON of the wrong top-level type is wrong-type, not schema)", () => {
  const cases: Array<[string, string | undefined, string, RegExp]> = [
    ["", undefined, "empty", /no content/],
    ["   \n", undefined, "empty", /no content/],
    ["```json\n{\"narrative\": \"cut off", "length", "truncated", /stop reason length/],
    ["```json\n{not json}\n```", undefined, "invalid-json", /Unexpected|JSON/],
    ["[1,2,3]", undefined, "wrong-type", /array/],
    ["\"just a string\"", undefined, "wrong-type", /string/],
    ["null", undefined, "wrong-type", /null/],
    ["```json\n{\"narrative\": 5}\n```", undefined, "schema", /\/narrative/],
    ["I cannot produce that.", undefined, "invalid-json", /no JSON object/],
  ];
  for (const [text, stopReason, reason, detail] of cases) {
    const result = parseNarrativeAnswer(text, stopReason);
    assert.ok(!result.ok, text);
    assert.equal(result.reason, reason, text);
    assert.match(result.detail, detail, text);
  }
});

test("parseNarrativeAnswer: a length stop with a complete object still parses", () => {
  const result = parseNarrativeAnswer(fenced, "length");
  assert.equal(result.ok, true);
});

test("extractJsonCandidate: prefers the first fenced block, falls back to the outermost braces, undefined when neither exists", () => {
  assert.deepEqual(extractJsonCandidate("a\n```json\n{\"x\":1}\n```\nb {\"y\":2}"), { json: "{\"x\":1}", prose: "a\n\nb {\"y\":2}" });
  assert.deepEqual(extractJsonCandidate("say {\"x\":{\"y\":1}} now"), { json: "{\"x\":{\"y\":1}}", prose: "say  now" });
  assert.equal(extractJsonCandidate("nothing here"), undefined);
});

test("parseNarrativeAnswer: shape slips are normalised into the schema's bounds instead of costing the answer (table)", () => {
  const long = "word ".repeat(90);
  const cases: Array<[string, Record<string, unknown>, (parsed: Record<string, any>) => void]> = [
    ["an over-long resume is clipped to the bound", { now: { ...diff.now, resume: long } }, (d) => { assert.ok(d.now.resume.length <= 400 && d.now.resume.length > 390); assert.ok(d.now.resume.endsWith("…")); }],
    ["an over-long Now item is clipped, an over-long list is cut", { now: { ...diff.now, next: [long, ...Array.from({ length: 30 }, (_, i) => `step ${i}`)] } }, (d) => { assert.equal(d.now.next.length, 24); assert.ok(d.now.next[0].length <= 400 && d.now.next[0].length > 390); }],
    ["an evidence ref that cannot be a ref is dropped", { decisions: [{ text: "kept it", evidence: "the last command that ran the suite" }] }, (d) => assert.deepEqual(d.decisions, [{ text: "kept it" }])],
    ["a dead end is its three parts in one sentence each, and one without all three is left out", { deadEnds: [{ tried: "a lock file.", failed: "two runs both got it", instead: "an advisory lock in the database", evidence: "E1" }, { tried: "sed on the config", failed: "the pattern was wrong" }, { tried: "npm test", failed: "a typo", instead: "n/a" }, { tried: "x", failed: " - ", instead: "None." }, { text: "tried a cache and it broke" }, "a plain sentence", null] }, (d) => assert.deepEqual(d.deadEnds, [{ text: "a lock file. Why it failed: two runs both got it. Used instead: an advisory lock in the database." }])],
    ["a dead end's parts are cut so that all three fit one record", { deadEnds: [{ tried: "try ".repeat(300), failed: "fail ".repeat(300), instead: "now ".repeat(300) }] }, (d) => assert.ok(d.deadEnds[0].text.length <= DEFAULT_CAPS.itemChars && /Used instead: (now ){70}/.test(d.deadEnds[0].text))],
    ["null optionals and missing lists read as absent and empty", { objective: null, lifts: undefined, corrections: null, now: { resume: "r" } }, (d) => { assert.equal("objective" in d, false); assert.deepEqual([d.lifts, d.corrections, d.now.inProgress], [[], [], []]); }],
    ["a null doneWhen is absent", { objective: { messageRef: "u1", text: "build it", doneWhen: null } }, (d) => assert.deepEqual(d.objective, { messageRef: "u1", text: "build it" })],
  ];
  for (const [name, overrides, check] of cases) {
    const result = parseNarrativeAnswer("```json\n" + JSON.stringify({ ...diff, ...overrides }) + "\n```");
    assert.ok(result.ok, `${name}: ${result.ok ? "" : result.detail}`);
    if (result.ok) check(result.diff as never);
  }
});

test("parseNarrativeAnswer: a malformed item costs itself, never the answer (table)", () => {
  const cases: Array<[string, Record<string, unknown>, (parsed: Record<string, any>) => void]> = [
    ["a number as a value is its text", { values: [{ name: "port", value: 8123, ref: "u1" }] }, (d) => assert.deepEqual(d.values, [{ name: "port", value: "8123", ref: "u1" }])],
    ["an over-long value ref keeps the turn it names", { values: [{ name: "port", value: "8123", ref: "the user's message u12, second reply" }] }, (d) => assert.equal(d.values[0].ref, "u12")],
    ["a value ref that names no turn is unknown, so code looks the value up", { values: [{ name: "a", value: "1", ref: "the last benchmark the agent ran" }, { name: "b", value: "2" }, { name: "c", value: "3", ref: null }] }, (d) => assert.deepEqual(d.values.map((v: { ref: string }) => v.ref), ["?", "?", "?"])],
    ["a value with no name or value is dropped", { values: [{ value: "1", ref: "u1" }, { name: "x", ref: "u1" }, "8123", { name: "ok", value: "2", ref: "u1" }] }, (d) => assert.deepEqual(d.values, [{ name: "ok", value: "2", ref: "u1" }])],
    ["a record written as plain text is the record", { decisions: ["kept sqlite"] }, (d) => assert.deepEqual(d.decisions, [{ text: "kept sqlite" }])],
    ["an objective that names no message and has no words is absent", { objective: { messageRef: "the request" } }, (d) => assert.equal("objective" in d, false)],
    ["a request named in brackets, in capitals or with words after it", { objective: { messageRef: "[u7]" } }, (d) => {
      assert.deepEqual(d.objective, { messageRef: "u7" });
      for (const messageRef of ["U7", "u7: fix it"]) { const again = parseNarrativeAnswer(JSON.stringify({ ...diff, objective: { messageRef } })); assert.deepEqual(again.ok && again.diff.objective, { messageRef: "u7" }); }
    }],
    ["a short ref that names two messages is never read as the first", { lifts: [{ target: "u3, u5", messageRef: "u7", text: "both are off" }] }, (d) => assert.equal(d.lifts[0].target, "u3, u5")],
    ["an objective named by its message alone", { objective: { messageRef: "u1" } }, (d) => assert.deepEqual(d.objective, { messageRef: "u1" })],
    ["a bare ordinal is an objective too", { objective: "u12" }, (d) => assert.deepEqual(d.objective, { messageRef: "u12" })],
    ["a malformed doneWhen leaves the objective", { objective: { messageRef: "u1", text: "build it", doneWhen: { text: "tests pass" } } }, (d) => assert.deepEqual(d.objective, { messageRef: "u1", text: "build it" })],
    ["a rule or lift missing a field stays, for validation to ask about", { corrections: ["always use tabs", { text: "no mocks" }], lifts: [{ text: "tabs are fine" }] }, (d) => { assert.deepEqual(d.corrections, [{ messageRef: "?", text: "always use tabs" }, { messageRef: "?", text: "no mocks" }]); assert.deepEqual(d.lifts, [{ target: "?", messageRef: "?", text: "tabs are fine" }]); }],
    ["a Now list written as one line, and an item that is no text", { now: { inProgress: "the parser", next: [{ step: 1 }, "ship"], blocked: [], resume: "r" } }, (d) => { assert.deepEqual(d.now.inProgress, ["the parser"]); assert.deepEqual(d.now.next, ["ship"]); }],
    ["a list past its bound is cut", { decisions: Array.from({ length: 40 }, (_, i) => ({ text: `d${i}` })) }, (d) => assert.equal(d.decisions.length, 32)],
    ["an over-long narrative is clipped", { narrative: "word ".repeat(820) }, (d) => { assert.ok(d.narrative.length <= 4000 && d.narrative.length > 3990); assert.ok(d.narrative.endsWith("…")); }],
  ];
  for (const [name, overrides, check] of cases) {
    const result = parseNarrativeAnswer(JSON.stringify({ ...diff, ...overrides }));
    assert.ok(result.ok, `${name}: ${result.ok ? "" : result.detail}`);
    if (result.ok) check(result.diff as never);
  }
  for (const broken of [{ narrative: undefined }, { now: "resume the work" }]) assert.equal(parseNarrativeAnswer(JSON.stringify({ ...diff, ...broken })).ok, false, "without a narrative or Now it is no answer");
});

test("extractJsonCandidate: unescaped double quotes inside a string are escaped when that is what makes the object parse", () => {
  const text = 'Here it is: {"now": {"inProgress": [], "next": ["run "make check" again"], "blocked": [], "resume": "say "done""}}';
  const candidate = extractJsonCandidate(text);
  assert.ok(candidate);
  assert.deepEqual(JSON.parse(candidate.json), { now: { inProgress: [], next: ['run "make check" again'], blocked: [], resume: 'say "done"' } });
});

test("extractJsonCandidate: a truncated object is not repaired into something else", () => {
  assert.equal(extractJsonCandidate('{"now": {"inProgress": ["a"'), undefined);
  assert.equal(missingJsonShape('{"now": {"inProgress": ["a"'), "unclosed");
  assert.equal(missingJsonShape('{"now": {"resume": "edit "a.ts": then'), "open-string");
});

test("extractJsonCandidate: an answer that ends on a closer but is missing the outer ones is closed, when that is what makes it parse", () => {
  const text = 'Done. {"now": {"inProgress": ["a"], "next": [], "blocked": [], "resume": "r"}';
  const candidate = extractJsonCandidate(text);
  assert.ok(candidate);
  assert.deepEqual(JSON.parse(candidate.json), { now: { inProgress: ["a"], next: [], blocked: [], resume: "r" } });
  assert.deepEqual(JSON.parse(extractJsonCandidate('{"a": [{"b": 1}]')!.json), { a: [{ b: 1 }] });
  assert.equal(missingJsonShape(text), "unclosed");
});

test("escapeInnerQuotes: a bare quote followed by a colon or comma inside a value is escaped when the string's place says it cannot end there", () => {
  const text = '{"now": {"inProgress": [], "next": ["fix "a.ts", then rerun"], "blocked": [], "resume": "edit "a.ts": then run "make check", then commit"}}';
  const candidate = extractJsonCandidate(text);
  assert.ok(candidate);
  assert.deepEqual(JSON.parse(candidate.json), { now: { inProgress: [], next: ['fix "a.ts", then rerun'], blocked: [], resume: 'edit "a.ts": then run "make check", then commit' } });
});

test("extractJsonCandidate: a fenced answer one closer short, and a trailing comma, are repaired when that is what makes them parse", () => {
  const fenced = 'Here:\n```json\n{"now": {"inProgress": [], "next": ["a"], "blocked": [], "resume": "r"}\n```';
  assert.deepEqual(JSON.parse(extractJsonCandidate(fenced)!.json), { now: { inProgress: [], next: ["a"], blocked: [], resume: "r" } });
  const unfencedTail = '{"now": {"inProgress": [], "next": [], "blocked": [], "resume": "r"}\n```';
  assert.deepEqual(JSON.parse(extractJsonCandidate(unfencedTail)!.json), { now: { inProgress: [], next: [], blocked: [], resume: "r" } });
  const comma = '{"decisions": [{"text": "kept, it", "evidence": "C1"},], "deadEnds": [],}';
  assert.deepEqual(JSON.parse(extractJsonCandidate(comma)!.json), { decisions: [{ text: "kept, it", evidence: "C1" }], deadEnds: [] });
});

test("extractJsonCandidate: a long malformed answer full of quotes is scanned in linear time (security.md T4: no event-loop stall)", () => {
  const answer = `{"a":[${'"",'.repeat(100_000)}`;
  // The best of three: one run on a loaded host or a slow runner measures the host, not the scan (load 16, 2026-12-10).
  const elapsedMs = Math.min(...Array.from({ length: 3 }, () => {
    const started = performance.now();
    extractJsonCandidate(answer);
    return performance.now() - started;
  }));
  assert.ok(elapsedMs < 500, `took ${Math.round(elapsedMs)} ms for ${answer.length} chars; quadratic was ~4 s`);
});

test("extractJsonCandidate: what counts as a fence (table; pinned before the regex became a scan)", () => {
  const cases: Array<[string, string, { json: string; prose: string } | undefined]> = [
    ["CRLF line ends", "a\r\n```json\r\n{\"x\":1}\r\n```\r\nb", { json: "{\"x\":1}", prose: "a\r\n\r\nb" }],
    ["an upper-case language tag is not an opener", "```JSON\n{\"x\":1}\n```", { json: "{\"x\":1}", prose: "```JSON\n\n```" }],
    ["spaces after the tag, blank lines and an indented closer", "```json   \n{\"x\":1}\n\n   \n  ```  tail", { json: "{\"x\":1}", prose: "tail" }],
    ["a blank line after a bare opener", "```\n\n{\"x\":1}\n```", { json: "{\"x\":1}", prose: "" }],
    ["the first of two fences", "```json\n{\"x\":1}\n``` and\n```json\n{\"y\":2}\n```", { json: "{\"x\":1}", prose: "and\n```json\n{\"y\":2}\n```" }],
    ["an opener mid-line", "intro ```json\n{\"x\":1}\n```", { json: "{\"x\":1}", prose: "intro" }],
    ["an unclosed fence falls back to the braces", "```json\n{\"x\":1}", { json: "{\"x\":1}", prose: "```json" }],
    ["a closer on the opener's next line closes nothing", "```json\n```\n{\"y\":2}", { json: "{\"y\":2}", prose: "```json\n```" }],
    ["an opener needs its own line end", "```json{\"x\":1}\n```", { json: "{\"x\":1}", prose: "```json\n```" }],
    ["backticks inside a value are not a closer", "```json\n{\"x\":\"a ``` b\"}\n```", { json: "{\"x\":\"a ``` b\"}", prose: "" }],
    ["an empty fence", "```json\n\n```", { json: "", prose: "" }],
  ];
  for (const [name, text, expected] of cases) assert.deepEqual(extractJsonCandidate(text), expected, name);
});

test("extractJsonCandidate: an unclosed fence before a long run of line ends is scanned in linear time (security.md T4)", () => {
  for (const opener of ["```json", "```json\n{\"a\":1"]) {
    for (const run of ["\n", "\n \n", "\r\n"]) {
      const answer = `${opener}${run.repeat(50_000)}`;
      const started = performance.now();
      extractJsonCandidate(answer);
      const elapsedMs = performance.now() - started;
      assert.ok(elapsedMs < 500, `took ${Math.round(elapsedMs)} ms on ${JSON.stringify(run)} x 50,000; the fence regex was cubic (5,000 newlines took 14 s)`);
    }
  }
  // Many openers, none closed: the search stops at the first, since no later opener can close either.
  const openers = "x```\n".repeat(50_000);
  const started = performance.now();
  assert.equal(extractJsonCandidate(openers), undefined);
  assert.ok(performance.now() - started < 500, `took ${Math.round(performance.now() - started)} ms on 50,000 unclosed openers`);
});

test("extractJsonCandidate: text past ANSWER_SCAN_CHARS is never scanned", () => {
  const padding = "x".repeat(ANSWER_SCAN_CHARS);
  assert.equal(extractJsonCandidate(`${padding}{"a":1}`), undefined);
  assert.deepEqual(extractJsonCandidate(`${"x".repeat(ANSWER_SCAN_CHARS - 7)}{"a":1}`)?.json, "{\"a\":1}");
});

test("parseNarrativeAnswer: an object closed too early, one written as two, a key in single quotes and a raw line break cost no second call", () => {
  const { now, ...rest } = { ...diff, deadEnds: [{ tried: "a lock file, {twice}", failed: "two runs got it", instead: "a database lock" }] };
  const head = JSON.stringify(rest);
  const tail = JSON.stringify(now);
  const slips = {
    "closed early": `${head},"now":${tail}}`,
    "closed early, spaced": `${head}\n, "now": ${tail}}`,
    "two objects": `${head}\n{"now":${tail}}`,
    "raw line break": `${head.slice(0, -1)},"note":"a\nb","now":${tail}}`,
    "single-quoted key": `${head.slice(0, -1)},'now':${tail}}`,
  };
  for (const [name, json] of Object.entries(slips)) {
    for (const text of [json, `\`\`\`json\n${json}\n\`\`\``, `${json}\nDone.`]) {
      const result = parseNarrativeAnswer(text);
      assert.ok(result.ok, `${name}: ${result.ok ? "" : result.detail}`);
      assert.deepEqual(result.diff.now, diff.now, name);
      assert.match(result.diff.deadEnds[0].text, /\{twice\}/);
    }
  }
});

test("extractJsonCandidate: many objects in a row are joined in linear time (security.md T4)", () => {
  const started = performance.now();
  extractJsonCandidate(`${'{"a":1}'.repeat(50_000)}${" ".repeat(50_000)}x`);
  extractJsonCandidate(`{"a":1}${",'b':".repeat(50_000)}`);
  assert.ok(performance.now() - started < 1_000, `${Math.round(performance.now() - started)} ms`);
});

test("parseNarrativeAnswer: what follows a complete answer never changes it, and no key is given twice", () => {
  const real = { ...diff, narrative: "the real one", decisions: [{ text: "keep the parser" }] };
  const whole = JSON.stringify(real);
  const echoes = ['{"decisions":[{"text":"echoed"}],"now":{"inProgress":[],"next":[],"blocked":[],"resume":"echoed"}}', '{"narrative":"echoed"} and so on', ', "decisions": [{"text":"echoed"}]}', '{"now":"echoed"}'];
  for (const echo of echoes) {
    const result = parseNarrativeAnswer(`${whole}\n${echo}`);
    assert.ok(result.ok, echo);
    assert.deepEqual([result.diff.narrative, result.diff.decisions, result.diff.now.resume], ["the real one", [{ text: "keep the parser" }], "r"], echo);
    const inFence = parseNarrativeAnswer(`\`\`\`json\n${whole}\n${echo}\n\`\`\``);
    assert.ok(!inFence.ok || inFence.diff.narrative === "the real one" && inFence.diff.now.resume === "r", `fenced ${echo}`);
  }
  assert.equal(extractJsonCandidate('{"labels":{"u1":"rule"}}\n{"labels":{"u1":"not a rule"}}')?.json, '{"labels":{"u1":"rule"}}');
});
