"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../timing.js");

function recording(...rows) {
  return {
    audio_sha256: "abc", surah_number: 1, min_pause: .3, audio_duration: 6,
    pattern: "auto", breath_groups: [],
    ayahs: rows.map((row, i) => ({
      ayah_number: i + 1, start: row[0][1], end: row.at(-1)[2],
      words: row.map(([n, start, end]) => ({
        ayah_number: i + 1, word: String(Math.abs(n)), word_index: Math.abs(n),
        start, end, is_repetition: n < 0
      }))
    }))
  };
}
const speech = T.envelope(new Float32Array(600).fill(-18));

test("ignore clicks and retain quiet releases", () => {
  const db = new Float32Array(600).fill(-120);
  db.fill(-15, 0, 100).fill(-34, 100, 110).fill(-5, 130, 132).fill(-15, 180);
  const doc = T.refine(recording([[1,0,1.4]], [[1,1.65,6]]), T.envelope(db));
  assert.equal(doc.ayahs[0].end, 1.1);
  assert.ok(Math.abs(doc.ayahs[1].start - 1.8) < .06);
  assert.equal(doc.breath_groups[0].end_time, 1.1);
});

test("only discard a phantom word in a silent pause, preserving quiet repetitions", () => {
  for (const level of [-120, -32, -18]) {
    const db = new Float32Array(600).fill(-18).fill(level,0,100).fill(-120,100,200);
    const doc = T.refine(recording([[1,0,1],[-1,2,6]]), T.envelope(db));
    assert.equal(doc.ayahs[0].words.length, level === -120 ? 1 : 2);
    assert.equal(doc.ayahs[0].words[0].is_repetition, false);
  }
});

test("recover a missing repeated word and rebuild the groups", () => {
  const a = recording([[1,0,1],[2,1,2],[-2,3,4]]);
  const b = recording([[1,0,1],[2,1,2],[-1,2,3],[-2,3,4]]);
  const result = T.verify(a,b,speech);
  assert.deepEqual(result.timing_check.corrected,[1]);
  assert.equal(result.total_repetitions,1);
  assert.equal(result.breath_groups[1].start_time,2);
});

test("a continuous held sound is not a second turn", () => {
  const a = recording([[1,0,1],[-1,2,3]]);
  const b = recording([[1,0,3]]);
  assert.equal(T.verify(a,b,speech).ayahs[0].words.length,1);
});

test("refuse incompatible audio, hand edits, overlaps and invalid peer times", () => {
  const a = recording([[1,0,2]],[[1,3,4]]);
  const b = recording([[1,0,2],[-1,2,3.5]],[[1,3.5,4]]);
  assert.throws(() => T.verify(a,{...b,audio_sha256:"other"},speech));
  assert.deepEqual(T.verify(a,b,speech).timing_check.corrected,[]);
  for (const end of [1, 8, null]) {
    const peer = recording([[1,0,2],[-1,2,end]],[[1,3,4]]);
    assert.deepEqual(T.verify(a,peer,speech).timing_check.corrected,[]);
  }
  a.hand_spans = [[0,1]];
  assert.equal(T.refine(a,speech),a);
  assert.deepEqual(T.verify(a,recording([[1,0,2],[-1,2,3]]),speech).timing_check.corrected,[]);
});

test("restore a single untimed internal word only with matching text and audio", () => {
  const peer = recording([[1,0,1],[2,1,2],[3,2,3]]);
  for (const [word,env,expected] of [["2",speech,3],["other",speech,2],["2",T.envelope(new Float32Array(600).fill(-120)),2]]) {
    const doc = recording([[1,0,1],[3,1,3]]);
    doc.not_timed = [{ayah_number:1,word_index:2,word}];
    const out = T.verify(doc,peer,env);
    assert.equal(out.ayahs[0].words.length,expected);
    assert.equal(out.not_timed.length,3-expected);
    if (expected === 3) assert.equal(out.ayahs[0].text,"1 2 3");
  }
});

test("do not include a late noise burst in the last word", () => {
  const levels = new Float32Array(600).fill(-120).fill(-15,0,300).fill(-18,395,415);
  const result = T.refine(recording([[1,0,4.2]]),T.envelope(levels));
  assert.ok(result.ayahs[0].end >= 3 && result.ayahs[0].end < 3.3);
});

test("a collapsed word needs evidence of sustained speech to move its boundary", () => {
  const peer = recording([[1,0,.7],[2,.7,2.5]]);
  const primary = () => recording([[1,0,2.1],[2,2.1,2.5]]);
  assert.deepEqual(T.verify(primary(),peer,speech).timing_check.corrected,[1]);
  const silence = T.envelope(new Float32Array(600).fill(-120));
  assert.deepEqual(T.verify(primary(),peer,silence).timing_check.corrected,[]);
});

