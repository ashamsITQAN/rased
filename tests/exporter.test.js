"use strict";
const assert = require("assert");
const crypto = require("crypto");
const RasedExport = require("../exporter.js");
const TazminAudio = require("../audio.js");

const SAMPLE_DOC = {
  format_version: 2,
  surah_number: 1,
  surah_name: "الفاتحة",
  riwayah: "hafs_an_asim",
  reciter: "قارئ تجريبي",
  reciter_code: "TEST",
  audio_file: "001.wav",
  audio_sha256: "abc123",
  audio_duration: 12.5,
  recording: "dry",
  model_engine: "tilawa-full",
  istiadha: {
    start: 0.2,
    end: 3.1,
    cut_start: 0.0,
    cut_end: 3.3,
    words: [
      { word_index: 1, word: "أَعُوذُ", start: 0.2, end: 1.0, reading: 1, is_repetition: false },
      { word_index: 2, word: "بِاللَّهِ", start: 1.0, end: 3.1, reading: 1, is_repetition: false },
    ],
  },
  basmala: {
    start: 3.5,
    end: 6.2,
    cut_start: 3.3,
    cut_end: 6.4,
    words: [
      { word_index: 1, word: "بِسْمِ", start: 3.5, end: 4.1, reading: 1, is_repetition: false },
      { word_index: 2, word: "اللَّهِ", start: 4.1, end: 6.2, reading: 1, is_repetition: false },
    ],
  },
  ayahs: [
    {
      ayah_number: 1,
      start: 6.6,
      end: 9.0,
      cut_start: 6.4,
      cut_end: 9.2,
      words: [
        { ayah_number: 1, word_index: 1, word: "الْحَمْدُ", start: 6.6, end: 7.5, reading: 1, is_repetition: false },
        { ayah_number: 1, word_index: 2, word: "لِلَّهِ", start: 7.5, end: 9.0, reading: 1, is_repetition: false },
      ],
    },
    {
      ayah_number: 2,
      start: 9.4,
      end: 12.0,
      cut_start: 9.2,
      cut_end: 12.5,
      words: [
        { ayah_number: 2, word_index: 1, word: "رَبِّ", start: 9.4, end: 10.2, reading: 1, is_repetition: false },
        { ayah_number: 2, word_index: 1, word: "رَبِّ", start: 10.5, end: 11.1, reading: 2, is_repetition: true },
        { ayah_number: 2, word_index: 2, word: "الْعَالَمِينَ", start: 11.1, end: 12.0, reading: 1, is_repetition: false },
      ],
    },
  ],
  breath_groups: [
    {
      group_index: 1,
      start_time: 6.6,
      end_time: 9.0,
      cut_start: 6.4,
      cut_end: 9.2,
      ayah_numbers: [1],
      is_repetition: false,
      words: [
        { ayah_number: 1, word_index: 1, word: "الْحَمْدُ", start: 6.6, end: 7.5, reading: 1, is_repetition: false },
        { ayah_number: 1, word_index: 2, word: "لِلَّهِ", start: 7.5, end: 9.0, reading: 1, is_repetition: false },
      ],
    },
    {
      group_index: 2,
      start_time: 9.4,
      end_time: 12.0,
      cut_start: 9.2,
      cut_end: 12.5,
      ayah_numbers: [2],
      is_repetition: true,
      words: [
        { ayah_number: 2, word_index: 1, word: "رَبِّ", start: 9.4, end: 10.2, reading: 1, is_repetition: false },
        { ayah_number: 2, word_index: 1, word: "رَبِّ", start: 10.5, end: 11.1, reading: 2, is_repetition: true },
        { ayah_number: 2, word_index: 2, word: "الْعَالَمِينَ", start: 11.1, end: 12.0, reading: 1, is_repetition: false },
      ],
    },
  ],
};

let passed = 0;
async function check(name, fn) {
  await fn();
  passed += 1;
}

