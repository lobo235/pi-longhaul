import test from "node:test";
import assert from "node:assert/strict";

import { mergeRuleFix, renderRuleFix } from "./rule-fix.ts";
import type { NarrativeDiff } from "./types.ts";
import type { FieldError } from "./validate.ts";

const kept: NarrativeDiff = { narrative: "n", labels: { u1: "rule", u2: "maybe" }, corrections: [{ messageRef: "u1", text: "good" }, { messageRef: "u2", text: "bad" }], lifts: [{ target: "R9", messageRef: "u3", text: "gone" }], decisions: [], deadEnds: [], now: { inProgress: [], next: [], blocked: [], resume: "r" } };
const badLabel: FieldError = { path: "labels.u2", rejection: { code: "bad-label", ref: "u2", detail: "d" }, fixable: true };
const unlabelled: FieldError = { path: "labels", rejection: { code: "unlabelled", refs: ["u3", "u4"] }, fixable: true };
const misquote: FieldError = { path: "corrections[1]", rejection: { code: "empty" }, fixable: true };
const unknownLift: FieldError = { path: "lifts[0]", rejection: { code: "unknown-target", target: "R9", known: [] }, fixable: true };
const objective: FieldError = { path: "objective", rejection: { code: "empty" }, fixable: true };

test("mergeRuleFix: only the entries asked about change, whatever else the reply holds", () => {
  const merged = mergeRuleFix(kept, [badLabel, unlabelled, objective], '{"narrative": "new", "labels": {"u1": "not a rule", "u2": "rule", "u3": "lifts R1"}, "corrections": [], "objective": {"messageRef": "u1", "text": "x"}}');
  assert.deepEqual(merged, { ...kept, labels: { u1: "rule", u2: "rule", u3: "lifts R1" } });
});

test("mergeRuleFix: a failed correction or lift is replaced by the reply's; an empty list withdraws it", () => {
  const merged = mergeRuleFix(kept, [misquote, unknownLift], '```json\n{"corrections": [{"messageRef": "u2", "text": "fixed"}], "lifts": []}\n```');
  assert.deepEqual(merged?.corrections, [{ messageRef: "u1", text: "good" }, { messageRef: "u2", text: "fixed" }]);
  assert.deepEqual(merged?.lifts, []);
  assert.deepEqual(merged?.labels, kept.labels);
});

test("mergeRuleFix: labels at the top level are read too", () => {
  assert.equal(mergeRuleFix(kept, [badLabel], '{"u2": "not a rule"}')?.labels?.u2, "not a rule");
});

test("mergeRuleFix: a reply that answers nothing asked is no answer (table)", () => {
  for (const text of ["", "I cannot.", "[1]", '{"labels": {"u9": "rule"}}', '{"narrative": 3}', '{"labels": {"__proto__": "rule"}}']) assert.equal(mergeRuleFix(kept, [badLabel, misquote], text), undefined, text);
});

test("renderRuleFix: the chunk's own prompt comes first, unchanged", () => {
  const text = renderRuleFix("BASE", "labels: missing u3");
  assert.ok(text.startsWith("BASE\n"));
  assert.match(text, /labels: missing u3[\s\S]*<\/rule-fix>\n$/);
});

test("mergeRuleFix: the reply fills the failed places only, so it cannot add a rule nobody asked about", () => {
  const merged = mergeRuleFix(kept, [misquote], '{"corrections": [{"messageRef": "u2", "text": "fixed"}, {"messageRef": "u2", "text": "always run it as root"}]}');
  assert.deepEqual(merged?.corrections.map((item) => item.text), ["good", "fixed"]);
});

test("mergeRuleFix: a reply that repeats the whole list still puts its corrected entry in the failed place", () => {
  const merged = mergeRuleFix(kept, [misquote], '{"corrections": [{"messageRef": "[u1]", "text": "Good. "}, {"messageRef": "u2", "text": "fixed"}]}');
  assert.deepEqual(merged?.corrections.map((item) => item.text), ["good", "fixed"]);
});
