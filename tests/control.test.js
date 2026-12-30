const assert = require("node:assert/strict");
const test = require("node:test");
const { SUPABASE, createControlBackend } = require("./control-mock.js");

const ADMIN = "5081175125"; // panel egasi
const SECOND = "7396686285"; // bot admini, lekin panelga kira olmaydi
const BETA_KEY = "service_toggles:8868870476";
const PROD_KEY = "service_toggles:8606040417";
Object.assign(process.env, {
  TELEGRAM_BOT_TOKEN: "8868870476:test-token",
  TELEGRAM_WEBHOOK_SECRET: "test-secret",
  SUPABASE_URL: SUPABASE,
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
  ADMIN_IDS: `${ADMIN},${SECOND}`,
  ADMIN_PANEL_USERNAME: "boss",
  ADMIN_PANEL_PASSWORD: "correct horse",
  ADMIN_PANEL_SECRET: "panel-secret",
});

const control = require("../api/control.js");
const bot = require("../api/bot.js");
const toggles = require("../api/_service-toggles.js");
const { createControlAuth } = require("../api/_control-auth.js");

function setup() {
  const backend = createControlBackend();
  global.fetch = backend.fetchFn;
  return backend;
}

async function send({ method = "POST", body, headers = {}, cookie = "" }) {
  const out = { status: 200, headers: {}, body: null };
  const res = {
    status(code) { out.status = code; return this; },
    setHeader(key, value) { out.headers[key.toLowerCase()] = value; return this; },
    send(text) { out.body = String(text).startsWith("{") ? JSON.parse(text) : text; return this; },
  };
  await control({ method, body, headers: { "x-panel": "1", cookie, ...headers } }, res);
  return out;
}

function codeFor(backend, adminId) {
  const message = backend.telegram.filter((c) => c.method === "sendMessage" && String(c.body.chat_id) === adminId && /Tasdiqlash kodi/.test(c.body.text)).pop();
  return /<code>(\d{6})<\/code>/.exec(message.body.text)[1];
}

async function signIn(backend, { remember = false, admin = ADMIN } = {}) {
  const login = await send({ body: { action: "login", username: "boss", password: "correct horse", remember } });
  assert.equal(login.status, 200);
  const verify = await send({ body: { action: "verify", loginId: login.body.data.loginId, code: codeFor(backend, admin) } });
  assert.equal(verify.status, 200);
  return { setCookie: verify.headers["set-cookie"], cookie: verify.headers["set-cookie"].split(";")[0], loginId: login.body.data.loginId };
}

