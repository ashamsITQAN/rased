/* Modern multi-format timing exporter for Rased.
   Supports Munajjam v2 JSON (pretty & minified), Compact Mobin/Fanar JSON, SRT, WebVTT,
   Word-Level Karaoke WebVTT, Audacity Labels (.txt), and UTF-8 BOM CSV for Excel.
   Used in both the browser (window.RasedExport) and Node tests (module.exports). */
(function (root) {
  "use strict";

  const FORMATS = [
    {
      id: "qua-v2",
      ext: ".json",
      mime: "application/json;charset=utf-8",
      folder: "qua_v2",
      name: "صيغة QUA v2 (_meta + verses — مضغوط)",
      desc: "صيغة المشروع القياسية (schema_version: 2) بأزمنة كلمات نسبية داخل كل مقطع",
      hasScope: false,
      hasCuts: true,
    },
    {
      id: "qua-v2-pretty",
      ext: ".qua.json",
      mime: "application/json;charset=utf-8",
      folder: "qua_v2_pretty",
      name: "صيغة QUA v2 (_meta + verses — مقروء)",
      desc: "نفس صيغة المشروع القياسية (schema_version: 2) بتنسيق مقروء",
      hasScope: false,
      hasCuts: true,
    },
    {
      id: "qua-v2-sentences",
      ext: ".json",
      mime: "application/json;charset=utf-8",
      folder: "qua_v2_sentences",
      name: "صيغة QUA v2 — الجمل والوقفات (_meta + sentences)",
      desc: "صيغة QUA v2 مقسّمة بالجمل حسب وقفات القارئ والسكتات (تضم sentences وverses بأزمنة الكلمات)",
      hasScope: false,
      hasCuts: true,
    },
    {
      id: "munajjam-pretty",
      ext: ".json",
      mime: "application/json;charset=utf-8",
      folder: "export_munajjam",
      name: "Munajjam v2 قياسي (JSON)",
      desc: "الصيغة الكاملة المقروءة المتوافقة مع منجم ومرقوم",
      hasScope: false,
      hasCuts: false,
    },
    {
      id: "munajjam-min",
      ext: ".min.json",
      mime: "application/json;charset=utf-8",
      folder: "export_min_json",
      name: "Munajjam v2 مضغوط (Minified JSON)",
      desc: "نفس البيانات بالكامل بحجم أصغر بنحو ٥٠٪ لسرعة التحميل",
      hasScope: false,
      hasCuts: false,
    },
    {
      id: "word-json", ext: ".json", mime: "application/json;charset=utf-8", folder: "word_json",
      name: "توقيت الكلمات · 1word.json",
      desc: "لكل نطق صف يضم رقم الآية، رقم الكلمة، البداية والنهاية بالمللي ثانية من أول الصوت، ثم رقم القراءة. النص مشكول ومبسّط مع معرّف المصحف. تُدرج بسملة الفاتحة ضمن الآية الأولى، وتُستبعد الاستعاذة والبسملة المستقلة.",
      hasScope: false, hasCuts: false,
    },
    {
      id: "mobin-compact",
      ext: ".mobin.json",
      mime: "application/json;charset=utf-8",
      folder: "export_mobin",
      name: "صيغة مبين / فنار المدمجة (Compact JSON)",
      desc: "هيكل خفيف جدًا (~٧٠٪ أصغر) مثالي للتطبيقات والمواقع",
      hasScope: false,
      hasCuts: false,
    },
    {
      id: "srt",
      ext: ".srt",
      mime: "application/x-subrip;charset=utf-8",
      folder: "export_srt",
      name: "ترجمة فيديو SRT",
      desc: "ملف ترجمة قياسي للمونتاج (Premiere / CapCut / YouTube)",
      hasScope: true,
      hasCuts: true,
    },
    {
      id: "vtt",
      ext: ".vtt",
      mime: "text/vtt;charset=utf-8",
      folder: "export_vtt",
      name: "ترجمة ويب WebVTT",
      desc: "صيغة الويب الحديثة لمشغلات HTML5",
      hasScope: true,
      hasCuts: true,
    },
    {
      id: "vtt-words",
      ext: ".words.vtt",
      mime: "text/vtt;charset=utf-8",
      folder: "export_vtt_words",
      name: "WebVTT بتظليل كلمة بكلمة (Karaoke)",
      desc: "أزمنة كل كلمة داخل السطر بصيغة <HH:MM:SS.mmm> للويب",
      hasScope: true,
      hasCuts: true,
    },
    {
      id: "audacity",
      ext: ".txt",
      mime: "text/plain;charset=utf-8",
      folder: "export_audacity",
      name: "علامات Audacity (.txt)",
      desc: "ملف علامات زمنية للاستيراد المباشر في Audacity وDAW",
      hasScope: true,
      hasCuts: true,
    },
    {
      id: "csv",
      ext: ".csv",
      mime: "text/csv;charset=utf-8",
      folder: "export_csv",
      name: "جدول CSV (Excel)",
      desc: "جدول بيانات بترميز UTF-8 BOM للفتح المباشر في Excel",
      hasScope: true,
      hasCuts: false,
    },
  ];

  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const FORMAT_MAP = new Map(FORMATS.map((f) => [f.id, f]));
  const AR = S ? S.AR : (n) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);
  const r3 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 1000) / 1000);

  function fmtTime(sec, comma) {
    const safe = sec != null && isFinite(sec) && sec > 0 ? sec : 0;
    const totalMs = Math.round(safe * 1000);
    const ms = totalMs % 1000;
    const totalS = (totalMs - ms) / 1000;
    const s = totalS % 60;
    const totalM = (totalS - s) / 60;
    const m = totalM % 60;
    const h = (totalM - m) / 60;
    const sep = comma ? "," : ".";
    return (
      String(h).padStart(2, "0") +
      ":" +
      String(m).padStart(2, "0") +
      ":" +
      String(s).padStart(2, "0") +
      sep +
      String(ms).padStart(3, "0")
    );
  }

  function repeatedRangesOf(surah, ayahNum, repWords) {
    if (!repWords.length) return null;
    const nums = repWords.map((w) => w.word_index).filter((n) => n != null);
    if (!nums.length) return null;
    const ranges = [];
    let s = nums[0], e = nums[0];
    for (let i = 1; i < nums.length; i++) {
      if (nums[i] === e || nums[i] === e + 1) e = nums[i];
      else { ranges.push(surah + ":" + ayahNum + ":" + s + "-" + surah + ":" + ayahNum + ":" + e); s = e = nums[i]; }
    }
    ranges.push(surah + ":" + ayahNum + ":" + s + "-" + surah + ":" + ayahNum + ":" + e);
    return ranges;
  }

  function buildQuaSegment(segNum, surah, ayahNum, ws, timeFrom, timeTo, baseMeta, hasMissing) {
    const firstW = ws.length ? ws[0].word_index : 1;
    const lastW = ws.length ? ws[ws.length - 1].word_index : 1;
    const firstA = ws.length && ws[0].ayah_number != null ? ws[0].ayah_number : ayahNum;
    const lastA = ws.length && ws[ws.length - 1].ayah_number != null ? ws[ws.length - 1].ayah_number : ayahNum;
    const refFrom = firstA >= 1 ? surah + ":" + firstA + ":" + firstW : null;
    const refTo = lastA >= 1 ? surah + ":" + lastA + ":" + lastW : null;
    const rangeStr = refFrom && refTo ? refFrom + "-" + refTo : null;
    const nonRep = ws.filter((w) => !w.is_repetition);
    const matchedText = (nonRep.length ? nonRep : ws).map((w) => w.word || "").filter(Boolean).join(" ");
    const repWords = ws.filter((w) => w.is_repetition && (w.ayah_number == null || w.ayah_number >= 1));
    const hasRepeated = repWords.length > 0;
    let repeatedRanges = null;
    if (hasRepeated) {
      const byA = new Map();
      repWords.forEach((w) => {
        const a = w.ayah_number || ayahNum;
        if (!byA.has(a)) byA.set(a, []);
        byA.get(a).push(w);
      });
      repeatedRanges = [];
      for (const [a, list] of byA.entries()) {
        const rr = repeatedRangesOf(surah, a, list);
        if (rr) repeatedRanges.push(...rr);
      }
      if (!repeatedRanges.length) repeatedRanges = null;
    }
    const specialType = firstA === -1 ? "istiadha" : firstA === 0 ? "basmala" : null;
    const words = ws.map((w) => {
      const a = w.ayah_number != null ? w.ayah_number : ayahNum;
      const loc = a >= 1 ? surah + ":" + a + ":" + w.word_index : a === 0 ? "1:1:" + w.word_index : "istiadha:" + w.word_index;
      const relStart = r3(Math.max(0, w.start - timeFrom));
      const relEnd = r3(Math.max(relStart, w.end - timeFrom));
      return {
        word: w.word || "",
        location: loc,
        start: relStart,
        end: relEnd,
      };
    });
    return {
      segment: segNum,
      time_from: timeFrom,
      time_to: timeTo,
      ref_from: refFrom,
      ref_to: refTo,
      matched_text: matchedText,
      confidence: 1.0,
      has_missing_words: !!hasMissing,
      has_repeated_words: hasRepeated,
      special_type: specialType,
      error: null,
      source_ref: rangeStr,
      source_text: matchedText,
      projected_ref: rangeStr,
      projected_text: matchedText,
      reference_id: baseMeta.reference_id,
      reference_riwayah: baseMeta.reference_riwayah,
      recitation_riwayah: baseMeta.recitation_riwayah,
      output_edition_id: baseMeta.output_edition_id,
      output_riwayah: baseMeta.output_riwayah,
      projection_id: baseMeta.projection_id,
      projection_sha256: baseMeta.projection_sha256,
      target_has_missing_words: !!hasMissing,
      source_wrap_word_ranges: null,
      source_repeated_ranges: repeatedRanges,
      kind: specialType || "quran",
      words,
    };
  }

  function toQuaV2(doc, opts) {
    const o = opts || {};
    const useCuts = o.useCuts !== false;
    const sentenceMode = !!o.sentences;
    const surah = doc.surah_number || 1;
    const baseMeta = Object.assign({
      schema_version: 2,
      license: "qua-dataset-1.0",
      license_url: "https://github.com/QUD-Technologies/quranic-universal-audio/blob/main/LICENSE",
      view_mode: "verse",
      source: "rased",
      reference_id: "qul-text-qpc-hafs-312",
      reference_riwayah: "hafs",
      recitation_riwayah: "hafs",
      output_edition_id: (doc.model_engine || "rased") + "+sdk-words-v1",
      output_riwayah: "hafs",
      projection_id: null,
      projection_sha256: null,
    }, doc._qua_meta || {});
    baseMeta.view_mode = sentenceMode ? "sentence" : (doc._qua_meta && doc._qua_meta.view_mode === "verse" ? "verse" : (sentenceMode ? "sentence" : "verse"));

    const gs = sentenceMode
      ? (doc.breath_groups || []).filter((g) => g && g.start_time != null && g.end_time != null).slice().sort((p, q) => p.start_time - q.start_time)
      : [];

    const findGroupIndex = (w) => {
      if (!gs.length) return -1;
      const mid = (w.start + w.end) / 2;
      for (let gi = 0; gi < gs.length; gi++) {
        if (mid >= gs[gi].start_time - 1e-4 && mid <= gs[gi].end_time + 1e-4) return gi;
      }
      let best = -1;
      let bestDist = Infinity;
      for (let gi = 0; gi < gs.length; gi++) {
        const d = mid < gs[gi].start_time ? gs[gi].start_time - mid : mid - gs[gi].end_time;
        if (d < bestDist) { bestDist = d; best = gi; }
      }
      return bestDist <= 0.15 ? best : -1;
    };

    const verses = [];
    let segCounter = 0;
    const ayahs = (doc.ayahs || []).filter((a) => a && a.ayah_number >= 1 && a.start != null && a.end != null);
    for (let i = 0; i < ayahs.length; i++) {
      const a = ayahs[i];
      const vFrom = r3(useCuts && a.cut_start != null ? a.cut_start : a.start);
      const vTo = r3(useCuts && a.cut_end != null ? a.cut_end : a.end);
      const ws = (a.words || [])
        .filter((w) => w && w.start != null && w.end != null)
        .map((w) => Object.assign({ ayah_number: a.ayah_number }, w))
        .sort((p, q) => p.start - q.start || p.end - q.end);
      const ref = surah + ":" + a.ayah_number;
      const hasMissing = (doc.not_timed || []).some((w) => w.ayah_number === a.ayah_number);

      if (!sentenceMode || !gs.length || !ws.length) {
        segCounter += 1;
        const seg = buildQuaSegment(segCounter, surah, a.ayah_number, ws, vFrom, vTo, baseMeta, hasMissing);
        verses.push({ ref, time_from: vFrom, time_to: vTo, segments: [seg] });
      } else {
        const chunks = [];
        ws.forEach((w) => {
          const gi = findGroupIndex(w);
          const last = chunks[chunks.length - 1];
          if (last && last.gi === gi) last.words.push(w);
          else chunks.push({ gi, words: [w] });
        });
        const segs = chunks.map((ch, ci) => {
          segCounter += 1;
          const g = ch.gi >= 0 ? gs[ch.gi] : null;
          const firstInG = g && ch.words[0].start <= g.start_time + 0.03;
          const lastInG = g && ch.words[ch.words.length - 1].end >= g.end_time - 0.03;
          const sFrom = r3(
            firstInG && useCuts && g.cut_start != null
              ? g.cut_start
              : ci === 0
                ? vFrom
                : ch.words[0].start
          );
          const sTo = r3(
            lastInG && useCuts && g.cut_end != null
              ? g.cut_end
              : ci === chunks.length - 1
                ? vTo
                : ch.words[ch.words.length - 1].end
          );
          const seg = buildQuaSegment(segCounter, surah, a.ayah_number, ch.words, sFrom, Math.max(sFrom, sTo), baseMeta, hasMissing);
          if (g) seg.sentence_index = g.group_index || ch.gi + 1;
          return seg;
        });
        verses.push({ ref, time_from: vFrom, time_to: vTo, segments: segs });
      }
    }

    if (!sentenceMode) return { _meta: baseMeta, verses };

    // Build chronological top-level sentences[] directly from breath_groups (or fallback from verses)
    const allW = allSpokenWords(doc);
    const sentences = [];
    if (gs.length) {
      gs.forEach((g, gi) => {
        const sFrom = r3(useCuts && g.cut_start != null ? g.cut_start : g.start_time);
        const sTo = r3(Math.max(sFrom, useCuts && g.cut_end != null ? g.cut_end : g.end_time));
        const gWords = Array.isArray(g.words) && g.words.length
          ? g.words.filter((w) => w && w.start != null && w.end != null).slice().sort((p, q) => p.start - q.start)
          : allW.filter((w) => findGroupIndex(w) === gi);
        const ayNums = Array.isArray(g.ayah_numbers) && g.ayah_numbers.length
          ? g.ayah_numbers.slice()
          : [...new Set(gWords.map((w) => w.ayah_number).filter((n) => n != null && n >= 1))];
        const hasMissing = (doc.not_timed || []).some((w) => ayNums.includes(w.ayah_number));
        const seg = buildQuaSegment(gi + 1, surah, ayNums[0] || 0, gWords, sFrom, sTo, baseMeta, hasMissing);
        seg.sentence_index = g.group_index || gi + 1;
        seg.sound_from = r3(g.start_time);
        seg.sound_to = r3(g.end_time);
        seg.cut_from = g.cut_start != null ? r3(g.cut_start) : sFrom;
        seg.cut_to = g.cut_end != null ? r3(g.cut_end) : sTo;
        seg.ayah_numbers = ayNums;
        seg.is_repetition = !!g.is_repetition;
        sentences.push(seg);
      });
    } else {
      verses.forEach((v, vi) => {
        const seg0 = v.segments[0];
        if (!seg0) return;
        const vParts = parseRefParts(v.ref);
        sentences.push(Object.assign({}, seg0, {
          segment: vi + 1,
          sentence_index: vi + 1,
          sound_from: v.time_from,
          sound_to: v.time_to,
          cut_from: v.time_from,
          cut_to: v.time_to,
          ayah_numbers: [vParts[1] || vi + 1],
          is_repetition: !!seg0.has_repeated_words,
        }));
      });
    }

    return { _meta: baseMeta, verses, sentences };
  }

  function isQuaV2(obj) {
    return Boolean(obj && obj._meta && Array.isArray(obj.verses) && !Array.isArray(obj.ayahs));
  }

  function parseRefParts(ref) {
    const parts = String(ref || "").split(":").map((x) => parseInt(x, 10));
    return parts.map((n) => (isFinite(n) ? n : 0));
  }

  function fromQuaV2(quaJson) {
    const meta = (quaJson && quaJson._meta) || {};
    const verses = Array.isArray(quaJson && quaJson.verses) ? quaJson.verses : [];
    const firstParts = verses.length ? parseRefParts(verses[0].ref) : [1, 1];
    const surahNumber = firstParts[0] || 1;
    const ayahs = [];
    const breathGroups = [];
    let maxEnd = 0;

    for (let vi = 0; vi < verses.length; vi++) {
      const v = verses[vi];
      const vParts = parseRefParts(v.ref);
      const ayahNum = vParts[1] || vi + 1;
      const segs = Array.isArray(v.segments) ? v.segments : [];
      const ayahWords = [];
      const seenCount = new Map();

      for (let si = 0; si < segs.length; si++) {
        const seg = segs[si];
        const segFrom = seg.time_from != null ? Number(seg.time_from) : (v.time_from != null ? Number(v.time_from) : 0);
        const segTo = seg.time_to != null ? Number(seg.time_to) : (v.time_to != null ? Number(v.time_to) : segFrom);
        const textTokens = String(seg.matched_text || "").trim().split(/\s+/).filter(Boolean);
        const segWordsRaw = Array.isArray(seg.words) ? seg.words : [];
        const segWords = [];

        for (let wi = 0; wi < segWordsRaw.length; wi++) {
          const w = segWordsRaw[wi];
          const locParts = parseRefParts(w.location);
          const wordIdx = locParts.length >= 3 && locParts[2] > 0 ? locParts[2] : wi + 1;
          const absStart = r3(segFrom + (Number(w.start) || 0));
          const absEnd = r3(Math.max(absStart, segFrom + (Number(w.end) || 0)));
          const reading = (seenCount.get(wordIdx) || 0) + 1;
          seenCount.set(wordIdx, reading);
          const label = w.word && String(w.word).trim()
            ? String(w.word)
            : (textTokens[wi] || textTokens[wordIdx - 1] || "");
          const entry = {
            word: label,
            start: absStart,
            end: absEnd,
            ayah_number: ayahNum,
            word_index: wordIdx,
            confidence: seg.confidence != null ? seg.confidence : null,
            is_repetition: reading > 1,
            reading,
          };
          ayahWords.push(entry);
          segWords.push(entry);
          if (absEnd > maxEnd) maxEnd = absEnd;
        }

        const gStart = segWords.length ? segWords[0].start : r3(segFrom);
        const gEnd = segWords.length ? segWords[segWords.length - 1].end : r3(segTo);
        if (segTo > maxEnd) maxEnd = segTo;
        breathGroups.push({
          group_index: breathGroups.length + 1,
          start_time: gStart,
          end_time: gEnd,
          cut_start: r3(segFrom),
          cut_end: r3(segTo),
          ayah_numbers: [ayahNum],
          is_repetition: !!seg.has_repeated_words,
          words: segWords,
          text: seg.matched_text || segWords.map((w) => w.word).join(" "),
        });
      }

      ayahWords.sort((p, q) => p.start - q.start || p.end - q.end);
      const aStart = ayahWords.length ? ayahWords[0].start : r3(v.time_from);
      const aEnd = ayahWords.length ? ayahWords[ayahWords.length - 1].end : r3(v.time_to);
      if (v.time_to != null && Number(v.time_to) > maxEnd) maxEnd = Number(v.time_to);
      ayahs.push({
        ayah_number: ayahNum,
        start: aStart,
        end: aEnd,
        cut_start: r3(v.time_from),
        cut_end: r3(v.time_to),
        words: ayahWords,
      });
    }

    // If top-level sentences[] exist (qua-v2-sentences mode), restore exact cross-ayah breath_groups from them
    if (Array.isArray(quaJson && quaJson.sentences) && quaJson.sentences.length) {
      breathGroups.length = 0;
      const allAyahWords = [];
      ayahs.forEach((a) => a.words.forEach((w) => allAyahWords.push(w)));
      quaJson.sentences.forEach((s, idx) => {
        const cFrom = s.cut_from != null ? Number(s.cut_from) : Number(s.time_from) || 0;
        const cTo = s.cut_to != null ? Number(s.cut_to) : Number(s.time_to) || cFrom;
        const sFrom = s.sound_from != null ? Number(s.sound_from) : cFrom;
        const sTo = s.sound_to != null ? Number(s.sound_to) : cTo;
        if (cTo > maxEnd) maxEnd = cTo;
        if (sTo > maxEnd) maxEnd = sTo;
        const gWords = allAyahWords.filter((w) => {
          const mid = (w.start + w.end) / 2;
          return mid >= sFrom - 0.02 && mid <= sTo + 0.02;
        });
        const ayNums = Array.isArray(s.ayah_numbers) && s.ayah_numbers.length
          ? s.ayah_numbers.slice()
          : [...new Set(gWords.map((w) => w.ayah_number))];
        breathGroups.push({
          group_index: s.sentence_index || idx + 1,
          start_time: r3(sFrom),
          end_time: r3(sTo),
          cut_start: r3(cFrom),
          cut_end: r3(cTo),
          ayah_numbers: ayNums,
          is_repetition: s.is_repetition != null ? !!s.is_repetition : !!s.has_repeated_words,
          words: gWords,
          text: s.matched_text || gWords.map((w) => w.word).join(" "),
        });
      });
    }

    return {
      format_version: 2,
      time_unit: "second",
      surah_number: surahNumber,
      surah_name: "",
      riwayah: meta.recitation_riwayah || "hafs_an_asim",
      recording: "dry",
      ayahs,
      breath_groups: breathGroups,
      total_ayahs: ayahs.length,
      total_breath_groups: breathGroups.length,
      total_repetitions: breathGroups.filter((g) => g.is_repetition).length,
      audio_duration: r3(maxEnd),
      not_timed: [],
      _qua_meta: Object.assign({}, meta),
      _source_format: Array.isArray(quaJson && quaJson.sentences) ? "qua-v2-sentences" : "qua-v2",
    };
  }

  function compactBlock(b) {
    if (!b || b.start == null || b.end == null) return null;
    const ws = (b.words || [])
      .filter((w) => w && w.start != null && w.end != null)
      .map((w) => [w.word_index || 0, r3(w.start), r3(w.end), w.reading || 1, w.is_repetition ? 1 : 0]);
    return { s: r3(b.start), e: r3(b.end), cs: r3(b.cut_start), ce: r3(b.cut_end), w: ws };
  }

  function toCompact(doc) {
    const ayahs = (doc.ayahs || [])
      .filter((a) => a && a.start != null && a.end != null)
      .map((a) => ({
        a: a.ayah_number,
        s: r3(a.start),
        e: r3(a.end),
        cs: r3(a.cut_start),
        ce: r3(a.cut_end),
        w: (a.words || [])
          .filter((w) => w && w.start != null && w.end != null)
          .map((w) => [w.word_index, r3(w.start), r3(w.end), w.reading || 1, w.is_repetition ? 1 : 0]),
      }));
    const groups = (doc.breath_groups || [])
      .filter((g) => g && g.start_time != null && g.end_time != null)
      .map((g, i) => ({
        g: g.group_index || i + 1,
        s: r3(g.start_time),
        e: r3(g.end_time),
        cs: r3(g.cut_start),
        ce: r3(g.cut_end),
        a: Array.isArray(g.ayah_numbers) ? g.ayah_numbers.slice() : [],
        rep: g.is_repetition ? 1 : 0,
      }));
    return {
      schema: "rased-compact/1",
      format_version: doc.format_version || 2,
      surah: doc.surah_number,
      surah_name: doc.surah_name || "",
      riwayah: doc.riwayah || "hafs_an_asim",
      reciter: doc.reciter || "",
      reciter_code: doc.reciter_code || "",
      audio_file: doc.audio_file || "",
      audio_sha256: doc.audio_sha256 || null,
      duration: r3(doc.audio_duration),
      recording: doc.recording || "dry",
      model_engine: doc.model_engine || null,
      istiadha: compactBlock(doc.istiadha),
      basmala: compactBlock(doc.basmala),
      ayahs,
      groups,
    };
  }

  function isCompact(obj) {
    return Boolean(obj && obj.schema === "rased-compact/1" && Array.isArray(obj.ayahs));
  }

  function expandCompactBlock(b, ayahNum, wordLookup) {
    if (!b || b.s == null || b.e == null) return null;
    const words = (b.w || []).map((arr, idx) => {
      const wi = arr[0] || idx + 1;
      return {
        ayah_number: ayahNum,
        word_index: wi,
        word: (wordLookup && wordLookup(ayahNum, wi)) || "",
        start: arr[1],
        end: arr[2],
        reading: arr[3] || 1,
        is_repetition: !!arr[4],
      };
    });
    return { start: b.s, end: b.e, cut_start: b.cs, cut_end: b.ce, words };
  }

  function fromCompact(obj, wordLookup) {
    const surah = obj.surah || 1;
    const ayahs = (obj.ayahs || []).map((a) => {
      const words = (a.w || []).map((arr, idx) => {
        const wi = arr[0] || idx + 1;
        return {
          ayah_number: a.a,
          word_index: wi,
          word: (wordLookup && wordLookup(a.a, wi)) || "",
          start: arr[1],
          end: arr[2],
          reading: arr[3] || 1,
          is_repetition: !!arr[4],
        };
      });
      return {
        ayah_number: a.a,
        start: a.s,
        end: a.e,
        cut_start: a.cs,
        cut_end: a.ce,
        words,
      };
    });
    const allW = [];
    ayahs.forEach((a) => a.words.forEach((w) => allW.push(w)));
    allW.sort((p, q) => p.start - q.start);
    const breathGroups = (obj.groups || []).map((g, i) => {
      const ws = allW.filter((w) => {
        const mid = (w.start + w.end) / 2;
        return mid >= g.s && mid < g.e;
      });
      return {
        group_index: g.g || i + 1,
        start_time: g.s,
        end_time: g.e,
        cut_start: g.cs,
        cut_end: g.ce,
        ayah_numbers: Array.isArray(g.a) ? g.a.slice() : [],
        is_repetition: !!g.rep,
        words: ws,
        text: ws.map((w) => w.word).filter(Boolean).join(" "),
      };
    });
    return {
      format_version: obj.format_version || 2,
      time_unit: "second",
      surah_number: surah,
      surah_name: obj.surah_name || "",
      riwayah: obj.riwayah || "hafs_an_asim",
      reciter: obj.reciter || "",
      reciter_code: obj.reciter_code || "",
      audio_file: obj.audio_file || "",
      audio_sha256: obj.audio_sha256 || null,
      audio_duration: obj.duration || 0,
      recording: obj.recording || "dry",
      model_engine: obj.model_engine || null,
      istiadha: expandCompactBlock(obj.istiadha, -1, wordLookup),
      basmala: expandCompactBlock(obj.basmala, 0, wordLookup),
      ayahs,
      breath_groups: breathGroups,
      total_ayahs: ayahs.length,
      total_breath_groups: breathGroups.length,
      total_repetitions: breathGroups.filter((g) => g.is_repetition).length,
      not_timed: [],
      _source_format: "mobin-compact",
    };
  }

  function allSpokenWords(doc) {
    const out = [];
    if (doc.istiadha && Array.isArray(doc.istiadha.words)) {
      doc.istiadha.words.forEach((w) => {
        if (w && w.start != null && w.end != null) out.push(Object.assign({ ayah_number: -1 }, w));
      });
    }
    if (doc.basmala && Array.isArray(doc.basmala.words)) {
      doc.basmala.words.forEach((w) => {
        if (w && w.start != null && w.end != null) out.push(Object.assign({ ayah_number: 0 }, w));
      });
    }
    (doc.ayahs || []).forEach((a) => {
      (a.words || []).forEach((w) => {
        if (w && w.start != null && w.end != null) out.push(w);
      });
    });
    return out.sort((p, q) => p.start - q.start || p.end - q.end);
  }

  function collectItems(doc, scope, useCuts) {
    const sc = scope || ((doc.breath_groups || []).length ? "groups" : "ayahs");
    const items = [];
    const pickSpan = (s, e, cs, ce) => {
      const a = useCuts && cs != null ? cs : s;
      const b = useCuts && ce != null ? ce : e;
      return [Math.max(0, a), Math.max(Math.max(0, a), b)];
    };

    if (sc === "words") {
      allSpokenWords(doc).forEach((w, i) => {
        const [start, end] = pickSpan(w.start, w.end, null, null);
        items.push({
          type: "word",
          index: i + 1,
          ayah: w.ayah_number,
          word_index: w.word_index || i + 1,
          start,
          end,
          cut_start: null,
          cut_end: null,
          text: w.word || "",
          reading: w.reading || 1,
          is_repetition: !!w.is_repetition,
          words: [w],
        });
      });
      return items;
    }

    if (sc === "groups") {
      const gs = (doc.breath_groups || []).slice().sort((p, q) => (p.start_time || 0) - (q.start_time || 0));
      const allW = allSpokenWords(doc);
      gs.forEach((g, i) => {
        if (g.start_time == null || g.end_time == null) return;
        const [start, end] = pickSpan(g.start_time, g.end_time, g.cut_start, g.cut_end);
        let ws = Array.isArray(g.words) && g.words.length
          ? g.words.filter((w) => w && w.start != null && w.end != null).sort((p, q) => p.start - q.start)
          : allW.filter((w) => { const mid = (w.start + w.end) / 2; return mid >= g.start_time && mid < g.end_time; });
        const text = ws.length ? ws.map((w) => w.word).join(" ") : (g.text || "");
        items.push({
          type: "group",
          index: g.group_index || i + 1,
          ayah: (g.ayah_numbers && g.ayah_numbers[0]) || 0,
          word_index: "",
          start,
          end,
          cut_start: g.cut_start != null ? g.cut_start : null,
          cut_end: g.cut_end != null ? g.cut_end : null,
          text,
          reading: 1,
          is_repetition: !!g.is_repetition,
          words: ws,
        });
      });
      return items;
    }

    // default: ayahs
    const pushSpecial = (blk, ayahNum, label) => {
      if (!blk || blk.start == null || blk.end == null) return;
      const [start, end] = pickSpan(blk.start, blk.end, blk.cut_start, blk.cut_end);
      const ws = (blk.words || []).filter((w) => w && w.start != null && w.end != null).sort((p, q) => p.start - q.start);
      items.push({
        type: label,
        index: ayahNum,
        ayah: ayahNum,
        word_index: "",
        start,
        end,
        cut_start: blk.cut_start != null ? blk.cut_start : null,
        cut_end: blk.cut_end != null ? blk.cut_end : null,
        text: ws.map((w) => w.word).join(" "),
        reading: 1,
        is_repetition: false,
        words: ws,
      });
    };
    pushSpecial(doc.istiadha, -1, "istiadha");
    pushSpecial(doc.basmala, 0, "basmala");
    (doc.ayahs || []).forEach((a) => {
      if (!a || a.start == null || a.end == null) return;
      const [start, end] = pickSpan(a.start, a.end, a.cut_start, a.cut_end);
      const ws = (a.words || []).filter((w) => w && w.start != null && w.end != null).sort((p, q) => p.start - q.start);
      items.push({
        type: "ayah",
        index: a.ayah_number,
        ayah: a.ayah_number,
        word_index: "",
        start,
        end,
        cut_start: a.cut_start != null ? a.cut_start : null,
        cut_end: a.cut_end != null ? a.cut_end : null,
        text: ws.length ? ws.map((w) => w.word).join(" ") : (a.text || ""),
        reading: 1,
        is_repetition: ws.some((w) => w.is_repetition),
        words: ws,
      });
    });
    return items.sort((p, q) => p.start - q.start);
  }

  function toSrt(doc, opts) {
    const o = opts || {};
    const items = collectItems(doc, o.scope, !!o.useCuts);
    return items
      .map((it, i) => (i + 1) + "\n" + fmtTime(it.start, true) + " --> " + fmtTime(it.end, true) + "\n" + (it.text || "") + "\n")
      .join("\n");
  }

  function toVtt(doc, opts) {
    const o = opts || {};
    const items = collectItems(doc, o.scope, !!o.useCuts);
    const wordTs = !!o.wordTimestamps;
    const cues = items.map((it) => {
      let body = it.text || "";
      if (wordTs && it.words && it.words.length) {
        body = it.words
          .map((w, idx) => (idx === 0 ? w.word : "<" + fmtTime(w.start, false) + ">" + w.word))
          .join(" ");
      }
      return fmtTime(it.start, false) + " --> " + fmtTime(it.end, false) + "\n" + body;
    });
    return "WEBVTT\n\n" + cues.join("\n\n") + "\n";
  }

  function toAudacity(doc, opts) {
    const o = opts || {};
    const sc = o.scope || "groups";
    const items = collectItems(doc, sc, !!o.useCuts);
    return (
      items
        .map((it) => {
          let label;
          if (sc === "words") label = (it.is_repetition ? "↺ " : "") + it.text;
          else if (sc === "groups") label = "جملة " + AR(it.index) + (it.is_repetition ? " ↺" : "") + (it.text ? " · " + it.text : "");
          else label = (it.ayah === -1 ? "الاستعاذة" : it.ayah === 0 ? "البسملة" : "آية " + AR(it.ayah)) + (it.text ? " · " + it.text : "");
          label = label.replace(/[\t\r\n]+/g, " ").trim();
          return it.start.toFixed(6) + "\t" + it.end.toFixed(6) + "\t" + label;
        })
        .join("\n") + "\n"
    );
  }

  function csvCell(val) {
    const s = val == null ? "" : String(val);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCsv(doc, opts) {
    const o = opts || {};
    const items = collectItems(doc, o.scope || "groups", false);
    const lines = ["type,surah,ayah,word_index,text,start,end,cut_start,cut_end,reading,is_repetition"];
    const surah = doc.surah_number != null ? doc.surah_number : "";
    items.forEach((it) => {
      lines.push(
        [
          it.type,
          surah,
          it.ayah,
          it.word_index,
          it.text,
          r3(it.start),
          r3(it.end),
          it.cut_start != null ? r3(it.cut_start) : "",
          it.cut_end != null ? r3(it.cut_end) : "",
          it.reading,
          it.is_repetition ? 1 : 0,
        ]
          .map(csvCell)
          .join(",")
      );
    });
    return "\uFEFF" + lines.join("\r\n") + "\r\n";
  }

  // Catalogue 80 has its own spellings and global ids. Never derive ids from
  // the timed subset, which may skip words or contain several readings.
  let catalogue, pendingCatalogue;
  function loadedCatalogue() {
    if (!catalogue && typeof module !== "undefined" && module.exports) catalogue = require("./word-catalogue.json");
    return catalogue;
  }
  async function prepareWordCatalogue() {
    if (loadedCatalogue()) return;
    if (!pendingCatalogue) {
      const url = "word-catalogue.json?v=80";
      if (S && S.fetchCachedBytes) {
        pendingCatalogue = S.fetchCachedBytes(url, "rased-data", null, "نص الكلمات").then((bytes) => {
          return JSON.parse(new TextDecoder("utf-8").decode(bytes));
        });
      } else {
        pendingCatalogue = fetch(url).then((res) => {
          if (!res.ok) throw new Error("تعذّر تحميل نص الكلمات من راصد.");
          return res.json();
        });
      }
    }
    try { catalogue = await pendingCatalogue; } finally { pendingCatalogue = null; }
  }

  function isWordJson(obj) {
    return Number.isInteger(obj?.data?.surah) && Array.isArray(obj.data.words) && Array.isArray(obj.data.text?.ayahs);
  }

  function wordMap(text) {
    if (text?.edition !== "hafs") throw new Error("صيغة الكلمات المتاحة تخصّ حفصًا.");
    const map = new Map();
    for (const [a, entries] of text.ayahs) {
      for (const [i, label] of entries) map.set(a + ":" + i, label);
    }
    return map;
  }

  function toWordJson(doc) {
    const surah = doc.surah_number, src = doc._word_source;
    const text = src?.text || { edition: "hafs", ayahs: loadedCatalogue()?.[surah] };
    if (!Number.isInteger(surah) || !text.ayahs || !Array.isArray(doc.ayahs))
      throw new Error("تحقّق من رقم السورة وملف التزمين ونص الكلمات.");
    if (doc.time_unit && doc.time_unit !== "second") throw new Error("يلزم تزمين بالثواني قبل التحويل.");
    const labels = wordMap(text), words = [], counts = new Map();
    const events = [];
    for (const a of doc.ayahs) for (const w of a.words || []) {
      if (a.ayah_number > 0 && w.start != null && w.end != null) events.push([a.ayah_number, w]);
    }
    events.sort((x, y) => x[1].start - y[1].start);
    for (const [a, w] of events) {
      const i = w.word_index, key = a + ":" + i;
      const start = Math.round(w.start * 1000), end = Math.round(w.end * 1000);
      if (!Number.isInteger(a) || !Number.isInteger(i) || !labels.has(key) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start)
        throw new Error("توقيت أو رقم كلمة غير مطابق لفهرس حفص عند " + key);
      const prev = words[words.length - 1];
      if (prev && prev[0] === a && prev[1] === i && w.is_repetition === false && !(w.reading > 1)) {
        prev[3] = Math.max(prev[3], end); // opening letters sharing a printed word
        continue;
      }
      const reading = (counts.get(key) || 0) + 1;
      counts.set(key, reading);
      words.push([a, i, start, end, reading]);
    }
    if (!words.length) throw new Error("لا توجد كلمات قرآنية موقّتة للتصدير.");
    return { data: { surah, words, estimated: src?.estimated || [], text },
      meta: src?.meta || { catalogue_version: 80, locale: "ar" } };
  }

  function fromWordJson(obj) {
    if (!isWordJson(obj)) throw new Error("ملف توقيت الكلمات غير صالح.");
    const { surah, words, text, estimated } = obj.data;
    const labels = wordMap(text), byAyah = new Map(), counts = new Map();
    let duration = 0;
    for (const row of words) {
      const [a, i, start, end, reading] = row, key = a + ":" + i;
      if (row.length !== 5 || !row.every(Number.isSafeInteger) || start < 0 || end < start ||
          !labels.has(key) || reading !== (counts.get(key) || 0) + 1)
        throw new Error("صف توقيت غير صالح عند " + key);
      counts.set(key, reading);
      if (!byAyah.has(a)) byAyah.set(a, { ayah_number: a, start: start / 1000, end: 0, words: [] });
      const ayah = byAyah.get(a);
      ayah.end = Math.max(ayah.end, end / 1000);
      duration = Math.max(duration, ayah.end);
      ayah.words.push({ ayah_number: a, word_index: i, word: labels.get(key), start: start / 1000,
        end: end / 1000, reading, is_repetition: reading > 1 });
    }
    if (!byAyah.size) throw new Error("الملف خالٍ من التوقيت.");
    return { format_version: 2, time_unit: "second", surah_number: surah, riwayah: "hafs_an_asim",
      pattern: "auto", recording: "dry", audio_duration: duration, ayahs: [...byAyah.values()],
      total_ayahs: byAyah.size, breath_groups: [], not_timed: [],
      _word_source: { text, estimated, meta: obj.meta } };
  }

  function exportFilename(doc, formatId, opts) {
    const fmt = FORMAT_MAP.get(formatId) || FORMATS[0];
    if (opts && typeof opts.customFilename === "string" && opts.customFilename.trim()) {
      return opts.customFilename.trim();
    }
    if (formatId === "word-json" && !(opts && opts.useBaseForWordJson)) {
      return doc.surah_number + "word.json";
    }
    const custom = opts && typeof opts.baseName === "string" ? opts.baseName.trim() : "";
    if (custom) return custom + fmt.ext;
    const num = String(doc.surah_number || 0).padStart(3, "0");
    const name = String(doc.surah_name || "surah").trim().replace(/\s+/g, "_");
    return num + "_" + name + fmt.ext;
  }

  function byteLength(str) {
    if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(str).byteLength;
    return Buffer.byteLength(str, "utf8");
  }

  function exportDoc(doc, formatId, opts) {
    const fmt = FORMAT_MAP.get(formatId);
    if (!fmt) throw new Error("صيغة تصدير غير معروفة: " + formatId);
    const o = opts || {};
    let content;
    switch (formatId) {
      case "word-json":
        content = JSON.stringify(toWordJson(doc));
        break;
      case "qua-v2":
        content = JSON.stringify(toQuaV2(doc, o));
        break;
      case "qua-v2-pretty":
        content = JSON.stringify(toQuaV2(doc, o), null, 2);
        break;
      case "qua-v2-sentences":
        content = JSON.stringify(toQuaV2(doc, Object.assign({}, o, { sentences: true })), null, 2);
        break;
      case "munajjam-pretty":
        content = JSON.stringify(doc, null, 1);
        break;
      case "munajjam-min":
        content = JSON.stringify(doc);
        break;
      case "mobin-compact":
        content = JSON.stringify(toCompact(doc));
        break;
      case "srt":
        content = toSrt(doc, o);
        break;
      case "vtt":
        content = toVtt(doc, Object.assign({}, o, { wordTimestamps: false }));
        break;
      case "vtt-words":
        content = toVtt(doc, Object.assign({}, o, { wordTimestamps: true }));
        break;
      case "audacity":
        content = toAudacity(doc, o);
        break;
      case "csv":
        content = toCsv(doc, o);
        break;
      default:
        throw new Error("صيغة تصدير غير مدعومة: " + formatId);
    }
    return {
      content,
      filename: exportFilename(doc, formatId, o),
      ext: fmt.ext,
      mime: fmt.mime,
      folder: fmt.folder,
      bytes: byteLength(content),
    };
  }

  const api = {
    FORMATS, prepareWordCatalogue, isWordJson, fromWordJson, toWordJson,
    fmtTime,
    toQuaV2,
    fromQuaV2,
    isQuaV2,
    toCompact,
    fromCompact,
    isCompact,
    collectItems,
    toSrt,
    toVtt,
    toAudacity,
    toCsv,
    exportFilename,
    exportDoc,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedExport = api;
})(typeof self !== "undefined" ? self : this);
