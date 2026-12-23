/* Refine timing only. Never infer pronunciation or edit the reference text. */
(function (root) {
  "use strict";
  const M = typeof require === "function" ? require("./munajjam.js") : root.Munajjam;
  const round = x => Math.round(x * 1000) / 1000;
  const frame = t => Math.round(t * 100);
  const last = a => a[a.length - 1];

  // Relative energy in 10 ms bins. Estimate the voice level per recording,
  // separately from the much lower threshold used to retain soft consonants.
  function envelope(db) {
    const hist = new Uint32Array(121);
    for (const x of db) hist[Math.max(0, Math.min(120, Math.round(-x)))]++;
    let level = 0, remaining = db.length / 8;
    while (level < 120 && (remaining -= hist[level]) > 0) level++;
    // Discard short isolated bursts (handling noise in a long rest).
    const active = new Uint8Array(db.length);
    const line = Math.max(-90, -level - 10);
    let votes = 0;
    for (let i = -5; i < db.length; i++) {
      if (db[i+5] >= line) votes++;
      if (db[i-6] >= line) votes--;
      if (i >= 0) active[i] = votes >= 5;
    }
    // Preserve a soft release before a deep silence in clean recordings.
    function release(t, end) {
      let i = frame(t);
      const hi = frame(Math.min(t + .4, end));
      while (i < hi && db[i] > line - 20) i++;
      return i < hi ? i / 100 : round(t + .03);
    }
    const count = (start, end) => {
      let n = 0;
      for (let i = Math.max(0, frame(start)); i < Math.min(active.length, frame(end)); i++) n += active[i];
      return n;
    };
    function gaps(lo, hi, size) {
      const found = [];
      const start = Math.max(0, frame(lo)), end = Math.min(active.length, frame(hi));
      let a = start;
      for (let i = start; i <= end; i++) {
        if (i < end && !active[i]) continue;
        if (i - a >= size) found.push([a / 100, i / 100]);
        a = i + 1;
      }
      return found;
    }
    function quiet(start, end) {
      let audible = 0;
      const lo = Math.max(0, frame(start)), hi = Math.min(db.length, frame(end));
      for (let i = lo; i < hi; i++) if (db[i] >= line - 13) audible++;
      return hi > lo && audible <= .08 * (hi - lo);
    }
    function decays(start, end) {
      if (end-start < 15 || start < 0 || end > db.length) return false;
      let drop = 0;
      for (let i = 0; i < 8; i++) drop += db[start+i] - db[end-1-i];
      return drop > 48;
    }
    return { count, gaps, release, quiet, decays };
  }

  // A collapsed pause can create a short extra reading before a long silence.
  // Keep legitimate repeats, including a word repeated after a stop.
  function removeSilentStarts(doc, env) {
    for (const ayah of doc.ayahs) {
      const ws = ayah.words;
      for (let i = ws.length - 2; i >= 0; i--) {
        const a = ws[i], b = ws[i + 1];
        if (a.is_repetition || !b.is_repetition || a.word_index !== b.word_index ||
            b.start - a.end < doc.min_pause || a.end - a.start < doc.min_pause) continue;
        if (!env.quiet(a.start, a.end) || env.count(a.start, a.end) > 3 || env.count(b.start, b.end) < 4) continue;
        ws.splice(i, 1);
        b.is_repetition = false;
      }
    }
  }

  function refineEdges(doc, env) {
    const words = doc.ayahs.flatMap(a => a.words).filter(w => w.start != null).sort((a,b) => a.start - b.start);
    if (!words.length) return;
    const starts = new Set(doc.breath_groups.map(g => g.start_time));
    for (let i = 1; i < words.length; i++) {
      const p = words[i-1], w = words[i];
      if (p.ayah_number === w.ayah_number && !starts.has(w.start) &&
          w.word_index > p.word_index) continue;
      if (w.start - p.end > .8 || env.gaps(p.start, w.end, 45).some(([a,b]) => a < w.start && b >= p.end-.3)) {
        const before = env.gaps(p.start, Math.min(p.end + 1, w.start + .35), 12)
          .find(([a]) => a >= p.start + .1 && env.count(a-.2,a) >= 7 && env.count(a,p.end) <= 18 && (a <= p.end || env.count(p.end,a) >= .75 * frame(a-p.end)));
        if (before) p.end = Math.min(w.start, env.release(before[0], before[1]));
        const after = env.gaps(Math.max(p.end,w.start-.7),w.end,20)
          .find(([,b]) => b < w.end-.1 && env.count(b,b+.18) >= 6 && Math.abs(w.start-b) <= .6);
        if (after) w.start = Math.max(p.end,round(after[1]-.03));
        continue;
      }
      const lo = Math.max(p.start + .04, p.end - .9);
      const hi = Math.min(w.end - .04, w.start + .7);
      const pauses = env.gaps(lo, hi, 11).filter(([a,b]) => a > lo + .01 && b < hi - .01 &&
        a <= w.start + .28 && b >= p.end - .4 && Math.abs(a-p.end) < .8 &&
        env.count(Math.max(p.start,a-.16),a) >= 6 && env.count(b,Math.min(w.end,b+.16)) >= 6);
      const gap = pauses.sort((a,b) => (b[1]-b[0]) - (a[1]-a[0]))[0];
      if (!gap) continue;
      p.end = Math.min(round(gap[1]-.05), env.release(gap[0],gap[1]));
      w.start = round(gap[1] - .03);
    }
    const w = last(words);
    const limit = Math.min(doc.tail_start ?? doc.audio_duration, w.end + .5);
    // A short noise burst after a long decay must not extend the final word.
    const rest = env.gaps(w.start, limit, 18).find(([a,b]) =>
      a > w.start + .1 && env.count(a-.15,a) >= 6 &&
      (env.count(a,limit) <= 16 || (b-a >= .65 && env.count(b,limit) <= 22)));
    if (rest) {
      const [a,b] = rest;
      const release = b-a >= .65 && b < limit ? a + .12 : env.release(a,b);
      w.end = round(Math.min(limit, release));
    }
  }

  function finish(doc, env, sil) {
    refineEdges(doc, env);
    for (const a of doc.ayahs) {
      const ws = a.words.filter(w => w.start != null);
      if (ws.length) { a.start = ws[0].start; a.end = last(ws).end; }
    }
    return M.annotateTeaching(M.regroup(doc, sil, true));
  }

  // Relative first-difference energy gives a level-independent indication
  // of a transition from a sustained low-frequency sound to articulation.
  // Only consider a release next to a compatible junction in the text.
  function junction(left, right) {
    const a = left.replace(/[ۖ-ۭ]/gu, "").trim();
    const b = right.trim();
    if ((/(?:[ًٌٍ][اى]?|نْ?)$/u.test(a) && /^[ينمو]/u.test(b)) || (/مْ?$/u.test(a) && /^م/u.test(b))) return "nasal";
    if (/(?:[اىٰ]|ُو|ِي|هُ)$/u.test(a) && /^[وه]/u.test(b)) return "vowel";
    return null;
  }

  // A short fragment of a verse-final consonant can be decoded as the
  // first word of the next verse, then repeated after the true pause.
  function repairVerseTails(doc, env, texture) {
    let changed = false;
    if (!texture || doc.pattern !== "auto" || doc.recitation_type === "teaching") return false;
    for (let i = 1; i < doc.ayahs.length; i++) {
      const prev = last(doc.ayahs[i-1].words);
      const ws = doc.ayahs[i].words;
      const [a,b,c] = ws;
      if (!prev || !c || prev.is_repetition || a.is_repetition || !b.is_repetition ||
          a.word_index !== 1 || b.word_index !== 1 || c.word_index !== 2 || c.is_repetition ||
          a.word !== b.word || a.start < prev.end || a.start-prev.end > .5 ||
          b.start-a.end < Math.max(.32,doc.min_pause) ||
          !env.gaps(a.end,b.start,18).length) continue;
      // Require evidence of frication or a fading release instead of a
      // second clean voiced onset. Never remove a whole repeated phrase.
      const from = frame(a.start), to = frame(a.end);
      let hiss = 0;
      for (let j = from; j < to; j++) if (texture[j] > .35) hiss++;
      const shortTail = a.start-prev.end <= .04 &&
        a.end-a.start <= Math.min(.58,.55*(b.end-b.start)) &&
        (hiss >= 5 || env.decays(from,to));
      // A held vowel lacks the sustained sibilance present in the real
      // onset. Require evidence in the repeat itself, not just its spelling.
      let sibilants = 0;
      for (let j = frame(b.start); j < frame(b.end); j++) if (texture[j] > 1) sibilants++;
      const heldTail = /[اىٰ]$/u.test(prev.word) && /[سصش]/u.test(b.word) &&
        sibilants >= 5 && hiss < 5 && a.end-prev.end <= 1.2 &&
        !env.gaps(prev.end,a.end,10).length;
      if (!shortTail && !heldTail) continue;
      prev.end = a.end;
      ws.shift();
      b.is_repetition = false;
      changed = true;
    }
    return changed;
  }

  function refineJunctions(doc, env, texture) {
    if (!texture) return;
    for (const {words} of doc.ayahs) {
      // Work backwards so a second consecutive nasal has its full span.
      for (let i = words.length - 1; i > 0; i--) {
        const w = words[i], p = words[i-1];
        if (p.word_index + 1 !== w.word_index || !!w.is_repetition !== !!p.is_repetition ||
            p.end == null || w.start == null || w.start < p.end) continue;
        const gap = w.start - p.end;
        if (gap > .06) {
          // A long vowel may be left unassigned when the decoder skips
          // frames. Fill only a voiced gap, preserving actual pauses.
          if (gap <= .55 && /[اىٰ]$/u.test(p.word) &&
              env.count(p.end,w.start) >= frame(gap) * .8 && !env.gaps(p.end,w.start,6).length)
            p.end = w.start;
          continue;
        }
        const before = words[i-2];
        // When a merged meem precedes a short word ending in noon,
        // both boundaries may sit inside the same nasal sustain. Locate
        // the release before the following fricative as a pair.
        if (before && before.word_index+1 === p.word_index &&
            !!before.is_repetition === !!p.is_repetition &&
            Math.abs(before.end-p.start) <= .04 && junction(before.word,p.word) === "nasal" &&
            /^مّ?ِ?نْ?$/u.test(p.word) && /^[خحعغهأإ]/u.test(w.word) && p.end-p.start < 1.15) {
          const begin = frame(p.start);
          const end = Math.min(frame(w.start+.58),frame(w.end-.24));
          let low = 0;
          for (let j = begin; j < end; j++) {
            if (texture[j] > 0 && texture[j] < .065) low++;
            if (j-begin < 55 || low < .78*(j-begin) || j < frame(w.start-.06)) continue;
            if (!env.decays(j-22,j) || env.gaps(p.start,j/100,8).length) continue;
            const change = round(j/100-.22);
            if (change > p.start+.18 && j/100+.28 < w.end) {
              before.end = p.start = change;
              p.end = w.start = round(j/100+.14);
            }
            break;
          }
        }
        const kind = junction(p.word,w.word);
        if (!kind) continue;
        const start = frame(w.start);
        const stop = Math.min(texture.length-6,frame(w.end-.14),start+(kind === "nasal" ? 190 : 60));
        let held = 0;
        for (let j = start; j < stop; j++) {
          if (texture[j] > 0 && texture[j] < .065) held++;
          else held = Math.max(0,held-2);
          const minHold = kind === "nasal" ? 30 : 18;
          if (held < minHold || j-start < minHold || held < .52*(j-start)) continue;
          let high = 0;
          for (let z = j; z < j+6; z++) if (texture[z] > .075) high++;
          if (high < 4) continue;
          const t = round((j - (kind === "nasal" ? 8 : 5)) / 100);
          if (env.gaps(p.end,t,8).length || env.count(p.end,t) < .65*frame(t-p.end)) break;
          p.end = w.start = t;
          break;
        }
      }
    }
  }

  function refine(doc, env, sil, texture) {
    if (doc.hand_spans?.length || !["auto", "teaching"].includes(doc.pattern)) return doc;
    removeSilentStarts(doc, env);
    refineJunctions(doc, env, texture);
    return finish(doc, env, sil);
  }

  // On a consistent local clock offset, use the verifier as a second
  // estimate, without moving an isolated disagreement or a breath edge.
  function reconcileLag(x, y, env) {
    const shifts = x.map((w,i) => {
      if (!i || w.word !== y[i].word || x[i-1].word !== y[i-1].word ||
          w.word_index !== x[i-1].word_index + 1 ||
          w.start !== x[i-1].end || y[i].start !== y[i-1].end) return 0;
      const delta = y[i].start - w.start;
      if (Math.abs(delta) < .12 || Math.abs(delta) > 1.2 ||
          env.gaps(Math.min(w.start,y[i].start), Math.max(w.start,y[i].start), 8).length) return 0;
      return delta;
    });
    let moved = false;
    for (let i = 1; i < x.length; i++) {
      const d = shifts[i];
      if (!(d * shifts[i-1] > 0 || d * shifts[i+1] > 0)) continue;
      const t = round(x[i].start + .65*d);
      if (t > x[i-1].start + .08 && t < x[i].end - .08) {
        x[i-1].end = x[i].start = t;
        moved = true;
      }
    }
    return moved;
  }

  function verify(doc, other, env, sil) {
    if (!doc.audio_sha256 || doc.audio_sha256 !== other.audio_sha256 || doc.surah_number !== other.surah_number)
      throw new Error("تغيّر التسجيل أثناء التحقق.");
    const check = { engine: "tilawa-lite", status: "checked", corrected: [], differences: [] };
    const peers = new Map(other.ayahs.map(a => [a.ayah_number, a]));
    const signature = ws => ws.map(w => w.word_index).join(",");
    const base = ws => signature(ws.filter(w => !w.is_repetition));
    const candidates = new Set();
    // Resolve only a single internal omission already present in the
    // canonical untimed list. Never infer missing text from sound alone.
    const recovered = new Map();
    for (const a of doc.ayahs) {
      const b = peers.get(a.ayah_number);
      if (!b || !a.words.length || !b.words.length) {
        check.differences.push(a.ayah_number);
        continue;
      }
      const x = a.words, y = b.words;
      if (y.some((w,i) => !Number.isFinite(w.start) || !Number.isFinite(w.end) ||
          w.start < 0 || w.end <= w.start || w.end > doc.audio_duration ||
          (i && w.start < y[i-1].end))) {
        check.differences.push(a.ayah_number);
        continue;
      }
      if (base(x) !== base(y)) {
        check.differences.push(a.ayah_number);
        if (doc.hand_spans?.length || !["auto","teaching"].includes(doc.pattern) ||
            y.length !== x.length + 1 || x.some(w => w.is_repetition) || y.some(w => w.is_repetition) ||
            Math.abs(a.start-b.start) > .4 || Math.abs(a.end-b.end) > .4) continue;
        const j = y.findIndex((w,i) => w.word_index !== x[i]?.word_index);
        if (j <= 0 || j >= x.length || y[j-1].word_index + 1 !== y[j].word_index ||
            y[j].word_index + 1 !== y[j+1].word_index || env.count(y[j].start,y[j].end) < 8) continue;
        const missing = doc.not_timed?.find(w => w.ayah_number === a.ayah_number &&
          w.word_index === y[j].word_index && w.word === y[j].word);
        if (!missing || !x.every((w,i) => {
          const v = y[i < j ? i : i+1];
          return w.word_index === v.word_index && w.word === v.word;
        })) continue;
        recovered.set(a.ayah_number,missing);
        candidates.add(a.ayah_number);
        continue;
      }
      const same = signature(x) === signature(y);
      if (same && x.every((w,i) => Math.abs(w.start-y[i].start) <= .2 && Math.abs(w.end-y[i].end) <= .2)) continue;
      check.differences.push(a.ayah_number);
      if (doc.hand_spans?.length || !["auto","teaching"].includes(doc.pattern)) continue;
      // Only repair an isolated missing turn with a matching initial pass,
      // or a discontinuity for which the second alignment covers actual speech.
      const lost = y.length > x.length && y.some((w,i) => w.is_repetition &&
        w.word_index !== x[i]?.word_index && env.count(w.start,w.end) >= 5);
      const split = x.some((w,i) => i && w.is_repetition && w.word_index === x[i-1].word_index &&
        y.some(v => v.word_index === w.word_index && v.start <= x[i-1].end && v.end >= w.start) &&
        !env.gaps(x[i-1].end, w.start, 12).length && w.start - x[i-1].end > doc.min_pause);
      const uncovered = y.some(w => w.start < a.start - 1 && env.count(w.start, Math.min(w.end,a.start)) >= 10);
      const overrun = a.end > b.end + 1 && x.some((w,i) => y[i] && w.end > y[i].end + 1 && (w.start < y[i].end || (i && w.start - x[i-1].end > 1)));
      // A shifted internal boundary can compress a sustained word to a
      // short fragment. Require agreeing verse edges and continuous speech.
      const compressed = same && Math.abs(a.start-b.start) < .4 && Math.abs(a.end-b.end) < .4 &&
        x.some((w,i) => i && w.start - y[i].start > 1 && w.end - w.start < .5 &&
          x[i-1].end - y[i-1].end > 1 && env.count(y[i].start,w.start) >= .6 * frame(w.start-y[i].start) &&
          y.slice(i,i+2).some(v => v.end - v.start > 1 && env.count(v.start,v.end) >= 50));
      const tail = doc.tail_start != null && a === last(doc.ayahs) && b.end > doc.tail_start &&
        !env.gaps(a.end,b.end-.15,20).length;
      const premature = same && (a.end < b.end-1 || a.start < b.start-1) &&
        (env.gaps(a.end,b.end,30).length || env.gaps(a.start,b.start,30).length ||
          x.some(w => w.end-w.start < .3)) &&
        y.every(w => w.end-w.start >= .08);
      if (premature || compressed || split || (y.length >= x.length && (lost || uncovered || overrun || tail))) candidates.add(a.ayah_number);
      else if (same && doc.model_engine === "tasmee-engine" && reconcileLag(x,y,env))
        (check.blended ||= []).push(a.ayah_number);
    }
    // Validate across neighbouring verses as a unit. Never splice overlapping paths.
    const chosen = a => candidates.has(a.ayah_number) ? peers.get(a.ayah_number) : a;
    let changed;
    do {
      changed = false;
      for (let i = 1; i < doc.ayahs.length; i++) {
        const a = doc.ayahs[i-1], b = doc.ayahs[i];
        if (chosen(a).end > chosen(b).start) {
          for (const v of [a,b]) if (candidates.delete(v.ayah_number)) changed = true;
        }
      }
    } while (changed);
    if (candidates.size || check.blended?.length) {
      for (const a of doc.ayahs) {
        if (!candidates.has(a.ayah_number)) continue;
        const b = peers.get(a.ayah_number);
        a.words = b.words.map(w => ({ ...w }));
        if (recovered.has(a.ayah_number)) {
          a.text = a.words.map(w => w.word).join(" ");
          doc.not_timed = doc.not_timed.filter(w => w !== recovered.get(a.ayah_number));
        }
        check.corrected.push(a.ayah_number);
        if (a === last(doc.ayahs) && doc.tail_start != null && b.end > doc.tail_start) {
          if (other.tail_start != null) doc.tail_start = other.tail_start;
          else delete doc.tail_start;
        }
      }
      doc = finish(doc, env, sil);
    }
    doc.timing_check = check;
    return doc;
  }
  // Final checks need the fitted verse edges and the chosen verifier path.
  function finalize(doc, peer, env, sil, texture) {
    if (doc.hand_spans?.length || !["auto","teaching"].includes(doc.pattern)) return doc;
    let changed = repairVerseTails(doc,env,texture);
    if (doc.model_engine === "tasmee-engine" && peer && doc.timing_check?.status === "checked" &&
        doc.audio_sha256 && peer.audio_sha256 === doc.audio_sha256 && peer.surah_number === doc.surah_number) {
      const peers = new Map(peer.ayahs.map(a => [a.ayah_number,a.words]));
      for (const a of doc.ayahs) {
        const x = a.words, y = peers.get(a.ayah_number);
        if (!y || x.length !== y.length || doc.timing_check.corrected.includes(a.ayah_number)) continue;
        for (let j = 1; j < x.length; j++) {
          const w = x[j], p = x[j-1], v = y[j], u = y[j-1];
          if (w.word !== v.word || p.word !== u.word || w.is_repetition || p.is_repetition ||
              w.word_index !== p.word_index + 1 || p.end !== w.start || u.end !== v.start ||
              Math.abs(p.start-u.start) > .2 || Math.abs(w.end-v.end) > .2 ||
              w.start-v.start < .65 || w.end-w.start >= .85 || v.start <= p.start+.12 ||
              !/(?:[اىو]ء|[نم]ّ)/u.test(w.word) || env.gaps(v.start,w.start,10).length ||
              env.count(v.start,w.start) < .55*frame(w.start-v.start)) continue;
          p.end = w.start = v.start;
          const moved = (doc.timing_check.blended ||= []);
          if (!moved.includes(a.ayah_number)) moved.push(a.ayah_number);
          changed = true;
        }
      }
    }
    return changed ? finish(doc,env,sil) : doc;
  }

  const api = { envelope, refine, verify, finalize };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedTiming = api;
})(typeof self !== "undefined" ? self : this);