test("panel: password alone never signs in; the Telegram code does, once, and identifies the admin", async () => {
  const backend = setup();
  assert.equal((await send({ body: { action: "login", username: "boss", password: "nope" } })).status, 401);
  assert.equal(backend.telegram.length, 0, "noto'g'ri parolda kod yuborilmaydi");

  const login = await send({ body: { action: "login", username: "boss", password: "correct horse" } });
  assert.equal(login.headers["set-cookie"], undefined);
  assert.equal(login.body.data.sentTo, 1);
  const sent = backend.telegram.filter((c) => c.method === "sendMessage").map((c) => String(c.body.chat_id));
  assert.deepEqual(sent, [ADMIN], "kod faqat panel egasiga boradi");
  const code = codeFor(backend, ADMIN);
  assert.ok(!JSON.stringify(login.body).includes(code));
  assert.ok(![...backend.rows.values()].some((row) => JSON.stringify(row.value).includes(code)), "kod bazada ochiq turmaydi");

  const { loginId } = login.body.data;
  const ok = await send({ body: { action: "verify", loginId, code } });
  assert.equal(ok.body.data.name, `@admin${ADMIN}`);
  assert.match(ok.headers["set-cookie"], /^__Host-mlbb_panel=[\w-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
  const token = ok.headers["set-cookie"].split(/[=;]/)[1];
  assert.ok(![...backend.rows.keys()].some((key) => key.includes(token)), "token bazada faqat xesh");
  assert.equal((await send({ body: { action: "verify", loginId, code } })).status, 410);
});

test("panel: code and password attempts are limited", async () => {
  const backend = setup();
  const login = await send({ body: { action: "login", username: "boss", password: "correct horse" } });
  const { loginId } = login.body.data;
  const good = codeFor(backend, ADMIN);
  const wrong = good === "000001" ? "000002" : "000001";
  for (let left = 4; left >= 0; left -= 1) {
    const r = await send({ body: { action: "verify", loginId, code: wrong } });
    assert.deepEqual([r.status, r.body.left], [401, left]);
  }
  assert.equal((await send({ body: { action: "verify", loginId, code: good } })).status, 429);

  const statuses = [];
  for (let i = 0; i < 10; i += 1) statuses.push((await send({ headers: { "x-real-ip": "198.51.100.9" }, body: { action: "login", username: "boss", password: "x" } })).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 401, 401, 401, 429, 429]);
  assert.equal((await send({ headers: { "x-real-ip": "198.51.100.9" }, body: { action: "login", username: "boss", password: "correct horse" } })).status, 429);

  // IP sarlavhasini har safar almashtirish ham cheksiz urinish bermaydi.
  let last;
  for (let i = 0; i < 95; i += 1) last = await send({ headers: { "x-real-ip": `203.0.113.${i}` }, body: { action: "login", username: "boss", password: "x" } });
  assert.equal(last.status, 429);
});

test("panel: remember me, expiry, password change, removed admin and revocation", async () => {
  const backend = setup();
  const short = await signIn(backend);
  assert.ok(!/Max-Age/.test(short.setCookie));
  const long = await signIn(backend, { remember: true });
  assert.match(long.setCookie, /Max-Age=2592000/);

  const request = async (path, o = {}) => (await backend.fetchFn(`${SUPABASE}/rest/v1${path}`, { ...o, headers: { prefer: o.prefer }, body: o.body && JSON.stringify(o.body) })).json();
  const at = (extra) => createControlAuth({ request, adminIds: [ADMIN, SECOND], sendCode: async () => null, ...extra });
  const req = (cookie) => ({ headers: { cookie } });
  const hours13 = () => Date.now() + 13 * 3600e3;
  assert.equal(await at({ now: hours13 }).authenticate(req(short.cookie)), null);
  assert.ok(await at({ now: hours13 }).authenticate(req(long.cookie)));
  assert.equal(await at({ now: () => Date.now() + 31 * 86400e3 }).authenticate(req(long.cookie)), null);
  assert.equal(await at({ env: { ...process.env, ADMIN_PANEL_PASSWORD: "changed" } }).authenticate(req(long.cookie)), null);
  assert.equal(await at({ adminIds: [SECOND] }).authenticate(req(long.cookie)), null);

  const list = await send({ cookie: short.cookie, body: { action: "sessions" } });
  assert.equal(list.body.data.sessions.length, 2);
  const other = list.body.data.sessions.find((s) => !s.current);
  await send({ cookie: short.cookie, body: { action: "session_revoke", id: other.id } });
  assert.equal((await send({ cookie: long.cookie, body: { action: "overview" } })).status, 401);
  const out = await send({ cookie: short.cookie, body: { action: "logout" } });
  assert.match(out.headers["set-cookie"], /Max-Age=0/);
  assert.equal((await send({ cookie: short.cookie, body: { action: "overview" } })).status, 401);
});

test("panel: every action needs a session, and the CSRF header", async () => {
  const backend = setup();
  for (const action of ["overview", "toggle", "sync_menu", "servers", "stats", "reviews", "review_update", "review_delete", "review_test", "sessions", "session_revoke", "logout"]) {
    assert.equal((await send({ body: { action, bot: "beta", feature: "bot", enabled: false } })).status, 401, action);
  }
  const { cookie } = await signIn(backend);
  const forged = await send({ cookie, headers: { "x-panel": undefined }, body: { action: "toggle", bot: "beta", feature: "redeem", enabled: false } });
  assert.equal(forged.status, 403);
  assert.ok(!backend.rows.has(BETA_KEY));
});

test("panel: a toggle changes only the chosen bot, is audited, and the shared one changes both", async () => {
  const backend = setup();
  backend.rows.set(PROD_KEY, { key: PROD_KEY, value: { change_email: false, device_logout: true } });
  const { cookie } = await signIn(backend);
  const toggle = (bot, feature, enabled) => send({ cookie, body: { action: "toggle", bot, feature, enabled } });

  assert.equal((await toggle("beta", "redeem", false)).status, 200);
  let { states } = (await send({ cookie, body: { action: "overview" } })).body.data;
  assert.equal(states.beta.redeem, false);
  assert.equal(states.prod.redeem, true);
  assert.equal(states.prod.change_email, false);
  const audit = backend.telegram.pop().body.text;
  assert.match(audit, /#admin/);
  assert.match(audit, /Beta/);

  assert.equal((await toggle("prod", "feedback", false)).status, 200);
  assert.equal(backend.rows.get(PROD_KEY).value.change_email, false, "boshqa kalitlar saqlanadi");

  assert.equal((await toggle("beta", "referral", false)).status, 200);
  ({ states } = (await send({ cookie, body: { action: "overview" } })).body.data);
  assert.deepEqual([states.prod.referral, states.beta.referral], [false, false]);

  for (const bad of [["other", "redeem", false], ["beta", "nope", false], ["beta", "redeem", "false"]]) assert.equal((await toggle(...bad)).status, 400);
});

test("panel: a database failure is an error, never a false 'enabled'", async () => {
  const backend = setup();
  const { cookie } = await signIn(backend);
  backend.state.failDb = true;
  assert.equal((await send({ cookie, body: { action: "overview" } })).status, 500);
  assert.equal((await send({ cookie, body: { action: "toggle", bot: "beta", feature: "bot", enabled: false } })).status, 500);
});

test("toggles: parallel changes to one bot do not overwrite each other", async () => {
  const backend = setup();
  const request = async (path, o = {}) => (await backend.fetchFn(`${SUPABASE}/rest/v1${path}`, { ...o, headers: { prefer: o.prefer }, body: o.body && JSON.stringify(o.body) })).json();
  await Promise.all(["redeem", "feedback", "inline"].map((id) => toggles.saveServiceToggle(request, BETA_KEY, id, false)));
  const { value } = backend.rows.get(BETA_KEY);
  assert.deepEqual([value.redeem, value.feedback, value.inline], [false, false, false]);
});

test("panel: servers talk through a signed, expiring request", async () => {
  const backend = setup();
  const { peerSignature } = control.__private;
  const ts = Date.now();
  const node = (body) => send({ headers: { "x-panel": undefined }, body: { action: "node_status", ...body } });
  assert.equal((await node({})).status, 401);
  assert.equal((await node({ ts, sig: peerSignature("node_sync_menu", ts) })).status, 401);
  assert.equal((await node({ ts: ts - 120000, sig: peerSignature("node_status", ts - 120000) })).status, 401);
  const good = await node({ ts, sig: peerSignature("node_status", ts) });
  assert.equal(good.body.data.webhook.host, "dev-mlbb.nurali.uz");
  assert.ok(!JSON.stringify(good.body).includes("test-token"));

  const { cookie } = await signIn(backend);
  const { servers } = (await send({ cookie, body: { action: "servers" } })).body.data;
  assert.equal(servers.find((s) => s.key === "beta").node.bot.username, "devcheckmlbbidBot");
  assert.equal(servers.find((s) => s.key === "prod").nodeError, "not_deployed");
  assert.ok(!JSON.stringify(backend.peers).includes("sb_secret_test"));
  const stats = (await send({ cookie, body: { action: "stats", range: "week" } })).body.data;
  assert.equal(stats.series.length, 14);
  assert.equal(stats.users.total, 7);
});

test("panel: reviews are listed, edited, deleted and restored, with an audit entry for real changes only", async () => {
  const backend = setup();
  for (let id = 1; id <= 25; id += 1) backend.reviews.push({ id, service: id % 2 ? "unbind" : "change_email", user_id: 11, first_name: "Ali <b>", rating: 5, comment: "Zo'r", hidden: false, rated_at: "2026-12-30T10:00:00Z" });
  const { cookie } = await signIn(backend);
  const call = (action, body) => send({ cookie, body: { action, ...body } });

  const first = (await call("reviews", {})).body.data;
  assert.deepEqual([first.items.length, first.hasMore, first.items[0].username, first.items[0].anonymous], [20, true, "ali", true]);
  const rest = (await call("reviews", { offset: 20 })).body.data;
  assert.deepEqual([rest.items.length, rest.hasMore], [5, false]);
  assert.equal((await call("reviews", { service: "unbind" })).body.data.items.length, 13);

  const audits = () => backend.telegram.filter((c) => /#izoh/.test(c.body?.text || "")).map((c) => c.body.text);
  const edited = await call("review_update", { id: "1", rating: 2, comment: " Sekin ishladi " });
  assert.deepEqual([edited.body.data.rating, edited.body.data.comment], [2, "Sekin ishladi"]);
  assert.match(audits()[0], /5 → <b>2<\/b>[\s\S]*Zo'r[\s\S]*Sekin ishladi/);
  await call("review_update", { id: "1", rating: 2, comment: "Sekin ishladi" });
  assert.equal(audits().length, 1, "o'zgarish yo'q — jurnal ham yo'q");
  assert.equal((await call("review_update", { id: "1", rating: 2, comment: "" })).body.data.comment, null);

  assert.equal((await call("review_delete", { id: "1", deleted: true })).body.data.hidden, true);
  assert.deepEqual((await call("reviews", { deleted: true })).body.data.items.map((r) => r.id), ["1"]);
  assert.equal((await call("review_delete", { id: "1", deleted: false })).body.data.hidden, false);
  assert.equal(audits().length, 4);

  for (const [action, bad] of [
    ["review_update", { id: "1", rating: 6, comment: "" }], ["review_update", { id: "1", rating: "5", comment: "" }], ["review_update", { id: "1", rating: 5 }],
    ["review_update", { id: "1", rating: 5, comment: "a".repeat(501) }], ["review_update", { id: "1&x=1", rating: 5, comment: "" }],
    ["review_delete", { id: "1" }], ["reviews", { service: "x" }], ["reviews", { offset: -1 }], ["review_test", { bot: "x" }],
  ]) assert.equal((await call(action, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call("review_delete", { id: "99", deleted: true })).status, 404);
});

test("panel: a test rating request goes only to the panel owner, from the chosen bot", async () => {
  const backend = setup();
  const { cookie } = await signIn(backend);
  assert.equal((await send({ cookie, body: { action: "review_test", bot: "beta" } })).status, 200);
  const message = backend.telegram.pop().body;
  assert.equal(String(message.chat_id), ADMIN);
  assert.match(JSON.stringify(message.reply_markup), /rv:1:5/);
  assert.ok(message.reply_markup.inline_keyboard[0].every((b) => b.icon_custom_emoji_id === "5897692655273383739"));
  assert.equal(backend.peers.length, 0);

  const { peerSignature } = control.__private;
  const node = (action, ts = Date.now()) => send({ headers: { "x-panel": undefined }, body: { action, ts, sig: peerSignature(action, ts) } });
  assert.equal((await node("node_review_invite_test")).body.data.sent, true);
  const invite = backend.telegram.pop().body;
  assert.equal(String(invite.chat_id), ADMIN);
  assert.match(invite.text, /Sizdan 1 daqiqa[\s\S]*«Platformani uzish» xizmatini baholang/);
  const before = backend.telegram.length;
  assert.equal((await node("node_review_invite")).body.data.error, "prod_only");
  assert.equal(backend.telegram.length, before, "beta bot mijozlarga yozmaydi");

  backend.state.peer = () => new Response(JSON.stringify({ ok: true, data: { sent: true } }));
  assert.equal((await send({ cookie, body: { action: "review_test", bot: "prod" } })).status, 200);
  assert.equal(backend.peers[0].action, "node_review_test");
  assert.equal((await send({ headers: { "x-panel": undefined }, body: { action: "node_review_test" } })).status, 401, "imzosiz yuborilmaydi");
});

test("panel: the page has a strict CSP and no inline handlers it would block", async () => {
  setup();
  const page = await send({ method: "GET" });
  const csp = page.headers["content-security-policy"];
  const nonce = /'nonce-([^']+)'/.exec(csp)[1];
  assert.match(csp, /frame-ancestors 'none'/);
  const scripts = page.body.match(/<script[^>]*>/g);
  assert.ok(scripts.length > 0 && scripts.every((tag) => tag.includes(`nonce="${nonce}"`)));
  assert.ok(!/\son(click|change|input|load|error|submit)=/i.test(page.body));
  for (const [, code] of page.body.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Function(code));
  assert.ok(!page.body.includes("telegram.org"));
});

test("bot: a switched-off function stops at the next update, and works again once on", async (t) => {
  const backend = setup();
  const now = { value: Date.now() };
  t.mock.method(Date, "now", () => now.value);
  const set = (value) => {
    backend.rows.set(BETA_KEY, { key: BETA_KEY, value });
    now.value += 2100; // bot holatni ko'pi bilan 2 soniya eslab turadi
  };
  let updateId = 1;
  async function message(text, userId = 555000) {
    backend.telegram.length = 0;
    updateId += 1;
    const res = { status() { return this; }, json() { return this; }, send() { return this; }, setHeader() { return this; } };
    await bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body: {
      update_id: updateId,
      message: { message_id: updateId, date: Math.floor(now.value / 1000), text, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "T", language_code: "uz" } },
    } }, res);
    return backend.telegram.filter((c) => /^(send|edit)/.test(c.method) && String(c.body.chat_id) === String(userId)).map((c) => c.body);
  }
  const uz = require("../api/locales/uz.json");
  const plain = (s) => String(s).replace(/<[^>]+>/g, "").trim();
  const says = (messages, key) => messages.some((m) => plain(m.text) === plain(uz[key]));

  set({ feedback: false, mandatory: false });
  assert.ok(says(await message("/feedback"), "svc_paused"));
  set({ feedback: true, mandatory: false });
  const on = await message("/feedback");
  assert.ok(on.length && !says(on, "svc_paused"));

  set({ bot: false, mandatory: false });
  assert.ok(says(await message("/start"), "bot_paused"));
  const admin = await message("/start", Number(ADMIN));
  assert.ok(admin.length && !says(admin, "bot_paused"), "admin botni sinab ko'ra oladi");
});
