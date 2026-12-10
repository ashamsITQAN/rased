/* The recitation looked over ayah by ayah with Quran Lab's documented engine (https://sdk.quranlab.ai/docs/engine), the same
   public/engine.js the app runs and tests on the engine vectors: each ayah's audio is a take of its own, the five heads of the
   whole take go to the engine with the thresholds of the loaded model's calibration at the take's context, and only what the
   engine flags at the `strict` set is kept. Nothing here decides anything itself, and there is no number of its own.
   The engine reads a take as one ayah recited once from its start to its stop, so an ayah is looked over only when the
   timing shows it so: every word of it once, in order, and no word of another ayah inside it. And, as in the app, no flag is
   kept inside a word read with a stop that changes its ending: a word with a stop mark, a word the reader stopped on, and the
   last word of an ayah joined to the next.
   What it cannot tell: a word left out or a word added. The engine has no such check. */
(function (root) {
  "use strict";
  const HEADS = ["log_probs", "inter1_log_probs", "timing_log_probs", "attr_qalqalah", "gem"], RATE = 16000;
  const NAMES = { vowel_sub: "حركة مكان حركة", vowel_del: "حركة لم تُسمع", vowel_ins: "حركة زائدة", short_to_long: "حركة قصيرة سُمعت ممدودة", long_to_short: "حرف مد سُمع قصيرًا", cons_sub: "حرف مكان حرف", cons_del: "حرف لم يُسمع", word: "الكلمة لا يوافقها ما سُمع تمامًا" };
  const VOWELS = { a: "فتحة", i: "كسرة", u: "ضمة", aa: "ألف مد", ii: "ياء مد", uu: "واو مد" };
  const STOP = /[ۖ-ۜ]/;
  const ar = (n) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);

  let worker = null, seq = 0; const wait = new Map();
  function engine(job, url) {   // public/engine.js in a worker of its own, so that the page stays responsive
    if (!worker) {
      const src = `importScripts(${JSON.stringify(url)});onmessage=(e)=>{try{postMessage({id:e.data.id,r:TajweedEngine.run(e.data.job)})}catch(x){postMessage({id:e.data.id,err:String(x)})}}`;
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
      worker.onmessage = (e) => { const w = wait.get(e.data.id); wait.delete(e.data.id); if (w) (e.data.err ? w[1](new Error(e.data.err)) : w[0](e.data.r)); };
    }
    return new Promise((res, rej) => { const id = (seq += 1); wait.set(id, [res, rej]); worker.postMessage({ id, job }); });
  }

  /* Which ayat may be looked over, from the timing file: { ayah: { why } } for those that may not, and the words left alone. */
  function plan(doc) {
    const minPause = doc.min_pause || 0.3, all = [];
    doc.ayahs.forEach((a) => (a.words || []).forEach((w) => all.push(w)));
    const groups = doc.breath_groups || [], out = [];
    doc.ayahs.forEach((a, k) => {
      const ws = a.words || [], item = { ayah: a.ayah_number, a, why: null, quiet: new Set() };
      if (!ws.length || a.start == null || (doc.not_timed || []).some((w) => w.ayah_number === a.ayah_number)) item.why = "not_timed";
      // (one printed word may be two in the reference, as يس, and is listed twice with one word_index: not a going back)
      else if (ws.some((w) => w.is_repetition) || ws[0].word_index !== 1 || ws.some((w, i) => i && w.word_index !== ws[i - 1].word_index && w.word_index !== ws[i - 1].word_index + 1)) item.why = "went_back";
      else if (all.some((w) => w.ayah_number !== a.ayah_number && w.end > a.start && w.start < a.end)) item.why = "other_words_inside";
      if (!item.why) {
        ws.forEach((w, i) => {
          if (STOP.test(w.word)) item.quiet.add(w.word_index);
          if (i + 1 < ws.length && ws[i + 1].start - w.end >= minPause - 1e-9) item.quiet.add(w.word_index);   // the reader stopped on it
        });
        const last = ws[ws.length - 1], next = doc.ayahs[k + 1];
        if (next && groups.some((g) => (g.ayah_numbers || []).includes(a.ayah_number) && (g.ayah_numbers || []).includes(next.ayah_number))) item.quiet.add(last.word_index);   // joined to the next
      }
      out.push(item);
    });
    return out;
  }

  /* review({ doc, audio, model, client, surah, engineUrl, onStep, stop }): adds doc.review and returns it. */
  async function review(o) {
    const { doc, audio, model, client, surah } = o, cal = model.calibration, ref = model.reference;
    if (!cal || !ref) return (doc.review = { engine: null, why: !cal ? "no_calibration" : "no_reference" });
    const calJson = JSON.parse(cal.text), context = (await client.diagnose()).context || model.defaultContext;
    const tok = (id) => { const n = model.tokens.name(id); return VOWELS[n] || n; };
    const items = plan(doc), places = [], notChecked = []; let sites = 0, checked = 0, quietWords = 0;
    for (let k = 0; k < items.length; k++) {
      const it = items[k], a = it.a;
      if (o.stop && o.stop()) throw Object.assign(new Error("أُلغي"), { code: "cancelled" });
      if (it.why) { notChecked.push({ ayah_number: it.ayah, why: it.why }); continue; }
      o.onStep && o.onStep("المراجعة: الآية " + ar(it.ayah) + " من " + ar(items.length), k / items.length);
      const from = Math.max(0, Math.round((a.cut_start != null ? a.cut_start : a.start) * RATE)), to = Math.min(audio.length, Math.round((a.cut_end != null ? a.cut_end : a.end) * RATE));
      const samples = await audio.read(from, to - from);
      let ses = null;
      const heads = await (o.withModel || ((f) => f()))(() => { ses = model.session({ sampleRate: RATE, context, heads: HEADS });   // one session at a time (index.html withModel)
        for (let i = 0; i < samples.length; i += RATE * 10) ses.push(samples.subarray(i, Math.min(samples.length, i + RATE * 10)));
        return ses.finish(); });
      try { ses.reportRecited(surah, it.ayah, it.ayah); } catch (e) { /* analytics only */ }
      const hs = {}; for (const name of HEADS) { const h = heads.get(name); if (!h) throw new Error("head " + name + " missing"); hs[name] = { frames: h.frames, classes: h.classes, values: Float32Array.from(h.values) }; }
      const u = await ref.units(surah, it.ayah), ws = a.words, extra = Math.max(0, u.wordCount - ws.length);
      const r = await engine({ heads: hs, calibration: calJson, context, units: Array.from(u.units), words: Array.from(u.words), sets: ["strict"] }, o.engineUrl);
      const wordOf = (w) => ws[Math.max(0, w - extra)];
      checked += 1; quietWords += it.quiet.size;
      const found = new Map();
      r.sites.forEach((st) => {
        const w = wordOf(st.word); if (!w || it.quiet.has(w.word_index)) return; sites += 1;
        const c = st.flagged.strict.site_class; if (!c) return;
        const alt = st.classes[c].alternative;
        found.set(w.word_index, { ayah_number: it.ayah, word_index: w.word_index, word: w.word, start: w.start, end: w.end, check: c, says: NAMES[c] || c, ayah_has: st.window.map(tok).join(" "), heard: alt.length ? alt.map(tok).join(" ") : "لا شيء" });
      });
      r.words.forEach((x) => {
        const w = wordOf(x.word); if (!x.flagged || !x.flagged.strict || !w || it.quiet.has(w.word_index) || found.has(w.word_index)) return;
        found.set(w.word_index, { ayah_number: it.ayah, word_index: w.word_index, word: w.word, start: w.start, end: w.end, check: "word", says: NAMES.word, ayah_has: null, heard: null });
      });
      [...found.values()].sort((x, y) => x.word_index - y.word_index).forEach((p) => places.push(p));
    }
    doc.review = {
      engine: "Quran Lab's documented engine (sdk.quranlab.ai/docs/engine), public/engine.js, each ayah a take of its own",
      set: "strict", context, calibration_sha256: cal.sha256 || null,
      note: "What the model heard against what the ayah has, for a person to listen to. Automatic feedback can be wrong; it does not replace a qualified teacher. It does not tell a word left out or added.",
      ayahs_checked: checked, places_checked: sites, words_left_alone: quietWords, not_checked: notChecked, places,
    };
    return doc.review;
  }
  const WHY = { not_timed: "لم تُزمَّن", went_back: "أعاد القارئ جزءًا منها", other_words_inside: "تداخلت مع آية أخرى" };
  const api = { review, plan, WHY };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.TazminReview = api;
})(typeof self !== "undefined" ? self : this);
