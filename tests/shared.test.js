"use strict";
const assert = require("assert");
const S = require("../shared.js");

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

check("constants and digit/time formatters match Rased conventions", () => {
  assert.strictEqual(S.RATE, 16000);
  assert.strictEqual(S.HOP, 320);
  assert.strictEqual(S.FRAME_MS, 20);
  assert.strictEqual(S.BAR, 1);
  assert.strictEqual(S.AR(1234567890), "١٢٣٤٥٦٧٨٩٠");
  assert.strictEqual(S.digits("٠١٢٣٤٥٦٧٨٩"), "0123456789");
  assert.strictEqual(S.sss(1), "001");
  assert.strictEqual(S.sss(114), "114");
  assert.strictEqual(S.hm(25), "٢٥ ث");
  assert.strictEqual(S.hm(45), "١ د");
  assert.strictEqual(S.hm(125), "٢ د");
  assert.strictEqual(S.hm(3660), "١ س ١ د");
  assert.strictEqual(S.hms(0), "٠ ث");
  assert.strictEqual(S.hms(3725), "١ س و٢ د و٥ ث");
});

check("safeSegment strips Windows forbidden characters and trims edge punctuation", () => {
  assert.strictEqual(S.safeSegment('  محمد صديق: المنشاوي / مجوّد?*  '), "محمد_صديق_المنشاوي_مجوّد");
  assert.strictEqual(S.safeSegment('..foo<>:"/\\|?*bar..'), "foobar");
  assert.strictEqual(S.safeSegment(""), "");
});

check("createWindowedSincResampler passes through identical rate", () => {
  const r = S.createWindowedSincResampler(16000, 16000);
  const inp = new Float32Array([0.1, -0.2, 0.3, 0.4]);
  const out = r.push(inp);
  assert.strictEqual(out.length, inp.length);
  for (let i = 0; i < inp.length; i++) assert.ok(Math.abs(out[i] - inp[i]) < 1e-7);
});

check("createWindowedSincResampler preserves DC level and downsamples 48kHz -> 16kHz", () => {
  const r = S.createWindowedSincResampler(48000, 16000);
  const dc = new Float32Array(4800).fill(0.5);
  const out = r.push(dc);
  assert.ok(out.length > 1500 && out.length < 1650, "unexpected output length: " + out.length);
  for (let i = 10; i < out.length - 10; i++) {
    assert.ok(Math.abs(out[i] - 0.5) < 1e-3, "DC drift at " + i + ": " + out[i]);
  }
});

check("createWindowedSincResampler attenuates 14 kHz alias frequency > 30 dB", () => {
  const r = S.createWindowedSincResampler(48000, 16000);
  const n = 48000;
  const hi = new Float32Array(n);
  for (let i = 0; i < n; i++) hi[i] = Math.sin((2 * Math.PI * 14000 * i) / 48000);
  const out = r.push(hi);
  let rmsSq = 0;
  let cnt = 0;
  for (let i = 50; i < out.length - 50; i++) {
    rmsSq += out[i] * out[i];
    cnt += 1;
  }
  const rmsOut = Math.sqrt(rmsSq / cnt);
  const rmsIn = Math.SQRT1_2;
  const attenDb = 20 * Math.log10(rmsIn / Math.max(1e-12, rmsOut));
  assert.ok(attenDb > 30, "expected >30 dB attenuation at 14 kHz, got " + attenDb.toFixed(1) + " dB");
});

check("downloadBlob supports object and positional signatures and rejects undefined content", () => {
  const created = [];
  const origDoc = global.document;
  const origURL = global.URL;
  const origBlob = global.Blob;
  try {
    global.Blob = class FakeBlob {
      constructor(parts, opts) {
        this.parts = parts;
        this.type = opts && opts.type;
      }
    };
    global.URL = {
      createObjectURL: (blob) => {
        created.push({ blob });
        return "blob:test-" + created.length;
      },
      revokeObjectURL: () => {},
    };
    global.document = {
      createElement: () => ({
        href: "",
        download: "",
        click() {
          created[created.length - 1].download = this.download;
        },
      }),
    };

    S.downloadBlob({ filename: "001.json", content: '{"ok":true}', mime: "application/json" });
    assert.strictEqual(created.length, 1);
    assert.strictEqual(created[0].download, "001.json");
    assert.strictEqual(created[0].blob.parts[0], '{"ok":true}');
    assert.strictEqual(created[0].blob.type, "application/json");

    S.downloadBlob("001.csv", "a,b\n1,2", "text/csv");
    assert.strictEqual(created.length, 2);
    assert.strictEqual(created[1].download, "001.csv");
    assert.strictEqual(created[1].blob.parts[0], "a,b\n1,2");
    assert.strictEqual(created[1].blob.type, "text/csv");

    assert.throws(() => S.downloadBlob({ filename: "bad.json", content: undefined }), /تعذّر تجهيز/);
    assert.throws(() => S.downloadBlob("bad.json", undefined, "application/json"), /تعذّر تجهيز/);
  } finally {
    global.document = origDoc;
    global.URL = origURL;
    global.Blob = origBlob;
  }
});

console.log(`shared: ${passed} tests passed`);
