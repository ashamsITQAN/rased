/* Shared constants and pure utilities for Rased (single source of truth).
   Works as a browser global (window.RasedShared) and a Node/CommonJS module (module.exports). */
(function (root) {
  "use strict";

  const RATE = 16000;
  const HOP = 320;      // 20 ms at 16 kHz
  const FRAME_MS = 20;
  const BAR = 1;        // word bar token id shared by alignment and timing heads

  const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
  const AR = (n) => String(n).replace(/\d/g, (d) => AR_DIGITS[d]);
  const digits = (t) => String(t).replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d));
  const sss = (n) => String(n).padStart(3, "0");

  const hm = (sec) => {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.round((sec % 3600) / 60);
    return h ? AR(h) + " س " + AR(m) + " د" : m ? AR(m) + " د" : AR(sec) + " ث";
  };

  const hms = (sec) => {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const parts = [];
    if (h) parts.push(AR(h) + " س");
    if (m) parts.push(AR(m) + " د");
    if (s || !parts.length) parts.push(AR(s) + " ث");
    return parts.join(" و");
  };

  const safeSegment = (s) =>
    String(s || "")
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
      .trim()
      .replace(/\s+/g, "_")
      .replace(/^[_.\-]+|[_.\-]+$/g, "");

  function downloadBlob(itemOrName, content, mime) {
    if (itemOrName == null) return;
    const isObj = typeof itemOrName === "object";
    const filename = (isObj ? itemOrName.filename : itemOrName) || "download";
    const body = isObj ? itemOrName.content : content;
    const type = (isObj ? itemOrName.mime : mime) || "application/octet-stream";
    if (body === undefined || body === null) {
      throw new Error("تعذّر تجهيز محتوى الملف للتنزيل (" + filename + ").");
    }
    if (typeof document === "undefined") return;
    const a = document.createElement("a");
    const url = URL.createObjectURL(new Blob([body], { type }));
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /* Unified streaming fetch + CacheStorage helper (falls back cleanly when caches is unavailable). */
  async function fetchCachedBytes(url, cacheName, onProgress, label) {
    let cache = null;
    try {
      if (typeof caches !== "undefined" && cacheName) cache = await caches.open(cacheName);
    } catch (e) {}

    if (cache) {
      try {
        const hit = await cache.match(url);
        if (hit && hit.ok) {
          const buf = new Uint8Array(await hit.arrayBuffer());
          if (onProgress) onProgress(1, 1, true, label);
          return buf;
        }
      } catch (e) {}
    }

    const resp = await fetch(url);
    if (!resp.ok) throw new Error("تعذّر تنزيل " + (label || url) + " (HTTP " + resp.status + ").");
    const total = Number(resp.headers.get("content-length")) || 0;
    let merged;
    if (resp.body && resp.body.getReader && total > 0) {
      const reader = resp.body.getReader();
      const parts = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        loaded += value.byteLength;
        if (onProgress) onProgress(loaded, total, false, label);
      }
      merged = new Uint8Array(loaded);
      let off = 0;
      for (const p of parts) {
        merged.set(p, off);
        off += p.byteLength;
      }
    } else {
      merged = new Uint8Array(await resp.arrayBuffer());
      if (onProgress) onProgress(merged.byteLength, merged.byteLength || 1, false, label);
    }

    if (cache) {
      try {
        const ct = resp.headers.get("content-type") || "application/octet-stream";
        await cache.put(url, new Response(merged, { headers: { "Content-Type": ct } }));
      } catch (e) {}
    }
    return merged;
  }

  /* Streaming Blackman-windowed sinc resampler with anti-aliasing lowpass filter.
     Essential for downsampling 44.1 / 48 kHz microphone audio to 16 kHz without aliasing
     sibilants (س ص ش ث) and unvoiced consonants into the speech band. */
  function createWindowedSincResampler(fromRate, toRate, lobes) {
    const src = Number(fromRate) || RATE;
    const dst = Number(toRate) || RATE;
    if (Math.abs(src - dst) < 1e-6) {
      return {
        push(chunk) {
          return chunk instanceof Float32Array ? chunk : Float32Array.from(chunk || []);
        },
        reset() {},
      };
    }

    const ratio = src / dst;              // > 1 when downsampling
    const cutoff = Math.min(0.95, 0.95 / ratio); // lowpass cutoff (Nyquist = 1.0)
    const halfLobes = Math.max(4, (lobes | 0) || 8);
    const halfWidth = Math.ceil(halfLobes * Math.max(1, ratio));
    const twoPi = 2 * Math.PI;

    let buf = new Float32Array(0);
    let pos = halfWidth;

    const sinc = (x) => (Math.abs(x) < 1e-7 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x));
    const blackman = (u) => 0.42 - 0.5 * Math.cos(twoPi * u) + 0.08 * Math.cos(2 * twoPi * u);

    return {
      push(chunk) {
        if (!chunk || !chunk.length) return new Float32Array(0);
        const inp = chunk instanceof Float32Array ? chunk : Float32Array.from(chunk);
        const merged = new Float32Array(buf.length + inp.length);
        merged.set(buf, 0);
        merged.set(inp, buf.length);
        buf = merged;

        const maxPos = buf.length - halfWidth - 1;
        if (pos > maxPos) return new Float32Array(0);

        const est = Math.max(0, Math.floor((maxPos - pos) / ratio) + 1);
        const out = new Float32Array(est);
        let oi = 0;

        while (pos <= maxPos) {
          const i0 = Math.floor(pos) - halfWidth;
          const i1 = Math.ceil(pos) + halfWidth;
          let sum = 0;
          let wsum = 0;
          for (let i = i0; i <= i1; i++) {
            const x = i - pos;
            const u = (x + halfWidth) / (2 * halfWidth);
            if (u <= 0 || u >= 1) continue;
            const w = cutoff * sinc(cutoff * x) * blackman(u);
            sum += buf[i] * w;
            wsum += w;
          }
          if (oi >= out.length) break;
          out[oi++] = wsum !== 0 ? sum / wsum : 0;
          pos += ratio;
        }

        const drop = Math.max(0, Math.floor(pos) - halfWidth);
        if (drop > 0) {
          buf = buf.slice(drop);
          pos -= drop;
        }
        return oi === out.length ? out : out.subarray(0, oi);
      },
      reset() {
        buf = new Float32Array(0);
        pos = halfWidth;
      },
    };
  }

  // The two local adapters use identical bounds and skip rules for each ayah.
  async function* reviewClips({ doc, audio, planFn, onStep, stop }, engine, skipped) {
    if (!planFn) throw new Error("planFn is required for " + engine + " review");
    const items = planFn(doc);
    for (const [k, it] of items.entries()) {
      if (stop?.()) throw Object.assign(new Error("أُلغي"), { code: "cancelled" });
      if (it.why) {
        skipped.push({ ayah_number: it.ayah, why: it.why });
        continue;
      }
      const a = it.a;
      const from = Math.max(0, Math.round((a.cut_start ?? a.start) * RATE));
      const to = Math.min(audio.length, Math.round((a.cut_end ?? a.end) * RATE));
      if (!(to > from)) {
        skipped.push({ ayah_number: it.ayah, why: "not_timed" });
        continue;
      }
      onStep?.("مراجعة " + engine + ": الآية " + AR(it.ayah) + " من " + AR(items.length), k / items.length);
      yield { it, a, samples: await audio.read(from, to - from) };
    }
  }

  const api = {
    reviewClips,
    RATE,
    HOP,
    FRAME_MS,
    BAR,
    AR,
    digits,
    sss,
    hm,
    hms,
    safeSegment,
    downloadBlob,
    fetchCachedBytes,
    createWindowedSincResampler,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedShared = api;
})(typeof self !== "undefined" ? self : this);
