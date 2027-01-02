import test from "node:test";
import assert from "node:assert/strict";

import { DEFAULT_CAPS, type StateEvent } from "./events.ts";
import { recall, type RecallDeps } from "./recall.ts";
import { closeEvent, ev, logOf, quote, resetSeq } from "./test-support.ts";

test.beforeEach(() => resetSeq());

function corrections(...events: StateEvent[]): Array<[string, boolean | undefined]> {
  const deps: RecallDeps = { log: logOf(...events), ledger: { commands: [], errors: [] }, messageText: () => undefined, caps: DEFAULT_CAPS };
  return recall({ what: "corrections" }, deps).hits.map((hit) => [hit.text, hit.lifted]);
}

test("recall: a lift marks the correction it landed on, not another span's correction with the same seq", () => {
  // Spans written while records were lost numbered from too low a seq (log.ts seqKey).
  const hits = corrections(
    ev({ kind: "correction.add", id: "R1", quote: quote("u2", "never touch the lockfile"), seq: 1 }),
    closeEvent(1, { seq: 2 }),
    ev({ kind: "correction.add", id: "R2", quote: quote("u6", "keep every file under 400 lines"), span: 2, seq: 1 }),
    ev({ kind: "correction.lift", target: "R2", by: { messageId: "m-u8", ordinal: "u8" }, span: 2, seq: 3 }),
  );
  assert.deepEqual(hits, [["R1 [u2] never touch the lockfile", false], ["R2 [u6] keep every file under 400 lines", true]]);
});

test("recall: every copy of a rule recorded again from its message shows as lifted when the rule is, as the projection folds them", () => {
  const long = quote("u5", "and when you're ready, run /setup-tools so we can use the build tools here");
  const short = quote("u5", "run /setup-tools so we can use the build tools");
  const hits = corrections(
    ev({ kind: "correction.add", id: "R2", quote: long }),
    closeEvent(1),
    ev({ kind: "correction.add", id: "R1", quote: short, span: 2 }),
    ev({ kind: "correction.lift", target: "R1", by: { messageId: "m-u10", ordinal: "u10" }, span: 2 }),
    closeEvent(2),
    ev({ kind: "correction.add", id: "R1", quote: short, span: 3 }),
    ev({ kind: "correction.add", id: "R2", quote: quote("u7", "never restart the primary"), span: 3 }),
  );
  assert.deepEqual(hits.map(([, lifted]) => lifted), [true, true, true, false]);
});

test("recall: a correction shows as lifted exactly when the projection lifted it", () => {
  // Newest event holding R1 is the force-push copy; the projection's R1 is the tabs rule (project.ts liftTarget).
  const forcePush = quote("u1", "never force-push to the main branch");
  const hits = corrections(
    ev({ kind: "correction.add", id: "R1", quote: quote("u2", "use tabs for indentation everywhere") }),
    closeEvent(1),
    ev({ kind: "correction.add", id: "R1", quote: forcePush, span: 2 }),
    closeEvent(2),
    ev({ kind: "correction.add", id: "R2", quote: forcePush, span: 3 }),
    ev({ kind: "correction.lift", target: "R1", by: { messageId: "m-u9", ordinal: "u9" }, span: 3 }),
  );
  assert.deepEqual(hits.map(([text, lifted]) => [text.slice(0, 7), lifted]), [["R1 [u2]", true], ["R1 [u1]", false], ["R2 [u1]", false]]);
});

test("recall: what a span record wrote with a credential in it comes back with the value redacted (security.md T3)", () => {
  const hex = "9f2c4e81b7a3d6f05e19c8a2b4d7e3f6a1c9b8e2d5f4a7c3b6e9d2f1a8c5b4e7";
  const events = [
    ev({ kind: "decision.add", id: "D1", text: `seeded the ACL with password ${hex}` }),
    ev({ kind: "deadEnd.add", id: "X1", text: "the token hvs.CAESIabcdefgh1234567 was read-only" }),
    closeEvent(1, { narrative: `Probed AUTH with Bearer ${hex}.` }),
  ];
  const errors = [{ id: "E9", signature: `ops-control password (64-hex): ${hex}`, resolved: false, lastSeenPass: 1 }];
  const deps: RecallDeps = { log: logOf(...events), ledger: { commands: [], errors }, messageText: () => undefined, caps: DEFAULT_CAPS };
  const all = recall({ what: "all" }, deps).hits.map((hit) => hit.text).join("\n");
  const one = recall({ what: "span", query: "1" }, deps).hits.map((hit) => hit.text).join("\n");
  for (const text of [all, one]) {
    assert.ok(!text.includes(hex) && !text.includes("hvs.CAES"), text);
    assert.match(text, /password <redacted>/);
  }
  assert.equal(recall({ what: "decisions", query: hex.slice(0, 12) }, deps).total, 0, "a search for the value finds nothing");
});

test("recall: the whole phrase first, then every word in any order, then the closest few, marked partial (table)", () => {
  const command = (id: string, text: string) => ({ id, command: text, runs: 1, lastExitCode: 0, failedThenSucceeded: false, lastSeenPass: 1 });
  const commands = [command("C1", "npm test -- parser"), command("C2", "npm run build"), command("C3", "pytest tests/gear.py -k ratio"), command("C4", "parser test npm"), ...Array.from({ length: 8 }, (_, i) => command(`C${i + 5}`, `git log ${i}`))];
  const deps: RecallDeps = { log: logOf(), ledger: { commands, errors: [] }, messageText: () => undefined, caps: DEFAULT_CAPS };
  const cases: Array<[string, string, string[], boolean]> = [
    ["the phrase wins over scattered words", "npm test", ["C1"], false],
    ["every word, any order", "parser npm", ["C1", "C4"], false],
    ["the rarer word ranks first", "git ratio sweep", ["C3", "C12", "C11", "C10", "C9"], true],
    ["one missing word is no partial match", "nothere", [], false],
    ["blank is a listing, not a search", "  ", commands.map((record) => record.id), false],
  ];
  for (const [name, query, refs, partial] of cases) {
    const result = recall({ what: "commands", query }, deps);
    assert.deepEqual(result.hits.map((hit) => hit.ref), refs, name);
    assert.equal(result.partial === true, partial, name);
    assert.equal(result.total, refs.length, name);
  }
});
