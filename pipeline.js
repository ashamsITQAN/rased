/* Rased timing & multi-stage alignment pipeline (decoupled from DOM).
   Handles surah planning, take-based alignment, teaching detection, repeat rechecking,
   gap closing, stop-word verification, cut mending, and ayah identification by sound. */
(function (root) {
  "use strict";

  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const Timing = typeof require === "function" ? require("./timing.js") : root.RasedTiming;
  const AR = S.AR;
  const RATE = S.RATE;
  const HOP = S.HOP;
  const FRAME_MS = S.FRAME_MS;
  const BAR = S.BAR;

  const TAKE_FRAMES = 15000; // ~5 minutes per take at 20 ms/frame
  const SEARCH = 1500;       // quietest cut search window (±30 s)
  const WIDTH = 2000;        // beam width

  const STAGES = [
    { key: "words", v: 3, name: "أزمنة الكلمات" },
    { key: "sentences", v: 4, name: "الجمل والقص" },
    { key: "recheck", v: 1, name: "مراجعة الإعادات" },
    { key: "auto", v: 4, name: "الإعادات التي فاتت النموذج وسكتات رؤوس الآي" },
    { key: "edges", v: 1, name: "بدايات الإعادات من الصوت" },
    { key: "gaps", v: 1, name: "سدّ الفجوات بين الكلمات" },
    { key: "stops", v: 1, name: "الإعادات التي فاتت التزمين عند الوقفات" },
    { key: "heard", v: 2, name: "السماع الأخير للسكتات داخل الكلمات" },
    { key: "cuts", v: 1, name: "مراجعة حدود المقاطع" },
    { key: "stopword", v: 1, name: "كلمات الوقف التي لم تُسمع" },
    { key: "hiss", v: 1, name: "حدود الجمل فوق وشيش التسجيل" },
  ];

  function create(ctx) {
    const engines = ctx.engines;
    const getEngineId = ctx.getEngineId;
    const getMeta = ctx.getMeta;
    const getWords = ctx.getWords;
    const getSpeedMode = ctx.getSpeedMode;
    const getBackOpt = ctx.getBackOpt;
    const isPaused = ctx.isPaused;
    const isCancelled = ctx.isCancelled;
    const readyHooks = ctx.readyHooks || {};

    const planCache = new Map();
    let verifier;
    function clearPlanCache() {
      planCache.clear();
      verifier?.clearPlanCache();
    }

    const ready = () => engines.ready(getEngineId(), readyHooks);
    const refUnits = (s, a) => engines.refUnits(getEngineId(), s, a);
    const hearSamples = (seg, onSession) => engines.hearSamples(getEngineId(), seg, onSession);
    async function hearHead(audio, t0, t1) {
      const a = Math.max(0, Math.round(t0 * RATE));
      const seg = await audio.read(a, Math.max(1, Math.round(t1 * RATE) - a));
      return hearSamples(seg);
    }

    function flatOf(doc, withBasmala) {
      const f = [];
      if (withBasmala && doc.basmala && doc.basmala.words) {
        doc.basmala.words.forEach((w) => f.push(Object.assign({ ayah_number: 0 }, w)));
      }
      doc.ayahs.forEach((a) => (a.words || []).forEach((w) => { if (w.start != null) f.push(w); }));
      return f.sort((p, q) => p.start - q.start);
    }

    async function plan(surah, basmala, most) {
      const META = getMeta();
      const WORDS = getWords();
      const P = [], pw = [], words = [], list = [];
      for (const [s, a, from, n] of [[113, 1, 1, 1], [16, 98, -4, 4]]) {
        const u = await refUnits(s, a);
        const printed = WORDS.get(s + ":" + a) || [];
        if (u.wordCount !== printed.length) throw new Error("مرجع النموذج لا يطابق كلمات " + s + ":" + a);
        const k0 = from < 0 ? u.wordCount + from : from;
        for (let w = k0; w < k0 + n; w++) {
          const id = words.length;
          words.push({ id, ayah: -1, index: id + 1, text: printed[w] });
          u.units.forEach((x, k) => { if (x !== BAR && u.words[k] === w) { P.push(x); pw.push(id); } });
        }
      }
      if (basmala && surah !== 1 && surah !== 9) list.push([0, 1, 1]);
      for (let a = 1; a <= META.surahs[surah].ayahs; a++) list.push([a, surah, a]);
      for (const [ayah, s, a] of list) {
        if (most && words.length >= most) break;
        const u = await refUnits(s, a);
        const printed = WORDS.get(s + ":" + a) || [];
        const extra = Math.max(0, u.wordCount - printed.length);
        const base = words.length;
        for (let w = 0; w < u.wordCount; w++) {
          const k = Math.max(0, w - extra);
          words.push({ id: base + w, ayah, index: k + 1, text: printed[k] || "" });
        }
        u.units.forEach((id, k) => { if (id === BAR) return; P.push(id); pw.push(base + u.words[k]); });
      }
      return { P, pw, words };
    }

    function getPlan(surah, basmala) {
      const key = getEngineId() + ":" + surah + ":" + !!basmala;
      if (!planCache.has(key)) {
        const pending = plan(surah, !!basmala);
        planCache.set(key, pending);
        pending.catch(() => { if (planCache.get(key) === pending) planCache.delete(key); });
      }
      return planCache.get(key);
    }

    async function surahBySound(file) {
      await ready();
      const META = getMeta();
      const audio = await TazminAudio.openAudio(file);
      const n = Math.min(audio.length, 45 * RATE);
      const seg = await audio.read(0, n);
      const head = await hearSamples(seg);
      const all = [];
      for (let s = 1; s <= 114; s++) {
        const { P, pw, words } = await plan(s, true, 60);
        const { st, unitState } = Tazmin.states(P, pw);
        const at = (k) => unitState[pw.findIndex((x) => words[x].ayah >= k)] - 1;
        const entries = [...new Set([at(0), at(1)])];
        const whole = words[words.length - 1].ayah === META.surahs[s].ayahs && n === audio.length;
        all.push({ s, score: Tazmin.take(head, P, st, { start: 0, last: whole, width: WIDTH, back: 0, entries }).score });
      }
      all.sort((a, b) => b.score - a.score);
      return { surah: all[0].s, next: all[1].s };
    }

    function activeStageKeys(mode, doc) {
      const m = mode || getSpeedMode();
      if (doc.pattern === "auto" || doc.pattern === "teaching" || m === "fast") {
        return new Set(["words", "sentences", "edges", "gaps", "hiss"]);
      }
      if (m === "balanced") return new Set(["words", "sentences", "recheck", "auto", "edges", "gaps", "hiss"]);
      return null;
    }

    function lacking(doc, pauseMs, mode) {
      const had = doc.stages || { words: 1 };
      const allow = activeStageKeys(mode, doc);
      let i = STAGES.findIndex((x) => (!allow || allow.has(x.key)) && (had[x.key] || 0) < x.v);
      if (pauseMs != null && Math.abs((doc.min_pause || 0.3) - pauseMs / 1000) > 1e-9 && (i < 0 || i > 1)) i = 1;
      return i;
    }

    const byHand = (doc) => /manual/.test(doc.method || "") && !Array.isArray(doc.hand_spans) && !doc.stages;
    const stageNames = (i, doc) => {
      const had = (doc && doc.stages) || {};
      return STAGES.slice(i).filter((x, k) => !doc || !k || (had[x.key] || 0) < x.v).map((x) => x.name).join("، ");
    };

    async function alignStretch(file, surah, basmala, cands, t0, t1, audioIn) {
      await ready();
      const pl = await getPlan(surah, basmala);
      const audio = audioIn || (await TazminAudio.openAudio(file));
      const a = Math.max(0, Math.round(t0 * RATE));
      const seg = await audio.read(a, Math.max(1, Math.round(t1 * RATE) - a));
      const head = await hearSamples(seg);
      const at = (f) => a / RATE + (f * FRAME_MS) / 1000;
      const cl = (v) => Math.max(t0, Math.min(t1, v));
      if (!pl.byWord) {
        pl.byWord = new Map();
        pl.P.forEach((unit, i) => {
          const w = pl.words[pl.pw[i]];
          const key = w.ayah + ":" + w.index;
          if (!pl.byWord.has(key)) pl.byWord.set(key, []);
          pl.byWord.get(key).push(unit);
        });
      }
      return cands.map((seq) => {
        const P = [], pw = [];
        seq.forEach((w, j) => {
          for (const unit of pl.byWord.get(w.ayah_number + ":" + w.word_index) || []) {
            P.push(unit);
            pw.push(j);
          }
        });
        if (new Set(pw).size !== seq.length) return { times: seq.map(() => null), score: -Infinity };
        const { st } = Tazmin.states(P, pw);
        const r = Tazmin.take(head, P, st, { start: 0, last: true, width: WIDTH, back: 0 });
        const sp = Tazmin.spoken(r.visits, st, pw);
        return {
          times: seq.map((_, j) => {
            const w = sp.words.find((x) => x.word === j);
            return w ? [cl(at(w.start)), cl(at(w.end))] : null;
          }),
          score: r.score,
        };
      });
    }

    async function alignRepeat(file, surah, basmala, seq, t0, t1) {
      const [r] = await alignStretch(file, surah, basmala, [seq], t0, t1);
      if (r.score === -Infinity && r.times.every((t) => !t)) {
        throw new Error("لم أجد أصوات بعض الكلمات في مرجع النموذج");
      }
      return r.times;
    }

    function fitParts(head, parts) {
      const u = [].concat(...parts);
      const pw = [].concat(...parts.map((p, i) => p.map(() => i)));
      const { st } = Tazmin.states(u, pw);
      return Tazmin.take(head, u, st, { start: 0, last: true, width: WIDTH, back: 0 }).score;
    }
    const bestOf = (v) => v.reduce((b, x, i) => (x > v[b] ? i : b), 0);
    const unitsBefore = (head, uP, uX) =>
      bestOf(uX.map((_, j) => j).concat([uX.length]).map((j) => fitParts(head, j ? [uP, uX.slice(0, j)] : [uP])));

    async function unitsOfWord(doc, w) {
      const pl = await getPlan(doc.surah_number, doc.basmala);
      return pl.P.filter((_, i) => {
        const x = pl.words[pl.pw[i]];
        return x.ayah === w.ayah_number && x.index === w.word_index;
      });
    }

    async function heardTwice(doc, file, audio, d) {
      audio = audio || (await TazminAudio.openAudio(file));
      const flat = flatOf(doc);
      const k = flat.findIndex(
        (w) => w.ayah_number === d.ayah_number && w.word_index === d.word_index && Math.abs(w.start - d.start) < 0.05
      );
      const P = flat[k - 1], X = flat[k], N = flat[k + 1];
      if (k < 1 || !N) return false;
      if (Munajjam.fixedWord(doc.surah_number, P.ayah_number, P.word_index)) return false;
      const uP = await unitsOfWord(doc, P);
      const uX = await unitsOfWord(doc, X);
      const uN = await unitsOfWord(doc, N);
      if (!uP.length || !uX.length || !uN.length) return false;
      const hb = await hearHead(audio, P.start, d.quiet[0]);
      const ha = await hearHead(audio, d.quiet[1], N.end);
      const upTo = unitsBefore(hb, uP, uX);
      const from = bestOf(uX.map((_, j) => fitParts(ha, [uX.slice(j), uN])));
      return (upTo - from) * 2 > uX.length;
    }

    async function findRepeat(doc, file, X, t0, qs, restart, audio) {
      const flat = flatOf(doc, true);
      const xi = flat.findIndex(
        (w) => w.ayah_number === X.ayah_number && w.word_index === X.word_index && Math.abs(w.start - X.start) < 0.05
      );
      if (xi < 0) return null;
      const x = flat[xi], nx = flat[xi + 1];
      const fx = (w) => Munajjam.fixedWord(doc.surah_number, w.ayah_number, w.word_index);
      if (fx(x)) return null;
      const tx = (w) => w.ayah_number * 10000 + w.word_index;
      const before = flat
        .slice(0, xi)
        .filter((w) => !w.is_repetition && !fx(w) && (!x.is_repetition || tx(w) < tx(x)))
        .slice(-15)
        .concat([x]);
      let e = before.length - 1, t1 = x.end, follow = null;
      if (nx && nx.is_repetition && !x.is_repetition) {
        e = before.findIndex((w) => w.ayah_number === nx.ayah_number && w.word_index === nx.word_index) - 1;
      } else if (nx) {
        follow = nx;
        t1 = nx.end;
      }
      if (e < 0 || t1 - t0 < 0.1) return null;
      let js = [];
      for (let j = 0; j <= e; j++) js.push(j);
      if (restart) {
        js = js.filter((j) => before[j].ayah_number === restart.ayah_number && before[j].word_index === restart.word_index);
      }
      if (!js.length) return null;
      const ref = (w) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word });
      const seqs = js.map((j) => before.slice(j, e + 1).map(ref));
      const res = await alignStretch(
        file, doc.surah_number, !!doc.basmala,
        seqs.map((q) => (follow ? q.concat([ref(follow)]) : q)),
        t0, t1, audio
      );
      const stretch = x.end - t0;
      const len = js.map((j) =>
        before.slice(j, e + 1).reduce((a, w) => a + (w === x ? qs - x.start : w.end - w.start), 0)
      );
      const ok = (k) => res[k].times.every((t) => t && t[1] > t[0]);
      let bS = -1, bL = -1;
      js.forEach((_, k) => {
        if (!ok(k)) return;
        if (bS < 0 || res[k].score > res[bS].score) bS = k;
        if (bL < 0 || Math.abs(len[k] - stretch) < Math.abs(len[bL] - stretch)) bL = k;
      });
      if (bS < 0) return null;
      const tm = res[bS].times, n = seqs[bS].length;
      const all = js.map((j, k) => ({
        word: before[j].word,
        n: seqs[k].length,
        score: Math.round(res[k].score),
        len: +len[k].toFixed(2),
        aligned: ok(k) ? +(res[k].times[seqs[k].length - 1][1] - t0).toFixed(2) : null,
      }));
      const replace =
        !!x.is_repetition &&
        (qs <= x.start + 0.02 || !(await heardTwice(doc, file, audio, Object.assign({}, x, { quiet: [qs, t0] }))));
      return {
        all,
        stretch: +stretch.toFixed(2),
        seq: seqs[bS],
        times: tm.slice(0, n),
        next: follow ? Object.assign(ref(follow), { start: follow.start, to: tm[n] }) : null,
        agree: bS === bL,
        byScore: seqs[bS][0],
        byLength: seqs[bL][0],
        replace,
      };
    }

    async function recheckBacks(doc, file, sil, audio, onStep) {
      if (!sil) return doc;
      const dq = Math.min(doc.min_pause || 0.3, 0.3);
      const ref = (w) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word });
      const fx = (w) => Munajjam.fixedWord(doc.surah_number, w.ayah_number, w.word_index);
      const G = doc.breath_groups || [], f0 = flatOf(doc), spans = [];
      G.forEach((g, gi) => {
        if (!g.is_repetition) return;
        let e = g.end_time;
        for (let h = gi; h < G.length; h++) {
          const ws = f0.filter((w) => w.start >= G[h].start_time - 0.02 && w.start < G[h].end_time + 0.02);
          e = G[h].end_time;
          if (ws.length && !ws[ws.length - 1].is_repetition) break;
        }
        spans.push([g.start_time, e]);
      });
      let changed = 0, covered = -1;
      for (const [i, [t0, t1]] of spans.entries()) {
        if (t0 < covered) continue;
        if (onStep) onStep("مراجعة الإعادة " + AR(i + 1) + " من " + AR(spans.length) + "…");
        try {
          const flat = flatOf(doc);
          const text = flat
            .filter((w) => !w.is_repetition)
            .sort((p, q) => p.ayah_number - q.ayah_number || p.word_index - q.word_index);
          const ti = (w) => text.findIndex((x) => x.ayah_number === w.ayah_number && x.word_index === w.word_index);
          const q = sil.quiet(t0 - 30, t0 + 0.02, dq).pop();
          if (!q) continue;
          const s0 = Math.min(q[1], t0);
          if ((doc.hand_spans || []).some(([x, y]) => t1 > x && s0 < y)) continue;
          const k0 = flat.findIndex((w) => w.start >= s0 - 0.02);
          if (k0 <= 0) continue;
          let k = k0 - 1;
          while (k >= 0 && flat[k].is_repetition) k -= 1;
          if (k < 0) continue;
          const P = flat[k];
          const inG = flat.filter((w) => w.start >= s0 - 0.02 && w.start < t1);
          const L = inG[inG.length - 1];
          const first = inG.find((w) => w.is_repetition) || inG[0];
          const pT = ti(P), lT = ti(L);
          if (pT < 0 || lT < pT || fx(first)) continue;
          const F = text.slice(pT + 1, lT + 1);
          const no = (n) => Array(n).fill(false), yes = (n) => Array(n).fill(true);
          const cands = [];
          if (F.length) cands.push({ back: null, after: P, seq: F, rep: no(F.length) });
          const backs = (upto, head, tail, after) =>
            upto.forEach((w, j) => {
              const ch = upto.slice(j);
              if (ch.some(fx)) return;
              cands.push({ back: w, after, seq: head.concat(ch, tail), rep: no(head.length).concat(yes(ch.length), no(tail.length)) });
            });
          backs(text.slice(Math.max(0, pT - 14), pT + 1), [], F, P);
          F.forEach((f, j) => {
            if (j === F.length - 1 || !sil.quiet(f.end, F[j + 1].start, dq).length) return;
            backs(text.slice(Math.max(0, pT + 1 + j - 14), pT + 2 + j), F.slice(0, j + 1), F.slice(j + 1), f);
          });
          const res = await alignStretch(file, doc.surah_number, !!doc.basmala, cands.map((c) => c.seq.map(ref)), s0, t1, audio);
          let b = -1;
          res.forEach((r, c) => {
            if (r.times.every((t) => t && t[1] > t[0]) && (b < 0 || r.score > res[b].score)) b = c;
          });
          if (b < 0) continue;
          covered = t1;
          const C = cands[b], was = first.is_repetition ? first : null, now = C.back, nb = C.rep.filter(Boolean).length;
          const words = C.seq.map((w, j) => Object.assign(ref(w), { start: res[b].times[j][0], end: res[b].times[j][1], is_repetition: C.rep[j] }));
          const same = was && now && was.ayah_number === now.ayah_number && was.word_index === now.word_index;
          if (
            same &&
            words.every((w, j) => {
              const o = inG[j];
              return o && o.ayah_number === w.ayah_number && o.word_index === w.word_index && !!o.is_repetition === w.is_repetition && Math.abs(o.start - w.start) < 0.03 && Math.abs(o.end - w.end) < 0.03;
            })
          ) continue;
          const nd = Munajjam.replaceStretch(doc, s0, t1, words);
          if (!nd) continue;
          if (!same) {
            nd.repeats_added = (nd.repeats_added || []).concat([{
              by: "recheck",
              at: Math.round((words.find((w) => w.is_repetition) || words[0]).start * 1000) / 1000,
              restart: now ? ref(now) : null,
              was: was ? ref(was) : null,
              words: nb,
              inside: ref(C.after),
            }]);
          }
          doc = nd;
          changed += 1;
        } catch (e) { console.warn("[tazmin] recheckBacks", t0, e); }
      }
      return changed ? Munajjam.regroup(doc, sil) : doc;
    }

    async function autoRepeats(doc, getFile, sil, audio, onStep) {
      if (!sil) return doc;
      const seen = new Set(), key = (d) => d.ayah_number + ":" + d.word_index + ":" + d.quiet[0];
      let file = null, n = 0;
      for (;;) {
        const d = Munajjam.doubtsOf(doc, sil).find((x) => !seen.has(key(x)));
        if (!d || n > 1000) break;
        seen.add(key(d));
        n += 1;
        if (onStep) onStep("إعادة محتملة " + AR(n) + ": آية " + AR(d.ayah_number) + "…");
        if ((doc.hand_spans || []).some(([x, y]) => d.end > x && d.start < y)) continue;
        try {
          if (!file) { await ready(); file = await getFile(); }
          const f = await findRepeat(doc, file, d, d.quiet[1], d.quiet[0], null, audio);
          const self = f && f.byScore.ayah_number === d.ayah_number && f.byScore.word_index === d.word_index;
          if (f && (!self || (await heardTwice(doc, file, audio, d)))) {
            doc = Munajjam.addRepeat(doc, d, f.seq, f.times, d.quiet[0], sil, { next: f.next, by: "auto", replace: f.replace });
          } else if (f) {
            doc = Munajjam.ayahStop(doc, d, sil) || Munajjam.noGoingBack(doc, d);
          }
        } catch (e) { console.warn("[tazmin] autoRepeats", d, e); }
      }
      doc.doubts = Munajjam.doubtsOf(doc, sil);
      return doc;
    }

    async function stopWords(doc, getFile, sil, audio, onStep) {
      if (!Munajjam.stopPlaces(doc).length) return doc;
      await ready();
      if (!audio) audio = await TazminAudio.openAudio(await getFile());
      const seen = new Set(), key = (w) => w.ayah_number + ":" + w.word_index + ":" + w.start;
      let dropped = 0, i = 0;
      for (;;) {
        const pl = Munajjam.stopPlaces(doc).find((x) => !seen.has(key(x.X)));
        if (!pl || i > 5000) break;
        const { P, X, end } = pl;
        seen.add(key(X));
        i += 1;
        if (onStep) onStep("كلمات الوقف: " + AR(i) + "…");
        try {
          const uP = await unitsOfWord(doc, P), uX = await unitsOfWord(doc, X);
          if (!uP.length || !uX.length) continue;
          const up = unitsBefore(await hearHead(audio, P.start, end), uP, uX);
          if (up > 1 || up * 2 > uX.length) continue;
          const r = Munajjam.dropWord(doc, { ayah_number: X.ayah_number, word_index: X.word_index, start: X.start }, "model");
          if (r.doc) { doc = r.doc; dropped += 1; }
        } catch (e) { console.warn("[tazmin] stopWords", X, e); }
      }
      if (!dropped) return doc;
      const ws = flatOf(doc);
      (doc.breath_groups || []).forEach((g) => {
        if (!g.is_repetition) return;
        const f = ws.filter((w) => (w.start + w.end) / 2 >= g.start_time && (w.start + w.end) / 2 < g.end_time)[0];
        if (f && !f.is_repetition) g.is_repetition = false;
      });
      doc = Munajjam.regroup(doc, sil);
      if (sil) doc.doubts = Munajjam.doubtsOf(doc, sil);
      return doc;
    }

    async function missedBacks(doc, file, sil, audio, onStep) {
      if (!sil) return doc;
      const ref = (w) => ({ ayah_number: w.ayah_number, word_index: w.word_index, word: w.word });
      const fx = (w) => Munajjam.fixedWord(doc.surah_number, w.ayah_number, w.word_index);
      const starts = (doc.breath_groups || []).filter((g) => !g.is_repetition).map((g) => g.start_time);
      let added = 0;
      for (const [i, t] of starts.entries()) {
        if (onStep) onStep("الإعادات عند الوقفات: الجملة " + AR(i + 1) + " من " + AR(starts.length) + "…");
        try {
          const flat = flatOf(doc), k = flat.findIndex((w) => Math.abs(w.start - t) < 0.03);
          if (k < 1) continue;
          const N = flat[k], N2 = flat[k + 1];
          if (!N2 || N.is_repetition || N2.is_repetition || fx(N)) continue;
          if ((doc.hand_spans || []).some(([x, y]) => N2.end > x && N.start < y)) continue;
          const text = flat
            .filter((w) => !w.is_repetition)
            .sort((p, q) => p.ayah_number - q.ayah_number || p.word_index - q.word_index);
          const ti = text.findIndex((x) => x.ayah_number === N.ayah_number && x.word_index === N.word_index);
          if (ti < 1) continue;
          const cands = [[]];
          for (let j = ti - 1; j >= Math.max(0, ti - 15) && !fx(text[j]); j--) cands.push(text.slice(j, ti));
          const res = await alignStretch(
            file, doc.surah_number, !!doc.basmala,
            cands.map((c) => c.concat([N, N2]).map(ref)), N.start, N2.end, audio
          );
          let b = -1;
          res.forEach((r, c) => {
            if (r.times.every((x) => x && x[1] > x[0]) && (b < 0 || r.score > res[b].score)) b = c;
          });
          if (b <= 0) continue;
          const C = cands[b];
          const words = C.concat([N, N2]).map((w, j) =>
            Object.assign(ref(w), { start: res[b].times[j][0], end: res[b].times[j][1], is_repetition: j < C.length })
          );
          const nd = Munajjam.replaceStretch(doc, N.start, N2.end, words);
          if (!nd) continue;
          nd.repeats_added = (nd.repeats_added || []).concat([{
            by: "auto",
            at: Math.round(words[0].start * 1000) / 1000,
            restart: ref(C[0]),
            was: null,
            words: C.length,
            inside: ref(N),
          }]);
          doc = nd;
          added += 1;
        } catch (e) { console.warn("[tazmin] missedBacks", t, e); }
      }
      return added ? Munajjam.regroup(doc, sil) : doc;
    }

    async function takeCuts(audio, fromS) {
      const out = [];
      let begin = Math.round(((fromS || 0) * RATE) / HOP) * HOP;
      while (audio.length - begin > (TAKE_FRAMES + SEARCH) * HOP) {
        const win = await audio.read(begin + (TAKE_FRAMES - SEARCH) * HOP, 2 * SEARCH * HOP);
        let best = TAKE_FRAMES, bv = Infinity;
        const E = [];
        for (let f = 0; f < 2 * SEARCH; f++) {
          let x = 0;
          for (let i = f * HOP; i < (f + 1) * HOP; i++) x += win[i] * win[i];
          E.push(x);
        }
        for (let j = 0; j + 5 <= E.length; j++) {
          const v = E[j] + E[j + 1] + E[j + 2] + E[j + 3] + E[j + 4];
          if (v < bv) { bv = v; best = TAKE_FRAMES - SEARCH + j + 2; }
        }
        begin += best * HOP;
        out.push(Math.round((begin / RATE) * 1000) / 1000);
      }
      return out;
    }

    async function mendCuts(doc, sil, audio, onStep) {
      if (!sil || doc.take_window === "behind") return doc;
      await ready();
      const cuts = doc.take_cuts || (await takeCuts(audio, 0));
      const dq = Math.min(doc.min_pause || 0.3, 0.3);
      const pl = await getPlan(doc.surah_number, doc.basmala);
      const sig = (ws) => ws.map((w) => w.ayah_number + ":" + w.word_index + (w.is_repetition ? "R" : ""));
      const mended = [];
      for (const [ci, c] of cuts.entries()) {
        if (onStep) onStep("حدود المقاطع: " + AR(ci + 1) + " من " + AR(cuts.length) + "…");
        try {
          const gs = (doc.breath_groups || []).slice().sort((x, y) => x.start_time - y.start_time);
          let g0 = -1;
          gs.forEach((g, i) => { if (g.start_time <= c) g0 = i; });
          while (g0 > 0 && gs[g0].is_repetition) g0 -= 1;
          if (g0 < 0) continue;
          const s0 = gs[g0].start_time, next = cuts[ci + 1] != null ? cuts[ci + 1] : Infinity;
          for (let g1 = gs.findIndex((g) => g.end_time > c); g1 >= 0 && g1 < gs.length && gs[g1].end_time < next; g1++) {
            const s1 = gs[g1].end_time;
            if ((doc.hand_spans || []).some(([x, y]) => s1 > x && s0 < y)) break;
            const flat = flatOf(doc), old = flat.filter((w) => w.start >= s0 - 0.02 && w.start < s1);
            const firsts = old.filter((w) => !w.is_repetition).sort((p, q) => p.ayah_number - q.ayah_number || p.word_index - q.word_index);
            if (!firsts.length || firsts.some((w) => w.ayah_number <= 0)) break;
            const w0 = pl.words.findIndex((x) => x.ayah === firsts[0].ayah_number && x.index === firsts[0].word_index);
            const wl = pl.words.findIndex((x) => x.ayah === firsts[firsts.length - 1].ayah_number && x.index === firsts[firsts.length - 1].word_index);
            if (w0 < 0 || wl < w0) break;
            const idx = [];
            pl.pw.forEach((wi, i) => { if (wi >= w0 && wi <= wl + 40) idx.push(i); });
            const P = idx.map((i) => pl.P[i]), pw = idx.map((i) => pl.pw[i]), { st } = Tazmin.states(P, pw);
            const fixed = new Uint8Array(st.length);
            for (let x = 0; x + 1 < st.length; x++) {
              if (st[x] < 0 && st[x + 1] >= 0) {
                const w = pl.words[pw[st[x + 1]]];
                if (Munajjam.fixedWord(doc.surah_number, w.ayah, w.index)) fixed[x] = 1;
              }
            }
            const head = await hearHead(audio, s0, s1);
            const backAt = new Uint8Array(head.frames);
            sil.quiet(s0, s1, dq).forEach(([x, y]) => {
              for (let f = Math.max(0, Math.floor((x - s0) * 50)); f < Math.min(head.frames, Math.ceil((y + 0.1 - s0) * 50)); f++) backAt[f] = 1;
            });
            const r = Tazmin.take(head, P, st, { start: 0, last: false, width: WIDTH, back: getBackOpt() || 15, fixed, backAt });
            const at = (f) => Math.min(s1, s0 + (f * FRAME_MS) / 1000), seen = new Set();
            const words = Tazmin.spoken(r.visits, st, pw).words.map((w) => {
              const x = pl.words[w.word], k = x.ayah + ":" + x.index, rep = seen.has(k);
              seen.add(k);
              return {
                ayah_number: x.ayah, word_index: x.index,
                word: (old.find((f) => f.ayah_number === x.ayah && f.word_index === x.index) || {}).word || x.text,
                start: at(w.start), end: at(w.end), is_repetition: rep,
              };
            });
            const oL = old[old.length - 1], nL = words[words.length - 1];
            if (!nL || nL.ayah_number !== oL.ayah_number || nL.word_index !== oL.word_index) continue;
            if (sig(old).join() !== sig(words).join()) {
              const nd = Munajjam.replaceStretch(doc, s0, s1, words);
              if (!nd) continue;
              doc = nd;
              mended.push({ cut: c, from: s0, to: s1, ayahs: [firsts[0].ayah_number, nL.ayah_number], before: old.length, after: words.length });
            }
            break;
          }
        } catch (e) { console.warn("[tazmin] mendCuts", c, e); }
      }
      doc.take_cuts = cuts;
      if (!mended.length) return doc;
      doc = Munajjam.regroup(doc, sil);
      doc.cuts_mended = (doc.cuts_mended || []).concat(mended);
      return doc;
    }

    async function istiadhaIn(doc, file) {
      await ready();
      const ref = (w, a) => ({ ayah_number: a == null ? w.ayah_number : a, word_index: w.word_index, word: w.word });
      let t0, t1, seq;
      if (doc.basmala && (doc.basmala.words || []).length) {
        t0 = doc.basmala.start; t1 = doc.basmala.end;
        seq = doc.basmala.words.map((w) => ref(w, 0));
      } else {
        const g = (doc.breath_groups || [])[0];
        if (!g) return true;
        const ws = flatOf(doc).filter((w) => !w.is_repetition && w.start >= g.start_time - 0.02 && w.end <= g.end_time + 0.02);
        t0 = g.start_time; t1 = g.end_time; seq = ws.map((w) => ref(w));
      }
      if (!seq.length || !(t1 > t0)) return true;
      const ist = [1, 2, 3, 4, 5].map((i) => ({ ayah_number: -1, word_index: i, word: "" }));
      const [a, b, c] = await alignStretch(file, doc.surah_number, !!doc.basmala, [seq, ist, ist.concat(seq)], t0, t1);
      if (!isFinite(a.score)) return true;
      return Math.max(b.score, c.score) > a.score;
    }

    async function finishStages(doc, from, getFile, audio, sil, pauseMs, onStep, mode) {
      let d = doc;
      const mark = (k) => {
        d.stages = Object.assign({ words: 1 }, d.stages || {}, { [k]: STAGES.find((x) => x.key === k).v });
      };
      const had = Object.assign({}, doc.stages || {});
      const sig = (x) =>
        JSON.stringify([
          x.ayahs.map((a) => (a.words || []).map((w) => [w.word_index, w.start, w.end, !!w.is_repetition])),
          (x.breath_groups || []).map((g) => [g.start_time, g.end_time, !!g.is_repetition]),
          x.basmala && x.basmala.words ? x.basmala.words.map((w) => [w.start, w.end]) : null,
        ]);
      const s0 = sig(doc), newPause = Math.abs((doc.min_pause || 0.3) - pauseMs / 1000) > 1e-9;
      const allow = activeStageKeys(mode, doc);
      const need = (k) =>
        (had[k] || 0) < STAGES.find((x) => x.key === k).v || (k === "sentences" && newPause) || sig(d) !== s0;
      const at = (i) => {
        const key = STAGES[i].key;
        if (allow && !allow.has(key)) return false;
        return from <= i && (need(key) || (mark(key), false));
      };
      if (at(1)) {
        const mp = pauseMs / 1000, same = Math.abs((d.min_pause || 0.3) - mp) < 1e-9;
        d = Munajjam.regroup(same ? d : Object.assign({}, d, { min_pause: mp }), sil);
        mark("sentences");
      }
      if (at(2)) {
        if ((d.breath_groups || []).some((g) => g.is_repetition)) {
          await ready();
          d = await recheckBacks(d, await getFile(), sil, audio, onStep);
        }
        mark("recheck");
      }
      if (at(3)) { d = await autoRepeats(d, getFile, sil, audio, onStep); mark("auto"); }
      if (at(4)) { d = Munajjam.regroup(d, sil); mark("edges"); }
      if (at(5)) { d = Munajjam.closeGaps(d, sil, doc.hand_spans); mark("gaps"); }
      if (at(6)) { await ready(); d = await missedBacks(d, await getFile(), sil, audio, onStep); mark("stops"); }
      if (at(7)) {
        if (from > 3) delete d.no_going_back;
        d = await autoRepeats(d, getFile, sil, audio, onStep);
        mark("heard");
      }
      if (at(8)) { d = await mendCuts(d, sil, audio, onStep); mark("cuts"); }
      if (at(9)) { d = await stopWords(d, getFile, sil, audio, onStep); mark("stopword"); }
      if (at(10)) { d = Munajjam.closeGaps(Munajjam.regroup(d, sil), sil, doc.hand_spans); mark("hiss"); }
      if ((doc.hand_spans || []).length) {
        const st = d.stages;
        d = Munajjam.keepHand(d, doc, doc.hand_spans);
        d.stages = st;
      }
      return d;
    }

    // A short response can collapse onto the final word in a long recording.
    // Compare both paths on the same isolated audio, preserving genuine partial turns.
    async function checkTeachingTurns(doc, audio, sil, onStep) {
      const index = Munajjam.reviewIndex(Munajjam.toTiers(doc), doc.surah_number);
      if (index.type !== "teaching") return Munajjam.annotateTeaching(doc, index);
      let changed = false;
      for (const { sheikh, repeats } of index.segments) {
        if (!sheikh || repeats.length !== 1) continue;
        const turn = repeats[0];
        if (turn.ayah !== sheikh.ayah || turn.kind === "verse") continue;
        const group = doc.breath_groups.find(g => g.is_repetition &&
          g.start_time === turn.start && g.end_time === turn.end);
        if (!group || group.cut_start == null || group.cut_end == null) continue;
        const ayah = doc.ayahs.find(a => a.ayah_number === turn.ayah);
        const full = ayah.words.filter(w => !w.is_repetition);
        const partial = group.words;
        if (!partial.length || full.length !== sheikh.words.length || partial.length >= full.length ||
            !partial.every((w, i) => w.word_index === full[full.length - partial.length + i].word_index)) continue;
        if (isCancelled()) throw Object.assign(new Error("أُلغي"), { code: "cancelled" });
        onStep("فحص بداية الترديد في الآية " + AR(turn.ayah) + "…", 1);
        const [short, whole] = await alignStretch(null, doc.surah_number, !!doc.basmala,
          [partial, full], group.cut_start, group.cut_end, audio);
        if (!preferFullTurn(short, whole)) continue;
        const words = full.map((w, i) => ({
          ...w, is_repetition: true,
          start: i ? whole.times[i][0] : turn.start,
          end: i === full.length - 1 ? turn.end : whole.times[i][1],
        }));
        if (words.some(w => w.start >= w.end || w.start < turn.start || w.end > turn.end)) continue;
        const next = Munajjam.replaceStretch(doc, turn.start, turn.end, words);
        if (next) { doc = next; changed = true; }
      }
      return changed ? Munajjam.annotateTeaching(Munajjam.regroup(doc, sil)) : Munajjam.annotateTeaching(doc, index);
    }

    async function timeFile(file, surah, o, report, reopen) {
      await ready();
      const META = getMeta();
      const engId = getEngineId();
      const verifyTiming = engId !== "tilawa-lite" && o.verifyTiming !== false;
      // Both passes report progress in [0,1]. Keep the timing bar monotone.
      const share = verifyTiming ? .5 : 1;
      const onStep = (text, progress) => report(text, share * progress);
      const automatic = !o.pattern || o.pattern === "auto";
      const hintTeaching = /معلم|المعلم|ترديد|تحفيظ|أطفال|اطفال|muallim|teaching/i.test((o.reciter || "") + " " + (file.name || ""));
      let isTeaching = o.pattern === "teaching" || (automatic && hintTeaching);
      let effBack = isTeaching ? Math.max(o.back || 12, 28) : o.back;
      const effWidth = isTeaching ? Math.max(WIDTH, 2800) : WIDTH;
      const audio = await TazminAudio.openAudio(file, reopen);
      const base = await getPlan(surah, o.basmala);
      const { P, pw, words } = base;
      const { st, unitState } = Tazmin.states(P, pw);
      const rules = (automatic || o.pattern === "teaching") ? Tazmin.autoRules(base, unitState, surah, { teaching: isTeaching }) : null;
      const entries = rules ? rules.entries : [unitState[pw.findIndex((x) => words[x].ayah >= 0)] - 1];
      const fixed = rules ? null : new Uint8Array(st.length);
      if (fixed) {
        for (let s = 0; s + 1 < st.length; s++) {
          if (st[s] < 0 && st[s + 1] >= 0) {
            const x = words[pw[st[s + 1]]];
            if (Munajjam.fixedWord(surah, x.ayah, x.index)) fixed[s] = 1;
          }
        }
      }
      let tailStart = null;
      const dq = Math.min(o.pauseMs / 1000, 0.3);
      const visits = [], cutsAt = [];
      let state = 0, begin = Math.round((o.fromS * RATE) / HOP) * HOP, k = 0;
      if (!Number.isFinite(begin) || begin < 0 || begin >= audio.length) throw new Error("وقت البداية خارج مدة التسجيل.");
      const levels = new Array(begin / 160).fill(-120);
      const rms = new Float32Array(Math.floor(audio.length / 160)).fill(-120);
      const texture = new Float32Array(rms.length);
      const takes = Math.max(1, Math.ceil((audio.length - begin) / HOP / TAKE_FRAMES));
      while (begin < audio.length) {
        while (isPaused() && !isCancelled()) await new Promise((r) => setTimeout(r, 300));
        if (isCancelled()) throw Object.assign(new Error("أُلغي"), { code: "cancelled" });
        const left = audio.length - begin, last = left <= (TAKE_FRAMES + SEARCH) * HOP;
        let seg;
        if (last) seg = await audio.read(begin, left);
        else {
          const win = await audio.read(begin, (TAKE_FRAMES + SEARCH) * HOP);
          let best = TAKE_FRAMES, bv = Infinity;
          const e = (f) => { let s = 0; for (let i = f * HOP; i < (f + 1) * HOP; i++) s += win[i] * win[i]; return s; };
          const E = [];
          for (let f = TAKE_FRAMES - SEARCH; f < TAKE_FRAMES + SEARCH; f++) E.push(e(f));
          for (let j = 0; j + 5 <= E.length; j++) {
            const v = E[j] + E[j + 1] + E[j + 2] + E[j + 3] + E[j + 4];
            if (v < bv) { bv = v; best = TAKE_FRAMES - SEARCH + j + 2; }
          }
          seg = win.subarray(0, best * HOP);
        }
        for (let i = 0; i + 160 <= seg.length; i += 160) {
          let m = 0, energy = 0, variation = 0;
          for (let j = i; j < i + 160; j++) {
            const v = Math.abs(seg[j]);
            energy += v * v;
            if (j > i) variation += (seg[j] - seg[j-1]) ** 2;
            if (v > m) m = v;
          }
          texture[levels.length] = variation / (energy + 1e-12);
          rms[levels.length] = 10 * Math.log10(energy / 160 + 1e-12);
          levels.push(Math.max(-120, 20 * Math.log10(m + 1e-12)));
        }
        k += 1;
        onStep("المقطع " + AR(k) + " من نحو " + AR(takes) + ": النموذج يسمع…", Math.min(1, begin / audio.length));
        let session = null;
        const head = await hearSamples(seg, (s) => { session = s; });
        onStep("المقطع " + AR(k) + ": حساب الأزمنة…", Math.min(1, begin / audio.length));
        let quietAt = null;
        if (effBack && (o.pattern === "stops" || rules)) {
          const sil = Munajjam.silences(levels), t0 = begin / RATE;
          quietAt = new Uint8Array(head.frames);
          if (sil) {
            sil.quiet(t0, t0 + seg.length / RATE, dq).forEach(([a, b]) => {
              for (let f = Math.max(0, Math.floor((a - t0) * 50)); f < Math.min(head.frames, Math.ceil((b + 0.1 - t0) * 50)); f++) quietAt[f] = 1;
            });
          } else {
            quietAt = null;
          }
        }
        const r = Tazmin.take(head, P, st, {
          start: state, last, width: effWidth, back: effBack, fixed,
          backAt: o.pattern === "stops" ? quietAt : null,
          quietAt: rules ? quietAt : null,
          rules,
          entries: state === 0 ? entries : null,
        });
        if (automatic && !isTeaching && !last && k === 1) {
          const sp1 = Tazmin.spoken(r.visits, st, pw).words;
          const rep1 = sp1.filter((w) => w.back).length;
          if (sp1.length >= 4 && rep1 / sp1.length >= 0.2) {
            isTeaching = true;
            if (rules) rules.teaching = true;
            effBack = Math.max(effBack, 28);
          }
        }
        if (r.tailAt != null) tailStart = (begin + r.tailAt * HOP) / RATE;
        const off = begin / HOP;
        r.visits.forEach(([s, a, b]) => visits.push([s, off + a, off + b]));
        const ay = r.visits.filter((v) => st[v[0]] >= 0).map((v) => words[pw[st[v[0]]]].ayah).filter((a) => a > 0);
        if (ay.length && session) {
          try { session.reportRecited(surah, Math.min(...ay), Math.max(...ay)); }
          catch (e) { console.warn("[tazmin] reportRecited", e); }
        }
        state = r.end;
        begin += seg.length;
        if (last) break;
        cutsAt.push(Math.round((begin / RATE) * 1000) / 1000);
      }
      const sp = Tazmin.spoken(visits, st, pw);
      const ms = (f) => f * FRAME_MS;
      const spoken = sp.words.map((w) => ({ ...words[w.word], start: ms(w.start), end: ms(w.end), back: w.back }));
      const got = new Set(sp.words.map((w) => w.word));
      const notTimed = words.filter((w, i) => w.ayah >= (rules ? 1 : 0) && !got.has(i));
      if (!spoken.some((w) => w.ayah > 0)) throw new Error("تعذّرت مطابقة الآيات. تحقّق من الصوت والسورة.");
      onStep("بصمة الملف (SHA-256)…", 1);
      const sha = await TazminAudio.sha256(file, null, reopen);
      const recMode = o.recording === "auto" ? Munajjam.detectRecording(levels) : { mode: o.recording, decayDbPerSec: null };
      let doc = Munajjam.build({
        surah, tailStart,
        pattern: isTeaching ? "teaching" : o.pattern || "auto",
        surahName: META.surahs[surah].name,
        reciter: o.reciter, reciterCode: o.reciterCode,
        audioFile: file.name, sha256: sha, spoken, levels,
        pauseMs: o.pauseMs, notTimed, durationMs: audio.duration * 1000,
        recording: recMode.mode, leadMs: o.leadMs,
      });
      doc.recording_detected = o.recording === "auto" ? "auto" : "manual";
      if (o.recording === "auto" && recMode.decayDbPerSec != null) doc.decay_db_per_sec = recMode.decayDbPerSec;
      doc.stages = { words: STAGES[0].v, sentences: STAGES[1].v };
      doc.take_cuts = cutsAt;
      doc.take_window = "behind";
      doc.model_engine = engines.modelEngineId(engId);
      const sil = Munajjam.silences(levels);
      doc = await finishStages(doc, 2, async () => file, audio, sil, o.pauseMs, (t) => onStep(t, 1), o.speedMode);
      doc = (automatic || isTeaching) && o.speedMode !== "fast"
        ? await checkTeachingTurns(doc, audio, sil, onStep)
        : Munajjam.annotateTeaching(doc);
      const env = Timing.envelope(rms);
      doc = Timing.refine(doc, env, sil, texture);
      let peer;
      if (verifyTiming) {
        report("التحقق من التوقيت باستخدام Tilawa Lite…", share);
        verifier ||= create({ ...ctx, getEngineId: () => "tilawa-lite" });
        try {
          peer = await verifier.timeFile(file, surah, { ...o, verifyTiming: false, review: false },
            (text, value) => report("التحقق من التوقيت · " + text, share + (1 - share) * value), reopen);
        } catch (error) {
          if (isCancelled() || error.code === "cancelled" || error.code === "file_changed") throw error;
          console.warn("[rased] Tilawa Lite verification unavailable", error);
          doc.timing_check = { engine: "tilawa-lite", status: "unavailable" };
          report("تعذّر التحقق، بقي التزمين الأساسي.", 1);
        }
        if (peer) doc = Timing.verify(doc, peer, env, sil);
      }
      if (isCancelled()) throw Object.assign(new Error("أُلغي"), { code: "cancelled" });
      doc = Timing.finalize(doc, peer, env, sil, texture);
      if (o.review && o.speedMode !== "fast") {
        await engines.reviewSurah(engId, {
          doc, audio, surah, onStep: report,
          stop: isCancelled,
          planFn: TazminReview.plan,
        });
      }
      return doc;
    }

    return {
      STAGES,
      clearPlanCache,
      lacking,
      byHand,
      stageNames,
      surahBySound,
      timeFile,
      finishStages,
      alignRepeat,
      findRepeat,
      istiadhaIn,
    };
  }

  function preferFullTurn(short, whole) {
    const complete = result => Number.isFinite(result.score) && result.times.length > 0 &&
      result.times.every((span, i) => span && span[1] > span[0] && (!i || span[0] >= result.times[i - 1][1]));
    return complete(short) && complete(whole) && whole.score > short.score;
  }
  const api = { STAGES, create };
  if (typeof module !== "undefined" && module.exports) api.preferFullTurn = preferFullTurn;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedPipeline = api;
})(typeof self !== "undefined" ? self : this);
