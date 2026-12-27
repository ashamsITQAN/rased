// The recitation-timing tool (tools/tazmin) uses step 10 of Quran Lab's engine, "The spans", over a whole surah.
// Its gate, on every published engine vector that carries heads:
//  1. without going back, one take gives exactly the case's spans, with a window wider than the clip and with the narrow
//     beam used on long audio;
//  2. with going back allowed (12 words), no case of a correct recitation (no mutation of its units) goes back.
const fs = require("fs"), path = require("path"), tz = require("../align.js");
const dir = path.join(__dirname, "fixtures", "engine-vectors"), index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
const head = (h) => ({ frames: h.frames, classes: h.classes, values: new Float32Array(Uint8Array.from(Buffer.from(h.float32le_base64, "base64")).buffer) });
const BAR = 1;
function align(c, src, width, back) {
  const P = [], pw = []; c.input.units.forEach((u, i) => { if (u !== BAR) { P.push(u); pw.push(c.input.words[i]); } });
  const { st, unitState } = tz.states(P, pw), r = tz.take(head(src.heads.timing_log_probs), P, st, { start: 0, last: true, width, back });
  const at = new Map(r.visits.map((v) => [v[0], v]));
  return { spans: P.map((_, i) => { const v = at.get(unitState[i]); return v ? [i, v[1], v[2]] : [i, -1, -1]; }), backs: tz.spoken(r.visits, st, pw).words.filter((w) => w.back).length };
}
let checked = 0, correct = 0; const fails = [];
for (const f of index.files) {
  const file = JSON.parse(fs.readFileSync(path.join(dir, f.calibration_sha256 + ".json"), "utf8")), byId = new Map(file.cases.map((c) => [c.id, c]));
  for (const c of file.cases) {
    const src = c.heads ? c : c.heads_from ? byId.get(c.heads_from) : null; if (!src || !src.heads || !src.heads.timing_log_probs) continue;
    checked += 1;
    [1e9, 24].forEach((w) => { if (JSON.stringify(align(c, src, w, 0).spans) !== JSON.stringify(c.spans)) fails.push(`${c.id}: spans differ (window ${w})`); });
    if (!c.mutation) { correct += 1; const b = align(c, src, 1e9, 12).backs; if (b) fails.push(`${c.id}: a correct recitation went back ${b} time(s)`); }
  }
}
// The review (tools/tazmin/review.js) looks over only an ayah read once from its start to its stop, and keeps no flag inside a
// word read with a stop: which ayat and words it leaves, on small timing files.
const rv = require("../review.js");
const W = (ayah, i, word, start, end, rep) => ({ ayah_number: ayah, word_index: i, word, start, end, is_repetition: !!rep });
const doc = { min_pause: 0.3, not_timed: [], ayahs: [
  { ayah_number: 1, start: 0, end: 1, words: [W(1, 1, "يس", 0, 0.4), W(1, 1, "يس", 0.4, 1)] },                                            // one printed word, two in the reference
  { ayah_number: 2, start: 2, end: 4, words: [W(2, 1, "a", 2, 2.5), W(2, 2, "b", 2.5, 3), W(2, 1, "a", 3.5, 3.8, 1), W(2, 2, "b", 3.8, 4, 1)] },   // read again
  { ayah_number: 3, start: 5, end: 7, words: [W(3, 1, "قَالَ", 5, 5.5), W(3, 2, "ذَٰلِكَ ۖ", 5.5, 6), W(3, 3, "c", 6, 6.3), W(3, 4, "d", 6.8, 7)] },  // a stop mark, a stop on «c»
  { ayah_number: 4, start: 7, end: 8, words: [W(4, 1, "e", 7, 8)] } ],
  breath_groups: [{ ayah_numbers: [3, 4] }] };   // the last word of 3 joined to 4
