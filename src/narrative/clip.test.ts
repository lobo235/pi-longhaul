import test from "node:test";
import assert from "node:assert/strict";

import { scrubCredentials } from "../credential-scrub.ts";

import { clip } from "./clip.ts";

test("clip: text that fits is left alone, longer text is cut between words", () => {
  assert.equal(clip("one two", 7), "one two");
  assert.equal(clip("one two three", 9), "one two …");
  assert.equal(clip("one two three", 8), "one …");
  assert.equal(clip("x".repeat(20), 10), "…", "no piece of a word");
});

test("clip: text without spaces is cut at its own characters, never inside a surrogate pair", () => {
  assert.equal(clip("\u72b6".repeat(20), 10), `${"\u72b6".repeat(8)} …`);
  for (let max = 3; max < 12; max++) assert.doesNotThrow(() => encodeURIComponent(clip("\u{1F600}".repeat(20), max)), String(max));
});

test("clip: a password with one letter outside ASCII is never split", () => {
  for (const password of ["Winter-W\u00fcnd-2024x", "Pa55\u00a3word-long"]) {
    const text = `we tried ${password} and then more words`;
    for (let max = 3; max < text.length; max++) {
      const cut = clip(text, max);
      assert.ok(cut.length <= max && (cut.includes(password) || !cut.includes(password.slice(0, 3))), `${max}: ${cut}`);
    }
  }
});

test("clip: a key right before the cut is still one the scrub recognizes", () => {
  const key = ["Ab3dE9fG", "h2Jk7LmN", "4pQr"].join("");
  const text = `we used the gateway key ${key} and then a lot more happened`;
  assert.ok(!scrubCredentials(text).text.includes(key), "the scrub knows it uncut");
  for (let max = 20; max < text.length; max++) assert.ok(!scrubCredentials(clip(text, max)).text.includes(key), String(max));
});
