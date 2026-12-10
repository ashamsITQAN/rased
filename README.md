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

## التشغيل
1. ثبّت [Python 3](https://www.python.org/)، واستعمل Chrome أو Edge على الحاسب.
2. انسخ `quranlab-key.example.js` إلى `quranlab-key.js`، وضع فيه مفتاح Quran Lab للويب. هذا الملف لا يُرفع إلى المستودع.
3. انقر `شغّل راصد.bat`، أو شغّل `python serve.py 8771` ثم افتح http://localhost:8771/.
4. اضغط «📁 اختر مجلد المصحف» فتظهر السور. ثم اضغط «▶ ابدأ تزمين المجلد».

يُقرأ نص القرآن وأسماء السور من https://mobin.app/data/، كما يبنيها مبين من بيانات [فنار](https://itqan.dev/)، وتُحفظ آخر نسخة منها على الحاسب.

## الاختبارات
```
node tests/engine.test.js
node tests/tazmin.test.js
```

---

**Rased** times Quran recitations locally (ayah, breath group and word), with Quran Lab TajweedFormer's timing head and its documented engine. It records the reciter's goings back and stops, fills the gaps inside a breath group, reviews the recitation with the documented engine, and gives a waveform editor with three separate rows. A detailed article (Arabic): https://claude.ai/artifact/DNxMkzaVAoroLEdzPqXTny. Run `python serve.py 8771` and open http://localhost:8771/ in Chrome or Edge, with your Quran Lab web key in `quranlab-key.js` (git-ignored).
