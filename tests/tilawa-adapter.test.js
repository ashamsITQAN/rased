"use strict";
const assert = require("assert");
const TilawaAdapter = require("../tilawa-adapter.js");
const TazminReview = require("../review.js");

const COMPACT_TOKENS = "|ءبتثجحخدذرزسشصضطظعغفقكلمنهويںaiuAIU~";
const MOCK_REF = {
  version: "ref-v3",
  inventory: { id: "tilawa-atomic-v3", size: 38, compact_tokens: COMPACT_TOKENS },
  ayahs: [
    {
      s: 1,
      a: 1,
      w: ["بِسْمِ", "ٱللَّهِ", "ٱلرَّحْمَـٰنِ", "ٱلرَّحِيمِ"],
      p: "بiسمi|لAهi|رaحمAنi|رaحIم",
      o: [0, 6, 11, 19],
    },
    {
      s: 113,
      a: 1,
      w: ["قُلْ", "أَعُوذُ", "بِرَبِّ", "ٱلْفَلَقِ"],
      p: "قuل|ءaعUذu|بiرaبi|لفaلaق",
      o: [0, 4, 10, 17],
    },
    {
      s: 16,
      a: 98,
      w: ["فَإِذَا", "قَرَأْتَ", "ٱلْقُرْءَانَ", "فَٱسْتَعِذْ", "بِٱللَّهِ", "مِنَ", "ٱلشَّيْطَـٰنِ", "ٱلرَّجِيمِ"],
      p: "فaءiذA|قaرaءتa|لقuرءAنa|فaستaعiذ|بiلAهi|مiنa|شaيطAنi|رaجIم",
      o: [0, 7, 15, 24, 34, 41, 46, 54],
    },
  ],
};

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
}

