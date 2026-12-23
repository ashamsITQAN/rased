/* Tasmee Engine (Golden-Quran/tasmee-engine, v0.4.8) browser & Node adapter for Rased.
   Runs 100% locally in WebAssembly (zero API key, offline after first download).
   Code licence: Unlicense. Model weights licence: CC BY-SA 4.0.
   Used in both the browser (window.TasmeeAdapter) and Node unit tests (module.exports). */
(function (root) {
  "use strict";

  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const TASMEE_WASM_URL = "vendor/tasmee/tasmee.wasm";
  const TASMEE_WASM_NOSIMD_URL = "vendor/tasmee/tasmee-nosimd.wasm";
  const TASMEE_MODEL_URL =
    "https://raw.githubusercontent.com/Golden-Quran/tasmee-engine/main/Sources/TasmeeEngine/Model/tasmee/model.tsm";
  const TASMEE_SPANS_URL =
    "https://raw.githubusercontent.com/Golden-Quran/tasmee-engine/main/Sources/TasmeeEngine/Resources/tasmee/word_spans.json";
  const TASMEE_PHONEMES_URL =
    "https://raw.githubusercontent.com/Golden-Quran/tasmee-engine/main/Tests/fixtures/phonemes.txt";
  const TASMEE_CACHE = "rased-tasmee-v1";
  const TASMEE_WORKER_URL = "tasmee-worker.js?v=2";

  // Exact 50-entry token inventory from Sources/TasmeeEngine/Resources/tasmee/tokens.txt
  const TASMEE_TOKENS = [
    "<blk>", "<sos/eos>", "<unk>",
    "a", "i", "ل", "u", "A", "م", "ن",
    "ء", ":", "ه", "و", "ت", "ر", "ي", "ب", "ك", "~",
    "ع", "ف", "U", "I", "ق", "س", "د", "N", "ذ", "ح",
    "ج", "5", "6", "خ", "4", "ش", "ص", "1", "ض", "ز",
    "ث", "ط", "غ", "M", "ظ", "7", "3", "2", "8", "9",
  ];
  const TASMEE_CLASSES = TASMEE_TOKENS.length; // 50
  const RATE = (S && S.RATE) || 16000;
  const HOP_20MS = (S && S.HOP) || 320;
  const LEAD_SECONDS = 1;
  const DEFAULT_LAG_FRAMES = 8; // 8 * 40ms = 0.32s (balances start/end midpoint to ±0.02s on 001.mp3)
  const DEFAULT_MAX_HOLD = 15; // 15 * 40ms = 0.60s max inter-phoneme CTC blank hold inside a word
  const DEFAULT_LOGP_FLOOR = -12; // floor for CTC log-probabilities before 0.5x scaling

  const STATUS = ["pending", "current", "correct", "harakat", "wrong"];
  const REASON = [null, "vowel", "madd", "ghunnah", "qalqalah"];
  const KIND = ["partial", "final", "level", "error"];
  const LOCATE = ["found", "listening", "ambiguous", "gave-up"];

  // Struct sizes pinned by _Static_assert in rased_glue.c (wasm32 ABI)
  const EVENT_BYTES = 24;
  const AYAH_BYTES = 16;
  const WORD_BYTES = 20;
  const LOCATE_BYTES = 20;
  const BUF_BYTES = 12;

  const REASON_NAMES = {
    vowel: "حركة قصيرة مخالفة",
    madd: "قصر مد واجب أو لازم",
    ghunnah: "غنة غير ظاهرة (نّ أو مّ)",
    qalqalah: "قلقلة غير ظاهرة عند الوقف",
  };

  const ERROR_NAMES = {
    wrong_word: "كلمة خاطئة أو مختلفة عن الآية",
    tasmee_vowel: "حركة مخالفة",
    tasmee_madd: "قصر مد واجب أو لازم",
    tasmee_ghunnah: "غنة غير ظاهرة (نّ أو مّ)",
    tasmee_qalqalah: "قلقلة غير ظاهرة عند الوقف",
    tasmee_harakat: "ملاحظة في الحركة أو التجويد",
  };

  const AR = S ? S.AR : (n) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);

  /* Length in word_spans.json's converted phoneme script for one token char from phonemes.txt.
     Matches tools/build_tables.py `convert()` and c/src/tsm_script.c. */
  function convertedTokenLen(ch) {
    if (ch === "a" || ch === "i" || ch === "u") return 1;
    if (ch === "A" || ch === "I" || ch === "U") return 3;
    if (ch === "1" || ch === "2" || ch === "3") return 6; // muttasil: vowel + 5 long
    if (ch === "4" || ch === "5" || ch === "6") return 5; // free: vowel + 4 long
    if (ch === "7" || ch === "8" || ch === "9") return 7; // lazim: vowel + 6 long
    return 1;
  }

  /* Builds a lookup compatible with Rased's refUnits(surah, ayah) contract using
     phonemes.txt (model token chars per ayah) and word_spans.json (word cut offsets). */
  function buildRefLookup(phonemesText, wordSpansObj) {
    if (typeof phonemesText !== "string" || !phonemesText.trim()) {
      throw new Error("ملف phonemes.txt الخاص بمحرك التسميع فارغ أو غير صالح.");
    }
    if (!wordSpansObj || typeof wordSpansObj !== "object") {
      throw new Error("ملف word_spans.json الخاص بمحرك التسميع غير صالح.");
    }

    const tokenToId = new Map();
    for (let i = 3; i < TASMEE_TOKENS.length; i++) {
      tokenToId.set(TASMEE_TOKENS[i], i);
    }

    const byKey = new Map();
    const lines = phonemesText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const tab = line.indexOf("\t");
      if (tab < 0) continue;
      const key = line.slice(0, tab).trim();
      const seq = line.slice(tab + 1).trim();
      if (key && seq) byKey.set(key, seq);
    }

    return {
      version: "tasmee-0.4.8",
      classes: TASMEE_CLASSES,
      tokens: TASMEE_TOKENS,
      units(surah, ayah) {
        const key = surah + ":" + ayah;
        const seq = byKey.get(key);
        const span = wordSpansObj[key];
        if (!seq || !span || !Array.isArray(span.cuts)) {
          throw new Error("لم أجد الآية " + key + " في مرجع محرك التسميع.");
        }
        const cuts = span.cuts;
        const wordCount = cuts.length;
        const unitsArr = [];
        const wordsArr = [];
        let pos = 0;
        let wi = 0;

        for (const ch of seq) {
          const id = tokenToId.get(ch);
          const len = convertedTokenLen(ch);
          while (wi + 1 < wordCount && cuts[wi] <= pos) {
            wi += 1;
          }
          if (id !== undefined) {
            unitsArr.push(id);
            wordsArr.push(wi);
          }
          pos += len;
        }

        return {
          units: Int32Array.from(unitsArr),
          words: Int32Array.from(wordsArr),
          wordCount,
        };
      },
    };
  }

  /* Converts spiky 40 ms/frame CTC log-probabilities (rawFrames * vocab) into Rased's dense
     20 ms/frame timing head format ({ frames, classes, values: Float32Array }), compensating for
     emission lag and holding the preceding non-blank phoneme across short inter-phoneme blanks
     so align.js (which has no blank state between phonemes inside a word) aligns cleanly. */
  function toTimingHead20ms(rawLogProbs, rawFrames, vocab, targetSamples, lagFrames, opts) {
    const V = vocab || TASMEE_CLASSES;
    const lag = lagFrames == null ? DEFAULT_LAG_FRAMES : lagFrames;
    const maxHold = (opts && opts.maxHold != null) ? opts.maxHold : DEFAULT_MAX_HOLD;
    const floor = (opts && opts.floor != null) ? opts.floor : DEFAULT_LOGP_FLOOR;
    const outFrames = Math.max(
      1,
      targetSamples > 0 ? Math.ceil(targetSamples / HOP_20MS) : Math.max(1, rawFrames * 2)
    );
    const values = new Float32Array(outFrames * V);
    if (!rawLogProbs || rawFrames <= 0) {
      values.fill(floor * 0.5);
      for (let f = 0; f < outFrames; f++) values[f * V] = 0;
      return { frames: outFrames, classes: V, values };
    }

    const clampLp = (v) => (Number.isFinite(v) ? (v < floor ? floor : v) : floor);

    // 1. Identify argmax class per 40 ms frame and next non-blank frame index.
    const topTok = new Int32Array(rawFrames);
    for (let f = 0; f < rawFrames; f++) {
      const off = f * V;
      let best = 0;
      let bestVal = rawLogProbs[off];
      for (let c = 1; c < V; c++) {
        const v = rawLogProbs[off + c];
        if (v > bestVal) {
          bestVal = v;
          best = c;
        }
      }
      topTok[f] = best;
    }
    const nextNB = new Int32Array(rawFrames);
    let nxt = -1;
    for (let f = rawFrames - 1; f >= 0; f--) {
      if (topTok[f] !== 0) nxt = f;
      nextNB[f] = nxt;
    }

    // 2. Build dense 40 ms log-probabilities (hold previous phoneme across short CTC blanks).
    const dense = new Float32Array(rawFrames * V);
    let lastNB = -1;
    for (let f = 0; f < rawFrames; f++) {
      const off = f * V;
      if (topTok[f] !== 0) {
        lastNB = f;
        for (let c = 0; c < V; c++) dense[off + c] = clampLp(rawLogProbs[off + c]);
      } else if (
        lastNB >= 0 &&
        f - lastNB <= maxHold &&
        nextNB[f] >= 0 &&
        nextNB[f] - f <= maxHold
      ) {
        const srcOff = lastNB * V;
        for (let c = 0; c < V; c++) dense[off + c] = clampLp(rawLogProbs[srcOff + c]);
        if (dense[off] < -0.15) dense[off] = -0.15; // allow low-cost inter-word blank transitions
      } else {
        for (let c = 0; c < V; c++) dense[off + c] = clampLp(rawLogProbs[off + c]);
      }
    }

    // 3. Upsample 40 ms -> 20 ms with lag shift and 0.5x scaling (preserves likelihood per second).
    const padVal = floor * 0.5;
    for (let f = 0; f < outFrames; f++) {
      const src = Math.floor(f / 2) + lag;
      const dstOff = f * V;
      if (src >= 0 && src < rawFrames) {
        const srcOff = src * V;
        for (let c = 0; c < V; c++) values[dstOff + c] = dense[srcOff + c] * 0.5;
      } else {
        values[dstOff] = 0;
        for (let c = 1; c < V; c++) values[dstOff + c] = padVal;
      }
    }
    return { frames: outFrames, classes: V, values };
  }

  function formatWordMistake(w, ayahObj, wordsOfAyah) {
    const ws = wordsOfAyah || [];
    const wordIdx = (w.index != null ? w.index : 0) + 1; // 0-based -> 1-based
    let mw = ws.find((x) => !x.is_repetition && x.word_index === wordIdx);
    if (!mw) mw = ws.find((x) => x.word_index === wordIdx) || ws[0];
    if (!mw) {
      mw = {
        word_index: wordIdx,
        word: w.expected || "",
        start: ayahObj.start != null ? ayahObj.start : 0,
        end: ayahObj.end != null ? ayahObj.end : 0,
      };
    }

    let check = "wrong_word";
    let says = ERROR_NAMES.wrong_word;
    if (w.status === "harakat") {
      if (w.reason && REASON_NAMES[w.reason]) {
        check = "tasmee_" + w.reason;
        says = ERROR_NAMES[check];
      } else {
        check = "tasmee_harakat";
        says = ERROR_NAMES.tasmee_harakat;
      }
    }

    return {
      ayah_number: ayahObj.ayah_number,
      word_index: mw.word_index,
      word: mw.word,
      start: mw.start,
      end: mw.end,
      check,
      says,
      ayah_has: w.expected || mw.word || null,
      heard: w.heard || null,
    };
  }

  async function runReview(opts) {
    const { doc, surah, checkerFactory, version, kernels } = opts;
    if (!checkerFactory) throw new Error("checkerFactory is required for Tasmee review");
    const places = [];
    const notChecked = [];
    let checked = 0;
    let wordsChecked = 0;
    let quietWords = 0;
    const leadZeros = new Float32Array(RATE * LEAD_SECONDS);

    for await (const { it, a, samples } of S.reviewClips(opts, "Tasmee Engine", notChecked)) {
      const ws = a.words || [];
      const lastWordText = ws.length ? ws[ws.length - 1].word : null;
      const checker = await checkerFactory(
        surah,
        it.ayah,
        it.ayah,
        lastWordText ? () => lastWordText : undefined
      );

      try {
        await checker.feed(leadZeros);
        await checker.feed(samples);
        await checker.end();
        const ayahs = await checker.getAyahs();
        const gradedAyah = ayahs && ayahs[0];
        const gWords = (gradedAyah && gradedAyah.words) || [];
        checked += 1;
        wordsChecked += gWords.length || ws.length;
        quietWords += it.quiet ? it.quiet.size : 0;

        for (let wi = 0; wi < gWords.length; wi++) {
          const gw = gWords[wi];
          if (!gw || (gw.status !== "wrong" && gw.status !== "harakat")) continue;
          const wordIdx1 = (gw.index != null ? gw.index : wi) + 1;
          // On quiet/stop-marked words skip vowel-only checks (pause alters ending vowel),
          // while keeping wrong words, madd, ghunnah, and qalqalah findings.
          if (gw.status === "harakat" && gw.reason === "vowel" && it.quiet && it.quiet.has(wordIdx1)) {
            continue;
          }
          places.push(formatWordMistake(gw, a, ws));
        }
      } finally {
        if (checker && checker.free) await checker.free();
      }
    }

    doc.review = {
      engine:
        "Tasmee Engine (Golden-Quran/tasmee-engine " +
        (version || "0.4.8") +
        "), each ayah a take of its own",
      set: "tasmee-grader",
      context: kernels || "wasm",
      note: "Automatic feedback from Tasmee Engine can be wrong; it does not replace a qualified teacher.",
      ayahs_checked: checked,
      places_checked: wordsChecked,
      words_left_alone: quietWords,
      not_checked: notChecked,
      places,
    };
    return doc.review;
  }

  /* Minimal WASI + env shim for wasm32-wasi reactor build of tasmee-engine. */
  function createWasiImports(getMemory) {
    const view = () => new DataView(getMemory().buffer);
    const u8 = () => new Uint8Array(getMemory().buffer);
    const wasi = {
      proc_exit(code) {
        throw new Error("tasmee wasm proc_exit(" + code + ")");
      },
      fd_write(_fd, iovs, iovsLen, nwrittenPtr) {
        const dv = view();
        let total = 0;
        for (let i = 0; i < iovsLen; i++) {
          total += dv.getUint32(iovs + i * 8 + 4, true);
        }
        dv.setUint32(nwrittenPtr, total, true);
        return 0;
      },
      fd_close() { return 0; },
      fd_seek(_fd, _off, _whence, newOffPtr) {
        if (newOffPtr) {
          const dv = view();
          dv.setUint32(newOffPtr, 0, true);
          dv.setUint32(newOffPtr + 4, 0, true);
        }
        return 8; // EBADF
      },
      fd_read(_fd, _iovs, _iovsLen, nreadPtr) {
        if (nreadPtr) view().setUint32(nreadPtr, 0, true);
        return 8;
      },
      fd_fdstat_get(_fd, bufPtr) {
        if (bufPtr) u8().fill(0, bufPtr, bufPtr + 24);
        return 0;
      },
      fd_prestat_get() { return 8; },
      fd_prestat_dir_name() { return 8; },
      environ_sizes_get(countPtr, bufSizePtr) {
        const dv = view();
        dv.setUint32(countPtr, 0, true);
        dv.setUint32(bufSizePtr, 0, true);
        return 0;
      },
      environ_get() { return 0; },
      args_sizes_get(argcPtr, argvBufSizePtr) {
        const dv = view();
        dv.setUint32(argcPtr, 0, true);
        dv.setUint32(argvBufSizePtr, 0, true);
        return 0;
      },
      args_get() { return 0; },
      clock_time_get(_id, _prec, outPtr) {
        const ns = BigInt(Date.now()) * 1000000n;
        const dv = view();
        if (dv.setBigUint64) dv.setBigUint64(outPtr, ns, true);
        else {
          dv.setUint32(outPtr, Number(ns & 0xffffffffn), true);
          dv.setUint32(outPtr + 4, Number(ns >> 32n), true);
        }
        return 0;
      },
      random_get(bufPtr, bufLen) {
        const slice = u8().subarray(bufPtr, bufPtr + bufLen);
        if (typeof crypto !== "undefined" && crypto.getRandomValues) {
          for (let i = 0; i < slice.length; i += 65536) {
            crypto.getRandomValues(slice.subarray(i, Math.min(slice.length, i + 65536)));
          }
        } else {
          for (let i = 0; i < slice.length; i++) slice[i] = (Math.random() * 256) | 0;
        }
        return 0;
      },
      sched_yield() { return 0; },
    };
    return {
      wasi_snapshot_preview1: wasi,
      env: { emscripten_notify_memory_growth() {} },
    };
  }

  function floatsOf(audio) {
    if (audio instanceof Float32Array) return audio;
    if (audio instanceof Int16Array) {
      const out = new Float32Array(audio.length);
      for (let i = 0; i < audio.length; i++) out[i] = audio[i] / 32768;
      return out;
    }
    if (Array.isArray(audio) || audio instanceof Float64Array) return Float32Array.from(audio);
    throw new TypeError("audio must be a Float32Array (-1..1) or Int16Array, 16 kHz mono");
  }

  class TasmeeNative {
    constructor(instance) {
      this._inst = instance;
      const raw = instance.exports;
      this.memory = raw.memory;
      const getFn = (name) => raw[name] || raw["_" + name];
      const names = [
        "malloc", "free",
        "tsm_version", "tsm_kernels",
        "tsm_buf_free", "tsm_text_readable",
        "tsm_model_from_memory", "tsm_model_free", "tsm_model_vocab_public",
        "tsm_table_parse", "tsm_table_free", "tsm_table_size",
        "tsm_engine_new", "tsm_engine_free", "tsm_engine_feed", "tsm_engine_end",
        "tsm_engine_reset_ayah", "tsm_engine_poll",
        "tsm_checker_new", "tsm_checker_free", "tsm_checker_set_last_word",
        "tsm_checker_feed", "tsm_checker_end", "tsm_checker_hear",
        "tsm_checker_session", "tsm_checker_done", "tsm_checker_current_ayah",
        "tsm_checker_error", "tsm_checker_level", "tsm_checker_expected",
        "tsm_locator_from_table", "tsm_locator_free", "tsm_locator_locate_out",
        "tsm_extract_log_probs",
      ];
      this.x = {};
      for (const nm of names) {
        const fn = getFn(nm);
        if (!fn) throw new Error("tasmee.wasm missing export: " + nm);
        this.x[nm] = fn;
      }
      this._utf8 = new TextDecoder("utf-8");
      this._out = this.alloc(8);
    }

    get u8() { return new Uint8Array(this.memory.buffer); }
    get u32() { return new Uint32Array(this.memory.buffer); }
    get i32() { return new Int32Array(this.memory.buffer); }
    get f32() { return new Float32Array(this.memory.buffer); }

    alloc(bytes) {
      const n = Math.max(1, bytes | 0);
      const p = this.x.malloc(n);
      if (!p) throw new Error("tasmee wasm: out of memory (" + n + " bytes)");
      return p;
    }

    freePtr(ptr) {
      if (ptr) this.x.free(ptr);
    }

    cstr(ptr) {
      if (!ptr) return "";
      const mem = this.u8;
      let end = ptr;
      while (mem[end]) end += 1;
      return this._utf8.decode(mem.subarray(ptr, end));
    }

    str(ptr, len) {
      if (!ptr || len <= 0) return "";
      const mem = this.u32;
      const base = ptr >>> 2;
      let out = "";
      for (let i = 0; i < len; i += 1024) {
        const end = Math.min(len, i + 1024);
        const cps = [];
        for (let j = i; j < end; j++) cps.push(mem[base + j]);
        out += String.fromCodePoint.apply(null, cps);
      }
      return out;
    }

    cps(text) {
      const arr = [];
      for (const ch of String(text || "")) arr.push(ch.codePointAt(0));
      const ptr = this.alloc(Math.max(4, arr.length * 4));
      if (arr.length) this.u32.set(arr, ptr >>> 2);
      return [ptr, arr.length];
    }

    version() { return this.cstr(this.x.tsm_version()); }
    kernels() { return this.cstr(this.x.tsm_kernels()); }

    loadModel(bytes) {
      const ptr = this.alloc(bytes.length);
      this.u8.set(bytes, ptr);
      this.u32[this._out >>> 2] = 0;
      const model = this.x.tsm_model_from_memory(ptr, bytes.length, 0, this._out);
      if (!model) {
        const err = this.cstr(this.u32[this._out >>> 2]) || "cannot load model.tsm";
        this.freePtr(ptr);
        throw new Error("model.tsm: " + err);
      }
      return { model, dataPtr: ptr, vocab: this.x.tsm_model_vocab_public(model) };
    }

    parseTable(bytes) {
      const ptr = this.alloc(bytes.length);
      this.u8.set(bytes, ptr);
      const table = this.x.tsm_table_parse(ptr, bytes.length);
      this.freePtr(ptr);
      if (!table) throw new Error("word_spans.json is damaged");
      return { table, ayat: this.x.tsm_table_size(table) };
    }

    readable(phonemes) {
      const [tp, tn] = this.cps(phonemes);
      const buf = this.alloc(BUF_BYTES);
      this.u32.fill(0, buf >>> 2, (buf >>> 2) + 3);
      this.x.tsm_text_readable(tp, tn, buf);
      const out = this.str(this.u32[buf >>> 2], this.i32[(buf + 4) >>> 2]);
      this.x.tsm_buf_free(buf);
      this.freePtr(buf);
      this.freePtr(tp);
      return out;
    }

    extractLogProbs(modelPtr, samples) {
      const f = floatsOf(samples);
      const pcmPtr = f.length ? this.alloc(f.length * 4) : 0;
      if (pcmPtr) this.f32.set(f, pcmPtr >>> 2);
      const outFramesPtr = this.alloc(4);
      const outVocabPtr = this.alloc(4);
      this.i32[outFramesPtr >>> 2] = 0;
      this.i32[outVocabPtr >>> 2] = 0;
      const lpPtr = this.x.tsm_extract_log_probs(modelPtr, pcmPtr, f.length, outFramesPtr, outVocabPtr);
      if (pcmPtr) this.freePtr(pcmPtr);
      const frames = this.i32[outFramesPtr >>> 2];
      const vocab = this.i32[outVocabPtr >>> 2];
      this.freePtr(outFramesPtr);
      this.freePtr(outVocabPtr);
      if (!lpPtr || frames <= 0 || vocab <= 0) {
        if (lpPtr) this.freePtr(lpPtr);
        return { frames: 0, vocab: vocab || TASMEE_CLASSES, values: new Float32Array(0) };
      }
      const total = frames * vocab;
      const values = new Float32Array(total);
      const base = lpPtr >>> 2;
      values.set(this.f32.subarray(base, base + total));
      this.freePtr(lpPtr);
      return { frames, vocab, values };
    }

    createChecker(modelPtr, tablePtr, sura, first, last, lastWordsFn) {
      const ptr = this.x.tsm_checker_new(modelPtr, tablePtr, sura | 0, (first || 1) | 0, (last || 0) | 0);
      if (!ptr) throw new Error("تعذّر إنشاء جلسة تسميع للسورة " + sura + " (" + first + "-" + last + ").");
      const n = this;
      let alive = true;
      const checkAlive = () => {
        if (!alive) throw new Error("tasmee checker used after free()");
      };

      const readAyahs = () => {
        const ses = n.x.tsm_checker_session(ptr);
        if (!ses) return [];
        const base = n.u32[ses >>> 2];
        const count = n.i32[(ses + 4) >>> 2];
        const out = [];
        for (let i = 0; i < count; i++) {
          const a = base + i * AYAH_BYTES;
          const number = n.i32[a >>> 2];
          const complete = n.u8[a + 4] !== 0;
          const wp = n.u32[(a + 8) >>> 2];
          const wn = n.i32[(a + 12) >>> 2];
          const words = [];
          for (let j = 0; j < wn; j++) {
            const w = wp + j * WORD_BYTES;
            const status = STATUS[n.i32[w >>> 2]] || "pending";
            const reason = REASON[n.i32[(w + 4) >>> 2]] || null;
            const excluded = n.u8[w + 8] !== 0;
            const sp = n.u32[(w + 12) >>> 2];
            const slen = n.i32[(w + 16) >>> 2];
            const heard = sp && slen > 0 ? n.str(sp, slen) : null;
            const ep = n.x.tsm_checker_expected(ptr, i, j, n._out);
            const elen = n.i32[n._out >>> 2];
            const expected = ep && elen > 0 ? n.str(ep, elen) : "";
            words.push({ index: j, expected, status, reason, excluded, heard });
          }
          out.push({ number, complete, words });
        }
        return out;
      };

      if (typeof lastWordsFn === "function") {
        const initial = readAyahs();
        for (let i = 0; i < initial.length; i++) {
          const ay = initial[i];
          const txt = lastWordsFn(ay.number, Math.max(0, ay.words.length - 1));
          if (txt) {
            const [tp, tn] = n.cps(txt);
            n.x.tsm_checker_set_last_word(ptr, i, tp, tn);
            n.freePtr(tp);
          }
        }
      }

      return {
        feed(samples) {
          checkAlive();
          const f = floatsOf(samples);
          if (!f.length) return false;
          const p = n.alloc(f.length * 4);
          n.f32.set(f, p >>> 2);
          const changed = !!n.x.tsm_checker_feed(ptr, p, f.length);
          n.freePtr(p);
          return changed;
        },
        end() {
          checkAlive();
          return !!n.x.tsm_checker_end(ptr);
        },
        hear(phonemes, isFinal) {
          checkAlive();
          const [tp, tn] = n.cps(phonemes);
          const changed = !!n.x.tsm_checker_hear(ptr, tp, tn, isFinal !== false ? 1 : 0);
          n.freePtr(tp);
          return changed;
        },
        getAyahs() {
          checkAlive();
          return readAyahs();
        },
        currentAyah() {
          checkAlive();
          return n.x.tsm_checker_current_ayah(ptr);
        },
        done() {
          checkAlive();
          return !!n.x.tsm_checker_done(ptr);
        },
        error() {
          checkAlive();
          const ep = n.x.tsm_checker_error(ptr);
          return ep ? n.cstr(ep) : null;
        },
        level() {
          checkAlive();
          n.u8[n._out] = 0;
          const lvl = n.x.tsm_checker_level(ptr, n._out);
          return { level: lvl, speech: n.u8[n._out] !== 0 };
        },
        free() {
          if (!alive) return;
          alive = false;
          n.x.tsm_checker_free(ptr);
        },
      };
    }

    createLocator(tablePtr) {
      const locPtr = this.x.tsm_locator_from_table(tablePtr);
      if (!locPtr) throw new Error("tasmee locator: out of memory");
      const n = this;
      let alive = true;
      return {
        locate(heard) {
          if (!alive) throw new Error("tasmee locator used after free()");
          const [tp, tn] = n.cps(heard);
          const outPtr = n.alloc(LOCATE_BYTES);
          n.x.tsm_locator_locate_out(locPtr, tp, tn, outPtr);
          const kind = LOCATE[n.i32[outPtr >>> 2]] || "gave-up";
          const res = kind !== "found"
            ? { kind }
            : {
                kind,
                sura: n.i32[(outPtr + 4) >>> 2],
                ayah: n.i32[(outPtr + 8) >>> 2],
                word: n.i32[(outPtr + 12) >>> 2],
                heardStart: n.i32[(outPtr + 16) >>> 2],
              };
          n.freePtr(outPtr);
          n.freePtr(tp);
          return res;
        },
        free() {
          if (!alive) return;
          alive = false;
          n.x.tsm_locator_free(locPtr);
        },
      };
    }

    transcribe(modelPtr, samples) {
      const eng = this.x.tsm_engine_new(modelPtr);
      if (!eng) throw new Error("tasmee engine: out of memory");
      const n = this;
      const evPtr = n.alloc(EVENT_BYTES);
      const finals = [];
      const drain = () => {
        while (n.x.tsm_engine_poll(eng, evPtr)) {
          const kind = KIND[n.i32[evPtr >>> 2]];
          if (kind === "final") {
            const tp = n.u32[(evPtr + 4) >>> 2];
            const tn = n.i32[(evPtr + 8) >>> 2];
            finals.push(n.str(tp, tn));
          }
        }
      };
      try {
        const feedBuf = (arr) => {
          const f = floatsOf(arr);
          if (!f.length) return;
          const p = n.alloc(f.length * 4);
          n.f32.set(f, p >>> 2);
          n.x.tsm_engine_feed(eng, p, f.length);
          n.freePtr(p);
          drain();
        };
        feedBuf(new Float32Array(RATE * LEAD_SECONDS));
        feedBuf(samples);
        n.x.tsm_engine_end(eng);
        drain();
      } finally {
        n.freePtr(evPtr);
        n.x.tsm_engine_free(eng);
      }
      return finals;
    }

    free() {
      if (this._out) {
        this.freePtr(this._out);
        this._out = 0;
      }
    }
  }

  async function loadWasmRuntime(wasmBytes, wasmNoSimdBytes) {
    let chosen = wasmBytes;
    if (!WebAssembly.validate(chosen)) {
      if (!wasmNoSimdBytes) throw new Error("المتصفح لا يدعم WebAssembly SIMD ولم يتوفر ملف التوافق البديل.");
      chosen = wasmNoSimdBytes;
    }
    let instMemory = null;
    const imports = createWasiImports(() => instMemory);
    const { instance } = await WebAssembly.instantiate(chosen, imports);
    instMemory = instance.exports.memory;
    if (typeof instance.exports._initialize === "function") {
      instance.exports._initialize();
    }
    return new TasmeeNative(instance);
  }

  const fetchCachedBytes = (url, cacheName, onProgress, label) =>
    S.fetchCachedBytes(url, cacheName || TASMEE_CACHE, onProgress, label);

  /* Browser microphone capture (16 kHz mono, raw unprocessed audio per tasmee-engine).
     Uses an inline Blob AudioWorklet and a Blackman-windowed sinc resampler (anti-aliased)
     when the hardware AudioContext runs at 44.1 / 48 kHz. */
  async function openMicrophone(onSamples) {
    if (typeof navigator === "undefined" || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("المتصفح لا يدعم الوصول إلى الميكروفون في هذه الصفحة.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        sampleRate: RATE,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    let ctx;
    try {
      ctx = new AudioCtx({ sampleRate: RATE });
    } catch (e) {
      ctx = new AudioCtx();
    }
    if (ctx.state === "suspended") await ctx.resume();

    const srcRate = ctx.sampleRate;
    const resampler = S.createWindowedSincResampler(srcRate, RATE, 8);
    const emit = (input) => {
      if (!input || !input.length) return;
      const out = resampler.push(input);
      if (out && out.length) onSamples(out);
    };

    const source = ctx.createMediaStreamSource(stream);
    let node = null;
    let workletUrl = null;
    let closed = false;

    if (ctx.audioWorklet && typeof Blob !== "undefined" && typeof URL !== "undefined") {
      try {
        const code =
          "class RasedTasmeeMic extends AudioWorkletProcessor {" +
          "  process(inputs) {" +
          "    const ch = inputs[0] && inputs[0][0];" +
          "    if (ch && ch.length) this.port.postMessage(ch.slice());" +
          "    return true;" +
          "  }" +
          "}" +
          "registerProcessor('rased-tasmee-mic', RasedTasmeeMic);";
        workletUrl = URL.createObjectURL(new Blob([code], { type: "application/javascript" }));
        await ctx.audioWorklet.addModule(workletUrl);
        node = new AudioWorkletNode(ctx, "rased-tasmee-mic", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 });
        node.port.onmessage = (e) => { if (!closed) emit(e.data); };
        source.connect(node);
      } catch (e) {
        node = null;
      }
    }

    if (!node) {
      const sp = ctx.createScriptProcessor(4096, 1, 1);
      sp.onaudioprocess = (e) => { if (!closed) emit(e.inputBuffer.getChannelData(0)); };
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(sp);
      sp.connect(sink);
      sink.connect(ctx.destination);
      node = sp;
    }

    return {
      sampleRate: srcRate,
      close() {
        if (closed) return;
        closed = true;
        try { source.disconnect(); } catch (e) {}
        try { if (node) node.disconnect(); } catch (e) {}
        if (workletUrl) { try { URL.revokeObjectURL(workletUrl); } catch (e) {} }
        stream.getTracks().forEach((t) => { try { t.stop(); } catch (e) {} });
        ctx.close().catch(() => {});
      },
    };
  }

  /* In-thread WASM runtime factory (used inside tasmee-worker.js, in Node tests,
     or as an automatic fallback when Web Workers are unavailable). */
  async function createDirect(opts) {
    const o = opts || {};
    const onProgress = typeof o.onProgress === "function" ? o.onProgress : null;
    const report = (stage, fraction, fromCache, message) => {
      if (onProgress) onProgress({ stage, fraction, fromCache: !!fromCache, message });
    };

    report("wasm", 0, false, "جارٍ تحميل نواة WebAssembly لمحرّك التسميع…");
    const wasmResp = await fetch(o.wasmUrl || TASMEE_WASM_URL);
    if (!wasmResp.ok) throw new Error("تعذّر تحميل vendor/tasmee/tasmee.wasm (HTTP " + wasmResp.status + ").");
    const wasmBytes = new Uint8Array(await wasmResp.arrayBuffer());
    let wasmNoSimdBytes = null;
    if (!WebAssembly.validate(wasmBytes)) {
      const fb = await fetch(o.wasmNoSimdUrl || TASMEE_WASM_NOSIMD_URL);
      if (!fb.ok) throw new Error("تعذّر تحميل ملف التوافق tasmee-nosimd.wasm (HTTP " + fb.status + ").");
      wasmNoSimdBytes = new Uint8Array(await fb.arrayBuffer());
    }
    const native = await loadWasmRuntime(wasmBytes, wasmNoSimdBytes);

    const makeProg = (stage, name) => (loaded, total, fromCache) => {
      const frac = total > 0 ? loaded / total : 0;
      const pct = AR(Math.round(frac * 100)) + "٪";
      report(
        stage,
        frac,
        fromCache,
        fromCache ? name + " جاهز محليًا…" : "تنزيل " + name + " لأول مرة: " + pct
      );
    };

    const spansBytes = await fetchCachedBytes(
      o.spansUrl || TASMEE_SPANS_URL,
      TASMEE_CACHE,
      makeProg("spans", "جدول الكلمات (word_spans.json)")
    );
    const phonemesBytes = await fetchCachedBytes(
      o.phonemesUrl || TASMEE_PHONEMES_URL,
      TASMEE_CACHE,
      makeProg("phonemes", "مرجع الصوتيات (phonemes.txt)")
    );
    const modelBytes = await fetchCachedBytes(
      o.modelUrl || TASMEE_MODEL_URL,
      TASMEE_CACHE,
      makeProg("model", "نموذج محرّك التسميع (٢٥ م.ب)")
    );

    report("warmup", 1, true, "جارٍ تهيئة محرّك التسميع…");
    const utf8 = new TextDecoder("utf-8");
    const spansObj = JSON.parse(utf8.decode(spansBytes));
    const phonemesText = utf8.decode(phonemesBytes);
    const ref = buildRefLookup(phonemesText, spansObj);

    const loadedTable = native.parseTable(spansBytes);
    const loadedModel = native.loadModel(modelBytes);
    const version = native.version();
    const kernels = native.kernels();
    let disposed = false;

    const checkerFactory = (sura, first, last, lastWordsFn) =>
      native.createChecker(loadedModel.model, loadedTable.table, sura, first, last, lastWordsFn);

    return {
      id: "tasmee-engine",
      inWorker: false,
      modelInfo: {
        version,
        kernels,
        ayat: loadedTable.ayat,
        vocab: loadedModel.vocab,
      },
      refUnits(surah, ayah) {
        return Promise.resolve(ref.units(surah, ayah));
      },
      hearSamples(seg) {
        const lp = native.extractLogProbs(loadedModel.model, seg);
        return Promise.resolve(toTimingHead20ms(lp.values, lp.frames, lp.vocab, seg.length, o.lagFrames));
      },
      reviewSurah(rOpts) {
        return runReview(
          Object.assign({}, rOpts, {
            checkerFactory,
            version,
            kernels,
          })
        );
      },
      createChecker: checkerFactory,
      locateAudio(samples) {
        const finals = native.transcribe(loadedModel.model, samples);
        const loc = native.createLocator(loadedTable.table);
        try {
          return loc.locate(finals.join(""));
        } finally {
          loc.free();
        }
      },
      readable(phonemes) {
        return native.readable(phonemes);
      },
      async dispose() {
        if (disposed) return;
        disposed = true;
        native.x.tsm_table_free(loadedTable.table);
        native.x.tsm_model_free(loadedModel.model);
        native.freePtr(loadedModel.dataPtr);
        native.free();
      },
    };
  }

  /* Worker-backed engine factory for browsers: keeps all WASM inference off the main thread,
     transfers audio buffers with zero copy (slicing first so callers keep their views intact),
     and terminates the worker cleanly on dispose() to reclaim all WASM memory immediately. */
  async function createWorkerEngine(opts) {
    const o = opts || {};
    const onProgress = typeof o.onProgress === "function" ? o.onProgress : null;
    const worker = new Worker(o.workerUrl || TASMEE_WORKER_URL);
    let seq = 0;
    let checkerSeq = 0;
    let disposed = false;
    const pending = new Map();

    const failAll = (err) => {
      for (const [, p] of pending) p.reject(err);
      pending.clear();
    };

    worker.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === "progress") {
        if (onProgress) onProgress(m.progress);
        return;
      }
      const slot = pending.get(m.id);
      if (!slot) return;
      pending.delete(m.id);
      if (m.ok) slot.resolve(m.data);
      else slot.reject(Object.assign(new Error(m.error || "خطأ في عامل التسميع."), m.code ? { code: m.code } : {}));
    };

    worker.onerror = (e) => {
      failAll(new Error((e && e.message) || "توقّف عامل WebAssembly لمحرّك التسميع."));
    };

    const call = (type, body, transfer) => {
      if (disposed) return Promise.reject(new Error("تم إغلاق محرّك التسميع."));
      return new Promise((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        worker.postMessage(Object.assign({ id, type }, body || {}), transfer || []);
      });
    };

    const initOpts = {};
    for (const k of ["wasmUrl", "wasmNoSimdUrl", "modelUrl", "spansUrl", "phonemesUrl", "lagFrames"]) {
      if (o[k] != null) initOpts[k] = o[k];
    }

    let info;
    try {
      const res = await call("init", { options: initOpts });
      info = res.modelInfo;
    } catch (err) {
      disposed = true;
      worker.terminate();
      throw err;
    }

    const createAsyncChecker = async (sura, first, last, lastWordsFn) => {
      const cid = ++checkerSeq;
      let lastWordsMap = null;
      if (typeof lastWordsFn === "function") {
        lastWordsMap = {};
        const from = first || 1;
        const to = last || from;
        if (to - from <= 300) {
          for (let a = from; a <= to; a++) {
            const txt = lastWordsFn(a, 0);
            if (txt) lastWordsMap[a] = txt;
          }
        }
      }
      let state = await call("checkerCreate", { cid, sura, first: first || 1, last: last || 0, lastWordsMap });
      let alive = true;
      return {
        async feed(samples) {
          if (!alive) return false;
          const f = floatsOf(samples);
          if (!f.length) return false;
          const copy = f.slice();
          state = await call("checkerFeed", { cid, samples: copy }, [copy.buffer]);
          return !!state.changed;
        },
        async end() {
          if (!alive) return false;
          state = await call("checkerEnd", { cid });
          return !!state.changed;
        },
        getAyahs() {
          return state.ayahs || [];
        },
        currentAyah() {
          return state.currentAyah || 0;
        },
        done() {
          return !!state.done;
        },
        error() {
          return state.error || null;
        },
        level() {
          return state.level || { level: 0, speech: false };
        },
        async free() {
          if (!alive) return;
          alive = false;
          if (!disposed) {
            try { await call("checkerFree", { cid }); } catch (e) {}
          }
        },
      };
    };

    return {
      id: "tasmee-engine",
      inWorker: true,
      modelInfo: info,
      refUnits(surah, ayah) {
        return call("refUnits", { surah, ayah });
      },
      hearSamples(seg) {
        const f = floatsOf(seg).slice();
        return call("hearSamples", { samples: f }, [f.buffer]);
      },
      reviewSurah(rOpts) {
        return runReview(
          Object.assign({}, rOpts, {
            checkerFactory: createAsyncChecker,
            version: info.version,
            kernels: info.kernels + " (worker)",
          })
        );
      },
      createChecker: createAsyncChecker,
      locateAudio(samples) {
        const f = floatsOf(samples).slice();
        return call("locateAudio", { samples: f }, [f.buffer]);
      },
      readable(phonemes) {
        return call("readable", { phonemes });
      },
      async dispose() {
        if (disposed) return;
        try {
          await call("dispose");
        } catch (e) {}
        disposed = true;
        failAll(new Error("تم إغلاق محرّك التسميع."));
        worker.terminate();
      },
    };
  }

  async function create(opts) {
    const useWorker =
      (!opts || opts.worker !== false) &&
      typeof Worker !== "undefined" &&
      typeof window !== "undefined";
    if (useWorker) {
      try {
        return await createWorkerEngine(opts);
      } catch (e) {
        console.warn("[tasmee] Worker unavailable, falling back to main thread:", e);
      }
    }
    return createDirect(opts);
  }

  const api = {
    TASMEE_TOKENS,
    TASMEE_CLASSES,
    RATE,
    LEAD_SECONDS,
    REASON_NAMES,
    ERROR_NAMES,
    convertedTokenLen,
    buildRefLookup,
    toTimingHead20ms,
    formatWordMistake,
    runReview,
    loadWasmRuntime,
    openMicrophone,
    createDirect,
    create,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TasmeeAdapter = api;
})(typeof self !== "undefined" ? self : this);
