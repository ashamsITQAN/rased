/* Tilawa v5 (@tilawa/core 2.5.1) browser adapter and pure helpers for Rased.
   Runs 100% locally in the browser with no API key (MIT license).
   Used in both the browser (window.TilawaAdapter) and Node unit tests (module.exports). */
(function (root) {
  "use strict";

  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const TILAWA_ESM_URL = "https://esm.sh/@tilawa/core@2.5.1/web?deps=onnxruntime-web@1.30.0";
  const TILAWA_REF_URL = "https://tilawa.dev/v3/reference/ref-v3.json";
  const TILAWA_REF_CACHE = "rased-tilawa-ref";
  const TILAWA_CLASSES = 38;
  const RATE = (S && S.RATE) || 16000;
  const BAR = (S && S.BAR) || 1; // "|" token id in tilawa-atomic-v3

  const MEMORIZATION_CLASSES = new Set([
    "wrong_word",
    "omitted_word",
    "added_word",
    "skipped_passage",
  ]);

  const ERROR_NAMES = {
    wrong_word: "كلمة مختلفة عن الآية",
    omitted_word: "كلمة ساقطة لم تُسمع",
    added_word: "كلمة زائدة",
    skipped_passage: "موضع متجاوَز",
    short_vowel: "حركة قصيرة مخالفة",
    long_vowel: "حرف مد مخالف",
    vowel_length: "طول حركة أو مد",
    missing_shadda: "شدّة غير ظاهرة",
    madd_natural: "قصر مد واجب",
    tafkheem: "تفخيم أو ترقيق",
    ghunna: "غنة",
    qalqalah: "قلقلة",
    consonant_h_ha: "مخرج حرف (إبدال حرف قريب)",
    consonant_ain_hamza: "مخرج حرف (إبدال حرف قريب)",
    consonant_sad_sin: "مخرج حرف (إبدال حرف قريب)",
    consonant_dad_dal: "مخرج حرف (إبدال حرف قريب)",
    consonant_ta_ta: "مخرج حرف (إبدال حرف قريب)",
    consonant_qaf_kaf: "مخرج حرف (إبدال حرف قريب)",
    consonant_dhal_zay: "مخرج حرف (إبدال حرف قريب)",
    consonant_tha_sin: "مخرج حرف (إبدال حرف قريب)",
    consonant_zha_dhal: "مخرج حرف (إبدال حرف قريب)",
    consonant_kha_ha: "مخرج حرف (إبدال حرف قريب)",
    consonant_shin_sin: "مخرج حرف (إبدال حرف قريب)",
  };

  const MADD_RULES = {
    muttasil: "مد متصل",
    lazim: "مد لازم",
    aarid: "مد عارض للسكون",
    muttasil_waqf: "مد متصل موقوف عليه",
  };

  const AR = S ? S.AR : (n) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);

  function buildRefLookup(refAsset) {
    if (!refAsset || !refAsset.inventory || !refAsset.inventory.compact_tokens || !Array.isArray(refAsset.ayahs)) {
      throw new Error("مرجع Tilawa ref-v3 غير صالح.");
    }
    const tokens = refAsset.inventory.compact_tokens;
    const tokenChars = Array.from(tokens);
    const charToId = new Map();
    for (let i = 0; i < tokenChars.length; i++) {
      charToId.set(tokenChars[i], i + 1);
    }
    const map = new Map();
    for (let i = 0; i < refAsset.ayahs.length; i++) {
      const a = refAsset.ayahs[i];
      map.set(a.s + ":" + a.a, a);
    }
    const classes = tokenChars.length + 1;

    return {
      version: refAsset.version || "ref-v3",
      tokens,
      classes,
      units(surah, ayah) {
        const a = map.get(surah + ":" + ayah);
        if (!a) throw new Error("لم أجد الآية " + surah + ":" + ayah + " في مرجع Tilawa.");
        const unitsArr = [];
        const wordsArr = [];
        const pChars = Array.from(a.p || "");
        const offsets = a.o || [];
        const wordCount = (a.w || []).length;
        for (let wi = 0; wi < wordCount; wi++) {
          const oStart = offsets[wi];
          const oEnd = wi + 1 < offsets.length ? offsets[wi + 1] : pChars.length;
          for (let ci = oStart; ci < oEnd; ci++) {
            const id = charToId.get(pChars[ci]) || 0;
            if (id > BAR) {
              unitsArr.push(id);
              wordsArr.push(wi);
            }
          }
        }
        return {
          units: Int32Array.from(unitsArr),
          words: Int32Array.from(wordsArr),
          wordCount,
        };
      },
    };
  }

  function stitchTimingHead(evidenceList, classes) {
    const C = classes || TILAWA_CLASSES;
    const chunks = [];
    let totalFrames = 0;
    for (let i = 0; i < (evidenceList || []).length; i++) {
      const e = evidenceList[i];
      const aux = e && e.heads && e.heads.aux;
      if (!aux || !aux.timing || !(aux.nFrames > 0)) continue;
      const startFrame = Math.max(0, aux.startFrame | 0);
      const nFrames = aux.nFrames | 0;
      chunks.push({ startFrame, nFrames, timing: aux.timing });
      if (startFrame + nFrames > totalFrames) totalFrames = startFrame + nFrames;
    }
    if (totalFrames === 0) {
      return { frames: 0, classes: C, values: new Float32Array(0) };
    }
    const values = new Float32Array(totalFrames * C);
    values.fill(-20);
    for (let f = 0; f < totalFrames; f++) {
      values[f * C] = 0; // blank class default for any unpopulated frame
    }
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i];
      const timing = ch.timing;
      const expectedLen = ch.nFrames * C;
      const copyLen = Math.min(expectedLen, timing.length);
      const base = ch.startFrame * C;
      for (let k = 0; k < copyLen; k++) {
        values[base + k] = timing[k];
      }
    }
    return { frames: totalFrames, classes: C, values };
  }

  function formatMistake(ev, ayahObj, wordsOfAyah) {
    const ws = wordsOfAyah || [];
    const locWord = ev && ev.location ? ev.location.word : 1;
    let w = ws.find((x) => !x.is_repetition && x.word_index === locWord);
    if (!w) w = ws.find((x) => x.word_index === locWord) || ws[0];
    if (!w) {
      w = {
        word_index: locWord || 1,
        word: ev.expected || "",
        start: ayahObj.start != null ? ayahObj.start : 0,
        end: ayahObj.end != null ? ayahObj.end : 0,
      };
    }
    let says = ERROR_NAMES[ev.errorClass] || ev.errorClass;
    if (ev.errorClass === "madd_natural" && ev.madd) {
      const ruleName = MADD_RULES[ev.madd.rule] || ev.madd.rule || "مد";
      const held = typeof ev.madd.held === "number" ? ev.madd.held.toFixed(1) : String(ev.madd.held);
      says += " (" + ruleName + ": قُدّر " + held + " حركة)";
    }
    return {
      ayah_number: ayahObj.ayah_number,
      word_index: w.word_index,
      word: w.word,
      start: w.start,
      end: w.end,
      check: ev.errorClass,
      says,
      ayah_has: ev.expected || null,
      heard: ev.observed || null,
    };
  }

  async function runReview(opts) {
    const { doc, surah, tilawa, tier } = opts;
    const places = [];
    const notChecked = [];
    let checked = 0;
    let wordsChecked = 0;
    let quietWords = 0;

    for await (const { it, a, samples } of S.reviewClips(opts, "Tilawa v5", notChecked)) {
      const session = tilawa.startMemorization({ surah, fromAyah: it.ayah, toAyah: it.ayah }, { pronunciation: true });
      try {
        const chunk = RATE * 10;
        for (let i = 0; i < samples.length; i += chunk) {
          await session.pushAudio(samples.subarray(i, Math.min(samples.length, i + chunk)), RATE);
        }
        await session.end();
        const raw = (session.mistakes && session.mistakes()) || [];
        const seen = new Set();
        const ws = a.words || [];
        checked += 1;
        wordsChecked += ws.length;
        quietWords += it.quiet ? it.quiet.size : 0;

        for (let m = 0; m < raw.length; m++) {
          const ev = raw[m];
          if (!ev || ev.state !== "confirmed") continue;
          const locWord = ev.location ? ev.location.word : -1;
          // On quiet/stop-marked words, skip pronunciation checks (pause changes ending),
          // but still keep memorization mistakes (wrong_word / omitted_word / added_word / skipped_passage).
          if (!MEMORIZATION_CLASSES.has(ev.errorClass) && it.quiet && it.quiet.has(locWord)) continue;
          const key = locWord + ":" + ev.errorClass;
          if (seen.has(key)) continue;
          seen.add(key);
          places.push(formatMistake(ev, a, ws));
        }
      } finally {
        if (session && session.dispose) session.dispose();
      }
    }

    const hasVerifier = !!(tilawa.model && tilawa.model.wordVerifier);
    doc.review = {
      engine: "Tilawa v5 (@tilawa/core 2.5.1, " + (tier || "full") + (hasVerifier ? " + Word Microscope" : "") + "), each ayah a take of its own",
      set: "v5-pronunciation",
      context: tier || "full",
      note: "Automatic feedback from Tilawa v5 can be wrong; it does not replace a qualified teacher.",
      ayahs_checked: checked,
      places_checked: wordsChecked,
      words_left_alone: quietWords,
      not_checked: notChecked,
      places,
    };
    return doc.review;
  }

  async function fetchRefV3(onProgress) {
    const bytes = await S.fetchCachedBytes(TILAWA_REF_URL, TILAWA_REF_CACHE, onProgress, "مرجع Tilawa");
    return JSON.parse(new TextDecoder("utf-8").decode(bytes));
  }

  async function create(opts) {
    const o = opts || {};
    const tier = o.tier === "lite" ? "lite" : "full";
    const onProgress = typeof o.onProgress === "function" ? o.onProgress : null;

    if (onProgress) onProgress({ stage: "sdk", fraction: 0, message: "جارٍ تحميل محرّك Tilawa v5…" });
    const mod = await import(TILAWA_ESM_URL);

    const refAsset = await fetchRefV3((loaded, total, fromCache) => {
      if (onProgress) {
        onProgress({
          stage: "reference",
          fraction: total > 0 ? loaded / total : 0,
          fromCache,
          message: fromCache
            ? "مرجع الآيات ref-v3 جاهز محليًا…"
            : "تنزيل مرجع الآيات ref-v3 لأول مرة: " + AR(Math.round((loaded / Math.max(1, total)) * 100)) + "٪",
        });
      }
    });

    const ref = buildRefLookup(refAsset);
    const tilawa = await mod.createTilawa({
      tier,
      models: "v3",
      reference: refAsset,
      recordEvidence: true,
      telemetry: false,
      onProgress: (p) => {
        if (!onProgress) return;
        const pct = AR(Math.round((p.fraction || 0) * 100)) + "٪";
        let message = "جارٍ تجهيز Tilawa v5…";
        if (p.stage === "model") {
          message = p.fromCache
            ? "تحميل نموذج Tilawa v5 من الذاكرة المحلية…"
            : "تنزيل نموذج Tilawa v5 (" + (tier === "lite" ? "خفيف" : "كامل") + ") لأول مرة: " + pct;
        } else if (p.stage === "warmup") {
          message = "تهيئة نموذج Tilawa v5…";
        }
        onProgress({ stage: p.stage, fraction: p.fraction || 0, fromCache: !!p.fromCache, message });
      },
    });

    return {
      id: "tilawa-" + tier,
      tier,
      modelInfo: {
        id: tilawa.model && tilawa.model.id,
        version: tilawa.model && tilawa.model.version,
        backend: tilawa.model && tilawa.model.backend,
        hasWordVerifier: !!(tilawa.model && tilawa.model.wordVerifier),
      },
      refUnits(surah, ayah) {
        return Promise.resolve(ref.units(surah, ayah));
      },
      async hearSamples(seg) {
        const session = tilawa.startFreeRecitation({ evidenceMs: 5000 });
        try {
          const chunk = RATE * 10;
          for (let i = 0; i < seg.length; i += chunk) {
            await session.pushAudio(seg.subarray(i, Math.min(seg.length, i + chunk)), RATE);
          }
          await session.end();
          return stitchTimingHead(session.evidence(), ref.classes);
        } finally {
          if (session && session.dispose) session.dispose();
        }
      },
      reviewSurah(rOpts) {
        return runReview(Object.assign({}, rOpts, { tilawa, tier }));
      },
      async dispose() {
        await tilawa.dispose();
      },
    };
  }

  const api = {
    ERROR_NAMES,
    buildRefLookup,
    stitchTimingHead,
    formatMistake,
    runReview,
    create,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TilawaAdapter = api;
})(typeof self !== "undefined" ? self : this);
