/* Smart Quran Lab key & setup-token parser, masker, and status formatter for Rased.
   Used in both the browser (window.RasedKey) and Node tests (module.exports). */
(function (root) {
  "use strict";

  const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
  const APP_KEY_RE = /(?<![A-Za-z0-9_-])(qlk_v1_[A-Za-z0-9_-]{16,128})(?![A-Za-z0-9_-])/;
  const SETUP_TOKEN_RE = /(?<![A-Za-z0-9_-])(qls_v1_[A-Za-z0-9_-]{16,128})(?![A-Za-z0-9_-])/;
  const ASSISTANT_TOKEN_RE = /(?<![A-Za-z0-9_-])(qla_v1_[A-Za-z0-9_-]{16,128})(?![A-Za-z0-9_-])/;
  const INCOMPLETE_RE = /(?<![A-Za-z0-9_-])ql[ksa]_v1_(?:[A-Za-z0-9_-]{0,15})(?![A-Za-z0-9_-])/;
  const ANY_PREFIX_RE = /(?<![A-Za-z0-9_-])ql[ksa]_v1_/;

  function cleanInvisible(text) {
    return String(text == null ? "" : text).replace(INVISIBLE_RE, "");
  }

  function parse(text) {
    const clean = cleanInvisible(text);
    if (!clean.trim()) return { kind: "none", value: "", label: "" };

    let m = clean.match(APP_KEY_RE);
    if (m) {
      return {
        kind: "app_key",
        value: m[1],
        label: "مفتاح تطبيق Quran Lab (qlk_v1)",
      };
    }

    m = clean.match(SETUP_TOKEN_RE);
    if (m) {
      return {
        kind: "setup_token",
        value: m[1],
        label: "رمز إعداد Quran Lab (qls_v1) — سيُجلب مفتاح التطبيق منه تلقائيًا",
      };
    }

    m = clean.match(ASSISTANT_TOKEN_RE);
    if (m) {
      return {
        kind: "assistant_token",
        value: m[1],
        label: "رمز مساعد (qla_v1) — غير مناسب للتطبيق",
      };
    }

    if (INCOMPLETE_RE.test(clean) || ANY_PREFIX_RE.test(clean)) {
      return {
        kind: "incomplete",
        value: "",
        label: "المفتاح أو الرمز يبدو ناقصًا أو غير مكتمل",
      };
    }

    return { kind: "none", value: "", label: "" };
  }

  function mask(key) {
    const s = String(key == null ? "" : key).trim();
    if (!s || s.length < 16) return "••••";
    return s.slice(0, 10) + "•••••••••••" + s.slice(-4);
  }

  function describeCheck(check, meta) {
    if (!check) {
      if (meta && meta.name) {
        return {
          level: "idle",
          icon: "◐",
          title: "مفتاح محفوظ محليًا",
          detail: "لم يُفحص الاتصال بعد.",
        };
      }
      return {
        level: "warn",
        icon: "⚠",
        title: "لا يوجد مفتاح مضبوط بعد",
        detail: "الصق مفتاح التطبيق أو نص الإعداد الكامل من sdk.quranlab.ai ليُحفظ تلقائيًا.",
      };
    }

    if (check.allowed === true) {
      const env = (check.environment || (meta && meta.environment) || "").toLowerCase();
      const envLabel = env === "development" ? "مفتاح تطوير" : env === "production" ? "مفتاح إنتاج" : "مفتاح ويب";
      return {
        level: "ok",
        icon: "✓",
        title: "المفتاح صالح ويعمل على هذا الحاسب",
        detail: envLabel + (meta && meta.name ? " · " + meta.name : ""),
      };
    }

    if (check.checked === false) {
      return {
        level: "idle",
        icon: "◐",
        title: "محفوظ محليًا (تعذّر الفحص عبر الإنترنت)",
        detail: check.error || "تأكد من الاتصال بالإنترنت ثم اضغط «فحص».",
      };
    }

    switch (check.why) {
      case "local_needs_development_key":
        return {
          level: "warn",
          icon: "⚠",
          title: "مفتاح إنتاج — لا يسمح بالتشغيل المحلي",
          detail: "يحتاج راصد إلى مفتاح تطوير للويب يشمل النطاق http://localhost:*.",
        };
      case "not_listed":
        return {
          level: "warn",
          icon: "⚠",
          title: "النطاق المحلي غير مضاف للمفتاح",
          detail: "أضف http://localhost:* إلى نطاقات المفتاح المسموحة في بوابة Quran Lab.",
        };
      case "not_a_web_key":
        return {
          level: "err",
          icon: "✗",
          title: "ليس مفتاح ويب",
          detail: "يعمل راصد داخل المتصفح ويحتاج إلى مفتاح من نوع Web.",
        };
      case "key_revoked":
        return {
          level: "err",
          icon: "✗",
          title: "المفتاح ملغى",
          detail: "تم إلغاء هذا المفتاح من حسابك. أنشئ مفتاحًا جديدًا من sdk.quranlab.ai.",
        };
      case "key_unknown":
        return {
          level: "err",
          icon: "✗",
          title: "المفتاح غير معروف لدى Quran Lab",
          detail: "تأكد من نسخ المفتاح أو نص الإعداد الصحيح كاملًا.",
        };
      case "key_not_approved":
        return {
          level: "warn",
          icon: "⚠",
          title: "المفتاح بانتظار الموافقة",
          detail: "لا يزال المفتاح قيد المراجعة في بوابة Quran Lab.",
        };
      default:
        return {
          level: "warn",
          icon: "⚠",
          title: "تعذّر تأكيد صلاحية المفتاح",
          detail: check.why ? "السبب: " + check.why : "اضغط «فحص» لإعادة المحاولة.",
        };
    }
  }

  const api = { parse, mask, describeCheck };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RasedKey = api;
})(typeof self !== "undefined" ? self : this);
