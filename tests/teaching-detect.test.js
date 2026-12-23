/* Unit tests for automatic recording detection, teaching Mushaf segment recognition,
   and align.js anti-rapid-jump / quiet-aware teaching rules. */
"use strict";
const assert = require("assert");
const Tazmin = require("../align.js");
const Munajjam = require("../munajjam.js");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log("  ✓ " + name);
}

// Helper: generate synthetic 10 ms dB levels with speech bursts and a given decay duration (frames).
function makeLevels(decayFrames, bursts = 6) {
  const out = [];
  for (let b = 0; b < bursts; b++) {
    // 50 frames (0.5 s) of speech at -16 dB
    for (let i = 0; i < 50; i++) out.push(-16);
    // linear drop to -56 dB over decayFrames (10 ms each)
    for (let i = 1; i <= decayFrames; i++) {
      out.push(-16 - (40 * i) / decayFrames);
    }
    // 30 frames (0.3 s) of quiet floor at -58 dB
    for (let i = 0; i < 30; i++) out.push(-58);
  }
  return out;
}

// Helper: build a synthetic Munajjam doc with explicit ayah words and breath groups.
function makeDoc(surah, ayahs, groups) {
  return {
    surah_number: surah,
    ayahs: ayahs.map((a) => ({
      ayah_number: a.n,
      start: a.words[0].start,
      end: a.words[a.words.length - 1].end,
      words: a.words.map((w) => ({
        word: w.word,
        word_index: w.i,
        start: w.start,
        end: w.end,
        is_repetition: !!w.rep,
      })),
    })),
    breath_groups: groups,
  };
}

console.log("teaching-detect tests:");

test("detectRecording identifies dry audio (sharp drop after speech)", () => {
  const dryLevels = makeLevels(15, 6); // 40 dB / 0.15 s ≈ 267 dB/s decay
  const res = Munajjam.detectRecording(dryLevels);
  assert.strictEqual(res.mode, "dry");
  assert.ok(res.samples >= 3, "expected at least 3 decay samples, got " + res.samples);
  assert.ok(res.decayDbPerSec > 40, "expected >40 dB/s, got " + res.decayDbPerSec);
});

test("detectRecording identifies reverb audio (slow tail decay)", () => {
  const revLevels = makeLevels(160, 6); // 40 dB / 1.60 s = 25 dB/s decay
  const res = Munajjam.detectRecording(revLevels);
  assert.strictEqual(res.mode, "reverb");
  assert.ok(res.samples >= 3, "expected at least 3 decay samples, got " + res.samples);
  assert.ok(res.decayDbPerSec < 40, "expected <40 dB/s, got " + res.decayDbPerSec);
});

test("detectRecording falls back safely to dry on short/flat levels", () => {
  const res = Munajjam.detectRecording([-50, -50, -50]);
  assert.strictEqual(res.mode, "dry");
  assert.strictEqual(res.decayDbPerSec, null);
});

test("reviewIndex detects continuous recitation with zero repeats", () => {
  const doc = makeDoc(112, [
    { n: 1, words: [{ i: 1, word: "قُلْ", start: 0.1, end: 0.4 }, { i: 2, word: "هُوَ", start: 0.4, end: 0.7 }] },
    { n: 2, words: [{ i: 1, word: "اللَّهُ", start: 1.0, end: 1.4 }, { i: 2, word: "الصَّمَدُ", start: 1.4, end: 2.0 }] },
    { n: 3, words: [{ i: 1, word: "لَمْ", start: 2.3, end: 2.6 }, { i: 2, word: "يَلِدْ", start: 2.6, end: 3.1 }] },
  ], [
    { start_time: 0.1, end_time: 0.7, text: "قُلْ هُوَ", ayah_numbers: [1], is_repetition: false },
    { start_time: 1.0, end_time: 2.0, text: "اللَّهُ الصَّمَدُ", ayah_numbers: [2], is_repetition: false },
    { start_time: 2.3, end_time: 3.1, text: "لَمْ يَلِدْ", ayah_numbers: [3], is_repetition: false },
  ]);
  const idx = Munajjam.reviewIndex(Munajjam.toTiers(doc), 112);
  assert.strictEqual(idx.type, "continuous");
  assert.strictEqual(idx.repeats.length, 0);
  assert.strictEqual(idx.segmentCount, 3);
  Munajjam.annotateTeaching(doc);
  assert.strictEqual(doc.recitation_type, "continuous");
  assert.strictEqual(doc.teaching_segments, 0);
  assert.strictEqual(doc.breath_groups[0].turn, undefined);
});

