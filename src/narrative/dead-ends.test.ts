import assert from "node:assert/strict";
import { test } from "node:test";

import type { StateEvent } from "../store/events.ts";
import { deadEndOf, withoutRetried } from "./dead-ends.ts";

test("deadEndOf keeps an approach dropped for another, and leaves out a slip (table)", () => {
  const cases: Array<[boolean, string, string, string]> = [
    [true, "A lock file", "two runs both got it", "an advisory lock"],
    [true, "Parsing with jq", "jq: command not found on the build host", "node -e with JSON.parse"],
    [true, "The v1 endpoint", "it did not exist any more, exit 1", "the v2 endpoint"],
    [true, "Editing the generated file", "the next build overwrote it", "editing the template"],
    [false, "A two-edit call on places.py", "the second edit named the wrong file", "two single edits"],
    [false, "Editing parser.ts", "oldText matched nothing", "reading the file again first"],
    [false, "Starting the server", "listen EADDRINUSE: port 8080", "stopping the old one"],
    [false, "npm run biuld", "a typo in the script name", "npm run build"],
  ];
  for (const [kept, tried, failed, instead] of cases) assert.equal(deadEndOf({ tried, failed, instead }) !== undefined, kept, tried);
});

test("withoutRetried drops a dead end that only names a command which later succeeded as it was", () => {
  const dead = (text: string) => ({ kind: "deadEnd.add", id: "X1", text, source: "diff", span: 1, at: "", seq: 1 }) as StateEvent;
  const events = [dead("Running `npm test`. Why it failed: a stale cache. Used instead: ran it again."), dead("npm test with the shared fixture. Why it failed: order matters. Used instead: a fixture per test."), dead("go vet. Why it failed: too slow. Used instead: staticcheck.")];
  const command = (text: string, failedThenSucceeded: boolean) => ({ id: "C1", command: text, runs: 2, lastExitCode: 0, failedThenSucceeded, lastSeenPass: 1 });
  assert.deepEqual(withoutRetried(events, [command("npm test", true), command("go vet", false)]), events.slice(1));
});

test("a part is cut between words, so no piece of a credential outlives the scrub, and a long run of spaces costs nothing", () => {
  for (let lead = 290; lead < 330; lead++) {
    const given = `${"a ".repeat(200).slice(0, lead).trimEnd()} Winter-Wind-2024-Secret and more`;
    const text = deadEndOf({ tried: given, failed: "it was refused", instead: "a key" })!.text;
    assert.ok(text.includes("Winter-Wind-2024-Secret") || !text.includes("Wi"), `${lead}: ${text.slice(280, 340)}`);
  }
  const started = performance.now();
  for (const mark of [" ", ".", ";", "\n"]) deadEndOf({ tried: `aa${mark.repeat(400_000)}b`, failed: "x y", instead: "zz" });
  assert.ok(performance.now() - started < 2_000, `${Math.round(performance.now() - started)} ms`);
});