(async () => {
  await check("buildRefLookup maps ref-v3 ayahs accurately and excludes BAR", () => {
    const ref = TilawaAdapter.buildRefLookup(MOCK_REF);
    assert.strictEqual(ref.classes, 38);
    const u1 = ref.units(1, 1);
    assert.strictEqual(u1.wordCount, 4);
    assert.strictEqual(u1.units.length, u1.words.length);
    assert.ok(!Array.from(u1.units).includes(1), "BAR token (|) must be excluded");
    // Word 0: بiسمi -> 5 phonemes
    assert.strictEqual(Array.from(u1.words).filter((w) => w === 0).length, 5);
    assert.strictEqual(u1.units[0], COMPACT_TOKENS.indexOf("ب") + 1);
    assert.strictEqual(u1.units[1], COMPACT_TOKENS.indexOf("i") + 1);
    // Word 3: رaحIم -> 5 phonemes
    assert.strictEqual(Array.from(u1.words).filter((w) => w === 3).length, 5);

    const u113 = ref.units(113, 1);
    assert.strictEqual(u113.wordCount, 4);
    const u16 = ref.units(16, 98);
    assert.strictEqual(u16.wordCount, 8);
    assert.throws(() => ref.units(999, 1));
  });

  await check("stitchTimingHead handles empty, contiguous, and gapped chunks", () => {
    const empty = TilawaAdapter.stitchTimingHead([], 38);
    assert.strictEqual(empty.frames, 0);
    assert.strictEqual(empty.values.length, 0);

    const c1 = new Float32Array(2 * 38).fill(-1);
    c1[0] = -0.1;
    c1[38 + 5] = -0.2;

    const c2 = new Float32Array(2 * 38).fill(-2);
    c2[2] = -0.3;

    // Leave frame 2 as a gap (startFrame 0 nFrames 2, startFrame 3 nFrames 2 -> total 5)
    const stitched = TilawaAdapter.stitchTimingHead(
      [
        { heads: { aux: { startFrame: 0, nFrames: 2, timing: c1 } } },
        { heads: { aux: { startFrame: 3, nFrames: 2, timing: c2 } } },
      ],
      38
    );
    assert.strictEqual(stitched.frames, 5);
    assert.strictEqual(stitched.values.length, 5 * 38);
    assert.ok(Math.abs(stitched.values[0] - -0.1) < 1e-6);
    assert.ok(Math.abs(stitched.values[38 + 5] - -0.2) < 1e-6);
    // Gap frame 2 defaults to blank=0 at index 0, -20 elsewhere
    assert.strictEqual(stitched.values[2 * 38], 0);
    assert.strictEqual(stitched.values[2 * 38 + 1], -20);
    // Chunk 2 at frame 3
    assert.ok(Math.abs(stitched.values[3 * 38 + 2] - -0.3) < 1e-6);
    assert.ok(!stitched.values.some(Number.isNaN));
  });

  await check("formatMistake formats memorization and v5 pronunciation mistakes in Arabic", () => {
    const ayah = { ayah_number: 2, start: 1.0, end: 5.0 };
    const words = [
      { word_index: 1, word: "الْحَمْدُ", start: 1.0, end: 2.0 },
      { word_index: 2, word: "لِلَّهِ", start: 2.0, end: 3.0 },
    ];
    const m1 = TilawaAdapter.formatMistake(
      { state: "confirmed", errorClass: "wrong_word", location: { surah: 1, ayah: 2, word: 1 }, expected: "الحمد", observed: "الشكر" },
      ayah,
      words
    );
    assert.strictEqual(m1.word_index, 1);
    assert.strictEqual(m1.says, "كلمة مختلفة عن الآية");
    assert.strictEqual(m1.ayah_has, "الحمد");
    assert.strictEqual(m1.heard, "الشكر");

    const m2 = TilawaAdapter.formatMistake(
      {
        state: "confirmed",
        errorClass: "madd_natural",
        location: { surah: 1, ayah: 2, word: 2 },
        madd: { rule: "muttasil", held: 2.34, expected: { min: 4, max: 5 }, direction: "short" },
      },
      ayah,
      words
    );
    assert.ok(m2.says.includes("مد متصل"));
    assert.ok(m2.says.includes("2.3"));
  });

  await check("runReview filters stop-marked pronunciation flags while keeping memorization mistakes", async () => {
    const doc = {
      surah_number: 1,
      min_pause: 0.3,
      ayahs: [
        {
          ayah_number: 1,
          start: 0,
          end: 2,
          words: [
            { ayah_number: 1, word_index: 1, word: "بِسْمِ", start: 0, end: 0.5 },
            { ayah_number: 1, word_index: 2, word: "اللَّهِۖ", start: 0.5, end: 1.5 },
          ],
        },
        {
          ayah_number: 2,
          start: 2,
          end: 4,
          words: [{ ayah_number: 2, word_index: 1, word: "الْحَمْدُ", start: 2, end: 4, is_repetition: true }],
        },
      ],
    };

    const fakeTilawa = {
      model: { id: "tilawa-v3-full", wordVerifier: { spec: { id: "v5" } } },
      startMemorization() {
        return {
          async pushAudio() { return []; },
          async end() { return []; },
          dispose() {},
          mistakes() {
            return [
              // Pronunciation mistake on stop-marked word 2 -> must be filtered out
              { state: "confirmed", errorClass: "short_vowel", location: { surah: 1, ayah: 1, word: 2 } },
              // Memorization mistake on stop-marked word 2 -> must be kept!
              { state: "confirmed", errorClass: "wrong_word", location: { surah: 1, ayah: 1, word: 2 }, expected: "الله", observed: "الرب" },
              // Unconfirmed suspected mistake -> must be ignored
              { state: "suspected", errorClass: "omitted_word", location: { surah: 1, ayah: 1, word: 1 } },
              // Confirmed pronunciation mistake on word 1 -> must be kept
              { state: "confirmed", errorClass: "tafkheem", location: { surah: 1, ayah: 1, word: 1 } },
            ];
          },
        };
      },
    };

    const fakeAudio = {
      length: 16000 * 5,
      async read(from, len) { return new Float32Array(len); },
    };

    const rv = await TilawaAdapter.runReview({
      doc,
      audio: fakeAudio,
      surah: 1,
      tilawa: fakeTilawa,
      tier: "full",
      planFn: TazminReview.plan,
    });

    assert.strictEqual(rv.ayahs_checked, 1);
    assert.strictEqual(rv.not_checked.length, 1);
    assert.strictEqual(rv.not_checked[0].why, "went_back");
    assert.ok(rv.engine.includes("Tilawa v5"));
    assert.ok(rv.engine.includes("Word Microscope"));
    assert.strictEqual(rv.places.length, 2);
    const checks = rv.places.map((p) => p.check).sort();
    assert.deepStrictEqual(checks, ["tafkheem", "wrong_word"]);
  });

  console.log(`tilawa-adapter: ${passed} tests passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
