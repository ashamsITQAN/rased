/* Main UI controller for Rased (راصد).
   Wires RasedShared, RasedEngines, RasedStorage, RasedPipeline, RasedTasmeeUI,
   RasedExport, RasedKey, TazminEditor, TazminAudio, Mp3Header, and Munajjam. */
(function () {
  "use strict";

  const S = window.RasedShared;
  const Engines = window.RasedEngines;
  const Storage = window.RasedStorage;
  const $ = (s) => document.querySelector(s);
  const AR = S.AR;
  const digits = S.digits;
  const sss = S.sss;
  const hm = S.hm;
  const hms = S.hms;

  const AUDIO = /\.(wav|mp3|m4a|flac|ogg|opus|aac|wma)$/i;
  const KEY_META_STORE = "rased.qlKeyMeta";
  const KEY_FALLBACK_STORE = "rased.qlKeyFallback";
  const THEME_STORE = "rased.theme";
  const DATA_URL = "https://mobin.app/data/";

  let META = null;
  let WORDS = null;
  let dirHandle = null;
  let singleFile = null;
  let singleFileHandle = null;
  let singleSaveDir = null;
  let queue = [];
  let paused = false;
  let cancelled = false;
  let busy = false;
  let editor = null;
  let pendingKeyReset = false;
  let folderGen = 0;
  let lastDirCandidate = null;
  let lastClickedQueueName = null;
  let expCtx = null;
  let savePlanResolver = null;
  let savePrefs = {
    formats: ["qua-v2"],
    subScope: "groups",
    csvScope: "groups",
    useCuts: true,
  };
  let keyState = { key: "", meta: null, check: null, source: "quranlab-key.js", reveal: false, busy: false, migrationError: "" };

  const currentEngine = () => ($("#engine") && $("#engine").value) || "quranlab";
  const currentSpeed = () => ($("#speedmode") && $("#speedmode").value) || "full";
  const defaultOutDir = (eng) => Engines.defaultOutDir(eng || currentEngine());
  const resolvedOutName = () => (($("#outname") && $("#outname").value) || "").trim() || defaultOutDir();
  const say = (t) => { $("#status").textContent = t; };

  const opts = () => ({
    pattern: $("#pattern").value,
    reciter: $("#reciter").value.trim(),
    reciterCode: $("#rcode").value.trim(),
    pauseMs: Math.round(Math.max(0.05, +$("#pause").value || 0.3) * 1000),
    back: Math.max(0, Math.min(40, Math.round(+$("#back").value || 0))),
    fromS: Math.max(0, +$("#from").value || 0),
    basmala: $("#basmala").checked,
    recording: $("#rec").value,
    leadMs: Math.round(Math.max(0, +$("#lead").value || 0) * 1000),
    review: $("#rv").checked,
    verifyTiming: $("#verifytiming").checked,
    speedMode: currentSpeed(),
  });

  function nameCfg(surah, overrides) {
    const o = overrides || {};
    return {
      tpl: o.tpl != null ? o.tpl : (($("#filetpl") && $("#filetpl").value) || "{surah}_{name}_{reciter}"),
      surahName: o.surahName != null ? o.surahName : (META && META.surahs && META.surahs[surah] ? META.surahs[surah].name : "surah"),
      reciter: o.reciter != null ? o.reciter : ($("#reciter") ? $("#reciter").value : ""),
      code: o.code != null ? o.code : ($("#rcode") ? $("#rcode").value : ""),
      model: o.model != null ? o.model : Engines.shortName(currentEngine()),
      audioFile: o.audioFile != null ? o.audioFile : "",
    };
  }

  const outBase = (n, overrides) => Storage.outBase(n, nameCfg(n, overrides));

  function activeFormatIds() {
    const valid = new Set(RasedExport.FORMATS.map((f) => f.id));
    const filtered = (savePrefs.formats || []).filter((id) => valid.has(id));
    return filtered.length ? filtered : ["qua-v2"];
  }

  function formatSummaryLabel(ids) {
    const list = ids || activeFormatIds();
    const names = list.map((id) => {
      const f = RasedExport.FORMATS.find((x) => x.id === id);
      return f ? f.name.split("(")[0].trim() : id;
    });
    return names.length <= 2 ? names.join(" + ") : names[0] + " + " + AR(names.length - 1) + " صيغ";
  }

  const outputOpts = (surah, overrides) => {
    const o = overrides || {};
    return {
      existingName: o.existingName || null,
      existingBase: o.existingBase || null,
      formats: o.formats || activeFormatIds(),
      nameCfg: nameCfg(surah, o),
      csvScope: o.csvScope || (($("#csvscope") && $("#csvscope").value) || savePrefs.csvScope || "groups"),
      subScope: o.subScope || savePrefs.subScope || "groups",
      useCuts: o.useCuts != null ? o.useCuts : savePrefs.useCuts !== false,
      makeExport: exportPrepared,
    };
  };

  function prog(el, v) {
    const p = $(el);
    const wrap = $(el + "wrap");
    const pct = $(el + "pct");
    if (v == null) {
      if (wrap) wrap.hidden = true;
      p.hidden = true;
    } else {
      const val = Math.max(0, Math.min(1, Number(v) || 0));
      if (wrap) wrap.hidden = false;
      p.hidden = false;
      p.value = val;
      if (pct) pct.textContent = AR(Math.round(val * 100)) + "٪";
    }
  }

  const qlWords = {
    needs_connection: "اتصل بالإنترنت ثم حاول مرة أخرى.",
    invalid_key: "مفتاح Quran Lab غير مضبوط أو غير صالح. افتح «⚙ الإعدادات» والصق المفتاح أو نص الإعداد الكامل.",
    download_failed: "تعذّر تنزيل النموذج الآن؛ حاول لاحقًا.",
  };

  const qlSay = (e) =>
    (e && e.name === "NotReadableError"
      ? "تعذّرت قراءة الملف بعد عدة محاولات: قد يكون برنامج آخر يغيّره (مثل Dropbox أو OneDrive) أو انفصل القرص. اضغط «ابدأ» مرة أخرى لتُعاد هذه السورة وحدها."
      : e && e.code === "file_changed"
        ? e.message + " اضغط «ابدأ» مرة أخرى لتُعاد."
        : null) ||
    (e && qlWords[e.code]) ||
    "تعذّر" + (e && e.code ? " (" + e.code + ")" : "") + (e && e.message ? ": " + e.message : ".");

  // Pipeline & Tasmee UI modules
  const tasmeeUI = window.RasedTasmeeUI.mount({
    getMeta: () => META,
    getWords: () => WORDS,
    ensureTasmee: (onProgress) => Engines.ensureTasmee(onProgress),
  });

  const pipeline = window.RasedPipeline.create({
    engines: Engines,
    getEngineId: currentEngine,
    getMeta: () => META,
    getWords: () => WORDS,
    getSpeedMode: currentSpeed,
    getBackOpt: () => opts().back,
    isPaused: () => paused,
    isCancelled: () => cancelled,
    readyHooks: {
      onStatus: say,
      onProgress: (v) => prog("#prog", v),
      onMissingKey: () => { $("#keybanner").hidden = false; },
    },
  });

  const STAGES = pipeline.STAGES;

  // Output directory & preview helpers
  function syncOutDirForEngine(eng) {
    const el = $("#outname");
    if (!el) return;
    const cur = el.value.trim();
    if (!cur || Engines.DEFAULT_OUTDIRS.has(cur)) el.value = defaultOutDir(eng);
  }

  function updateSavePreview() {
    const pv = $("#savepreview");
    const fmts = activeFormatIds();
    if ($("#setdefaultfmts")) $("#setdefaultfmts").textContent = formatSummaryLabel(fmts);
    if (pv) {
      const folder = resolvedOutName();
      const sampleAudio = (singleFile && singleFile.name) || (queue[0] && queue[0].name) || "001.mp3";
      const sampleSurah = (+($("#surah") && $("#surah").value)) || (queue[0] && queue[0].surah) || 1;
      const sName = META && META.surahs && META.surahs[sampleSurah] ? META.surahs[sampleSurah].name : "الفاتحة";
      const base = outBase(sampleSurah, { surahName: sName, audioFile: sampleAudio });
      const planned = Storage.planFormatFilenames(sampleSurah, base, fmts, RasedExport.FORMATS);
      pv.textContent = "معاينة الحفظ (" + AR(planned.length) + " فقط): " + folder + " / " + planned.map((x) => x.filename).join("  +  ");
    }
    const osi = $("#onesaveinfo");
    if (osi) {
      const target = singleSaveDir || dirHandle;
      osi.textContent = target
        ? "✓ الحفظ بجوار MP3 في: " + target.name + " / " + resolvedOutName()
        : window.showDirectoryPicker
          ? "⚠ سيُطلب السماح بمجلد MP3 للحفظ بجواره في «" + resolvedOutName() + "»"
          : "لم يُختر مجلد (سيُنزّل عبر المتصفح)";
    }
  }

  async function refreshPermBanner() {
    const banner = $("#permbanner");
    if (!banner) return;
    if (!window.showDirectoryPicker) {
      banner.hidden = true;
      return;
    }
    const activeDir = dirHandle || singleSaveDir;
    if (activeDir && (await Storage.queryWritePermission(activeDir))) {
      banner.hidden = true;
      return;
    }
    banner.hidden = false;
    const titleEl = $("#permtitle");
    const grantBtn = $("#permgrant");
    const otherBtn = $("#permpickother");
    if (activeDir) {
      if (titleEl) titleEl.textContent = "🔓 امنح إذن التعديل على المجلد «" + activeDir.name + "»";
      if (grantBtn) grantBtn.textContent = "🔓 السماح بالتعديل على «" + activeDir.name + "»";
      if (otherBtn) otherBtn.hidden = false;
    } else if (singleFile) {
      if (titleEl) titleEl.textContent = "🔓 اختر مجلد ملف MP3 للسماح بالحفظ بجواره مباشرة";
      if (grantBtn) grantBtn.textContent = "🔓 السماح بالحفظ بجوار «" + singleFile.name + "»";
      if (otherBtn) otherBtn.hidden = true;
    } else if (lastDirCandidate && lastDirCandidate.name) {
      if (titleEl) titleEl.textContent = "🔓 السماح بالتعديل على مجلد المصحف السابق «" + lastDirCandidate.name + "»";
      if (grantBtn) grantBtn.textContent = "🔓 السماح بالتعديل على «" + lastDirCandidate.name + "» واستئناف العمل";
      if (otherBtn) otherBtn.hidden = false;
    } else {
      if (titleEl) titleEl.textContent = "🔓 السماح بحفظ التزمين والجدول بجوار ملفات MP3 مباشرة";
      if (grantBtn) grantBtn.textContent = "🔓 اختيار مجلد MP3 والسماح بالتعديل";
      if (otherBtn) otherBtn.hidden = true;
    }
  }

  function updatePermUI(granted) {
    const btn = $("#permbtn");
    if (!btn) return;
    if (!dirHandle) { btn.hidden = true; return; }
    btn.hidden = false;
    if (granted) {
      btn.textContent = "✓ إذن الحفظ مفعّل";
      btn.className = "ghost sm";
    } else {
      btn.textContent = "🔓 امنح إذن التعديل على الملفات";
      btn.className = "main sm";
    }
  }

  function updateEngineUI() {
    const eng = currentEngine();
    const spd = currentSpeed();
    if ($("#setengine") && $("#setengine").value !== eng) $("#setengine").value = eng;
    if ($("#setspeedmode") && $("#setspeedmode").value !== spd) $("#setspeedmode").value = spd;
    const info = $("#engineinfo");
    const reqNote = $("#keyreqnote");
    const spdTag = spd === "fast" ? " · تفريغ سريع (بلا مراجعة)" : spd === "balanced" ? " · متوازن" : "";
    $("#verifytiming").disabled = busy || eng === "tilawa-lite";
    $("#verifyhint").textContent = eng === "tilawa-lite" ? "هو النموذج الأساسي حاليًا، فلا يُعاد تشغيله." :
      "تشغيل محلي إضافي لفحص الحدود والترديد. يحتاج تنزيل النموذج مرة واحدة.";
    const meta = Engines.getMeta(eng);
    if (meta.requiresKey) {
      if (info) info.textContent = "مفتاح Quran Lab + المحرك الموثَّق" + spdTag;
      if (reqNote) reqNote.textContent = "";
    } else {
      if (info) info.textContent = "✓ " + meta.label + " · بلا مفتاح" + spdTag;
      if (reqNote) reqNote.textContent = "(مطلوب فقط عند اختيار نموذج Quran Lab)";
    }
  }

  // Time estimation helpers (per-engine measured speed)
  async function lengthOf(file) {
    try {
      const duration = await TazminAudio.wavSeconds(file);
      if (duration) return duration;
    } catch { /* fall back to media metadata */ }
    return new Promise((res) => {
      const a = new Audio();
      const url = URL.createObjectURL(file);
      let settled = false;
      const timer = setTimeout(() => done(0), 15000);
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        a.removeAttribute("src");
        res(v);
      };
      a.preload = "metadata";
      a.onloadedmetadata = () => done(isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => done(0);
      a.src = url;
    });
  }

  const activeRate = () => Engines.estimateRate(currentEngine(), currentSpeed(), $("#rv").checked, $("#verifytiming").checked);

  function defaultSelected(q) {
    if (!q || !q.surah) return false;
    const skip = !$("#skip") || $("#skip").checked;
    if (q.state === "had" || q.state === "done") return !skip;
    return true;
  }

  function isQueuedForRun(q, onlyOld) {
    if (!q || !q.surah) return false;
    if (q.state === "run") return !q.finishing;
    if (!q.selected) return false;
    if (onlyOld === true) return q.state === "old";
    return true;
  }

  function paintEta(run) {
    if (!queue.length) { $("#eta").textContent = ""; return; }
    const todo = queue.filter((q) =>
      q.surah &&
      (q.state === "run" ? !q.finishing : !!q.selected)
    );
    const all = queue.reduce((s, q) => s + (q.len || 0), 0);
    const left = todo.reduce((s, q) => s + (q.len || 0) * (q.state === "run" ? 1 - (q.part || 0) : 1), 0);
    const unknown = queue.some((q) => q.len == null) ? " (جارٍ حساب مدة الملفات…)" : "";
    const engId = currentEngine();
    const r = activeRate();
    let t =
      "⏱ في المجلد " + hm(all) + " صوت" + unknown +
      ". المتبقي للتزمين " + hm(left) + " صوت، ويستغرق نحو " + hm(left * r) +
      ($("#rv").checked ? " مع المراجعة" : " بلا مراجعة") +
      (Engines.hasMeasuredRun(engId, $("#verifytiming").checked) ? " (بسرعة هذا التشغيل)" : " (تقدير أولي للنموذج)");
    if (run) {
      const el = (performance.now() - run) / 1000;
      t += " · مضى " + hm(el) + " · ينتهي نحو الساعة " +
        new Date(Date.now() + left * r * 1000).toLocaleTimeString("ar-EG", { hour: "numeric", minute: "2-digit" });
    }
    $("#eta").textContent = t + ".";
  }

  /* Theme switcher (auto / light / dark) */
  const THEMES = [["auto", "◐ تلقائي"], ["light", "☀ فاتح"], ["dark", "☾ داكن"]];
  function currentTheme() {
    try { const t = localStorage.getItem(THEME_STORE); return t === "light" || t === "dark" ? t : "auto"; }
    catch (e) { return "auto"; }
  }
  function applyTheme(t) {
    if (t === "light" || t === "dark") document.documentElement.setAttribute("data-theme", t);
    else document.documentElement.removeAttribute("data-theme");
    const entry = THEMES.find((x) => x[0] === t) || THEMES[0];
    $("#themebtn").textContent = entry[1];
    try { if (t === "auto") localStorage.removeItem(THEME_STORE); else localStorage.setItem(THEME_STORE, t); } catch (e) {}
  }
  applyTheme(currentTheme());
  $("#themebtn").onclick = () => {
    const i = THEMES.findIndex((x) => x[0] === currentTheme());
    applyTheme(THEMES[(i + 1) % THEMES.length][0]);
  };

  /* Smart Quran Lab Key Management */
  function readSavedMeta(key) {
    if (!key) return null;
    try { return JSON.parse(localStorage.getItem(KEY_META_STORE) || "{}")[key.slice(0, 14)] || null; }
    catch (e) { return null; }
  }
  function saveMeta(key, meta) {
    if (!key || !meta) return;
    try {
      const all = JSON.parse(localStorage.getItem(KEY_META_STORE) || "{}");
      all[key.slice(0, 14)] = meta;
      localStorage.setItem(KEY_META_STORE, JSON.stringify(all));
    } catch (e) {}
  }
  function clearMeta(key) {
    if (!key) return;
    try {
      const all = JSON.parse(localStorage.getItem(KEY_META_STORE) || "{}");
      delete all[key.slice(0, 14)];
      localStorage.setItem(KEY_META_STORE, JSON.stringify(all));
    } catch (e) {}
  }
  const apiHeaders = (extra) => Object.assign({ "X-Rased-Local": "1" }, extra || {});
  function setLiveHint(el, text, level) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "key-hint-live" + (level ? " " + level : "");
  }

  function renderKeyUI() {
    const engMeta = Engines.getMeta(currentEngine());
    const hasKey = !!(keyState.key && /^qlk_v1_/.test(keyState.key));
    const desc = hasKey
      ? RasedKey.describeCheck(keyState.check, keyState.meta)
      : keyState.migrationError
        ? { level: "err", icon: "✗", title: "تعذّر جلب المفتاح من رمز الإعداد القديم", detail: keyState.migrationError }
        : RasedKey.describeCheck(null, null);

    const pill = $("#keypill");
    if (!engMeta.requiresKey) {
      pill.className = "key-pill ok";
      pill.textContent = "✓ " + engMeta.label + " (بلا مفتاح)";
      $("#keybanner").hidden = true;
    } else {
      pill.className = "key-pill" + (desc.level === "ok" ? " ok" : desc.level === "warn" ? " warn" : desc.level === "err" ? " err" : "");
      pill.textContent = !hasKey
        ? "⚠ يحتاج مفتاح"
        : desc.level === "ok"
          ? "✓ المفتاح جاهز"
          : desc.level === "idle"
            ? "◐ مفتاح محفوظ"
            : desc.level === "err"
              ? "✗ مفتاح غير صالح"
              : "⚠ راجع المفتاح";
      $("#keybanner").hidden = hasKey && desc.level !== "err";
    }

    const box = $("#keystatus");
    box.className = "key-status-box" + (desc.level === "ok" ? " ok" : desc.level === "warn" ? " warn" : desc.level === "err" ? " err" : "");
    $("#keystatusicon").textContent = desc.icon;
    $("#keystatustitle").textContent = desc.title;
    $("#keystatusdetail").textContent = desc.detail || "";

    const view = $("#keyview");
    view.hidden = !hasKey;
    if (hasKey) {
      $("#keydisplay").value = keyState.reveal ? keyState.key : RasedKey.mask(keyState.key);
      $("#keytoggle").textContent = keyState.reveal ? "🙈 إخفاء" : "👁 إظهار";
      const metaBox = $("#keymeta");
      metaBox.replaceChildren();
      const addBadge = (txt) => metaBox.append(Object.assign(document.createElement("span"), { className: "meta-badge", textContent: txt }));
      if (keyState.meta && keyState.meta.name) addBadge("الاسم: " + keyState.meta.name);
      const env = (keyState.check && keyState.check.environment) || (keyState.meta && keyState.meta.environment) || "";
      if (env) addBadge("البيئة: " + (env === "development" ? "تطوير (development)" : env === "production" ? "إنتاج (production)" : env));
      if (keyState.meta && Array.isArray(keyState.meta.origins) && keyState.meta.origins.length) addBadge("النطاقات: " + keyState.meta.origins.join(" ، "));
      addBadge("المصدر: " + keyState.source);
    }
  }

  function updateKeyLivePreview(inputEl, hintEl) {
    const val = inputEl.value;
    if (!val.trim()) { setLiveHint(hintEl, "", ""); return; }
    const p = RasedKey.parse(val);
    if (p.kind === "app_key") setLiveHint(hintEl, "✓ تم التعرّف على " + p.label, "ok");
    else if (p.kind === "setup_token") setLiveHint(hintEl, "◐ تم التعرّف على " + p.label, "warn");
    else if (p.kind === "assistant_token") setLiveHint(hintEl, "✗ " + p.label, "err");
    else if (p.kind === "incomplete") setLiveHint(hintEl, "⚠ " + p.label, "warn");
    else setLiveHint(hintEl, "⚠ لم يُعثر على مفتاح Quran Lab أو رمز إعداد في هذا النص.", "warn");
  }

  function resetModelIfIdle() {
    if (busy) { pendingKeyReset = true; return; }
    pendingKeyReset = false;
    Engines.disposeAll(tasmeeUI.isActive());
    pipeline.clearPlanCache();
  }

  async function saveKeyFromText(rawText, hintEl, inputEl) {
    if (keyState.busy) return;
    const parsed = RasedKey.parse(rawText);
    if (parsed.kind === "none") {
      setLiveHint(hintEl, "⚠ لم يُعثر على مفتاح (qlk_v1) أو رمز إعداد (qls_v1) في النص الملصق.", "warn");
      return;
    }
    if (parsed.kind === "incomplete") {
      setLiveHint(hintEl, "⚠ المفتاح أو الرمز يبدو ناقصًا أو غير مكتمل. انسخ النص كاملًا.", "warn");
      return;
    }
    if (parsed.kind === "assistant_token") {
      setLiveHint(hintEl, "✗ هذا رمز مساعد (qla_v1) وليس مفتاح التطبيق. الصق نص الإعداد الكامل أو مفتاح التطبيق (qlk_v1).", "err");
      return;
    }

    keyState.busy = true;
    $("#keysave").disabled = true;
    $("#quickkeysave").disabled = true;
    setLiveHint(hintEl, parsed.kind === "setup_token" ? "◐ جارٍ جلب مفتاح التطبيق الحقيقي من Quran Lab والتحقق منه وحفظه…" : "◐ جارٍ التحقق من المفتاح وحفظه تلقائيًا…", "");

    try {
      const resp = await fetch("/api/key/resolve", {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ text: rawText }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        setLiveHint(hintEl, "✗ " + (data.message || "تعذّر حفظ المفتاح."), "err");
        return;
      }
      keyState.key = data.key;
      keyState.meta = data.meta || readSavedMeta(data.key);
      keyState.check = data.check || null;
      keyState.source = "quranlab-key.js";
      keyState.migrationError = "";
      keyState.reveal = false;
      window.QURANLAB_KEY = data.key;
      if (data.meta) saveMeta(data.key, data.meta);
      try { localStorage.removeItem(KEY_FALLBACK_STORE); } catch (e) {}
      resetModelIfIdle();
      $("#keypaste").value = "";
      $("#quickkey").value = "";
      setLiveHint($("#keypastehint"), "", "");
      setLiveHint($("#quickkeyhint"), "", "");
      renderKeyUI();
      const msg = data.source === "setup_token"
        ? "✓ تم التعرّف على رمز الإعداد، وجلب مفتاح التطبيق الحقيقي، وحفظه تلقائيًا في quranlab-key.js."
        : "✓ تم التحقق من مفتاح التطبيق وحفظه تلقائيًا في quranlab-key.js.";
      setLiveHint(hintEl, msg, "ok");
      if (hintEl === $("#quickkeyhint")) say(msg);
    } catch (e) {
      if (parsed.kind === "app_key") {
        keyState.key = parsed.value;
        keyState.meta = readSavedMeta(parsed.value);
        keyState.check = { checked: false, error: "يعمل بدون serve.py: حُفظ المفتاح في المتصفح فقط." };
        keyState.source = "المتصفح (localStorage)";
        keyState.migrationError = "";
        window.QURANLAB_KEY = parsed.value;
        try { localStorage.setItem(KEY_FALLBACK_STORE, parsed.value); } catch (err) {}
        resetModelIfIdle();
        if (inputEl) inputEl.value = "";
        renderKeyUI();
        setLiveHint(hintEl, "◐ حُفظ المفتاح في المتصفح مؤقتًا. لحفظه في quranlab-key.js شغّل الأداة عبر serve.py.", "warn");
      } else {
        setLiveHint(hintEl, "✗ جلب المفتاح من نص الإعداد يحتاج تشغيل راصد عبر serve.py (أو الصق مفتاح qlk_v1 مباشرة).", "err");
      }
    } finally {
      keyState.busy = false;
      $("#keysave").disabled = false;
      $("#quickkeysave").disabled = false;
    }
  }

  async function initKey() {
    let fallback = "";
    try { fallback = localStorage.getItem(KEY_FALLBACK_STORE) || ""; } catch (e) {}
    try {
      const r = await fetch("/api/key?check=1", { headers: apiHeaders(), cache: "no-store" });
      if (!r.ok) throw new Error("api " + r.status);
      const data = await r.json();
      if (data.configured && data.key) {
        keyState.key = data.key;
        keyState.meta = data.meta || readSavedMeta(data.key);
        keyState.check = data.check || null;
        keyState.source = "quranlab-key.js";
        keyState.migrationError = "";
        window.QURANLAB_KEY = data.key;
        if (data.meta) saveMeta(data.key, data.meta);
        if (data.migrated) say("✓ تم التعرّف على رمز الإعداد في quranlab-key.js وجلب مفتاح التطبيق الحقيقي وحفظه تلقائيًا.");
      } else {
        keyState.key = "";
        keyState.meta = null;
        keyState.check = null;
        keyState.migrationError = data.migration_error || "";
        window.QURANLAB_KEY = "";
      }
    } catch (e) {
      // The Windows launcher serves static files. Only the Python server
      // can manage a key from within the page.
      for (const id of ["keycheck","keyclear","quickkey","quickkeysave","keypaste","keysave"]) {
        $("#" + id).disabled = true;
      }
      const note = "لإدارة المفتاح أعد تشغيل راصد من ملف التشغيل في ويندوز، أو شغّل python serve.py لاستخدام أدوات الإعداد هنا. تعمل نماذج Tilawa وTasmee دون مفتاح.";
      $("#keypastehint").textContent = note;
      $("#quickkeyhint").textContent = note;
      const existing = RasedKey.parse(window.QURANLAB_KEY || fallback);
      if (existing.kind === "app_key") {
        keyState.key = existing.value;
        keyState.meta = readSavedMeta(existing.value);
        keyState.source = window.QURANLAB_KEY ? "quranlab-key.js" : "المتصفح (localStorage)";
        keyState.check = { checked: false, error: "لم يتوفر فحص المفتاح المحلي." };
        window.QURANLAB_KEY = existing.value;
      } else {
        keyState.key = "";
        keyState.check = null;
        window.QURANLAB_KEY = "";
      }
    }
    renderKeyUI();
  }

  async function recheckSavedKey() {
    if (!keyState.key) return;
    $("#keycheck").disabled = true;
    $("#keystatustitle").textContent = "جارٍ فحص المفتاح مع Quran Lab…";
    try {
      const r = await fetch("/api/key?check=1", { headers: apiHeaders(), cache: "no-store" });
      if (!r.ok) throw new Error("api");
      const data = await r.json();
      if (data.configured && data.key) {
        keyState.key = data.key;
        keyState.check = data.check || null;
        keyState.meta = data.meta || readSavedMeta(data.key);
        window.QURANLAB_KEY = data.key;
      } else {
        keyState.key = "";
        keyState.check = null;
        keyState.migrationError = data.migration_error || "";
        window.QURANLAB_KEY = "";
      }
    } catch (e) {
      keyState.check = { checked: false, error: "تعذّر الفحص عبر الخادم المحلي." };
    } finally {
      $("#keycheck").disabled = false;
      renderKeyUI();
    }
  }

  async function clearSavedKey() {
    if (!confirm("هل تريد مسح مفتاح Quran Lab المحفوظ من quranlab-key.js؟")) return;
    try {
      const response = await fetch("/api/key/clear", { method: "POST", headers: apiHeaders() });
      if (!response.ok || !(await response.json()).ok) throw new Error();
    } catch {
      setLiveHint($("#keypastehint"), "تعذّر مسح ملف المفتاح. تحقق من الخادم المحلي.", "err");
      return;
    }
    clearMeta(keyState.key);
    try { localStorage.removeItem(KEY_FALLBACK_STORE); } catch (e) {}
    keyState.key = "";
    keyState.meta = null;
    keyState.check = null;
    keyState.reveal = false;
    keyState.migrationError = "";
    window.QURANLAB_KEY = "";
    resetModelIfIdle();
    renderKeyUI();
    setLiveHint($("#keypastehint"), "تم مسح المفتاح. الصق مفتاحًا جديدًا أو نص الإعداد الكامل للحفظ.", "");
  }

  function openKeySettings() {
    renderKeyUI();
    if (!$("#setdlg").open) $("#setdlg").showModal();
    setTimeout(() => { ($("#keypaste") || $("#setdlg")).focus(); }, 30);
  }

  function bindKeyInput(textareaEl, hintEl, saveBtnEl) {
    textareaEl.addEventListener("input", () => updateKeyLivePreview(textareaEl, hintEl));
    textareaEl.addEventListener("paste", () => {
      setTimeout(() => {
        updateKeyLivePreview(textareaEl, hintEl);
        const p = RasedKey.parse(textareaEl.value);
        if (p.kind === "app_key" || p.kind === "setup_token") saveKeyFromText(textareaEl.value, hintEl, textareaEl);
      }, 0);
    });
    saveBtnEl.onclick = () => saveKeyFromText(textareaEl.value, hintEl, textareaEl);
  }

  /* Quran text data (Mobin CDN + CacheStorage offline fallback) */
  async function quranData(name) {
    const url = DATA_URL + name;
    let cache = null;
    try { cache = await caches.open("rased-data"); } catch (e) {}
    try {
      const r = await fetch(url, { cache: "no-cache" });
      if (!r.ok) throw new Error(r.status);
      if (cache) await cache.put(url, r.clone());
      return await r.json();
    } catch (e) {
      const c = cache && (await cache.match(url));
      if (c) return c.json();
      throw Object.assign(
        new Error("تعذّر تنزيل نص القرآن من mobin.app؛ اتصل بالإنترنت مرة واحدة ثم أعد التحميل."),
        { code: "needs_connection" }
      );
    }
  }

  async function sample() {
    try {
      const res = await Engines.runSample(currentEngine(), {
        onStatus: say,
        onProgress: (v) => prog("#prog", v),
        onMissingKey: () => { $("#keybanner").hidden = false; },
      });
      $("#dev").hidden = false;
      $("#dev").textContent = JSON.stringify(res, null, 2);
      say("جُرّب النموذج: " + Engines.getMeta(currentEngine()).label + ".");
    } catch (e) {
      say(qlSay(e));
    }
  }

  async function boot() {
    const [, [m, s]] = await Promise.all([
      initKey(),
      Promise.all([quranData("meta.json"), quranData("search.json")]),
    ]);
    META = m;
    WORDS = new Map(s.map((r) => [r[0] + ":" + r[1], r[3]]));
    for (let n = 1; n <= 114; n++) {
      const label = AR(n) + " · " + m.surahs[n].name;
      $("#surah").append(new Option(label, n));
      if ($("#tsmsura")) $("#tsmsura").append(new Option(label, n));
    }
    if ($("#tsmsura")) $("#tsmsura").value = "1";
    if ($("#tsmto")) $("#tsmto").placeholder = AR(m.surahs[1].ayahs);

    // Offer one-click resume or auto-open of last chosen folder (persisted in IndexedDB),
    // and prompt upfront on first launch for file modification permission instead of downloading to Downloads.
    if (window.showDirectoryPicker) {
      lastDirCandidate = await Storage.loadLastDirHandle();
      if (lastDirCandidate && (await Storage.queryWritePermission(lastDirCandidate))) {
        await openFolderHandle(lastDirCandidate);
      } else if (lastDirCandidate && lastDirCandidate.name && $("#resumedir")) {
        $("#resumedir").textContent = "↺ استئناف آخر مجلد (" + lastDirCandidate.name + ")";
        $("#resumedir").hidden = false;
      }
      await refreshPermBanner();
    } else {
      $("#pick").disabled = true;
      say("اختيار المجلد يحتاج Chrome أو Edge على الحاسب.");
    }

    if (window.showDirectoryPicker && !dirHandle && !$("#status").textContent.startsWith("✓ تم التعرّف")) {
      say("امنح إذن التعديل على مجلد MP3 أعلاه أو اختر ملفًا واحدًا ليُحفظ التزمين والجدول بجوار ملف MP3 مباشرة.");
    }
    if (new URLSearchParams(location.search).has("sample")) sample();
  }

  // MP3 header warning
  async function mp3Warn(file) {
    if (!/\.mp3$/i.test(file.name)) return null;
    const p = await Mp3Header.probe(file);
    if (!p) return null;
    if (!p.header) {
      return p.vbr
        ? "ملف MP3 متغيّر المعدّل (VBR) بلا ترويسة طول: الأزمنة صحيحة لأنها حُسبت من الصوت، لكن المشغّلات تقدّر مدته وقد يقع القفز فيه بعيدًا عن موضعه. الترويسة («أضف الترويسة لملفات MP3») تصحّح المدة، ويبقى القفز تقريبيًا؛ للدقة استعمل WAV أو MP3 ثابت المعدّل."
        : "ملف MP3 ثابت المعدّل بلا ترويسة طول: الأزمنة والقفز صحيحان، والترويسة («أضف الترويسة لملفات MP3») تضمن أن تعرف كل المشغّلات مدته.";
    }
    return p.vbr
      ? "ملف MP3 متغيّر المعدّل (VBR): الأزمنة صحيحة، لكن القفز في المشغّلات تقريبي (يقع قبل الموضع أو بعده بأجزاء من الثانية). للمراجعة الدقيقة استعمل WAV أو MP3 ثابت المعدّل."
      : null;
  }

  // Folder handling & queue
  const norm = (t) => t.replace(/[ً-ٰٟـ]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
  function surahOf(name) {
    const base = name.replace(/\.\w+$/, "");
    const m = base.match(/^\s*0*(\d{1,3})(?!\d)/) || base.match(/(?:^|[_\-\s])0*(\d{1,3})\s*$/);
    const n = m ? +m[1] : 0;
    if (n >= 1 && n <= 114) return n;
    if (!META) return 0;
    const t = norm(base);
    let best = 0;
    let len = 0;
    for (let k = 1; k <= 114; k++) {
      const s = norm(META.surahs[k].name);
      const at = t.indexOf(s);
      if (s.length > len && at >= 0 && /^$|[\s_-]$/.test(t.slice(at - 1, at)) && /^$|^[\s_-]/.test(t.slice(at + s.length, at + s.length + 1))) {
        best = k;
        len = s.length;
      }
    }
    return best;
  }

  async function outDir(create) {
    if (!dirHandle) return null;
    try { return await dirHandle.getDirectoryHandle(resolvedOutName(), { create }); }
    catch (e) { return null; }
  }

  const KIND = {
    todo: "○ لم تُزمَّن",
    redo: "↻ تُزمَّن من جديد",
    run: "⏳ يعمل الآن",
    old: "◐ تنقصها مراحل",
    hand: "✎ عدّلتها بيدك",
    done: "✓ مكتملة",
    skip: "⊘ مستبعدة",
    err: "✗ خطأ",
  };
  const kindOf = (q) =>
    q.state === "run" ? "run" :
    (q.state === "had" || q.state === "done") && q.selected ? "redo" :
    q.surah && !q.selected && (q.state === "wait" || q.state === "old" || q.state === "err") ? "skip" :
    q.state === "wait" && q.redo ? "redo" :
    q.state === "err" ? "err" :
    q.state === "old" ? "old" :
    q.state === "had" && q.hand ? "hand" :
    q.state === "had" || q.state === "done" ? "done" : "todo";
  const timed = (q) => q.surah && ["had", "done", "old"].includes(q.state);
  const reviewable = (q) => !!(timed(q) && q.jsonFile);

  function getFilteredQueue() {
    const f = digits($("#qfind").value.trim());
    const k = $("#qfilter").value;
    return queue.filter((q) =>
      (!k || (k === "selected" ? !!(q.surah && q.selected) : kindOf(q) === k)) &&
      (!f || (q.surah && (String(q.surah) === f || (META && norm(META.surahs[q.surah].name).includes(norm(f))))) || q.name.includes(f))
    );
  }

  function setBusy(value) {
    busy = value;
    $("#verifytiming").disabled = busy || currentEngine() === "tilawa-lite";
    for (const id of ["engine", "setengine", "speedmode", "setspeedmode", "onepick", "resumedir", "outname"]) {
      $("#" + id).disabled = value;
    }
    $("#pick").disabled = value || !window.showDirectoryPicker;
    if (!value && pendingKeyReset) resetModelIfIdle();
    syncQueueActionState();
  }

  function syncQueueActionState() {
    const eligible = queue.filter((q) => q.surah);
    const selected = eligible.filter((q) => q.selected);
    const startBtn = $("#start");
    if (startBtn) {
      startBtn.hidden = !queue.length;
      startBtn.disabled = busy || !selected.length;
      startBtn.textContent = selected.length
        ? "▶ ابدأ تزمين المجلد (" + AR(selected.length) + " سورة)"
        : "▶ اختر سورًا للتزمين من «📋 السور»";
    }
    const qInfo = $("#qselinfo");
    if (qInfo) {
      qInfo.textContent = eligible.length
        ? "المحدد للمزامنة: " + AR(selected.length) + " من " + AR(eligible.length) + " سورة"
        : "لا سور معرّفة الرقم";
    }
    const qStart = $("#qstart");
    if (qStart) {
      qStart.disabled = busy || !selected.length;
      qStart.textContent = selected.length
        ? "▶ ابدأ تزمين المحدد (" + AR(selected.length) + ")"
        : "▶ لا سور محددة";
    }
  }

  /* XSS-safe queue table rendering: zero innerHTML anywhere. */
  function paintQueue() {
    const show = getFilteredQueue();
    const showEligible = show.filter((q) => q.surah && q.state !== "run");

    const qBox = $("#queue");
    qBox.replaceChildren();

    if (show.length) {
      const table = document.createElement("table");
      const thead = document.createElement("thead");
      const hrow = document.createElement("tr");

      const thChk = document.createElement("th");
      thChk.className = "q-chk-col";
      const masterChk = document.createElement("input");
      masterChk.type = "checkbox";
      masterChk.id = "qcheckall";
      masterChk.title = "تحديد أو إلغاء تحديد السور المعروضة";
      const nCheckedVis = showEligible.filter((q) => q.selected).length;
      masterChk.disabled = !showEligible.length;
      masterChk.checked = showEligible.length > 0 && nCheckedVis === showEligible.length;
      masterChk.indeterminate = nCheckedVis > 0 && nCheckedVis < showEligible.length;
      masterChk.onchange = () => {
        const val = masterChk.checked;
        showEligible.forEach((q) => {
          q.selected = val;
          q.manualSelect = true;
        });
        paintQueue();
        paintEta();
      };
      thChk.append(masterChk);
      hrow.append(thChk);

      ["السورة", "الحال", "المدة", "ملاحظة", ""].forEach((hdr) => {
        const th = document.createElement("th");
        th.textContent = hdr;
        hrow.append(th);
      });
      thead.append(hrow);
      table.append(thead);

      const tb = document.createElement("tbody");
      show.forEach((q) => {
        const tr = document.createElement("tr");
        const kd = kindOf(q);
        if (kd === "skip") tr.className = "q-excluded";
        const cls = { run: "st-run", old: "st-run", hand: "st-run", redo: "st-run", done: "st-done", skip: "st-skip", err: "st-err" }[kd] || "";

        const tdChk = document.createElement("td");
        tdChk.className = "q-chk-col";
        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.checked = !!(q.surah && q.selected);
        chk.disabled = !q.surah || q.state === "run";
        chk.setAttribute("aria-label", q.surah && META ? "تحديد سورة " + META.surahs[q.surah].name + " للمزامنة" : q.name);
        chk.onclick = (ev) => {
          const val = chk.checked;
          if (ev.shiftKey && lastClickedQueueName) {
            const i0 = show.findIndex((x) => x.name === lastClickedQueueName);
            const i1 = show.indexOf(q);
            if (i0 >= 0 && i1 >= 0) {
              const [lo, hi] = i0 < i1 ? [i0, i1] : [i1, i0];
              for (let idx = lo; idx <= hi; idx++) {
                const item = show[idx];
                if (item.surah && item.state !== "run") {
                  item.selected = val;
                  item.manualSelect = true;
                }
              }
            }
          }
          q.selected = val;
          q.manualSelect = true;
          lastClickedQueueName = q.name;
          paintQueue();
          paintEta();
        };
        tdChk.append(chk);

        const tdSurah = document.createElement("td");
        tdSurah.textContent = q.surah && META ? AR(q.surah) + " · " + META.surahs[q.surah].name : "؟ (لم أعرف رقمها من الاسم)";
        const nmDiv = document.createElement("div");
        nmDiv.className = "hint";
        nmDiv.dir = "ltr";
        nmDiv.style.textAlign = "right";
        nmDiv.textContent = q.name;
        tdSurah.append(nmDiv);

        const tdState = document.createElement("td");
        if (cls) tdState.className = cls;
        tdState.textContent = KIND[kd];

        const tdLen = document.createElement("td");
        tdLen.textContent = q.len ? hm(q.len) : "";

        const tdNote = document.createElement("td");
        tdNote.textContent = q.note || "";

        const tdAct = document.createElement("td");
        if (reviewable(q)) {
          const b = document.createElement("button");
          b.className = "sm";
          b.type = "button";
          b.textContent = "✎ راجع";
          b.onclick = () => { $("#qdlg").close(); review(q); };
          tdAct.append(b);
        }

        tr.append(tdChk, tdSurah, tdState, tdLen, tdNote, tdAct);
        tb.append(tr);
      });
      table.append(tb);
      qBox.append(table);
    } else {
      const empty = document.createElement("p");
      empty.className = "hint";
      empty.style.padding = "12px";
      empty.textContent = "لا سور هنا.";
      qBox.append(empty);
    }

    const sum = $("#qsum");
    sum.replaceChildren();
    sum.hidden = !queue.length;
    $("#qopen").hidden = !queue.length;
    if (queue.length) {
      const lead = document.createElement("span");
      lead.style.fontWeight = "600";
      lead.style.fontSize = "14px";
      lead.textContent = "في المجلد " + AR(queue.length) + " سورة:";
      sum.append(lead);
      Object.keys(KIND).forEach((kk) => {
        const n = queue.filter((q) => kindOf(q) === kk).length;
        if (!n) return;
        const b = document.createElement("button");
        b.className = "pill";
        b.type = "button";
        b.textContent = KIND[kk] + " " + AR(n);
        b.onclick = () => { $("#qfilter").value = kk; paintQueue(); $("#qdlg").showModal(); };
        sum.append(b);
      });
    }

    const sel = $("#revpick");
    const was = sel.value;
    const list = queue.filter(reviewable);
    sel.replaceChildren();
    sel.disabled = $("#revgo").disabled = !list.length;
    if (!list.length) sel.append(new Option(queue.length ? "لا سورة بصيغة قابلة للمراجعة بعد" : "اختر مجلد المصحف أولًا", ""));
    list.forEach((q) => {
      const sName = META ? META.surahs[q.surah].name : "";
      sel.append(new Option(AR(q.surah) + " · " + sName + "  " + KIND[kindOf(q)].split(" ")[0], q.name));
    });
    if (list.some((q) => q.name === was)) sel.value = was;
    syncQueueActionState();
  }

  async function refreshFolderStatus(autoFinishOld) {
    if (!dirHandle) return;
    for (const q of queue) {
      q.state = "wait";
      q.note = "";
      q.redo = false;
      q.hand = false;
      q.opening = false;
      q.from = null;
      q.finishing = false;
      q.jsonFile = null;
    }
    const out = await outDir(false);
    let names = [];
    if (out) {
      try { names = await Storage.listOutputFiles(out); }
      catch (error) { say(qlSay(error)); return; }
      for (const q of queue) {
        if (!q.surah) continue;
        const found = Storage.matchOutputs(names, q.surah, nameCfg(q.surah, { audioFile: q.name }));
        if (!found.anyFile) continue;
        q.jsonFile = found.jsonFile;
        q.state = "had";
        q.note = "مزمّنة من قبل (" + found.files.join(" + ") + ")";
        if (!found.jsonFile) continue;
        try {
          const doc = JSON.parse(await (await (await out.getFileHandle(found.jsonFile)).getFile()).text());
          if (!Storage.matchesRecording(doc, q.surah, q.name)) {
            q.state = "wait";
            q.jsonFile = null;
            q.note = "التزمين الموجود يخص تسجيلًا آخر. اختر قالب {audio} لتمييز التسجيلات.";
            continue;
          }
          if (!Array.isArray(doc && doc.ayahs)) continue;
          const i = pipeline.lacking(doc, opts().pauseMs);
          const op = i === 0 && (doc.stages || {}).words === 2;
          const j = op
            ? pipeline.lacking(Object.assign({}, doc, { stages: Object.assign({}, doc.stages, { words: 3 }) }), opts().pauseMs)
            : i;
          if (op && !pipeline.byHand(doc)) {
            q.state = "old";
            q.opening = true;
            q.from = j < 0 ? STAGES.length : j;
            q.note = "تنقصها: فحص الاستعاذة في أولها" + (j < 0 ? "" : "، " + pipeline.stageNames(j, doc));
          } else if (i === 0) {
            q.state = "wait";
            q.redo = true;
            q.note = "زُمّنت قبل آخر تحسين لأزمنة الكلمات؛ " + ((doc.hand_spans || []).length ? "المواضع التي عدّلتها بيدك تبقى، و" : "") + "النسخة القديمة تُحفظ";
          } else if (i > 0 && pipeline.byHand(doc)) {
            q.hand = true;
            q.note = "عدّلتها بيدك، فلم تُكمَل وحدها كي لا تضيع تعديلاتك. تنقصها: " + pipeline.stageNames(i, doc);
          } else if (i > 0) {
            q.state = "old";
            q.from = i;
            q.note = "تنقصها: " + pipeline.stageNames(i, doc);
          }
        } catch (e) {
          console.warn("[rased] stages", q.name, e);
        }
      }
    }

    for (const q of queue) {
      if (!q.manualSelect) q.selected = defaultSelected(q);
    }
    const hasJson = names.some(name => /\.json$/i.test(name));
    $("#batchexport").hidden = !hasJson;
    paintQueue();
    paintEta();
    $("#hdr").hidden = $("#hdrnote").hidden = !queue.some((q) => /\.mp3$/i.test(q.name));
    const nT = queue.filter((q) => q.surah && q.selected && q.state !== "old").length;
    const nO = queue.filter((q) => q.surah && q.selected && q.state === "old").length;
    const outName = resolvedOutName();
    updateSavePreview();
    say(
      !queue.length
        ? "لم أجد في المجلد ملفات صوتية."
        : nO && $("#skip").checked
          ? (autoFinishOld ? "تُكمَل الآن مراحل " : "تنقص مراحل ") + AR(nO) + " سورة زُمّنت من قبل في «" + outName + "»." + (nT ? " وبعدها اضغط «ابدأ تزمين المجلد» لتزمين " + AR(nT) + " سورة." : "")
          : nT
            ? "مجلد الحفظ: «" + outName + "». اضغط «ابدأ تزمين المجلد» لتزمين " + AR(nT) + " سورة (أو افتح «📋 السور» لاختيار سور محددة)."
            : "كل السور مزمّنة ومراحلها مكتملة في «" + outName + "». اختر سورة في «المراجعة» (أو حدّد سورًا في «📋 السور» لإعادة تزمينها)."
    );
    if (autoFinishOld && $("#skip").checked && queue.some((q) => isQueuedForRun(q, true))) runQueue(true);
  }

  async function openFolderHandle(handle) {
    const gen = ++folderGen;
    dirHandle = handle;
    const granted = await Storage.ensureWritePermission(dirHandle);
    updatePermUI(granted);
    await Storage.saveLastDirHandle(dirHandle);
    lastDirCandidate = dirHandle;
    if ($("#resumedir")) $("#resumedir").hidden = true;
    await refreshPermBanner();

    const items = [];
    for await (const [name, h] of dirHandle.entries()) {
      if (h.kind === "file" && AUDIO.test(name)) {
        const surah = surahOf(name);
        items.push({ name, h, surah, state: "wait", note: "", selected: !!surah, manualSelect: false });
      }
    }
    if (gen !== folderGen) return;
    queue = items;
    queue.sort((a, b) => a.surah - b.surah || a.name.localeCompare(b.name));
    if (!$("#reciter").value) $("#reciter").value = dirHandle.name;
    updateSavePreview();
    await refreshFolderStatus(granted);
    if (gen !== folderGen) return;
    if (!granted) {
      say("⚠ لم يُمنح إذن التعديل على ملفات المجلد بعد. اضغط «🔓 امنح إذن التعديل على الملفات» قبل البدء ليتمكن راصد من حفظ ملفات التزمين والجدول.");
    }
    // Background metadata length scan, cancelled automatically if another folder is opened.
    (async () => {
      for (const q of queue) {
        if (gen !== folderGen) return;
        try {
          q.len = await lengthOf(await q.h.getFile());
        } catch (e) {
          q.len = 0;
        }
        if (gen !== folderGen) return;
        paintEta();
      }
      if (gen === folderGen) paintQueue();
    })();
  }

  async function pick() {
    let handle;
    const startIn = dirHandle || singleFileHandle || singleSaveDir || lastDirCandidate || undefined;
    const pickerOpts = { id: "rased-mp3", mode: "readwrite" };
    if (startIn) pickerOpts.startIn = startIn;
    try { handle = await window.showDirectoryPicker(pickerOpts); }
    catch (e) { return; }
    try {
      await openFolderHandle(handle);
    } catch (e) {
      console.error(e);
      say("تعذّر فتح المجلد: " + ((e && e.message) || e));
    }
  }

  async function resumeLastFolder() {
    if (!lastDirCandidate) return;
    try {
      const ok = await Storage.ensureWritePermission(lastDirCandidate);
      if (!ok) {
        say("⚠ لم يُمنح إذن فتح المجلد «" + lastDirCandidate.name + "». اضغط «📁 اختر مجلد المصحف» أو أعد المحاولة.");
        return;
      }
      await openFolderHandle(lastDirCandidate);
    } catch (e) {
      console.warn("[rased] resume folder failed:", e);
      await Storage.clearLastDirHandle();
      lastDirCandidate = null;
      if ($("#resumedir")) $("#resumedir").hidden = true;
      await refreshPermBanner();
      say("⚠ لم يعد المجلد السابق متاحًا. اختر مجلد المصحف من جديد.");
    }
  }

  async function finishFile(q, out, o, jf, original, doc) {
    await Storage.keepOld(out, jf, original);
    const nm = META.surahs[q.surah].name;
    const step = (t) => say(nm + " — إكمال المراحل: " + t);
    step("قراءة الصوت…");
    const audio = await TazminAudio.openAudio(await q.h.getFile(), () => q.h.getFile());
    const sil = Munajjam.silences(Munajjam.levelsOfPeaks(await audio.peaks((p) => { step("قراءة الصوت " + AR(Math.round(p * 100)) + "٪"); prog("#prog", p); })));
    if (!sil) throw Object.assign(new Error("الصوت قصير جدًا"), { code: "short" });
    if (q.opening && (doc.stages || {}).words === 2) doc.stages = Object.assign({}, doc.stages, { words: 3 });
    const nd = await pipeline.finishStages(doc, Math.max(1, q.from || 1), () => q.h.getFile(), audio, sil, o.pauseMs, step, o.speedMode);
    const fmtId = detectJsonFormatId(doc, jf);
    const saved = await Storage.writeSurahOutputs(out, q.surah, nd, outputOpts(q.surah, { existingName: jf, formats: [fmtId], audioFile: q.name }));
    q.jsonFile = saved.jsonName;
    return nd;
  }

  async function startFolderTiming() {
    if (busy) return;
    if (!dirHandle) { say("اختر مجلد المصحف أولًا."); return; }
    const granted = await Storage.ensureWritePermission(dirHandle);
    updatePermUI(granted);
    await refreshPermBanner();
    if (!granted) {
      say("⚠ يحتاج راصد إلى إذن التعديل على ملفات المجلد قبل البدء. اضغط «🔓 امنح إذن التعديل على الملفات».");
      return;
    }
    const selected = queue.filter((q) => q.surah && q.selected);
    if (!selected.length) {
      say("لا توجد سور محددة للمزامنة. افتح «📋 السور» وحدّد السور المطلوبة.");
      return;
    }
    const first = selected[0];
    const plan = await promptSavePlan({
      mode: "folder",
      count: selected.length,
      surah: first.surah,
      audioFile: first.name,
    });
    if (!plan) return;
    await runQueue(false, plan);
  }

  async function runQueue(onlyOld, savePlan) {
    if (busy) return;
    if (!dirHandle) { say("اختر مجلد المصحف أولًا."); return; }
    setBusy(true);
    cancelled = false;
    paused = false;
    $("#pausebtn").textContent = "⏸ إيقاف مؤقت";
    $("#start").disabled = true;
    let lock, ticker;
    try {
      const granted = await Storage.ensureWritePermission(dirHandle);
      updatePermUI(granted);
      if (!granted) { say("⚠ امنح راصد إذن التعديل على ملفات المجلد قبل البدء."); return; }
      $("#pausebtn").hidden = false;
      $("#cancel").hidden = false;
      try { lock = await navigator.wakeLock.request("screen"); } catch {}
      const run0 = performance.now();
      ticker = setInterval(() => paintEta(run0), 5000);
      await processQueue(onlyOld, savePlan, run0);
    } catch (error) {
      say(qlSay(error));
    } finally {
      clearInterval(ticker);
      if (lock) lock.release().catch(() => {});
      setBusy(false);
      prog("#prog", null);
      prog("#total", null);
      $("#pausebtn").hidden = true;
      $("#cancel").hidden = true;
      paintEta();
    }
  }

  async function processQueue(onlyOld, savePlan, run0) {
    const o = opts();
    const outName = (savePlan && savePlan.outName) || resolvedOutName();
    const out = await dirHandle.getDirectoryHandle(outName, { create: true });
    const skip = $("#skip").checked;
    const engId = currentEngine();
    const chosenFormats = (savePlan && savePlan.formats) || activeFormatIds();
    const todo = queue
      .filter((q) => q.surah && q.selected && q.state === "old" && skip)
      .concat(onlyOld === true ? [] : queue.filter((q) => q.surah && q.selected && !(q.state === "old" && skip)));
    if (!todo.length) {
      say("لا توجد سور محددة للمزامنة. افتح «📋 السور» وحدّد السور المطلوبة.");
      return;
    }

    let n = 0;
    let doneNow = 0;
    let failed = 0;
    prog("#total", 0);
    const names = await Storage.listOutputFiles(out);
    const plans = todo.map((q) => {
      const options = outputOpts(q.surah, { ...savePlan, formats: chosenFormats, audioFile: q.name });
      const base = Storage.outBase(q.surah, options.nameCfg);
      const found = Storage.matchOutputs(names, q.surah, options.nameCfg);
      const existingJson = found.jsonFile;
      const finish = q.state === "old" && skip && !!existingJson;
      const targets = finish && !q.opening ? [] :
        Storage.planFormatFilenames(q.surah, base, chosenFormats).map(item => item.filename);
      if (finish) targets.push(existingJson);
      return { q, options, existingJson, finish, targets };
    });
    Storage.checkBatchNames(plans.map(({ q, targets }) => ({ source: q.name, filenames: targets })));
    paintEta(run0);

    for (const { q, options, existingJson, finish, targets } of plans) {
      if (cancelled) break;
      if (!q.selected) {
        n += 1;
        prog("#total", n / todo.length);
        paintQueue();
        continue;
      }
      let fin = finish;
      q.state = "run";
      q.finishing = fin;
      q.note = fin ? "تُكمَل مراحلها" : "";
      paintQueue();
      const t0 = performance.now();
      try {
        const original = existingJson ? await (await (await out.getFileHandle(existingJson)).getFile()).text() : null;
        let old = existingJson ? JSON.parse(original) : null;
        if (existingJson && !Storage.matchesRecording(old, q.surah, q.name)) {
          if (targets.some(name => name.toLowerCase() === existingJson.toLowerCase())) {
            throw new Error("«" + existingJson + "» يخص تسجيلًا آخر. اختر اسمًا مختلفًا مثل {audio}.");
          }
          old = null;
        }
        if (fin && q.opening) {
          say(META.surahs[q.surah].name + " — فحص الاستعاذة في أولها…");
          if (Array.isArray(old?.ayahs) && (await pipeline.istiadhaIn(old, await q.h.getFile()))) {
            fin = false;
            q.finishing = false;
            q.opening = false;
            q.redo = true;
            q.note = "في أولها استعاذة: تُزمَّن من جديد";
            paintQueue();
          }
        }
        if (fin) {
          const d = await finishFile(q, out, o, existingJson, original, old);
          q.state = "done";
          q.finishing = false;
          q.selected = false;
          q.manualSelect = false;
          doneNow += 1;
          q.note =
            "✓ أُكملت مراحلها: " + AR(d.total_breath_groups) + " جملة، " + AR(d.total_repetitions) +
            " رجوع — في " + AR(Math.round((performance.now() - t0) / 1000)) + " ث";
          n += 1;
          prog("#total", n / todo.length);
          paintQueue();
          continue;
        }
        const file = await q.h.getFile();
        if (q.len == null) q.len = await lengthOf(file);
        const sp = Engines.getMeta(engId).speed;
        const doc = await pipeline.timeFile(
          file,
          q.surah,
          o,
          (t, p) => {
            say(META.surahs[q.surah].name + " — " + t);
            prog("#prog", p);
            q.part = o.review
              ? (/المراجعة/.test(t)
                ? sp.time / (sp.time + sp.review) + (p || 0) * sp.review / (sp.time + sp.review)
                : (p || 0) * sp.time / (sp.time + sp.review))
              : p || 0;
          },
          () => q.h.getFile()
        );
        Engines.recordRun(engId, doc.audio_duration || q.len || 0, (performance.now() - t0) / 1000, $("#verifytiming").checked);
        let doc2 = doc;
        if (old) {
          await Storage.keepOld(out, existingJson, original);
          if (Array.isArray(old.ayahs) && old.hand_spans?.length) {
            doc2 = Munajjam.keepHand(doc, old, old.hand_spans);
            doc2.stages = doc.stages;
          }
        }
        const saved = await Storage.writeSurahOutputs(out, q.surah, doc2, options);
        q.jsonFile = saved.jsonName;
        if (saved.warnings.length) {
          throw new Error("حُفظ " + saved.files.join(" + ") + " فقط. " + saved.warnings.join(" / "));
        }
        const detBadge =
          (doc.recitation_type === "teaching" ? " · 🎓 مصحف معلّم (" + AR(doc.teaching_segments || 0) + " مقطعًا)" : "") +
          (doc.recording === "reverb" ? " · 🔊 فيها صدى" : " · 🎙 خام");
        q.state = "done";
        q.redo = false;
        q.selected = false;
        q.manualSelect = false;
        doneNow += 1;
        q.note =
          "✓ حُفظ (" + saved.files.join(" + ") + ") · " +
          AR(doc.total_ayahs) + " آية، " + AR(doc.total_breath_groups) + " جملة، " + AR(doc.total_repetitions) + " رجوع" +
          detBadge + (doc2.timing_check ? " · " + timingNote(doc2) : "") +
          (doc.review?.ayahs_checked === 0 ? "، ⚠ لم تُراجع أي آية آليًا" :
            doc.review?.places ? "، " + AR(doc.review.places.length) + " موضع للمراجعة" : "") +
          (doc.not_timed.length ? "، ⚠ " + AR(doc.not_timed.length) + " كلمة لم تُزمَّن" : "") +
          " — في " + AR(Math.round((performance.now() - t0) / 1000)) + " ث";
      } catch (e) {
        console.error(e);
        const was = q.finishing ? "old" : "wait";
        q.finishing = false;
        if (e && e.code === "cancelled") { q.state = was; break; }
        failed += 1;
        q.state = "err";
        q.note = qlSay(e);
      }
      n += 1;
      prog("#total", n / todo.length);
      paintQueue();
    }

    const left = queue.filter((q) => q.surah && q.selected && q.state === "wait").length;
    const elapsed = (performance.now() - run0) / 1000;
    const finishAt = new Date().toLocaleTimeString("ar-EG", { hour: "numeric", minute: "2-digit" });
    const failureNote = failed ? " ⚠ لم يكتمل حفظ " + AR(failed) + " سورة. راجع الملاحظات وأعد المحاولة." : "";
    say(
      cancelled
        ? "أُلغي الطابور بعد " + hms(elapsed) + "." + failureNote
        : "اكتمل حفظ " + AR(doneNow) + " سورة في مجلد «" + outName + "» خلال " +
          hms(elapsed) + " (الساعة " + finishAt + ")." + failureNote +
          (onlyOld === true && left ? " بقي " + AR(left) + " سورة محددة لم تُزمَّن: اضغط «ابدأ تزمين المجلد»." : "")
    );
  }

  function timingNote(doc) {
    const result = doc.timing_check;
    if (!result) return "";
    if (result.status === "unavailable") return "⚠ تعذّر التحقق باستخدام Tilawa Lite. بقي التزمين الأساسي.";
    const adjusted = result.corrected.length ? " استُخدم توقيت Lite للآيات " + result.corrected.map(AR).join("، ") + "." : "";
    const blended = result.blended?.length ? " ضُبطت حدود متتابعة بمقارنة النموذجين في الآيات " + result.blended.map(AR).join("، ") + "." : "";
    const disputed = result.differences.filter(n => !result.corrected.includes(n));
    return "فُحص التوقيت باستخدام Tilawa Lite." + adjusted + blended +
      (disputed.length ? " راجع فروق التوقيت في الآيات " + disputed.map(AR).join("، ") + "." : "");
  }

  async function openEditor(doc, file, save) {
    if (editor && editor.isDirty() && !confirm("في المراجعة المفتوحة تعديلات لم تُحفظ. أتركها؟")) return;
    const warn = [];
    if (doc.timing_check) warn.push(timingNote(doc));
    if (doc.review?.ayahs_checked === 0) warn.push("لم تُراجع أي آية آليًا. راجع أسباب الاستبعاد في قسم المراجعة.");
    if (doc.recitation_type === "teaching") {
      const idx = Munajjam.reviewIndex(Munajjam.toTiers(doc), doc.surah_number);
      const partial = [...new Set(idx.repeats.filter(p => p.kind !== "verse").map(p => p.ayah))];
      if (partial.length) warn.push("رُصد ترديد جزئي في الآيات " + partial.map(AR).join("، ") + ". استمع إليها للتأكد من بداية الترديد.");
    }
    const m = await mp3Warn(file);
    if (m) warn.push(m);
    if (doc.audio_file && doc.audio_file !== file.name) warn.push("ملف التزمين كُتب للملف «" + doc.audio_file + "» وفتحتَ «" + file.name + "».");
    if (doc.total_repetitions) warn.push("في هذه السورة " + AR(doc.total_repetitions) + " موضع رجوع: الجمل والكلمات المعادة عليها ↺.");
    if (doc.not_timed && doc.not_timed.length) warn.push(AR(doc.not_timed.length) + " كلمة لم تصل إليها المطابقة، أولها في الآية " + AR(doc.not_timed[0].ayah_number) + ".");
    if (doc.tail_start != null) warn.push("صوت بعد نهاية التلاوة لم يدخل في القص. راجع نهاية الآية الأخيرة.");
    const surah = doc.surah_number;
    const bas = !!doc.basmala;
    editor = TazminEditor.open($("#editor"), {
      doc,
      file,
      save,
      title: doc.surah_name || "",
      warn,
      align: (seq, t0, t1) => pipeline.alignRepeat(file, surah, bas, seq, t0, t1),
      repeat: (d, X, t0, qs, restart) => pipeline.findRepeat(d, file, X, t0, qs, restart),
      onExport: (d) => openExportDialog({ doc: d }),
    });
    $("#editor").scrollIntoView({ behavior: "smooth" });
  }

  function detectJsonFormatId(raw, filename) {
    const nm = String(filename || "");
    if (RasedExport.isWordJson(raw)) return "word-json";
    if (RasedExport.isQuaV2(raw)) {
      if ((raw._meta && raw._meta.view_mode === "sentence") || Array.isArray(raw.sentences)) return "qua-v2-sentences";
      return /\.qua\.json$/i.test(nm) ? "qua-v2-pretty" : "qua-v2";
    }
    if (RasedExport.isCompact && RasedExport.isCompact(raw)) return "mobin-compact";
    if (/\.min\.json$/i.test(nm)) return "munajjam-min";
    return "munajjam-pretty";
  }

  async function review(q) {
    const out = await outDir(false);
    if (!out) { say("لا يوجد مجلد تزمينات لهذا النموذج بعد."); return; }
    const jf = q.jsonFile || (await Storage.findExistingJson(out, q.surah, nameCfg(q.surah, { audioFile: q.name })));
    if (!jf) { say("هذه السورة حُفظت بصيغة نصية غير JSON؛ للمراجعة التفاعلية احفظها بإحدى صيغ JSON."); return; }
    const fh = await out.getFileHandle(jf);
    const raw = JSON.parse(await (await fh.getFile()).text());
    const fmtId = detectJsonFormatId(raw, jf);
    const doc = timingDoc(raw);
    if (!doc.surah_name && META && META.surahs[q.surah]) doc.surah_name = META.surahs[q.surah].name;
    const file = await q.h.getFile();
    openEditor(doc, file, async (d) => {
      await Storage.requireWritePermission(fh);
      const outItem = await makeExport(d, fmtId, { customFilename: jf, useCuts: savePrefs.useCuts !== false });
      await Storage.writeHandle(fh, outItem.content);
    });
  }

  /* Shared Multi-Format Export Dialog (single surah & model-scoped batch export) */
  async function makeExport(doc, format, optsE) {
    const readyDoc = (
      format === "qua-v2" ||
      format === "qua-v2-pretty" ||
      format === "qua-v2-sentences" ||
      format === "munajjam-pretty" ||
      format === "munajjam-min"
    )
      ? Munajjam.readings(doc)
      : doc;
    return exportPrepared(readyDoc, format, optsE);
  }
  async function exportPrepared(doc, format, optsE) {
    if (format === "word-json" && !doc._word_source) await RasedExport.prepareWordCatalogue();
    return RasedExport.exportDoc(doc, format, optsE);
  }
  function timingDoc(raw) {
    if (RasedExport.isWordJson(raw)) return Munajjam.regroup(RasedExport.fromWordJson(raw));
    if (RasedExport.isQuaV2(raw)) return RasedExport.fromQuaV2(raw);
    if (RasedExport.isCompact && RasedExport.isCompact(raw)) {
      const sNum = raw.surah || 1;
      const lookup = (ayNum, wi) => {
        if (ayNum === 0) {
          const b = WORDS && WORDS.get("1:1");
          return (b && b[wi - 1]) || "";
        }
        const ws = WORDS && WORDS.get(sNum + ":" + ayNum);
        return (ws && ws[wi - 1]) || "";
      };
      return RasedExport.fromCompact(raw, lookup);
    }
    if (!Array.isArray(raw && raw.ayahs) || (raw.time_unit && raw.time_unit !== "second")) {
      throw new Error("اختر ملف تزمين راصد أو QUA أو 1word.json.");
    }
    return raw;
  }

  /* Pre-Timing Save Format(s) & Distinctive Naming Suggestions Dialog */
  let saveDlgCtx = null;
  function promptSavePlan(ctx) {
    saveDlgCtx = ctx || { mode: "settings", surah: 1, audioFile: "001.mp3" };
    const dlg = $("#savedlg");
    const sampleSurah = saveDlgCtx.surah || 1;
    const sampleAudio = saveDlgCtx.audioFile || (sss(sampleSurah) + ".mp3");
    const sName = META && META.surahs && META.surahs[sampleSurah] ? META.surahs[sampleSurah].name : "الفاتحة";

    $("#savetpl").value = ($("#filetpl") && $("#filetpl").value) || "{surah}_{name}_{reciter}";
    $("#savereciter").value = ($("#reciter") && $("#reciter").value) || "";
    $("#saveoutdir").value = resolvedOutName();
    $("#savecsvscope").value = ($("#csvscope") && $("#csvscope").value) || savePrefs.csvScope || "groups";
    $("#savesubscope").value = savePrefs.subScope || "groups";
    $("#savecuts").checked = savePrefs.useCuts !== false;

    if (saveDlgCtx.mode === "folder") {
      $("#savedlg-h").textContent = "صيغة الحفظ وتسمية الملفات — تزمين المجلد (" + AR(saveDlgCtx.count || 1) + " سورة)";
      $("#savego").textContent = "▶ ابدأ تزمين المجلد والحفظ بهذه الصيغة فقط";
    } else if (saveDlgCtx.mode === "single") {
      $("#savedlg-h").textContent = "صيغة الحفظ وتسمية الملف — سورة " + sName;
      $("#savego").textContent = "▶ ابدأ التزمين والحفظ بهذه الصيغة فقط";
    } else {
      $("#savedlg-h").textContent = "تخصيص صيغ الحفظ وطريقة التسمية الافتراضية";
      $("#savego").textContent = "✓ حفظ الخيارات الافتراضية";
    }

    const selectedSet = new Set(activeFormatIds());

    const renderFormats = () => {
      const grid = $("#savefmtgrid");
      grid.replaceChildren();
      RasedExport.FORMATS.forEach((fmt) => {
        const card = document.createElement("label");
        const isOn = selectedSet.has(fmt.id);
        card.className = "save-fmt-card" + (isOn ? " on" : "");

        const chk = document.createElement("input");
        chk.type = "checkbox";
        chk.value = fmt.id;
        chk.checked = isOn;
        chk.onchange = () => {
          if (chk.checked) selectedSet.add(fmt.id);
          else selectedSet.delete(fmt.id);
          card.classList.toggle("on", chk.checked);
          refreshPlanUI();
        };

        const body = document.createElement("div");
        body.className = "save-fmt-body";
        const head = document.createElement("div");
        head.className = "save-fmt-head";
        const nm = document.createElement("span");
        nm.textContent = fmt.name;
        const extBadge = document.createElement("span");
        extBadge.className = "save-fmt-ext";
        extBadge.textContent = fmt.id === "word-json" ? "1word.json" : fmt.ext;
        head.append(nm, extBadge);

        const desc = document.createElement("div");
        desc.className = "save-fmt-desc";
        desc.textContent = fmt.desc;
        body.append(head, desc);

        const onlyBtn = document.createElement("button");
        onlyBtn.type = "button";
        onlyBtn.className = "save-only-btn";
        onlyBtn.title = "حفظ بهذه الصيغة وحدها فقط";
        onlyBtn.textContent = "فقط";
        onlyBtn.onclick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          selectedSet.clear();
          selectedSet.add(fmt.id);
          renderFormats();
          refreshPlanUI();
        };

        card.append(chk, body, onlyBtn);
        grid.append(card);
      });
    };

    const renderTokens = () => {
      const box = $("#savetokens");
      if (box.childElementCount) return;
      [
        ["{surah}", "رقم السورة ٣ خانات (001)"],
        ["{surah_num}", "رقم السورة (1)"],
        ["{name}", "اسم السورة"],
        ["{reciter}", "اسم القارئ"],
        ["{audio}", "اسم ملف MP3 الأصلي"],
        ["{model}", "اسم النموذج"],
        ["{code}", "رمز القارئ"],
      ].forEach(([tok, tip]) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "save-token-chip";
        b.title = tip;
        b.textContent = "+ " + tok;
        b.onclick = () => {
          const inp = $("#savetpl");
          const cur = inp.value.trim();
          inp.value = !cur ? tok : /[_.\-]$/.test(cur) ? cur + tok : cur + "_" + tok;
          refreshPlanUI();
        };
        box.append(b);
      });
    };

    const refreshPlanUI = () => {
      const orderedIds = RasedExport.FORMATS.map((f) => f.id).filter((id) => selectedSet.has(id));
      const curTpl = $("#savetpl").value.trim() || "{surah}_{name}";
      const curRec = $("#savereciter").value.trim();
      const curFolder = $("#saveoutdir").value.trim() || defaultOutDir();

      // Contextual options visibility
      const hasSubScope = orderedIds.some((id) => {
        const f = RasedExport.FORMATS.find((x) => x.id === id);
        return f && f.hasScope && id !== "csv";
      });
      const hasCsv = orderedIds.includes("csv");
      const hasCuts = orderedIds.some((id) => {
        const f = RasedExport.FORMATS.find((x) => x.id === id);
        return f && f.hasCuts;
      });
      $("#savesubscopewrap").hidden = !hasSubScope;
      $("#savecsvscopewrap").hidden = !hasCsv;
      $("#savefmtopts").hidden = !hasSubScope && !hasCsv;
      $("#savecutswrap").hidden = !hasCuts;

      // Render naming presets with live sample output
      const pGrid = $("#savepresets");
      pGrid.replaceChildren();
      Storage.NAMING_PRESETS.forEach((pr) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "save-preset-btn" + (curTpl === pr.tpl ? " active" : "");
        const exBase = outBase(sampleSurah, {
          tpl: pr.tpl,
          surahName: sName,
          reciter: curRec || "القارئ",
          audioFile: sampleAudio,
        });
        const sampleExt = orderedIds.length === 1
          ? ((RasedExport.FORMATS.find((x) => x.id === orderedIds[0]) || {}).ext || ".json")
          : "";
        const tSpan = document.createElement("span");
        tSpan.className = "save-preset-title";
        tSpan.textContent = "✦ " + pr.label;
        const eSpan = document.createElement("span");
        eSpan.className = "save-preset-ex";
        eSpan.textContent = exBase + sampleExt;
        const hSpan = document.createElement("span");
        hSpan.className = "save-preset-hint";
        hSpan.textContent = pr.hint;
        btn.append(tSpan, eSpan, hSpan);
        btn.onclick = () => {
          $("#savetpl").value = pr.tpl;
          refreshPlanUI();
        };
        pGrid.append(btn);
      });

      // Render live preview box
      const box = $("#saveplanbox");
      box.replaceChildren();
      $("#savego").disabled = !orderedIds.length;
      if (!orderedIds.length) {
        box.textContent = "⚠ اختر صيغة واحدة على الأقل للمتابعة.";
        return;
      }
      const base = outBase(sampleSurah, {
        tpl: curTpl,
        surahName: sName,
        reciter: curRec,
        audioFile: sampleAudio,
      });
      const planned = Storage.planFormatFilenames(sampleSurah, base, orderedIds, RasedExport.FORMATS);
      const line1 = document.createElement("div");
      const targetRoot = (saveDlgCtx.mode === "single" ? (singleSaveDir || dirHandle) : dirHandle);
      const rootLabel = targetRoot ? targetRoot.name + " / " : "";
      line1.textContent = "📁 مكان الحفظ: " + rootLabel + curFolder + " — يُحفظ بهذه الصيغة فقط (" + AR(planned.length) + " ملف):";
      line1.style.fontWeight = "700";

      const pills = document.createElement("div");
      pills.className = "save-plan-files";
      planned.forEach((p) => {
        const pill = document.createElement("span");
        pill.className = "save-plan-pill";
        pill.textContent = p.filename;
        pills.append(pill);
      });
      box.append(line1, pills);
    };

    renderFormats();
    renderTokens();
    refreshPlanUI();

    $("#savetpl").oninput = refreshPlanUI;
    $("#savereciter").oninput = refreshPlanUI;
    $("#saveoutdir").oninput = refreshPlanUI;
    $("#saveoutreset").onclick = () => {
      $("#saveoutdir").value = defaultOutDir(currentEngine());
      refreshPlanUI();
    };
    $("#savefmtall").onclick = () => {
      RasedExport.FORMATS.forEach((f) => selectedSet.add(f.id));
      renderFormats();
      refreshPlanUI();
    };
    $("#savefmtclear").onclick = () => {
      selectedSet.clear();
      selectedSet.add("qua-v2");
      renderFormats();
      refreshPlanUI();
    };

    return new Promise((resolve) => {
      savePlanResolver = resolve;
      $("#savego").onclick = () => {
        const orderedIds = RasedExport.FORMATS.map((f) => f.id).filter((id) => selectedSet.has(id));
        if (!orderedIds.length) return;
        const tpl = $("#savetpl").value.trim() || "{surah}_{name}";
        const reciter = $("#savereciter").value.trim();
        const outName = $("#saveoutdir").value.trim() || defaultOutDir(currentEngine());
        const csvScope = $("#savecsvscope").value || "groups";
        const subScope = $("#savesubscope").value || "groups";
        const useCuts = $("#savecuts").checked;

        savePrefs.formats = orderedIds;
        savePrefs.csvScope = csvScope;
        savePrefs.subScope = subScope;
        savePrefs.useCuts = useCuts;
        if ($("#filetpl")) $("#filetpl").value = tpl;
        if ($("#reciter")) $("#reciter").value = reciter;
        if ($("#outname")) $("#outname").value = outName;
        if ($("#csvscope")) $("#csvscope").value = csvScope;
        persistSettings();
        updateSavePreview();

        const fn = savePlanResolver;
        savePlanResolver = null;
        dlg.close();
        if (fn) fn({ formats: orderedIds, tpl, reciter, outName, csvScope, subScope, useCuts });
      };
      $("#savecancel").onclick = $("#savedlgclose").onclick = () => {
        const fn = savePlanResolver;
        savePlanResolver = null;
        dlg.close();
        if (fn) fn(null);
      };
      if (!dlg.open) dlg.showModal();
    });
  }

  function initExportDialog() {
    const sel = $("#expfmt");
    if (!sel.options.length) {
      RasedExport.FORMATS.forEach((f) => sel.append(new Option(f.name, f.id)));
      sel.value = "qua-v2";
      $("#expcuts").checked = true;
    }
    const update = () => {
      const fmt = RasedExport.FORMATS.find((f) => f.id === sel.value) || RasedExport.FORMATS[0];
      $("#expdesc").textContent = fmt.desc;
      $("#expscopewrap").hidden = !fmt.hasScope;
      $("#expcutswrap").hidden = !fmt.hasCuts;
      if (!expCtx) return;
      if (expCtx.batch) {
        $("#expcopy").hidden = true;
        $("#expinfo").textContent =
          "سيتم تصدير كل السور المزمّنة إلى مجلد فرعي «" + resolvedOutName() + " / " + fmt.folder + "» بصيغة " + fmt.ext;
      } else {
        $("#expcopy").hidden = false;
        if (fmt.id === "word-json") {
          $("#expinfo").textContent = "الملف " + RasedExport.exportFilename(expCtx.doc, fmt.id) + " · التوقيت من بداية التسجيل";
          return;
        }
        const out = RasedExport.exportDoc(expCtx.doc, fmt.id, { scope: $("#expscope").value, useCuts: $("#expcuts").checked });
        const kb = out.bytes >= 1024 ? AR((out.bytes / 1024).toFixed(1)).replace(".", "٫") + " ك.ب" : AR(out.bytes) + " بايت";
        $("#expinfo").textContent = "الملف: " + out.filename + " · الحجم التقريبي: " + kb;
      }
    };
    sel.onchange = () => {
      if (sel.value === "qua-v2" || sel.value === "qua-v2-pretty" || sel.value === "qua-v2-sentences") $("#expcuts").checked = true;
      update();
    };
    $("#expscope").onchange = $("#expcuts").onchange = update;
    initExportDialog.update = update;
  }

  function openExportDialog(ctx) {
    expCtx = ctx;
    initExportDialog();
    $("#expdlg-h").textContent = ctx.batch ? "تصدير مجلد السور المزمّنة" : "تصدير التزمين — " + (ctx.doc.surah_name || "");
    initExportDialog.update();
    $("#expdlg").showModal();
  }

  async function runExportAction() {
    if (!expCtx) return;
    const fmtId = $("#expfmt").value;
    const optsE = { scope: $("#expscope").value, useCuts: $("#expcuts").checked };
    if (!expCtx.batch) {
      try {
        const out = await makeExport(expCtx.doc, fmtId, optsE);
        S.downloadBlob(out);
        $("#expdlg").close();
        say("✓ تم تصدير الملف " + out.filename + ".");
      } catch (err) {
        $("#expinfo").textContent = err.message;
      }
      return;
    }
    if (busy || !dirHandle) return;
    const granted = await Storage.ensureWritePermission(dirHandle);
    updatePermUI(granted);
    if (!granted) { say("⚠ يحتاج راصد إلى إذن التعديل على ملفات المجلد قبل التصدير."); return; }
    setBusy(true);
    $("#expgo").disabled = true;
    $("#expdlg").close();
    try {
      const od = await outDir(false);
      if (!od) { say("لا يوجد مجلد تزمينات للتصدير بعد."); return; }
      const sources = Storage.jsonSources(await Storage.listOutputFiles(od));
      if (!sources.length) { say("لا توجد ملفات JSON مزمّنة في المجلد."); return; }
      const fmt = RasedExport.FORMATS.find((f) => f.id === fmtId) || RasedExport.FORMATS[0];
      // Write inside the active model's folder (od), never root dirHandle, so models never overwrite each other
      const targetDir = await od.getDirectoryHandle(fmt.folder, { create: true });
      const written = new Set(), skipped = [];
      for (const [i, { base, names }] of sources.entries()) {
        say("تصدير " + AR(i + 1) + " من " + AR(sources.length) + ": " + base);
        prog("#prog", (i + 1) / sources.length);
        let doc;
        for (const nm of names) {
          try {
            const raw = await (await (await od.getFileHandle(nm)).getFile()).text();
            const candidate = timingDoc(JSON.parse(raw));
            if (candidate?.ayahs?.length) { doc = candidate; break; }
          } catch (error) { console.warn("[rased] export", nm, error); }
        }
        if (!doc) { skipped.push(base); continue; }
        const out = await makeExport(doc, fmtId, optsE);
        let filename = out.filename;
        for (let suffix = 1; written.has(filename.toLowerCase()); suffix++) {
          filename = base + (suffix === 1 ? "" : "_" + suffix) + fmt.ext;
        }
        await Storage.writeTextFile(targetDir, filename, out.content);
        written.add(filename.toLowerCase());
      }
      say("تم تصدير " + AR(written.size) + " ملف بصيغة " + fmt.name + " داخل المجلد «" + resolvedOutName() + " / " + fmt.folder + "»." +
        (skipped.length ? " ⚠ تعذّرت قراءة " + skipped.join("، ") : ""));
    } catch (e) {
      console.error(e);
      say(qlSay(e));
    } finally {
      setBusy(false);
      prog("#prog", null);
      $("#expgo").disabled = false;
    }
  }

  async function addHeaders() {
    if (busy) return;
    if (!dirHandle) { say("اختر مجلد المصحف أولًا."); return; }
    const granted = await Storage.ensureWritePermission(dirHandle);
    updatePermUI(granted);
    if (!granted) { say("⚠ يحتاج راصد إلى إذن التعديل على ملفات المجلد قبل إضافة الترويسة."); return; }
    setBusy(true);
    $("#hdr").disabled = true;
    const tally = { Xing: 0, Info: 0, had: 0, bad: 0 };
    let out = null;
    try {
      for (const q of queue.filter((x) => /\.mp3$/i.test(x.name))) {
        say("الترويسة: " + q.name);
        const r = Mp3Header.fix(new Uint8Array(await (await q.h.getFile()).arrayBuffer()));
        if (r.had) { tally.had += 1; q.note = "فيه ترويسة (" + r.had + ")"; continue; }
        if (!r.out) { tally.bad += 1; q.note = "لم تُضف الترويسة: " + r.bad; continue; }
        out = out || (await dirHandle.getDirectoryHandle("mp3_بترويسة", { create: true }));
        await Storage.writeTextFile(out, q.name, r.out);
        tally[r.vbr ? "Xing" : "Info"] += 1;
        q.note = "✓ نسخة بترويسة " + (r.vbr ? "Xing (متغيّر المعدّل: القفز تقريبي)" : "Info (ثابت المعدّل)");
        paintQueue();
      }
      say(
        "الترويسة: أُضيفت لـ" + AR(tally.Xing + tally.Info) + " ملف" +
        (tally.Xing ? " (" + AR(tally.Xing) + " متغيّر المعدّل)" : "") +
        "، و" + AR(tally.had) + " فيها ترويسة من قبل" +
        (tally.bad ? "، و" + AR(tally.bad) + " تعذّرت" : "") +
        (tally.Xing + tally.Info ? ". النسخ في المجلد الفرعي «mp3_بترويسة»." : ".")
      );
    } catch (e) {
      console.error(e);
      say(qlSay(e));
    } finally {
      setBusy(false);
      $("#hdr").disabled = false;
      paintQueue();
    }
  }

  // Single file workflow (always targets the folder next to the MP3 file with upfront write permission)
  async function isDirectChildOf(dir, fh) {
    if (!dir || !fh || typeof dir.resolve !== "function") return false;
    try {
      const rel = await dir.resolve(fh);
      return Array.isArray(rel) && rel.length === 1;
    } catch (e) {
      return false;
    }
  }

  async function matchContainingDir(fh) {
    if (!fh) return null;
    const candidates = [singleSaveDir, dirHandle, lastDirCandidate].filter(Boolean);
    for (const d of candidates) {
      if (await isDirectChildOf(d, fh)) return d;
    }
    return null;
  }

  async function pickSingleSaveDir(optsP) {
    const o = optsP || {};
    if (!window.showDirectoryPicker) {
      say("اختيار مجلد الحفظ يحتاج Chrome أو Edge.");
      return null;
    }
    try {
      const startIn = singleFileHandle || singleSaveDir || dirHandle || lastDirCandidate || undefined;
      const pickerOpts = { id: "rased-mp3", mode: "readwrite" };
      if (startIn) pickerOpts.startIn = startIn;
      const chosen = await window.showDirectoryPicker(pickerOpts);
      singleSaveDir = chosen;
      const granted = await Storage.ensureWritePermission(singleSaveDir);
      if (granted && !dirHandle) {
        await Storage.saveLastDirHandle(singleSaveDir);
        lastDirCandidate = singleSaveDir;
      }
      updateSavePreview();
      await refreshPermBanner();
      if (!granted) {
        say("⚠ لم يُمنح إذن التعديل على المجلد «" + singleSaveDir.name + "» بعد.");
        return null;
      }
      say("✓ سيُحفظ ملف التزمين والجدول بجوار MP3 في: " + singleSaveDir.name + " / " + resolvedOutName());
      return singleSaveDir;
    } catch (e) {
      if (o.silentGestureError && e && (e.name === "SecurityError" || e.name === "NotAllowedError")) {
        return null;
      }
      if (e && e.name !== "AbortError") {
        say("تعذّر اختيار مجلد الحفظ: " + ((e && e.message) || e));
      }
      return null;
    }
  }

  async function ensureSingleSaveDir(optsP) {
    const o = optsP || {};
    if (!window.showDirectoryPicker) return null;
    if (singleFileHandle) {
      const matched = await matchContainingDir(singleFileHandle);
      if (matched) {
        singleSaveDir = matched;
      } else if (singleSaveDir && !(await isDirectChildOf(singleSaveDir, singleFileHandle))) {
        singleSaveDir = null;
      }
    }
    const existing = singleSaveDir || (!singleFileHandle ? dirHandle : null);
    if (existing) {
      try {
        const ok = await Storage.ensureWritePermission(existing);
        if (existing === dirHandle) updatePermUI(ok);
        updateSavePreview();
        await refreshPermBanner();
        if (ok) {
          if (!dirHandle) {
            await Storage.saveLastDirHandle(existing);
            lastDirCandidate = existing;
          }
          return existing;
        }
      } catch (e) {
        if (o.silentGestureError) return null;
      }
    }
    return pickSingleSaveDir(o);
  }

  async function pickSingleAudio() {
    if (!window.showOpenFilePicker) {
      $("#file").value = "";
      $("#file").click();
      return;
    }
    try {
      const startIn = singleFileHandle || singleSaveDir || dirHandle || lastDirCandidate || undefined;
      const pickerOpts = {
        id: "rased-mp3",
        types: [{
          description: "ملف تلاوة صوتي",
          accept: { "audio/*": [".mp3", ".wav", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".wma"] },
        }],
      };
      if (startIn) pickerOpts.startIn = startIn;
      const [fh] = await window.showOpenFilePicker(pickerOpts);
      const file = await fh.getFile();
      await onePicked(file, fh);
    } catch (e) {
      if (e && e.name !== "AbortError") say("تعذّر فتح الملف الصوتي: " + ((e && e.message) || e));
    }
  }

  async function onePicked(droppedFile, fileHandle) {
    const file = droppedFile || $("#file").files[0];
    if (!file) return;
    singleFile = file;
    singleFileHandle = fileHandle || null;
    if (singleFileHandle) {
      const matched = await matchContainingDir(singleFileHandle);
      singleSaveDir = matched || null;
    }
    $("#onerow").hidden = false;
    $("#onename").textContent = "🎵 " + file.name;
    $("#one").focus();
    updateSavePreview();
    await refreshPermBanner();
    // Best-effort upfront permission / folder check beside the MP3 right away if user activation is still active
    if (window.showDirectoryPicker) {
      const activeTarget = singleSaveDir || (!singleFileHandle ? dirHandle : null);
      const alreadyGranted = activeTarget && (await Storage.queryWritePermission(activeTarget));
      if (!alreadyGranted) {
        await ensureSingleSaveDir({ silentGestureError: true });
      }
    }
    if (singleFile !== file) return;
    const n = surahOf(file.name);
    if (n) {
      $("#one").disabled = busy;
      $("#surah").value = n;
      $("#onehow").textContent = "عرفتُ السورة من اسم الملف.";
      return;
    }
    $("#surah").value = "";
    $("#one").disabled = true;
    $("#onehow").textContent = "أتعرّف على السورة من صوت أول التلاوة… (أول مرة ينزّل النموذج)";
    try {
      const r = await pipeline.surahBySound(file);
      if (singleFile !== file) return;
      $("#surah").value = r.surah;
      $("#onehow").textContent = "عرفتُها من صوت أول التلاوة (وأقرب سورة بعدها: " + META.surahs[r.next].name + "). إن كانت غيرها فاخترها.";
    } catch (e) {
      console.error(e);
      if (singleFile === file) $("#onehow").textContent = "لم أتعرّف عليها: اخترها. (" + qlSay(e) + ")";
    } finally {
      if (singleFile === file && !busy) $("#one").disabled = false;
    }
  }

  async function one() {
    const file = singleFile || $("#file").files[0];
    const surah = +$("#surah").value;
    if (!file) { say("اختر الملف أولًا."); return; }
    if (!surah) { say("اختر سورة الملف أولًا."); $("#surah").focus(); return; }
    if (busy) return;
    let targetDir = singleSaveDir || (!singleFileHandle ? dirHandle : null);
    let canWriteDir = false;
    if (window.showDirectoryPicker) {
      targetDir = await ensureSingleSaveDir({ silentGestureError: false });
      canWriteDir = !!(targetDir && (await Storage.queryWritePermission(targetDir)));
      if (!canWriteDir) {
        say("⚠ يجب اختيار مجلد ملف MP3 والسماح بالتعديل ليُحفظ ملف التزمين والجدول بجوار MP3 مباشرة (وليس في التنزيلات).");
        return;
      }
    } else if (targetDir) {
      canWriteDir = await Storage.ensureWritePermission(targetDir);
    }
    const plan = await promptSavePlan({
      mode: "single",
      surah,
      audioFile: file.name,
    });
    if (!plan || busy || singleFile !== file) return;
    setBusy(true);
    cancelled = false;
    $("#one").disabled = true;
    const t0 = performance.now();
    const engId = currentEngine();
    try {
      const len = await lengthOf(file);
      const r = activeRate();
      const eta = () => {
        $("#eta").textContent =
          "⏱ مدة الملف " + hm(len) + "، ويستغرق نحو " + hm(len * r) +
          ($("#rv").checked ? " مع المراجعة" : "") +
          " · مضى " + hm((performance.now() - t0) / 1000) + ".";
      };
      eta();
      const ticker = setInterval(eta, 5000);
      const doc = await pipeline.timeFile(file, surah, opts(), (t, p) => { say(t); prog("#prog", p); }).finally(() => clearInterval(ticker));
      Engines.recordRun(engId, len, (performance.now() - t0) / 1000, $("#verifytiming").checked);
      const base = outBase(surah, { tpl: plan.tpl, reciter: plan.reciter, audioFile: file.name });
      const detInfo =
        (doc.recitation_type === "teaching"
          ? "🎓 مصحف معلّم (" + AR(doc.teaching_segments || 0) + " مقطعًا)"
          : doc.recitation_type === "mixed"
            ? "🔁 تلاوة مع إعادات"
            : "📖 تلاوة متصلة") +
        " · " + (doc.recording === "reverb" ? "🔊 فيها صدى" : "🎙 صوت خام");
      let save;
      if (canWriteDir && targetDir) {
        const folderName = plan.outName || resolvedOutName();
        const out = await targetDir.getDirectoryHandle(folderName, { create: true });
        const writePlan = (d) => Storage.writeSurahOutputs(out, surah, d, outputOpts(surah, {
          existingBase: base,
          formats: plan.formats,
          tpl: plan.tpl,
          reciter: plan.reciter,
          audioFile: file.name,
          csvScope: plan.csvScope,
          subScope: plan.subScope,
          useCuts: plan.useCuts,
        }));
        const saved = await writePlan(doc);
        save = async (d) => {
          await Storage.requireWritePermission(targetDir);
          const rs = await writePlan(d);
          if (rs.warnings.length) throw new Error(rs.warnings.join(" / "));
        };
        const savedMsg = saved.files.join(" + ");
        const warnMsg = saved.warnings.length ? " · ⚠ " + saved.warnings.join(" / ") : "";
        say(
          "تمّ في " + hms((performance.now() - t0) / 1000) + " (" + detInfo + ")، وحُفظت الصيغة المطلوبة فقط (" +
          savedMsg + ") في مجلد «" + targetDir.name + " / " + folderName + "»." + warnMsg +
          " " + timingNote(doc) + " راجعه أدناه، و«احفظ» يحدّث النسخة مباشرة."
        );
      } else {
        const planned = Storage.planFormatFilenames(surah, base, plan.formats, RasedExport.FORMATS);
        save = async (d) => {
          for (const item of planned) {
            const scope = item.formatId === "csv" ? plan.csvScope : plan.subScope;
            S.downloadBlob(await makeExport(d, item.formatId, {
              baseName: base,
              customFilename: item.filename,
              scope,
              useCuts: plan.useCuts,
            }));
          }
        };
        await save(doc);
        say("تمّ في " + hms((performance.now() - t0) / 1000) + " (" + detInfo + ")، ونُزّلت الصيغة المطلوبة فقط (" + planned.map((x) => x.filename).join(" + ") + ").");
      }
      openEditor(doc, file, save);
    } catch (e) {
      console.error(e);
      say(qlSay(e));
    } finally {
      setBusy(false);
      prog("#prog", null);
      $("#one").disabled = false;
    }
  }

  async function openForReview() {
    try {
      const [jh] = await window.showOpenFilePicker({ types: [{ description: "ملف تزمين", accept: { "application/json": [".json"] } }] });
      await Storage.ensureWritePermission(jh);
      const rawDoc = JSON.parse(await (await jh.getFile()).text());
      const detectedFmt = detectJsonFormatId(rawDoc, jh.name);
      const doc = timingDoc(rawDoc);
      if (!doc.surah_name && META && META.surahs[doc.surah_number]) doc.surah_name = META.surahs[doc.surah_number].name;
      const [ah] = await window.showOpenFilePicker({ types: [{ description: "صوت التلاوة", accept: { "audio/*": [".wav", ".mp3", ".m4a", ".flac", ".ogg"] } }] });
      const audioFile = await ah.getFile();
      if (doc._word_source) doc.audio_duration = await lengthOf(audioFile);
      openEditor(doc, audioFile, async (d) => {
        await Storage.requireWritePermission(jh);
        const content = (await makeExport(d, detectedFmt, { useCuts: savePrefs.useCuts !== false })).content;
        await Storage.writeHandle(jh, content);
      });
    } catch (e) {
      if (e.name !== "AbortError") say("تعذّر فتح الملف: " + e.message);
    }
  }

  // Drag and drop a single audio file (or folder) onto workspace card
  const workCard = $("#workcard");
  ["dragenter", "dragover"].forEach((ev) => workCard.addEventListener(ev, (e) => { e.preventDefault(); workCard.classList.add("dragover"); }));
  ["dragleave", "drop"].forEach((ev) => workCard.addEventListener(ev, () => workCard.classList.remove("dragover")));
  workCard.addEventListener("drop", async (e) => {
    e.preventDefault();
    const item = e.dataTransfer && e.dataTransfer.items && e.dataTransfer.items[0];
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    let handle = null;
    if (item && typeof item.getAsFileSystemHandle === "function") {
      try { handle = await item.getAsFileSystemHandle(); } catch (err) {}
    }
    if (handle && handle.kind === "directory") {
      await openFolderHandle(handle);
      return;
    }
    if (!f) return;
    if (!AUDIO.test(f.name) && !(f.type || "").startsWith("audio/")) { say("الرجاء إفلات ملف صوتي صالح."); return; }
    await onePicked(f, handle && handle.kind === "file" ? handle : null);
  });

  // Close dialogs on backdrop click
  [$("#qdlg"), $("#setdlg"), $("#expdlg"), $("#savedlg"), $("#tasmeedlg")].forEach((dlg) => {
    if (!dlg) return;
    dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
  });
  if ($("#savedlg")) {
    $("#savedlg").addEventListener("close", () => {
      if (savePlanResolver) {
        const fn = savePlanResolver;
        savePlanResolver = null;
        fn(null);
      }
    });
  }
  if ($("#setopenformats")) {
    $("#setopenformats").onclick = () => promptSavePlan({ mode: "settings", surah: 1, audioFile: "001.mp3" });
  }

  // Word-JSON converter (inside Other Tools in Settings)
  $("#wordconvert").onclick = () => $("#wordinput").click();
  $("#wordinput").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    try {
      const doc = timingDoc(JSON.parse(await file.text()));
      const out = await makeExport(doc, "word-json");
      S.downloadBlob(out);
      if ($("#setdlg") && $("#setdlg").open) $("#setdlg").close();
      say("✓ تم تحويل التزمين إلى " + out.filename + " دون تحليل الصوت. يشمل كلمات الآيات وإعاداتها فقط.");
    } catch (err) {
      if ($("#setdlg") && $("#setdlg").open) $("#setdlg").close();
      say("تعذّر التحويل. " + err.message);
    }
  };

  // Export dialog events
  $("#expclose").onclick = () => $("#expdlg").close();
  $("#expgo").onclick = runExportAction;
  $("#expcopy").onclick = async () => {
    if (!expCtx || expCtx.batch) return;
    try {
      const out = await makeExport(expCtx.doc, $("#expfmt").value, { scope: $("#expscope").value, useCuts: $("#expcuts").checked });
      await navigator.clipboard.writeText(out.content);
      const b = $("#expcopy");
      const old = b.textContent;
      b.textContent = "✓ نُسخ";
      setTimeout(() => { b.textContent = old; }, 1500);
    } catch (e) {
      say("تعذّر النسخ إلى الحافظة.");
    }
  };
  $("#batchexport").onclick = () => openExportDialog({ batch: true });

  // General UI events
  $("#aboutbtn").onclick = () => {
    const card = $("#aboutcard");
    const open = card.hidden;
    card.hidden = !open;
    $("#aboutbtn").setAttribute("aria-expanded", String(open));
  };
  $("#keypill").onclick = openKeySettings;
  $("#quickkeyset").onclick = openKeySettings;
  $("#keytoggle").onclick = () => { keyState.reveal = !keyState.reveal; renderKeyUI(); };
  $("#keycopy").onclick = async () => {
    if (!keyState.key) return;
    try {
      await navigator.clipboard.writeText(keyState.key);
      const b = $("#keycopy");
      const old = b.textContent;
      b.textContent = "✓ نُسخ";
      setTimeout(() => { b.textContent = old; }, 1500);
    } catch (e) {
      keyState.reveal = true;
      renderKeyUI();
      $("#keydisplay").select();
    }
  };
  $("#keycheck").onclick = recheckSavedKey;
  $("#keyclear").onclick = clearSavedKey;
  bindKeyInput($("#keypaste"), $("#keypastehint"), $("#keysave"));
  bindKeyInput($("#quickkey"), $("#quickkeyhint"), $("#quickkeysave"));

  $("#hdr").onclick = addHeaders;
  $("#qopen").onclick = () => { $("#qfilter").value = ""; paintQueue(); $("#qdlg").showModal(); };
  $("#qclose").onclick = () => $("#qdlg").close();
  $("#setopen").onclick = () => { renderKeyUI(); $("#setdlg").showModal(); };
  $("#setclose").onclick = () => $("#setdlg").close();
  $("#qfind").oninput = $("#qfilter").onchange = () => paintQueue();
  $("#qselall").onclick = () => {
    getFilteredQueue().forEach((q) => {
      if (q.surah && q.state !== "run") { q.selected = true; q.manualSelect = true; }
    });
    paintQueue();
    paintEta();
  };
  $("#qselnone").onclick = () => {
    getFilteredQueue().forEach((q) => {
      if (q.surah && q.state !== "run") { q.selected = false; q.manualSelect = true; }
    });
    paintQueue();
    paintEta();
  };
  $("#qselinv").onclick = () => {
    getFilteredQueue().forEach((q) => {
      if (q.surah && q.state !== "run") { q.selected = !q.selected; q.manualSelect = true; }
    });
    paintQueue();
    paintEta();
  };
  $("#qseldef").onclick = () => {
    queue.forEach((q) => {
      if (q.state !== "run") { q.manualSelect = false; q.selected = defaultSelected(q); }
    });
    paintQueue();
    paintEta();
  };
  $("#qstart").onclick = () => {
    $("#qdlg").close();
    startFolderTiming();
  };
  $("#revgo").onclick = () => { const q = queue.find((x) => x.name === $("#revpick").value); if (q) review(q); };

  for (const id of ["engine", "setengine"]) {
    $("#" + id).replaceChildren(...Engines.list().map(engine => new Option(engine.optionLabel, engine.id)));
  }
  $("#setspeedmode").replaceChildren(...Array.from($("#speedmode").options, option => option.cloneNode(true)));

  // Persist general settings on this computer
  $("#engine").value = "quranlab";
  const KEEP = ["engine", "verifytiming", "speedmode", "outname", "filetpl", "csvscope", "pause", "pattern", "back", "rec", "lead", "basmala", "skip", "rv"];
  try {
    const v = JSON.parse(localStorage.getItem("tazmin.settings") || "{}");
    KEEP.forEach((id) => {
      if (!(id in v)) return;
      const e = $("#" + id);
      if (!e) return;
      if (e.type === "checkbox") e.checked = !!v[id];
      else if (e.tagName !== "SELECT" || Array.from(e.options).some(o => o.value === v[id])) e.value = v[id];
    });
    if (Array.isArray(v.saveFormats) && v.saveFormats.length) {
      savePrefs.formats = v.saveFormats;
    } else if (v.jsonfmt) {
      const mapLegacy = { pretty: "munajjam-pretty", compact: "munajjam-min", "word-json": "word-json", "qua-v2": "qua-v2" };
      savePrefs.formats = [mapLegacy[v.jsonfmt] || "qua-v2"];
      if (v.savecsv) savePrefs.formats.push("csv");
    }
    if (v.subScope) savePrefs.subScope = v.subScope;
    if (!v.csvDefaultGroupsMigrated) {
      savePrefs.csvScope = "groups";
      if ($("#csvscope")) $("#csvscope").value = "groups";
    } else if (v.csvscope) {
      savePrefs.csvScope = v.csvscope;
    }
    if (typeof v.useCuts === "boolean") savePrefs.useCuts = v.useCuts;
  } catch (e) {}
  syncOutDirForEngine(currentEngine());
  const persistSettings = () => {
    const v = {};
    KEEP.forEach((x) => {
      const e = $("#" + x);
      if (e) v[x] = e.type === "checkbox" ? e.checked : e.value;
    });
    v.saveFormats = activeFormatIds();
    v.subScope = savePrefs.subScope;
    v.useCuts = savePrefs.useCuts;
    v.csvDefaultGroupsMigrated = true;
    try { localStorage.setItem("tazmin.settings", JSON.stringify(v)); } catch (e) {}
  };
  KEEP.forEach((id) => {
    const el = $("#" + id);
    if (el) el.addEventListener("change", persistSettings);
  });
  ["#reciter", "#rcode", "#outname", "#filetpl", "#csvscope"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.addEventListener("input", updateSavePreview);
    el.addEventListener("change", updateSavePreview);
  });
  $("#outname").addEventListener("change", () => { if (!busy && dirHandle) refreshFolderStatus(false); });
  $("#outreset").onclick = () => {
    $("#outname").value = defaultOutDir(currentEngine());
    persistSettings();
    updateSavePreview();
    if (!busy && dirHandle) refreshFolderStatus(false);
  };
  async function grantFolderWrite() {
    if (!dirHandle) return;
    const granted = await Storage.ensureWritePermission(dirHandle);
    updatePermUI(granted);
    await refreshPermBanner();
    if (granted) {
      say("✓ تم منح إذن التعديل على ملفات المجلد «" + dirHandle.name + "».");
      if (!busy && $("#skip").checked && queue.some((q) => q.state === "old")) runQueue(true);
    } else {
      say("⚠ لم يُمنح إذن التعديل على الملفات بعد.");
    }
  }
  $("#permbtn").onclick = grantFolderWrite;
  if ($("#permgrant")) {
    $("#permgrant").onclick = async () => {
      if (singleFile && !dirHandle) {
        await ensureSingleSaveDir({ silentGestureError: false });
      } else if (dirHandle) {
        await grantFolderWrite();
      } else if (lastDirCandidate) {
        await resumeLastFolder();
      } else {
        await pick();
      }
    };
  }
  if ($("#permpickother")) {
    $("#permpickother").onclick = async () => {
      if (singleFile && !dirHandle) await pickSingleSaveDir({ silentGestureError: false });
      else await pick();
    };
  }
  if ($("#resumedir")) $("#resumedir").onclick = resumeLastFolder;
  $("#onesavedir").onclick = () => pickSingleSaveDir({ silentGestureError: false });
  // When choosing a surah, prompt upfront for permission on the folder next to the MP3 if not granted yet
  $("#surah").addEventListener("change", async () => {
    if (!+$("#surah").value || !window.showDirectoryPicker) return;
    const target = singleSaveDir || (!singleFileHandle ? dirHandle : null);
    const ok = target && (await Storage.queryWritePermission(target));
    if (!ok) await ensureSingleSaveDir({ silentGestureError: true });
  });

  function onEngineChanged(val) {
    $("#engine").value = val;
    $("#setengine").value = val;
    syncOutDirForEngine(val);
    pipeline.clearPlanCache();
    updateEngineUI();
    updateSavePreview();
    renderKeyUI();
    paintEta();
    persistSettings();
    if (!busy && dirHandle) refreshFolderStatus(false);
  }
  function onSpeedChanged(val) {
    $("#speedmode").value = val;
    $("#setspeedmode").value = val;
    updateEngineUI();
    paintEta();
    persistSettings();
  }
  $("#engine").addEventListener("change", () => onEngineChanged($("#engine").value));
  $("#setengine").addEventListener("change", () => onEngineChanged($("#setengine").value));
  $("#speedmode").addEventListener("change", () => onSpeedChanged($("#speedmode").value));
  $("#setspeedmode").addEventListener("change", () => onSpeedChanged($("#setspeedmode").value));
  updateEngineUI();
  updateSavePreview();

  $("#pick").onclick = pick;
  $("#start").onclick = startFolderTiming;
  $("#one").onclick = one;
  $("#onepick").onclick = pickSingleAudio;
  $("#file").onchange = () => onePicked(null, null);
  $("#openrev").onclick = openForReview;
  $("#pausebtn").onclick = () => {
    paused = !paused;
    $("#pausebtn").textContent = paused ? "▶ استأنف" : "⏸ إيقاف مؤقت";
    say(paused ? "متوقف مؤقتًا…" : "استؤنف.");
  };
  $("#rv").onchange = $("#verifytiming").onchange = () => paintEta();
  $("#skip").onchange = () => {
    queue.forEach((q) => { if (!q.manualSelect && q.state !== "run") q.selected = defaultSelected(q); });
    paintQueue();
    paintEta();
  };
  $("#cancel").onclick = () => {
    if (confirm("يُلغى الطابور بعد المقطع الحالي. أتابع؟")) { cancelled = true; paused = false; }
  };

  boot().catch((e) => say("تعذّر تحميل بيانات المصحف من mobin.app: " + e.message));
})();