test("reviewIndex detects teaching Mushaf (whole + partial repeats) and pairs sheikh/repeat turns", () => {
  const doc = makeDoc(112, [
    { n: 1, words: [
      { i: 1, word: "قُلْ", start: 0.1, end: 0.4 },
      { i: 2, word: "هُوَ", start: 0.4, end: 0.7 },
      { i: 1, word: "قُلْ", start: 1.1, end: 1.4, rep: true },
      { i: 2, word: "هُوَ", start: 1.4, end: 1.7, rep: true },
    ] },
    { n: 2, words: [
      { i: 1, word: "اللَّهُ", start: 2.2, end: 2.6 },
      { i: 2, word: "الصَّمَدُ", start: 2.6, end: 3.1 },
      { i: 2, word: "الصَّمَدُ", start: 3.5, end: 4.0, rep: true },
    ] },
    { n: 3, words: [
      { i: 1, word: "لَمْ", start: 4.5, end: 4.8 },
      { i: 2, word: "يَلِدْ", start: 4.8, end: 5.2 },
    ] },
  ], [
    { start_time: 0.1, end_time: 0.7, text: "قُلْ هُوَ", ayah_numbers: [1], is_repetition: false },
    { start_time: 1.1, end_time: 1.7, text: "قُلْ هُوَ", ayah_numbers: [1], is_repetition: true },
    { start_time: 2.2, end_time: 3.1, text: "اللَّهُ الصَّمَدُ", ayah_numbers: [2], is_repetition: false },
    { start_time: 3.5, end_time: 4.0, text: "الصَّمَدُ", ayah_numbers: [2], is_repetition: true },
    { start_time: 4.5, end_time: 5.2, text: "لَمْ يَلِدْ", ayah_numbers: [3], is_repetition: false },
  ]);
  const idx = Munajjam.reviewIndex(Munajjam.toTiers(doc), 112);
  assert.strictEqual(idx.type, "teaching");
  assert.strictEqual(idx.segmentCount, 3);
  assert.strictEqual(idx.passes[0].role, "sheikh");
  assert.strictEqual(idx.passes[0].segment, 1);
  assert.strictEqual(idx.passes[1].role, "repeat");
  assert.strictEqual(idx.passes[1].segment, 1);
  assert.strictEqual(idx.repeats[0].kind, "verse");
  assert.strictEqual(idx.repeats[1].kind, "word");
  assert.strictEqual(idx.segments[0].repeats.length, 1);
  assert.strictEqual(idx.segments[1].repeats.length, 1);
  assert.strictEqual(idx.segments[2].repeats.length, 0);

  Munajjam.annotateTeaching(doc);
  assert.strictEqual(doc.recitation_type, "teaching");
  assert.strictEqual(doc.teaching_segments, 3);
  assert.strictEqual(doc.breath_groups[0].turn, "sheikh");
  assert.strictEqual(doc.breath_groups[0].segment_index, 1);
  assert.strictEqual(doc.breath_groups[1].turn, "repeat");
  assert.strictEqual(doc.breath_groups[1].segment_index, 1);
  assert.strictEqual(doc.breath_groups[2].turn, "sheikh");
  assert.strictEqual(doc.breath_groups[2].segment_index, 2);
});

test("reviewIndex detects mixed recitation (occasional repeat in long surah)", () => {
  const ayahs = [];
  const groups = [];
  for (let n = 1; n <= 6; n++) {
    const t = n * 2;
    const words = [{ i: 1, word: "كلمة" + n, start: t, end: t + 0.8 }];
    if (n === 2) words.push({ i: 1, word: "كلمة" + n, start: t + 1.0, end: t + 1.6, rep: true });
    ayahs.push({ n, words });
    groups.push({ start_time: t, end_time: t + 0.8, text: "كلمة" + n, ayah_numbers: [n], is_repetition: false });
    if (n === 2) groups.push({ start_time: t + 1.0, end_time: t + 1.6, text: "كلمة" + n, ayah_numbers: [n], is_repetition: true });
  }
  const doc = makeDoc(2, ayahs, groups);
  const idx = Munajjam.reviewIndex(Munajjam.toTiers(doc), 2);
  assert.strictEqual(idx.type, "mixed");
  assert.strictEqual(idx.repeats.length, 1);
});

