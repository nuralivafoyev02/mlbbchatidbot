const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const API = path.join(__dirname, "..", "api");
const LANGS = ["uz", "ru", "en", "id", "mn"];
const NEW = ["id", "mn"];

const placeholders = (s) => [...new Set(String(s).match(/\{\w+\}/g) || [])].sort();
const tags = (s) => (String(s).match(/<\/?\w+/g) || []).sort();

function flatten(value, prefix = "") {
  return Object.entries(value).reduce((out, [key, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v)) return Object.assign(out, flatten(v, `${prefix}${key}.`));
    out[prefix + key] = v;
    return out;
  }, {});
}

function pageI18n(file) {
  const html = fs.readFileSync(path.join(API, file), "utf8");
  const start = html.indexOf("var I18N = {");
  assert.ok(start > 0, file);
  const end = html.indexOf("\n      };", start);
  return new Function(`${html.slice(start, end)}\n};return I18N;`)();
}

test("languages: Indonesian and Mongolian bot texts keep every key, placeholder and HTML tag", () => {
  const en = require("../api/locales/en.json");
  for (const lang of NEW) {
    const map = require(`../api/locales/${lang}.json`);
    assert.deepEqual(Object.keys(map).sort(), Object.keys(en).sort(), lang);
    for (const key of Object.keys(en)) {
      assert.ok(map[key], `${lang}.${key}`);
      assert.deepEqual(placeholders(map[key]), placeholders(en[key]), `${lang}.${key}`);
      assert.deepEqual(tags(map[key]), tags(en[key]), `${lang}.${key}`);
    }
  }
});

test("languages: every mini app page has the same texts in all five languages", () => {
  for (const file of ["cabinet-miniapp.html", "account-miniapp.html", "device-logout.html", "change-email.html", "unbind.html"]) {
    const i18n = pageI18n(file);
    assert.deepEqual(Object.keys(i18n).sort(), [...LANGS].sort(), file);
    const en = flatten(i18n.en);
    for (const lang of NEW) {
      const map = flatten(i18n[lang]);
      assert.deepEqual(Object.keys(map).sort(), Object.keys(en).sort(), `${file} ${lang}`);
      for (const key of Object.keys(en)) {
        assert.deepEqual(placeholders(map[key]), placeholders(en[key]), `${file} ${lang}.${key}`);
        if (Array.isArray(en[key])) assert.equal(map[key].length, en[key].length, `${file} ${lang}.${key}`);
      }
    }
  }
});

test("languages: a choice on a service page is saved to the shared profile", () => {
  for (const file of ["device-logout.html", "change-email.html", "unbind.html"]) {
    const html = fs.readFileSync(path.join(API, file), "utf8");
    assert.match(html, /api\("set_lang", \{ value: code \}\)/, file);
    for (const lang of LANGS) assert.ok(html.includes(`{ code: "${lang}", flag:`), `${file} ${lang}`);
  }
});

test("languages: the mandatory group message follows the user's language", () => {
  const source = fs.readFileSync(path.join(API, "bot.js"), "utf8");
  for (const key of ["title", "join", "done", "confirmed", "success", "not_member"]) {
    assert.ok(source.includes(`t("check_membership_${key}"`), key);
  }
});
