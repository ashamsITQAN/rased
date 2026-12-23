"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { preferFullTurn } = require("../pipeline.js");
const { reviewClips } = require("../shared.js");

test("an isolated response needs better acoustic support for every word", () => {
  const short = { score: -10, times: [[1, 3]] };
  const complete = { score: -8, times: [[1, 2], [2, 3]] };
  assert.equal(preferFullTurn(short, complete), true);
  for (const score of [-10, -12, NaN, Infinity]) {
    assert.equal(preferFullTurn(short, { ...complete, score }), false);
  }
  for (const times of [[], [null], [[1, 1]], [[1, 2], [1.5, 3]]]) {
    assert.equal(preferFullTurn(short, { ...complete, times }), false);
  }
});

test("audio review skips ineligible verses and limits reads to available samples", async () => {
  const skipped = [];
  const options = {
    planFn: () => [
      { ayah: 1, why: "went_back" },
      { ayah: 2, a: { start: 1, end: 1 } },
      { ayah: 3, a: { cut_start: 0, start: 1, end: 3 } },
    ],
    audio: { length: 32000, read: async (start, length) => [start, length] },
  };
  const reads = [];
  for await (const clip of reviewClips(options, "test", skipped)) reads.push(clip.samples);
  assert.deepEqual(reads, [[0, 32000]]);
  assert.deepEqual(skipped, [{ ayah_number: 1, why: "went_back" }, { ayah_number: 2, why: "not_timed" }]);
  options.stop = () => true;
  await assert.rejects(reviewClips(options, "test", []).next(), { code: "cancelled" });
});
