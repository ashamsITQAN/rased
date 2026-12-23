/* The review screen: the waveform, and under it three rows kept apart — the ayat, the sentences (breath groups) and the
   words. A mark is moved in its own row only; the other rows do not move with it. Two items of one row that touch share
   their mark and move together. Keys: Space play/pause, 1 2 3 the active row, M the active row's nearest mark to the
   playhead, [ and ] the selected item's start or end to the playhead, ← → the previous or next item of the active row,
   ↑ ↓ the previous or next ayah, + − zoom, 0 the whole file, Ctrl+Z undo, Ctrl+S save. The wheel zooms, anywhere on the wave
   and the rows, keeping the moment under the pointer where it is (playing, the playhead), wider or narrower on both sides
   alike; with Shift, or sideways, it scrolls (Ahmad, 10 Dec: over the rows it scrolled, and rolled up it took him toward
   the start of the file). */
(function (root) {
  "use strict";
  const ROWS = [["ayahs", "الآيات"], ["groups", "الجمل"], ["words", "الكلمات"]];
  const OVER = 26, AXIS = 20, WAVE = 132, ROW = 48, GUTTER = 84, MIN = 0.02, HIT = 6;
  const S = typeof require === "function" ? require("./shared.js") : root.RasedShared;
  const AR = S ? S.AR : (n) => String(n).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);
  const clock = (s) => { if (s == null || !isFinite(s)) return "—"; const m = Math.floor(s / 60); return m + ":" + (s - m * 60).toFixed(2).padStart(5, "0"); };
  const el = (tag, attrs, ...kids) => { const e = document.createElement(tag); Object.entries(attrs || {}).forEach(([k, v]) => { if (k === "class") e.className = v; else if (k.startsWith("on")) e[k] = v; else e.setAttribute(k, v); }); kids.forEach((k) => e.append(k)); return e; };

  const views = [["ayahs", "الآيات"], ["groups", "الجمل"], ["passes", "القراءات"], ["repeats", "الإعادات"], ["opening", "الافتتاح"]];
  const ayahName = n => n < 0 ? "الاستعاذة" : n === 0 ? "البسملة" : "آية " + AR(n);
  // The latest start wins when a return extends an earlier ayah over another.
  function atTime(rows, t) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].start <= t) lo = mid + 1; else hi = mid;
    }
    return lo && t < rows[lo - 1].end ? lo - 1 : -1;
  }

  // A completed write only covers the revision captured before the first await.
  function createSaveState() {
    let revision = 0;
    let writing = false;
    return {
      changed() { revision++; },
      get writing() { return writing; },
      async write(persist) {
        if (writing) return false;
        const snapshot = revision;
        writing = true;
        try {
          await persist();
          return snapshot === revision;
        } finally {
          writing = false;
        }
      },
    };
  }

  function open(host, o) {
    // o: { doc, file (the audio File), save: async (doc) => void, name, warn }
    /* one review at a time (Ahmad, 10 Dec: «صوتا عمل ولا أدرى أي سورة هو… بسبب تداخل الأصوات»): the review opened before
       in this place is closed first, its sound stopped and its keys and loop let go (the place itself stays on the page, so
       the old one, still "connected", went on answering the space bar and playing its own surah) */
    if (host._close) host._close();
    host.innerHTML = "";
    let alive = true;
    const S = { gain: 1, doc: o.doc, T: Munajjam.toTiers(o.doc), active: "words", sel: null, t0: 0, pps: 120, dur: 1, peaks: null, undo: [], dirty: false, follow: true, loop: false, stopAt: null, segStart: null, drag: null, manualNavUntil: 0 };
    // a file saved before an empty sentence went with its word taken away: shown, and saved, without it
    S.T.groups = Munajjam.liveGroups(o.doc, S.T.groups);
    S.orig = JSON.stringify(S.T); S.origDoc = o.doc;
    const url = URL.createObjectURL(o.file), audio = el("audio", { preload: "auto" }); audio.src = url;
    // the bar
    const status = el("span", { class: "ed-dirty", role: "status" }, "");
    const time = el("span", { class: "ed-time" }, "0:00.00");
    const speed = el("select", { "aria-label": "سرعة التشغيل", title: "سرعة التشغيل" }, ...[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => { const op = el("option", { value: v }, "×" + AR(v)); if (v === 1) op.selected = true; return op; }));
    speed.onchange = () => { audio.playbackRate = +speed.value; };
    const playBtn = el("button", { class: "main ed-play", title: "تشغيل / إيقاف (المسافة)" }, "▶ تشغيل");
    const btn = (t, title, f, cls) => el("button", Object.assign({ title, onclick: f }, cls ? { class: cls } : {}), t);
    const follow = el("input", { type: "checkbox", checked: "" }); follow.onchange = () => { S.follow = follow.checked; };
    const loop = el("input", { type: "checkbox" }); loop.onchange = () => { S.loop = loop.checked; };
    const bar = el("div", { class: "ed-bar" },
      el("div", { class: "ed-grp" },
        btn("⏮", "الآية السابقة (↑)", () => stepAyah(-1), "ghost sm"),
        btn("−٢ ث", "رجوع ثانيتين", () => seek(audio.currentTime - 2), "ghost sm"),
        playBtn,
        btn("+٢ ث", "تقدّم ثانيتين", () => seek(audio.currentTime + 2), "ghost sm"),
        btn("⏭", "الآية التالية (↓)", () => stepAyah(1), "ghost sm")),
      el("div", { class: "ed-grp" },
        speed,
        el("label", { class: "ed-chk" }, loop, " كرّر المقطع"),
        el("label", { class: "ed-chk" }, follow, " تتبّع المؤشر")),
      time);
    playBtn.onclick = () => toggle();
    const rowsBar = el("div", { class: "ed-rows", role: "radiogroup", "aria-label": "الصف النشط" });
    const rowBtns = ROWS.map(([k, name], i) => { const b = el("button", { role: "radio", class: "sm", title: "اختر الصف (" + AR(i + 1) + ")", onclick: () => setActive(k) }, name); rowsBar.append(b); return [k, b]; });
    const dlg = el("dialog", { class: "ed-dlg", "aria-label": "مواضع المراجعة والسماع" });
    const dlgBtn = el("button", { class: "ed-rvbtn sm", title: "مواضع المراجعة والسماع، والإعادات التي أضافها البرنامج" });
    dlgBtn.onclick = () => { paintRv(); dlg.showModal(); };
    const apartBtn = el("button", { class: "ghost sm", "aria-pressed": "false", title: "حدّ مشترك بين كلمتين (أو آيتين أو جملتين) يتحرك منه طرف واحد ويبقى الآخر، فتفتح بينهما سكتة. اسحبه إلى اليمين فتتحرك بداية التالية، أو إلى اليسار فتتحرك نهاية السابقة. يعمل كذلك بالضغط على Alt أثناء السحب." });
    const paintApart = () => { apartBtn.setAttribute("aria-pressed", String(!!S.apart)); apartBtn.textContent = S.apart ? "✂ فصل مفعّل" : "⛓ مربوط"; apartBtn.classList.toggle("on", !!S.apart); };
    apartBtn.onclick = () => { S.apart = !S.apart; paintApart(); }; paintApart();
    const saveBtn = el("button", { class: "main sm ed-save", title: "حفظ التعديلات (Ctrl+S)", onclick: () => save() }, "💾 احفظ");
    const exportBtn = o.onExport
      ? btn("⬇ تصدير", "تصدير التزمين بصيغ حديثة (SRT / WebVTT / JSON مضغوط / CSV / Audacity)", () => {
          o.onExport(snapshot());
        }, "ghost sm")
      : "";
    const tools = el("div", { class: "ed-tools" },
      el("div", { class: "ed-tgrp", role: "group", "aria-label": "ضبط الحدود" },
        btn("M أقرب علامة", "انقل أقرب علامة إلى المؤشر (M)", () => moveNearest(), "ghost sm"),
        btn("[ بداية", "اضبط بداية المختار عند المؤشر ([)", () => setEdge("start"), "ghost sm"),
        btn("] نهاية", "اضبط نهاية المختار عند المؤشر (])", () => setEdge("end"), "ghost sm"),
        apartBtn),
      el("div", { class: "ed-tgrp", role: "group", "aria-label": "تحرير الجمل والإعادات" },
        btn("✂ تقسيم", "يقسم الجملة التي فيها المؤشر", () => splitGroup(), "ghost sm"),
        btn("🔗 دمج", "يدمج الجملة المختارة مع التي بعدها", () => mergeGroup(), "ghost sm"),
        btn("↺ إعادة", "في الكلمة المختارة إعادة لم تُرصد: ضع المؤشر حيث بدأ القارئ يعيد، ثم اختر الكلمة التي رجع إليها", () => repeatAsk(), "ghost sm"),
        btn("🗑 حذف", "يحذف المختار (أو زر Delete): كلمة لم يقلها القارئ هنا، أو إعادة ↺، أو جملة، أو موضع «⏸ للسماع»", () => remove(), "danger sm")),
      el("div", { class: "ed-tgrp ed-tgrp-end", role: "group", "aria-label": "الإجراءات" },
        dlgBtn,
        btn("↶ تراجع", "تراجع (Ctrl+Z)", () => undo(), "ghost sm"),
        btn("⟲ استرجاع", "استرجع التزمين الأصلي كما فُتح الملف", () => { if (confirm("تُلغى كل تعديلاتك منذ فتح الملف. أتابع؟")) { push(true); S.T = JSON.parse(S.orig); S.doc = S.origDoc; S.sel = null; mark(); } }, "ghost sm"),
        exportBtn,
        saveBtn));
    /* What each button does, in the screen itself (Ahmad, 21 Dec: «أزرار كثيرة انتقلت من منجم لراصد أريد أن يكون هناك تعريف
       بها»): shut at first, and kept open or shut for the next surah as the reviewer leaves it. The same words are each
       button's own title. */
    const HELP = [
      ["السماع والتنقل", [["▶ تشغيل", "يشغّل الصوت من المؤشر أو يوقفه (المسافة)."], ["⏮ الآية السابقة · الآية التالية ⏭", "إلى أول الآية قبلها أو بعدها (↑ ↓)."], ["−٢ ث · +٢ ث", "رجوع ثانيتين أو تقدّمهما."], ["×١", "سرعة التشغيل."], ["كرّر المقطع", "يعيد سماع المختار من أوله كلما انتهى."], ["تتبّع المؤشر", "تتحرك الموجة مع الصوت."], ["＋ － ⤢ ↕ على الموجة", "تكبير وتصغير (أو عجلة الماوس حيث تشير)، والسورة كلها (0)، وارتفاع الموجة لتظهر التلاوة الهادئة."]]],
      ["الصفوف", [["الآيات · الجمل · الكلمات", "الصف الذي تعدّله (1 2 3). كل صف يتحرك وحده، فتحريك كلمة لا يحرك آيتها ولا جملتها. اضغط شيئًا في الصف يُختر ويُسمع، و→ إلى ما بعده و← إلى ما قبله."]]],
      ["تعديل الحدود", [["السحب بالماوس", "اسحب حدّ أي شيء في الصف إلى حيث يبدأ الصوت أو ينتهي."], ["M انقل أقرب حدّ إلى المؤشر", "أقرب بداية أو نهاية في الصف الذي تعدّله (آية أو جملة أو كلمة) تنتقل إلى المؤشر. لا يحرّك علامة القص."], ["▽ علامة القص", "أعلى صفّي الآيات والجمل: حيث يُقصّ الصوت، يحسبها البرنامج في منتصف السكتة. اسحبها داخل السكتة فتصير ▼ (نقلتها بيدك). اضغطها لتختارها، ثم Delete: في الجمل تُضم الجملتان فلا قصّ بينهما، وفي الآيات تعود إلى موضعها المحسوب."], ["[ البداية · ] النهاية عند المؤشر", "بداية المختار أو نهايته تصير عند المؤشر."], ["⛓ الحدود مربوطة · ✂ الفصل", "الشيئان المتلاصقان يتحرك حدّهما معًا. في «الفصل» يتحرك طرف واحد فتنفتح بينهما سكتة (أو اسحب مع Alt)."]]],
      ["الجمل والإعادات", [["قسّم الجملة عند المؤشر · ادمج الجملة مع التالية", "البرنامج يقسم الجمل عند السكتات وحده؛ هذان لما أخطأ فيه."], ["↺ أضف إعادة", "رجع القارئ فأعاد كلمات ولم يرصدها البرنامج: ضع المؤشر حيث بدأ يعيد، واختر الكلمة التي رجع إليها أو «✦ اختر آليًا»."], ["🗑 احذف", "يحذف المختار (Delete): كلمة لم يقلها القارئ هنا، أو إعادة ↺ لا داعي لها، أو جملة فتُضم إلى التي قبلها، أو علامة قص ▽ بين جملتين فتُضمّان، أو موضع «⏸ للسماع» ليس فيه شيء."], ["⚑ المراجعة · ⏸ للسماع · ↺ آليًا", "ما وجده البرنامج: مواضع المراجعة، ومواضع لتسمعها بأذنك، والإعادات التي أضافها وحده. اضغط الموضع يُسمعك إياه."]]],
      ["الحفظ", [["↶ تراجع", "يلغي آخر تعديل (Ctrl+Z)."], ["استرجع التزمين الأصلي", "يلغي كل تعديلاتك منذ فتحت السورة."], ["💾 احفظ", "يكتب في ملف التزمين نفسه (Ctrl+S). ما عدّلته بيدك يبقى كما هو إذا أكمل البرنامج مراحل جديدة بعد ذلك."]]],
    ];
    const help = el("details", { class: "ed-help" }, el("summary", {}, "؟ دليل الأزرار"),
      ...HELP.map(([h, rows]) => el("section", {}, el("h3", {}, h), el("dl", {}, ...rows.flatMap(([b, t]) => [el("dt", {}, b), el("dd", {}, t)])))));
    try { help.open = localStorage.getItem("tazmin-help") === "1"; } catch (e) {}
    help.ontoggle = () => { try { localStorage.setItem("tazmin-help", help.open ? "1" : "0"); } catch (e) {} };
    const canvas = el("canvas", { class: "ed-canvas", tabindex: "0", "aria-label": "موجة الصوت وصفوف الآيات والجمل والكلمات" });
    const detail = el("div", { class: "ed-detail" });
    const rpBox = el("div", { class: "ed-rp", role: "region", "aria-label": "إضافة إعادة" }); rpBox.hidden = true;
    const list = el("div", { class: "ed-list", "aria-label": "قائمة الآيات" });
    const initIndex = Munajjam.reviewIndex(S.T, S.doc.surah_number);
    let listK = initIndex.type === "teaching" ? "passes" : "ayahs", index, current = -1;
    try {
      const saved = localStorage.getItem("tazmin-list");
      if (views.some(([k]) => k === saved)) listK = saved;
    } catch {}
    const listBar = el("div", { class: "ed-listbar", role: "group", "aria-label": "نوع المراجعة" });
    const listBtns = views.map(([k, name]) => {
      const b = el("button", { type: "button", class: "sm", onclick: () => {
        listK = k;
        try { localStorage.setItem("tazmin-list", k); } catch {}
        list.scrollTop = 0;
        paintList();
      } }, name);
      listBar.append(b);
      return [k, name, b];
    });
    const typeBadges = el("div", { class: "ed-badges", "aria-label": "نوع التلاوة والتسجيل" });
    const head = el("div", { class: "ed-head" }, el("div", { class: "ed-head-main" }, el("strong", {}, (o.title || "") + " — ", el("bdi", {}, o.file.name)), typeBadges), status);
    host.append(head);
    (o.warn || []).forEach((t) => host.append(el("div", { class: "warn" }, t)));
    // what the review found (review.js): places to listen to, marked ⚑ on the words row
    const RV = S.doc.review, flag = new Map(); ((RV && RV.places) || []).forEach((p) => flag.set(p.ayah_number + ":" + p.word_index, p));
    const rvText = (p) => "⚑ " + p.says + (p.heard != null ? ": سُمع «" + p.heard + "» وفي الآية «" + p.ayah_has + "»" : "");
    /* What the review found and the places to listen to, in a window of their own over the page (Ahmad, 10 Dec: they crowded
       it), opened from the bar; a place pressed closes it and plays there. Built again at each opening: adding a going back
       takes its place away. */
    const rv = el("div", { class: "ed-rv" });
    const go = (f) => () => { dlg.close(); f(); };
    function dlgCount() {
      const n = ((RV && RV.places) || []).length, q = (S.doc.doubts || []).length, a = (S.doc.repeats_added || []).filter((x) => x.by !== "hand").length;
      const st = (S.doc.ayah_stops || []).length;
      dlgBtn.textContent = "⚑ المراجعة " + AR(n) + " · ⏸ للسماع " + AR(q) + " · ↺ آليًا " + AR(a) + (st ? " · ⏹ سكتات " + AR(st) : "");
    }
    function paintRv() {
      rv.innerHTML = ""; dlgCount();
      rv.append(el("div", { class: "ed-dlg-h" }, el("strong", {}, "مواضع المراجعة والسماع"), btn("✕ إغلاق", "Esc", () => dlg.close())));
      const sec = (title, n) => { const d = el("section", { class: "ed-fold" }, el("h3", {}, title + ": " + AR(n))); rv.append(d); return d; };
      const wordOf = (d) => items("words").findIndex((w) => w.ayah === d.ayah_number && w.index === d.word_index && Math.abs(w.start - d.start) < 0.05);
      // the places to listen to (munajjam.js regroup): a silence inside one word's time, where a going back was not timed
      const DQ = S.doc.doubts || [];
      const fd = sec("⏸ إعادات محتملة لم تُضف", DQ.length);
      const NG = (S.doc.no_going_back || []).length;
      fd.append(el("p", { class: "hint" }, (DQ.length ? "في كل منها سكتة داخل زمن كلمة واحدة، قبلها صوت وبعدها صوت، ولم يحكم فيها النموذج (موضع عدّلته بيدك، أو لم تُطابَق قراءة بعد السكتة). على الموجة بالأحمر وعليها ⏸. استمع: إن كان القارئ رجع فاضغط «↺ أضف إعادة»، وإن كانت سكتة بين كلمتين فافصل الحدّ بزر «✂» واسحبه." : "لا شيء.") +
        (NG ? " وليست هنا " + AR(NG) + " سكتة داخل كلمة قرأ النموذج بعدها الكلمة نفسها بلا رجوع (إمساك حرف مشدد أو قلقلة عند الوقف، أو وشيش التسجيل على طرف الكلمة)." : "")));
      DQ.forEach((d) => {
        const listen = el("button", { class: "ed-ay", onclick: go(() => {
          const i = wordOf(d); if (i >= 0) { S.sel = { k: "words", i }; setActive("words"); paintDetail(); }
          seek(Math.max(0, d.quiet[0] - 2)); audio.play();
        }) }, el("span", { class: "n" }, "آية " + AR(d.ayah_number)), el("span", { class: "tx" }, "⏸ " + d.word + " — سكتة " + AR((d.quiet[1] - d.quiet[0]).toFixed(2)).replace(".", "٫") + " ث داخلها"), el("span", { class: "t" }, clock(d.quiet[0])));
        const add = el("button", { class: "ed-rp-add", title: "القارئ رجع بعد هذه السكتة: اختر الكلمة التي رجع إليها" }, "↺ أضف إعادة");
        add.onclick = go(() => { const i = wordOf(d); if (i < 0) { status.textContent = "لم أجد الكلمة (عُدّلت؟)"; return; } S.sel = { k: "words", i }; setActive("words"); paintDetail(); repeatAsk(i, d.quiet[1]); });
        fd.append(el("div", { class: "ed-dq" }, listen, add));
      });
      // the stops at an ayah's end the timing had put inside the next ayah's first word (munajjam.js ayahStop), to hear
      const AS = S.doc.ayah_stops || [];
      if (AS.length) {
        const fs = sec("⏹ سكتات رؤوس الآي أعادها البرنامج إلى مكانها", AS.length);
        fs.append(el("p", { class: "hint" }, "كان النموذج قد جعل السكتة بين الآيتين داخل أول كلمة من الآية التالية، ومعها آخر مدّ الآية السابقة. فصارت الآية السابقة تنتهي حيث يسكت الصوت، والتالية تبدأ حيث يعود. استمع للتأكد."));
        AS.forEach((x) => fs.append(el("button", { class: "ed-ay", onclick: go(() => {
          const i = items("words").findIndex((w) => w.ayah === x.ayah_number && w.index === x.word_index && !w.rep); if (i >= 0) { S.sel = { k: "words", i }; setActive("words"); paintDetail(); }
          seek(Math.max(0, x.quiet[0] - 2)); audio.play();
        }) }, el("span", { class: "n" }, "⏹ آية " + AR(x.ayah_number)), el("span", { class: "tx" }, "«" + x.prev.word + "» ⏹ «" + x.word + "» — سكتة " + AR((x.quiet[1] - x.quiet[0]).toFixed(2)).replace(".", "٫") + " ث"), el("span", { class: "t" }, clock(x.quiet[0])))));
      }
      // the stretches timed again at a cut between takes (index.html mendCuts): to hear
      const CM = S.doc.cuts_mended || [];
      if (CM.length) {
        const fc = sec("✂ مواضع أُعيد تزمينها عند حدود المقاطع", CM.length);
        fc.append(el("p", { class: "hint" }, "يُقسَم الصوت عند التزمين مقاطع من نحو خمس دقائق. وكان القارئ إذا رجع بعد حدّ المقطع مباشرة لم يتبعه التزمين، فتتكدس الكلمات في ثوانٍ ثم تظهر إعادة ليست في مكانها. هذه المواضع زُمّنت من جديد وحدها. استمع إليها."));
        CM.forEach((x) => fc.append(el("button", { class: "ed-ay", onclick: go(() => { seek(Math.max(0, x.from)); audio.play(); }) },
          el("span", { class: "n" }, "✂ آية " + AR(x.ayahs[0]) + (x.ayahs[1] !== x.ayahs[0] ? "–" + AR(x.ayahs[1]) : "")),
          el("span", { class: "tx" }, "من " + clock(x.from) + " إلى " + clock(x.to)), el("span", { class: "t" }, clock(x.from)))));
      }
      // the goings back the tool added itself: to hear, and to move their ↺ mark on the wave if it is not in place
      const AU =(S.doc.repeats_added || []).filter((x) => x.by !== "hand");
      if (AU.length) {
        const fa = sec("↺ إعادات أضافها البرنامج أو صحّحها", AU.length);
        fa.append(el("p", { class: "hint" }, "«أُضيفت»: سكتة داخل زمن كلمة، أو وقفة بين جملتين، بعدها قراءة يطابقها النموذج أكثر إن كانت رجوعًا. ومنها الكلمة تُقرأ كاملة ثم تُعاد بعد السكتة. «صُحّحت» أو «حُذفت»: إعادة رصدها التزمين، ثم نظر البرنامج في المقطع وحده فوجد قراءة أخرى يوافقها النموذج أكثر. استمع؛ وإن لم تكن بداية الإعادة في مكانها فاسحب علامة ↺ على الموجة."));
        AU.forEach((x) => fa.append(el("button", { class: "ed-ay", onclick: go(() => { const gi = items("groups").findIndex((g) => g.rep && Math.abs(g.start - x.at) < 0.3); if (gi >= 0) { S.sel = { k: "groups", i: gi }; setActive("groups"); paintDetail(); } seek(Math.max(0, x.at - 2)); audio.play(); }) },
          el("span", { class: "n" }, (x.restart ? "↺ " : "✕ ") + "آية " + AR(x.inside.ayah_number)),
          el("span", { class: "tx" }, x.by === "recheck" ? (x.restart ? "صُحّحت: رجع إلى «" + x.restart.word + "»" : "حُذفت: لا إعادة هنا") + (x.was ? " (كانت من «" + x.was.word + "»)" : " (لم تكن)") : "أُضيفت: رجع إلى «" + x.restart.word + "» (" + AR(x.words) + (x.words > 2 && x.words <= 10 ? " كلمات" : " كلمة") + ")"), el("span", { class: "t" }, clock(x.at)))));
      }
      if (RV && RV.engine) {
        const why = {}; (RV.not_checked || []).forEach((x) => { (why[x.why] = why[x.why] || []).push(AR(x.ayah_number)); });
        const fr = sec("⚑ مواضع للمراجعة", RV.places.length);
        const isTilawaRv = /Tilawa/i.test(RV.engine);
        const isTasmeeRv = /Tasmee/i.test(RV.engine);
        const rvIntro = isTasmeeRv
          ? "ما رصده محرّك التسميع (Tasmee Engine من المصحف الذهبي) في " + AR(RV.ayahs_checked) + " آية و" + AR(RV.places_checked) + " كلمة. استمع إليها بنفسك: قد يخطئ النموذج، ولا يغني عن شيخ متقن."
          : isTilawaRv
            ? "ما رصده نموذج Tilawa v5 (تتبع الكلمات ومراجعة النطق والتجويد) في " + AR(RV.ayahs_checked) + " آية و" + AR(RV.places_checked) + " كلمة. استمع إليها بنفسك: قد يخطئ النموذج، ولا يغني عن شيخ متقن."
            : "ما سمعه النموذج مخالفًا لما في الآية، بمحرّك Quran Lab الموثَّق وأشدّ مستوياته (strict)، في " + AR(RV.ayahs_checked) + " آية و" + AR(RV.places_checked) + " موضعًا. استمع إليها بنفسك: قد يخطئ النموذج، ولا يغني عن شيخ متقن. ولا يكشف كلمة سقطت أو زيدت.";
        fr.append(
          el("p", { class: "hint" }, rvIntro +
            Object.keys(why).map((k) => " لم تُراجَع (" + (TazminReview.WHY[k] || k) + "): " + why[k].join("، ") + ".").join("")));
        RV.places.forEach((p) => fr.append(el("button", { class: "ed-ay", onclick: go(() => {
          const i = items("words").findIndex((w) => w.ayah === p.ayah_number && w.index === p.word_index && !w.rep); if (i < 0) return;
          S.sel = { k: "words", i }; setActive("words"); paintDetail(); playItem();
        }) }, el("span", { class: "n" }, "آية " + AR(p.ayah_number)), el("span", { class: "tx" }, p.word + " — " + rvText(p)), el("span", { class: "t" }, clock(p.start)))));
      } else if (RV && RV.why) rv.append(el("p", { class: "hint" }, "لم تُراجَع التلاوة: " + (RV.why === "no_calibration" ? "النموذج المحمّل بلا معايرة." : "النموذج بلا مرجع للآيات.")));
    }
    dlg.append(rv); dlgCount();
    // beside the list, the whole text of the ayah playing (or chosen), its word now marked: matched pane height and headers
    const textHead = el("div", { class: "ed-text-h" }, "الآية الحالية");
    const textBody = el("div", { class: "ed-text" });
    const textPane = el("div", { class: "ed-pane", "aria-live": "off" },
      el("div", { class: "ed-pane-h" }, textHead, el("span", { class: "hint", style: "margin:0;font-size:12px" }, "اضغط على أي كلمة لسماعها")),
      textBody);
    const detection = el("div", { class: "ed-opening", role: "status" });
    const openingStatus = el("div", { class: "hint ed-opening", role: "status" });
    const listPane = el("div", { class: "ed-pane" },
      el("div", { class: "ed-pane-h" }, listBar),
      detection, openingStatus, list);
    // a scrollbar under the wave when it is zoomed in (Ahmad, 10 Dec): drag its thumb, or press the track to go there
    const thumb = el("div", { class: "ed-thumb", role: "scrollbar", "aria-orientation": "horizontal", "aria-label": "موضع العرض في السورة", tabindex: "-1" });
    const track = el("div", { class: "ed-track" }, thumb);
    // dedicated wave utility strip right ABOVE the canvas (no floating overlay obscuring the waveform!)
    const zLabel = el("span", { class: "ed-zl" }), gainBtn = el("button", { type: "button", class: "ghost sm", title: "ارتفاع الموجة (لتظهر التلاوة الهادئة)" });
    const zb = (text, title, fn) => el("button", { type: "button", class: "ghost sm", title, onclick: (e) => { e.stopPropagation(); fn(); canvas.focus(); } }, text);
    gainBtn.onclick = (e) => { e.stopPropagation(); S.gain = S.gain >= 8 ? 1 : S.gain * 2; draw(); canvas.focus(); };
    const waveBar = el("div", { class: "ed-wavebar", role: "group", "aria-label": "تكبير الموجة وتصغيرها" },
      el("div", { class: "ed-zoom" },
        zb("＋", "تكبير (+ أو عجلة الماوس حيث المؤشر؛ ومع Shift تمرير)", () => zoom(1.5)),
        zb("－", "تصغير (−)", () => zoom(1 / 1.5)),
        zb("⤢ الكل", "السورة كلها (0)", () => fitAll()),
        gainBtn,
        zLabel),
      el("span", { class: "ed-legend" }, "▽ قص · ↺ إعادة · ⏸ للسماع"));
    host.append(help, bar, el("div", { class: "ed-mid" }, rowsBar, tools), waveBar, canvas, track, detail, rpBox, el("div", { class: "ed-lower" }, listPane, textPane), dlg, audio);
    const ctx = canvas.getContext("2d");

    // peaks for the waveform
    const loading = el("div", { class: "ed-load" }, "جارٍ رسم موجة الصوت…"); host.insertBefore(loading, canvas);
    TazminAudio.openAudio(o.file).then((a) => { S.dur = a.duration; return a.peaks((p) => { loading.textContent = "جارٍ رسم موجة الصوت… " + AR(Math.round(p * 100)) + "٪"; }); })
      .then((p) => { S.peaks = p; S.sil = Munajjam.silences(Munajjam.levelsOfPeaks(p)); loading.remove(); draw(); }).catch((e) => { loading.textContent = "تعذّر رسم الموجة: " + e.message; });
    audio.addEventListener("loadedmetadata", () => { if (!S.peaks) S.dur = audio.duration; draw(); });

    const items = (k) => S.T[k];
    const H = () => OVER + AXIS + WAVE + ROW * 3;
    const W = () => canvas.clientWidth;
    const plotW = () => Math.max(120, W() - GUTTER);
    // time runs left to right, as in audio programs (Ahmad, 9 Dec): the start of the window is at the left edge
    const x2t = (x) => S.t0 + x / S.pps, t2x = (t) => (t - S.t0) * S.pps;
    const rowY = (r) => OVER + AXIS + WAVE + r * ROW;
    const css = (n) => getComputedStyle(host).getPropertyValue(n).trim();

    function resize() { const d = devicePixelRatio || 1; canvas.width = Math.round(W() * d); canvas.height = Math.round(H() * d); canvas.style.height = H() + "px"; ctx.setTransform(d, 0, 0, d, 0, 0); draw(); }
    function clampView() { const span = plotW() / S.pps; S.t0 = Math.max(0, Math.min(S.t0, Math.max(0, S.dur - span))); }
    function paintScroll() {   // the thumb is the part of the surah on screen; hidden when the whole of it is
      track.style.marginInlineStart = GUTTER + "px";
      const span = plotW() / S.pps, D = Math.max(S.dur, 0.001), whole = span >= D - 1e-3;
      track.classList.toggle("off", whole); if (whole) return;
      const tw = track.clientWidth, w = Math.max(24, (span / D) * tw);
      thumb.style.width = w + "px"; thumb.style.left = (S.t0 / Math.max(1e-6, D - span)) * (tw - w) + "px";
      thumb.setAttribute("aria-valuenow", Math.round(S.t0)); thumb.setAttribute("aria-valuemax", Math.round(D));
    }
    track.addEventListener("pointerdown", (e) => {
      S.manualNavUntil = performance.now() + 2500;
      const r = track.getBoundingClientRect(), span = plotW() / S.pps, tw = r.width, w = thumb.offsetWidth, D = S.dur;
      const toT0 = (left) => (Math.max(0, Math.min(tw - w, left)) / Math.max(1, tw - w)) * Math.max(0, D - span);
      let grab = e.clientX - r.left - thumb.offsetLeft;
      if (e.target !== thumb) { grab = w / 2; S.t0 = toT0(e.clientX - r.left - grab); draw(); }   // the track: the thumb comes under the pointer
      track.setPointerCapture(e.pointerId); S.scrolling = true; e.preventDefault();
      const mv = (ev) => { S.manualNavUntil = performance.now() + 2500; S.t0 = toT0(ev.clientX - r.left - grab); draw(); };
      const up = () => { S.scrolling = false; S.manualNavUntil = performance.now() + 2500; track.removeEventListener("pointermove", mv); track.removeEventListener("pointerup", up); track.removeEventListener("pointercancel", up); };
      track.addEventListener("pointermove", mv); track.addEventListener("pointerup", up); track.addEventListener("pointercancel", up);
    });
    function draw() {
      const fullW = W(), w = plotW(); if (!fullW) return;
      const ink = css("--ink") || "#222", mute = css("--mute") || "#777", line = css("--line") || "#ccc", g = css("--g") || "#0d6858", gold = css("--gold") || "#a17a22", card = css("--card") || "#fff", soft = css("--soft") || "#eef", subtle = css("--bg-subtle") || soft, bad = css("--bad") || "#c62828";
      clampView(); paintScroll(); ctx.clearRect(0, 0, fullW, H()); ctx.fillStyle = card; ctx.fillRect(0, 0, fullW, H());
      // clip plotted timeline area to [0, w] so right-side gutter stays completely clean
      ctx.save();
      ctx.beginPath(); ctx.rect(0, 0, w, H()); ctx.clip();
      // the whole file overview, and the window shown
      ctx.fillStyle = soft; ctx.fillRect(0, 0, w, OVER - 4);
      if (S.peaks) { const P = S.peaks, n = P.max.length, per = n / w; ctx.fillStyle = mute; for (let x = 0; x < w; x++) { let m = 0; for (let k = Math.floor(x * per); k < Math.min(n, Math.floor((x + 1) * per)); k += Math.max(1, Math.floor(per / 64))) m = Math.max(m, P.max[k], -P.min[k]); const h = Math.max(1, m * (OVER - 8)); ctx.fillRect(x, (OVER - 4 - h) / 2, 1, h); } }
      const vw = Math.max(3, ((w / S.pps) / S.dur) * w), vx = (S.t0 / S.dur) * w; ctx.strokeStyle = gold; ctx.lineWidth = 2; ctx.strokeRect(vx, 1, vw, OVER - 6);
      // time axis
      const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * S.pps >= 70) || 600;
      ctx.fillStyle = mute; ctx.font = "11px Segoe UI, Tahoma, sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "top";
      for (let t = Math.ceil(S.t0 / step) * step; t < x2t(w); t += step) { const x = t2x(t); ctx.fillRect(x, OVER, 1, 6); ctx.fillText(clock(t).replace(/\.00$/, ""), x + 3, OVER + 4); }
      const span = w / S.pps; zLabel.textContent = "يظهر " + (span >= 60 ? AR(Math.floor(span / 60)) + " د " + AR(Math.round(span % 60)) + " ث" : AR(span >= 10 ? Math.round(span) : span.toFixed(1)).replace(".", "٫") + " ث"); gainBtn.textContent = "↕ ×" + AR(S.gain);
      // the wave
      const y0 = OVER + AXIS, mid = y0 + WAVE / 2;
      ctx.fillStyle = soft; ctx.fillRect(0, y0, w, WAVE);
      if (S.peaks) {
        const P = S.peaks, bin = P.ms / 1000; ctx.fillStyle = g;
        for (let x = 0; x < w; x++) {
          const a = Math.floor(x2t(x) / bin), b = Math.max(a + 1, Math.floor(x2t(x + 1) / bin)); let lo = 0, hi = 0;
          for (let k = a; k < Math.min(b, P.max.length); k++) { if (P.min[k] < lo) lo = P.min[k]; if (P.max[k] > hi) hi = P.max[k]; }
          hi = Math.min(1, hi * S.gain); lo = Math.max(-1, lo * S.gain);
          ctx.fillRect(x, mid - hi * (WAVE / 2 - 4), 1, Math.max(1, (hi - lo) * (WAVE / 2 - 4)));
        }
      }
      // the active row's marks over the wave only
      ctx.strokeStyle = gold; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
      items(S.active).forEach((it) => [it.start, it.end].forEach((t) => { const x = t2x(t); if (x >= 0 && x <= w) { ctx.beginPath(); ctx.moveTo(x + 0.5, y0); ctx.lineTo(x + 0.5, y0 + WAVE); ctx.stroke(); } }));
      ctx.setLineDash([]);
      // places to listen to (silences inside one word's time)
      const red = "#c62828";
      (S.doc.doubts || []).forEach((d) => {
        const x1 = t2x(d.quiet[0]), x2 = Math.max(x1 + 3, t2x(d.quiet[1])); if (x2 < 0 || x1 > w) return;
        ctx.fillStyle = "rgba(198,40,40,.22)"; ctx.fillRect(x1, y0, x2 - x1, WAVE); const on = S.dsel != null && S.doc.doubts[S.dsel] === d; ctx.strokeStyle = on ? gold : red; ctx.lineWidth = on ? 4 : 2; ctx.strokeRect(x1 + 1, y0 + 1, x2 - x1 - 2, WAVE - 2);
        ctx.fillStyle = red; ctx.font = "bold 12px Segoe UI, Tahoma, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.direction = "rtl"; ctx.fillText("⏸ للسماع", (x1 + x2) / 2, y0 + 4);
      });
      // the ↺ mark at the start of each going back
      repMarks().forEach(([g_, i]) => {
        const t = S.drag && S.drag.zone === "rep" && S.drag.gi === i && S.drag.moved ? S.drag.repT : g_.start, x = t2x(t); if (x < -20 || x > w + 20) return;
        ctx.fillStyle = ink; ctx.fillRect(x - 1, y0, 2, WAVE);
        ctx.fillStyle = gold; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x - 14, y0 + WAVE - 24, 28, 21, 5) : ctx.rect(x - 14, y0 + WAVE - 24, 28, 21); ctx.fill();
        ctx.fillStyle = card; ctx.font = "bold 15px Segoe UI, Tahoma, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("↺", x, y0 + WAVE - 13);
      });
      // the three rows
      const now = audio.currentTime, spoken = S.T.words[atTime(S.T.words, now)];
      ROWS.forEach(([k], r) => {
        const y = rowY(r), act = k === S.active;
        ctx.fillStyle = act ? soft : card; ctx.fillRect(0, y, w, ROW);
        ctx.strokeStyle = line; ctx.lineWidth = 1; ctx.strokeRect(0.5, y + 0.5, w - 1, ROW - 1);
        items(k).forEach((it, i) => {
          const x1 = t2x(it.start), x2 = t2x(it.end); if (x2 < 0 || x1 > w) return;
          const bw = x2 - x1;
          const sel = S.sel && S.sel.k === k && S.sel.i === i, cur = k === "ayahs" && spoken ? it.ayah === spoken.ayah : now >= it.start && now < it.end;
          ctx.fillStyle = cur ? soft : i % 2 ? card : subtle;
          ctx.fillRect(x1, y + 5, Math.max(1, bw), ROW - 10);
          ctx.strokeStyle = sel ? gold : act ? g : line;
          ctx.lineWidth = sel ? 2.5 : 1;
          ctx.strokeRect(x1 + 0.5, y + 5.5, Math.max(1, bw - 1), ROW - 11);
          // avoid dark barcode bars when zoomed far out
          if (bw >= 18 || sel) {
            ctx.fillStyle = act ? g : mute;
            ctx.fillRect(x1, y + 3, 2, ROW - 6);
            ctx.fillRect(x2 - 2, y + 3, 2, ROW - 6);
          }
          if (bw >= 22) {
            ctx.save(); ctx.beginPath(); ctx.rect(x1 + 4, y, bw - 8, ROW); ctx.clip();
            ctx.fillStyle = ink; ctx.font = (cur ? "bold " : "") + "14px Segoe UI, Tahoma, sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.direction = "rtl";
            const rawLab = k === "groups" && (S.doc.recitation_type === "teaching" || (index && index.type === "teaching")) ? (it.rep ? "↺ " : "🎙 ") + it.label : (it.rep ? "↺ " : "") + (k === "words" && !it.rep && flag.has(it.ayah + ":" + it.index) ? "⚑ " : "") + it.label;
            const lab = k === "ayahs" ? ayahName(it.ayah) : rawLab;
            ctx.fillText((cur ? "▸ " : "") + lab, (Math.max(x1, 0) + Math.min(x2, w)) / 2, y + ROW / 2);
            ctx.restore();
            if (cur) { ctx.fillStyle = g; ctx.fillRect(x1 + 4, y + ROW - 8, Math.max(1, bw - 8), 2.5); }
          }
        });
        // cut triangles on ayat and sentences
        if (k !== "words") {
          // moved by hand: filled ▼; chosen: larger, with a line down the row
          ctx.strokeStyle = gold; ctx.fillStyle = gold; ctx.lineWidth = 1.5;
          cutMarks(k).forEach((c) => {
            const x = t2x(c.t); if (x < -8 || x > w + 8) return;
            const on = !S.sel && S.csel && S.csel.k === k && S.csel.j === c.j, a = on ? 8 : 5;
            ctx.beginPath(); ctx.moveTo(x - a, y + 1); ctx.lineTo(x + a, y + 1); ctx.lineTo(x, y + 1 + a * 1.7); ctx.closePath();
            if (c.hand) ctx.fill(); else ctx.stroke();
            if (on) { ctx.fillRect(x - 1, y + 1, 2, ROW - 2); ctx.lineWidth = 3; ctx.stroke(); ctx.lineWidth = 1.5; }
          });
        }
      });
      // high-contrast playhead
      const px = t2x(now);
      if (px >= 0 && px <= w) {
        ctx.fillStyle = bad;
        ctx.fillRect(px - 1, OVER, 2, H() - OVER);
        ctx.beginPath(); ctx.moveTo(px - 6, OVER); ctx.lineTo(px + 6, OVER); ctx.lineTo(px, OVER + 9); ctx.closePath(); ctx.fill();
      }
      ctx.restore();

      // dedicated right-side row-label gutter (never overlaps timeline Arabic text!)
      ctx.fillStyle = subtle;
      ctx.fillRect(w, 0, GUTTER, H());
      ctx.fillStyle = line;
      ctx.fillRect(w, 0, 1, H());
      ctx.fillStyle = mute;
      ctx.font = "bold 11px Segoe UI, Tahoma, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.direction = "rtl";
      ctx.fillText("نظرة عامة", w + GUTTER / 2, (OVER - 4) / 2);
      ctx.fillText("الزمن", w + GUTTER / 2, OVER + AXIS / 2);
      ctx.fillText("الموجة", w + GUTTER / 2, OVER + AXIS + WAVE / 2);
      ROWS.forEach(([k], r) => {
        const y = rowY(r), act = k === S.active;
        ctx.fillStyle = act ? soft : subtle;
        ctx.fillRect(w + 1, y, GUTTER - 1, ROW);
        ctx.strokeStyle = line; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(w, y + 0.5); ctx.lineTo(fullW, y + 0.5); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(w, y + ROW - 0.5); ctx.lineTo(fullW, y + ROW - 0.5); ctx.stroke();
        if (act) { ctx.fillStyle = g; ctx.fillRect(fullW - 4, y + 4, 4, ROW - 8); }
        ctx.fillStyle = act ? g : ink;
        ctx.font = (act ? "bold " : "600 ") + "12.5px Segoe UI, Tahoma, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.direction = "rtl";
        ctx.fillText((act ? "● " : "") + name + " (" + AR(r + 1) + ")", w + GUTTER / 2, y + ROW / 2);
      });

      time.textContent = clock(now) + " / " + clock(S.dur);
    }

    // where the pointer is
    function hit(x, y) {
      const w = plotW();
      if (x >= w) {
        const r = Math.floor((y - rowY(0)) / ROW);
        if (y >= rowY(0) && r >= 0 && r <= 2) return { zone: "gutter", k: ROWS[r][0] };
        return { zone: "none" };
      }
      if (y < OVER) return { zone: "over" };
      const r = Math.floor((y - rowY(0)) / ROW);
      if (y < rowY(0) || r > 2) {
        if (y >= OVER + AXIS) { let gi = -1, bd = 16; repMarks().forEach(([g, i]) => { const d = Math.abs(t2x(g.start) - x); if (d <= bd) { bd = d; gi = i; } }); if (gi >= 0) return { zone: "rep", gi }; }
        return { zone: "wave" };
      }
      const k = ROWS[r][0], list = items(k); let best = null;
      if (k !== "words" && y - rowY(r) <= 16) { let c = null; cutMarks(k).forEach((m) => { const d = Math.abs(t2x(m.t) - x); if (d <= 8 && (!c || d < c.d)) c = Object.assign({ d }, m); }); if (c) return { zone: "cut", k, cut: c }; }
      list.forEach((it, i) => ["start", "end"].forEach((e) => { const d = Math.abs(t2x(it[e]) - x); if (d <= HIT && (!best || d < best.d)) best = { d, i, e }; }));
      const t = x2t(x), inside = list.findIndex((it) => t >= it.start && t < it.end);
      return { zone: "row", k, edge: best, inside };
    }
    /* A mark that is the same moment in another row moves with it: the start of an ayah's (or a sentence's) first word is the
       start of the sentence and of the ayah, and the end of its last word their end. Each mark keeps its own limits; the
       move goes as far as all of them allow. */
    /* Apart (Ahmad, 10 Dec: «أداة تمكنني من فك الارتباط مؤقتا»: the model gave the stop between two ayat to the first word of
       the next, and the end of one word and the start of the next moved as one): a mark that two items of a row share moves
       one side only, the other staying where it is, so a silence can be opened between them; which side, from where the mark
       goes: later, the start of the item after; earlier, the end of the item before. The marks of the other rows at the same
       moment still move with it (the first word's start with its ayah's and its sentence's). Brought back to its
       neighbour, the mark is shared again. On while the ✂ button is pressed, or the Alt key held when dragging. */
    function side(k, i, e, t) {
      const L = items(k), it = L[i];
      if (e === "end" && t > it.end && L[i + 1] && Math.abs(L[i + 1].start - it.end) < 0.0015) return { i: i + 1, e: "start" };
      if (e === "start" && t < it.start && L[i - 1] && Math.abs(L[i - 1].end - it.start) < 0.0015) return { i: i - 1, e: "end" };
      return { i, e };
    }
    function edgeMove(k, i, e, t, apart) {
      if (apart === undefined) apart = S.apart;
      if (apart) ({ i, e } = side(k, i, e, t));
      const at = items(k)[i][e], marks = [];
      ROWS.forEach(([r]) => items(r).forEach((it, j) => { if (Math.abs(it[e] - at) < 0.0015) marks.push([r, j]); }));
      let lo = -Infinity, hi = Infinity; marks.forEach(([r, j]) => { const b = bounds(r, j, e, apart); lo = Math.max(lo, b[0]); hi = Math.min(hi, b[1]); });
      if (lo > hi) { lo = hi = at; }
      t = Math.max(lo, Math.min(hi, t)); marks.forEach(([r, j]) => edgeMove1(r, j, e, t, apart));
      return { i, e };
    }
    function bounds(k, i, e, apart) {   // how far one mark may go in its own row
      const L = items(k), it = L[i];
      if (e === "start") { const p = L[i - 1], linked = !apart && p && Math.abs(p.end - it.start) < 0.0015; return [linked ? p.start + MIN : p ? p.end : 0, it.end - MIN]; }
      const n = L[i + 1], linked = !apart && n && Math.abs(n.start - it.end) < 0.0015; return [it.start + MIN, linked ? n.end - MIN : n ? n.start : S.dur];
    }
    function edgeMove1(k, i, e, t, apart) {   // move one mark of one row, with the item it touches in that row (unless apart), never past its neighbours
      const L = items(k), it = L[i];
      if (e === "start") {
        const p = L[i - 1], linked = !apart && p && Math.abs(p.end - it.start) < 0.0015;
        const lo = linked ? p.start + MIN : p ? p.end : 0, hi = it.end - MIN;
        t = Math.max(lo, Math.min(hi, t)); it.start = t; if (linked) p.end = t;
      } else {
        const n = L[i + 1], linked = !apart && n && Math.abs(n.start - it.end) < 0.0015;
        const lo = it.start + MIN, hi = linked ? n.end - MIN : n ? n.start : S.dur;
        t = Math.max(lo, Math.min(hi, t)); it.end = t; if (linked) n.start = t;
      }
    }
    canvas.addEventListener("mousemove", (ev) => {
      const r = canvas.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
      if (S.drag) {
        if (S.drag.zone === "over") { S.manualNavUntil = performance.now() + 2500; S.t0 = (Math.max(0, Math.min(plotW(), x)) / plotW()) * S.dur - plotW() / S.pps / 2; draw(); return; }
        if (S.drag.zone === "rep") { if (Math.abs(x - S.drag.x) > 2) S.drag.moved = true; S.drag.repT = x2t(x); draw(); return; }
        if (S.drag.zone === "cut") {
          if (!S.drag.moved && Math.abs(x - S.drag.x) < 3) return;
          const c = S.drag.cut; if (c.hi - c.lo < 0.01) { status.textContent = "✗ لا سكتة هنا تتحرك فيها علامة القص: الحدّان متلاصقان. افصلهما أولًا (✂ الفصل)"; return; }
          if (!S.drag.moved) push(); S.drag.moved = true; setCut(c, x2t(x)); S.sel = null; S.csel = { k: S.drag.k, j: c.j }; mark(false); draw(); return;
        }
        if (S.drag.edge) {
          if (S.drag.apart && !S.drag.sided) { if (Math.abs(x - S.drag.x) < 2) return; S.drag.edge = Object.assign({}, S.drag.edge, side(S.drag.k, S.drag.edge.i, S.drag.edge.e, x2t(x))); S.drag.sided = true; }
          if (!S.drag.moved) push(); S.drag.moved = true; edgeMove(S.drag.k, S.drag.edge.i, S.drag.edge.e, x2t(x), S.drag.apart); mark(false); draw();
        }
        else if (Math.abs(x - S.drag.x) > 3) { S.drag.moved = true; S.manualNavUntil = performance.now() + 2500; S.t0 = S.drag.t0 - (x - S.drag.x) / S.pps; draw(); }
        return;
      }
      if (y >= OVER && x < plotW()) S.point = { t: x2t(x), when: performance.now() };
      const h = hit(x, y); canvas.style.cursor = h.zone === "gutter" ? "pointer" : h.zone === "rep" || h.zone === "cut" ? "ew-resize" : h.zone === "row" && h.edge ? "col-resize" : h.zone === "row" ? "pointer" : h.zone === "over" ? "pointer" : "text";
    });
    canvas.addEventListener("mousedown", (ev) => {
      const r = canvas.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top, h = hit(x, y);
      if (h.zone === "none") return;
      S.drag = Object.assign({ x, t0: S.t0, moved: false, apart: S.apart || ev.altKey }, h);
      if (h.zone === "over") { S.manualNavUntil = performance.now() + 2500; S.t0 = (Math.max(0, Math.min(plotW(), x)) / plotW()) * S.dur - plotW() / S.pps / 2; draw(); }
      canvas.focus(); ev.preventDefault();
    });
    const onUp = (ev) => {
      const d = S.drag; S.drag = null; if (!d) return;
      const r = canvas.getBoundingClientRect(), x = ev.clientX - r.left;
      if (d.zone === "gutter") { setActive(d.k); return; }
      if (d.zone === "rep") { if (d.moved) repeatMove(d.gi, d.repT); else { S.sel = { k: "groups", i: d.gi }; setActive("groups"); paintDetail(); seek(Math.max(0, items("groups")[d.gi].start - 1)); } return; }
      if (d.zone === "cut") { S.sel = null; S.dsel = null; S.csel = { k: d.k, j: d.cut.j }; setActive(d.k); paintDetail(); if (!d.moved) seek(d.cut.t); else status.textContent = "● نُقلت علامة القص إلى " + cutsNow(d.k, d.cut.j).toFixed(2) + " ث، لم تُحفظ بعد"; return; }
      if (d.moved) { if (d.edge) { paintList(false); S.sel = { k: d.k, i: d.edge.i }; setActive(d.k); paintDetail(); } return; }
      if (d.zone === "wave") { const t = x2t(x), di = (S.doc.doubts || []).findIndex((q) => t >= q.quiet[0] - 0.05 && t <= q.quiet[1] + 0.05); S.dsel = di >= 0 ? di : null; if (di >= 0) S.sel = null; seek(t); paintDetail(); }
      else if (d.zone === "row") { S.dsel = null; S.csel = null; setActive(d.k); if (d.inside >= 0) { S.sel = { k: d.k, i: d.inside }; paintDetail(); playItem(); } else seek(x2t(x)); }
    };
    window.addEventListener("mouseup", onUp);
    canvas.addEventListener("wheel", (ev) => {
      ev.preventDefault(); S.manualNavUntil = performance.now() + 2500; const r = canvas.getBoundingClientRect(), x = ev.clientX - r.left;
      if (!ev.shiftKey && Math.abs(ev.deltaY) >= Math.abs(ev.deltaX)) zoom(ev.deltaY < 0 ? 1.25 : 0.8, audio.paused ? x2t(x) : audio.currentTime); else { S.t0 += ((ev.deltaX || ev.deltaY) / S.pps) * 0.8; draw(); }
    }, { passive: false });

    function fitAll() { S.pps = plotW() / Math.max(1, S.dur); S.t0 = 0; draw(); }
    function anchor() { if (!audio.paused) return audio.currentTime; const p = S.point, v = plotW() / S.pps; if (p && p.when > (S.seekWhen || 0) && p.t >= S.t0 && p.t <= S.t0 + v) return p.t; const t = audio.currentTime; return t >= S.t0 && t <= S.t0 + v ? t : S.t0 + v / 2; }
    function zoom(f, at) { const c = at == null ? anchor() : at, x = t2x(c); S.pps = Math.max(plotW() / Math.max(1, S.dur), Math.min(2000, S.pps * f)); S.t0 = c - x / S.pps; draw(); }
    function seek(t) { S.seekWhen = performance.now(); audio.currentTime = Math.max(0, Math.min(S.dur, t)); S.stopAt = null; show(audio.currentTime); draw(); }
    function show(t) { const span = plotW() / S.pps; if (t < S.t0 || t > S.t0 + span) S.t0 = t - span * 0.2; }
    function toggle() { if (audio.paused) { S.stopAt = null; audio.play(); } else audio.pause(); }
    function playItem() { playRange(S.sel && items(S.sel.k)[S.sel.i]); }
    function playRange(it) { if (!it) return; audio.currentTime = it.start; S.stopAt = it.end; S.segStart = it.start; show(it.start); audio.play(); draw(); }
    function setActive(k) { S.active = k; rowBtns.forEach(([kk, b]) => { b.setAttribute("aria-checked", kk === k); b.textContent = (kk === k ? "● " : "") + ROWS.find((x) => x[0] === kk)[1]; }); draw(); }
    function step(dir) {
      const L = items(S.active), t = audio.currentTime; let i;
      if (S.sel && S.sel.k === S.active) i = S.sel.i + dir; else { i = L.findIndex((it) => it.end > t); if (dir < 0) i -= 1; }
      i = Math.max(0, Math.min(L.length - 1, i)); S.sel = { k: S.active, i }; paintDetail(); playItem();
    }
    function stepAyah(dir) {
      const L = items("ayahs"), t = audio.currentTime; if (!L.length) return; let i;
      if (S.sel && S.sel.k === "ayahs") i = S.sel.i + dir; else { i = L.findIndex((it) => it.end > t + 0.01); if (i < 0) i = L.length - 1; if (dir < 0) i -= 1; else if (L[i] && L[i].start <= t) i += 1; }
      i = Math.max(0, Math.min(L.length - 1, i)); S.sel = { k: "ayahs", i }; paintDetail(); seek(L[i].start); paintList();
    }
    function moveNearest() {
      const L = items(S.active), t = audio.currentTime; let best = null;
      L.forEach((it, i) => ["start", "end"].forEach((e) => { const d = Math.abs(it[e] - t); if (!best || d < best.d) best = { d, i, e }; }));
      if (!best) return; push(); const m = edgeMove(S.active, best.i, best.e, t); S.sel = { k: S.active, i: m.i }; mark(); paintDetail();
    }
    function setEdge(e) { if (!S.sel) return; push(); edgeMove(S.sel.k, S.sel.i, e, audio.currentTime); mark(); paintDetail(); }
    function splitGroup() {
      const L = items("groups"), t = audio.currentTime, i = L.findIndex((g) => t > g.start + MIN && t < g.end - MIN); if (i < 0) return;
      push(); const g = L[i], b = Object.assign({}, g, { start: t, label: "…" }); g.end = t; L.splice(i + 1, 0, b); relabel(); S.sel = { k: "groups", i }; setActive("groups"); mark(); paintDetail();
    }
    function mergeGroup() {
      const L = items("groups"); if (!S.sel || S.sel.k !== "groups" || S.sel.i >= L.length - 1) return;
      push(); const a = L[S.sel.i], b = L[S.sel.i + 1]; a.end = b.end; L.splice(S.sel.i + 1, 1); relabel(); mark(); paintDetail();
    }
    function relabel() {   // a sentence's label: the words inside it
      const ws = items("words"); items("groups").forEach((g) => { const in_ = ws.filter((w) => (w.start + w.end) / 2 >= g.start && (w.start + w.end) / 2 < g.end); if (in_.length) { g.label = in_.map((w) => w.label).join(" "); g.ayahs = [...new Set(in_.map((w) => w.ayah))].filter((a) => a > 0); } });
    }
    // withDoc: the file itself changes too (a going back added: words that were not in it), so it is kept for undo as well
    function push(withDoc) { S.undo.push({ T: JSON.stringify(S.T), doc: withDoc ? S.doc : null }); if (S.undo.length > 200) S.undo.shift(); }
    function undo() { const x = S.undo.pop(); if (!x) return; S.T = JSON.parse(x.T); if (x.doc) S.doc = x.doc; S.sel = null; S.dsel = null; mark(); paintDetail(); }

    /* A going back the model did not follow (Ahmad, at-Tawba 4): the reviewer says where the reading began again (the
       playhead, or the end of the silence of a place to listen to) and to which word it went back, or lets the tool choose
       (o.repeat, findRepeat in index.html: the timing head on that stretch); the words read again are added (↺), the word
       whose time held them ends where its silence begins, and a sentence begins with the going back. Undo takes it away. */
    function quietBefore(a, t0) { const q = S.sil && S.sil.longest(a, t0 + 0.05); return q && q[1] >= t0 - 0.15 ? q[0] : t0; }
    function repeatAsk(xi, t0) {
      const W_ = items("words"), close = () => btn("إلغاء", "", () => { rpBox.hidden = true; });
      // the word chosen, or the one the cursor is in, or the one before the gap the cursor is in (an edge split apart: the
      // going back after a silence the reviewer opened, Ahmad, al-Isra 70)
      const ct = audio.currentTime, inGap = (i) => W_[i].end <= ct && (!W_[i + 1] || W_[i + 1].start > ct);
      if (xi == null) xi = S.sel && S.sel.k === "words" ? S.sel.i : W_.findIndex((w) => ct >= w.start && ct < w.end);
      if (xi == null || xi < 0) xi = W_.findIndex((_, i) => inGap(i));
      const X = W_[xi]; rpBox.innerHTML = ""; rpBox.hidden = false;
      if (!X) { rpBox.append(el("p", {}, "اختر في صف الكلمات الكلمة التي فيها الإعادة، أو ضع المؤشر داخلها، ثم اضغط «↺ أضف إعادة»."), close()); return; }
      if (t0 == null) { const d = (S.doc.doubts || []).find((q) => q.ayah_number === X.ayah && q.word_index === X.index && Math.abs(q.start - X.start) < 0.05); t0 = d ? d.quiet[1] : audio.currentTime; }
      // where the going back begins: inside the word's time, or in the gap after it, up to the next word
      const N = W_[xi + 1], upTo = N && N.start > X.end ? N.start : X.end - 0.1;
      if (!(t0 > X.start + 0.1 && t0 < upTo)) { rpBox.append(el("p", { role: "alert" }, "⚠ المؤشر الآن عند " + clock(t0) + "، خارج «" + X.label + "» (" + clock(X.start) + " – " + clock(upTo) + "). ضع المؤشر داخلها، أو في الفراغ بعدها، حيث بدأ القارئ يعيد (بعد السكتة)، ثم اضغط «↺ أضف إعادة»."), close()); return; }
      if (!o.repeat) { rpBox.append(el("p", {}, "حساب الإعادة يحتاج النموذج، وهو غير متاح هنا."), close()); return; }
      // the words read before it, in order: the reading may have gone back to any of the last 15, or to this word itself
      const fx = (w) => Munajjam.fixedWord(S.doc.surah_number, w.ayah, w.index);
      if (fx(X)) { rpBox.append(el("p", {}, "«" + X.label + "» من البسملة أو الحروف في أول السورة، وهذه لا إعادة فيها."), close()); return; }
      const tx = (w) => w.ayah * 10000 + w.index;   // X read again: the words before it in the mushaf (findRepeat in index.html)
      const before = W_.filter((w) => !w.rep && !fx(w) && w.start < X.start && (!X.rep || tx(w) < tx(X))).slice(-15).concat([X]);
      const row = el("div", { class: "ed-rp-words" });
      row.append(el("button", { class: "main", title: "يختار البرنامج كلمة الرجوع من الصوت", onclick: () => repeatDo(X, null, t0) }, "✦ اختر آليًا"));
      before.forEach((w) => row.append(btn("«" + w.label + "»" + (w.ayah !== X.ayah ? " (آية " + AR(w.ayah) + ")" : ""), "يعيد من هذه الكلمة", () => repeatDo(X, w, t0))));
      rpBox.append(el("p", {}, el("strong", {}, "↺ إعادة: "), "بدأ القارئ يعيد عند " + clock(t0) + (t0 >= X.end ? " بعد «" : " داخل «") + X.label + "» (آية " + AR(X.ayah) + "). إلى أي كلمة رجع؟"), row,
        el("p", { class: "hint" }, "تُحسب أزمنة الكلمات المعادة من الصوت بالنموذج، وتبدأ عندها جملة جديدة عليها ↺، وعلى الموجة علامة ↺ تسحبها إن لم تكن في مكانها. «↶ تراجع» يزيلها."), close());
      rpBox.scrollIntoView({ block: "nearest" });
    }
    async function repeatDo(X, restart, t0) {
      rpBox.innerHTML = ""; const msg = el("p", { role: "status" }, "جارٍ حساب أزمنة الإعادة من الصوت…"); rpBox.append(msg);
      try {
        relabel();
        let qs = quietBefore(X.start, t0);
        // a word read again with no silence in it before the place chosen: the going back is already there and begins where
        // the word does; the reviewer asks which word it went back to. Its words are found from there, and they take the
        // word's place (Munajjam.repeatWords). Badr al-Turki, al-Baqara 266 (Ahmad): «الْأَنْهَارُ» read again held
        // «تَجْرِي مِن تَحْتِهَا الْأَنْهَارُ», and was kept at the start over «تَجْرِي» with its own name.
        const redo = X.rep && qs >= t0 - 1e-6;
        if (redo) { t0 = X.start; qs = X.start; }
        const base = Munajjam.fromTiers(S.doc, S.T, S.dur, S.sil), x = { ayah_number: X.ayah, word_index: X.index, start: X.start, end: X.end };
        const f = await o.repeat(base, x, t0, qs, restart ? { ayah_number: restart.ayah, word_index: restart.index } : null);
        if (!f) throw new Error("لم يجد النموذج هذه الكلمات في هذا المقطع" + (restart ? " (ربما الكلمة التي بعدها مُعادة: اختر كلمة أقدم أو «اختر آليًا»)" : ""));
        push(true);
        S.doc = Munajjam.repeatWords(base, x, f.seq, f.times, qs, { next: f.next, by: "hand", sil: S.sil, replace: f.replace });
        const G0 = S.T.groups; S.T = Munajjam.toTiers(S.doc); S.T.groups = G0;   // the sentences as the reviewer has them, split below
        const XW = items("words").find((w) => w.ayah === X.ayah && w.index === X.index && !w.rep && Math.abs(w.start - X.start) < 0.05);
        // the going back begins where its first word now does: where the voice came back (repeatWords, opt.sil)
        const RW = items("words").find((w) => w.rep && w.ayah === f.seq[0].ayah_number && w.index === f.seq[0].word_index && Math.abs(w.end - f.times[0][1]) < 0.002);
        const G = items("groups"), gi = G.findIndex((g) => X.start >= g.start - 1e-6 && X.start < g.end);
        let ni = -1;
        if (redo || f.replace) {   // the sentence of the going back stays, begun where its first word now begins, gone back to
          // it; the sentence before ends where the silence begins (al-Baqara 261: the end of «سَنَابِلَ» was in the going back)
          const k = G.findIndex((g) => X.start >= g.start - 0.06 && X.start < g.end);
          if (k >= 0) {
            Object.assign(G[k], { start: RW ? RW.start : f.times[0][0], rep: true, at: f.seq[0] }); ni = k;
            if (k > 0 && G[k - 1].end >= X.start - 0.15 && G[k - 1].end < qs) G[k - 1].end = qs;
          }
        } else if (gi >= 0 && XW) { const g = G[gi], b = Object.assign({}, g, { start: RW ? RW.start : f.times[0][0], rep: true, at: f.seq[0] }); g.end = XW.end; G.splice(gi + 1, 0, b); ni = gi + 1; }
        // a going back the model caught late, right after these words: one going back with them (at-Tawba 94)
        const lastEnd = f.times[f.times.length - 1][1], nb = ni >= 0 && G[ni + 1];
        if (nb && nb.rep && nb.start >= lastEnd - 0.05 && nb.start - lastEnd < 0.3) { G[ni].end = nb.end; G.splice(ni + 1, 1); }
        relabel(); S.sel = ni >= 0 ? { k: "groups", i: ni } : null; if (ni >= 0) setActive("groups");
        const n = f.seq.length;
        mark(); paintDetail(); dlgCount(); rpBox.hidden = true; status.textContent = "● أُضيفت إعادة من «" + f.seq[0].word + "»: " + (n === 1 ? "كلمة واحدة" : n === 2 ? "كلمتان" : AR(n) + (n <= 10 ? " كلمات" : " كلمة")) + "، لم تُحفظ بعد"; seek(Math.max(0, qs - 1));
      } catch (e) { msg.textContent = "✗ لم تُحسب الإعادة: " + (e.message || e); rpBox.append(btn("إغلاق", "", () => { rpBox.hidden = true; })); }
    }
    /* The ↺ mark of a going back, dragged on the wave to where the reading truly began again (Ahmad, 10 Dec): the words read
       again at its start (the sentence's first ones marked ↺) are timed again from the sound between the new place and the
       end of the last of them, with the same words (o.align); the word before ends where its silence begins. */
    function repMarks() { return items("groups").map((g, i) => [g, i]).filter(([g]) => g.rep); }
    async function repeatMove(gi, t) {
      const G = items("groups"), g = G[gi], W_ = items("words");
      let fi = W_.findIndex((w) => w.rep && w.start >= g.start - 0.06 && w.start < g.end);
      if (fi < 0 || !o.align) { draw(); return; }
      const run = []; for (let k = fi; k < W_.length && W_[k].rep && W_[k].start < g.end; k++) run.push(W_[k]);
      const prev = W_[fi - 1], end = run[run.length - 1].end;
      t = Math.max(prev ? prev.start + 0.1 : 0, Math.min(end - 0.1 * run.length, t));
      status.textContent = "جارٍ حساب أزمنة الإعادة من موضعها الجديد…";
      try {
        const times = await o.align(run.map((w) => ({ ayah_number: w.ayah, word_index: w.index, word: w.label })), t, end);
        if (times.some((x) => !x || x[1] <= x[0])) throw new Error("لم يجد النموذج كل الكلمات المعادة بعد هذا الموضع");
        push(true);
        run.forEach((w, j) => { w.start = times[j][0]; w.end = j === run.length - 1 ? end : times[j][1]; });
        if (prev) prev.end = Math.max(prev.start + MIN, quietBefore(prev.start, t));
        g.start = run[0].start;
        const pg = G[gi - 1];   // the sentence before ends with the word before (which the move may have made longer or shorter)
        if (pg && prev && prev.start >= pg.start - 1e-6 && prev.start < pg.end + 0.06) pg.end = Math.min(prev.end, g.start);
        if (pg && pg.end > g.start) pg.end = g.start;
        relabel(); mark(); paintDetail(); status.textContent = "● نُقلت بداية الإعادة إلى " + clock(g.start) + "، لم تُحفظ بعد";
      } catch (e) { status.textContent = "✗ لم تُنقل الإعادة: " + (e.message || e); draw(); }
    }
    /* 🗑 (Ahmad, 11 Dec: «زر حذف إذا وجدت كلمة غير مقروءة أحذفها، علامة إعادة ملهاش داعي أحذفها، جملة مثل هذه أحذفها»): what
       is selected goes: a word (dropSel), a sentence (dropGroup), or a place to listen to chosen on the wave (no going back
       there: Munajjam.noGoingBack, as the tool records it). The ayat are not taken away. Undo brings any of them back. */
    function remove() {
      if (!S.sel && S.csel) return dropCut();
      if (!S.sel && S.dsel != null) {
        const d = (S.doc.doubts || [])[S.dsel]; if (!d) return;
        push(true); S.doc = Munajjam.noGoingBack(S.doc, d); S.dsel = null; mark(); paintDetail(); dlgCount();
        status.textContent = "● أُزيل موضع السماع في «" + d.word + "»: لا رجوع فيه، لم يُحفظ بعد"; return;
      }
      if (!S.sel) { status.textContent = "اختر ما تحذفه: كلمة أو جملة أو علامة ↺، أو موضع «⏸ للسماع» على الموجة، ثم اضغط «🗑 احذف»"; return; }
      if (S.sel.k === "words") return dropSel();
      if (S.sel.k === "groups") return dropGroup();
      status.textContent = "الآيات لا تُحذف: اسحب حدودها";
    }
    /* A cut chosen (Ahmad, 21 Dec: «أريد أن تكون علامة القص يمكن الإمساك بها وتحريكها أو حتى حذفها بمجرد اختيارها بالماوس»):
       between two sentences, taken away the two are one (no cut there); between two ayat there is always a cut, and one
       moved by hand goes back to where the tool puts it. */
    function dropCut() {
      const { k, j } = S.csel, c = cutMarks(k).find((m) => m.j === j); if (!c) { S.csel = null; return; }
      const G = items("groups");
      if (k === "groups" && c.e === "start" && c.i > 0) {
        push(); G[c.i - 1].end = G[c.i].end; G.splice(c.i, 1); relabel(); S.csel = null; S.sel = { k: "groups", i: c.i - 1 }; mark(); paintDetail();
        status.textContent = "● حُذفت علامة القص فضُمّت الجملتان، لم تُحفظ بعد"; return;
      }
      if (c.hand) { push(); setCut(c, null); mark(); paintDetail(); status.textContent = "● عادت علامة القص إلى منتصف السكتة كما يحسبها البرنامج، لم تُحفظ بعد"; return; }
      status.textContent = k === "ayahs" ? "✗ بين آيتين لا بد من قصّ: اسحب العلامة إلى حيث تريده" : "✗ هذه أول علامة أو آخرها: اسحبها إلى حيث تريده";
    }
    function dropGroup() {
      const G = items("groups"), i = S.sel.i, g = G[i]; if (!g) return;
      const inG = (x) => items("words").filter((w) => (w.start + w.end) / 2 >= x.start && (w.start + w.end) / 2 < x.end);
      const ws = inG(g);
      if (!ws.length) { push(); G.splice(i, 1); relabel(); S.sel = null; mark(); paintDetail(); status.textContent = "● حُذفت الجملة الفارغة، لم تُحفظ بعد"; return; }
      if (g.rep) {   // the going back taken away: the words read again at its start; the sentence stays, from its next word
        const run = []; for (const w of ws) { if (w.rep) run.push(w); else break; }
        relabel();
        let doc = Munajjam.fromTiers(S.doc, S.T, S.dur, S.sil);
        for (const w of run) { const r = Munajjam.dropWord(doc, { ayah_number: w.ayah, word_index: w.index, start: w.start }); if (!r.doc) { status.textContent = "✗ لم تُحذف الإعادة: " + r.why; return; } doc = r.doc; }
        push(true); S.doc = doc;
        const G0 = S.T.groups; S.T = Munajjam.toTiers(S.doc); g.rep = false; g.at = null;
        const left = inG(g); if (left.length) g.start = left[0].start; else G0.splice(G0.indexOf(g), 1);
        S.T.groups = G0; relabel(); S.sel = null; mark(); paintDetail(); dlgCount();
        status.textContent = "● حُذفت الإعادة" + (run.length ? " («" + run.map((w) => w.label).join(" ") + "»)" : "") + "، لم تُحفظ بعد"; return;
      }
      if (!i) { status.textContent = "✗ لا جملة قبلها تُضم إليها"; return; }
      push(); G[i - 1].end = g.end; G.splice(i, 1); relabel(); S.sel = { k: "groups", i: i - 1 }; mark(); paintDetail();
      status.textContent = "● ضُمّت الجملة إلى التي قبلها، لم تُحفظ بعد";
    }
    /* A reading of a word the reciter did not say there (Ahmad, az-Zumar 50: «مَّا» given a reading before the stop on «عَنْهُم»):
       taken away (Munajjam.dropWord); the sentences stay as the reviewer has them. Undo brings it back. */
    function dropSel() {
      const W_ = items("words"), ct = audio.currentTime;
      const X = S.sel && S.sel.k === "words" ? W_[S.sel.i] : W_.find((w) => ct >= w.start && ct < w.end);
      if (!X) { status.textContent = "اختر في صف الكلمات الكلمة التي لم تُقرأ هنا، ثم اضغط «✕ لم تُقرأ هنا»"; return; }
      if (X.ayah <= 0) { status.textContent = "✗ «" + X.label + "» من الاستعاذة أو البسملة، ولا تُحذف"; return; }
      relabel();
      const r = Munajjam.dropWord(Munajjam.fromTiers(S.doc, S.T, S.dur, S.sil), { ayah_number: X.ayah, word_index: X.index, start: X.start });
      if (!r.doc) { status.textContent = "✗ لم تُحذف: " + r.why; return; }
      push(true); S.doc = r.doc;
      const G0 = S.T.groups; S.T = Munajjam.toTiers(S.doc);
      // a sentence of that word alone goes with it (the others stay as the reviewer has them)
      S.T.groups = G0.filter((g) => S.T.words.some((w) => (w.start + w.end) / 2 >= g.start && (w.start + w.end) / 2 < g.end) || !(g.start >= X.start - 0.0015 && g.end <= X.end + 0.0015));
      relabel(); S.sel = null; mark(); paintDetail(); status.textContent = "● حُذفت «" + X.label + "» من هذا الموضع (آية " + AR(X.ayah) + ")، لم تُحفظ بعد";
    }
    const saves = createSaveState();
    function mark(redraw = true) {
      saves.changed();
      S.dirty = true;
      saveBtn.classList.add("dirty");
      status.textContent = "● تعديلات لم تُحفظ";
      if (redraw) { draw(); paintList(); }
    }
    function snapshot() {
      if (!S.dirty) return S.doc;
      relabel();
      const doc = Munajjam.fromTiers(S.doc, S.T, S.dur, S.sil);
      doc.hand_spans = Munajjam.handSpans(S.origDoc, doc);
      return doc;
    }
    async function save() {
      if (S.drag || saves.writing || !alive) return;
      saveBtn.disabled = true;
      status.textContent = "جارٍ الحفظ…";
      try {
        const d = snapshot();
        const current = await saves.write(() => o.save(d));
        if (!alive || !current) return;
        S.doc = d;
        S.T.groups = Munajjam.toTiers(d).groups;
        draw();
        paintList(false);
        S.dirty = false;
        saveBtn.classList.remove("dirty");
        status.textContent = "✓ حُفظ";
      } catch (error) {
        status.textContent = "✗ لم يكتمل الحفظ: " + error.message;
      } finally {
        saveBtn.disabled = false;
      }
    }

    function paintDetail() {
      detail.innerHTML = "";
      const dq = !S.sel && S.dsel != null && (S.doc.doubts || [])[S.dsel];
      if (dq) { detail.append(el("strong", {}, "⏸ موضع للسماع: سكتة داخل «" + dq.word + "» (آية " + AR(dq.ayah_number) + ")"), el("span", { class: "hint" }, " إن لم يكن فيه رجوع فاضغط «🗑 احذف»، وإن كان فيه رجوع فاضغط «↺ أضف إعادة».")); return; }
      const cm = !S.sel && S.csel && cutMarks(S.csel.k).find((m) => m.j === S.csel.j);
      if (cm) { detail.append(el("strong", {}, (cm.hand ? "▼" : "▽") + " علامة القص في صف " + (S.csel.k === "ayahs" ? "الآيات" : "الجمل") + " عند " + cm.t.toFixed(2) + " ث" + (cm.hand ? " (نقلتها بيدك)" : "")), el("span", { class: "hint" }, " اسحبها بين " + cm.lo.toFixed(2) + " و" + cm.hi.toFixed(2) + " ث (السكتة بين الصوتين). " + (S.csel.k === "groups" && cm.e === "start" && cm.i > 0 ? "«🗑 احذف» أو Delete يضمّ الجملتين فلا قصّ بينهما." : cm.hand ? "«🗑 احذف» أو Delete يعيدها إلى منتصف السكتة." : ""))); return; }
      if (!S.sel) { detail.append(el("span", { class: "hint" }, "اضغط على آية أو جملة أو كلمة لتسمعها وتعدّل حدودها. اسحب العلامة في صفها، أو اضبطها بالأرقام هنا. المثلث المفرّغ ▽ أعلى صفّي الآيات والجمل موضع القص، يُحسب من الأزمنة الحقيقية ونوع التلاوة (" + (S.doc.recording === "reverb" ? "فيها صدى: قبل بدء الصوت" : "خام: منتصف السكتة") + ")، وتسحبه بالماوس داخل السكتة فيصير ▼.")); return; }
      const it = items(S.sel.k)[S.sel.i]; if (!it) return;
      const name = ROWS.find((r) => r[0] === S.sel.k)[1], lab = S.sel.k === "ayahs" ? ayahName(it.ayah) : (it.rep ? "↺ إعادة: " : "") + it.label + (it.at && it.rep ? " (رجع إلى آية " + AR(it.at.ayah_number) + "، الكلمة " + AR(it.at.word_index) + ")" : "");
      const num = (e) => { const inp = el("input", { type: "number", step: "0.01", value: it[e].toFixed(3), "aria-label": e === "start" ? "البداية بالثواني" : "النهاية بالثواني" }); inp.onchange = () => { push(); edgeMove(S.sel.k, S.sel.i, e, +inp.value); mark(); paintDetail(); }; return inp; };
      detail.append(el("strong", {}, name + ": " + lab), el("label", {}, "البداية ", num("start")), el("label", {}, "النهاية ", num("end")),
        el("span", { class: "hint" }, "المدة " + (it.end - it.start).toFixed(2) + " ث" + cutText()),
        S.sel.k === "words" && !it.rep && flag.has(it.ayah + ":" + it.index) ? el("span", { class: "ed-flag" }, rvText(flag.get(it.ayah + ":" + it.index))) : "",
        btn("▶ استمع", "", () => playItem()), btn("السابق ◂", "←", () => { setActive(S.sel.k); step(-1); }), btn("▸ التالي", "→", () => { setActive(S.sel.k); step(1); }));
    }
    function cutsFor(k) {   // as the saved file will have them: the sentences after the basmala, as its cuts are made
      const bas = k === "groups" ? items("ayahs").filter((a) => a.ayah <= 0).map((a) => ({ start: a.start, end: a.end })) : [];
      const cs = Munajjam.cutSeq(bas.concat(items(k).map((it) => ({ start: it.start, end: it.end }))), S.dur, S.doc.recording === "reverb" ? "reverb" : "dry", S.doc.cut_lead == null ? 0.2 : S.doc.cut_lead, S.sil, S.T.cuts);
      return cs.slice(bas.length);
    }
    /* the cut marks of a row: j (the mark's place: the start of item i, or the end of the last), t, the gap lo-hi it may move
       in (from the end of the sound before it to the start of the sound after), and whether the reviewer moved it */
    function cutMarks(k) {
      const L = items(k), cs = cutsFor(k), bas = k === "groups" ? items("ayahs").filter((a) => a.ayah <= 0) : [], out = [];
      L.forEach((it, i) => {
        const p = i ? L[i - 1] : bas[bas.length - 1], lo = p ? p.end : 0, t = cs[i].cut_start;
        out.push({ j: i, i, e: "start", t, lo, hi: it.start });
      });
      const l = L[L.length - 1]; if (l) out.push({ j: L.length, i: L.length - 1, e: "end", t: cs[L.length - 1].cut_end, lo: l.end, hi: S.dur });
      const C = S.T.cuts || []; out.forEach((m) => { m.hand = C.some((x) => Math.abs(x - m.t) < 1e-3 && x >= m.lo - 1e-3 && x <= m.hi + 1e-3); });
      return out;
    }
    function cutsNow(k, j) { const m = cutMarks(k).find((x) => x.j === j); return m ? m.t : 0; }
    // the cut in the gap of mark c at t (null: where the tool puts it); a cut is the same moment in both rows, so a gap that is
    // an ayah's and a sentence's has one cut
    function setCut(c, t) {
      const C = (S.T.cuts || []).filter((x) => !(x >= c.lo - 1e-3 && x <= c.hi + 1e-3));
      if (t != null) C.push(Math.round(Math.max(c.lo, Math.min(c.hi, t)) * 1000) / 1000);
      S.T.cuts = C.sort((a, b) => a - b);
    }
    function cutText() {   // the selected ayah's or sentence's cut times, from the sound times as they are now
      if (!S.sel || S.sel.k === "words") return "";
      const c = cutsFor(S.sel.k)[S.sel.i];
      return c ? " · ▽ القص من " + c.cut_start.toFixed(2) + " إلى " + c.cut_end.toFixed(2) : "";
    }
    let textAyah, textWord;
    function follow_(scroll = S.follow) {
      const t = audio.currentTime, W = items("words"), wi = atTime(W, t), now = W[wi];
      const A = items("ayahs");
      let ai = now ? index.ayahIndex.get(now.ayah) : atTime(A, t);
      if (ai == null || ai < 0) ai = S.sel?.k === "ayahs" ? S.sel.i : (textAyah ?? 0);
      const pos = listK === "ayahs" ? ai : atTime(index[listK], t);
      if (pos !== current) {
        const old = list.children[current], row = list.children[pos];
        if (old) { old.classList.remove("cur"); old.removeAttribute("aria-current"); }
        if (row) {
          row.classList.add("cur"); row.setAttribute("aria-current", "true");
          if (scroll && (row.offsetTop < list.scrollTop || row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight)) {
            const top = Math.max(0, row.offsetTop - list.clientHeight / 3);
            if (typeof list.scrollTo === "function") list.scrollTo({ top, behavior: "smooth" });
            else list.scrollTop = top;
          }
        }
        current = pos;
      }
      if (ai === textAyah && now === textWord) return;
      const a = A[ai];
      if (ai !== textAyah) {
        textBody.replaceChildren();
        const body = el("p", { class: "ed-text-b" });
        for (const w of index.byAyah.get(a?.ayah) || []) {
          const flagged = flag.has(w.ayah + ":" + w.index);
          body.append(el("button", { type: "button", class: "w" + (flagged ? " fl" : ""), "data-word": w.index,
            title: clock(w.start), onclick: () => {
              const target = textWord?.ayah === w.ayah && textWord.index === w.index ? textWord : w;
              S.sel = { k: "words", i: W.indexOf(target) }; setActive("words"); paintDetail(); playItem();
            } }, (flagged ? "⚑" : "") + w.label), " ");
        }
        textBody.append(body);
      }
      textAyah = ai; textWord = now;
      textHead.textContent = a ? ayahName(a.ayah) + (now?.rep ? " · ↺ إعادة" : "") : "الآية الحالية";
      textBody.querySelector(".now")?.classList.remove("now");
      if (now) textBody.querySelector('[data-word="' + now.index + '"]')?.classList.add("now");
    }
    function paintList(scroll = true) {
      index = Munajjam.reviewIndex(S.T, S.doc.surah_number);
      index.ayahIndex = new Map(index.ayahs.map((a, i) => [a.ayah, i]));
      current = -1; textAyah = undefined;
      const k = listK, L = index[k], derived = k !== "ayahs" && k !== "groups";
      listBtns.forEach(([key, name, b]) => {
        const displayName = key === "passes" && index.type === "teaching" ? "المقاطع" : name;
        b.setAttribute("aria-pressed", key === k);
        b.textContent = displayName + " (" + AR(index[key].length) + ")";
        if (key === k) list.setAttribute("aria-label", displayName);
      });
      const recTypeText = ({
        teaching: "🎓 مصحف معلّم (ترديد منتظم · " + AR(index.segmentCount || 0) + " مقطعًا)",
        continuous: "📖 تلاوة متصلة",
        mixed: "🔁 تلاوة مع إعادات"
      })[index.type];
      const acousticText = (S.doc.recording === "reverb" ? "🔊 فيها صدى" : "🎙 صوت خام") + (S.doc.recording_detected === "auto" ? " (تلقائي)" : "");
      typeBadges.replaceChildren(
        el("span", { class: "ed-badge " + (index.type === "teaching" ? "ed-badge-teach" : "") }, recTypeText),
        el("span", { class: "ed-badge" }, acousticText)
      );
      detection.textContent = recTypeText + " · " + acousticText + " · الاستعاذة " + AR(index.istiadha) + " · البسملة " + AR(index.basmala);
      openingStatus.hidden = k !== "opening";
      if (k === "opening") {
        const ist = L.some(a => a.ayah < 0) ? "الاستعاذة موقّتة" : "لا توقيت للاستعاذة";
        const bas = S.doc.surah_number === 1 ? "البسملة هي الآية الأولى" : S.doc.surah_number === 9 ? "التوبة بلا بسملة" :
          L.some(a => a.ayah === 0) ? "البسملة موقّتة" : "لا توقيت للبسملة";
        openingStatus.textContent = ist + " · " + bas;
      }
      const rows = document.createDocumentFragment();
      if (!L.length) rows.append(el("p", { class: "hint" }, k === "repeats" ? "لم تُرصد إعادات. يمكنك إضافتها من الموجة." : "لا توجد مقاطع موقّتة هنا."));
      L.forEach((a, i) => {
        const n = k === "groups" ? AR(i + 1) : k === "opening" && a.ayah === 1 ? "البسملة · ١" : ayahName(a.ayah);
        const ws = derived ? a.words : index.byAyah.get(a.ayah);
        const label = k === "groups" ? ((a.ayahs || []).length ? "﴿" + AR(a.ayahs.join("، ")) + "﴾ " : "") + a.label
          : (ws || []).map(w => w.label).join(" ");
        const repeatLabel = ({ verse: "آية كاملة", part: "جزء من آية", word: "كلمة" })[a.kind];
        const segBadge = k === "passes" && index.type === "teaching"
          ? el("span", { class: "ed-turn " + (a.role === "repeat" ? "is-rep" : "is-sh") }, (a.role === "repeat" ? "🔁 الترديد" : "🎙 الشيخ") + (a.segment ? " · مقطع " + AR(a.segment) : ""))
          : "";
        const b = el("button", { type: "button", class: "ed-ay", title: label, onclick: () => {
          S.dsel = null;
          const group = derived ? index.groups.findIndex(g => g.start === a.start && g.end === a.end) : -1;
          S.sel = !derived ? { k, i } : group >= 0 ? { k: "groups", i: group } : { k: "words", i: a.i };
          setActive(S.sel.k); paintDetail(); playRange(a); follow_(false);
        } }, el("span", { class: "n" }, n), el("span", { class: "tx" }, segBadge, segBadge ? " " : "", (a.rep ? "↺ " + (repeatLabel || "إعادة") + " · " : "") + label),
          el("bdi", { class: "t", dir: "ltr" }, clock(a.start) + " – " + clock(a.end)));
        rows.append(b);
      });
      list.replaceChildren(rows);
      follow_(scroll);
    }
    audio.addEventListener("timeupdate", () => follow_()); audio.addEventListener("seeked", () => follow_());
    function tick() {
      if (!alive || !host.isConnected) return;
      if (!audio.paused) {
        const t = audio.currentTime;
        if (S.stopAt != null && t >= S.stopAt) { if (S.loop && S.segStart != null) audio.currentTime = S.segStart; else { audio.pause(); S.stopAt = null; } }
        // Smoothly keep the playhead on the wave while playing, pausing briefly after manual scrolling/dragging.
        if (S.follow && !S.drag && !S.scrolling && performance.now() > S.manualNavUntil) {
          const span = plotW() / S.pps;
          if (t < S.t0 || t > S.t0 + span) {
            if (Math.abs(t - S.t0) > 2 * span) S.t0 = Math.max(0, t - span * 0.2);
            else S.t0 += (Math.max(0, t - span * 0.25) - S.t0) * 0.22;
          } else if (t > S.t0 + span * 0.72) {
            S.t0 += (Math.max(0, t - span * 0.35) - S.t0) * 0.12;
          }
        }
        draw();
        follow_();
        requestAnimationFrame(tick);
      } else ticking = false;
    }
    let ticking = false;
    audio.addEventListener("play", () => { if (!ticking) { ticking = true; requestAnimationFrame(tick); } playBtn.textContent = "⏸ إيقاف"; });
    audio.addEventListener("pause", () => { playBtn.textContent = "▶ تشغيل"; draw(); });
    const keys = (ev) => {
      if (!alive || !host.isConnected) { document.removeEventListener("keydown", keys); return; }
      if (document.querySelector("dialog[open]") || ev.target.isContentEditable) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(ev.target.tagName)) return;
      const k = ev.key;
      if (k === " ") { ev.preventDefault(); toggle(); }
      else if (k === "1" || k === "2" || k === "3") setActive(ROWS[+k - 1][0]);
      else if (k === "m" || k === "M" || k === "ن") moveNearest();
      else if (k === "[") setEdge("start"); else if (k === "]") setEdge("end");
      else if (k === "ArrowRight") { ev.preventDefault(); step(1); } else if (k === "ArrowLeft") { ev.preventDefault(); step(-1); }   // time runs left to right: the next item is to the rightr in time: ← goes forward
      else if (k === "ArrowDown") { ev.preventDefault(); stepAyah(1); } else if (k === "ArrowUp") { ev.preventDefault(); stepAyah(-1); }
      else if (k === "+" || k === "=") zoom(1.5); else if (k === "-") zoom(1 / 1.5); else if (k === "0") fitAll();
      else if (k === "Delete") { ev.preventDefault(); remove(); }
      else if ((ev.ctrlKey || ev.metaKey) && (k === "z" || k === "Z")) { ev.preventDefault(); undo(); }
      else if ((ev.ctrlKey || ev.metaKey) && (k === "s" || k === "S")) { ev.preventDefault(); save(); }
    };
    document.addEventListener("keydown", keys);
    const onLeave = (ev) => { if (alive && S.dirty && host.isConnected) { ev.preventDefault(); ev.returnValue = ""; } };
    window.addEventListener("beforeunload", onLeave);
    const ro = new ResizeObserver(resize); ro.observe(canvas);
    host._close = () => {
      alive = false; host._close = null; audio.pause(); audio.removeAttribute("src"); audio.load(); URL.revokeObjectURL(url);
      document.removeEventListener("keydown", keys); window.removeEventListener("mouseup", onUp); window.removeEventListener("beforeunload", onLeave); ro.disconnect();
    };
    setActive("words"); paintDetail(); paintList(); resize();
    S.pps = 120;
    return { state: S, audio, draw, isDirty: () => S.dirty };
  }

  if (typeof module !== "undefined") module.exports = { atTime, createSaveState };
  else root.TazminEditor = { open };
})(typeof self !== "undefined" ? self : this);
