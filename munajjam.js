/* The timing file in the shape Munajjam writes (format_version 2, Marqoom Terminology v0.1 + Audio Data v0.1, as in its
   files of December 2026), and the three tiers the review screen edits: the ayat, the breath groups (sentences) and the
   words, each kept apart. Times in the file are seconds from the start of the audio file, to the millisecond.
   Words are the spoken segments in time order: a word read again is listed again, with is_repetition, and a
   sentence that begins by going back says so (is_repetition), where it begins (starts_at) and which words it repeats.
   Two times for each ayah, sentence and the basmala: start and end are the sound itself (for following the reading and
   highlighting words); cut_start and cut_end are where to cut the audio so a clip sounds natural (Ahmad, 9 Dec 2026). A dry
   recording ("recording": "dry") is cut in the middle of the silence between two items; one with reverb or effects
   ("reverb") is cut cut_lead seconds before the next sound begins, so the echo stays with the item before. */
(function (root) {
  "use strict";
  const s3 = (ms) => (ms == null ? null : Math.round(ms) / 1000);
  const WORD_SEGMENTATION = "Spoken words in chronological order, one entry per Quran word each time it is read: a word read again is listed again with is_repetition true, and every entry has reading, which time this word is read (1 the first). The first word of a going back has back_from, the word read just before it (where the reader went back from). word_index is the word's position in its ayah in the printed mushaf. A separate basmalah is stored in basmala. In Al-Fatihah it is ayah 1. Timings: the selected model's reference units aligned on the model's timing head (Rased, https://github.com/ashamsITQAN/rased). The model and its reference are Hafs an Asim: riwayah says the reading the words were aligned as, not one detected in the audio.";

  /* cutSeq(items, dur, mode, lead): sets cut_start and cut_end (seconds) on items { start, end } in time order. Before the
     first item the silence runs from the file's start, after the last to the file's end (all of it with reverb). Two items
     that touch or overlap (no silence between them) are cut where the second begins. */
  /* silences(levels): where a recording is quiet, from its sound alone. levels: the loudest sample of every 10 ms, in dB.
     Quiet is below its own silence level plus a quarter of the way to its speech level (the 2nd and the 90th percentile of
     its 10 ms, digital silence aside). The model's word times leave a held ghunna or madd outside the words (اللَّهِ, لَّن يَحُور,
     حِسَابًا يَسِيرًا), so a gap between two words is not a pause by itself: it is one when the sound in it goes quiet. Measured on
     al-Husary's al-Inshiqaq and al-Minshawi's al-Mulk, Ya-Sin and al-Ikhlas: of 105 gaps of no stop (inside an ayah, no stop
     mark), none had 10 ms of quiet; every stop (an ayah's end, a stop mark, Munajjam's corrected file) had at least 160 ms.
     Badr al-Turki's al-Anfal: the model often carries a word 0.2 s into the silence after it, so a stop at an ayah's end can
     leave a gap under min_pause; the silence is measured on into the words' edges. */
  const QUIET_PART = 0.25, QUIET_MIN = 0.1, TOUCH = 0.1, EDGES = "sound at stops, 5";   // EDGES: the rule's name in the file (a new rule, a new name)
  /* The levels are taken between the recording's first sound and its last: the quiet before and after it is the file's, not
     the recitation's (Mustafa Ismail's al-Fatiha, a studio recording, Ahmad, 17 Dec: «جعل السورة كلها جملة واحدة»: 1.0 s of
     near digital silence before the isti'adha, -80 to -88 dB, was over 2% of a file of 46 s, so the silence level was -80.7 and
     the line -61.4 dB, while its stops between the ayat sit at -54 to -41: not one was found). A sound: 30 ms or more over the
     middle level of the file */
  function recitation(levels) {
    const all = Array.from(levels), so = all.filter((v) => v > -90).sort((a, b) => a - b);
    if (so.length < 100) return so;
    const mid = so[Math.floor(0.5 * (so.length - 1))], loud = (i) => levels[i] >= mid && levels[i + 1] >= mid && levels[i + 2] >= mid;
    let a = 0, b = all.length - 3;
    while (a <= b && !loud(a)) a += 1;
    while (b >= a && !loud(b)) b -= 1;
    const inner = all.slice(a, b + 3).filter((v) => v > -90).sort((x, y) => x - y);
    return inner.length >= 100 ? inner : so;
  }
  function silences(levels) {
    const so = recitation(levels);
    if (so.length < 100) return null;
    const at = (q) => so[Math.floor(q * (so.length - 1))], floor = at(0.02), speech = at(0.9), line = floor + QUIET_PART * (speech - floor);
    // where a sound begins or ends: half as far from the silence, and above the recording's own hiss (Yahfadh al-Shinqiti's
    // al-Baqara, Ahmad, 13 Dec: «لا يقف عند حد الصوت الحقيقي عند بدء الجملة»: the hiss in its silences, -30 dB, came up to
    // -27.6 in a tenth of its moments, over the half way of -29.8, so the silence under it broke into pieces of 10-20 ms and a
    // sentence began where the hiss dipped, in 66 of 823 up to 0.66 s before the voice). Of a clean recording the hiss is far
    // under the half way, which stays
    const hush = so.filter((v) => v < line);
    const edge = Math.max(floor + (QUIET_PART / 2) * (speech - floor), hush.length ? hush[Math.floor(0.9 * (hush.length - 1))] : -Infinity);
    // the stretches under a level from frame A to B, 30 ms or longer (a dip of 10-20 ms inside the voice is not silence)
    // a sound: 30 ms or longer over the line; a burst of 10-20 ms of the hiss in a silence is not one (Yahfadh's al-Baqara
    // 264: -26.8 dB for 20 ms, 0.28 s before «وَاللَّهُ», and the sentence began there). up: from frame i on; down: up to i
    const up = (i, H) => { for (let j = i; j < Math.min(H, i + 3); j++) if (levels[j] < line) return false; return true; };
    const down = (i, L) => { for (let j = i; j > Math.max(L - 1, i - 3); j--) if (levels[j] < line) return false; return true; };
    const runs = (A, B, lim) => { const out = []; let x = -1; for (let i = A; i <= B; i++) { const q = i < B && levels[i] < lim; if (q && x < 0) x = i; if (!q && x >= 0) { if (i - x >= 3) out.push([x, i]); x = -1; } } return out; };
    return {
      floor, speech, line, edge,
      // the quiet stretches between a and b seconds, each [start, end] in seconds, min seconds or longer
      quiet(a, b, min) { return runs(Math.max(0, Math.floor(a * 100)), Math.min(levels.length, Math.ceil(b * 100)), line).filter(([x, y]) => (y - x) / 100 >= min - 1e-9).map(([x, y]) => [x / 100, y / 100]); },
      // at a stop between a and b: [where the sound before it ends, where the sound after it begins], the soft rise and fall
      // of the voice counted as sound (an-Nisa, Badr al-Turki: the start of يَا أَيُّهَا found so fell on Ahmad's own marks, 0-20 ms)
      edges(a, b, lo, hi) {
        const h = this.hull(a, b, lo, hi); if (!h) return null;
        // the silence runs from the first moment under the edge to the last (a breath taken inside it stays in it: al-Mulk 2)
        const h0 = Math.round(h[0] * 100), h1 = Math.round(h[1] * 100); let e = -1, s = -1;
        runs(h0, h1, edge).forEach(([x, y]) => { if (e < 0) e = x; s = y; });
        // a breath too short to fall under the edge (al-Minshawi, Ya-Sin 6): the quiet itself, marked soft (the words' edges are
        // then left as they are, so a second pass finds the same stop)
        if (e < 0 || s - e < 3) return Object.assign([h[0], h[1]], { soft: true });
        return [e / 100, s / 100];
      },
      // all the quiet of the gap a-b, from its first quiet moment to its last, carried on through quiet into the words on either
      // side (no further than lo and hi); with none in the gap, the quiet found by around
      hull(a, b, lo, hi) {
        let i0 = -1, i1 = -1;
        if (b > a) runs(Math.max(0, Math.ceil(a * 100 - 1e-6)), Math.min(levels.length, Math.floor(b * 100 + 1e-6)), line).forEach(([x, y]) => { if (i0 < 0) i0 = x; i1 = y; });
        if (i0 < 0) return this.around(a, b, lo, hi);
        const L = Math.max(0, Math.ceil((lo == null ? a : lo) * 100 - 1e-6)), H = Math.min(levels.length, Math.floor((hi == null ? b : hi) * 100 + 1e-6));
        while (i0 - 1 >= L && !down(i0 - 1, L)) i0 -= 1;
        while (i1 < H && !up(i1, H)) i1 += 1;
        return [i0 / 100, i1 / 100];
      },
      longest(a, b) {   // the longest quiet stretch between a and b seconds: [start, end] in seconds, or null
        let best = null, s = -1; const i0 = Math.max(0, Math.ceil(a * 100 - 1e-6)), i1 = Math.min(levels.length, Math.floor(b * 100 + 1e-6));
        for (let i = i0; i <= i1; i++) {
          const q = i < i1 && levels[i] < line;
          if (q && s < 0) s = i;
          if (!q && s >= 0) { if (!best || i - s > best[1] - best[0]) best = [s, i]; s = -1; }
        }
        return best ? [best[0] / 100, best[1] / 100] : null;
      },
      // the quiet stretch of the gap a-b, carried on through quiet into the words on either side (no further than lo and hi):
      // the model's times often end a word, or begin one, inside the silence around it
      // when the gap holds no quiet (or there is no gap: the model can end one word and begin the next inside the silence, an-Nisa
      // 73-74), the quiet is looked for from the middle of the word before to the middle of the word after
      around(a, b, lo, hi) {
        let q = b > a ? this.longest(a, b) : null;
        // a dip of 10-20 ms in the gap is not silence (as in runs): it hid the quiet just before it (an-Nisa 168-169, Badr: 20 ms
        // in a gap of 80 ms, and 0.68 s of silence at the ayah's end inside طَرِيقًا; the gap closed, the stop was found)
        if (q && q[1] - q[0] < 0.03 - 1e-9) q = null;
        if (!q && lo != null && hi != null) q = this.longest(a - (a - lo) / 2, b + (hi - b) / 2);
        if (!q) return null;
        let s0 = Math.round(q[0] * 100), s1 = Math.round(q[1] * 100); const L = Math.max(0, Math.ceil((lo == null ? a : lo) * 100 - 1e-6)), H = Math.min(levels.length, Math.floor((hi == null ? b : hi) * 100 + 1e-6));
        while (s0 - 1 >= L && !down(s0 - 1, L)) s0 -= 1;
        while (s1 < H && !up(s1, H)) s1 += 1;
        // a quiet away from the meeting of the two words is not a stop between them: the reciter stopped inside the word's
        // time and began again, a going back the model did not follow (at-Tawba 4: أَحَدًا, then a stop, then «وَلَمْ يُظَاهِرُوا…»
        // again, all of it given to أَحَدًا; taken for a stop before it, it gave the first أَحَدًا to عَلَيْكُمْ)
        if (s0 / 100 > b + TOUCH || s1 / 100 < a - TOUCH) return null;
        return [s0 / 100, s1 / 100];
      },
      // a pause: the sound goes quiet in the gap, the gap or that silence lasting min at least
      // (a silence of min or more inside a word's time is a stop the model's times hid: fluent recitation has none)
      // held: inside an ayah with no stop mark, the longest quiet this reader holds for a stopped letter (holdOf): a quiet no
      // longer than that is the letter's, not a stop, however long the gap the model left around it
      pause(a, b, min, lo, hi, held) {
        const q = b >= a && this.around(a, b, lo, hi); if (!q) return false;
        const len = q[1] - q[0], inGap = q[0] <= b + 1e-9 && q[1] >= a - 1e-9;
        if (held && len <= held + 1e-9) return false;
        return len >= QUIET_MIN - 1e-9 && ((inGap && b - a >= min - 1e-9) || len >= min - 1e-9);
      },
    };
  }
  /* cutSeq: dry, the cut in the middle of the quiet between two items (of the gap, when the sound never goes quiet in it).
     hand: cuts the reviewer moved (hand_cuts, seconds; Ahmad, 21 Dec: «أريد أن تكون علامة القص يمكن الإمساك بها وتحريكها»):
     one that lies in the gap between two items (from the end of the sound of one to the start of the next, or before the first
     and after the last) is the cut there. used, a Set, gets the ones that found their gap. */
  function cutSeq(items, dur, mode, lead, sil, hand, used) {
    const own = (lo, hi) => { const t = (hand || []).find((x) => x >= lo - 1e-3 && x <= hi + 1e-3 && hi > lo); if (t != null && used) used.add(t); return t; };
    const r = (x) => Math.round(x * 1000) / 1000;
    items.forEach((it, i) => {
      const prevEnd = i ? items[i - 1].end : 0, gap = it.start - prevEnd;
      let q = gap >= 0 && mode !== "reverb" && sil ? sil.edges(prevEnd, it.start, i ? items[i - 1].start : 0, it.end) : null;
      if (q && (q[0] > it.start + 0.005 || q[1] < prevEnd - 0.005)) q = null;   // a silence at the meeting of the two, not one inside either
      const h = own(prevEnd, it.start);
      const b = h != null ? h : q ? Math.max(prevEnd, Math.min(it.start, (q[0] + q[1]) / 2)) : gap <= 0 ? it.start : mode === "reverb" ? Math.max(prevEnd, it.start - lead) : prevEnd + gap / 2;   // the middle of the silence, wherever the marks are
      it.cut_start = r(Math.max(0, b));
      if (i) items[i - 1].cut_end = r(gap <= 0 && !q ? Math.max(items[i - 1].end, it.start) : b);
    });
    const last = items[items.length - 1];
    const h = last && dur != null ? own(last.end, dur) : null;
    if (last) last.cut_end = r(h != null ? h : dur == null || dur < last.end ? last.end : mode === "reverb" ? dur : last.end + (dur - last.end) / 2);
    return items;
  }
  /* cuts(doc): the cut times of the basmala, the ayat (in time order) and the sentences, from their sound times. */
  function cuts(doc, sil) {
    const mode = doc.recording === "reverb" ? "reverb" : "dry", lead = doc.cut_lead == null ? 0.2 : doc.cut_lead, dur = doc.tail_start ?? doc.audio_duration;
    const ok = (x) => x && x.start != null && x.end != null, bas = (ok(doc.istiadha) ? [doc.istiadha] : []).concat(ok(doc.basmala) ? [doc.basmala] : []);
    const hand = doc.hand_cuts || [], used = new Set();
    cutSeq(bas.concat(doc.ayahs.filter(ok)).sort((a, b) => a.start - b.start), dur, mode, lead, sil, hand, used);
    const gs = (doc.breath_groups || []).filter((g) => g.start_time != null).map((g) => ({ g, start: g.start_time, end: g.end_time }));
    cutSeq(bas.map((b) => ({ start: b.start, end: b.end })).concat(gs), dur, mode, lead, sil, hand, used);
    gs.forEach((x) => { x.g.cut_start = x.cut_start; x.g.cut_end = x.cut_end; });
    // a cut moved by hand whose gap is gone (the two sentences made one, a word's edge moved over it) goes with it
    if (doc.hand_cuts) { doc.hand_cuts = hand.filter((t) => used.has(t)).sort((a, b) => a - b); if (!doc.hand_cuts.length) delete doc.hand_cuts; }
    return doc;
  }

  /* build({ surah, surahName, reciter, reciterCode, audioFile, sha256, spoken, pauseMs, notTimed, durationMs, recording, leadMs })
     spoken: [{ id, ayah, index, text, start, end (ms), back }] in time order (ayah 0 is the basmala); back: the reading went
     back to begin this word. notTimed: words the alignment did not reach. */
  function build(o) {
    const seen = new Set(), sp = o.spoken.map((w) => { const r = Object.assign({}, w, { rep: seen.has(w.id) }); seen.add(w.id); return r; });
    const wordOf = (w) => ({ word: w.text, start: s3(w.start), end: s3(w.end), ayah_number: w.ayah, confidence: null, word_index: w.index, is_repetition: w.rep });
    const real = sp.filter((w) => w.ayah > 0), bas = sp.filter((w) => w.ayah === 0), ist = sp.filter((w) => w.ayah < 0);
    const byAyah = new Map();
    real.forEach((w) => { if (!byAyah.has(w.ayah)) byAyah.set(w.ayah, []); byAyah.get(w.ayah).push(w); });
    const ayahs = [...byAyah.keys()].sort((a, b) => a - b).map((n) => {
      const ws = byAyah.get(n), firstRead = ws.filter((w) => !w.rep);
      return { ayah_number: n, start: s3(Math.min(...ws.map((w) => w.start))), end: s3(Math.max(...ws.map((w) => w.end))),
        text: firstRead.map((w) => w.text).join(" "), similarity: null, words: ws.map(wordOf) };
    });
    // sentences: a new one after every pause of at least pauseMs (where the sound goes quiet, when its levels are given), and
    // wherever the reading went back
    const sil = o.levels ? silences(o.levels) : null;
    const pause = (p, w) => (sil ? sil.pause(p.end / 1000, w.start / 1000, o.pauseMs / 1000, p.start / 1000, w.end / 1000) : w.start - p.end >= o.pauseMs);
    const groups = []; let g = null, prev = null;
    real.forEach((w) => { if (!g || w.back || pause(prev, w)) groups.push((g = [])); g.push(w); prev = w; });
    const ref = (w) => ({ ayah_number: w.ayah, word_index: w.index, word: w.text });
    const doc = cuts({
      riwayah: "hafs_an_asim", ayah_numbering_system: "kufi", time_unit: "second", time_origin: "start_of_audio_file",
      ...(o.tailStart != null ? { tail_start: o.tailStart } : {}),
      ...(o.pattern ? { pattern: o.pattern } : {}),
      made_by: "tazmin", method: "tool", word_segmentation: WORD_SEGMENTATION, format_version: 2,
      surah_number: o.surah, audio_sha256: o.sha256 || null, audio_file: o.audioFile, reciter_code: o.reciterCode || null,
      audio_duration: s3(o.durationMs), recording: o.recording === "reverb" ? "reverb" : "dry", cut_lead: s3(o.leadMs == null ? 200 : o.leadMs),
      total_ayahs: ayahs.length, total_breath_groups: groups.length,
      ayahs,
      breath_groups: groups.map((ws, i) => ({ group_index: i + 1, start_time: s3(ws[0].start), end_time: s3(ws[ws.length - 1].end), duration: s3(ws[ws.length - 1].end - ws[0].start),
        text: ws.map((w) => w.text).join(" "), similarity: null, words: ws.map(wordOf), ayah_numbers: [...new Set(ws.map((w) => w.ayah))],
        is_repetition: !!ws[0].back, starts_at: ref(ws[0]), repeated_words: ws.filter((w) => w.rep).map(ref) })),
      surah_name: o.surahName, reciter: o.reciter,
      // the isti'adha before the basmala, when the recording has it (ayah_number -1 on its words); null when it has none
      istiadha: ist.length ? { start: s3(ist[0].start), end: s3(ist[ist.length - 1].end), words: ist.map(wordOf) } : null,
      basmala: bas.length ? { start: s3(bas[0].start), end: s3(bas[bas.length - 1].end), words: bas.map(wordOf) } : null,
      total_repetitions: groups.filter((ws) => ws[0].back).length,
      not_timed: (o.notTimed || []).map(ref),
      min_pause: s3(o.pauseMs),
      pause_by: sil ? "sound" : "gap",
    }, sil);
    return sil ? regroup(doc, sil) : doc;
  }

  /* toTiers(doc): the three tiers of any format_version 2 file (Munajjam's own too), times in seconds, each in time order. */
  function toTiers(doc) {
    const ok = (x) => x.start != null && x.end != null;
    const ayahs = doc.ayahs.filter(ok).map((a) => ({ start: a.start, end: a.end, label: String(a.ayah_number), ayah: a.ayah_number }));
    if (doc.basmala && doc.basmala.start != null) ayahs.unshift({ start: doc.basmala.start, end: doc.basmala.end, label: "بسملة", ayah: 0 });
    if (doc.istiadha && doc.istiadha.start != null) ayahs.unshift({ start: doc.istiadha.start, end: doc.istiadha.end, label: "استعاذة", ayah: -1 });
    const groups = (doc.breath_groups || []).filter((g) => g.start_time != null).map((g) => ({ start: g.start_time, end: g.end_time, label: g.text, ayahs: g.ayah_numbers, rep: !!g.is_repetition, at: g.starts_at || null }));
    const words = [];
    if (doc.istiadha && doc.istiadha.words) doc.istiadha.words.filter(ok).forEach((w) => words.push({ start: w.start, end: w.end, label: w.word, ayah: -1, index: w.word_index, rep: !!w.is_repetition }));
    if (doc.basmala && doc.basmala.words) doc.basmala.words.filter(ok).forEach((w) => words.push({ start: w.start, end: w.end, label: w.word, ayah: 0, index: w.word_index, rep: !!w.is_repetition }));
    doc.ayahs.forEach((a) => a.words.filter(ok).forEach((w) => words.push({ start: w.start, end: w.end, label: w.word, ayah: a.ayah_number, index: w.word_index, rep: !!w.is_repetition })));
    const byStart = (x, y) => x.start - y.start;
    return { ayahs: ayahs.sort(byStart), groups: groups.sort(byStart), words: words.sort(byStart), cuts: (doc.hand_cuts || []).slice() };
  }

  /* detectRecording(levels): estimate whether the audio is dry/raw or has room reverb by measuring post-speech decay slopes (dB/s). */
  function detectRecording(levels) {
    const sil = silences(levels);
    if (!sil || !levels || levels.length < 30) return { mode: "dry", decayDbPerSec: null, samples: 0 };
    const high = sil.speech - 8, low = sil.line, slopes = [];
    for (let i = 1; i < levels.length - 12; i++) {
      if (levels[i - 1] < high || levels[i] >= levels[i - 1]) continue;
      let j = i;
      const limit = Math.min(levels.length - 1, i + 200);
      while (j < limit && levels[j] >= low) j++;
      if (j === i || levels[j] >= low) continue;
      let quiet = true;
      const endQ = Math.min(levels.length, j + 10);
      if (endQ - j < 10) continue;
      for (let q = j; q < endQ; q++) if (levels[q] >= low) { quiet = false; break; }
      if (!quiet) continue;
      const dt = (j - i) * 0.01;
      if (dt > 0) slopes.push((levels[i - 1] - levels[j]) / dt);
      i = j + 10;
    }
    if (slopes.length < 3) return { mode: "dry", decayDbPerSec: null, samples: slopes.length };
    slopes.sort((a, b) => a - b);
    const mid = slopes.length >> 1;
    const med = slopes.length % 2 ? slopes[mid] : (slopes[mid - 1] + slopes[mid]) / 2;
    return { mode: med < 40 ? "reverb" : "dry", decayDbPerSec: Math.round(med * 10) / 10, samples: slopes.length };
  }

  // These are playback ranges only. Never replace the editable tiers or exported cuts.
  function reviewIndex(T, surah) {
    const byAyah = new Map(), passes = [], opening = [], repeats = [];
    let part, prev;
    T.words.forEach((w, i) => {
      if (!byAyah.has(w.ayah)) byAyah.set(w.ayah, []);
      if (!w.rep) byAyah.get(w.ayah).push(w);
      if (!prev || prev.ayah !== w.ayah || prev.rep !== w.rep || w.index < prev.index || (w.rep && w.index === prev.index)) {
        part = { ayah: w.ayah, start: w.start, i, rep: w.rep, words: [] };
        if (w.ayah > 0) passes.push(part);
        if (w.rep && w.ayah > 0) repeats.push(part);
        if (w.ayah <= 0 || (surah === 1 && w.ayah === 1)) opening.push(part);
      }
      part.words.push(w);
      part.end = w.end;
      prev = w;
    });
    const repeated = new Set();
    for (const part of repeats) {
      const orig = byAyah.get(part.ayah);
      const full = part.words.length === orig.length && part.words.every((w, i) => w.index === orig[i].index);
      part.kind = full ? "verse" : part.words.length === 1 ? "word" : "part";
      repeated.add(part.ayah);
    }
    const verses = T.ayahs.filter(a => a.ayah > 0).length;
    const teaching = repeated.size > verses / 2 || (repeats.length >= 3 && repeats.length >= Math.floor(verses * 0.4));
    const type = !repeats.length ? "continuous" : teaching ? "teaching" : "mixed";
    const segments = [];
    let segNum = 0, curSeg = null;
    for (const p of passes) {
      if (!p.rep) {
        segNum += 1;
        p.role = "sheikh";
        p.segment = segNum;
        curSeg = { index: segNum, ayah: p.ayah, start: p.start, end: p.end, sheikh: p, repeats: [] };
        segments.push(curSeg);
      } else {
        const idx = segNum || 1;
        p.role = "repeat";
        p.segment = idx;
        if (!curSeg) {
          curSeg = { index: idx, ayah: p.ayah, start: p.start, end: p.end, sheikh: null, repeats: [] };
          segments.push(curSeg);
        }
        curSeg.repeats.push(p);
        if (p.end > curSeg.end) curSeg.end = p.end;
      }
    }
    const istiadha = opening.filter(p => p.ayah < 0).length;
    const basmala = opening.filter(p => p.ayah === 0 || (surah === 1 && p.ayah === 1 && p.words[0].index === 1)).length;
    return { byAyah, passes, repeats, opening, type, istiadha, basmala, ayahs: T.ayahs, groups: T.groups, segments, segmentCount: segments.length };
  }

  /* annotateTeaching(doc): detect recitation type and tag breath groups with sheikh/repeat turn and segment index when teaching. */
  function annotateTeaching(doc, index) {
    if (!doc || !Array.isArray(doc.ayahs)) return doc;
    const idx = index || reviewIndex(toTiers(doc), doc.surah_number);
    doc.recitation_type = idx.type;
    doc.teaching_segments = idx.type === "teaching" ? idx.segmentCount : 0;
    if (Array.isArray(doc.breath_groups)) {
      let seg = 0;
      for (const g of doc.breath_groups) {
        if (idx.type !== "teaching") {
          delete g.turn;
          delete g.segment_index;
          continue;
        }
        const rep = !!g.is_repetition;
        if (!rep) seg += 1;
        g.turn = rep ? "repeat" : "sheikh";
        g.segment_index = seg || 1;
      }
    }
    return doc;
  }

  /* liveGroups(doc, groups, words): the sentences (tiers, seconds) without those left with no word inside the time of a word
     taken away (dropWord), which were that word's alone. words: the doc's timed ayah words; taken from it when not given. */
  function liveGroups(doc, groups, words) {
    const ws = words || [].concat(...doc.ayahs.map((a) => (a.words || []).filter((w) => w.start != null))), gone = doc.words_dropped || [];
    if (!gone.length) return groups;
    const hasWord = (g) => ws.some((w) => (w.start + w.end) / 2 >= g.start && (w.start + w.end) / 2 < g.end);
    return groups.filter((g) => hasWord(g) || !gone.some((x) => g.start >= x.start - 0.0015 && g.end <= x.end + 0.0015));
  }
  /* fromTiers(doc, tiers): the file again with the edited times. The ayat take their own tier's times, the words theirs and
     the sentences theirs; a sentence's words are the words whose middle falls inside it, cut to its bounds, as Munajjam does. */
  function fromTiers(doc, T, dur, sil) {
    const out = JSON.parse(JSON.stringify(doc)), r = (x) => Math.round(x * 1000) / 1000;
    const ay = new Map(T.ayahs.map((a) => [a.ayah, a]));
    out.ayahs.forEach((a) => { const t = ay.get(a.ayah_number); if (t) { a.start = r(t.start); a.end = r(t.end); } });
    if (out.basmala && ay.has(0)) { out.basmala.start = r(ay.get(0).start); out.basmala.end = r(ay.get(0).end); }
    if (out.istiadha && ay.has(-1)) { out.istiadha.start = r(ay.get(-1).start); out.istiadha.end = r(ay.get(-1).end); }
    const list = T.words.map((w) => Object.assign({}, w)).sort((x, y) => x.start - y.start);
    // a word read twice is matched to the reading it is (first, or read again), so the two never swap their times
    const place = (w, ayah) => { const t = list.find((x) => !x.used && x.ayah === ayah && x.index === w.word_index && x.label === w.word && x.rep === !!w.is_repetition) || list.find((x) => !x.used && x.ayah === ayah && x.index === w.word_index && x.label === w.word); if (t) { t.used = true; w.start = r(t.start); w.end = r(t.end); } };
    if (out.istiadha && out.istiadha.words) out.istiadha.words.forEach((w) => place(w, -1));
    if (out.basmala && out.basmala.words) out.basmala.words.forEach((w) => place(w, 0));
    out.ayahs.forEach((a) => a.words.forEach((w) => place(w, a.ayah_number)));
    const flat = []; out.ayahs.forEach((a) => a.words.forEach((w) => { if (w.start != null) flat.push(w); })); flat.sort((x, y) => x.start - y.start);
    const ref = (w) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word });
    // a sentence left with no word where a reading was taken away (dropWord: its only word, or the time a word held after
    // the one before it) was that word's alone: it goes with it (Ahmad, al-Anfal 34, an-Nisa 115, al-Anbiya 89)
    T = Object.assign({}, T, { groups: liveGroups(out, T.groups, flat) });
    out.breath_groups = T.groups.map((g, i) => {
      const ws = flat.filter((w) => (w.start + w.end) / 2 >= g.start && (w.start + w.end) / 2 < g.end).map((w) => Object.assign({}, w, { start: r(Math.max(w.start, g.start)), end: r(Math.min(w.end, g.end)) }));
      return { group_index: i + 1, start_time: r(g.start), end_time: r(g.end), duration: r(g.end - g.start), text: ws.length ? ws.map((w) => w.word).join(" ") : g.label, similarity: null, words: ws,
        ayah_numbers: ws.length ? [...new Set(ws.map((w) => w.ayah_number))] : g.ayahs || [], is_repetition: ws.length ? !!ws[0].is_repetition : !!g.rep,
        starts_at: ws.length ? ref(ws[0]) : g.at, repeated_words: ws.filter((w) => w.is_repetition).map(ref) };
    });
    out.total_breath_groups = out.breath_groups.length;
    out.total_repetitions = out.breath_groups.filter((g) => g.is_repetition).length;
    out.method = /manual/.test(out.method || "") ? out.method : (out.method || "tool") + "+manual";
    if (out.audio_duration == null && dur) out.audio_duration = r(dur);
    if (!out.recording) out.recording = "dry";
    if (T.cuts) { if (T.cuts.length) out.hand_cuts = T.cuts.map(r); else delete out.hand_cuts; }
    return annotateTeaching(cuts(out, sil));
  }

  /* regroup(doc, sil): the sentences and the cuts of a timing file again, from where its sound goes quiet, its word and ayah
     times kept as they are (edits by hand too). A sentence that began where the reading went back still begins there. */
  /* dropFixed(doc): words read again that are never read again (fixedWord: the basmala, the opening letters), timed so by
     the model before this rule (al-Baqara 1, a going back inside الم): taken away, and their time given to the word before
     them, which held the sound (in place) */
  function dropFixed(out) {
    const all = []; if (out.basmala && out.basmala.words) out.basmala.words.forEach((w) => all.push([w, out.basmala.words, 0]));
    out.ayahs.forEach((a) => (a.words || []).forEach((w) => all.push([w, a.words, a.ayah_number])));
    const ok = all.filter(([w]) => w.start != null && w.end != null).sort((x, y) => x[0].start - y[0].start);
    let gone = 0;
    ok.forEach(([w, list, ay], k) => {
      if (out.pattern === "teaching" && ay > 0) return;
      if (!w.is_repetition || !fixedWord(out.surah_number, w.ayah_number == null ? ay : w.ayah_number, w.word_index)) return;
      let p = k - 1; while (p >= 0 && ok[p][0].gone) p -= 1;
      if (p >= 0) ok[p][0].end = Math.max(ok[p][0].end, w.end);
      w.gone = true; list.splice(list.indexOf(w), 1); gone += 1;
    });
    if (gone) { (out.breath_groups || []).forEach((g) => { if (g.words && g.words[0] && g.words[0].is_repetition && fixedWord(out.surah_number, g.words[0].ayah_number, g.words[0].word_index)) g.is_repetition = false; }); out.fixed_repeats_dropped = (out.fixed_repeats_dropped || 0) + gone; }
  }
  /* holdOf(doc, sil): the longest quiet this reader holds for a stopped letter where no stop can be. A plosive (ء ب ت د ط ض
     ق ك ج) shuts the voice off before it sounds, and held doubled (shadda, or a letter merged into it) it shuts it off for
     longer: in a recording with no hiss the shut is silence, and the model's times often leave it between the two words
     (Ahmad, 21 Dec, Muhammad al-Zubaidi's Al 'Imran 72: «قالت طائفة بينهما جزء من الثانية فيه صمت ووضعت فيه علامة ضللتنا»:
     0.33 s of silence, -70 dB, before طَّائِفَةٌ, over min_pause, so a sentence ended at وَقَالَت). It is measured on the
     recording itself: in every word where such a letter follows a voiced one (فَاتَّقُوا, الْمُتَّقِينَ, حَقٌّ), the longest
     quiet inside it, leaving out words at an ayah's end or a stop mark or beside one, words read again or before a going
     back, and a quiet with 0.25 s of the word on both sides (a stop inside the word, doubtsOf). Measured on Al 'Imran: the
     longest such quiet is 0.35 s for al-Zubaidi, 0.37 for al-Husary's teaching mushaf, 0.23 for Majid al-Zamil and none for
     Badr al-Turki (hiss over the line). Of al-Zubaidi's sentences that began inside an ayah at no stop mark and no going
     back, every one 0.35 s or under began after a held plosive (الطَّيْرِ, التَّوْرَاةِ, اتَّبَعُوهُ, طَّائِفَتَانِ, كَسَبَتْ |
     وَهُمْ) and the shortest of the rest was 0.37 s; al-Husary's two (التَّوْرَاةُ 0.13 s, طَّائِفَةٌ 0.2 s, in gaps of 0.32
     and 0.40 s) were held plosives too, his stops 2.5 s and longer. */
  const PLOSIVES = "ءأإؤئبتدطضقكج", WAQF = /[\u06D6-\u06DC]/;
  /* heldMeeting(p, w): whether, read on without a stop, two consonants meet between the words p and w (a consonant with no
     vowel at the end of p, or a doubled letter or two consonants at the start of w, its hamzat al-wasl and a lam merged into
     the letter after it not said) and one of them shuts the voice off: a plosive, or a whispered letter (ف ث ح ه خ ص س ش).
     Only there can a quiet be a letter's. Where a vowel ends the first and one consonant begins the next, there is none to
     hold (Ahmad Abd al-Nasir al-Jadouri: «الدُّنْيَا | فَعِندَ», «تَقُولُونَ | وَلَا», «بِهِنَّ | فَإِن» are stops of
     0.2-0.27 s in his an-Nisa, under his hold of 0.27, and stay stops). */
  const QUIET_LETTERS = PLOSIVES + "فثحهخصسش", HARAKA = /[\u064B-\u0650]/, MARKS = /[\u064B-\u065F\u0670\u06E1]/;
  function spelled(text) {   // [letter, its marks] of a word, its stop marks and signs left out
    const out = [];
    for (const ch of String(text || "").normalize("NFC")) {
      if (/[\u0621-\u064A\u0671]/.test(ch)) out.push([ch, ""]);
      else if (MARKS.test(ch) && out.length) out[out.length - 1][1] += ch;
    }
    return out;
  }
  function heldMeeting(p, w) {
    const a = spelled(p.word), b = spelled(w.word), cons = [];
    const last = a[a.length - 1];
    if (last && !HARAKA.test(last[1]) && !(/[اىوي]/.test(last[0]) && !/\u0652/.test(last[1]))) cons.push(last[0]);   // ends on a consonant
    let i = 0;
    if (b[0] && /[اٱ]/.test(b[0][0]) && !HARAKA.test(b[0][1])) i = 1;   // hamzat al-wasl, not said
    if (i && b[i] && b[i][0] === "ل" && !HARAKA.test(b[i][1]) && b[i + 1] && /\u0651/.test(b[i + 1][1])) i += 1;   // al- merged into the letter after it
    if (b[i]) {
      cons.push(b[i][0]);
      if (/\u0651/.test(b[i][1])) cons.push(b[i][0]);   // doubled
      else if (!HARAKA.test(b[i][1]) && b[i + 1]) cons.push(b[i + 1][0]);   // no vowel: the next letter meets it
    }
    return cons.length >= 2 && cons.some((c) => QUIET_LETTERS.includes(c));
  }
  function heldLetter(text) {
    const c = [...String(text || "").normalize("NFC")]; let voiced = false;
    for (let i = 0; i < c.length; i++) {
      if (i > 0 && /[\u064E-\u0650]/.test(c[i])) voiced = true;   // a fatha, damma or kasra: the voice before it
      if (voiced && PLOSIVES.includes(c[i])) for (let j = i + 1; j < c.length && /[\u064B-\u065F\u0670]/.test(c[j]); j++) if (c[j] === "\u0651") return true;
    }
    return false;
  }
  function holdOf(doc, sil) {
    const ws = [];
    doc.ayahs.forEach((a) => { const n = Math.max(0, ...(a.words || []).map((w) => w.word_index)); (a.words || []).forEach((w) => { if (w.start != null && w.end != null) ws.push({ w, last: w.word_index === n }); }); });
    ws.sort((x, y) => x.w.start - y.w.start);
    const stopAt = (x) => !x || x.last || WAQF.test(x.w.word || "");
    let held = 0;
    ws.forEach((x, i) => {
      const w = x.w, p = ws[i - 1], n = ws[i + 1];
      if (!heldLetter(w.word) || w.is_repetition || stopAt(x) || (p && stopAt(p)) || (n && n.w.is_repetition)) return;
      const q = sil.longest(w.start + 0.03, w.end - 0.03); if (!q || q[1] - q[0] < 0.03 - 1e-9) return;
      if (q[0] - w.start >= 0.25 && w.end - q[1] >= 0.25 && q[1] - q[0] >= 0.3 - 1e-9) return;
      held = Math.max(held, q[1] - q[0]);
    });
    return Math.round(held * 100) / 100;
  }
  /* fitStop(p, w, sil, minPause): at a stop between the words p and w, p ends where its sound ends and w begins where the
     sound comes back (a silence shorter than min_pause under a breath, al-Mulk 2:8: the edges stay, so a second pass finds
     the same stop). Returns whether they moved to the sound. */
  function fitStop(p, w, sil, minPause, preserve = false) {
    const r = (x) => Math.round(x * 1000) / 1000, q = sil.edges(p.end, w.start, p.start, w.end);
    if (!q || q.soft || q[1] - q[0] < minPause - 1e-9) return false;
    // A soft consonant may be below the silence line, even within a matched
    // word. Only extend into the gap in automatic mode.
    if (preserve) {
      p.end = r(Math.max(p.end, Math.min(w.start, q[0])));
      w.start = r(Math.min(w.start, Math.max(p.end, q[1])));
    } else {
      p.end = r(Math.max(p.start + 0.02, q[0]));
      w.start = r(Math.min(w.end - 0.02, Math.max(p.end, q[1])));
    }
    return true;
  }
  function regroup(doc, sil, keepEdges = false) {
    const out = JSON.parse(JSON.stringify(doc)), r = (x) => Math.round(x * 1000) / 1000, minPause = out.min_pause || 0.3;
    const automatic = out.pattern === "auto";
    if (!automatic) dropFixed(out);
    const flat = []; out.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null && w.end != null) flat.push(w); }));
    flat.sort((x, y) => x.start - y.start);
    const back = new Set();
    (doc.breath_groups || []).filter((g) => g.is_repetition && g.words && g.words.length).forEach((g) => {
      const f = g.words[0], k = flat.findIndex((w) => w.ayah_number === f.ayah_number && w.word_index === f.word_index && Math.abs(w.start - f.start) < 0.05);
      if (k >= 0 && flat[k].is_repetition) back.add(k);
    });
    // and where a word read again follows one that was not (a going back added by hand: addRepeat)
    flat.forEach((w, k) => { if (w.is_repetition && (!k || !flat[k - 1].is_repetition || (keepEdges && w.ayah_number === flat[k - 1].ayah_number && w.word_index <= flat[k - 1].word_index))) back.add(k); });
    /* where the reader stops, a word ends where its sound ends and the next begins where the sound comes back: the model
       often carries a word into the silence (an-Nisa 15, سَبِيلًا 0.8 s past the voice), and the cut, in the middle of the
       silence, would fall inside it. Words inside a sentence keep the model's times. */
    // the stops, decided once on the times as they came (before any edge moves): the word each one comes before
    // the isti'adha's words too: the recitation's first sound is its own, and the stop after it is a stop (Mustafa Ismail's
    // al-Fatiha, 17 Dec: without them بِسْمِ was the first word, and began where the isti'adha began)
    const all = flat.slice(); if (out.basmala && out.basmala.words) out.basmala.words.forEach((w) => { if (w.start != null && w.end != null) all.push(w); });
    // no word after it begins inside it: a file regrouped so before (Badr al-Turki's surahs, WAV: 34 short surahs, بِسْمِ from
    // 0.14 s) has that word begin where the isti'adha ends, and the stop between them finds its edges from the sound
    const ist = out.istiadha && out.istiadha.words ? out.istiadha.words.filter((w) => w.start != null && w.end != null) : [];
    if (ist.length) { const e = Math.max(...ist.map((w) => w.end)); all.forEach((w) => { if (w.start < e && w.end > e) w.start = e; }); ist.forEach((w) => all.push(w)); }
    all.sort((x, y) => x.start - y.start);
    // inside an ayah, at no stop mark and no going back, where a held letter meets the next (heldMeeting), a quiet must be
    // longer than this reader's held plosive (holdOf)
    const held = sil ? holdOf(out, sil) : 0;
    const inside = (p, w) => p.ayah_number > 0 && p.ayah_number === w.ayah_number && !WAQF.test(p.word || "") && !w.is_repetition && heldMeeting(p, w);
    const findStops = () => {
      const st = new Set();
      for (let i = 1; i < all.length; i++) {
        const p = all[i - 1], w = all[i];
        if (automatic && w.start - p.end < minPause - 1e-9) continue;
        if (sil ? w.start >= p.end && sil.pause(p.end, w.start, minPause, p.start, w.end, inside(p, w) ? held : 0) : w.start - p.end >= minPause - 1e-9) st.add(w);
      }
      return st;
    };
    let stops = findStops();
    /* every time, every stop: the words a going back adds after the sentences are made (recheckBacks, autoRepeats: the
       timing head on that stretch alone) began 0.04-0.28 s after the voice came back (Ahmad, 10 Dec, az-Zumar 71: «يضع موضع
       بدء الكلام عند بدء الإعادة بعد بدء الصوت بجزء من الثانية»; Badr's Ghafir, all 13). Until then the edges were fitted
       once only, before those stages. A stop already fitted is found the same, so a second pass moves nothing. */
    if (sil && !keepEdges) {
      for (let i = 1; i < all.length; i++) {
        const p = all[i - 1], w = all[i];
        // A teaching turn is known even if the pause is shorter than the sentence threshold.
        if ((out.pattern === "teaching" || out.pattern === "auto") && (p.ayah_number !== w.ayah_number || p.is_repetition !== w.is_repetition || w.word_index <= p.word_index))
          fitStop(p, w, sil, Math.min(QUIET_MIN, minPause), automatic);
        else if (stops.has(w)) fitStop(p, w, sil, minPause, automatic);
      }
      // the first word begins, and the last ends, with their sound too (the silence before and after the recitation)
      const f = all[0], l = all[all.length - 1], dur = out.tail_start ?? out.audio_duration;
      if (f && f.start > 0) { const q = sil.edges(0, f.start, 0, f.end); if (q) f.start = r(Math.min(automatic ? f.start : f.end - 0.02, q[1])); }
      if (l && dur && dur > l.end) { const q = sil.edges(l.end, dur, l.start, dur); if (q) l.end = r(Math.max(automatic ? l.end : l.start + 0.02, q[0])); }
      const span = (x, ws) => { const v = ws.filter((w) => w.start != null && w.end != null); if (v.length) { x.start = r(Math.min(...v.map((w) => w.start))); x.end = r(Math.max(...v.map((w) => w.end))); } };
      out.ayahs.forEach((a) => span(a, a.words || []));
      if (out.basmala && out.basmala.words) span(out.basmala, out.basmala.words);
      if (out.istiadha && out.istiadha.words) span(out.istiadha, out.istiadha.words);
      out.word_edges = EDGES;
      stops = findStops();   // the sentences from the edges as they now are: a second pass, moving nothing, finds the same
    }
    const separateTurns = out.pattern === "teaching" || (out.pattern === "auto" && back.size > 0);
    const groups = []; let g = null;
    flat.forEach((w, i) => {
      if (!g || back.has(i) || stops.has(w) || (separateTurns && (w.ayah_number !== flat[i - 1].ayah_number || !!w.is_repetition !== !!flat[i - 1].is_repetition))) groups.push((g = { back: back.has(i), ws: [] }));
      g.ws.push(w);
    });
    const ref = (w) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word });
    out.breath_groups = groups.map(({ back: b, ws }, i) => ({ group_index: i + 1, start_time: r(ws[0].start), end_time: r(ws[ws.length - 1].end), duration: r(ws[ws.length - 1].end - ws[0].start),
      text: ws.map((w) => w.word).join(" "), similarity: null, words: ws.map((w) => Object.assign({}, w)), ayah_numbers: [...new Set(ws.map((w) => w.ayah_number))],
      is_repetition: b, starts_at: ref(ws[0]), repeated_words: ws.filter((w) => w.is_repetition).map(ref) }));
    out.total_breath_groups = out.breath_groups.length;
    out.total_repetitions = out.breath_groups.filter((x) => x.is_repetition).length;
    out.pause_by = sil ? "sound" : "gap";
    if (sil) out.held_letter_quiet = held;   // seconds: holdOf
    // places to listen to: a silence of min_pause or more inside one word's time, with its sound on both sides. Fluent
    // recitation has none: the reciter stopped and began again, and the model gave the going back to that word
    // (at-Tawba 4:13 and 37:19, Badr al-Turki). The timings there are not trusted; nothing is moved.
    if (sil) out.doubts = doubtsOf(out, sil);
    return cuts(out, sil);
  }
  /* gapOwner(a, b): which of two words read on in one breath holds the sound between them, by the letter that makes it (Ahmad,
     10 Dec: «صاحب الحرف»). The model's times leave a held ghunna or a doubled letter outside both words: at-Tawba (Badr
     al-Turki), 293 gaps inside sentences, 86 s, the sound never quiet in them, every one a ghunna or a doubled letter.
     "b": the second begins with a letter written doubled (مِّنَ، مُّعْرِضُونَ، النَّاسِ، الَّذِينَ) or with a hamzat al-wasl, the
     first word's vowel running on into its silent letter (فَإِذَا انسَلَخَ). "a": the first ends with a noon or meem with no vowel
     or a tanween, hidden or merged with its ghunna (إِن كُنتُم، مِن وَلِيٍّ، لِقَوْمٍ يَعْلَمُونَ), or with a long vowel held. null: neither. */
  const isMark = (c) => { const o = c.charCodeAt(0); return (o >= 0x64b && o <= 0x65f) || o === 0x670 || (o >= 0x6d6 && o <= 0x6ed) || (o >= 0x8f0 && o <= 0x8ff); };
  const letters = (w) => { const t = []; for (const c of String(w || "")) { if (/\s/.test(c)) continue; if (isMark(c)) { if (t.length) t[t.length - 1][1] += c; } else t.push([c, ""]); } return t; };
  const SHADDA = "ّ", TANWEEN = /[ً-ࣰٍ-ࣲ]/, VOWEL = /[ً-ࣰِ-ࣲ]/;
  function gapOwner(a, b) {
    const B = letters(b); let i = 0; const wasl = B.length > 1 && "اٱ".includes(B[0][0]) && !B[0][1];
    if (wasl) { i = 1; if (B.length > 2 && B[1][0] === "ل" && !B[1][1]) i = 2; }   // ال of a sun letter: not heard
    if (i < B.length && B[i][1].includes(SHADDA)) return "b";
    if (wasl) return "b";
    const A = letters(a), l = A[A.length - 1]; if (!l) return null;
    if (TANWEEN.test(l[1]) || ("اى".includes(l[0]) && !l[1] && A.length > 1 && TANWEEN.test(A[A.length - 2][1]))) return "a";
    if ("نم".includes(l[0]) && !VOWEL.test(l[1])) return "a";
    if ("اوىي".includes(l[0]) && !VOWEL.test(l[1]) && !l[1].includes(SHADDA)) return "a";
    return null;
  }
  /* closeGaps(doc, sil, spans): no time between two words of one sentence: each gap is given to the word that holds its sound
     (gapOwner), to both halves when neither does. The stops between sentences stay as they are, and so do the places
     changed by hand (spans: doc.hand_spans). The sentences found again on the closed words are the same (the quiet a stop
     needs is looked for in a window the closing only narrows). */
  function closeGaps(doc, sil, spans) {
    const out = JSON.parse(JSON.stringify(doc)), r = (x) => Math.round(x * 1000) / 1000, S = spans || out.hand_spans || [];
    const inHand = (t0, t1) => S.some(([x, y]) => t1 >= x - 0.001 && t0 <= y + 0.001);
    const key = (w) => w.ayah_number + "|" + w.word_index + "|" + w.start + "|" + w.end, src = new Map();
    out.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null && w.end != null) src.set(key(w), w); }));
    const n = { a: 0, b: 0, both: 0 }; let secs = 0;
    (out.breath_groups || []).forEach((g) => {
      const ws = g.words || [], at = ws.map((w) => src.get(key(w)));   // the ayah's own words, found before any time moves
      for (let i = 1; i < ws.length; i++) {
        const p = ws[i - 1], w = ws[i], gap = w.start - p.end;
        if (p.end == null || w.start == null || !(gap > 0.0005) || inHand(p.start, w.end)) continue;
        const P = at[i - 1], W = at[i]; if (!P || !W) continue;
        const o = gapOwner(p.word, w.word), t = o === "a" ? w.start : o === "b" ? p.end : r(p.end + gap / 2);
        P.end = p.end = r(t); W.start = w.start = r(t); n[o || "both"] += 1; secs += gap;
      }
      if (ws.length) { g.start_time = ws[0].start; g.end_time = ws[ws.length - 1].end; g.duration = r(g.end_time - g.start_time); }
    });
    const span = (x, ws) => { const v = ws.filter((w) => w.start != null && w.end != null); if (v.length) { x.start = r(Math.min(...v.map((w) => w.start))); x.end = r(Math.max(...v.map((w) => w.end))); } };
    out.ayahs.forEach((a) => span(a, a.words || []));
    out.gaps_closed = { to_first: n.a, to_second: n.b, halved: n.both, seconds: r(secs) };
    return cuts(out, sil);
  }
  /* doubtsOf(doc, sil): the places to listen to of the words as they are, nothing moved (regroup finds them so too) */
  function doubtsOf(doc, sil) {
    if (!sil) return doc.doubts || [];
    const r = (x) => Math.round(x * 1000) / 1000, dq = Math.min(doc.min_pause || 0.3, 0.3);   // (a long min_pause, at-Tawba timed at 1 s, does not hide them)
    const all = []; doc.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null && w.end != null) all.push(w); }));
    return all.sort((x, y) => x.start - y.start).filter((w) => !fixedWord(doc.surah_number, w.ayah_number, w.word_index)).map((w) => [w, sil.longest(w.start, w.end)])
      .filter(([w, q]) => q && q[1] - q[0] >= dq - 1e-9 && q[0] - w.start >= 0.25 && w.end - q[1] >= 0.25)
      .filter(([w, q]) => !heard(doc, w, q))
      .map(([w, q]) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word, start: w.start, end: w.end, quiet: [r(q[0]), r(q[1])] }));
  }
  /* noGoingBack(doc, d): a place to listen to (d) where the timing head, heard on the stretch after the silence, reads the
     word itself once with no going back (index.html autoRepeats). It is not a going back left out: it leaves the places to
     listen to, and stays out of them whenever the sentences are made again (no_going_back). Nothing is moved: the silence is
     the word's (Ahmad, 11 Dec, al-Husary's teaching mushaf: «كلها فيما قمت بمراجعته بنفسي سكت مضاف قبل كلمة أو بعد كلمة»; in
     its first 29 surahs 211 places, and the file of the same surahs he corrected by hand in Munajjam has a going back at 5
     of them only, each beside a word the timing already has read again. Most are the hold of a doubled letter or a qalqala at
     a stop, «الْحَقِّ ۚ», «الْمُتَّقِينَ», «حَتَّىٰ», or the recording's hiss at the edge of a word). */
  function noGoingBack(doc, d) {
    const out = JSON.parse(JSON.stringify(doc));
    out.no_going_back = (out.no_going_back || []).concat([{ ayah_number: d.ayah_number, word_index: d.word_index, word: d.word, quiet: d.quiet.slice() }]);
    out.doubts = (out.doubts || []).filter((x) => !(x.ayah_number === d.ayah_number && x.word_index === d.word_index && x.quiet[0] === d.quiet[0]));
    return out;
  }
  // a silence the timing head heard as no going back (no_going_back), in the same word read the first time
  function heard(doc, w, q) { return !w.is_repetition && (doc.no_going_back || []).some((x) => x.ayah_number === w.ayah_number && x.word_index === w.word_index && x.quiet[0] < q[1] && x.quiet[1] > q[0]); }
  /* ayahStop(doc, d, sil): a place to listen to (d, a doubt) at the first word of an ayah, read on in one sentence with the
     last word of the ayah before, where no going back was found: the silence is the stop at the ayah's end, and the sound
     before it the end of that last word, held (Ahmad, 10 Dec, an-Nisa 74, 81 and 91, Badr al-Turki: «ضم فيها السكت بين
     الآيتين مع الكلمة الأولى في الآية التالية»; the sound runs on from the word before with no dip, 0.3 s, then digital
     silence; the timing head put the next ayah's first word in that held madd, and fits it so on the stretch alone too).
     The word before ends where the silence begins, the first word begins where it ends, and the sentences are found again
     (a new one there). Returns the file, or null when d is not such a place. Recorded in ayah_stops, to be heard. */
  function ayahStop(doc, d, sil) {
    const out = JSON.parse(JSON.stringify(doc)), r = (x) => Math.round(x * 1000) / 1000;
    const flat = []; out.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null && w.end != null) flat.push(w); }));
    flat.sort((x, y) => x.start - y.start);
    const k = flat.findIndex((w) => w.ayah_number === d.ayah_number && w.word_index === d.word_index && Math.abs(w.start - d.start) < 0.05);
    if (k <= 0) return null;
    const X = flat[k], p = flat[k - 1], q = d.quiet;
    if (X.word_index !== 1 || X.is_repetition || p.is_repetition || p.ayah_number !== X.ayah_number - 1) return null;
    const last = (out.ayahs.find((a) => a.ayah_number === p.ayah_number).words || []).reduce((m, w) => Math.max(m, w.word_index), 0);
    if (p.word_index !== last || !(q[0] > X.start && q[1] < X.end && q[0] >= p.end)) return null;
    // one sentence: no stop between them already
    if (!(out.breath_groups || []).some((g) => g.start_time <= p.start + 1e-6 && g.end_time >= X.end - 1e-6)) return null;
    const ref = (w) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word });
    out.ayah_stops = (out.ayah_stops || []).concat([Object.assign(ref(X), { prev: ref(p), was: [r(p.end), r(X.start)], quiet: [r(q[0]), r(q[1])] })]);
    p.end = r(q[0]); X.start = r(q[1]);
    out.ayahs.forEach((a) => { const v = (a.words || []).filter((w) => w.start != null && w.end != null); if (v.length) { a.start = r(Math.min(...v.map((w) => w.start))); a.end = r(Math.max(...v.map((w) => w.end))); } });
    // the sentences from the words: their copies there take the new times first, so the sentence that held both is found again
    (out.breath_groups || []).forEach((g) => (g.words || []).forEach((w) => {
      if (w.ayah_number === p.ayah_number && w.word_index === p.word_index && Math.abs(w.start - p.start) < 1e-6) w.end = p.end;
      if (w.ayah_number === X.ayah_number && w.word_index === X.word_index && Math.abs(w.end - X.end) < 1e-6) w.start = X.start;
    }));
    return regroup(out, sil);
  }
  /* levels from the waveform's peaks (the min and max of every 5 ms): the loudest of each 10 ms, in dB */
  function levelsOfPeaks(P) {
    const n = Math.floor(P.max.length / 2), out = new Float32Array(n);
    for (let i = 0; i < n; i++) { const m = Math.max(-P.min[2 * i], P.max[2 * i], -P.min[2 * i + 1], P.max[2 * i + 1]); out[i] = Math.max(-120, 20 * Math.log10(m + 1e-12)); }
    return out;
  }
  /* addRepeat(doc, x, seq, times, quietStart, sil): a going back the model did not follow, told by the reviewer (Ahmad,
     at-Tawba 4: after «عَلَيْكُمْ أَحَدًا» a stop, then «وَلَمْ يُظَاهِرُوا عَلَيْكُمْ أَحَدًا» again, all of it given to أَحَدًا).
     x { ayah_number, word_index, start } the word whose time holds it; its first reading ends at quietStart. seq the words read
     again, [{ ayah_number, word_index, word }] from the one gone back to up to x itself, and times their [start, end] in
     seconds as the timing head placed them (the page aligns them: align.js on that stretch alone). Each is added to its
     ayah as a word read again (is_repetition), and the sentences and cuts are made again: the going back begins one. */
  function addRepeat(doc, x, seq, times, quietStart, sil, opt) { return regroup(repeatWords(doc, x, seq, times, quietStart, opt), sil); }
  /* the same, the sentences left as they are (the review screen splits the sentence itself, keeping the reviewer's own edits).
     opt.next { ayah_number, word_index, start, to: [start, end] }: the word after, aligned with them, takes its new start
     (the model may have begun it inside the going back); opt.by "auto" or "hand", kept in the file's repeats_added. */
  function repeatWords(doc, x, seq, times, quietStart, opt) {
    opt = opt || {};
    const out = JSON.parse(JSON.stringify(doc)), r = (v) => Math.round(v * 1000) / 1000;
    const ayah = (n) => (n === 0 ? out.basmala : out.ayahs.find((a) => a.ayah_number === n));
    const A = ayah(x.ayah_number), e = A && A.words.find((w) => w.word_index === x.word_index && Math.abs(w.start - x.start) < 0.05);
    if (!e) throw new Error("لم أجد الكلمة في الملف");
    if (seq.length !== times.length || times.some((t) => !t)) throw new Error("لم تُحسب أزمنة كل الكلمات المعادة");
    // a word read again that held a whole going back, the going back begun where it begins (Badr al-Turki, al-Baqara 266:
    // «الْأَنْهَارُ» read again over the voice of «تَجْرِي مِن تَحْتِهَا الْأَنْهَارُ», Ahmad): these words are what it held,
    // and it goes. Kept, it stood at the going back's start over the first word's voice, with its own name.
    // opt.replace: the same with a silence inside it, where the word was not read before the silence (Yahfadh al-Shinqiti,
    // al-Baqara 261: «حَبَّةٍ» read again from just after «سَنَابِلَ», the silence inside it, then «كَمَثَلِ حَبَّةٍ»): its
    // time before the silence is the end of the word read before it, which then ends at the silence
    const whole = !!e.is_repetition && (!!opt.replace || quietStart <= e.start + 0.02);
    if (whole) {
      const flat = [].concat(...out.ayahs.map((a) => a.words)).filter((w) => w.start != null && w !== e).sort((p, q) => p.start - q.start);
      const pv = flat.filter((w) => w.start < e.start).pop();
      if (pv && quietStart > e.start + 0.02 && e.start - pv.end < 0.15) pv.end = r(quietStart);
      A.words.splice(A.words.indexOf(e), 1);
    } else e.end = r(Math.max(e.start + 0.02, Math.min(e.end, quietStart)));
    const added = seq.map((w, j) => {
      const B = ayah(w.ayah_number); if (!B) return null;
      const n = { word: w.word, start: r(times[j][0]), end: r(times[j][1]), ayah_number: w.ayah_number, confidence: null, word_index: w.word_index, is_repetition: true };
      B.words.push(n); B.words.sort((p, q) => p.start - q.start); return n;
    });
    // the going back begins where the voice comes back after the stop, as at every stop (regroup); the review screen keeps
    // its own sentences, so it is done here (opt.sil)
    if (opt.sil && added[0] && !whole) fitStop(e, added[0], opt.sil, out.min_pause || 0.3);
    if (opt.next && opt.next.to) {
      const N = ayah(opt.next.ayah_number), n = N && N.words.find((w) => w.word_index === opt.next.word_index && Math.abs(w.start - opt.next.start) < 0.05);
      if (n) n.start = r(Math.min(n.end - 0.02, Math.max(opt.next.to[0], times[times.length - 1][1])));
    }
    // where the model had caught this going back late (its words read again begin right after these), that is one going
    // back, begun here: its sentence no longer begins one (at-Tawba 94 and 100)
    const lastEnd = times[times.length - 1][1];
    (out.breath_groups || []).forEach((g) => { const f = g.words && g.words[0]; if (g.is_repetition && f && f.start >= lastEnd - 0.05 && f.start - lastEnd < 0.3) { g.is_repetition = false; g.joined_to_going_back = true; } });
    out.doubts = (out.doubts || []).filter((d) => !(d.ayah_number === x.ayah_number && d.word_index === x.word_index && Math.abs(d.start - x.start) < 0.05));
    out.repeats_added = (out.repeats_added || []).concat([{ by: opt.by || "hand", at: added[0] ? added[0].start : r(times[0][0]), restart: { ayah_number: seq[0].ayah_number, word_index: seq[0].word_index, word: seq[0].word }, words: seq.length, inside: { ayah_number: x.ayah_number, word_index: x.word_index, word: e.word } }]);
    // by the tool itself (autoRepeats) the file is still the tool's: "+manual" is for a reviewer's hand
    if (opt.by !== "auto") out.method = /manual/.test(out.method || "") ? out.method : (out.method || "tool") + "+manual";
    return out;
  }
  /* Words never read again (Ahmad, 10 Dec: «الاستعاذة والبسملة والحروف في أوائل السور ليس فيها تكرار»): the basmala's, and
     the opening letters, the first word of these ayat. A going back into them is never timed, listed or added. */
  const LETTERS = new Set(["2:1", "3:1", "7:1", "10:1", "11:1", "12:1", "13:1", "14:1", "15:1", "19:1", "20:1", "26:1", "27:1", "28:1", "29:1", "30:1", "31:1", "32:1", "36:1", "38:1", "40:1", "41:1", "42:1", "42:2", "43:1", "44:1", "45:1", "46:1", "50:1", "68:1"]);
  const fixedWord = (surah, ayah, index) => ayah <= 0 || (index === 1 && LETTERS.has(surah + ":" + ayah));
  /* replaceStretch(doc, t0, t1, words): the words read from t0 to t1 seconds, as a second look at them gave them (the page's
     recheck of a going back): every word that began in the stretch is taken away and these put in, each { ayah_number,
     word_index, word, start, end, is_repetition }; the ayat they touch take their span from their words again, and the
     sentence that began at t0 begins a going back only if the first of them is read again. The sentences are made again by
     regroup. Returns null, changing nothing, when the words read for the first time would not be the same ones. */
  /* readings(doc): a copy with, on every word (in the ayahs and in the sentences), reading: which time this word is read, 1
     the first, in time order; and on the first word of a going back, back_from { ayah_number, word_index, word }: the word
     read just before it. A going back is a word that does not come after the one read before it in the mushaf (the same word
     again, or one before it). Asked by a member of Itqan's community (Ahmad, 11 Dec): a reader of the file who highlights
     or cuts need not count the copies of a word itself. As right as the timing is: a going back timed at the wrong place
     carries these at the wrong place too. */
  function readings(doc) {
    const out = JSON.parse(JSON.stringify(doc)), all = [];
    out.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null) all.push(w); }));
    all.sort((p, q) => p.start - q.start || (p.end - q.end));
    const n = new Map(), mark = new Map(), ord = (w) => w.ayah_number * 10000 + w.word_index, k = (w) => w.ayah_number + ":" + w.word_index;
    let prev = null;
    all.forEach((w) => {
      // the opening letters are one word timed letter by letter (الم: three entries of 1:1): one reading
      if (prev && k(prev) === k(w) && !w.is_repetition) { w.reading = prev.reading; delete w.back_from; mark.set(k(w) + "@" + w.start, w); prev = w; return; }
      const r = (n.get(k(w)) || 0) + 1; n.set(k(w), r); w.reading = r;
      if (prev && ord(w) <= ord(prev)) w.back_from = { ayah_number: prev.ayah_number, word_index: prev.word_index, word: prev.word }; else delete w.back_from;
      mark.set(k(w) + "@" + w.start, w); prev = w;
    });
    (out.breath_groups || []).forEach((g) => (g.words || []).forEach((w) => { const m = mark.get(k(w) + "@" + w.start); if (!m) return;
      w.reading = m.reading; if (m.back_from) w.back_from = m.back_from; else delete w.back_from; }));
    const index = reviewIndex(toTiers(out), out.surah_number);
    annotateTeaching(out, index);
    if (out.pattern === "auto") {
      const { type, istiadha, basmala, repeats } = index;
      out.detection = { type, istiadha, basmala, repeats: repeats.map(p => ({
        ayah: p.ayah, kind: p.kind, first_word: p.words[0].index, last_word: p.words[p.words.length - 1].index,
        start: p.start, end: p.end,
      })) };
      for (const section of [out.istiadha, out.basmala]) {
        const counts = new Map();
        for (const w of section?.words || []) {
          w.reading = (counts.get(w.word_index) || 0) + 1;
          counts.set(w.word_index, w.reading);
        }
      }
    }
    out.word_segmentation = WORD_SEGMENTATION;
    return out;
  }
  function replaceStretch(doc, t0, t1, words) {
    const out = JSON.parse(JSON.stringify(doc)), r = (v) => Math.round(v * 1000) / 1000, inS = (w) => w.start != null && w.start >= t0 - 0.02 && w.start < t1;
    const key = (w) => w.ayah_number + ":" + w.word_index, had = [];
    out.ayahs.forEach((a) => a.words.forEach((w) => { if (inS(w) && !w.is_repetition) had.push(a.ayah_number + ":" + w.word_index); }));
    const firsts = words.filter((w) => !w.is_repetition).map(key);
    if (had.slice().sort().join() !== firsts.slice().sort().join()) return null;
    const touched = new Set();
    out.ayahs.forEach((a) => { const n = a.words.length; a.words = a.words.filter((w) => !inS(w)); if (a.words.length !== n) touched.add(a.ayah_number); });
    words.forEach((w) => { const A = out.ayahs.find((a) => a.ayah_number === w.ayah_number); if (!A) return; touched.add(A.ayah_number);
      A.words.push({ word: w.word, start: r(w.start), end: r(w.end), ayah_number: w.ayah_number, confidence: null, word_index: w.word_index, is_repetition: !!w.is_repetition }); A.words.sort((p, q) => p.start - q.start); });
    out.ayahs.forEach((a) => { if (!touched.has(a.ayah_number) || !a.words.length) return; a.start = r(Math.min(...a.words.map((w) => w.start))); a.end = r(Math.max(...a.words.map((w) => w.end))); });
    // the sentences that began in the stretch: only the first may begin a going back, and only if its first word is read again
    const gs = (out.breath_groups || []).filter((g) => g.start_time >= t0 - 0.05 && g.start_time < t1);
    gs.forEach((g, i) => { g.is_repetition = !i && !!(words[0] && words[0].is_repetition); g.words = []; });
    return out;
  }
  /* handSpans(before, after): where a reviewer changed the file by hand, as stretches of seconds [[a, b], ...]: every word,
     ayah or sentence whose times (or whose being read again) are not the same in both, with those recorded before
     (before.hand_spans). Kept in the file, so a stage the tool does again later leaves those places as the reviewer left them
     (keepHand). */
  function handSpans(before, after) {
    const A = toTiers(before), B = toTiers(after), out = (before.hand_spans || []).map((x) => x.slice()), eq = (x, y) => Math.abs(x - y) < 0.0015;
    const diff = (P, Q, same) => P.forEach((x) => { if (!Q.some((y) => same(x, y) && eq(x.start, y.start) && eq(x.end, y.end))) out.push([x.start, x.end]); });
    const sw = (x, y) => x.ayah === y.ayah && x.index === y.index && x.rep === y.rep, sa = (x, y) => x.ayah === y.ayah, sg = (x, y) => x.rep === y.rep;
    diff(A.words, B.words, sw); diff(B.words, A.words, sw); diff(A.ayahs, B.ayahs, sa); diff(B.ayahs, A.ayahs, sa); diff(A.groups, B.groups, sg); diff(B.groups, A.groups, sg);
    out.sort((x, y) => x[0] - y[0]); const m = [];
    out.forEach(([x, y]) => { if (m.length && x <= m[m.length - 1][1] + 0.001) m[m.length - 1][1] = Math.max(m[m.length - 1][1], y); else m.push([x, y]); });
    return m.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
  }
  /* keepHand(nd, old, spans): the file the tool made again (nd), with every place changed by hand (spans) as it was in old.
     Each place is widened to whole sentences of both files, so the sentences inside are old's and those outside nd's; the
     words that begin inside, the ayah edges inside and the sentences inside are old's. */
  function keepHand(nd, old, spans) {
    if (!spans || !spans.length) return nd;
    const out = JSON.parse(JSON.stringify(nd)), G1 = old.breath_groups || [], G2 = out.breath_groups || [], all = G1.concat(G2);
    const R = spans.map(([a, b]) => { let A = a, B = b, ch = true;
      while (ch) { ch = false; for (const g of all) if (g.end_time > A && g.start_time < B && (g.start_time < A - 1e-6 || g.end_time > B + 1e-6)) { A = Math.min(A, g.start_time); B = Math.max(B, g.end_time); ch = true; } }
      return [A, B]; }).sort((x, y) => x[0] - y[0]);
    const inR = (t) => t != null && R.some(([A, B]) => t >= A - 1e-6 && t < B - 1e-6), over = (g) => R.some(([A, B]) => g.end_time > A + 1e-6 && g.start_time < B - 1e-6);
    const put = (to, from) => { if (!to || !from) return; to.words = (to.words || []).filter((w) => !inR(w.start)).concat((from.words || []).filter((w) => inR(w.start)).map((w) => JSON.parse(JSON.stringify(w)))).sort((p, q) => (p.start == null ? 1e12 : p.start) - (q.start == null ? 1e12 : q.start));
      if (inR(from.start)) to.start = from.start; if (inR(from.end) || R.some(([, B]) => Math.abs(from.end - B) < 1e-6)) to.end = from.end; };
    out.ayahs.forEach((a) => put(a, (old.ayahs || []).find((x) => x.ayah_number === a.ayah_number)));
    if (out.basmala && old.basmala) put(out.basmala, old.basmala);
    out.breath_groups = G2.filter((g) => !over(g)).concat(G1.filter(over).map((g) => JSON.parse(JSON.stringify(g)))).sort((p, q) => p.start_time - q.start_time);
    out.breath_groups.forEach((g, i) => { g.group_index = i + 1; });
    out.total_breath_groups = out.breath_groups.length; out.total_repetitions = out.breath_groups.filter((g) => g.is_repetition).length;
    out.doubts = (out.doubts || []).filter((d) => !inR(d.start));
    out.hand_spans = spans.map((x) => x.slice());
    return out;
  }
  /* dropWord(doc, x): one reading of a word taken away where the reciter did not say it (Ahmad, az-Zumar 50, al-Husary in the
     Mu'allim: he stopped on «عَنْهُم» and went back to «فَمَا», and the model gave «مَّا» a reading before the stop, from the
     meem of «عنهم» merged into it, so the stop was counted on «ما»). x { ayah_number, word_index, start }. The word read just
     before it, when it touches it, takes its time (the sound was that word's); where it was the first reading, the next
     reading of the same word becomes the first. A word read only once is never taken away: every word of the surah stays
     timed. Returns { doc } or { why } (in Arabic, for the reviewer). The sentences are made again from the words by fromTiers
     (the editor keeps its own). by: "hand" (the reviewer, the default) or "model" (stopPlaces, heard by the timing head: the
     file is not marked edited by hand, and why says so). */
  function dropWord(doc, x, by) {
    const out = JSON.parse(JSON.stringify(doc)), A = out.ayahs.find((a) => a.ayah_number === x.ayah_number);
    const w = A && A.words.find((v) => v.word_index === x.word_index && v.start != null && Math.abs(v.start - x.start) < 0.0015);
    if (!w) return { why: "لم أجد الكلمة في الملف" };
    if (fixedWord(out.surah_number, x.ayah_number, x.word_index)) return { why: "«" + w.word + "» من البسملة أو الحروف في أول السورة، ولا تُحذف" };
    const same = A.words.filter((v) => v !== w && v.word_index === x.word_index && v.start != null).sort((p, q) => p.start - q.start);
    if (!same.length) return { why: "«" + w.word + "» لم تُقرأ في السورة إلا هنا، فلا تُحذف: كل كلمة في السورة تبقى مزمّنة" };
    const all = []; out.ayahs.forEach((a) => (a.words || []).forEach((v) => { if (v.start != null && v !== w) all.push(v); }));
    const prev = all.filter((v) => v.start < w.start).sort((p, q) => q.start - p.start)[0];
    if (prev && Math.abs(prev.end - w.start) < 0.0015) prev.end = w.end;
    if (!w.is_repetition) { const n = same.find((v) => v.start > w.start) || same[0]; n.is_repetition = false; }
    A.words.splice(A.words.indexOf(w), 1);
    if (A.words.length) { A.start = Math.min(...A.words.map((v) => v.start)); A.end = Math.max(...A.words.map((v) => v.end)); }
    out.doubts = (out.doubts || []).filter((d) => !(d.ayah_number === x.ayah_number && d.word_index === x.word_index && Math.abs(d.start - x.start) < 0.05));
    const model = by === "model";
    out.words_dropped = (out.words_dropped || []).concat([Object.assign({ by: model ? "model" : "hand", ayah_number: w.ayah_number, word_index: w.word_index, word: w.word, start: w.start, end: w.end }, model ? { why: "timing head: the word not heard before the stop" } : {})]);
    if (!model) out.method = /manual/.test(out.method || "") ? out.method : (out.method || "tool") + "+manual";
    return { doc: out };
  }
  /* stopPlaces(doc): the stops where the word before the silence may not have been said there (Ahmad, 11 Dec, az-Zumar 50 and
     35 more in al-Husary's Mu'allim: the meem of «عَنْهُم» merged into «مَّا», and the model gave «مَّا» a reading before the
     stop). Each sentence followed by a going back whose last word X is read again in that going back (or the sentence after
     it), with a word P before X in the same sentence; neither is the basmala or the opening letters, and no place the
     reviewer changed by hand. Returns [{ P, X, end }]: end where the sentence ends; the timing head tells whether X was heard
     there (index.html, stopWords). */
  function stopPlaces(doc) {
    const flat = []; doc.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null && w.end != null) flat.push(w); }));
    flat.sort((p, q) => p.start - q.start);
    const G = (doc.breath_groups || []).slice().sort((p, q) => p.start_time - q.start_time), hand = doc.hand_spans || [], out = [];
    const fx = (w) => w.ayah_number <= 0 || fixedWord(doc.surah_number, w.ayah_number, w.word_index);
    const mid = (w) => (w.start + w.end) / 2;
    G.forEach((g, k) => {
      const nx = G[k + 1]; if (!nx || !nx.is_repetition) return;
      const ws = flat.filter((w) => mid(w) >= g.start_time && mid(w) < g.end_time); if (ws.length < 2) return;
      const X = ws[ws.length - 1], P = ws[ws.length - 2]; if (fx(X) || fx(P)) return;
      const to = (G[k + 2] || nx).end_time;
      if (!flat.some((w) => w !== X && w.ayah_number === X.ayah_number && w.word_index === X.word_index && w.start >= nx.start_time - 0.02 && w.start < to)) return;
      if (hand.some(([a, b]) => g.end_time > a && P.start < b)) return;
      out.push({ P, X, end: g.end_time });
    });
    return out;
  }
  const api = { detectRecording, annotateTeaching, reviewIndex, heldMeeting, holdOf, stopPlaces, liveGroups, dropWord, readings, fitStop, ayahStop, noGoingBack, doubtsOf, closeGaps, gapOwner, handSpans, keepHand, replaceStretch, fixedWord, build, toTiers, fromTiers, cuts, cutSeq, silences, levelsOfPeaks, regroup, addRepeat, repeatWords };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Munajjam = api;
})(typeof self !== "undefined" ? self : this);
