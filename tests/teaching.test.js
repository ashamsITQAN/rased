"use strict";
const assert = require("node:assert/strict");
const T = require("../align.js");
const M = require("../munajjam.js");
const { atTime } = require("../editor.js");

// Synthetic timing heads exercise the same search as a real file. Neither the
// expected sequence nor its repeat count is passed to the decoder.
function decode(heard, surah = 2, outro = []) {
  const numbers = surah === 1 ? [-1, 1, 2, 2, 2] : [-1, 0, 1, 2, 2, 2];
  const words = numbers.map((ayah, id) => ({ id, ayah, index: id - numbers.indexOf(ayah) + 1, text: String(id) }));
  const P = words.map(w => w.id + 2), pw = words.map(w => w.id);
  const { st, unitState } = T.states(P, pw);
  const rules = T.autoRules({words, pw}, unitState, surah);
  const tokens = [0, ...heard.flatMap(i => [P[i], P[i], 0, 0])];
  tokens.push(...outro);
  const classes = 10, values = new Float32Array(tokens.length * classes).fill(-30);
  tokens.forEach((token, i) => { values[i * classes + token] = 0; });
  const result = T.take({frames: tokens.length, values, classes}, P, st,
    { start: 0, last: true, back: 12, rules, entries: rules.entries });
  if (outro.length) assert.equal(result.tailAt, tokens.length - outro.length);
  const path = T.spoken(result.visits, st, pw).words;
  assert.deepEqual(path.map(w => w.word), heard);
  const spoken = path.map(x => ({...words[x.word], start: x.start * 20, end: x.end * 20, back: x.back}));
  const doc = M.regroup(M.build({ spoken, pattern: "auto", durationMs: tokens.length * 20, pauseMs: 300, surah }));
  const tiers = M.toTiers(doc);
  const saved = M.readings(M.fromTiers(doc, tiers, doc.audio_duration));
  assert.deepEqual(M.toTiers(saved), tiers);
  return saved;
}
const simple = decode([2,3,4,5]);
decode([2,3,4,5], 2, [8,8,9,9,8,8,9,9]);
const pair = [{start: 0, end: 1}, {start: 1.2, end: 2}];
M.cutSeq(pair, 2, "dry", 0, {edges: () => [1.1, 1.5]});
assert.equal(pair[0].cut_end, 1.2);
assert.equal(pair[1].cut_start, 1.2);
M.fitStop(pair[0], pair[1], {edges: () => [0.7, 1.6]}, 0.1, true);
assert.equal(pair[0].end, 1);
assert.equal(pair[1].start, 1.2);
assert.equal(simple.detection.type, "continuous");
assert.equal(simple.istiadha, null);
assert.equal(simple.basmala, null);
assert.equal(decode([0,2,3,4,5]).detection.istiadha, 1);
assert.equal(decode([1,2,3,4,5]).detection.basmala, 1);
const turns = decode([0,0,1,1,2,2,2,2,3,4,5,3,4,5]);
assert.equal(turns.detection.istiadha, 2);
assert.equal(turns.detection.basmala, 2);
assert.equal(turns.detection.type, "teaching");
assert.equal(turns.breath_groups[0].turn, "sheikh");
assert.equal(turns.breath_groups[1].turn, "repeat");
assert.equal(turns.breath_groups[1].segment_index, turns.breath_groups[0].segment_index);
assert.equal(turns.recitation_type, turns.detection.type);
assert.deepEqual(turns.ayahs[0].words.map(w => w.reading), [1,2,3,4]);
assert.deepEqual(turns.detection.repeats.map(p => p.kind), Array(4).fill("verse"));
const partial = decode([2,3,4,4,3,4,5]);
assert.deepEqual(partial.detection.repeats.map(p => p.kind), ["word","part"]);
assert.equal(decode([0,2,3,4],1).detection.basmala, 0);
assert.equal(decode([1,1,2,3,4],1).detection.basmala, 2);
const tiers = M.toTiers(turns);
assert.equal(atTime(tiers.words, tiers.words[0].end), -1);
assert.equal(atTime(tiers.words, tiers.words[3].start), 3);
assert.equal(atTime([],0), -1);
console.log("Automatic openings, word, partial and whole repeats, playback and save checks passed");
