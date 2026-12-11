/* A length header for an MP3 that has none, without re-encoding: one silent MPEG frame at the start of the audio carrying
   "Xing" (a variable bitrate) or "Info" (a constant one) with the number of frames, the number of bytes and a table of 100
   seek points. This is the header LAME and ffmpeg write; the players of iPhone (AVFoundation), Android (MediaExtractor,
   ExoPlayer), Windows (Media Foundation) and the browsers read it for the length and for seeking, and skip its frame, so
   the samples played are the same as before and the timings stay true. Every byte of the audio is kept as it is: the ID3v2
   tag before, the frames, and whatever follows them (an ID3v1 tag).
   fix(bytes) gives { out, frames, vbr, seconds } or { had: "Xing" | "Info" | "VBRI" } when the file already has one, or
   { bad: why }. */
(function (root) {
  "use strict";
  const BR = { 1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], 2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160] };
  const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };   // by the version bits: 3 MPEG-1, 2 MPEG-2, 0 MPEG-2.5

  function head(b, o) {   // an MPEG audio layer III frame header at o, or null
    if (o + 4 > b.length || b[o] !== 0xff || (b[o + 1] & 0xe0) !== 0xe0) return null;
    const ver = (b[o + 1] >> 3) & 3, layer = (b[o + 1] >> 1) & 3, bi = b[o + 2] >> 4, si = (b[o + 2] >> 2) & 3, pad = (b[o + 2] >> 1) & 1, mode = b[o + 3] >> 6;
    if (ver === 1 || layer !== 1 || bi === 0 || bi === 15 || si === 3) return null;
    const v1 = ver === 3, kbps = BR[v1 ? 1 : 2][bi], rate = SR[ver][si], spf = v1 ? 1152 : 576;
    const size = Math.floor(((v1 ? 144000 : 72000) * kbps) / rate) + pad;
    return { ver, v1, bi, si, mode, kbps, rate, spf, size, side: v1 ? (mode === 3 ? 17 : 32) : mode === 3 ? 9 : 17 };
  }
  const same = (a, x) => a.ver === x.ver && a.si === x.si;

  function fix(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let start = 0;
    while (b[start] === 0x49 && b[start + 1] === 0x44 && b[start + 2] === 0x33) start += 10 + ((b[start + 6] << 21) | (b[start + 7] << 14) | (b[start + 8] << 7) | b[start + 9]) + (b[start + 5] & 0x10 ? 10 : 0);
    // the first frame: a header followed by another of the same stream
    let o = start, h = null;
    for (; o + 4 < b.length; o++) { h = head(b, o); if (h) { const n = head(b, o + h.size); if (n && same(h, n)) break; } h = null; }
    if (!h) return { bad: "no_frames" };
    const first = o, tagAt = first + 4 + h.side, tag = String.fromCharCode(b[tagAt], b[tagAt + 1], b[tagAt + 2], b[tagAt + 3]);
    if (tag === "Xing" || tag === "Info") return { had: tag };
    if (String.fromCharCode(b[first + 36], b[first + 37], b[first + 38], b[first + 39]) === "VBRI") return { had: "VBRI" };
    // every frame, in order; the stream ends where the frames stop (an ID3v1 tag or anything else after them is kept)
    const at = [], kinds = new Set(); let end = first;
    for (o = first; ; ) {
      const x = head(b, o); if (!x || !same(x, h) || o + x.size > b.length) break;
      at.push(o); kinds.add(x.bi); o += x.size; end = o;
    }
    if (at.length < 2) return { bad: "too_short" };
    const vbr = kinds.size > 1, frames = at.length;
    // the header frame: the stream's own version, rate and mode, no CRC, and a bitrate big enough for the tag
    const need = 4 + h.side + 4 + 4 + 4 + 4 + 100 + 4;
    let bi = h.bi, size = 0; for (; bi < 15; bi++) { size = Math.floor(((h.v1 ? 144000 : 72000) * BR[h.v1 ? 1 : 2][bi]) / h.rate); if (size >= need) break; }
    if (size < need) return { bad: "no_room" };
    const f = new Uint8Array(size);
    f[0] = 0xff; f[1] = 0xe0 | (h.ver << 3) | (1 << 1) | 1; f[2] = (bi << 4) | (h.si << 2); f[3] = b[first + 3] & 0xff;   // (protection bit 1: no CRC; padding 0)
    const dv = new DataView(f.buffer); let p = 4 + h.side;
    f.set([...(vbr ? "Xing" : "Info")].map((c) => c.charCodeAt(0)), p); p += 4;
    dv.setUint32(p, 0x7); p += 4;                         // frames, bytes and table follow
    dv.setUint32(p, frames); p += 4;                      // the audio frames, not counting this one
    const total = size + (end - first); dv.setUint32(p, total); p += 4;   // the bytes of the stream with this frame
    for (let i = 0; i < 100; i++) {                       // the byte at each hundredth of the length, out of 256
      const k = Math.min(frames - 1, Math.floor((i / 100) * frames)), pos = size + (at[k] - first);
      f[p + i] = Math.min(255, Math.floor((pos / total) * 256));
    }
    const out = new Uint8Array(b.length + size);
    out.set(b.subarray(0, first), 0); out.set(f, first); out.set(b.subarray(first), first + size);
    return { out, frames, vbr, seconds: (frames * h.spf) / h.rate, rate: h.rate };
  }
  /* probe(file): reads the start of the file only (after its ID3v2 tag, which may hold a large cover picture) and says
     { header: "Xing" | "Info" | "VBRI" | null, vbr } from the first 2 MB of frames, or null for no MP3 frames. */
  async function probe(file) {
    const h10 = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    let start = 0; if (h10[0] === 0x49 && h10[1] === 0x44 && h10[2] === 0x33) start = 10 + ((h10[6] << 21) | (h10[7] << 14) | (h10[8] << 7) | h10[9]) + (h10[5] & 0x10 ? 10 : 0);
    const b = new Uint8Array(await file.slice(start, start + (2 << 20)).arrayBuffer());
    let o = 0, h = null; for (; o + 4 < b.length; o++) { h = head(b, o); if (h) { const n = head(b, o + h.size); if (n && same(h, n)) break; } h = null; }
    if (!h) return null;
    const t = o + 4 + h.side, tag = String.fromCharCode(b[t], b[t + 1], b[t + 2], b[t + 3]), v = String.fromCharCode(b[o + 36], b[o + 37], b[o + 38], b[o + 39]);
    const header = tag === "Xing" || tag === "Info" ? tag : v === "VBRI" ? "VBRI" : null, kinds = new Set();
    for (let q = header ? o + h.size : o; ; ) { const x = head(b, q); if (!x || !same(x, h) || q + x.size > b.length) break; kinds.add(x.bi); q += x.size; }
    return { header, vbr: kinds.size > 1 };
  }
  const api = { fix, probe, head };   // head: one frame header, for audio.js reading an MP3 frame by frame
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Mp3Header = api;
})(typeof self !== "undefined" ? self : this);
