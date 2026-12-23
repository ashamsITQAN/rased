"use strict";
const assert = require("assert");
const RasedKey = require("../key-parser.js");

// Synthetic tokens only (never real secrets).
const FAKE_KEY = "qlk_v1_testkey123456_AbCdEfGhIjKlMnOpQrStUvWx";
const FAKE_SETUP = "qls_v1_testsetup1234_ZyXwVuTsRqPoNmLkJiHgFeDc";
const FAKE_ASSIST = "qla_v1_testassist123_1234567890abcdefghijKLMN";

const FULL_PROMPT = [
  "Check and update this project's Quran Lab setup.",
  "",
  "1. Install the Quran Lab SDK skill.",
  "2. Use the QURANLAB_KEY already in the project's configuration.",
  "3. One-time setup token for the Quran Lab API at https://api.quranlab.ai, valid 24 hours for this key: " + FAKE_SETUP,
  "   It is not an app key: never put it in the app.",
  "4. Ask me the decisions that are mine in one round.",
].join("\n");

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
}

check("extracts setup_token from full multi-line prompt", () => {
  const r = RasedKey.parse(FULL_PROMPT);
  assert.strictEqual(r.kind, "setup_token");
  assert.strictEqual(r.value, FAKE_SETUP);
});

check("extracts direct app_key", () => {
  const r = RasedKey.parse("  " + FAKE_KEY + "  ");
  assert.strictEqual(r.kind, "app_key");
  assert.strictEqual(r.value, FAKE_KEY);
});

check("extracts app_key from JS snippet", () => {
  const r = RasedKey.parse(`window.QURANLAB_KEY = "${FAKE_KEY}";`);
  assert.strictEqual(r.kind, "app_key");
  assert.strictEqual(r.value, FAKE_KEY);
});

check("extracts app_key from .env format", () => {
  const r = RasedKey.parse(`QURANLAB_KEY=${FAKE_KEY}\nOTHER=1`);
  assert.strictEqual(r.kind, "app_key");
  assert.strictEqual(r.value, FAKE_KEY);
});

check("extracts app_key from JSON format", () => {
  const r = RasedKey.parse(JSON.stringify({ key_value: FAKE_KEY }));
  assert.strictEqual(r.kind, "app_key");
  assert.strictEqual(r.value, FAKE_KEY);
});

check("extracts app_key from Arabic prose with invisible bidi marks", () => {
  const wrapped = "هذا هو المفتاح: \u202A\u200F" + FAKE_KEY + "\u200E\u202C احفظه تلقائيًا";
  const r = RasedKey.parse(wrapped);
  assert.strictEqual(r.kind, "app_key");
  assert.strictEqual(r.value, FAKE_KEY);
});

check("prioritizes app_key over setup_token when both exist", () => {
  const r = RasedKey.parse(`token ${FAKE_SETUP} and key ${FAKE_KEY}`);
  assert.strictEqual(r.kind, "app_key");
  assert.strictEqual(r.value, FAKE_KEY);
});

check("recognizes assistant_token", () => {
  const r = RasedKey.parse("assistant: " + FAKE_ASSIST);
  assert.strictEqual(r.kind, "assistant_token");
  assert.strictEqual(r.value, FAKE_ASSIST);
});

check("flags placeholders and short tokens as incomplete", () => {
  assert.strictEqual(RasedKey.parse("qlk_v1_...").kind, "incomplete");
  assert.strictEqual(RasedKey.parse("qls_v1_short").kind, "incomplete");
  assert.strictEqual(RasedKey.parse("qla_v1_tiny").kind, "incomplete");
});

check("returns none for empty or unrelated text", () => {
  assert.strictEqual(RasedKey.parse("").kind, "none");
  assert.strictEqual(RasedKey.parse("مرحبا هذا نص عادي بدون مفتاح").kind, "none");
});

check("masks app keys safely", () => {
  const m = RasedKey.mask(FAKE_KEY);
  assert.ok(m.startsWith("qlk_v1_tes"));
  assert.ok(m.endsWith(FAKE_KEY.slice(-4)));
  assert.ok(m.includes("•••"));
  assert.ok(!m.includes(FAKE_KEY));
  assert.strictEqual(RasedKey.mask("short"), "••••");
});

check("describeCheck handles all states with icon and text", () => {
  assert.strictEqual(RasedKey.describeCheck(null, null).level, "warn");
  assert.strictEqual(RasedKey.describeCheck({ allowed: true, environment: "development" }, { name: "Test App" }).level, "ok");
  assert.strictEqual(RasedKey.describeCheck({ checked: false, error: "offline" }, null).level, "idle");
  assert.strictEqual(RasedKey.describeCheck({ allowed: false, why: "local_needs_development_key" }, null).level, "warn");
  assert.strictEqual(RasedKey.describeCheck({ allowed: false, why: "not_listed" }, null).level, "warn");
  assert.strictEqual(RasedKey.describeCheck({ allowed: false, why: "not_a_web_key" }, null).level, "err");
  assert.strictEqual(RasedKey.describeCheck({ allowed: false, why: "key_revoked" }, null).level, "err");
  assert.strictEqual(RasedKey.describeCheck({ allowed: false, why: "key_unknown" }, null).level, "err");
  assert.strictEqual(RasedKey.describeCheck({ allowed: false, why: "key_not_approved" }, null).level, "warn");
});

console.log(`key-parser: ${passed} tests passed`);
