/* Storage, permissions, flexible filename templating, and multi-format output writer for Rased.
   Handles:
   - IndexedDB persistence of last chosen directory handle (one-click resume + upfront permission)
   - Upfront File System Access readwrite permission checks
   - Flexible template-based filename generation ({surah}, {surah_num}, {name}, {reciter}, {code}, {model}, {audio})
   - Distinctive naming presets (NAMING_PRESETS) & collision-free multi-format filename planning
   - Saving ONLY the user-selected format(s) directly inside the model folder
   - Detecting existing outputs across all supported extensions without deleting earlier versions */
(function (root) {
  "use strict";

  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const getExporter = () => (typeof require === "function" ? require("./exporter.js") : root.RasedExport);
  const sss = S.sss;
  const safeSegment = S.safeSegment;

  const IDB_NAME = "rased-fs";
  const IDB_STORE = "handles";
  const LAST_DIR_KEY = "lastDir";

  const NAMING_PRESETS = [
    { id: "std", label: "الرقم واسم السورة", tpl: "{surah}_{name}", hint: "واضح ومرتب أبجديًا" },
    { id: "reciter", label: "شامل مع القارئ", tpl: "{surah}_{name}_{reciter}", hint: "الأفضل عند تعدد القراء" },
    { id: "audio", label: "مطابق لملف الصوت (MP3)", tpl: "{audio}", hint: "نفس اسم ملف الصوت تمامًا" },
    { id: "num3", label: "ترقيم المصاحف (٣ أرقام)", tpl: "{surah}", hint: "001 ، 002 … 114" },
    { id: "word", label: "نمط المصحف الذهبي", tpl: "{surah_num}word", hint: "1word ، 2word … 114word" },
    { id: "rec_first", label: "القارئ أولًا ثم السورة", tpl: "{reciter}_{surah}_{name}", hint: "فرز حسب اسم القارئ" },
    { id: "with_model", label: "مع اسم النموذج", tpl: "{surah}_{name}_{model}", hint: "يميّز النموذج في الاسم" },
    { id: "code_num", label: "رمزي برمجي", tpl: "{code}_{surah}", hint: "مناسب للتطبيقات وقواعد البيانات" },
  ];

  const KNOWN_EXTS = [
    ".sentences.qua.json",
    ".qua.min.json",
    ".qua.json",
    ".min.json",
    ".word.json",
    ".mobin.json",
    ".words.vtt",
    ".json",
    ".srt",
    ".vtt",
    ".txt",
    ".csv",
  ];

  function openIdb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB unavailable"));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    });
  }

  async function lastDirectory(mode, operation) {
    let db;
    try {
      db = await openIdb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, mode);
        const req = operation(tx.objectStore(IDB_STORE));
        tx.oncomplete = () => resolve(req.result || null);
        tx.onabort = () => reject(tx.error);
      });
    } catch {
      return null; // Remembering a folder is optional.
    } finally {
      if (db) db.close();
    }
  }

  const saveLastDirHandle = (handle) => handle && lastDirectory("readwrite", (store) => store.put(handle, LAST_DIR_KEY));
  const loadLastDirHandle = () => lastDirectory("readonly", (store) => store.get(LAST_DIR_KEY));
  const clearLastDirHandle = () => lastDirectory("readwrite", (store) => store.delete(LAST_DIR_KEY));

  async function queryWritePermission(handle) {
    if (!handle) return false;
    try {
      if (typeof handle.queryPermission === "function") {
        return (await handle.queryPermission({ mode: "readwrite" })) === "granted";
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  async function ensureWritePermission(handle) {
    if (!handle) return false;
    const opt = { mode: "readwrite" };
    try {
      if (typeof handle.queryPermission === "function") {
        if ((await handle.queryPermission(opt)) === "granted") return true;
      }
      if (typeof handle.requestPermission === "function") {
        return (await handle.requestPermission(opt)) === "granted";
      }
      return typeof handle.queryPermission !== "function";
    } catch (e) {
      return false;
    }
  }

  async function requireWritePermission(handle) {
    if (!(await ensureWritePermission(handle))) throw new Error("لم يُمنح إذن الكتابة. امنح الإذن ثم أعد الحفظ.");
  }

  function outBase(n, cfg) {
    const o = cfg || {};
    const rawTpl = o.tpl != null ? String(o.tpl) : "{surah}_{name}_{reciter}";
    const tpl = rawTpl.trim() || "{surah}_{name}";
    const surahName = o.surahName != null ? o.surahName : "surah";
    const audioStem = String(o.audioFile || "").replace(/\.[^.]+$/, "");
    const replaced = tpl
      .replace(/\{surah\}/gi, sss(n))
      .replace(/\{surah_num\}/gi, String(n))
      .replace(/\{name\}/gi, safeSegment(surahName))
      .replace(/\{reciter\}/gi, safeSegment(o.reciter || ""))
      .replace(/\{code\}/gi, safeSegment(o.code || ""))
      .replace(/\{model\}/gi, safeSegment(o.model || "tajweedformer"))
      .replace(/\{audio\}/gi, safeSegment(audioStem || sss(n)));
    const cleaned = replaced
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
      .replace(/\s+/g, "_")
      .replace(/_{2,}/g, "_")
      .replace(/-{2,}/g, "-")
      .replace(/[_-]*\.[_-]*/g, ".")
      .replace(/^[_.\-]+|[_.\-]+$/g, "");
    return cleaned || sss(n) + "_" + safeSegment(surahName);
  }

  /* Assigns exact, collision-free filenames for 1 or more chosen export formats.
     When only one plain-.json format (munajjam-pretty, qua-v2, word-json) is chosen,
     it gets `<baseName>.json`. When multiple plain-.json formats are chosen together,
     each gets a distinct extension (`.json`, `.qua.json`/`.qua.min.json`, `.word.json`). */
  function planFormatFilenames(surah, baseName, formatIds, allFormats) {
    const formats = Array.isArray(formatIds) && formatIds.length ? [...new Set(formatIds)] : ["munajjam-pretty"];
    const exp = getExporter();
    const catalog = allFormats || (exp && exp.FORMATS) || [];
    const byId = new Map(catalog.map((f) => [f.id, f]));
    const plainJsonSet = new Set(["munajjam-pretty", "qua-v2", "qua-v2-sentences", "word-json"]);
    const plainSelected = formats.filter((id) => plainJsonSet.has(id));
    const hasQuaPretty = formats.includes("qua-v2-pretty");
    const base = String(baseName || sss(surah)).trim() || sss(surah);
    const used = new Set();
    const out = [];

    for (const id of formats) {
      const fmt = byId.get(id);
      const defExt = (fmt && fmt.ext) || ".json";
      let ext = defExt;
      if (plainSelected.length > 1 && plainJsonSet.has(id)) {
        if (id === "munajjam-pretty") {
          ext = ".json";
        } else if (id === "qua-v2") {
          ext = plainSelected.includes("munajjam-pretty")
            ? (hasQuaPretty ? ".qua.min.json" : ".qua.json")
            : ".json";
        } else if (id === "qua-v2-sentences") {
          ext = (plainSelected.includes("munajjam-pretty") || plainSelected.includes("qua-v2"))
            ? ".sentences.qua.json"
            : ".json";
        } else if (id === "word-json") {
          ext = ".word.json";
        }
      }
      let filename = base + ext;
      if (used.has(filename.toLowerCase())) {
        filename = base + "." + id + defExt;
      }
      used.add(filename.toLowerCase());
      out.push({ formatId: id, filename, ext });
    }
    return out;
  }

  function matchesRecording(doc, surah, audioFile) {
    if (!doc || typeof doc !== "object") return false;
    if (doc.surah_number != null && Number(doc.surah_number) !== surah) return false;
    return !doc.audio_file || doc.audio_file === audioFile;
  }

  function checkBatchNames(plans) {
    const owners = new Map();
    for (const { source, filenames } of plans) {
      for (const filename of filenames) {
        const key = filename.normalize("NFC").toLowerCase();
        const other = owners.get(key);
        if (other && other !== source) {
          throw new Error("الملفان «" + other + "» و«" + source + "» ينتجان «" + filename + "». اختر قالبًا يميّز الملفات مثل {audio}.");
        }
        owners.set(key, source);
      }
    }
  }

  function stripKnownExt(filename) {
    const lower = filename.toLowerCase();
    for (const ext of KNOWN_EXTS) {
      if (lower.endsWith(ext)) return filename.slice(0, filename.length - ext.length);
    }
    return null;
  }

  function fileMatchesSurah(filename, surah) {
    const stem = stripKnownExt(filename);
    if (stem == null) return false;
    const pad = sss(surah);
    if (stem === pad || stem.startsWith(pad + "_") || stem.startsWith(pad + "-")) return true;
    if (stem.toLowerCase() === surah + "word") return true;
    const tokenRe = new RegExp("(?:^|[_\\-])" + pad + "(?:$|[_\\-])");
    return tokenRe.test(stem);
  }

  async function listOutputFiles(out) {
    const files = [];
    if (out) {
      for await (const [name, handle] of out.entries()) {
        if (handle.kind === "file" && stripKnownExt(name) != null) files.push(name);
      }
    }
    return files.sort();
  }

  // One recording may have multiple JSON representations from the same save.
  function jsonSources(names) {
    const grouped = new Map();
    for (const name of names) {
      if (!/\.json$/i.test(name)) continue;
      const base = stripKnownExt(name);
      const ext = name.slice(base.length).toLowerCase();
      const priority = [".json", ".min.json", ".qua.json", ".qua.min.json",
        ".sentences.qua.json", ".mobin.json", ".word.json"].indexOf(ext);
      if (!grouped.has(base)) grouped.set(base, []);
      grouped.get(base).push({ name, priority });
    }
    return [...grouped].map(([base, choices]) => ({
      base, names: choices.sort((a, b) => a.priority - b.priority).map(c => c.name),
    }));
  }

  function matchOutputs(names, surah, cfg) {
    const expectedBase = outBase(surah, cfg);
    const exact = names.filter((name) => stripKnownExt(name)?.toLowerCase() === expectedBase.toLowerCase());
    // Never associate another recording's JSON with an exact subtitle match.
    const files = exact.length ? exact : names.filter((name) => fileMatchesSurah(name, surah));
    const jsonFiles = files.filter((nm) => /\.json$/i.test(nm));
    // Prefer exact expectedBase.json, then plain .json / .min.json, then any .json
    const preferredJson =
      jsonFiles.find((nm) => nm.toLowerCase() === (expectedBase + ".json").toLowerCase()) ||
      jsonFiles.find((nm) => !/\.(?:qua|word|mobin)\.json$/i.test(nm)) ||
      jsonFiles[0] ||
      null;
    return { files, jsonFile: preferredJson, anyFile: preferredJson || files[0] || null };
  }

  async function findExistingOutputs(out, surah, cfg) {
    return matchOutputs(await listOutputFiles(out), surah, cfg);
  }

  async function findExistingJson(out, surah, cfg) {
    const res = await findExistingOutputs(out, surah, cfg);
    return res.jsonFile;
  }

  async function keepOld(out, nm, docOrText) {
    if (!out || !nm || docOrText == null) return;
    const keep = await out.getDirectoryHandle("قبل_إعادة_الحساب", { create: true });
    const payload = typeof docOrText === "string" ? docOrText : JSON.stringify(docOrText, null, 1);
    try {
      const previous = await (await keep.getFileHandle(nm)).getFile();
      if (previous.size) return;
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
    }
    await writeTextFile(keep, nm, payload);
  }

  async function writeHandle(handle, content) {
    const stream = await handle.createWritable();
    try {
      await stream.write(content);
      await stream.close();
    } catch (error) {
      try { await stream.abort(); } catch { /* Already closed or errored. */ }
      throw error;
    }
  }

  async function writeTextFile(dir, name, content) {
    await writeHandle(await dir.getFileHandle(name, { create: true }), content);
  }

  /* Writes ONLY the user-selected formats (`opts.formats`) using the chosen naming template (`opts.nameCfg`).
     Returns { files, primaryFile, jsonName, warnings }. */
  async function writeSurahOutputs(out, surah, doc, opts) {
    const o = opts || {};
    const baseName = o.existingBase || (o.existingName ? stripKnownExt(o.existingName) : null) || outBase(surah, o.nameCfg);
    const planned = planFormatFilenames(surah, baseName, o.formats);
    if (o.existingName && planned.length === 1) planned[0].filename = o.existingName;
    const readyDoc = root.Munajjam?.readings ? root.Munajjam.readings(doc) : doc;
    const warnings = [];
    const savedFiles = [];

    for (const item of planned) {
      const fmtId = item.formatId;
      const scope = fmtId === "csv" ? (o.csvScope || o.scope || "groups") : (o.subScope || o.scope || "groups");
      const useCuts = o.useCuts !== false;
      try {
        const exportFormat = o.makeExport || getExporter().exportDoc;
        const exported = await exportFormat(readyDoc, fmtId, {
          baseName, customFilename: item.filename, scope, useCuts,
        });
        await writeTextFile(out, exported.filename, exported.content);
        savedFiles.push(exported.filename);
      } catch (err) {
        console.warn("[rased-storage] format save failed:", fmtId, err);
        if (!savedFiles.length && item === planned[planned.length - 1]) throw err;
        warnings.push("تعذّر حفظ صيغة " + fmtId + ": " + ((err && err.message) || err));
      }
    }

    const jsonName = savedFiles.find((nm) => /\.json$/i.test(nm)) || null;
    return {
      files: savedFiles,
      primaryFile: savedFiles[0] || null,
      jsonName,
      warnings,
    };
  }

  const api = {
    NAMING_PRESETS,
    jsonSources,
    saveLastDirHandle,
    loadLastDirHandle,
    clearLastDirHandle,
    queryWritePermission,
    ensureWritePermission,
    requireWritePermission,
    outBase,
    matchesRecording,
    checkBatchNames,
    listOutputFiles,
    matchOutputs,
    planFormatFilenames,
    findExistingOutputs,
    findExistingJson,
    keepOld,
    writeHandle,
    writeTextFile,
    writeSurahOutputs,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedStorage = api;
})(typeof self !== "undefined" ? self : this);
