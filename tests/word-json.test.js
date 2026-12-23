"use strict";
const assert = require("node:assert/strict");
const E = require("../exporter");
const M = require("../munajjam");
const sample = {
  format_version: 2, surah_number: 1, time_unit: "second",
  istiadha: { words: [{word_index: 1, start: 0, end: 1}] },
  basmala: { words: [{word_index: 1, start: 1, end: 2}] },
  ayahs: [{ayah_number: 1, words: [
    {word_index: 1, start: 3.753, end: 4.306},
    {word_index: 2, start: 4.306, end: 4.866},
    {word_index: 1, start: 5, end: 5.55, is_repetition: true},
  ]}],
};
const out = E.exportDoc(sample, "word-json", {baseName:"001", useCuts:true});
const obj = JSON.parse(out.content);
assert.equal(out.filename, "1word.json");
assert.deepEqual(obj.data.words, [[1,1,3753,4306,1],[1,2,4306,4866,1],[1,1,5000,5550,2]]);
assert.deepEqual(obj.data.text.ayahs[0][1][0], [1,"بِسۡمِ","بسم",1]);
assert.equal(obj.data.text.ayahs[6][1][8][3],29);
assert.deepEqual(obj.meta, {catalogue_version:80, locale:"ar"});
assert.deepEqual(obj.data.estimated, []);
assert.deepEqual(E.toWordJson(M.regroup(E.fromWordJson(obj))),obj);
assert.equal(E.isWordJson(sample), false);
assert.throws(()=>E.toWordJson({...sample,time_unit:"ms"}));
const bad = structuredClone(obj);
bad.data.words[0][3] = 1;
assert.throws(()=>E.fromWordJson(bad));
const letters = {surah_number:2, ayahs:[{ayah_number:1,words:[0,1,2].map(i=>({
  word_index:1, start:i, end:i+1, is_repetition:false
}))}]};
const baqara = E.toWordJson(letters);
assert.deepEqual(baqara.data.words, [[1,1,0,3000,1]]);
assert.equal(baqara.data.text.ayahs[0][1][0][3],30);
console.log("Word JSON format, milliseconds, repeats, openings and round trip passed");