test("ETA tracks verified and unverified timing separately", () => {
  const E = require("../engines.js");
  const rate = verify => E.estimateRate("quranlab","full",false,verify);
  assert.ok(rate(true) > rate(false));
  E.recordRun("quranlab",200,50,true);
  assert.equal(rate(true),.25);
  assert.equal(E.hasMeasuredRun("quranlab",false),false);
  assert.equal(E.estimateRate("tilawa-lite","full",false,true), E.estimateRate("tilawa-lite","full",false,false));
});

function pair(left, right, gap = 0) {
  const doc = recording([[1,0,1],[2,1+gap,3]]);
  doc.ayahs[0].words[0].word = left;
  doc.ayahs[0].words[1].word = right;
  return doc;
}

test("a sustained nasal moves only a compatible boundary and updates exports", () => {
  const shape = new Float32Array(600).fill(.035).fill(.12,180);
  for (const [a,b] of [["حَبْلٌ","مِّن"],["مِّن","مَّسَدٍ"],["لَهَبٍ","وَتَبَّ"]]) {
    const doc = T.refine(pair(a,b),speech,null,shape);
    const [left,right] = doc.ayahs[0].words;
    assert.ok(left.end > 1.6 && left.end < 1.8);
    assert.equal(left.end,right.start);
    assert.equal(doc.breath_groups[0].words[0].end,left.end);
  }
  const noRelease = new Float32Array(600).fill(.03);
  assert.equal(T.refine(pair("مِن","مَّالٍ"),speech,null,noRelease).ayahs[0].words[0].end,1);
  assert.equal(T.refine(pair("لَمْ","يُولَدْ"),speech,null,shape).ayahs[0].words[0].end,1);
  const pause = T.envelope(new Float32Array(600).fill(-15).fill(-100,120,150));
  assert.equal(T.refine(pair("حَبْلٌ","مِّن"),pause,null,shape).ayahs[0].words[0].end,1);
});

test("assign continuous held vowels but never bridge silence or an actual repeat", () => {
  const shape = new Float32Array(600).fill(.03);
  const fresh = () => pair("إِلَّا","الَّذِينَ",.4);
  assert.equal(T.refine(fresh(),speech,null,shape).ayahs[0].words[0].end,1.4);
  const env = T.envelope(new Float32Array(600).fill(-15).fill(-100,100,140));
  assert.equal(T.refine(fresh(),env,null,shape).ayahs[0].words[0].end,1);
  const repeat = fresh();
  repeat.ayahs[0].words[1].is_repetition = true;
  assert.equal(T.refine(repeat,speech,null,shape).ayahs[0].words[0].end,1);
});

test("Tasmee adjusts consistent lag only, maintaining ordering and hand edits", () => {
  const peer = recording([[1,0,1],[2,1,2],[3,2,3]]);
  function trial(t, hand = false) {
    const doc = recording([[1,0,1.4],[2,1.4,t],[3,t,3]]);
    doc.model_engine = "tasmee-engine";
    if (hand) doc.hand_spans = [[0,3]];
    return T.verify(doc,peer,speech);
  }
  const out = trial(2.4);
  assert.deepEqual(out.timing_check.blended,[1]);
  assert.equal(out.ayahs[0].words[1].start,1.14);
  for (const doc of [trial(2.4,true),trial(2),trial(1.7)])
    assert.equal(doc.ayahs[0].words[1].start,1.4);
});

test("resolve false sibilant starts, retaining real or teaching repeats", () => {
  const levels = new Float32Array(600).fill(-15).fill(-90,180,240);
  const env = T.envelope(levels);
  const create = () => {
    const doc = recording([[1,0,1]],[[1,1,1.8],[-1,2.4,3],[2,3,4]]);
    doc.ayahs[0].words[0].word = "أَفْوَاجًا";
    for (const w of doc.ayahs[1].words.slice(0,2)) w.word = "فَسَبِّحْ";
    return doc;
  };
  const shape = new Float32Array(600).fill(.03).fill(2,245,257);
  const fixed = T.finalize(create(),null,env,null,shape);
  // The onset keeps a 30 ms lead and energy voting spans adjacent 10 ms bins.
  assert.ok(Math.abs(fixed.ayahs[0].end-1.8) < .02);
  assert.ok(Math.abs(fixed.ayahs[1].start-2.37) < .02);
  assert.equal(fixed.total_repetitions,0);
  const teaching = create();
  teaching.pattern = "teaching";
  assert.equal(T.finalize(teaching,null,env,null,shape).ayahs[1].words.length,3);
  shape.fill(2,105,116);
  assert.equal(T.finalize(create(),null,env,null,shape).ayahs[1].words.length,3);
});

test("restore a compressed madd from the matched verifier span", () => {
  function sample(t) {
    const d = recording([[1,0,t],[2,t,2]]);
    d.ayahs[0].words[1].word = "جَاءَ";
    d.model_engine = "tasmee-engine";
    d.timing_check = {status:"checked",corrected:[]};
    return d;
  }
  const other = sample(.5);
  assert.equal(T.finalize(sample(1.5),other,speech).ayahs[0].words[1].start,.5);
  other.audio_sha256 = "different";
  assert.equal(T.finalize(sample(1.5),other,speech).ayahs[0].words[1].start,1.5);
});
