/* Dedicated Tasmee Engine dialog controller (live microphone, file check, and auto-locate ayah).
   Runs entirely over the async Worker-backed TasmeeAdapter engine so the UI stays responsive. */
(function (root) {
  "use strict";

  const S = root.RasedShared;
  const AR = S.AR;
  const RATE = S.RATE;

  function mount(ctx) {
    const $ = (s) => document.querySelector(s);
    const getMeta = ctx.getMeta;
    const getWords = ctx.getWords;
    const ensureTasmee = ctx.ensureTasmee;

    let tsmMic = null;
    let tsmChecker = null;
    let tsmBusy = false;
    let locating = false;

    const isActive = () => !!(tsmMic || tsmBusy || locating);
    const say = (txt) => { $("#tsmstatus").textContent = txt; };

    function setProg(v) {
      const wrap = $("#tsmprogwrap");
      if (v == null) { wrap.hidden = true; return; }
      const val = Math.max(0, Math.min(1, Number(v) || 0));
      wrap.hidden = false;
      $("#tsmprog").value = val;
      $("#tsmprogpct").textContent = AR(Math.round(val * 100)) + "٪";
    }

    function setMeter(level, speech) {
      const m = $("#tsmmeter"), s = $("#tsmspeech");
      m.firstElementChild.style.width = Math.round(Math.max(0, Math.min(1, level || 0)) * 100) + "%";
      m.classList.toggle("speech", !!speech);
      s.textContent = speech ? "● صوت مسموع" : "○ صامت";
      s.classList.toggle("on", !!speech);
    }

    function setButtons(mode) {
      const running = mode === "mic" || mode === "locate" || mode === "file";
      $("#tsmstart").disabled = running;
      $("#tsmfilebtn").disabled = running;
      $("#tsmlocate").disabled = mode === "mic" || mode === "file";
      $("#tsmstop").disabled = mode !== "mic" && mode !== "locate";
      $("#tsmlocate").textContent = mode === "locate" ? "⏹ إنهاء والبحث عن الآية" : "🔍 اكتشف الآية تلقائيًا";
    }

    function render(ayahs, curIdx) {
      const sura = +$("#tsmsura").value || 1;
      const WORDS = getWords();
      let nOk = 0, nWarn = 0, nErr = 0;
      const box = $("#tsmayat");
      box.replaceChildren();

      (ayahs || []).forEach((ay, ai) => {
        const row = document.createElement("div");
        row.className = "tsm-ayah" + (ai === curIdx && !ay.complete ? " current" : "");
        const mushafWords = (WORDS && WORDS.get(sura + ":" + ay.number)) || [];
        const useMushaf = mushafWords.length === ay.words.length;
        ay.words.forEach((w, wi) => {
          const span = document.createElement("span");
          span.className = "tsm-w " + w.status;
          const text = useMushaf ? mushafWords[wi] : w.expected;
          let prefix = "";
          let note = "";
          if (w.status === "correct") { nOk += 1; prefix = "✓ "; }
          else if (w.status === "harakat") {
            nWarn += 1;
            prefix = "◐ ";
            note = root.TasmeeAdapter.REASON_NAMES[w.reason] || "حركة/تجويد";
          } else if (w.status === "wrong") {
            nErr += 1;
            prefix = "✗ ";
            note = w.heard ? "سُمع: " + w.heard : "كلمة خاطئة";
          } else if (w.status === "current") {
            prefix = "▶ ";
          }
          span.textContent = prefix + text;
          if (note) {
            const sm = document.createElement("small");
            sm.textContent = note;
            span.append(sm);
          }
          row.append(span, " ");
        });
        const num = document.createElement("span");
        num.className = "tsm-anum";
        num.textContent = "﴿" + AR(ay.number) + "﴾";
        row.append(num);
        box.append(row);
      });

      const sum = $("#tsmsummary");
      sum.replaceChildren();
      if (nOk || nWarn || nErr) {
        const mk = (cls, txt) =>
          Object.assign(document.createElement("span"), { className: "tsm-pill " + cls, textContent: txt });
        sum.append(
          mk("ok", "✓ صحيح: " + AR(nOk)),
          mk("warn", "◐ حركة/تجويد: " + AR(nWarn)),
          mk("err", "✗ خطأ: " + AR(nErr))
        );
      }
    }

    async function stopMic(gradeTail) {
      if (tsmMic) {
        const m = tsmMic;
        tsmMic = null;
        m.close();
      }
      locating = false;
      setButtons("idle");
      setMeter(0, false);
      if (gradeTail && tsmChecker) {
        try {
          await tsmChecker.end();
          render(tsmChecker.getAyahs(), tsmChecker.currentAyah());
          say(tsmChecker.done() ? "✓ اكتمل التسميع." : "تم إيقاف التسميع وحساب النتيجة.");
        } catch (e) { console.error(e); }
      }
    }

    async function cleanup() {
      await stopMic(false);
      if (tsmChecker) {
        const c = tsmChecker;
        tsmChecker = null;
        try { await c.free(); } catch (e) {}
      }
      tsmBusy = false;
      locating = false;
      setProg(null);
      setButtons("idle");
    }

    async function openChecker() {
      const META = getMeta();
      const sura = +$("#tsmsura").value || 1;
      const maxAyah = META && META.surahs[sura] ? META.surahs[sura].ayahs : 0;
      const first = Math.max(1, Math.min(maxAyah || 999, Math.round(+$("#tsmfrom").value || 1)));
      const rawTo = $("#tsmto").value.trim();
      const last = rawTo ? Math.max(first, Math.min(maxAyah || 999, Math.round(+rawTo))) : maxAyah;
      $("#tsmfrom").value = first;
      if (rawTo && last) $("#tsmto").value = last;
      const eng = await ensureTasmee((p) => {
        if (p.fraction != null && p.stage !== "warmup") setProg(p.fraction);
        if (p.message) say(p.message);
      });
      setProg(null);
      if (tsmChecker) {
        const old = tsmChecker;
        tsmChecker = null;
        try { await old.free(); } catch (e) {}
      }
      const WORDS = getWords();
      const lastWordFn = (ayNum) => {
        const ws = WORDS && WORDS.get(sura + ":" + ayNum);
        return ws && ws.length ? ws[ws.length - 1] : null;
      };
      tsmChecker = await eng.createChecker(sura, first, last, lastWordFn);
      render(tsmChecker.getAyahs(), tsmChecker.currentAyah());
      return tsmChecker;
    }

    async function start() {
      if (isActive()) return;
      tsmBusy = true;
      setButtons("mic");
      try {
        const c = await openChecker();
        say("جارٍ فتح الميكروفون…");
        let feeding = false;
        const pendingChunks = [];
        const flush = async () => {
          if (feeding || !tsmChecker || tsmChecker !== c) return;
          feeding = true;
          try {
            while (pendingChunks.length && tsmChecker === c) {
              const mergedLen = pendingChunks.reduce((a, b) => a + b.length, 0);
              const batch = new Float32Array(mergedLen);
              let off = 0;
              for (const p of pendingChunks.splice(0)) { batch.set(p, off); off += p.length; }
              const changed = await c.feed(batch);
              if (tsmChecker !== c) break;
              const lv = c.level();
              setMeter(lv.level, lv.speech);
              if (changed) render(c.getAyahs(), c.currentAyah());
              const err = c.error();
              if (err) {
                await stopMic(false);
                say(err === "mic-silent" ? "⚠ الميكروفون صامت (لم يُلتقط صوت لمدة ١٠ ثوانٍ)." : "✗ حدث خطأ في المحرّك: " + err);
                return;
              }
              if (c.done()) {
                await stopMic(true);
                say("✓ اكتمل تسميع المقطع بنجاح.");
                return;
              }
            }
          } catch (e) {
            console.error(e);
            await stopMic(false);
            say("✗ تعذّر تحليل الصوت: " + ((e && e.message) || e));
          } finally {
            feeding = false;
          }
        };
        tsmMic = await root.TasmeeAdapter.openMicrophone((samples) => {
          if (!tsmChecker || tsmChecker !== c) return;
          pendingChunks.push(samples);
          flush();
        });
        say("🎙 جارٍ الاستماع… اقرأ الآن.");
      } catch (e) {
        console.error(e);
        await stopMic(false);
        say("✗ تعذّر بدء التسميع: " + ((e && e.message) || e));
      } finally {
        tsmBusy = false;
      }
    }

    // Auto-locate surah & ayah from microphone recitation using TasmeeAdapter's locator inside the worker
    let locSamples = [];
    let locTotal = 0;
    async function finishLocate() {
      if (!locating) return;
      locating = false;
      if (tsmMic) {
        const m = tsmMic;
        tsmMic = null;
        m.close();
      }
      setMeter(0, false);
      const merged = new Float32Array(locTotal);
      let off = 0;
      for (const ch of locSamples) { merged.set(ch, off); off += ch.length; }
      locSamples = [];
      locTotal = 0;
      if (merged.length < RATE) {
        setButtons("idle");
        say("⚠ الصوت قصير جدًا لاكتشاف الآية. اقرأ بضع كلمات ثم أعد المحاولة.");
        return;
      }
      setButtons("file");
      say("🔍 جارٍ البحث عن السورة والآية في المصحف…");
      try {
        const eng = await ensureTasmee((p) => {
          if (p.fraction != null && p.stage !== "warmup") setProg(p.fraction);
          if (p.message) say(p.message);
        });
        setProg(null);
        const res = await eng.locateAudio(merged);
        if (res && res.kind === "found") {
          const META = getMeta();
          const sName = META && META.surahs[res.sura] ? META.surahs[res.sura].name : String(res.sura);
          $("#tsmsura").value = String(res.sura);
          $("#tsmfrom").value = String(res.ayah);
          $("#tsmto").value = "";
          if (META && META.surahs[res.sura]) $("#tsmto").placeholder = AR(META.surahs[res.sura].ayahs);
          say("✓ تم التعرّف على الموضع: سورة " + sName + " — الآية " + AR(res.ayah) + ". جاهز للتسميع!");
          setButtons("idle");
          await openChecker();
          return;
        }
        const msg = res && res.kind === "ambiguous"
          ? "⚠ العبارة مكرّرة في أكثر من موضع. اقرأ كلمات أكثر أو اختر السورة يدويًا."
          : "⚠ لم أتعرّف على الآية بعد. اقرأ بضع كلمات أوضح وأعد المحاولة.";
        say(msg);
      } catch (e) {
        console.error(e);
        setProg(null);
        say("✗ تعذّر اكتشاف الآية: " + ((e && e.message) || e));
      } finally {
        setButtons("idle");
      }
    }

    async function toggleLocate() {
      if (locating) {
        await finishLocate();
        return;
      }
      if (isActive()) return;
      locating = true;
      locSamples = [];
      locTotal = 0;
      setButtons("locate");
      try {
        await ensureTasmee((p) => {
          if (p.fraction != null && p.stage !== "warmup") setProg(p.fraction);
          if (p.message) say(p.message);
        });
        setProg(null);
        const maxSamples = RATE * 6;
        tsmMic = await root.TasmeeAdapter.openMicrophone((samples) => {
          if (!locating) return;
          locSamples.push(samples);
          locTotal += samples.length;
          let peak = 0;
          for (let i = 0; i < samples.length; i++) {
            const v = Math.abs(samples[i]);
            if (v > peak) peak = v;
          }
          setMeter(Math.min(1, peak * 3), peak > 0.04);
          const secs = Math.min(6, locTotal / RATE);
          say("🎙 اقرأ بضع كلمات من أي سورة… (" + AR(Math.round(secs)) + " / ٦ ث)");
          if (locTotal >= maxSamples) finishLocate();
        });
        say("🎙 اقرأ بضع كلمات من أي سورة للتعرّف على الآية… (حتى ٦ ثوانٍ)");
      } catch (e) {
        console.error(e);
        locating = false;
        setButtons("idle");
        say("✗ تعذّر فتح الميكروفون لاكتشاف الآية: " + ((e && e.message) || e));
      }
    }

    async function checkFile() {
      const file = $("#tsmfile").files[0];
      if (!file || isActive()) return;
      tsmBusy = true;
      setButtons("file");
      try {
        const c = await openChecker();
        say("جارٍ قراءة الملف الصوتي " + file.name + "…");
        const audio = await root.TazminAudio.openAudio(file);
        const total = audio.length;
        await c.feed(new Float32Array(RATE * root.TasmeeAdapter.LEAD_SECONDS));
        const step = RATE * 2;
        for (let pos = 0; pos < total; pos += step) {
          if (c.done()) break;
          const chunk = await audio.read(pos, Math.min(step, total - pos));
          if (await c.feed(chunk)) render(c.getAyahs(), c.currentAyah());
          setProg(Math.min(1, (pos + chunk.length) / Math.max(1, total)));
          say("جارٍ فحص التلاوة: " + AR(Math.round(((pos + chunk.length) / Math.max(1, total)) * 100)) + "٪");
        }
        await c.end();
        render(c.getAyahs(), c.currentAyah());
        setProg(null);
        say(c.done() ? "✓ اكتمل فحص الملف الصوتي بنجاح." : "انتهى فحص الملف الصوتي (لم يكتمل المقطع المحدد).");
      } catch (e) {
        console.error(e);
        setProg(null);
        say("✗ تعذّر فحص الملف: " + ((e && e.message) || e));
      } finally {
        tsmBusy = false;
        setButtons("idle");
        $("#tsmfile").value = "";
      }
    }

    $("#tasmeeopen").onclick = () => {
      const META = getMeta();
      if (META && $("#tsmsura").value) {
        const n = +$("#tsmsura").value;
        if (META.surahs[n]) $("#tsmto").placeholder = AR(META.surahs[n].ayahs);
      }
      $("#tasmeedlg").showModal();
    };
    $("#tsmsura").onchange = () => {
      const META = getMeta();
      const n = +$("#tsmsura").value || 1;
      $("#tsmfrom").value = "1";
      $("#tsmto").value = "";
      if (META && META.surahs[n]) $("#tsmto").placeholder = AR(META.surahs[n].ayahs);
      stopMic(false);
      $("#tsmayat").replaceChildren();
      $("#tsmsummary").replaceChildren();
    };
    $("#tsmstart").onclick = start;
    $("#tsmlocate").onclick = toggleLocate;
    $("#tsmstop").onclick = () => (locating ? finishLocate() : stopMic(true));
    $("#tsmfilebtn").onclick = () => { $("#tsmfile").value = ""; $("#tsmfile").click(); };
    $("#tsmfile").onchange = checkFile;
    $("#tsmreset").onclick = () => {
      cleanup();
      $("#tsmayat").replaceChildren();
      $("#tsmsummary").replaceChildren();
      say("اختر السورة والآيات ثم اضغط «ابدأ التسميع» أو «اكتشف الآية تلقائيًا» أو «فحص ملف صوتي».");
    };
    $("#tsmclose").onclick = () => $("#tasmeedlg").close();
    $("#tasmeedlg").addEventListener("close", cleanup);

    return { isActive };
  }

  const api = { mount };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedTasmeeUI = api;
})(typeof self !== "undefined" ? self : this);
