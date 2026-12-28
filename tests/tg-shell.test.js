const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const { SHELL_MARKER, injectTelegramShell } = require("../api/_tg-shell.js");

test("tg-shell: replaces the marker with style + script", () => {
  const html = injectTelegramShell(`<head>${SHELL_MARKER}</head>`, { color: "#0b1020" });

  assert.ok(!html.includes(SHELL_MARKER));
  assert.match(html, /<style id="tg-shell-style">/);
  assert.match(html, /<script id="tg-shell-script">/);
  assert.match(html, /requestFullscreen/);
  assert.match(html, /setHeaderColor\("#0b1020"\)/);
  assert.match(html, /--top-space/);
  assert.match(html, /MLBBBOT/);
  // Reply keyboard tugmasidan ochilganda initData bo'sh — unga qarab to'xtamasligi kerak.
  assert.doesNotMatch(html, /!tg\.initData/);
  assert.match(html, /tg\.platform === "unknown"/);
});

test("tg-shell: ignores invalid colors and pages without the marker", () => {
  const html = injectTelegramShell(`<head>${SHELL_MARKER}</head>`, { color: "red;</script>" });
  assert.match(html, /setHeaderColor\("#0e1014"\)/);
  assert.equal(injectTelegramShell("<head></head>"), "<head></head>");
});

test("tg-shell: all mini apps carry the marker and never force exitFullscreen", () => {
  for (const file of ["index.html", "account-miniapp.html", "cabinet-miniapp.html"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "api", file), "utf8");
    assert.ok(source.includes(SHELL_MARKER), `${file}: marker yo'q`);
    assert.ok(!source.includes("exitFullscreen"), `${file}: exitFullscreen qolib ketgan`);
  }
});

