# راصد — Rased

**راصد** أداة تعمل على حاسبك، تزمّن تلاوات القرآن الكريم آيةً آية، وجملةً جملة، وكلمةً كلمة. تعتمد على رأس التوقيت في نموذج [Quran Lab TajweedFormer](https://sdk.quranlab.ai/)، وعلى محرّكه الموثَّق.

ولا تكتفي بالأزمنة، فهي:
- **ترصد إعادات القارئ**: إذا وقف ثم رجع فقرأ كلمات من جديد، تُسجَّل الكلمات المعادة بأزمنتها، وتبدأ عندها جملة عليها علامة ↺.
- **ترصد السكتات**: تُقسَم التلاوة إلى جمل حيث يسكت الصوت فعلًا، وتُقاس حدود الكلمات عند السكتة من الصوت نفسه.
- **تسدّ الفجوات بين كلمات الجملة**: الغنّة والحرف المشدد يأخذهما صاحب الحرف.
- **تراجع التلاوة** بمحرّك Quran Lab الموثَّق، وتعرض مواضع للسماع. قد يخطئ النموذج، ولا يغني عن شيخ متقن.
- **تتيح لك المراجعة بأذنك**: موجة الصوت وتحتها ثلاثة صفوف منفصلة، للآيات والجمل والكلمات. تسحب الحدود، وتضيف إعادة، وتفصل حدًّا مشتركًا. وما تعدّله بيدك يبقى كما تركته.
- **تعمل على مراحل** يسجّلها كل ملف. فإذا تحسّنت مرحلة، أكملت الأداة الملفات القديمة وحدها، واحتفظت بنسختها السابقة.

📖 **مقال يشرح ما يفعله البرنامج بالتفصيل**: [راصد: كيف تُزمَّن التلاوة آيةً وجملةً وكلمة](https://claude.ai/artifact/DNxMkzaVAoroLEdzPqXTny)

المخرج ملف JSON لكل سورة بصيغة «منجم» (`breath_groups` و`ayahs` و`words` و`is_repetition`)، يعرضه تطبيق [مبين](https://mobin.app/).

### صيغة الملف: الكلمة المعادة والرواية
- **الكلمة المعادة** لها سجلّ مستقل في كل مرة تُقرأ، مرتّبة بالزمن. وفي كل سجلّ:
  - `is_repetition`: قيمته `false` في القراءة الأولى، و`true` فيما بعدها.
  - `reading`: رقم القراءة (١ للأولى).
  - `back_from`: الكلمة التي قُرئت قبلها مباشرة، وهو في أول كلمة من كل رجوع فقط. أي من أين رجع القارئ.

  والحقول نفسها في نسخة الكلمة داخل `breath_groups`. فمن يظلّل أو يقص يأخذ `reading` ١ للكلمة، أو يمشي مع الزمن. ولا يحتاج أن يعدّ النسخ بنفسه. وهذه الحقول صحيحة بقدر صحة التزمين: رجوع زُمّن في غير مكانه يحملها في غير مكانها.
- **الرواية**: نموذج Quran Lab ومرجع وحداته الصوتية على رواية حفص عن عاصم، وعدّ الآي الكوفي. فالحقل `riwayah` يقول الرواية التي طوبقت عليها الكلمات، ولا يكتشف رواية التلاوة من الصوت. وتلاوة برواية أخرى، كورش، تُطابَق على وحدات حفص فلا تُوثق أزمنتها. تزمين رواية أخرى يحتاج من Quran Lab نموذجًا يسمعها ومرجع وحداتها، ونصّها وعدّ آيها.

## التشغيل
1. ثبّت [Python 3](https://www.python.org/)، واستعمل Chrome أو Edge على الحاسب.
2. انسخ `quranlab-key.example.js` إلى `quranlab-key.js`، وضع فيه مفتاح Quran Lab للويب. هذا الملف لا يُرفع إلى المستودع.
3. انقر `شغّل راصد.bat`، أو شغّل `python serve.py 8771` ثم افتح http://localhost:8771/.
4. اضغط «📁 اختر مجلد المصحف» فتظهر السور. ثم اضغط «▶ ابدأ تزمين المجلد».

يُقرأ نص القرآن وأسماء السور من https://mobin.app/data/، كما يبنيها مبين من بيانات [فنار](https://itqan.dev/)، وتُحفظ آخر نسخة منها على الحاسب.

## الرخصة
كود راصد بـ[رخصة PolyForm غير التجارية 1.0.0](LICENSE): يجوز استعماله وتعديله ونشره لأي غرض غير ربحي، كالجمعيات الخيرية وجهات التعليم والبحث والجهات الحكومية، والأفراد في الدراسة والتجربة والعبادة. ولا يجوز استعماله في عمل تجاري أو ربحي، لأن نموذج Quran Lab الذي يزمّن به راصد يشترط الاستعمال غير الربحي. ومن نشره أو عدّل فيه فليُبقِ معه نص الرخصة وسطر «Required Notice» باسم صاحبه، أحمد محمود شمس. ولا تشمل الرخصة:
- نص القرآن الكريم: يُقرأ من بيانات فنار بشروطها.
- نموذج Quran Lab ومكتبته: لا يحويهما المستودع، ويُحمَّلان من Quran Lab بشروطها، بمفتاح كل مستعمل.
- التلاوات وتزمينها: مكانها فنار مع ملفات الصوت، بشروط فنار.

## الاختبارات
```
node tests/engine.test.js
node tests/tazmin.test.js
```

---

**Rased** times Quran recitations locally (ayah, breath group and word), with Quran Lab TajweedFormer's timing head and its documented engine. It records the reciter's goings back and stops, fills the gaps inside a breath group, reviews the recitation with the documented engine, and gives a waveform editor with three separate rows. A detailed article (Arabic): https://claude.ai/artifact/DNxMkzaVAoroLEdzPqXTny. Run `python serve.py 8771` and open http://localhost:8771/ in Chrome or Edge, with your Quran Lab web key in `quranlab-key.js` (git-ignored). Each word read again has its own entry with `is_repetition`, `reading` (1 the first) and, on the first word of a going back, `back_from`. Hafs an Asim only: the model and its reference are Hafs, and `riwayah` says the reading the words were aligned as, not one detected in the audio. Licensed under the PolyForm Noncommercial License 1.0.0 (see `LICENSE`): noncommercial use only, as the Quran Lab model it times with requires; not covered: the Quran text (Fanar's terms), the Quran Lab model and SDK (loaded from Quran Lab under its terms) and the recitations and their timings (published on Fanar with their audio, under Fanar's terms).
