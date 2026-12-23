/* Reading recitation files of any size in the browser.
   openAudio(file) gives { duration, read(a, n), peaks(onProgress) }: read returns n mono samples at 16 kHz from sample a,
   for the model; peaks the min and max of every 5 ms, for the waveform. A WAV file is read piece by piece (a surah of the
   Mu'allim mushaf is 1.4 GB), resampled by the browser's own resampler; an MP3 is decoded piece by piece, frame by frame
   (al-Minshawi's al-Baqara, 2 h 50 min, decoded whole is 3.6 GB of samples, and the browser says «Unable to decode audio
   data»), then resampled the same way; any other file (m4a, flac, ogg) is decoded whole.
   sha256(file, onProgress) is the file's SHA-256, read piece by piece, as Munajjam's audio_sha256.
   Both take reopen, a function that gives the file afresh: a File the browser handed over stops being readable when the
   file is touched on the disk while it is read (a sync program, an external drive that slept), and Chrome then says
   NotReadableError. The piece is read again from the file reopened, after a wait, a few times; a file whose size changed
   meanwhile is not the same recording, and stops the work. */
(function (root) {
  "use strict";
  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const RATE = (S && S.RATE) || 16000, PEAK = 80;   // a peak every 80 samples at 16 kHz: 5 ms
  const MAX_WHOLE_DECODE_BYTES = 40 * 1024 * 1024;
  const PIECE = 8 << 20, WAITS = [1, 3, 10, 30, 60];   // seconds between tries
  function source(file, reopen) {   // reads bytes [a, b) of the file, reopening it when the browser can no longer read it
    let cur = file; const size = file.size;
    async function bytes(a, b) {
      for (let k = 0; ; k++) {
        try { return await (a == null ? cur.arrayBuffer() : cur.slice(a, b).arrayBuffer()); }
        catch (e) {
          if (!reopen || k >= WAITS.length || (e && e.name && !/NotReadable|NotFound|Abort/.test(e.name))) throw e;
          console.warn("[tazmin] reading again, try " + (k + 2), e && e.name);
          await new Promise((r) => setTimeout(r, WAITS[k] * 1000));
          try { const f = await reopen(); if (f.size !== size) throw Object.assign(new Error("الملف تغيّر على القرص أثناء التزمين."), { code: "file_changed" }); cur = f; } catch (x) { if (x.code === "file_changed") throw x; }
        }
      }
    }
    return { bytes, size };
  }

  /* A WAV over 4 GB, or one a recorder wrote as if it may be (Zafar al-Qulaib's, Hasan al-Daghriri's and Majid al-Zamil's
     al-Baqara at 48 kHz, 2.5 GB, Ahmad), is RF64 (EBU Tech 3306; BW64 is the same): its data chunk says 0xFFFFFFFF and a ds64
     chunk before it holds the true size in 64 bits. Not known here, it was taken for a file to decode whole, which no
     browser can for 2.5 GB, so it was never timed until saved again as a plain RIFF. */
  async function wavInfo(file, src) {
    const h = new DataView(await src.bytes(0, Math.min(file.size, 1 << 16)));
    const tag = (o) => String.fromCharCode(h.getUint8(o), h.getUint8(o + 1), h.getUint8(o + 2), h.getUint8(o + 3));
    if (h.byteLength < 12 || !["RIFF", "RF64", "BW64"].includes(tag(0)) || tag(8) !== "WAVE") return null;
    let o = 12, fmt = null, ds64 = null;
    while (o + 8 <= h.byteLength) {
      const id = tag(o), size = h.getUint32(o + 4, true);
      if (id === "ds64" && size >= 24) ds64 = h.getUint32(o + 16, true) + h.getUint32(o + 20, true) * 2 ** 32;   // after the RIFF size: the data size, low then high
      if (id === "fmt ") { let format = h.getUint16(o + 8, true); if (format === 0xfffe && size >= 26) format = h.getUint16(o + 32, true); fmt = { format, channels: h.getUint16(o + 10, true), rate: h.getUint32(o + 12, true), bits: h.getUint16(o + 22, true) }; }
      if (id === "data") {
        if (!fmt || !((fmt.format === 1 && [16, 24, 32].includes(fmt.bits)) || (fmt.format === 3 && [32, 64].includes(fmt.bits)))) return null;
        const said = size === 0xffffffff ? (ds64 != null ? ds64 : file.size - o - 8) : size === 0 ? file.size - o - 8 : size;
        const bytes = Math.min(said, file.size - o - 8);
        return Object.assign(fmt, { data: o + 8, frame: (fmt.bits / 8) * fmt.channels, frames: Math.floor(bytes / ((fmt.bits / 8) * fmt.channels)) });
      }
      o += 8 + size + (size & 1);
    }
    return null;
  }

  function toMono(buf, w, n) {   // n frames of a WAV's bytes, the channels averaged
    const v = new DataView(buf), out = new Float32Array(n), b = w.bits / 8, ch = w.channels;
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let c = 0; c < ch; c++) {
        const o = i * w.frame + c * b;
        if (w.format === 3) s += b === 4 ? v.getFloat32(o, true) : v.getFloat64(o, true);
        else if (b === 2) s += v.getInt16(o, true) / 32768;
        else if (b === 3) s += ((v.getUint8(o) | (v.getUint8(o + 1) << 8) | (v.getInt8(o + 2) << 16))) / 8388608;
        else s += v.getInt32(o, true) / 2147483648;
      }
      out[i] = s / ch;
    }
    return out;
  }

  /* An MP3, frame by frame. The frames' places are found once, the file read piece by piece. The samples of a stretch are
     decoded by the browser from its frames alone, in blocks of BLOCK frames (53 s at 44.1 kHz, the last four kept for the
     next read), each with LEAD frames before it that are decoded and dropped: they give the decoder its state (the bit
     reservoir, the overlap of the frame before), so the samples kept are the ones the whole file decodes to. The whole file's
     samples begin where the decoder begins them: after the encoder's delay and the decoder's own 529 samples when the file
     has a LAME header (Xing/Info) that says the delay, and its padding is dropped at the end (as ffmpeg, which the browser
     decodes with, does); a file without one keeps every sample. */
  const LEAD = 10, BLOCK = 2048;
  async function mp3Info(file, src) {
    const H = root.Mp3Header; if (!H || !H.head || !/\.mp3$/i.test(file.name || "")) return null;
    let buf = null, b0 = 0;
    const get = async (o, n) => {   // the bytes [o, o + n) in buf (b0 its first byte's place in the file), or null past the end
      if (o + n > file.size) return null;
      if (!buf || o < b0 || o + n > b0 + buf.length) { b0 = o; buf = new Uint8Array(await src.bytes(o, Math.min(file.size, o + PIECE))); }
      return buf;
    };
    let start = 0;
    while (await get(start, 10) && buf[start - b0] === 0x49 && buf[start - b0 + 1] === 0x44 && buf[start - b0 + 2] === 0x33) { const t = start - b0; start += 10 + ((buf[t + 6] << 21) | (buf[t + 7] << 14) | (buf[t + 8] << 7) | buf[t + 9]) + (buf[t + 5] & 0x10 ? 10 : 0); }
    const at1 = async (o) => (await get(o, 4)) ? H.head(buf, o - b0) : null;
    const same = (a, x) => x && x.ver === a.ver && x.si === a.si;
    let o = start, h = null;   // the first frame: a header followed by another of the same stream
    for (const lim = Math.min(file.size, start + (1 << 20)); o < lim; o++) { h = await at1(o); if (h && same(h, await at1(o + h.size))) break; h = null; }
    if (!h) return null;
    let delay = 0, padding = 0, lame = false, first = o;
    if (await get(o, h.size)) {   // a Xing/Info frame is not audio; a LAME header in it says the delay and the padding
      const t = o - b0 + 4 + h.side, tag = String.fromCharCode(buf[t], buf[t + 1], buf[t + 2], buf[t + 3]);
      if (tag === "Xing" || tag === "Info") {
        const fl = (buf[t + 4] << 24) | (buf[t + 5] << 16) | (buf[t + 6] << 8) | buf[t + 7];
        const v = t + 8 + (fl & 1 ? 4 : 0) + (fl & 2 ? 4 : 0) + (fl & 4 ? 100 : 0) + (fl & 8 ? 4 : 0), enc = String.fromCharCode(buf[v], buf[v + 1], buf[v + 2], buf[v + 3]);
        if (/^(LAME|Lavf|Lavc)$/.test(enc) && v + 24 <= buf.length) { lame = true; delay = (buf[v + 21] << 4) | (buf[v + 22] >> 4); padding = ((buf[v + 22] & 15) << 8) | buf[v + 23]; }
        first = o + h.size;
      }
    }
    const at = []; let end = first;   // every audio frame's place, in order; the stream ends where the frames stop
    for (o = first; ; ) {
      const x = await at1(o); if (!same(h, x) || o + x.size > file.size) break;
      at.push(o); o += x.size; end = o;
    }
    if (at.length < 2) return null;
    const spf = h.spf, skip = lame ? delay + 529 : 0;
    return { rate: h.rate, spf, at, end, skip, frames: Math.max(0, at.length * spf - (lame ? delay + padding : 0)) };
  }
  async function openAudio(file, reopen) {
    const src = source(file, reopen), w = await wavInfo(file, src), m = w ? null : await mp3Info(file, src);
    if (!w && !m) {   // m4a, flac, ogg: decoded whole at 16 kHz by the browser
      const extMatch = /\.([a-z0-9]+)$/i.exec(file.name || "");
      const extLabel = extMatch ? extMatch[1].toUpperCase() : "الصوت";
      let ab;
      try {
        ab = await new OfflineAudioContext(1, RATE, RATE).decodeAudioData(await src.bytes());
      } catch (err) {
        if (file.size > MAX_WHOLE_DECODE_BYTES) {
          throw Object.assign(
            new Error("ملفات " + extLabel + " الكبيرة (> ٤٠ م.ب) تُفكّ كاملةً في الذاكرة وقد يتعذّر فكّها في المتصفح؛ حوّلها إلى WAV أو MP3 لتُقرأ قطعةً قطعة."),
            { code: "decode_too_large" }
          );
        }
        throw err;
      }
      const x = new Float32Array(ab.length);
      for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += d[i] / ab.numberOfChannels; }
      return {
        duration: x.length / RATE, length: x.length,
        read: async (a, n) => x.slice(Math.max(0, a), Math.min(x.length, a + n)),
        peaks: async () => peaksOf(x),
      };
    }
    let raw, frames, rate, step;   // raw(f0, n): n of the file's own samples from sample f0, mono
    if (w) {
      frames = w.frames; rate = w.rate; step = Math.floor(PIECE / w.frame);
      raw = async (f0, n) => {
        f0 = Math.max(0, f0); n = Math.max(0, Math.min(n, w.frames - f0));
        const buf = await src.bytes(w.data + f0 * w.frame, w.data + (f0 + n) * w.frame);
        return toMono(buf, w, n);
      };
    } else {
      frames = m.frames; rate = m.rate; step = BLOCK * m.spf;
      const cache = new Map(), count = m.at.length, per = BLOCK * m.spf;
      const block = (k) => {   // the samples of the frames [k BLOCK, (k + 1) BLOCK), as the decoder gives them, mono
        if (cache.has(k)) { const v = cache.get(k); cache.delete(k); cache.set(k, v); return v; }
        const v = (async () => {
          const fa = Math.max(0, k * BLOCK - LEAD), fz = Math.min(count, (k + 1) * BLOCK), fb = Math.min(count, fz + 1);
          const ab = await new OfflineAudioContext(1, 1, m.rate).decodeAudioData(await src.bytes(m.at[fa], fb < count ? m.at[fb] : m.end));
          const lead = (k * BLOCK - fa) * m.spf, x = new Float32Array((fz - k * BLOCK) * m.spf), ch = ab.numberOfChannels;
          for (let c = 0; c < ch; c++) { const d = ab.getChannelData(c), n = Math.min(x.length, d.length - lead); for (let i = 0; i < n; i++) x[i] += d[lead + i] / ch; }
          return x;
        })();
        v.catch(() => cache.delete(k));
        cache.set(k, v); if (cache.size > 4) cache.delete(cache.keys().next().value);
        return v;
      };
      raw = async (f0, n) => {
        f0 = Math.max(0, f0); n = Math.max(0, Math.min(n, m.frames - f0));
        const out = new Float32Array(n);
        for (let i = 0; i < n; ) {
          const s = f0 + i + m.skip, k = Math.floor(s / per), x = await block(k), o = s - k * per, c = Math.min(n - i, x.length - o);
          if (c <= 0) break;
          out.set(x.subarray(o, o + c), i); i += c;
        }
        return out;
      };
    }
    const length = Math.floor((frames * RATE) / rate);
    async function read(a, n) {
      a = Math.max(0, a); n = Math.max(0, Math.min(n, length - a)); if (!n) return new Float32Array(0);
      if (rate === RATE) return raw(a, n);
      const pad = 160, a0 = Math.max(0, a - pad), lead = a - a0;   // 10 ms on each side keeps the resampler's edges out
      const s0 = Math.floor((a0 * rate) / RATE), off = a0 / RATE - s0 / rate;
      const x = await raw(s0, Math.ceil(((n + lead + 2 * pad) * rate) / RATE) + 2);
      if (!x.length) return new Float32Array(n);
      const ctx = new OfflineAudioContext(1, n + lead + pad, RATE), b = ctx.createBuffer(1, x.length, rate);
      b.copyToChannel(x, 0);
      const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start(0, off);
      const out = await ctx.startRendering();
      return out.getChannelData(0).slice(lead, lead + n);
    }
    async function peaks(onProgress) {   // from the file's own samples, 5 ms each
      const per = rate * 0.005, bins = Math.ceil(frames / per), mn = new Float32Array(bins), mx = new Float32Array(bins);
      for (let f = 0; f < frames; f += step) {
        const x = await raw(f, step);
        for (let i = 0; i < x.length; i++) { const k = Math.floor((f + i) / per), v = x[i]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
        if (onProgress) onProgress(Math.min(1, (f + step) / frames));
      }
      return { min: mn, max: mx, ms: 5 };
    }
    return { duration: frames / rate, length, read, peaks, raw, rate, wav: w || undefined, mp3: m ? { frames: m.at.length, skip: m.skip } : undefined };
  }

  function peaksOf(x) {
    const bins = Math.ceil(x.length / PEAK), mn = new Float32Array(bins), mx = new Float32Array(bins);
    for (let i = 0; i < x.length; i++) { const k = (i / PEAK) | 0, v = x[i]; if (v < mn[k]) mn[k] = v; if (v > mx[k]) mx[k] = v; }
    return { min: mn, max: mx, ms: 5 };
  }

  // SHA-256, read piece by piece (WebCrypto has no streaming digest)
  const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
  function blocks(H, b, n, W) {
    for (let p = 0; p < n; p += 64) {
      for (let i = 0; i < 16; i++) W[i] = (b[p + 4 * i] << 24) | (b[p + 4 * i + 1] << 16) | (b[p + 4 * i + 2] << 8) | b[p + 4 * i + 3];
      for (let i = 16; i < 64; i++) {
        const x = W[i - 15], y = W[i - 2];
        W[i] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + W[i - 16] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + W[i - 7] | 0;
      }
      let a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (let i = 0; i < 64; i++) {
        const t1 = h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + W[i] | 0;
        const t2 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & bb) ^ (a & c) ^ (bb & c)) | 0;
        h = g; g = f; f = e; e = d + t1 | 0; d = c; c = bb; bb = a; a = t1 + t2 | 0;
      }
      H[0] += a; H[1] += bb; H[2] += c; H[3] += d; H[4] += e; H[5] += f; H[6] += g; H[7] += h;
    }
  }
  const FAST_SHA_LIMIT = 100 * 1024 * 1024; // 100 MB: native WebCrypto fast path (20x-50x faster)
  async function sha256(file, onProgress, reopen) {
    const src = source(file, reopen);
    if (
      file.size <= FAST_SHA_LIMIT &&
      typeof crypto !== "undefined" &&
      crypto.subtle &&
      typeof crypto.subtle.digest === "function"
    ) {
      try {
        const buf = await src.bytes();
        const digest = await crypto.subtle.digest("SHA-256", buf);
        if (onProgress) onProgress(1);
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      } catch (e) {
        if (e && e.code === "file_changed") throw e;
        // Fall through to streaming pure-JS SHA-256
      }
    }
    const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), W = new Int32Array(64);
    let rest = new Uint8Array(0);
    for (let o = 0; o < file.size; o += PIECE) {
      const chunk = new Uint8Array(await src.bytes(o, Math.min(file.size, o + PIECE)));
      const b = new Uint8Array(rest.length + chunk.length); b.set(rest); b.set(chunk, rest.length);
      const n = b.length - (b.length % 64); blocks(H, b, n, W); rest = b.slice(n);
      if (onProgress) onProgress(Math.min(1, (o + PIECE) / file.size));
    }
    const bits = file.size * 8, padLen = rest.length < 56 ? 64 : 128, end = new Uint8Array(padLen);
    end.set(rest); end[rest.length] = 0x80;
    const dv = new DataView(end.buffer); dv.setUint32(padLen - 8, Math.floor(bits / 2 ** 32)); dv.setUint32(padLen - 4, bits >>> 0);
    blocks(H, end, padLen, W);
    return Array.from(H, (x) => x.toString(16).padStart(8, "0")).join("");
  }

  // a WAV's length in seconds from its own header (RF64 too, which a browser's player may not read), else null
  async function wavSeconds(file) { const w = await wavInfo(file, source(file)); return w ? w.frames / w.rate : null; }

  const api = { openAudio, sha256, wavSeconds, RATE };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.TazminAudio = api;
})(typeof self !== "undefined" ? self : this);