test("tg-shell: snow mode is injected on every mini app, togglable, non-blocking", () => {
  const html = injectTelegramShell(`<head>${SHELL_MARKER}</head>`);
  assert.match(html, /<script id="tg-snow-script">/);
  assert.match(html, /\.snow-canvas \{[^}]*pointer-events: none/);
  assert.match(html, /window\.mlbbSnow = /);
  assert.match(html, /"mlbb_snow"/);
  // Kartalarda qor uyumi yig'ilmaydi (2026-12-28 da butunlay olib tashlangan).
  assert.doesNotMatch(html, /snow-cap|capSvg|data-snow-cap/);
  // Yashirin / yig'ilganda to'xtaydi.
  assert.match(html, /visibilitychange/);
  assert.match(html, /"deactivated"/);
  // Skript sintaksisi to'g'ri.
  const script = html.match(/<script id="tg-snow-script">([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));

  for (const file of ["cabinet-miniapp.html", "account-miniapp.html"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "api", file), "utf8");
    assert.match(source, /window\.mlbbSnow\.set\(/, `${file}: qor sozlamasi yo'q`);
  }
});

test("tg-shell: log-style boot loader is injected and every mini app uses it instead of spinners", () => {
  const html = injectTelegramShell(`<head>${SHELL_MARKER}</head>`);
  assert.match(html, /<script id="tg-boot-script">/);
  const script = html.match(/<script id="tg-boot-script">([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /window\.mlbbBoot = /);
  assert.match(script, /Serverga ulanmoqda/);
  for (const file of ["cabinet-miniapp.html", "account-miniapp.html", "device-logout.html", "change-email.html", "unbind.html", "index.html"]) {
    const page = fs.readFileSync(path.join(__dirname, "..", "api", file), "utf8");
    assert.match(page, /id="bootLog"/, `${file} must use the boot log`);
    assert.doesNotMatch(page, /ld-orb|boot-spinner/, `${file} must not keep the old spinner`);
  }
});

test("tg-shell: shared design is applied after the page's own styles on every mini app", () => {
  const { PAGES, buildUiCss, buildUiScript } = require("../api/_ui.js");
  const pages = {
    "cabinet-miniapp.html": "cabinet",
    "account-miniapp.html": "account",
    "device-logout.html": "service",
    "change-email.html": "service",
    "unbind.html": "service",
    "index.html": "admin",
  };
  for (const [file, page] of Object.entries(pages)) {
    assert.ok(PAGES.includes(page));
    const source = fs.readFileSync(path.join(__dirname, "..", "api", file), "utf8");
    const html = injectTelegramShell(source, { page });
    const head = html.slice(0, html.indexOf("</head>"));
    assert.match(html, new RegExp(`<html[^>]*data-page="${page}"`), `${file}: data-page yo'q`);
    // Eng oxirgi <style> bo'lishi shart — aks holda sahifa uslubi ustun chiqadi.
    assert.equal(head.lastIndexOf("<style"), head.indexOf('<style id="tg-ui-style">'), `${file}: tartib buzilgan`);
    // Mavzu skripti shell'dan keyin, qordan oldin: sarlavha rangi va qor rangi unga bog'liq.
    const order = ["tg-shell-script", "tg-ui-script", "tg-snow-script"].map((id) => html.indexOf(`id="${id}"`));
    assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], `${file}: skriptlar tartibi`);
    for (const [, body] of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
      assert.doesNotThrow(() => new Function(body), `${file}: skript sintaksisi`);
    }
    assert.doesNotMatch(source, /fonts\.googleapis/, `${file}: tashqi shrift`);
    // Qor qatlami birinchi bola bo'lib qo'shiladi — nth-child tartibga bog'lanmasin.
    assert.doesNotMatch(source, /\.hero > div:nth-child/, `${file}: hero nth-child`);
  }
  const css = buildUiCss();
  assert.equal(css.split("{").length, css.split("}").length);
  assert.doesNotMatch(css, /color-mix\(/);
  assert.match(css, /:root\[data-theme="light"\]/);
  // Admin panel faqat to'q; qolganlari tizim mavzusiga ergashadi.
  assert.match(buildUiScript("admin"), /var LOCKED = true/);
  assert.match(buildUiScript("cabinet"), /var LOCKED = false/);
});

test("tg-shell: theme picker is in the cabinet and account settings, and snow follows the theme", () => {
  for (const file of ["cabinet-miniapp.html", "account-miniapp.html"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "api", file), "utf8");
    assert.match(source, /mlbbTheme\.segHtml\(/, file);
    assert.match(source, /mlbbTheme\.bind\(/, file);
  }
  const { buildUiScript } = require("../api/_ui.js");
  assert.match(buildUiScript("cabinet"), /"mlbb:theme"/);
  const html = injectTelegramShell(`<html><head>${SHELL_MARKER}</head></html>`);
  assert.match(html.match(/<script id="tg-snow-script">([\s\S]*?)<\/script>/)[1], /mlbb:theme/);
});

test("cabinet: a service turned off in the admin panel is a disabled button that cannot be opened", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "api", "cabinet-miniapp.html"), "utf8");
  const block = source.slice(source.indexOf("var SERVICE_VIEWS = {"), source.indexOf("function renderAccounts()"));
  const location = { href: "" };
  const state = { data: { services: [
    { id: "device_logout", enabled: true, price: 1000 },
    { id: "change_email", enabled: false, price: 1000 },
  ] } };
  const id = (value) => String(value);
  const { servicesHtml, openService } = new Function(
    "state", "location", "L", "esc", "som", "icon", "haptic", "API_URL",
    `${block}; return { servicesHtml, openService };`,
  )(state, location, id, id, id, id, () => {}, "/api/account");

  const [on, off] = servicesHtml(state.data.services).match(/<button[^>]*>/g);
  assert.match(on, /data-service="device_logout"/);
  assert.doesNotMatch(on, /disabled/);
  assert.match(off, /class="svc off" disabled>/);
  assert.doesNotMatch(off, /data-service/);

  openService("change_email");
  assert.equal(location.href, "");
  openService("device_logout");
  assert.equal(location.href, "/api/account?view=device_logout&from=cabinet");
});

test("tg-shell: snow is switched off in the admin panel only", () => {
  const { SNOW_PAGES, buildSnowScript } = require("../api/_snow.js");
  for (const page of ["cabinet", "account", "service"]) {
    assert.equal(SNOW_PAGES[page], true);
    assert.match(buildSnowScript(page), /var PAGE_ON = true;/);
  }
  assert.equal(SNOW_PAGES.admin, false);
  const admin = injectTelegramShell(`<html><head>${SHELL_MARKER}</head></html>`, { page: "admin" });
  assert.match(admin, /var PAGE_ON = false;/);
});
