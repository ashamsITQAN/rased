/* Classic Web Worker running Golden-Quran/tasmee-engine (WebAssembly) off the main thread.
   All heavy inference (extractLogProbs, live checker, ayah locator) stays inside this worker
   so the browser UI, AudioWorklet microphone, pause/cancel buttons, and progress bar never freeze. */
"use strict";

importScripts("shared.js?v=3", "tasmee-adapter.js?v=3");

let engine = null;
const checkers = new Map();
let queue = Promise.resolve();

function copyF32(src) {
  return src instanceof Float32Array ? src : new Float32Array(src);
}

async function handle(m) {
  switch (m.type) {
    case "init": {
      if (engine) {
        try { await engine.dispose(); } catch (e) {}
        engine = null;
      }
      checkers.clear();
      const opts = Object.assign({}, m.options || {}, {
        onProgress(p) {
          self.postMessage({ type: "progress", progress: p });
        },
      });
      engine = await self.TasmeeAdapter.createDirect(opts);
      return { payload: { modelInfo: engine.modelInfo }, transfer: [] };
    }

    case "refUnits": {
      if (!engine) throw new Error("محرّك التسميع غير مهيّأ.");
      const u = await engine.refUnits(m.surah, m.ayah);
      const units = u.units instanceof Int32Array ? u.units.slice() : Int32Array.from(u.units);
      const words = u.words instanceof Int32Array ? u.words.slice() : Int32Array.from(u.words);
      return {
        payload: { units, words, wordCount: u.wordCount },
        transfer: [units.buffer, words.buffer],
      };
    }

    case "hearSamples": {
      if (!engine) throw new Error("محرّك التسميع غير مهيّأ.");
      const seg = copyF32(m.samples);
      const h = await engine.hearSamples(seg);
      const vals = h.values instanceof Float32Array ? h.values : Float32Array.from(h.values);
      return {
        payload: { frames: h.frames, classes: h.classes, values: vals },
        transfer: [vals.buffer],
      };
    }

    case "checkerCreate": {
      if (!engine) throw new Error("محرّك التسميع غير مهيّأ.");
      const map = m.lastWordsMap || null;
      const lastWordFn = map ? (ayNum) => map[ayNum] || null : undefined;
      const c = engine.createChecker(m.sura, m.first, m.last, lastWordFn);
      checkers.set(m.cid, c);
      return {
        payload: {
          ayahs: c.getAyahs(),
          currentAyah: c.currentAyah(),
          done: c.done(),
          error: c.error(),
          level: c.level(),
        },
        transfer: [],
      };
    }

    case "checkerFeed": {
      const c = checkers.get(m.cid);
      if (!c) throw new Error("جلسة التسميع غير موجودة.");
      const samples = copyF32(m.samples);
      const changed = !!c.feed(samples);
      return {
        payload: {
          changed,
          ayahs: changed ? c.getAyahs() : null,
          currentAyah: c.currentAyah(),
          done: c.done(),
          error: c.error(),
          level: c.level(),
        },
        transfer: [],
      };
    }

    case "checkerEnd": {
      const c = checkers.get(m.cid);
      if (!c) throw new Error("جلسة التسميع غير موجودة.");
      const changed = !!c.end();
      return {
        payload: {
          changed,
          ayahs: c.getAyahs(),
          currentAyah: c.currentAyah(),
          done: c.done(),
          error: c.error(),
          level: c.level(),
        },
        transfer: [],
      };
    }

    case "checkerFree": {
      const c = checkers.get(m.cid);
      if (c) {
        checkers.delete(m.cid);
        try { c.free(); } catch (e) {}
      }
      return { payload: { ok: true }, transfer: [] };
    }

    case "locateAudio": {
      if (!engine) throw new Error("محرّك التسميع غير مهيّأ.");
      const samples = copyF32(m.samples);
      const res = await engine.locateAudio(samples);
      return { payload: res, transfer: [] };
    }

    case "readable": {
      if (!engine) throw new Error("محرّك التسميع غير مهيّأ.");
      return { payload: engine.readable(m.phonemes), transfer: [] };
    }

    case "dispose": {
      for (const c of checkers.values()) {
        try { c.free(); } catch (e) {}
      }
      checkers.clear();
      if (engine) {
        const old = engine;
        engine = null;
        await old.dispose();
      }
      return { payload: { ok: true }, transfer: [] };
    }

    default:
      throw new Error("أمر غير معروف لعامل التسميع: " + m.type);
  }
}

self.onmessage = (e) => {
  const m = e.data;
  if (!m || m.id == null) return;
  queue = queue.then(async () => {
    try {
      const { payload, transfer } = await handle(m);
      self.postMessage({ id: m.id, ok: true, data: payload }, transfer || []);
    } catch (err) {
      self.postMessage({
        id: m.id,
        ok: false,
        error: String((err && err.message) || err),
        code: err && err.code,
      });
    }
  });
};