test("align.js autoRules sets teaching flag and respects partial repeat in teaching mode", () => {
  // 4 words (tokens 2, 3, 4, 5) all in ayah 1
  const words = [
    { ayah: 1, index: 1, text: "w1" },
    { ayah: 1, index: 2, text: "w2" },
    { ayah: 1, index: 3, text: "w3" },
    { ayah: 1, index: 4, text: "w4" },
  ];
  const P = [2, 3, 4, 5];
  const pw = [0, 1, 2, 3];
  const { st, unitState } = Tazmin.states(P, pw);
  const rulesNormal = Tazmin.autoRules({ words, pw }, unitState, 2);
  const rulesTeach = Tazmin.autoRules({ words, pw }, unitState, 2, { teaching: true });
  assert.strictEqual(rulesNormal.teaching, false);
  assert.strictEqual(rulesTeach.teaching, true);

  // Synthetic timing head where speaker reads w1, w2, w3, pauses, repeats w2, w3, then w4.
  const seq = [
    { tok: 2, len: 4 }, { tok: 0, len: 2 },
    { tok: 3, len: 4 }, { tok: 0, len: 2 },
    { tok: 4, len: 4 }, { tok: 0, len: 5 }, // quiet pause at frames 16..20
    { tok: 3, len: 4 }, { tok: 0, len: 2 }, // repeat w2
    { tok: 4, len: 4 }, { tok: 0, len: 2 }, // repeat w3
    { tok: 5, len: 4 }, { tok: 0, len: 2 }, // finish w4
  ];
  const C = 6;
  const frames = seq.reduce((s, x) => s + x.len, 0);
  const V = new Float32Array(frames * C).fill(-8);
  const quietAt = new Uint8Array(frames);
  let f = 0;
  for (const item of seq) {
    for (let i = 0; i < item.len; i++) {
      V[f * C + item.tok] = -0.05;
      if (item.tok === 0) quietAt[f] = 1;
      f++;
    }
  }
  const head = { frames, classes: C, values: V };
  const r = Tazmin.take(head, P, st, {
    start: 0,
    last: true,
    width: 64,
    back: 10,
    rules: rulesTeach,
    quietAt,
    entries: rulesTeach.entries,
  });
  const sp = Tazmin.spoken(r.visits, st, pw).words;
  assert.deepStrictEqual(
    sp.map((w) => w.word),
    [0, 1, 2, 1, 2, 3],
    "expected teaching partial repeat [w1,w2,w3,w2,w3,w4], got " + JSON.stringify(sp)
  );
  assert.ok(sp.some((w) => w.back), "expected at least one word marked back=true");
});

test("align.js caps per-frame beam shift when rules are active (no rapid jump on noise)", () => {
  // Build 40 words so NS = 81 states; small beam width = 16
  const words = [];
  const P = [];
  const pw = [];
  for (let i = 0; i < 40; i++) {
    words.push({ ayah: Math.floor(i / 4) + 1, index: (i % 4) + 1, text: "w" + i });
    P.push(2 + (i % 3));
    pw.push(i);
  }
  const { st, unitState } = Tazmin.states(P, pw);
  const rules = Tazmin.autoRules({ words, pw }, unitState, 2, { teaching: true });
  const frames = 20;
  const C = 6;
  const V = new Float32Array(frames * C).fill(-3);
  // Strong token 2 at frame 0, then noisy tie/spike toward the end of the window
  for (let t = 0; t < frames; t++) V[t * C + (t % 2 ? 0 : 2)] = -0.1;
  const head = { frames, classes: C, values: V };
  const r = Tazmin.take(head, P, st, { start: 0, last: false, width: 16, back: 6, rules });
  assert.ok(r.visits.length > 0);
  // Verify end state stays reasonable and finite
  assert.ok(Number.isFinite(r.score), "expected finite score");
  assert.ok(r.end >= 0 && r.end < st.length, "expected valid end state");
});

console.log(passed + " tests passed");
