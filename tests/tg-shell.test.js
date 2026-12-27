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
  assert.match(html, /setHeaderColor\("#0a0e1a"\)/);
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
