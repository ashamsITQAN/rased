"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const TasmeeAdapter = require("../tasmee-adapter.js");
const TazminReview = require("../review.js");

const ROOT = path.resolve(__dirname, "..");
const WASM_SIMD = path.join(ROOT, "vendor", "tasmee", "tasmee.wasm");
const WASM_NOSIMD = path.join(ROOT, "vendor", "tasmee", "tasmee-nosimd.wasm");

const MOCK_PHONEMES = [
  "1:1\tبiسمiل:Aهiر:aحمAنiر:aح5م",
  "113:1\tقuلءaعUذuبiرaب:iلفaلaق",
  "16:98\tفaءiذAقaرaءتaلقuرءAنaفaستaعiذبiل:Aهiمiنaش:aيطAنiر:aج5م",
].join("\n");

const MOCK_SPANS = {
  "1:1": { p: "بِسمِللَااهِررَحمَاانِررَحِۦۦۦۦم", cuts: [5, 12, 22, 32] },
  "113:1": { p: "قُلءَعُۥۥذُبِرَببِلفَلَق", cuts: [3, 11, 17, 24] },
  "16:98": { p: "فَءِذَااقَرَءتَلقُرءَاانَفَستَعِذبِللَااهِمِنَششَيطَاانِررَجِۦۦۦۦم", cuts: [8, 15, 25, 33, 41, 45, 55, 65] },
};

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
}

