"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Storage = require("../storage.js");
const { createSaveState } = require("../editor.js");

test("batch export prefers one full timing per recording with fallback formats", () => {
  const names = ["a.word.json", "b.qua.min.json", "a.json", "a.min.json", "a.srt", "a.qua.json"];
  assert.deepEqual(Storage.jsonSources(names), [
    { base: "a", names: ["a.json", "a.min.json", "a.qua.json", "a.word.json"] },
    { base: "b", names: ["b.qua.min.json"] },
  ]);
});

function memoryFolder(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    async getDirectoryHandle() { return this; },
    async *entries() {
      for (const name of files.keys()) yield [name, { kind: "file" }];
    },
    async getFileHandle(name, options) {
      if (!files.has(name) && !options?.create) {
        throw Object.assign(new Error(name), { name: "NotFoundError" });
      }
      return {
        async getFile() { return { size: files.get(name).length }; },
        async createWritable() {
          let data;
          return {
            async write(value) { data = value; },
            async close() { files.set(name, data); },
          };
        },
      };
    },
  };
}

test("permission denial rejects the save and allows retry", async () => {
  const state = createSaveState();
  const file = { queryPermission: async () => "denied" };
  await assert.rejects(state.write(() => Storage.requireWritePermission(file)), /إذن/);
  assert.equal(state.writing, false);
  file.requestPermission = async () => "granted";
  assert.equal(await state.write(() => Storage.requireWritePermission(file)), true);
});

test("a second save cannot race the first or clear newer edits", async () => {
  const state = createSaveState();
  let finish;
  const pending = state.write(() => new Promise(resolve => { finish = resolve; }));
  assert.equal(await state.write(() => assert.fail("duplicate write")), false);
  state.changed();
  finish();
  assert.equal(await pending, false);
  assert.equal(await state.write(async () => {}), true);
});

for (const method of ["write", "close"]) {
  test(method + " failure aborts the stream and retains the original error", async () => {
    const failure = new Error("disk full");
    let aborted = false;
    const file = { createWritable: async () => ({
      async write() {},
      async [method]() { throw failure; },
      async abort() { aborted = true; throw new Error("closed"); },
    }) };
    await assert.rejects(Storage.writeHandle(file, "data"), error => error === failure);
    assert.ok(aborted);
  });
}

test("backup preserves original bytes, repairs empty backups and keeps the first copy", async () => {
  const dir = memoryFolder({ "empty.json": "" });
  const raw = '{ "a": 1 }\n';
  for (const name of ["empty.json", "new.json"]) {
    await Storage.keepOld(dir, name, raw);
    await Storage.keepOld(dir, name, "{}");
    assert.equal(dir.files.get(name), raw);
  }
});

test("exact audio matches take priority over another recording of the same surah", async () => {
  const dir = memoryFolder({ "001_A.json": "{}", "001_B.srt": "text", "001_B.mp3": "" });
  const names = await Storage.listOutputFiles(dir);
  const result = Storage.matchOutputs(names, 1, { tpl: "{audio}", audioFile: "001_B.mp3" });
  assert.deepEqual(result, { files: ["001_B.srt"], anyFile: "001_B.srt", jsonFile: null });
});

test("a directory read failure cannot look like an empty folder", async () => {
  await assert.rejects(Storage.listOutputFiles({ async *entries() { throw new Error("offline"); } }), /offline/);
});

test("batch detects duplicate paths across recordings, including case variants", () => {
  const first = { source: "a.mp3", filenames: ["A.json", "A.srt"] };
  assert.throws(() => Storage.checkBatchNames([first, { source: "b.mp3", filenames: ["a.SRT"] }]), /a\.SRT/);
  Storage.checkBatchNames([first, { source: "b.mp3", filenames: ["b.json"] }]);
});

test("single-format recalculation retains a compound filename and its sibling", async () => {
  const dir = memoryFolder({ "001.json": "original" });
  const result = await Storage.writeSurahOutputs(dir, 1, {}, {
    existingName: "001.sentences.qua.json",
    formats: ["qua-v2-sentences", "qua-v2-sentences"],
    makeExport: async (_, id, opts) => ({ filename: opts.customFilename, content: id }),
  });
  assert.deepEqual(result.files, ["001.sentences.qua.json"]);
  assert.equal(dir.files.get("001.json"), "original");
  assert.equal(dir.files.get(result.jsonName), "qua-v2-sentences");
});

test("recording metadata prevents reusing an unrelated timing", () => {
  const doc = { surah_number: 1, audio_file: "001.mp3" };
  assert.equal(Storage.matchesRecording(doc, 1, "001.mp3"), true);
  assert.equal(Storage.matchesRecording(doc, 2, "001.mp3"), false);
  assert.equal(Storage.matchesRecording(doc, 1, "001.wav"), false);
  assert.equal(Storage.matchesRecording({ ayahs: [] }, 1, "001.mp3"), true);
});

test("partial export reports the failed format and retains earlier files", async t => {
  t.mock.method(console, "warn", () => {});
  const dir = memoryFolder({ "001.srt": "prior subtitles" });
  const result = await Storage.writeSurahOutputs(dir, 1, {}, {
    existingBase: "001", formats: ["csv", "srt"],
    makeExport: async (_, id, opts) => {
      if (id === "srt") throw new Error("bad subtitles");
      return { filename: opts.customFilename, content: "csv" };
    },
  });
  assert.deepEqual(result.files, ["001.csv"]);
  assert.match(result.warnings[0], /bad subtitles/);
  assert.equal(dir.files.get("001.srt"), "prior subtitles");
});