(async () => {
  await check("munajjam-pretty and munajjam-min match identically and min is smaller", () => {
    const pretty = RasedExport.exportDoc(SAMPLE_DOC, "munajjam-pretty");
    const min = RasedExport.exportDoc(SAMPLE_DOC, "munajjam-min");
    assert.deepStrictEqual(JSON.parse(min.content), JSON.parse(pretty.content));
    assert.ok(min.bytes < pretty.bytes);
    assert.strictEqual(min.filename, "001_الفاتحة.min.json");
  });

  await check("exportDoc honors optional baseName while preserving default naming", () => {
    const custom = RasedExport.exportDoc(SAMPLE_DOC, "csv", { baseName: "001_الفاتحة_المنشاوي" });
    assert.strictEqual(custom.filename, "001_الفاتحة_المنشاوي.csv");
    const def = RasedExport.exportDoc(SAMPLE_DOC, "csv");
    assert.strictEqual(def.filename, "001_الفاتحة.csv");
    const blank = RasedExport.exportDoc(SAMPLE_DOC, "csv", { baseName: "   " });
    assert.strictEqual(blank.filename, "001_الفاتحة.csv");
  });

  await check("mobin-compact preserves timings, cuts, reading, and repetition flags compactly", () => {
    const pretty = RasedExport.exportDoc(SAMPLE_DOC, "munajjam-pretty");
    const compact = RasedExport.exportDoc(SAMPLE_DOC, "mobin-compact");
    const parsed = JSON.parse(compact.content);
    assert.strictEqual(parsed.schema, "rased-compact/1");
    assert.strictEqual(parsed.surah, 1);
    assert.strictEqual(parsed.model_engine, "tilawa-full");
    assert.strictEqual(parsed.istiadha.s, 0.2);
    assert.strictEqual(parsed.basmala.cs, 3.3);
    assert.strictEqual(parsed.ayahs.length, 2);
    assert.deepStrictEqual(parsed.ayahs[1].w[1], [1, 10.5, 11.1, 2, 1]);
    assert.strictEqual(parsed.groups[1].rep, 1);
    assert.ok(compact.bytes < pretty.bytes);
  });

  await check("srt formats sound and cut timestamps for ayahs and groups", () => {
    const srtGroups = RasedExport.exportDoc(SAMPLE_DOC, "srt", { scope: "groups", useCuts: false });
    assert.ok(srtGroups.content.includes("00:00:06,600 --> 00:00:09,000"));
    assert.ok(srtGroups.content.includes("الْحَمْدُ لِلَّهِ"));

    const srtCuts = RasedExport.exportDoc(SAMPLE_DOC, "srt", { scope: "ayahs", useCuts: true });
    assert.ok(srtCuts.content.includes("00:00:00,000 --> 00:00:03,300"));
    assert.ok(srtCuts.content.includes("00:00:06,400 --> 00:00:09,200"));
  });

  await check("vtt and vtt-words generate valid WebVTT and inline karaoke timestamps", () => {
    const vtt = RasedExport.exportDoc(SAMPLE_DOC, "vtt", { scope: "groups" });
    assert.ok(vtt.content.startsWith("WEBVTT\n\n"));
    assert.ok(vtt.content.includes("00:00:06.600 --> 00:00:09.000"));

    const vttWords = RasedExport.exportDoc(SAMPLE_DOC, "vtt-words", { scope: "groups" });
    assert.ok(vttWords.content.startsWith("WEBVTT\n\n"));
    assert.ok(vttWords.content.includes("الْحَمْدُ <00:00:07.500>لِلَّهِ"));
  });

  await check("audacity outputs 3-column TSV labels", () => {
    const aud = RasedExport.exportDoc(SAMPLE_DOC, "audacity", { scope: "groups" });
    const lines = aud.content.trim().split("\n");
    assert.strictEqual(lines.length, 2);
    const cols = lines[0].split("\t");
    assert.strictEqual(cols.length, 3);
    assert.strictEqual(cols[0], "6.600000");
    assert.strictEqual(cols[1], "9.000000");
    assert.ok(lines[1].includes("↺"));
  });

  await check("csv includes UTF-8 BOM and properly escapes commas/quotes", () => {
    const docWithQuote = JSON.parse(JSON.stringify(SAMPLE_DOC));
    docWithQuote.ayahs[0].words[0].word = 'الْحَمْدُ, "اختبار"';
    const csv = RasedExport.exportDoc(docWithQuote, "csv", { scope: "words" });
    assert.ok(csv.content.startsWith("\uFEFFtype,surah,ayah,word_index,text,start,end,cut_start,cut_end,reading,is_repetition\r\n"));
    assert.ok(csv.content.includes('"الْحَمْدُ, ""اختبار"""'));
  });

  await check("fmtTime clamps invalid/negative values safely", () => {
    assert.strictEqual(RasedExport.fmtTime(-5, false), "00:00:00.000");
    assert.strictEqual(RasedExport.fmtTime(NaN, true), "00:00:00,000");
    assert.strictEqual(RasedExport.fmtTime(3723.456, false), "01:02:03.456");
  });

  await check("toQuaV2 exports exact QUA schema_version 2 with relative word timestamps", () => {
    const out = RasedExport.exportDoc(SAMPLE_DOC, "qua-v2", { useCuts: true });
    const qua = JSON.parse(out.content);
    assert.strictEqual(qua._meta.schema_version, 2);
    assert.strictEqual(qua._meta.license, "qua-dataset-1.0");
    assert.strictEqual(qua._meta.view_mode, "verse");
    assert.strictEqual(qua.verses.length, 2);
    const v1 = qua.verses[0], s1 = v1.segments[0];
    assert.strictEqual(v1.ref, "1:1");
    assert.strictEqual(v1.time_from, 6.4);
    assert.strictEqual(v1.time_to, 9.2);
    assert.strictEqual(s1.segment, 1);
    assert.strictEqual(s1.ref_from, "1:1:1");
    assert.strictEqual(s1.ref_to, "1:1:2");
    assert.strictEqual(s1.source_ref, "1:1:1-1:1:2");
    assert.strictEqual(s1.projected_ref, "1:1:1-1:1:2");
    assert.strictEqual(s1.kind, "quran");
    assert.strictEqual(s1.has_repeated_words, false);
    assert.strictEqual(s1.source_repeated_ranges, null);
    assert.strictEqual(s1.words[0].location, "1:1:1");
    assert.strictEqual(s1.words[0].start, 0.2); // 6.6 - 6.4
    assert.strictEqual(s1.words[0].end, 1.1);   // 7.5 - 6.4

    const v2 = qua.verses[1], s2 = v2.segments[0];
    assert.strictEqual(v2.ref, "1:2");
    assert.strictEqual(s2.segment, 2);
    assert.strictEqual(s2.has_repeated_words, true);
    assert.deepStrictEqual(s2.source_repeated_ranges, ["1:2:1-1:2:1"]);
    assert.strictEqual(s2.words.length, 3);
    assert.ok(out.content.indexOf("\n") === -1, "qua-v2 must be minified");
  });

  await check("fromQuaV2 imports user Warsh sample and round-trips cleanly via toQuaV2", () => {
    const warshSample = {
      _meta: {
        schema_version: 2,
        license: "qua-dataset-1.0",
        license_url: "https://github.com/QUD-Technologies/quranic-universal-audio/blob/main/LICENSE",
        view_mode: "verse",
        source: "preload",
        reference_id: "qul-text-qpc-hafs-312",
        reference_riwayah: "hafs",
        recitation_riwayah: "warsh",
        output_edition_id: "warsh-v21+sdk-words-v1",
        output_riwayah: "warsh",
        projection_id: "qua-edition-projection-v1",
        projection_sha256: "751dee18bcb03790c15af78a9d3e038d2a163e787fe265931c21d344ab75c052",
      },
      verses: [
        {
          ref: "1:1",
          time_from: 7.6,
          time_to: 16.9,
          segments: [
            {
              segment: 1,
              time_from: 7.6,
              time_to: 16.9,
              ref_from: "1:1:1",
              ref_to: "1:1:4",
              matched_text: "اِ۬لْحَمْدُ لِلهِ رَبِّ اِ۬لْعَٰلَمِينَ",
              confidence: 1.0,
              has_missing_words: false,
              has_repeated_words: false,
              special_type: null,
              error: null,
              source_ref: "1:1:1-1:1:4",
              source_text: "اِ۬لْحَمْدُ لِلهِ رَبِّ اِ۬لْعَٰلَمِينَ",
              projected_ref: "1:1:1-1:1:4",
              projected_text: "اِ۬لْحَمْدُ لِلهِ رَبِّ اِ۬لْعَٰلَمِينَ",
              kind: "quran",
              words: [
                { word: "", location: "1:1:1", start: 2.42, end: 4.71 },
                { word: "", location: "1:1:2", start: 4.71, end: 5.83 },
                { word: "", location: "1:1:3", start: 5.83, end: 6.55 },
                { word: "", location: "1:1:4", start: 6.55, end: 9.17 },
              ],
            },
          ],
        },
      ],
    };
    assert.strictEqual(RasedExport.isQuaV2(warshSample), true);
    assert.strictEqual(RasedExport.isQuaV2(SAMPLE_DOC), false);
    const imported = RasedExport.fromQuaV2(warshSample);
    assert.strictEqual(imported.surah_number, 1);
    assert.strictEqual(imported.ayahs[0].words.length, 4);
    assert.strictEqual(imported.ayahs[0].words[0].word, "اِ۬لْحَمْدُ");
    assert.strictEqual(imported.ayahs[0].words[0].start, 10.02); // 7.6 + 2.42
    assert.strictEqual(imported.ayahs[0].words[3].end, 16.77);   // 7.6 + 9.17

    const roundTripped = RasedExport.toQuaV2(imported, { useCuts: true });
    assert.strictEqual(roundTripped._meta.recitation_riwayah, "warsh");
    assert.strictEqual(roundTripped._meta.output_edition_id, "warsh-v21+sdk-words-v1");
    assert.strictEqual(roundTripped.verses[0].segments[0].words[0].start, 2.42);
    assert.strictEqual(roundTripped.verses[0].segments[0].words[3].end, 9.17);
  });

  await check("audio.js sha256 matches Node crypto SHA-256 bit-for-bit", async () => {
    const payload = Buffer.from("Rased fast SHA-256 verification payload — راصد التلاوات");
    const expected = crypto.createHash("sha256").update(payload).digest("hex");
    const fakeFile = {
      size: payload.length,
      async arrayBuffer() { return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength); },
      slice(a, b) {
        const sub = payload.subarray(a, b);
        return { async arrayBuffer() { return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength); } };
      },
    };
    const actual = await TazminAudio.sha256(fakeFile);
    assert.strictEqual(actual, expected);
  });

  await check("fromCompact round-trips rased-compact/1 and storage writes ONLY selected formats", async () => {
    const Storage = require("../storage.js");
    const compactOut = RasedExport.exportDoc(SAMPLE_DOC, "mobin-compact");
    const compactObj = JSON.parse(compactOut.content);
    assert.strictEqual(RasedExport.isCompact(compactObj), true);
    const restored = RasedExport.fromCompact(compactObj, () => "كلمة");
    assert.strictEqual(restored.surah_number, 1);
    assert.strictEqual(restored.ayahs.length, 2);
    assert.strictEqual(restored.ayahs[1].words[1].is_repetition, true);

    // {audio} token & NAMING_PRESETS
    assert.ok(Storage.NAMING_PRESETS.length >= 8);
    assert.strictEqual(
      Storage.outBase(18, { tpl: "{audio}", audioFile: "AlKahf_018.mp3", surahName: "الكهف" }),
      "AlKahf_018"
    );
    assert.strictEqual(
      Storage.outBase(18, { tpl: "{surah_num}word", surahName: "الكهف" }),
      "18word"
    );

    // Collision-free multi-format planning
    const plannedMulti = Storage.planFormatFilenames(
      1,
      "001_الفاتحة",
      ["munajjam-pretty", "qua-v2", "word-json", "srt"],
      RasedExport.FORMATS
    );
    assert.deepStrictEqual(
      plannedMulti.map((x) => x.filename),
      ["001_الفاتحة.json", "001_الفاتحة.qua.json", "001_الفاتحة.word.json", "001_الفاتحة.srt"]
    );

    // Single format ONLY written into directory (zero extra .json or .csv)
    const written = new Map();
    const fakeDir = {
      async getFileHandle(nm) {
        return {
          async createWritable() {
            let buf = "";
            return {
              async write(c) { buf += c; },
              async close() { written.set(nm, buf); },
            };
          },
        };
      },
      async *entries() {
        for (const [nm] of written.entries()) yield [nm, { kind: "file", name: nm }];
      },
    };
    const resSrtOnly = await Storage.writeSurahOutputs(fakeDir, 1, SAMPLE_DOC, {
      formats: ["srt"],
      nameCfg: { tpl: "{surah}_{name}", surahName: "الفاتحة" },
      makeExport: async (d, fmt, opts) => RasedExport.exportDoc(d, fmt, opts),
    });
    assert.deepStrictEqual(resSrtOnly.files, ["001_الفاتحة.srt"]);
    assert.deepStrictEqual([...written.keys()], ["001_الفاتحة.srt"]);

    // findExistingOutputs recognizes .srt-only output for surah 1
    const found = await Storage.findExistingOutputs(fakeDir, 1, { tpl: "{surah}_{name}", surahName: "الفاتحة" });
    assert.strictEqual(found.anyFile, "001_الفاتحة.srt");
    assert.strictEqual(found.jsonFile, null);
  });

  await check("qua-v2-sentences exports breath-group sentences + segmented verses, round-trips cleanly, and CSV defaults to groups", async () => {
    const Storage = require("../storage.js");
    // Multi-pause ayah + cross-ayah breath group test doc
    const docMulti = JSON.parse(JSON.stringify(SAMPLE_DOC));
    docMulti.ayahs[0].words = [
      { ayah_number: 1, word_index: 1, word: "الْحَمْدُ", start: 6.6, end: 7.4, reading: 1, is_repetition: false },
      { ayah_number: 1, word_index: 2, word: "لِلَّهِ", start: 8.0, end: 9.0, reading: 1, is_repetition: false },
    ];
    docMulti.breath_groups = [
      { group_index: 1, start_time: 6.6, end_time: 7.4, cut_start: 6.4, cut_end: 7.7, ayah_numbers: [1], is_repetition: false },
      { group_index: 2, start_time: 8.0, end_time: 12.0, cut_start: 7.7, cut_end: 12.5, ayah_numbers: [1, 2], is_repetition: true },
    ];

    const out = RasedExport.exportDoc(docMulti, "qua-v2-sentences", { useCuts: true });
    const qua = JSON.parse(out.content);
    assert.strictEqual(qua._meta.view_mode, "sentence");
    assert.ok(Array.isArray(qua.sentences));
    assert.strictEqual(qua.sentences.length, 2);
    assert.deepStrictEqual(qua.sentences[1].ayah_numbers, [1, 2]);
    assert.strictEqual(qua.sentences[1].ref_from, "1:1:2");
    assert.strictEqual(qua.sentences[1].ref_to, "1:2:2");
    assert.strictEqual(qua.verses[0].segments.length, 2, "verse 1 split into 2 breath-group segments");

    // Round-trip back via fromQuaV2 preserves cross-ayah breath_groups
    const imported = RasedExport.fromQuaV2(qua);
    assert.strictEqual(imported._source_format, "qua-v2-sentences");
    assert.strictEqual(imported.breath_groups.length, 2);
    assert.deepStrictEqual(imported.breath_groups[1].ayah_numbers, [1, 2]);
    assert.strictEqual(imported.breath_groups[1].start_time, 8.0);
    assert.strictEqual(imported.breath_groups[1].cut_start, 7.7);

    // Collision-free filename when qua-v2 and qua-v2-sentences are both selected
    const planned = Storage.planFormatFilenames(1, "001_الفاتحة", ["qua-v2", "qua-v2-sentences"], RasedExport.FORMATS);
    assert.deepStrictEqual(planned.map((x) => x.filename), ["001_الفاتحة.json", "001_الفاتحة.sentences.qua.json"]);

    // CSV default scope is now "groups" (الجمل)
    const csvDef = RasedExport.exportDoc(SAMPLE_DOC, "csv");
    const rows = csvDef.content.trim().split(/\r?\n/);
    assert.strictEqual(rows.length, 3); // header + 2 breath_groups
    assert.ok(rows[1].startsWith("group,1,1,"));
  });

  console.log(`exporter: ${passed} tests passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