const pl = rv.plan(doc), why = pl.map((x) => x.why), quiet = pl.map((x) => [...x.quiet].sort());
const want = { why: [null, "went_back", null, null], quiet: [[], [], [2, 3, 4], []] };
if (JSON.stringify(why) !== JSON.stringify(want.why) || JSON.stringify(quiet[0]) !== "[]" || JSON.stringify(quiet[2]) !== JSON.stringify(want.quiet[2])) fails.push("review.plan: " + JSON.stringify({ why, quiet }));
// munajjam: a gap is a pause only where the sound goes quiet (a held ghunna or madd fills a gap of the model's times)
{
  const mj = require("../munajjam.js");
  const lv = new Float32Array(1000).fill(-10); for (let i = 0; i < 100; i++) lv[i] = -60;   // 0-1 s quiet, then speech
  for (let i = 300; i < 340; i++) lv[i] = -60;   // 3.0-3.4 s: a real stop
  for (let i = 600; i < 650; i++) lv[i] = -12;   // 6.0-6.5 s: a gap of the model's times, the voice held through it
  // a recording with hiss in its silences (Yahfadh's al-Baqara): the hiss goes over the half way between silence and speech in
  // one moment of two, and once over the line for 20 ms; the voice comes back at 3.0 s. The stop's edges are the voice's
  {
    const hiss = (i) => (i % 2 ? -32.5 : -28 - (i % 7) * 0.1);   // the hiss: one moment of two over the half way, -28 to -28.6 dB
    const lh = new Float32Array(600).fill(-10); for (let i = 0; i < 100; i++) lh[i] = hiss(i);
    for (let i = 200; i < 300; i++) lh[i] = i < 250 ? -33 : hiss(i); lh[270] = lh[271] = -25;   // and 20 ms over the line
    const eh = mj.silences(lh).edges(2.1, 2.5, 1.0, 4.0);
    if (!eh || eh[0] !== 2 || eh[1] < 2.95 || eh[1] > 3) fails.push("munajjam edges of a stop in a hissing recording: " + JSON.stringify(eh) + " (want [2, 3])");
  }
  const sil = mj.silences(lv), w = (id, ayah, index, start, end) => ({ id, ayah, index, text: "w" + id, start, end, back: false });
  const spoken = [w(1, 1, 1, 1000, 2900), w(2, 1, 2, 3450, 6000), w(3, 1, 3, 6500, 9000)];
  const doc = mj.build({ surah: 112, surahName: "x", spoken, levels: lv, pauseMs: 300, durationMs: 10000 });
  const gs = doc.breath_groups.map((g) => g.words.length).join(",");
  if (!sil || sil.pause(6.0, 6.5, 0.3) || !sil.pause(2.9, 3.45, 0.3) || gs !== "1,2") fails.push("munajjam pause by sound: " + gs);
  const old = mj.build({ surah: 112, surahName: "x", spoken, pauseMs: 300, durationMs: 10000 });
  if (old.breath_groups.length !== 3 || old.pause_by !== "gap") fails.push("munajjam pause by gap: " + old.breath_groups.length);
  if (doc.breath_groups[1].cut_start !== 3.2) fails.push("munajjam dry cut in the middle of the quiet: " + doc.breath_groups[1].cut_start);
  // a stop whose gap the model shortened (the word carried into the silence): the silence counts, measured into the word
  const lv2 = Float32Array.from(lv); for (let i = 700; i < 740; i++) lv2[i] = -60;   // 7.0-7.4 s quiet; the model's gap 7.25-7.4
  const sp2 = [w(1, 1, 1, 1000, 2900), w(2, 1, 2, 3450, 7250), w(3, 1, 3, 7400, 9000)];
  const d2 = mj.build({ surah: 112, surahName: "x", spoken: sp2, levels: lv2, pauseMs: 300, durationMs: 10000 });
  // no gap at all: the model ended one word and began the next inside the silence (an-Nisa 73-74)
  const lv3 = Float32Array.from(lv); for (let i = 800; i < 860; i++) lv3[i] = -60;   // 8.0-8.6 s quiet, inside both words
  const sp3 = [w(1, 1, 1, 1000, 2900), w(2, 1, 2, 3450, 8200), w(3, 2, 1, 8200, 9500)];
  const d3 = mj.build({ surah: 112, surahName: "x", spoken: sp3, levels: lv3, pauseMs: 300, durationMs: 10000 });
  const a3 = d3.ayahs[0], b3 = d3.ayahs[1];
  if (d3.breath_groups.length !== 3 || a3.end !== 8 || b3.start !== 8.6 || a3.cut_end !== 8.3) fails.push("munajjam stop with no gap: " + JSON.stringify([d3.breath_groups.length, a3.end, b3.start, a3.cut_end]));
  // a silence inside a word, away from where it meets the word before: not a stop between them (at-Tawba 4:13, a going back
  // the model gave to أَحَدًا), so nothing moves; the word is listed as a place to listen to
  const lv4 = Float32Array.from(lv); for (let i = 880; i < 920; i++) lv4[i] = -60;   // 8.8-9.2 s quiet, inside word 3 only
  const d4 = mj.build({ surah: 112, surahName: "x", spoken: sp3, levels: lv4, pauseMs: 300, durationMs: 10000 });
  const e4 = d4.ayahs[0].words[1].end, s4 = d4.ayahs[1].words[0].start, q4 = (d4.doubts || []).map((x) => x.ayah_number + ":" + x.word_index + "@" + x.quiet.join("-")).join(",");
  if (e4 !== 8.2 || s4 !== 8.2 || q4 !== "2:1@8.8-9.2") fails.push("munajjam quiet inside a word: " + JSON.stringify([e4, s4, q4]));
  // the reviewer adds the going back there: the word's first reading ends at the silence, the word read again is added, and
  // a sentence of the going back begins with it (a second pass keeps it)
  const x5 = d4.ayahs[1].words[0], d5 = mj.addRepeat(d4, { ayah_number: 2, word_index: 1, start: x5.start }, [{ ayah_number: 2, word_index: 1, word: x5.word }], [[9.2, 9.5]], 8.8, mj.silences(lv4));
  const w5 = d5.ayahs[1].words.map((w) => (w.is_repetition ? "R" : "") + w.start + "-" + w.end).join(" "), g5 = d5.breath_groups.filter((g) => g.is_repetition).map((g) => g.start_time).join(",");
  const g6 = mj.regroup(d5, mj.silences(lv4)).breath_groups.filter((g) => g.is_repetition).map((g) => g.start_time).join(",");
  if (w5 !== "8.2-8.8 R9.2-9.5" || g5 !== "9.2" || g6 !== "9.2" || (d5.doubts || []).length) fails.push("munajjam going back added: " + JSON.stringify([w5, g5, g6, d5.doubts]));
  // the word read again held the whole going back (Badr al-Turki, al-Baqara 266: «الْأَنْهَارُ» over «تَجْرِي مِن تَحْتِهَا
  // الْأَنْهَارُ», Ahmad): its going back chosen again from where it begins, these words take its place, none kept by its name
  const r5 = d5.ayahs[1].words.find((w) => w.is_repetition), w1 = d5.ayahs[0].words.find((w) => w.word_index === 2);
  const dR = mj.repeatWords(d5, { ayah_number: 2, word_index: 1, start: r5.start }, [{ ayah_number: 1, word_index: 2, word: w1.word }, { ayah_number: 2, word_index: 1, word: r5.word }], [[9.2, 9.35], [9.35, 9.5]], r5.start, { sil: mj.silences(lv4) });
  const wR = [].concat(...dR.ayahs.map((a) => a.words)).filter((w) => w.is_repetition).sort((p, q) => p.start - q.start).map((w) => w.ayah_number + ":" + w.word_index + "@" + w.start + "-" + w.end).join(" ");
  if (wR !== "1:2@9.2-9.35 2:1@9.35-9.5") fails.push("munajjam going back chosen again in the word read again: " + wR);
  // the same with a silence inside it, the word not read before the silence (Yahfadh al-Shinqiti, al-Baqara 261): its time
  // before the silence is the end of the word before it, which ends at the silence; the going back begins after it
  const d5c = JSON.parse(JSON.stringify(d5)); d5c.ayahs[1].words.find((w) => w.is_repetition).start = 8.8;   // read again with no stop before it
  const dS = mj.repeatWords(d5c, { ayah_number: 2, word_index: 1, start: 8.8 }, [{ ayah_number: 1, word_index: 2, word: w1.word }, { ayah_number: 2, word_index: 1, word: r5.word }], [[9.38, 9.44], [9.44, 9.5]], 9.3, { replace: true });
  const wS = [].concat(...dS.ayahs.map((a) => a.words)).filter((w) => w.start >= 8).sort((p, q) => p.start - q.start).map((w) => (w.is_repetition ? "R" : "") + w.ayah_number + ":" + w.word_index + "@" + w.start + "-" + w.end).join(" ");
  if (wS !== "2:1@8.2-9.3 R1:2@9.38-9.44 R2:1@9.44-9.5") fails.push("munajjam going back after a silence inside the word read again: " + wS);
  // the timing head on the stretch began it after the voice came back (az-Zumar 71, Ahmad: 0.04-0.28 s late in Badr's
  // Ghafir): it begins where the sound does, by the tool and in the review screen; a second pass moves nothing; a going back
  // the tool added leaves the file the tool's
  const sl4 = mj.silences(lv4), xa = { ayah_number: 2, word_index: 1, start: x5.start }, sa = [{ ayah_number: 2, word_index: 1, word: x5.word }];
  const dL = mj.addRepeat(d4, xa, sa, [[9.35, 9.5]], 8.8, sl4, { by: "auto" }), rL = (d) => d.ayahs[1].words.find((w) => w.is_repetition).start;
  const dLL = mj.regroup(dL, sl4), hL = mj.repeatWords(d4, xa, sa, [[9.35, 9.5]], 8.8, { sil: sl4 }), nL = mj.repeatWords(d4, xa, sa, [[9.35, 9.5]], 8.8);
  if (rL(dL) !== 9.2 || dL.breath_groups.find((g) => g.is_repetition).start_time !== 9.2 || JSON.stringify(dLL.ayahs) !== JSON.stringify(dL.ayahs) || rL(hL) !== 9.2 || rL(nL) !== 9.35 || /manual/.test(dL.method || "") || !/manual/.test(hL.method))
    fails.push("munajjam going back begins where the sound comes back: " + JSON.stringify([rL(dL), rL(dLL), rL(hL), rL(nL), dL.method, hL.method]));
  // the model caught the going back late (at-Tawba 94): words 1 2, a stop inside word 2 (5.0-5.4), word 1 read again not
  // timed, word 2 read again caught at 7.0. Adding word 1 again from 5.4 makes one going back from there, not two
  const lv7 = Float32Array.from(lv); for (let i = 500; i < 540; i++) lv7[i] = -60; for (let i = 600; i < 650; i++) lv7[i] = -10;
  const sp7 = [w(1, 1, 1, 1000, 2900), w(2, 1, 2, 3450, 7000), Object.assign(w(3, 1, 2, 7000, 8000), { back: true }), w(4, 2, 1, 8000, 9500)];
  const d7 = mj.build({ surah: 112, surahName: "x", spoken: sp7, levels: lv7, pauseMs: 300, durationMs: 10000 }), s7 = mj.silences(lv7);
  const q7 = (d7.doubts || []).map((x) => x.ayah_number + ":" + x.word_index + "@" + x.quiet.join("-")).join(",");
  const x7 = d7.ayahs[0].words.find((x) => x.word_index === 2 && !x.is_repetition);
  const d8 = x7 ? mj.addRepeat(d7, { ayah_number: 1, word_index: 2, start: x7.start }, [{ ayah_number: 1, word_index: 1, word: "w1" }], [[5.4, 7.0]], 5.0, s7, { by: "auto" }) : null;
  const g8 = d8 && d8.breath_groups.map((g) => (g.is_repetition ? "R" : "") + g.start_time).join(","), g9 = d8 && mj.regroup(d8, s7).breath_groups.map((g) => (g.is_repetition ? "R" : "") + g.start_time).join(",");
  if (q7 !== "1:2@5-5.4" || !d8 || g8 !== g9 || (g8.match(/R/g) || []).length !== 1 || !/R5\.4/.test(g8) || (d8.repeats_added || [])[0].by !== "auto") fails.push("munajjam late going back joined: " + JSON.stringify([q7, g8, g9]));
  if (d2.breath_groups.length !== 3 || d2.breath_groups[2].cut_start !== 7.2 || d2.ayahs[0].words[1].end !== 7) fails.push("munajjam silence into the word: " + d2.breath_groups.map((g) => g.cut_start).join(","));
}
// never read again: the basmala and the opening letters (Ahmad, al-Baqara 1); a going back inside الم is taken away on recompute
{
  const mj = require("../munajjam.js");
  if (!mj.fixedWord(2, 1, 1) || !mj.fixedWord(9, 0, 3) || mj.fixedWord(2, 2, 1) || mj.fixedWord(2, 1, 2)) fails.push("munajjam fixedWord");
  const W2 = (i, s, e, rep) => ({ word: "الم", word_index: i, ayah_number: 1, start: s, end: e, is_repetition: !!rep });
  const lvB = new Float32Array(1400).fill(-10); for (let i = 0; i < 50; i++) lvB[i] = -60; for (let i = 1240; i < 1300; i++) lvB[i] = -60;
  const dB = { surah_number: 2, min_pause: 0.3, ayahs: [{ ayah_number: 1, start: 0.5, end: 12.4, words: [W2(1, 0.5, 1), W2(1, 1, 8.7), W2(1, 9.3, 9.6), W2(1, 9.72, 12.4, 1)] }],
    breath_groups: [{ start_time: 0.5, end_time: 9.6, is_repetition: false, words: [] }, { start_time: 9.72, end_time: 12.4, is_repetition: true, words: [W2(1, 9.72, 12.4, 1)] }] };
  const rB = mj.regroup(dB, mj.silences(lvB)), wB = rB.ayahs[0].words.map((w) => (w.is_repetition ? "R" : "") + w.start + "-" + w.end).join(" ");
  if (wB !== "0.5-1 1-8.7 9.3-12.4" || rB.total_repetitions || (rB.doubts || []).length) fails.push("munajjam going back in الم dropped: " + JSON.stringify([wB, rB.total_repetitions, rB.doubts]));
}
// a second look at a going back (index.html recheckBacks) puts the stretch's words as it found them: here no going back at all
// (at-Tawba 2-3, Ahmad: «لا إعادة»), so the word read again goes, and the ayah after begins where its first word now does
{
  const mj = require("../munajjam.js");
  const V = (ay, i, w, s, e, rep) => ({ ayah_number: ay, word_index: i, word: w, start: s, end: e, is_repetition: !!rep });
  const dR = { surah_number: 9, min_pause: 0.3, ayahs: [{ ayah_number: 2, start: 1, end: 4.7, words: [V(2, 1, "a", 1, 2), V(2, 2, "b", 2, 3), V(2, 2, "b", 3.5, 4.7, 1)] },
    { ayah_number: 3, start: 4.7, end: 6, words: [V(3, 1, "c", 4.7, 4.8), V(3, 2, "d", 4.8, 6)] }],
    breath_groups: [{ start_time: 1, end_time: 3, is_repetition: false }, { start_time: 3.5, end_time: 6, is_repetition: true }] };
  const rR = mj.replaceStretch(dR, 3.5, 6, [V(3, 1, "c", 3.5, 4.6), V(3, 2, "d", 4.6, 6)]);
  const wR = rR && rR.ayahs.map((a) => a.ayah_number + "@" + a.start + "-" + a.end + ":" + a.words.map((w) => (w.is_repetition ? "R" : "") + w.word).join("")).join(" ");
  if (wR !== "2@1-3:ab 3@3.5-6:cd" || rR.breath_groups[1].is_repetition) fails.push("munajjam replaceStretch: " + JSON.stringify(wR));
  if (mj.replaceStretch(dR, 3.5, 6, [V(3, 1, "c", 3.5, 6)]) !== null) fails.push("munajjam replaceStretch kept a stretch missing a word");
}
// a place changed by hand (the editor records it: handSpans) stays as the reviewer left it when a stage is done again
// (keepHand): here the reviewer moved the edge between b and c, and the tool's new look moved the words of ayah 3
{
  const mj = require("../munajjam.js");
  const V = (ay, i, w, s, e) => ({ ayah_number: ay, word_index: i, word: w, start: s, end: e, is_repetition: false });
  const G = (a, b) => ({ start_time: a, end_time: b, is_repetition: false, text: "" });
  const old = { surah_number: 9, ayahs: [{ ayah_number: 2, start: 1, end: 3, words: [V(2, 1, "a", 1, 2), V(2, 2, "b", 2, 3)] }, { ayah_number: 3, start: 4, end: 6, words: [V(3, 1, "c", 4, 5), V(3, 2, "d", 5, 6)] }],
    breath_groups: [G(1, 3), G(4, 6)] };
  const hand = JSON.parse(JSON.stringify(old)); hand.ayahs[0].words[1].end = 2.6; hand.ayahs[0].end = 2.6; hand.breath_groups[0].end_time = 2.6;
  const hs = mj.handSpans(old, hand);
  if (JSON.stringify(hs) !== "[[1,3]]") fails.push("munajjam handSpans: " + JSON.stringify(hs));
  if (mj.handSpans(old, JSON.parse(JSON.stringify(old))).length) fails.push("munajjam handSpans found a change where there was none");
  hand.hand_spans = hs;
  const nd = JSON.parse(JSON.stringify(old)); nd.ayahs[0].words[1].end = 2.9; nd.ayahs[1].words[0].end = 4.5; nd.ayahs[1].words[1].start = 4.5; nd.breath_groups[0].end_time = 2.9;
  const k = mj.keepHand(nd, hand, hs), ws = k.ayahs.map((a) => a.words.map((w) => w.word + w.start + "-" + w.end).join(" ")).join(" | ");
  if (ws !== "a1-2 b2-2.6 | c4-4.5 d4.5-6" || k.breath_groups[0].end_time !== 2.6 || k.ayahs[0].end !== 2.6 || JSON.stringify(k.hand_spans) !== "[[1,3]]") fails.push("munajjam keepHand: " + ws + " " + JSON.stringify(k.breath_groups));
}
// saving keeps each reading of a word read twice in its own time, whatever the order of the ayah's words in the file
// (at-Tawba: saving with no edit swapped them where the reading went back)
{
  const mj = require("../munajjam.js");
  const V = (i, w, s, e, rep) => ({ ayah_number: 1, word_index: i, word: w, start: s, end: e, is_repetition: !!rep });
  const d = { surah_number: 9, ayahs: [{ ayah_number: 1, start: 0, end: 4, words: [V(1, "a", 2, 3, 1), V(1, "a", 0, 1), V(2, "b", 1, 2), V(2, "b", 3, 4, 1)] }],
    breath_groups: [{ start_time: 0, end_time: 2, is_repetition: false }, { start_time: 2, end_time: 4, is_repetition: true }] };
  const o = mj.fromTiers(d, mj.toTiers(d), 4, null), got = o.ayahs[0].words.map((w) => (w.is_repetition ? "R" : "") + w.word + w.start).join(" ");
  if (got !== "Ra2 a0 b1 Rb3") fails.push("munajjam fromTiers swapped a word read twice: " + got);
  if (mj.handSpans(d, o).length) fails.push("munajjam handSpans after a save with no edit: " + JSON.stringify(mj.handSpans(d, o)));
}
// the time between two words of one sentence goes to the word whose letter holds it (Ahmad: «صاحب الحرف»), as at-Tawba
// (Badr al-Turki) read: a doubled letter or a hamzat al-wasl begins the second; a hidden or merged noon, a meem, a tanween or
// a long vowel ends the first
{
  const mj = require("../munajjam.js");
  [["فَرِيضَةً", "مِّنَ", "b"], ["وَّهُم", "مُّعْرِضُونَ", "b"], ["إِلَى", "النَّاسِ", "b"], ["قَاتِلُوا", "الَّذِينَ", "b"], ["فَإِذَا", "انسَلَخَ", "b"],
    ["إِن", "كُنتُم", "a"], ["مِن", "وَلِيٍّ", "a"], ["لِقَوْمٍ", "يَعْلَمُونَ", "a"], ["أَبَدًا", "وَلَا", "a"], ["إِلًّا", "وَلَا", "a"], ["وَفِي", "أَنفُسِكُمْ", "a"], ["قَالَ", "رَبُّكَ", null]]
    .forEach(([a, b, want]) => { if (mj.gapOwner(a, b) !== want) fails.push("munajjam gapOwner " + a + " " + b + ": " + mj.gapOwner(a, b) + ", not " + want); });
  const V = (i, w, s, e) => ({ ayah_number: 1, word_index: i, word: w, start: s, end: e, is_repetition: false });
  const ws = [V(1, "إِن", 0, 1), V(2, "كُنتُم", 1.5, 2), V(3, "مُّؤْمِنِينَ", 2.6, 3), V(4, "قَالَ", 3.2, 3.5), V(5, "رَبُّكَ", 3.7, 4), V(6, "مِن", 6, 7), V(7, "وَلِيٍّ", 7.4, 8)];
  const grp = (xs) => ({ start_time: xs[0].start, end_time: xs[xs.length - 1].end, is_repetition: false, words: xs.map((w) => Object.assign({}, w)) });
  const d = { surah_number: 9, ayahs: [{ ayah_number: 1, start: 0, end: 8, words: ws }], breath_groups: [grp(ws.slice(0, 5)), grp(ws.slice(5))] };
  const show = (x) => x.ayahs[0].words.map((w) => w.start + "-" + w.end).join(" ");
  const c = mj.closeGaps(d, null);
  // the stop 4-6 between the two sentences stays; مُّؤْمِنِينَ قَالَ and قَالَ رَبُّكَ: neither holds it, each a half
  if (show(c) !== "0-1.5 1.5-2 2-3.1 3.1-3.6 3.6-4 6-7.4 7.4-8") fails.push("munajjam closeGaps: " + show(c));
  if (c.breath_groups[0].words[1].start !== 1.5 || c.breath_groups[0].words[1].end !== 2 || c.breath_groups[1].start_time !== 6) fails.push("munajjam closeGaps sentences: " + JSON.stringify(c.breath_groups));
  if (show(mj.closeGaps(c, null)) !== show(c)) fails.push("munajjam closeGaps twice moves again");
  // a place changed by hand keeps its gaps
  if (show(mj.closeGaps(Object.assign({}, d, { hand_spans: [[6, 8]] }), null)).split(" ").slice(5).join(" ") !== "6-7 7.4-8") fails.push("munajjam closeGaps moved a place changed by hand");
}
// the stop at an ayah's end the timing put inside the next ayah's first word (an-Nisa 74, 81, 91, Badr: the last word's madd
// held 0.3 s, then silence): the word before ends at the silence, the first word begins after it, a new sentence there
{
  const mj = require("../munajjam.js");
  const lv = new Float32Array(600).fill(-6); for (let i = 230; i < 320; i++) lv[i] = -120; for (let i = 0; i < 20; i++) lv[i] = -120;
  const sil = mj.silences(lv);
  const V = (a, i, w, s, e) => ({ ayah_number: a, word_index: i, word: w, start: s, end: e, is_repetition: false });
  const ws1 = [V(1, 1, "a", 0.2, 1), V(1, 2, "b", 1, 2)], ws2 = [V(2, 1, "c", 2, 4), V(2, 2, "d", 4, 5)];
  const all = ws1.concat(ws2), d = { surah_number: 4, min_pause: 0.3, word_edges: "sound at stops, 3", ayahs: [{ ayah_number: 1, start: 0.2, end: 2, words: ws1 }, { ayah_number: 2, start: 2, end: 5, words: ws2 }],
    breath_groups: [{ start_time: 0.2, end_time: 5, is_repetition: false, words: all.map((w) => Object.assign({}, w)) }] };
  const q = { ayah_number: 2, word_index: 1, word: "c", start: 2, end: 4, quiet: [2.3, 3.2] };
  const o = mj.ayahStop(d, q, sil), w = (x, a, i) => x.ayahs.find((y) => y.ayah_number === a).words.find((y) => y.word_index === i);
  if (!o || w(o, 1, 2).end !== 2.3 || w(o, 2, 1).start !== 3.2 || o.breath_groups.length !== 2 || o.ayahs[1].start !== 3.2 || (o.ayah_stops || []).length !== 1) fails.push("munajjam ayahStop: " + JSON.stringify(o && o.breath_groups.map((g) => [g.start_time, g.end_time])));
  if (mj.ayahStop(d, Object.assign({}, q, { ayah_number: 2, word_index: 2, word: "d", start: 4, end: 5 }), sil)) fails.push("munajjam ayahStop moved a place inside an ayah");
  // a silence the timing head heard as the word's own (no going back after it: al-Husary's teaching mushaf, «الْحَقِّ ۚ»):
  // out of the places to listen to, and still out when the sentences are made again; nothing moved
  const g0 = mj.regroup(d, sil), dq = (g0.doubts || []).find((x) => x.ayah_number === 2 && x.word_index === 1);
  if (!dq) fails.push("munajjam regroup: no place to listen to at the silence inside c");
  else {
    const ng = mj.regroup(mj.noGoingBack(g0, dq), sil);
    if ((ng.doubts || []).length || (ng.no_going_back || []).length !== 1 || w(ng, 2, 1).start !== w(g0, 2, 1).start || w(ng, 2, 1).end !== w(g0, 2, 1).end) fails.push("munajjam noGoingBack: " + JSON.stringify([ng.doubts, w(ng, 2, 1)]));
    // the same word read again holds its own silence: still a place to listen to
    const rp = JSON.parse(JSON.stringify(mj.noGoingBack(g0, dq))); rp.ayahs[1].words[0].is_repetition = true;
    if (!(mj.regroup(rp, sil).doubts || []).length) fails.push("munajjam noGoingBack hid a silence in a word read again");
  }
  // a dip of 20 ms in the gap does not hide the silence just before it (an-Nisa 168-169)
  const lv2 = new Float32Array(600).fill(-6); for (let i = 300; i < 368; i++) lv2[i] = -120; lv2[370] = -120; lv2[371] = -120; for (let i = 0; i < 20; i++) lv2[i] = -120;
  if (!mj.silences(lv2).pause(3.7, 3.78, 0.3, 2, 5)) fails.push("munajjam pause: a dip of 20 ms in the gap hid the silence beside it");
}
// the silence level from the recitation alone (Mustafa Ismail's al-Fatiha, 17 Dec: 1 s of near digital silence before a short
// file, -85 dB, made the level -80 and no stop at -50 was found, one sentence); and no word begins inside the isti'adha (that
// file and 34 of Badr al-Turki's: بِسْمِ began where the isti'adha began)
{
  const mj = require("../munajjam.js");
  const lv = new Float32Array(1000).fill(-6); for (let i = 0; i < 100; i++) lv[i] = -85; for (let i = 980; i < 1000; i++) lv[i] = -120;
  [[400, 470], [600, 670], [800, 870]].forEach(([a, b]) => { for (let i = a; i < b; i++) lv[i] = -50; });
  const sil = mj.silences(lv), V = (a, i, w, s, e) => ({ ayah_number: a, word_index: i, word: w, start: s, end: e, is_repetition: false });
  if (!sil || !(sil.line > -50)) fails.push("munajjam silences: the quiet before the recitation set its level: " + (sil && sil.line));
  const ist = [V(-1, 1, "i", 1, 4)], ws = [V(1, 1, "a", 1, 6), V(2, 1, "b", 6, 8), V(3, 1, "c", 8, 9.8)];
  const d = { surah_number: 1, min_pause: 0.3, istiadha: { start: 1, end: 4, words: ist }, basmala: null, ayahs: ws.map((w) => ({ ayah_number: w.ayah_number, start: w.start, end: w.end, words: [w] })),
    breath_groups: [{ start_time: 1, end_time: 9.8, is_repetition: false, words: ws.map((w) => Object.assign({}, w)) }] };
  const r = mj.regroup(d, sil), got = r.ayahs.map((a) => a.words[0].start + "-" + a.words[0].end).join(" ") + " | " + r.breath_groups.length + " | " + r.istiadha.start + "-" + r.istiadha.end;
  if (got !== "4.7-6 6.7-8 8.7-9.8 | 3 | 1-4") fails.push("munajjam regroup with the isti'adha: " + got);
  if (JSON.stringify(mj.regroup(r, sil)) !== JSON.stringify(r)) fails.push("munajjam regroup with the isti'adha: a second pass moved something");
}
// an entry after the first words (the isti'adha): a recording without them begins there; one with them still reads them
{
  const P = [2, 3, 4], pw = [0, 0, 1], { st, unitState } = tz.states(P, pw), entry = unitState[2] - 1, C = 5;
  const headOf = (seq) => { const v = new Float32Array(seq.length * C).fill(-20); seq.forEach((c, t) => { v[t * C + c] = 0; }); return { frames: seq.length, classes: C, values: v }; };
  const words = (h) => tz.spoken(tz.take(h, P, st, { start: 0, last: true, width: 1e9, back: 0, entries: [entry] }).visits, st, pw).words.map((w) => w.word).join(",");
  if (words(headOf([0, 4, 4, 0])) !== "1") fails.push("align entries: without the first words the path did not begin after them: " + words(headOf([0, 4, 4, 0])));
  if (words(headOf([0, 2, 3, 0, 4, 0])) !== "0,1") fails.push("align entries: with the first words read they were skipped: " + words(headOf([0, 2, 3, 0, 4, 0])));
}
// a later take goes back past the blank it begins from (al-Husary's teaching mushaf, al-Baqara 168: a cut just before a
// going back, the words after it squeezed, Ahmad, 11 Dec)
{
  const P = [2, 3, 4], pw = [0, 1, 2], { st, unitState } = tz.states(P, pw), C = 5, from = unitState[1] + 1;   // the blank after word 1
  const h = (() => { const seq = [0, 3, 3, 0, 4, 4, 0], v = new Float32Array(seq.length * C).fill(-20); seq.forEach((c, t) => { v[t * C + c] = 0; }); return { frames: seq.length, classes: C, values: v }; })();
  const got = tz.spoken(tz.take(h, P, st, { start: from, last: true, width: 1e9, back: 2 }).visits, st, pw).words.map((w) => w.word + (w.back ? "↺" : "")).join(",");
  if (got !== "1↺,2") fails.push("align: a later take could not go back past its start: " + got);
}
// reading and back_from on every word as the file is written (a question from Itqan's community, Ahmad, 11 Dec)
{
  const mj = require("../munajjam.js");
  const d = { ayahs: [{ ayah_number: 1, words: [W(1, 1, "a", 0, 1), W(1, 2, "b", 1, 2), W(1, 1, "a", 3, 4, true), W(1, 2, "b", 4, 5, true)] }, { ayah_number: 2, words: [W(2, 1, "c", 5, 6)] }],
    breath_groups: [{ words: [W(1, 1, "a", 0, 1), W(1, 2, "b", 1, 2)] }, { words: [W(1, 1, "a", 3, 4, true), W(1, 2, "b", 4, 5, true), W(2, 1, "c", 5, 6)] }] };
  const r = mj.readings(d), ws = r.ayahs[0].words.concat(r.ayahs[1].words);
  const got = ws.map((w) => w.word + w.reading + (w.back_from ? "<" + w.back_from.word : "")).join(" "), g = r.breath_groups[1].words[0];
  if (got !== "a1 b1 a2<b b2 c1") fails.push("munajjam readings: " + got);
  if (g.reading !== 2 || !g.back_from || g.back_from.word !== "b") fails.push("munajjam readings: the sentence's copy of the word was not marked");
  if (d.ayahs[0].words[2].reading != null) fails.push("munajjam readings: changed the doc it was given");
}
// a reading of a word the reciter did not say there is taken away (dropWord, Ahmad, az-Zumar 50): «ما» timed before the stop
// on «عنهم»; «عنهم» takes its time, the «ما» read after going back becomes the first, and the stop is on «عنهم». A word read
// once, or one of the opening letters, is never taken away.
{
  const mj = require("../munajjam.js");
  const V = (i, w, s, e, rep) => ({ ayah_number: 50, word_index: i, word: w, start: s, end: e, is_repetition: !!rep });
  const d = { surah_number: 39, ayahs: [{ ayah_number: 50, start: 0, end: 9, words: [V(6, "فما", 0, 1), V(7, "أغنى", 1, 2), V(8, "عنهم", 2, 2.98), V(9, "ما", 2.98, 3),
    V(6, "فما", 5, 6, 1), V(7, "أغنى", 6, 7, 1), V(8, "عنهم", 7, 7.5, 1), V(9, "ما", 7.5, 8, 1), V(10, "كانوا", 8, 9)] }],
    breath_groups: [{ start_time: 0, end_time: 3, is_repetition: false }, { start_time: 5, end_time: 9, is_repetition: true }] };
  const r = mj.dropWord(d, { ayah_number: 50, word_index: 9, start: 2.98 });
  const got = r.doc && r.doc.ayahs[0].words.map((w) => (w.is_repetition ? "R" : "") + w.word + w.start + "-" + w.end).join(" ");
  if (got !== "فما0-1 أغنى1-2 عنهم2-3 Rفما5-6 Rأغنى6-7 Rعنهم7-7.5 ما7.5-8 كانوا8-9") fails.push("munajjam dropWord: " + got);
  const T = r.doc && mj.toTiers(r.doc); if (T) T.groups = mj.toTiers(d).groups;
  const f = T && mj.fromTiers(r.doc, T, 9, null), g0 = f && f.breath_groups[0];
  if (!g0 || g0.words.map((w) => w.word).join(" ") !== "فما أغنى عنهم" || !f.breath_groups[1].is_repetition) fails.push("munajjam dropWord sentences: " + JSON.stringify(g0 && g0.words.map((w) => w.word)));
  if (!f || mj.readings(f).breath_groups[1].words[0].back_from.word !== "عنهم") fails.push("munajjam dropWord: the going back is not from «عنهم»");
  if (!r.doc || r.doc.words_dropped.length !== 1 || d.ayahs[0].words.length !== 9) fails.push("munajjam dropWord: not recorded, or changed the doc it was given");
  if (mj.dropWord(d, { ayah_number: 50, word_index: 10, start: 8 }).doc) fails.push("munajjam dropWord took away a word read only once");
  const h = f && mj.handSpans(d, f); if (!h || !h.length) fails.push("munajjam dropWord: not kept as a change by hand");
  // a sentence of the taken word alone goes with it (al-Anfal 34: «وَمَا» alone in a sentence of 0.02 s)
  const one = JSON.parse(JSON.stringify(d)); one.breath_groups = [{ start_time: 0, end_time: 2.98, is_repetition: false }, { start_time: 2.98, end_time: 3, is_repetition: false }, { start_time: 5, end_time: 9, is_repetition: true }];
  const r1 = mj.dropWord(one, { ayah_number: 50, word_index: 9, start: 2.98 }), f1 = r1.doc && mj.fromTiers(r1.doc, mj.toTiers(r1.doc), 9, null);
  if (!f1 || f1.breath_groups.length !== 2 || f1.breath_groups.some((g) => !g.words.length)) fails.push("munajjam dropWord left an empty sentence: " + JSON.stringify(f1 && f1.breath_groups.map((g) => g.text)));
  const L = { surah_number: 2, ayahs: [{ ayah_number: 1, start: 0, end: 2, words: [V(1, "الم", 0, 1), V(1, "الم", 1, 2, 1)].map((w) => Object.assign(w, { ayah_number: 1 })) }], breath_groups: [] };
  if (mj.dropWord(L, { ayah_number: 1, word_index: 1, start: 1 }).doc) fails.push("munajjam dropWord took away an opening letter");
}
// the stops the timing head is asked about (stopPlaces): a sentence followed by a going back that reads its last word again
{
  const mj = require("../munajjam.js");
  const V = (i, w, s, e, rep) => ({ ayah_number: 50, word_index: i, word: w, start: s, end: e, is_repetition: !!rep });
  const d = { surah_number: 39, ayahs: [{ ayah_number: 50, start: 0, end: 9, words: [V(6, "فما", 0, 1), V(7, "أغنى", 1, 2), V(8, "عنهم", 2, 2.98), V(9, "ما", 2.98, 3),
    V(6, "فما", 5, 6, 1), V(7, "أغنى", 6, 7, 1), V(8, "عنهم", 7, 7.5, 1), V(9, "ما", 7.5, 8, 1), V(10, "كانوا", 8, 9)] }],
    breath_groups: [{ start_time: 0, end_time: 3.4, is_repetition: false }, { start_time: 4.6, end_time: 9, is_repetition: true }] };
  const pl = mj.stopPlaces(d);
  if (pl.length !== 1 || pl[0].X.word !== "ما" || pl[0].P.word !== "عنهم" || pl[0].end !== 3.4) fails.push("munajjam stopPlaces: " + JSON.stringify(pl.map((x) => [x.P.word, x.X.word, x.end])));
  const nb = JSON.parse(JSON.stringify(d)); nb.breath_groups[1].is_repetition = false;
  if (mj.stopPlaces(nb).length) fails.push("munajjam stopPlaces: a stop with no going back after it");
  const hd = Object.assign({}, d, { hand_spans: [[2.5, 3.2]] });
  if (mj.stopPlaces(hd).length) fails.push("munajjam stopPlaces: a place changed by hand");
  const r = mj.dropWord(d, { ayah_number: 50, word_index: 9, start: 2.98 }, "model");
  if (!r.doc || r.doc.words_dropped[0].by !== "model" || /manual/.test(r.doc.method || "")) fails.push("munajjam dropWord by the model: marked as by hand");
}
// A quiet between two words inside an ayah, as long as the reader's own hold of a doubled plosive, is that letter's, not a
// stop (Muhammad al-Zubaidi's Al 'Imran 72, «وَقَالَت | طَّائِفَةٌ», 0.33 s; Ahmad, 21 Dec); where a vowel ends one word and
// one consonant begins the next there is no letter to hold, and the same quiet stays a stop (al-Jadouri: «الدُّنْيَا | فَعِندَ»).
{
  const mj = require("../munajjam.js");
  const held = [["وَقَالَت", "طَّائِفَةٌ"], ["كَسَبَتْ", "وَهُمْ"], ["وَلَوِ", "افْتَدَىٰ"], ["فِي", "الدُّنْيَا"], ["وَابْعَثْ", "فِيهِمْ"], ["قَد", "تَّبَيَّنَ"]];
  const open = [["الدُّنْيَا", "فَعِندَ"], ["بِهِنَّ", "فَإِن"], ["سَبِيلٌ", "وَيَقُولُونَ"], ["جُنُوبِهِمْ", "وَيَتَفَكَّرُونَ"]];
  held.concat(open).forEach(([a, b], i) => { if (mj.heldMeeting({ word: a }, { word: b }) !== i < held.length) fails.push("munajjam heldMeeting: " + a + " | " + b); });
  // 10 ms levels: voice, then 0.33 s of silence, then voice; and a word holding a doubled ت with 0.35 s of silence inside it
  const L = new Float32Array(1200).fill(-15), q = (a, b) => { for (let i = a; i < b; i++) L[i] = -70; };
  q(0, 20); q(1180, 1200); q(320, 353); q(620, 655); q(900, 960);
  const W = (a, i, w, s, e) => ({ word: w, start: s, end: e, ayah_number: a, word_index: i, is_repetition: false, confidence: null });
  const ws = [W(1, 1, "فَاتَّقُوا", 6.1, 7.2), W(1, 2, "وَقَالَت", 2.2, 3.2), W(1, 3, "طَّائِفَةٌ", 3.53, 5.5), W(1, 4, "يَعْلَمُونَ", 7.6, 9.0), W(2, 1, "قُلْ", 9.6, 11.5)];
  ws.sort((x, y) => x.start - y.start);
  const doc = { surah_number: 3, min_pause: 0.3, audio_duration: 12, recording: "dry", ayahs: [{ ayah_number: 1, words: ws.slice(0, 4) }, { ayah_number: 2, words: ws.slice(4) }], breath_groups: [] };
  const sil = mj.silences(L), hold = mj.holdOf(doc, sil), out = mj.regroup(doc, sil);
  const starts = out.breath_groups.map((g) => g.words[0].word);
  if (hold !== 0.35 || out.held_letter_quiet !== 0.35 || starts.includes("طَّائِفَةٌ") || !starts.includes("قُلْ")) fails.push("munajjam holdOf: " + hold + " " + starts.join(" / "));
  // a cut moved by hand stays where it was put, in its gap only; one whose gap is gone goes
  const items = [{ start: 1, end: 2 }, { start: 3, end: 4 }, { start: 5, end: 6 }];
  mj.cutSeq(items, 7, "dry", 0.2, null, [2.2, 4.5]);
  if (items[0].cut_end !== 2.2 || items[1].cut_start !== 2.2 || items[2].cut_start !== 4.5) fails.push("munajjam cutSeq hand: " + JSON.stringify(items));
  const cd = mj.cuts({ ayahs: [{ start: 1, end: 2 }, { start: 3, end: 4 }], breath_groups: [], audio_duration: 5, hand_cuts: [2.7, 3.5] }, null);
  if (cd.ayahs[0].cut_end !== 2.7 || JSON.stringify(cd.hand_cuts) !== "[2.7]") fails.push("munajjam cuts hand: " + JSON.stringify(cd));
}
// where a going back may begin (silences.backAt): a burst of 10 ms of the hiss does not end a stop, a stop the stretch begins
// inside is whole, a sound of 30 ms does end one; and words squeezed into a moment are found (Muhammad al-Zubaidi's al-Baqara
// 249-252, the edited recording, Ahmad, 27 Dec)
{
  const mj = require("../munajjam.js"), L = new Float32Array(3000).fill(-10), q = (a, b) => { for (let i = a; i < b; i++) L[i] = -40; };
  q(0, 20); q(500, 512); q(513, 538); q(1000, 1080); q(2000, 2018); q(2021, 2040); q(2900, 3000);
  const sil = mj.silences(L), up = (t0, n) => { const f = sil.backAt(t0, n, 0.3), o = []; f.forEach((v, i) => { if (v && !f[i - 1]) o.push(i); if (v && !f[i + 1]) o.push(i); }); return o.join(); };
  if (up(4, 100) !== "50,73") fails.push("munajjam backAt burst: " + up(4, 100));
  if (up(10.73, 100) !== "0,8") fails.push("munajjam backAt at a take's start: " + up(10.73, 100));
  if (up(19, 100) !== "") fails.push("munajjam backAt two short quiets: " + up(19, 100));
  const ws = Array.from({ length: 30 }, (_, i) => ({ word: "قَالُوا", ayah_number: 1, word_index: i + 1 })); let t = 0;
  ws.forEach((w, i) => { w.start = t; t += i >= 10 && i < 17 ? 0.1 : 1; w.end = t; });
  const S = mj.squeezed({ ayahs: [{ ayah_number: 1, words: ws }] });
  if (S.length !== 1 || S[0].word_index !== 10 || S[0].words !== 9) fails.push("munajjam squeezed: " + JSON.stringify(S));
}
// A WAV written as RF64 (al-Baqara at 48 kHz from a recorder, 2.5 GB: Zafar al-Qulaib, Hasan al-Daghriri, Majid al-Zamil;
// Ahmad) is read piece by piece as a RIFF one is: its data size from the ds64 chunk, not the 0xFFFFFFFF of its data chunk, so
// a chunk after the samples is not taken for sound. The same samples as a RIFF of them, and its length from its header.
const wavs = (async () => {
  const au = require("../audio.js"), n = 4000, S = Int16Array.from({ length: n }, (_, i) => Math.round(Math.sin(i / 7) * 12000));
  const fmt = Buffer.alloc(24); fmt.write("fmt ", 0); fmt.writeUInt32LE(16, 4); fmt.writeUInt16LE(1, 8); fmt.writeUInt16LE(1, 10); fmt.writeUInt32LE(16000, 12); fmt.writeUInt32LE(32000, 16); fmt.writeUInt16LE(2, 20); fmt.writeUInt16LE(16, 22);
  const pcm = Buffer.from(S.buffer), tail = Buffer.alloc(8 + 40, 0x7f); tail.write("LIST", 0); tail.writeUInt32LE(40, 4);   // loud bytes after the samples
  const data = (size) => { const b = Buffer.alloc(8); b.write("data", 0); b.writeUInt32LE(size, 4); return b; };
  const riff = (body, id) => { const b = Buffer.alloc(12); b.write(id, 0); b.writeUInt32LE(id === "RIFF" ? 4 + body.length : 0xffffffff, 4); b.write("WAVE", 8); return Buffer.concat([b, body]); };
  const ds = Buffer.alloc(36); ds.write("ds64", 0); ds.writeUInt32LE(28, 4); ds.writeUInt32LE(pcm.length, 16); ds.writeUInt32LE(n, 24);   // riff size, data size, sample count (low words)
  const files = { RIFF: riff(Buffer.concat([fmt, data(pcm.length), pcm, tail]), "RIFF"), RF64: riff(Buffer.concat([ds, fmt, data(0xffffffff), pcm, tail]), "RF64") };
  const got = {};
  for (const [k, b] of Object.entries(files)) {
    const f = Object.assign(new Blob([b]), { name: k + ".wav" }), a = await au.openAudio(f), x = await a.read(0, n + 100);
    got[k] = { secs: await au.wavSeconds(f), length: a.length, same: x.length === n && x.every((v, i) => Math.abs(v - S[i] / 32768) < 1e-6) };
  }
  if (JSON.stringify(got.RF64) !== JSON.stringify({ secs: 0.25, length: n, same: true }) || JSON.stringify(got.RIFF) !== JSON.stringify(got.RF64)) fails.push("audio RF64: " + JSON.stringify(got));
})().catch((e) => fails.push("audio RF64: " + e.message));
wavs.then(() => {
  console.log(`tazmin: ${checked} cases with the engine's spans; ${correct} correct recitations, none going back` + (fails.length ? ` — ${fails.length} failures` : ""));
  fails.slice(0, 20).forEach((x) => console.log("  " + x));
  if (!checked || fails.length) process.exit(1);
});
