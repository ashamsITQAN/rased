/* Unified AI engine registry and lifecycle manager for Rased.
   Single source of truth for Quran Lab TajweedFormer, Tilawa v5 (Full/Lite), and Tasmee Engine:
   display labels, output folders, short names, key requirement, per-engine speed estimates,
   and a single serialized model turn queue (withModel). */
(function (root) {
  "use strict";

  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const AR = S.AR;
  const RATE = S.RATE;

  const REGISTRY = {
    quranlab: {
      id: "quranlab",
      label: "Quran Lab — TajweedFormer",
      optionLabel: "Quran Lab — TajweedFormer (يتطلب مفتاح)",
      shortName: "tajweedformer",
      outDir: "alignments_tajweedformer",
      requiresKey: true,
      modelEngineId: "quranlab-tajweedformer",
      speed: { fast: 0.095, balanced: 0.11, time: 0.125, review: 0.16 },
    },
    "tilawa-full": {
      id: "tilawa-full",
      label: "Tilawa v5 كامل",
      optionLabel: "Tilawa v5 — كامل Full (أدق · ٦٨ م.ب · بلا مفتاح)",
      shortName: "tilawa_full",
      outDir: "alignments_tilawa_full",
      requiresKey: false,
      modelEngineId: "tilawa-full",
      speed: { fast: 0.12, balanced: 0.14, time: 0.16, review: 0.18 },
    },
    "tilawa-lite": {
      id: "tilawa-lite",
      label: "Tilawa v5 خفيف",
      optionLabel: "Tilawa v5 — خفيف Lite (أسرع · ٢٥ م.ب · بلا مفتاح)",
      shortName: "tilawa_lite",
      outDir: "alignments_tilawa_lite",
      requiresKey: false,
      modelEngineId: "tilawa-lite",
      speed: { fast: 0.08, balanced: 0.10, time: 0.12, review: 0.14 },
    },
    tasmee: {
      id: "tasmee",
      label: "Tasmee Engine (المصحف الذهبي)",
      optionLabel: "Tasmee Engine — محرّك التسميع (المصحف الذهبي · ٢٥ م.ب · بلا مفتاح)",
      shortName: "tasmee",
      outDir: "alignments_tasmee",
      requiresKey: false,
      modelEngineId: "tasmee-engine",
      speed: { fast: 0.14, balanced: 0.16, time: 0.18, review: 0.16 },
    },
  };

  const DEFAULT_OUTDIRS = new Set(Object.values(REGISTRY).map((e) => e.outDir));
  const getMeta = (engId) => REGISTRY[engId] || REGISTRY.quranlab;
  const list = () => Object.values(REGISTRY);
  const defaultOutDir = (engId) => getMeta(engId).outDir;
  const shortName = (engId) => getMeta(engId).shortName;
  const requiresKey = (engId) => !!getMeta(engId).requiresKey;

  // Per-engine runtime instances & speed measurements (never mix speeds across engines)
  let qlClient = null;
  let qlModel = null;
  const tilawaModels = new Map();
  let tasmeeInst = null;
  let qlLoaderP = null;
  let modelTurn = Promise.resolve();
  const ranByEngine = {};

  function withModel(fn) {
    const run = modelTurn.then(fn, fn);
    modelTurn = run.catch(() => {});
    return run;
  }

  function runKey(engId, verify) {
    const id = getMeta(engId).id;
    return verify && id !== "tilawa-lite" ? id + "+lite" : id;
  }

  function recordRun(engId, audioSec, wallSec, verify) {
    const id = runKey(engId, verify);
    const prev = ranByEngine[id] || { audio: 0, secs: 0 };
    if (audioSec > 0 && wallSec > 0) {
      prev.audio += audioSec;
      prev.secs += wallSec;
      ranByEngine[id] = prev;
    }
  }

  function hasMeasuredRun(engId, verify) {
    const r = ranByEngine[runKey(engId, verify)];
    return !!(r && r.audio > 120);
  }

  function estimateRate(engId, speedMode, withReview, verify) {
    const meta = getMeta(engId);
    const measured = ranByEngine[runKey(meta.id, verify)];
    if (measured && measured.audio > 120) return measured.secs / measured.audio;
    const extra = verify && meta.id !== "tilawa-lite" ? estimateRate("tilawa-lite", speedMode, false, false) : 0;
    const sp = meta.speed;
    if (speedMode === "fast") return extra + sp.fast;
    if (speedMode === "balanced") return extra + sp.balanced + (withReview ? sp.review : 0);
    return extra + sp.time + (withReview ? sp.review : 0);
  }

  function loadQuranLabScript() {
    if (qlLoaderP) return qlLoaderP;
    qlLoaderP = new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = "https://web.quranlab.ai/4/loader.js";
      sc.crossOrigin = "anonymous";
      sc.onload = res;
      sc.onerror = () => {
        qlLoaderP = null;
        rej(Object.assign(new Error("loader"), { code: "needs_connection" }));
      };
      document.head.append(sc);
    });
    return qlLoaderP;
  }

  async function ensureTasmee(onProgress) {
    if (tasmeeInst) return tasmeeInst;
    tasmeeInst = await root.TasmeeAdapter.create({ onProgress });
    return tasmeeInst;
  }

  async function ready(engId, hooks) {
    const h = hooks || {};
    const say = h.onStatus || (() => {});
    const prog = h.onProgress || (() => {});
    const id = getMeta(engId).id;

    if (id === "tilawa-full" || id === "tilawa-lite") {
      const tier = id === "tilawa-lite" ? "lite" : "full";
      if (tilawaModels.has(id)) return tilawaModels.get(id);
      say("جارٍ تجهيز Tilawa v5…");
      const instance = await root.TilawaAdapter.create({
        tier,
        onProgress: (p) => {
          if (p.fraction != null && (p.stage === "model" || p.stage === "reference")) prog(p.fraction);
          if (p.message) say(p.message);
        },
      });
      prog(null);
      tilawaModels.set(id, instance);
      return instance;
    }

    if (id === "tasmee") {
      if (tasmeeInst) return tasmeeInst;
      say("جارٍ تجهيز Tasmee Engine (محرّك التسميع)…");
      await ensureTasmee((p) => {
        if (p.fraction != null && p.stage !== "warmup") prog(p.fraction);
        if (p.message) say(p.message);
      });
      prog(null);
      return tasmeeInst;
    }

    // quranlab
    if (qlModel) return qlModel;
    if (!root.QURANLAB_KEY || !/^qlk_v1_/.test(root.QURANLAB_KEY)) {
      if (h.onMissingKey) h.onMissingKey();
      throw Object.assign(new Error("no key"), { code: "invalid_key" });
    }
    say("جارٍ تجهيز النموذج…");
    await loadQuranLabScript();
    qlClient = qlClient || (await root.QuranLab.TajweedClient.create({ key: root.QURANLAB_KEY }));
    await qlClient.prefetch({
      onProgress: (p) => {
        if (p.bytesTotal) {
          prog(p.bytesDone / p.bytesTotal);
          say("تنزيل النموذج لأول مرة: " + AR(Math.round((p.bytesDone / p.bytesTotal) * 100)) + "٪");
        }
      },
    });
    prog(null);
    say("جارٍ فتح النموذج…");
    qlModel = await qlClient.model();
    try {
      await qlModel.reference.fetch();
    } catch (e) { /* units may already be embedded */ }
    return qlModel;
  }

  function refUnits(engId, surah, ayah) {
    const id = getMeta(engId).id;
    if (id === "tilawa-full" || id === "tilawa-lite") {
      if (!tilawaModels.has(id)) throw Object.assign(new Error("نموذج Tilawa v5 غير جاهز بعد."), { code: "no_reference" });
      return tilawaModels.get(id).refUnits(surah, ayah);
    }
    if (id === "tasmee") {
      if (!tasmeeInst) throw Object.assign(new Error("محرّك التسميع غير جاهز بعد."), { code: "no_reference" });
      return tasmeeInst.refUnits(surah, ayah);
    }
    const ref = qlModel && qlModel.reference;
    if (!ref) throw Object.assign(new Error("هذه النسخة من النموذج بلا مرجع للآيات."), { code: "no_reference" });
    return ref.units(surah, ayah);
  }

  async function hearSamples(engId, seg, onSession) {
    const id = getMeta(engId).id;
    if (id === "tilawa-full" || id === "tilawa-lite") {
      return withModel(() => tilawaModels.get(id).hearSamples(seg));
    }
    if (id === "tasmee") {
      return withModel(() => tasmeeInst.hearSamples(seg));
    }
    const heads = await withModel(async () => {
      const s = qlModel.session({ sampleRate: RATE, heads: ["timing_log_probs"] });
      for (let i = 0; i < seg.length; i += RATE * 10) s.push(seg.subarray(i, Math.min(seg.length, i + RATE * 10)));
      const out = await s.finish();
      if (onSession) onSession(s);
      return out;
    });
    const h = heads.get("timing_log_probs");
    return { frames: h.frames, classes: h.classes, values: h.values };
  }

  async function reviewSurah(engId, opts) {
    const id = getMeta(engId).id;
    if (id === "tilawa-full" || id === "tilawa-lite") {
      return tilawaModels.get(id).reviewSurah(opts);
    }
    if (id === "tasmee") {
      return tasmeeInst.reviewSurah(opts);
    }
    return root.TazminReview.review(
      Object.assign({}, opts, {
        model: qlModel,
        client: qlClient,
        withModel,
        engineUrl: new URL("engine.js?v=3", location.href).href,
      })
    );
  }

  function modelEngineId(engId) {
    const id = getMeta(engId).id;
    if (id === "tilawa-full" || id === "tilawa-lite") return tilawaModels.get(id)?.id || id;
    return getMeta(id).modelEngineId;
  }

  function disposeAll(keepTasmee) {
    qlClient = null;
    qlModel = null;
    for (const model of tilawaModels.values()) model.dispose().catch(() => {});
    tilawaModels.clear();
    if (tasmeeInst && !keepTasmee) {
      const old = tasmeeInst;
      tasmeeInst = null;
      old.dispose().catch(() => {});
    }
  }

  /* Safe diagnostic check for ?sample across all engines (never crashes on non-QuranLab models). */
  async function runSample(engId, hooks) {
    const id = getMeta(engId).id;
    const m = await ready(id, hooks);
    if (id === "quranlab") {
      const s = await m.listen({ from: m.sampleClips[0] });
      let text = "";
      for await (const ch of s.chunks) text = ch.decoded.text;
      const d = await qlClient.diagnose();
      return { engine: id, heard: text, diagnose: d };
    }
    return { engine: id, ready: true, modelInfo: m ? m.modelInfo : null };
  }

  const api = {
    REGISTRY,
    DEFAULT_OUTDIRS,
    list,
    getMeta,
    defaultOutDir,
    shortName,
    requiresKey,
    withModel,
    recordRun,
    hasMeasuredRun,
    estimateRate,
    ready,
    ensureTasmee,
    refUnits,
    hearSamples,
    reviewSurah,
    modelEngineId,
    disposeAll,
    runSample,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedEngines = api;
})(typeof self !== "undefined" ? self : this);