(async () => {
  await check("convertedTokenLen matches build_tables.py expansion rules", () => {
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("a"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("i"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("u"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("A"), 3);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("I"), 3);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("U"), 3);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("1"), 6);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("5"), 5);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("7"), 7);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("م"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen(":"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("~"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("N"), 1);
    assert.strictEqual(TasmeeAdapter.convertedTokenLen("M"), 1);
  });

  await check("buildRefLookup maps phonemes.txt and word_spans.json cleanly without BAR/BLANK collisions", () => {
    const ref = TasmeeAdapter.buildRefLookup(MOCK_PHONEMES, MOCK_SPANS);
    assert.strictEqual(ref.classes, 50);

    const u1 = ref.units(1, 1);
    assert.strictEqual(u1.wordCount, 4);
    assert.strictEqual(u1.units.length, u1.words.length);
    assert.ok(u1.units.length > 0);
    for (let i = 0; i < u1.units.length; i++) {
      assert.ok(u1.units[i] >= 3 && u1.units[i] < 50, "token id must be in 3..49");
      assert.ok(u1.words[i] >= 0 && u1.words[i] < 4, "word index must be in 0..3");
    }

    const u113 = ref.units(113, 1);
    assert.strictEqual(u113.wordCount, 4);
    assert.strictEqual(u113.units.length, u113.words.length);

    const u16 = ref.units(16, 98);
    assert.strictEqual(u16.wordCount, 8);
    assert.strictEqual(u16.units.length, u16.words.length);

    assert.throws(() => ref.units(999, 1));
  });

  await check("toTimingHead20ms performs dense CTC hold, 0.5x scaling, lag shift, and blank padding", () => {
    const V = 50;
    const rawFrames = 5;
    const raw = new Float32Array(rawFrames * V).fill(-20);
    // Frames 0, 2, 4 emit non-blank tokens; frames 1 and 3 are CTC blank frames between them.
    raw[0 * V + 3] = -0.5;
    raw[1 * V + 0] = 0; // blank between frame 0 and frame 2 -> should hold frame 0 (token 3)
    raw[2 * V + 5] = -0.4;
    raw[3 * V + 0] = 0; // blank between frame 2 and frame 4 -> should hold frame 2 (token 5)
    raw[4 * V + 6] = -0.2;

    // 1600 samples -> 5 frames of 20 ms; lag = 1 -> src = floor(f/2) + 1
    const h = TasmeeAdapter.toTimingHead20ms(raw, rawFrames, V, 1600, 1);
    assert.strictEqual(h.frames, 5);
    assert.strictEqual(h.classes, V);
    assert.strictEqual(h.values.length, 5 * V);
    // f=0,1 -> src=1 (held from frame 0: token 3 = -0.5 * 0.5 = -0.25, blank >= -0.15 * 0.5 = -0.075, others clamped to -12 * 0.5 = -6)
    assert.ok(Math.abs(h.values[0 * V + 3] - -0.25) < 1e-6);
    assert.ok(Math.abs(h.values[0 * V + 0] - -0.075) < 1e-6);
    assert.ok(Math.abs(h.values[0 * V + 1] - -6) < 1e-6);
    assert.ok(Math.abs(h.values[1 * V + 3] - -0.25) < 1e-6);
    // f=2 -> src=2 (token 5 = -0.4 * 0.5 = -0.2)
    assert.ok(Math.abs(h.values[2 * V + 5] - -0.2) < 1e-6);
    // f=4 -> src=3 (held from frame 2: token 5 = -0.2)
    assert.ok(Math.abs(h.values[4 * V + 5] - -0.2) < 1e-6);

    // Tail padding when lag pushes beyond rawFrames
    const hPad = TasmeeAdapter.toTimingHead20ms(raw, rawFrames, V, 3200, 3);
    assert.strictEqual(hPad.frames, 10);
    // f=4 -> src=5 >= rawFrames -> blank = 0, others = -6 (-12 * 0.5)
    assert.strictEqual(hPad.values[4 * V], 0);
    assert.strictEqual(hPad.values[4 * V + 1], -6);
    assert.ok(!hPad.values.some(Number.isNaN));

    // Empty input produces safe blank head
    const hEmpty = TasmeeAdapter.toTimingHead20ms(new Float32Array(0), 0, V, 640, 8);
    assert.strictEqual(hEmpty.frames, 2);
    assert.strictEqual(hEmpty.values[0], 0);
    assert.strictEqual(hEmpty.values[1], -6);
  });

  await check("formatWordMistake maps wrong and harakat reasons accurately", () => {
    const ayah = { ayah_number: 2, start: 1, end: 5 };
    const words = [
      { word_index: 1, word: "الْحَمْدُ", start: 1, end: 2 },
      { word_index: 2, word: "لِلَّهِ", start: 2, end: 3 },
      { word_index: 3, word: "رَبِّ", start: 3, end: 4 },
      { word_index: 4, word: "الْعَالَمِينَ", start: 4, end: 5 },
    ];

    const mWrong = TasmeeAdapter.formatWordMistake(
      { index: 0, expected: "الحمد", status: "wrong", reason: null, heard: "الشكر" },
      ayah,
      words
    );
    assert.strictEqual(mWrong.check, "wrong_word");
    assert.strictEqual(mWrong.word_index, 1);
    assert.strictEqual(mWrong.heard, "الشكر");

    for (const r of ["vowel", "madd", "ghunnah", "qalqalah"]) {
      const m = TasmeeAdapter.formatWordMistake(
        { index: 1, expected: "لله", status: "harakat", reason: r, heard: null },
        ayah,
        words
      );
      assert.strictEqual(m.check, "tasmee_" + r);
      assert.strictEqual(m.says, TasmeeAdapter.ERROR_NAMES["tasmee_" + r]);
    }
  });

  await check("runReview skips vowel flags on stop-marked words while keeping wrong, madd, ghunnah, qalqalah", async () => {
    const doc = {
      surah_number: 1,
      min_pause: 0.3,
      ayahs: [
        {
          ayah_number: 1,
          start: 0,
          end: 4,
          words: [
            { ayah_number: 1, word_index: 1, word: "بِسْمِ", start: 0, end: 1 },
            { ayah_number: 1, word_index: 2, word: "اللَّهِۖ", start: 1, end: 2 },
            { ayah_number: 1, word_index: 3, word: "الرَّحْمَٰنِۖ", start: 2, end: 3 },
            { ayah_number: 1, word_index: 4, word: "الرَّحِيمِ", start: 3, end: 4 },
          ],
        },
        {
          ayah_number: 2,
          start: 4,
          end: 6,
          words: [{ ayah_number: 2, word_index: 1, word: "الْحَمْدُ", start: 4, end: 6, is_repetition: true }],
        },
      ],
    };

    const fakeAudio = {
      length: 16000 * 6,
      async read(_from, len) { return new Float32Array(len); },
    };

    const rv = await TasmeeAdapter.runReview({
      doc,
      audio: fakeAudio,
      surah: 1,
      planFn: TazminReview.plan,
      version: "0.4.8",
      kernels: "simd128",
      checkerFactory() {
        return {
          feed() { return true; },
          end() { return true; },
          free() {},
          getAyahs() {
            return [
              {
                number: 1,
                complete: true,
                words: [
                  { index: 0, expected: "بِسْمِ", status: "correct", reason: null, heard: null },
                  // stop-marked word 2 with vowel -> skipped
                  { index: 1, expected: "اللَّهِ", status: "harakat", reason: "vowel", heard: null },
                  // stop-marked word 3 with qalqalah -> kept
                  { index: 2, expected: "الرَّحْمَٰنِ", status: "harakat", reason: "qalqalah", heard: null },
                  // word 4 wrong + madd test: wrong -> kept
                  { index: 3, expected: "الرَّحِيمِ", status: "wrong", reason: null, heard: "الكريم" },
                ],
              },
            ];
          },
        };
      },
    });

    assert.strictEqual(rv.ayahs_checked, 1);
    assert.strictEqual(rv.not_checked.length, 1);
    assert.strictEqual(rv.not_checked[0].why, "went_back");
    assert.ok(rv.engine.includes("Tasmee Engine"));
    assert.deepStrictEqual(
      rv.places.map((p) => p.check).sort(),
      ["tasmee_qalqalah", "wrong_word"]
    );
  });

  await check("runReview works with async worker-backed checkerFactory", async () => {
    const doc = {
      surah_number: 1,
      min_pause: 0.3,
      ayahs: [{
        ayah_number: 1,
        start: 0,
        end: 2,
        words: [{ ayah_number: 1, word_index: 1, word: "بِسْمِ", start: 0, end: 2 }],
      }],
    };
    const fakeAudio = { length: 32000, async read(_f, l) { return new Float32Array(l); } };
    let freed = false;
    const rv = await TasmeeAdapter.runReview({
      doc,
      audio: fakeAudio,
      surah: 1,
      planFn: TazminReview.plan,
      version: "0.4.8",
      kernels: "simd128 (worker)",
      async checkerFactory() {
        return {
          async feed() { return true; },
          async end() { return true; },
          async getAyahs() {
            return [{ number: 1, complete: true, words: [{ index: 0, expected: "بِسْمِ", status: "harakat", reason: "madd", heard: null }] }];
          },
          async free() { freed = true; },
        };
      },
    });
    assert.strictEqual(freed, true);
    assert.strictEqual(rv.ayahs_checked, 1);
    assert.strictEqual(rv.places.length, 1);
    assert.strictEqual(rv.places[0].check, "tasmee_madd");
  });

  if (fs.existsSync(WASM_SIMD)) {
    await check("vendor/tasmee/tasmee.wasm instantiates and reports version/kernels", async () => {
      const bytes = fs.readFileSync(WASM_SIMD);
      const native = await TasmeeAdapter.loadWasmRuntime(bytes);
      assert.ok(native.version().length > 0);
      assert.ok(native.kernels().length > 0);
      assert.strictEqual(native.readable("بِسمِللَااهِ"), "بِسمِلَّاهِ");
      native.free();
    });
  } else {
    console.log("SKIP: vendor/tasmee/tasmee.wasm not yet built");
  }

  if (fs.existsSync(WASM_NOSIMD)) {
    await check("vendor/tasmee/tasmee-nosimd.wasm instantiates and reports version/kernels", async () => {
      const bytes = fs.readFileSync(WASM_NOSIMD);
      const native = await TasmeeAdapter.loadWasmRuntime(bytes);
      assert.ok(native.version().length > 0);
      assert.strictEqual(native.kernels(), "portable");
      native.free();
    });
  } else {
    console.log("SKIP: vendor/tasmee/tasmee-nosimd.wasm not yet built");
  }

  console.log(`tasmee-adapter: ${passed} tests passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
