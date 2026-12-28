const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");

const arena = require("../api/_mlbb-arena.js");

const ARENA = "https://arena.example.test/api";
const MINIAPP = "https://mini.example.test/api/account";
const BOT_TOKEN = "123456:test-token";
const LINK_SECRET = "test-link-secret";

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    setHeader(key, value) { this.headers[key] = value; return this; },
    json(payload) { this.body = payload; return this; },
    send(payload) { this.body = typeof payload === "string" && this.headers["Content-Type"] === "application/json" ? JSON.parse(payload) : payload; return this; },
  };
}

function signInitData(user, { token = BOT_TOKEN, authDate = Math.floor(Date.now() / 1000) } = {}) {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: "AAE-test", user: JSON.stringify(user) });
  const dataCheckString = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex"));
  return params.toString();
}

// Supabase RPC'larining xotiradagi soxta versiyasi (user_accounts + ML ulanish).
function createFakeSupabase() {
  const rows = [];
  const calls = [];
  const balances = new Map();
  const settings = new Map();
  const walletAdjustments = [];
  let nextId = 100;
  const own = (args) => rows.find((r) => String(r.id) === String(args.p_row_id) && String(r.user_id) === String(args.p_user_id));

  function rpc(name, args) {
    calls.push({ name, args });

    switch (name) {
      case "add_user_account": {
        if (rows.some((r) => r.account_id === args.p_account_id && r.zone_id === args.p_zone_id)) {
          return { ok: false, error: "already_exists" };
        }
        const row = { id: nextId++, user_id: String(args.p_user_id), account_id: args.p_account_id, zone_id: args.p_zone_id, ml_token: null, ml_nickname: null, ml_linked_at: null };
        rows.push(row);
        return { ok: true, id: row.id, account_id: row.account_id, zone_id: row.zone_id };
      }
      case "list_user_accounts":
        return rows
          .filter((r) => r.user_id === String(args.p_user_id))
          .map((r) => ({ id: r.id, account_id: r.account_id, zone_id: r.zone_id, ml_linked: r.ml_token !== null, ml_nickname: r.ml_nickname, ml_linked_at: r.ml_linked_at }));
      case "set_user_account_ml_link": {
        const row = own(args);
        if (!row) return { ok: false, error: "not_found" };
        Object.assign(row, { ml_token: args.p_token, ml_nickname: args.p_nickname, ml_linked_at: "2026-10-02T10:00:00Z" });
        return { ok: true };
      }
      case "get_user_account_ml_link": {
        const row = own(args);
        return row ? { ok: true, ...row } : { ok: false, error: "not_found" };
      }
      case "clear_user_account_ml_link": {
        const row = own(args);
        if (!row) return { ok: false, error: "not_found" };
        Object.assign(row, { ml_token: null, ml_nickname: null, ml_linked_at: null });
        return { ok: true };
      }
      case "remove_user_account": {
        const index = rows.findIndex((r) => r.user_id === String(args.p_user_id) && r.account_id === args.p_account_id && r.zone_id === args.p_zone_id);
        if (index === -1) return { ok: false, error: "not_found" };
        rows.splice(index, 1);
        return { ok: true };
      }
      case "get_reset_pw_quota":
      case "get_full_info_quota":
        return { remaining: 3 };
      case "wallet_get":
        return { ok: true, balance: balances.get(String(args.p_user_id)) || 0 };
      case "wallet_admin_adjust": {
        const userId = String(args.p_user_id);
        const balance = balances.get(userId) || 0;
        const nextBalance = balance + Number(args.p_delta);
        walletAdjustments.push({ userId, delta: Number(args.p_delta), note: args.p_note });
        if (nextBalance < 0) return { ok: false, error: "insufficient_funds", balance };
        balances.set(userId, nextBalance);
        return { ok: true, balance: nextBalance };
      }
      default:
        return null;
    }
  }

  return {
    rows,
    calls,
    settings,
    walletAdjustments,
    setBalance(userId, balance) { balances.set(String(userId), balance); },
    getBalance(userId) { return balances.get(String(userId)) || 0; },
    rpc,
  };
}

// Global fetch: Telegram, Supabase va Arena chaqiruvlarini yozib boradi.
function installFetch({ supabase, arenaHandler, resellerHandler }) {
  const telegram = [];
  const arenaCalls = [];
  const resellerCalls = [];
  const original = global.fetch;

  global.fetch = async (url, options = {}) => {
    const href = String(url);

    if (href.startsWith("https://api.telegram.org/")) {
      telegram.push({ method: href.split("/").pop(), payload: options.body ? JSON.parse(options.body) : {} });
      return jsonResponse({ ok: true, result: { message_id: telegram.length } });
    }

    if (href.startsWith("https://testproject.supabase.co/rest/v1")) {
      const path = href.slice("https://testproject.supabase.co/rest/v1".length);
      if (path.startsWith("/rpc/")) {
        const name = decodeURIComponent(path.slice(5).split("?")[0]);
        const data = supabase.rpc(name, options.body ? JSON.parse(options.body) : {});
        return new Response(data === null ? "" : JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (path.startsWith("/reseller_service_events") && options.method === "POST") {
        (supabase.serviceEvents ||= []).push(JSON.parse(options.body));
        return jsonResponse([]);
      }
      if (path.startsWith("/bot_usage_events") && options.method === "POST") {
        (supabase.usageEvents ||= []).push(JSON.parse(options.body));
        return jsonResponse([]);
      }
      if (path.startsWith("/bot_settings")) {
        const parsed = new URL(href);
        if (options.method === "POST") {
          const setting = JSON.parse(options.body);
          supabase.settings.set(setting.key, setting.value);
          return jsonResponse([]);
        }
        const rawKey = String(parsed.searchParams.get("key") || "");
        if (rawKey.startsWith("in.(")) {
          const keys = rawKey.slice(4, -1).split(",").map((k) => k.replace(/^"|"$/g, ""));
          return jsonResponse(keys.filter((k) => supabase.settings.has(k)).map((k) => ({ key: k, value: supabase.settings.get(k) })));
        }
        const key = rawKey.replace(/^eq\./, "");
        const value = supabase.settings.get(key);
        return jsonResponse(value ? [{ key, value }] : []);
      }
      return jsonResponse([]);
    }

    if (href.startsWith("https://api.jebray.com/reseller/v1/logout") || href.startsWith("https://api.jebray.com/reseller/v1/changeemail") || href.startsWith("https://api.jebray.com/reseller/v1/unbind/")) {
      const call = {
        method: options.method || "GET",
        url: href,
        headers: options.headers || {},
        body: options.body ? JSON.parse(options.body) : null,
      };
      resellerCalls.push(call);
      return resellerHandler ? resellerHandler(call) : jsonResponse({ success: true });
    }

    if (href.startsWith(ARENA)) {
      const parsed = new URL(href);
      const call = {
        method: options.method || "GET",
        path: parsed.pathname.replace(/^\/api/, ""),
        query: Object.fromEntries(parsed.searchParams),
        body: options.body ? JSON.parse(options.body) : null,
        auth: options.headers?.Authorization || null,
      };
      arenaCalls.push(call);
      return arenaHandler(call);
    }

    return jsonResponse({});
  };

  return { telegram, arenaCalls, resellerCalls, restore: () => { global.fetch = original; } };
}

function loadBot({ deviceLogoutEnabled = false, changeEmailEnabled = false, unbindEnabled = false } = {}) {
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  process.env.TELEGRAM_WEBHOOK_SECRET = "test-secret";
  process.env.SUPPORT_USERNAME = "Ksava_org";
  process.env.ADMIN_IDS = "5081175125";
  process.env.SUPABASE_URL = "https://testproject.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test-role-key";
  process.env.MLBB_ARENA_API_URL = ARENA;
  process.env.MLBB_LINK_SECRET = LINK_SECRET;
  process.env.ACCOUNT_MINIAPP_URL = MINIAPP;
  process.env.JEBRAY_DEVICE_LOGOUT_ENABLED = deviceLogoutEnabled ? "true" : "false";
  process.env.JEBRAY_CHANGE_EMAIL_ENABLED = changeEmailEnabled ? "true" : "false";
  process.env.JEBRAY_UNBIND_ENABLED = unbindEnabled ? "true" : "false";
  delete process.env.SUPABASE_SERVICE_KEY;
  delete process.env.MAIN_GROUP_ID;
  delete global.__MLBB_BOT_STATS__;
  delete require.cache[require.resolve("../api/bot.js")];
  return require("../api/bot.js");
}

function loadAccountApp({ deviceLogoutEnabled = false, changeEmailEnabled = false, unbindEnabled = false } = {}) {
  process.env.TELEGRAM_BOT_TOKEN = BOT_TOKEN;
  process.env.TELEGRAM_BOT_USERNAME = "checkmlbbidBot";
  process.env.SUPABASE_URL = "https://testproject.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test-role-key";
  process.env.MLBB_ARENA_API_URL = ARENA;
  process.env.MLBB_LINK_SECRET = LINK_SECRET;
  process.env.JEBRAY_DEVICE_LOGOUT_ENABLED = deviceLogoutEnabled ? "true" : "false";
  process.env.JEBRAY_CHANGE_EMAIL_ENABLED = changeEmailEnabled ? "true" : "false";
  process.env.JEBRAY_UNBIND_ENABLED = unbindEnabled ? "true" : "false";
  process.env.JEBRAY_RESELLER_API_KEY = "test-jebray-reseller-key";
  process.env.JEBRAY_RESELLER_API_URL = "https://api.jebray.com";
  delete require.cache[require.resolve("../api/account.js")];
  return require("../api/account.js");
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

async function sendUpdate(bot, body) {
  await bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body }, createRes());
  await flush();
}

function textUpdate(updateId, userId, text) {
  return {
    update_id: updateId,
    message: { message_id: updateId, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Ali" }, text },
  };
}

function callbackUpdate(updateId, userId, data) {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb-${updateId}`,
      from: { id: userId, first_name: "Ali" },
      message: { message_id: 500 + updateId, chat: { id: userId, type: "private" }, from: { id: 1 }, text: "old" },
      data,
    },
  };
}

function lastText(telegram) {
  return [...telegram].reverse().find((c) => typeof c.payload.text === "string");
}

function buttonsOf(call) {
  return call?.payload?.reply_markup?.inline_keyboard?.flat() || [];
}

const SAMPLE_INFO = { avatar: "https://img.example.test/a.jpg", name: "Lily•°", level: 150, rank_level: 168, history_rank_level: 240, reg_country: "uz", roleId: 1006613098, zoneId: 13019 };
const SAMPLE_STATS = {
  wc: 188, tc: 308, as: 762.3552, gt: 77.95, mvpc: 73, wsc: 11,
  hk: { v: 25, ts: 1672500616, hid: 84, hid_e: { id: 84, n: "Ling", ix: "https://img.example.test/ling.png" } },
  ms: { v: 1330, ts: 1715555863, hid: 84, hid_e: { id: 84, n: "Ling", ix: "" } },
};

function defaultArenaHandler(call) {
  if (call.path === "/user/auth/send-vc") return jsonResponse({ code: 0, data: "", msg: "ok" });
  if (call.path === "/user/auth/login") {
    return call.body.vc === 1234
      ? jsonResponse({ code: 0, data: { jwt: "jwt-abc", token: "tok", roleid: call.body.role_id, zoneid: call.body.zone_id, time: 1 }, msg: "ok" })
      : jsonResponse({ status: "error", code: "INTERNAL_SERVER_ERROR", details: { type: "ResponseValidationError" } }, 500);
  }
  if (call.path === "/user/auth/logout") return jsonResponse({ code: 0, data: "", msg: "ok" });
  if (call.auth !== "Bearer jwt-abc") return jsonResponse({ code: 1002, data: null, message: "auth is empty" });
  if (call.path === "/user/info") return jsonResponse({ code: 0, data: SAMPLE_INFO, msg: "ok" });
  if (call.path === "/user/stats") return jsonResponse({ code: 0, data: SAMPLE_STATS, message: "Success" });
  if (call.path === "/user/season") return jsonResponse({ code: 0, data: { sids: [40, 39] } });
  if (call.path === "/user/privacy/settings") return jsonResponse({ code: 0, data: { popup_shown: true, privacy: false } });
  if (call.path === "/user/matches") return jsonResponse({ code: 0, data: { pageInfo: { nextCursor: "77", hasNext: true, count: 1 }, result: [{ sid: 40, bid_s: "4132717739868068534", hid: 17, k: 14, d: 1, a: 11, res: 1 }] } });
  return jsonResponse({ code: 0, data: {} });
}

// ---------------------------------------------------------------------------
// _mlbb-arena.js
// ---------------------------------------------------------------------------
test("arena: send-vc posts numeric role/zone and maps code -20007 to send_failed", async () => {
  const seen = [];
  const client = arena.createArenaClient({
    baseUrl: ARENA,
    fetchImpl: async (url, options) => {
      seen.push({ url, body: JSON.parse(options.body) });
      return seen.length === 1 ? jsonResponse({ code: 0, data: "", msg: "ok" }) : jsonResponse({ code: -20007, msg: "", data: "" });
    },
  });

  assert.deepEqual(await client.sendVerificationCode("1006613098", "13019"), { ok: true });
  assert.equal(seen[0].url, `${ARENA}/user/auth/send-vc`);
  assert.deepEqual(seen[0].body, { role_id: 1006613098, zone_id: 13019 });

  await assert.rejects(client.sendVerificationCode("1006613098", "13019"), (error) => error.reason === "send_failed");
  await assert.rejects(client.sendVerificationCode("abc", "1"), (error) => error.reason === "invalid_input");
  assert.equal(seen.length, 2, "invalid ids must not reach the API");
});

test("arena: login returns jwt; wrong code (HTTP 500 ResponseValidationError) is invalid_code", async () => {
  const client = arena.createArenaClient({ baseUrl: ARENA, fetchImpl: async (url, options) => defaultArenaHandler({ path: "/user/auth/login", body: JSON.parse(options.body) }) });

  const session = await client.login("1006613098", "13019", "1234");
  assert.equal(session.jwt, "jwt-abc");
  assert.equal(session.roleId, "1006613098");

  await assert.rejects(client.login("1006613098", "13019", "9999"), (error) => error.reason === "invalid_code");
  await assert.rejects(client.login("1006613098", "13019", "12a4"), (error) => error.reason === "invalid_code");
});

test("arena: auth failures (HTTP 200 code 1002 and HTTP 401) are classified as unauthorized", async () => {
  const responses = [
    jsonResponse({ code: 1002, data: null, message: "auth is empty" }),
    jsonResponse({ status: "error", code: "UPSTREAM_REQUEST_FAILED", message: "x" }, 401),
    jsonResponse({ status: "error", code: "RATE_LIMITED" }, 429),
  ];
  const client = arena.createArenaClient({ baseUrl: ARENA, fetchImpl: async () => responses.shift() });

  await assert.rejects(client.getInfo("bad"), (error) => error.reason === "unauthorized");
  await assert.rejects(client.getStats("bad"), (error) => error.reason === "unauthorized");
  await assert.rejects(client.getSeasons("bad"), (error) => error.reason === "rate_limit");
});

test("arena: request timeout is reported as timeout and uses Bearer token + lang", async () => {
  let captured = null;
  const slow = arena.createArenaClient({
    baseUrl: ARENA,
    timeoutMs: 20,
    fetchImpl: (url, options) => new Promise((resolve, reject) => {
      captured = { url, options };
      options.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });

  await assert.rejects(slow.getInfo("jwt-1", "ru"), (error) => error.reason === "timeout");
  assert.equal(captured.options.headers.Authorization, "Bearer jwt-1");
  assert.match(captured.url, /lang=ru/);
  assert.equal(arena.toArenaLang("uz"), "en", "uzbek falls back to english");
});

test("arena: match/season/cursor params are validated before calling the API", async () => {
  let calls = 0;
  const client = arena.createArenaClient({ baseUrl: ARENA, fetchImpl: async () => { calls += 1; return jsonResponse({ code: 0, data: {} }); } });

  await assert.rejects(client.getMatches("t", { sid: "abc" }), (error) => error.reason === "invalid_input");
  await assert.rejects(client.getMatchDetail("t", { sid: 40, matchId: "../info" }), (error) => error.reason === "invalid_input");
  await assert.rejects(client.getMatchesByHero("t", { sid: 40, heroId: "x/y" }), (error) => error.reason === "invalid_input");
  assert.equal(calls, 0);
});

test("arena: tokens are sealed with AES-GCM and only open with the same secret", () => {
  const sealed = arena.sealArenaToken("jwt-secret-value", LINK_SECRET);
  assert.match(sealed, /^v1:/);
  assert.ok(!sealed.includes("jwt-secret-value"));
  assert.equal(arena.openArenaToken(sealed, LINK_SECRET), "jwt-secret-value");
  assert.equal(arena.openArenaToken(sealed, "other-secret"), null);
  assert.equal(arena.openArenaToken(`${sealed.slice(0, -2)}xx`, LINK_SECRET), null, "tampered ciphertext is rejected");
  assert.equal(arena.openArenaToken(arena.sealArenaToken("plain", ""), ""), "plain", "no secret → p1 fallback");
  assert.equal(arena.resolveLinkSecret({ SUPABASE_SERVICE_KEY: "svc" }), "svc");
  assert.equal(arena.resolveLinkSecret({ MLBB_LINK_SECRET: "own", SUPABASE_SERVICE_KEY: "svc" }), "own");
});

test("arena: Telegram initData signature, tampering and expiry", () => {
  const user = { id: 7700123, first_name: "Ali" };
  const initData = signInitData(user);
  const ok = arena.verifyTelegramInitData(initData, BOT_TOKEN);
  assert.equal(ok.ok, true);
  assert.equal(ok.user.id, 7700123);

  const tampered = initData.replace("7700123", "7700124");
  assert.equal(arena.verifyTelegramInitData(tampered, BOT_TOKEN).ok, false);
  assert.equal(arena.verifyTelegramInitData(initData, "999:other").ok, false, "other bot token");
  assert.equal(arena.verifyTelegramInitData(signInitData(user, { authDate: 1000 }), BOT_TOKEN).error, "expired");
  assert.equal(arena.verifyTelegramInitData("", BOT_TOKEN).ok, false);
});

test("arena: rank_level star totals map to MLBB rank names", () => {
  const label = (level) => arena.formatRankLevel(level)?.label;
  assert.equal(label(1), "Warrior III ★0");
  assert.equal(label(10), "Warrior I ★2");
  assert.equal(label(88), "Epic III ★0");
  assert.equal(label(135), "Legend I ★5");
  assert.equal(label(136), "Mythic ★0");
  assert.equal(label(161), "Mythical Honor ★25");
  assert.equal(label(186), "Mythical Glory ★50");
  assert.equal(label(240), "Mythical Immortal ★104");
  assert.equal(arena.formatRankLevel(0), null);
  assert.equal(arena.formatRankLevel("abc"), null);
});

// ---------------------------------------------------------------------------
// Bot oqimi
// ---------------------------------------------------------------------------
test("bot: adding an account asks 'Mobile Legendsga ham ulaysizmi?' with Ha / Yo'q", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot();
    const userId = 7700123;
    await sendUpdate(bot, callbackUpdate(1, userId, "profile_add"));
    await sendUpdate(bot, textUpdate(2, userId, "1006613098 (13019)"));

    const ask = net.telegram.find((c) => c.method === "sendMessage" && /Mobile Legends'ga ham ulaysizmi/.test(c.payload.text || ""));
    assert.ok(ask, "ask post expected");
    const buttons = buttonsOf(ask);
    // Emoji premium ikonkaga o'tadi, rang emojidan: ✅ — yashil, ❌ — qizil.
    assert.deepEqual(buttons.map((b) => b.text), ["Ha", "Yo'q"]);
    assert.deepEqual(buttons.map((b) => b.style), ["success", "danger"]);
    assert.ok(buttons.every((b) => /^\d+$/.test(b.icon_custom_emoji_id)));
    assert.equal(buttons[0].callback_data, `ml_link:${supabase.rows[0].id}`);
    assert.equal(buttons[1].callback_data, "ml_link_no");
    assert.equal(net.arenaCalls.length, 0, "nothing is sent to the game before the user agrees");

    await sendUpdate(bot, callbackUpdate(3, userId, "ml_link_no"));
    assert.match(lastText(net.telegram).payload.text, /Yaxshi/);
  } finally {
    net.restore();
  }
});

test("bot: Ha → in-game code → login stores sealed token and shows account summary + Mening akkauntim", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot();
    const userId = 7700124;
    const rowId = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "1006613098", p_zone_id: "13019" }).id;

    await sendUpdate(bot, callbackUpdate(10, userId, `ml_link:${rowId}`));
    const sendVc = net.arenaCalls.find((c) => c.path === "/user/auth/send-vc");
    assert.deepEqual(sendVc.body, { role_id: 1006613098, zone_id: 13019 });
    assert.match(lastText(net.telegram).payload.text, /Tasdiqlash kodi yuborildi/);

    await sendUpdate(bot, textUpdate(11, userId, "12 34"));
    const login = net.arenaCalls.find((c) => c.path === "/user/auth/login");
    assert.deepEqual(login.body, { role_id: 1006613098, zone_id: 13019, vc: 1234 });

    const saved = supabase.calls.find((c) => c.name === "set_user_account_ml_link");
    assert.ok(saved, "session must be saved");
    assert.equal(String(saved.args.p_row_id), String(rowId));
    assert.match(saved.args.p_token, /^v1:/, "jwt is stored encrypted");
    assert.equal(arena.openArenaToken(saved.args.p_token, LINK_SECRET), "jwt-abc");
    assert.equal(saved.args.p_nickname, "Lily•°");

    const summary = net.telegram.find((c) => /Mobile Legends akkaunti ulandi/.test(c.payload.text || ""));
    assert.ok(summary, "summary expected");
    assert.match(summary.payload.text, /Lily•°/);
    assert.match(summary.payload.text, /Mythical Honor ★32/);
    assert.match(summary.payload.text, /Mythical Immortal ★104/);
    assert.match(summary.payload.text, /308/);
    assert.match(summary.payload.text, /61\.0%/);
    assert.match(summary.payload.text, /Ling — <b>25<\/b>/);
    assert.ok(!summary.payload.text.includes("jwt-abc"), "token never leaks into messages");
    const webApp = buttonsOf(summary).find((b) => b.web_app);
    assert.equal(webApp.web_app.url, MINIAPP);
    assert.equal(webApp.text, "🎮 Mening akkauntim");

    // Profil: ulangan akkaunt postda belgilanadi; tugma — faqat balansni to'ldirish (kabinet).
    await sendUpdate(bot, callbackUpdate(12, userId, "my_profile"));
    const profile = lastText(net.telegram);
    assert.match(profile.payload.text, /ulangan Lily•°/);
    assert.deepEqual(buttonsOf(profile).map((b) => b.web_app?.url), [`${MINIAPP}?view=cabinet&open=topup`]);
  } finally {
    net.restore();
  }
});

test("bot: wrong codes are limited to 5 attempts, resend has a cooldown", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot();
    const userId = 7700125;
    const rowId = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "13100313", p_zone_id: "2013" }).id;

    await sendUpdate(bot, callbackUpdate(20, userId, `ml_link:${rowId}`));
    await sendUpdate(bot, callbackUpdate(21, userId, `ml_link:${rowId}`));
    assert.equal(net.arenaCalls.filter((c) => c.path === "/user/auth/send-vc").length, 1, "resend inside cooldown must not hit the API");
    assert.match(lastText(net.telegram).payload.text, /soniya kuting/);

    for (let i = 0; i < 4; i += 1) {
      await sendUpdate(bot, textUpdate(30 + i, userId, "0000"));
      assert.match(lastText(net.telegram).payload.text, new RegExp(`Yana <b>${4 - i}</b> ta urinish`));
    }

    await sendUpdate(bot, textUpdate(40, userId, "0000"));
    assert.match(lastText(net.telegram).payload.text, /Urinishlar soni tugadi/);

    // Rejim yopildi — endi "1234" kod sifatida qabul qilinmaydi.
    await sendUpdate(bot, textUpdate(41, userId, "1234"));
    assert.equal(net.arenaCalls.filter((c) => c.path === "/user/auth/login").length, 5);
    assert.ok(!supabase.calls.some((c) => c.name === "set_user_account_ml_link"));
  } finally {
    net.restore();
  }
});

test("bot: text that is not a code leaves code mode; unknown accounts cannot be linked", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot();
    const userId = 7700126;
    const rowId = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "22223333", p_zone_id: "5001" }).id;
    const foreignRow = supabase.rpc("add_user_account", { p_user_id: 999, p_account_id: "44445555", p_zone_id: "5002" }).id;

    await sendUpdate(bot, callbackUpdate(50, userId, `ml_link:${foreignRow}`));
    assert.match(lastText(net.telegram).payload.text, /Akkaunt topilmadi/);
    assert.equal(net.arenaCalls.length, 0, "someone else's account row is rejected");

    await sendUpdate(bot, callbackUpdate(51, userId, `ml_link:${rowId}`));
    await sendUpdate(bot, textUpdate(52, userId, "salom"));
    await sendUpdate(bot, textUpdate(53, userId, "1234"));
    assert.equal(net.arenaCalls.filter((c) => c.path === "/user/auth/login").length, 0);
  } finally {
    net.restore();
  }
});

test("bot: send-vc failure shows a friendly error with retry; old ml_link_menu callback still works", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: (call) => (call.path === "/user/auth/send-vc" ? jsonResponse({ code: -20007, msg: "", data: "" }) : defaultArenaHandler(call)),
  });

  try {
    const bot = loadBot();
    const userId = 7700127;
    const rowId = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "66667777", p_zone_id: "5003" }).id;

    await sendUpdate(bot, callbackUpdate(60, userId, "my_profile"));
    // Profil postida faqat "Balansni to'ldirish"; eski "ml_link_menu" callback'i baribir ishlaydi.
    assert.deepEqual(buttonsOf(lastText(net.telegram)).map((b) => b.web_app?.url), [`${MINIAPP}?view=cabinet&open=topup`]);

    await sendUpdate(bot, callbackUpdate(61, userId, "ml_link_menu"));
    assert.ok(buttonsOf(lastText(net.telegram)).some((b) => b.callback_data === `ml_link:${rowId}`));

    await sendUpdate(bot, callbackUpdate(62, userId, `ml_link:${rowId}`));
    const failure = lastText(net.telegram);
    assert.match(failure.payload.text, /Kod yuborilmadi/);
    assert.ok(buttonsOf(failure).some((b) => b.callback_data === `ml_link:${rowId}`));
  } finally {
    net.restore();
  }
});

test("bot: removing a linked account logs the game session out first", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot();
    const userId = 7700128;
    const rowId = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "88889999", p_zone_id: "5004" }).id;
    supabase.rpc("set_user_account_ml_link", { p_user_id: userId, p_row_id: rowId, p_token: arena.sealArenaToken("jwt-abc", LINK_SECRET), p_nickname: "Z" });

    await sendUpdate(bot, callbackUpdate(70, userId, `profile_unlink:${rowId}`));
    const logout = net.arenaCalls.find((c) => c.path === "/user/auth/logout");
    assert.ok(logout, "arena logout expected");
    assert.equal(logout.auth, "Bearer jwt-abc");
    assert.equal(supabase.rows.length, 0);
  } finally {
    net.restore();
  }
});

test("bot: ML locale keys exist in every language", () => {
  const bot = loadBot();
  const { translations } = bot.__private;
  const keys = Object.keys(translations.uz).filter((key) => key.startsWith("ml_") || key === "label_ml_link");
  assert.ok(keys.length > 30);
  for (const lang of ["ru", "en"]) {
    for (const key of keys) {
      assert.ok(translations[lang][key], `${lang}.${key} missing`);
    }
  }
});

test("bot: code mode string fits the 32-char DO limit", () => {
  const { buildMlCodeMode, parseMlCodeMode } = loadBot().__private;
  const mode = buildMlCodeMode("9223372036854775807", 4, Date.UTC(2030, 0, 1));
  assert.ok(mode.length <= 32, mode);
  assert.deepEqual(parseMlCodeMode(mode), { rowId: "9223372036854775807", attempts: 4, sentAt: Date.UTC(2030, 0, 1) });
  assert.equal(parseMlCodeMode("profile_add"), null);
});

test("bot: device logout command explains the steps, price and balance, then opens the Mini App", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot({ deviceLogoutEnabled: true });
    const userId = 7700199;
    supabase.setBalance(userId, 30000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 27000 });
    await sendUpdate(bot, textUpdate(90, userId, "/device_logout"));
    const message = lastText(net.telegram);
    const text = message.payload.text;
    const button = buttonsOf(message).find((item) => item.web_app);

    assert.match(text, /1\. [\s\S]*2\. [\s\S]*3\. [\s\S]*4\. [\s\S]*5\. /, "numbered steps");
    assert.match(text, /27 000/);
    assert.match(text, /30 000/);
    assert.ok(text.includes("Mini App"));
    assert.ok(button);
    const target = new URL(button.web_app.url);
    assert.equal(target.origin, "https://mini.example.test");
    assert.equal(target.searchParams.get("view"), "device_logout");
    assert.ok(!text.includes("password"));
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("bot: low balance sends the user to top up the missing amount (device logout and change email)", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot({ deviceLogoutEnabled: true, changeEmailEnabled: true });
    const userId = 7700197;
    supabase.setBalance(userId, 4000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000, changeEmailPrice: 30000 });

    await sendUpdate(bot, textUpdate(92, userId, "/device_logout"));
    let message = lastText(net.telegram);
    let button = buttonsOf(message).find((item) => item.web_app);
    assert.match(message.payload.text, /21 000/);
    assert.equal(new URL(button.web_app.url).searchParams.get("view"), "cabinet");
    assert.equal(new URL(button.web_app.url).searchParams.get("open"), "topup");
    assert.equal(new URL(button.web_app.url).searchParams.get("need"), "21000");

    // Klaviatura tugmasi (oddiy matn) buyruq bilan bir xil ishlaydi.
    const { t } = { t: (key) => JSON.parse(require("node:fs").readFileSync(require.resolve("../api/locales/uz.json"), "utf8"))[key] };
    await sendUpdate(bot, textUpdate(93, userId, t("btn_change_email")));
    message = lastText(net.telegram);
    button = buttonsOf(message).find((item) => item.web_app);
    assert.match(message.payload.text, /1\. [\s\S]*5\. /);
    assert.match(message.payload.text, /26 000/);
    assert.equal(new URL(button.web_app.url).searchParams.get("need"), "26000");
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("bot: a service paused in the admin panel answers 'temporarily unavailable' for everyone", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const bot = loadBot({ deviceLogoutEnabled: true, changeEmailEnabled: true });
    const uz = JSON.parse(require("node:fs").readFileSync(require.resolve("../api/locales/uz.json"), "utf8"));
    const userId = 7700301;
    supabase.setBalance(userId, 90000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000, changeEmailPrice: 25000 });
    supabase.settings.set("service_toggles:123456", { device_logout: false });

    for (const [id, text] of [[301, "/device_logout"], [302, uz.btn_device_logout], [303, "/device_logout"]]) {
      await sendUpdate(bot, textUpdate(id, id === 303 ? 5081175125 : userId, text));
      const message = lastText(net.telegram);
      assert.match(message.payload.text, /vaqtincha mavjud emas, tez orada qayta yoqiladi/);
      assert.ok(!buttonsOf(message).some((item) => item.web_app), "no Mini App button while paused");
    }

    // Boshqa xizmat ishlayveradi.
    await sendUpdate(bot, textUpdate(304, userId, "/change_email"));
    let message = lastText(net.telegram);
    assert.equal(new URL(buttonsOf(message).find((item) => item.web_app).web_app.url).searchParams.get("view"), "change_email");

    // Boshqa bot (beta/prod) kaliti bu botga ta'sir qilmaydi.
    supabase.settings.set("service_toggles:123456", { device_logout: true });
    supabase.settings.set("service_toggles:999999", { device_logout: false });
    await sendUpdate(bot, textUpdate(305, userId, "/device_logout"));
    message = lastText(net.telegram);
    assert.equal(new URL(buttonsOf(message).find((item) => item.web_app).web_app.url).searchParams.get("view"), "device_logout");
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("account app: paused services refuse bootstrap and every step; cabinet lists them with state", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true, changeEmailEnabled: true });
    const userId = 8800401;
    supabase.setBalance(userId, 90000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000, changeEmailPrice: 27000 });
    supabase.settings.set("service_toggles:123456", { device_logout: false, change_email: false });
    const initData = signInitData({ id: userId });

    const dl = await callAccount(app, { action: "dl_bootstrap", initData });
    assert.deepEqual([dl.body.enabled, dl.body.paused], [false, true]);
    const ce = await callAccount(app, { action: "ce_bootstrap", initData });
    assert.deepEqual([ce.body.enabled, ce.body.paused], [false, true]);
    assert.equal((await callAccount(app, { action: "bootstrap", initData })).body.deviceLogoutEnabled, false);

    const send = await callAccount(app, { action: "device_logout", initData, type: "send-code", email: "a@example.test", password: "Pass1234" });
    assert.deepEqual([send.statusCode, send.body.error], [503, "service_paused"]);
    const final = await callAccount(app, { action: "device_logout", initData, type: "verify-code2", email: "a@example.test", code: "123456" });
    assert.deepEqual([final.statusCode, final.body.error], [503, "service_paused"]);
    const start = await callAccount(app, { action: "change_email", initData, step: "start", email: "a@example.test" });
    assert.deepEqual([start.statusCode, start.body.error], [503, "service_paused"]);
    assert.equal(net.resellerCalls.length, 0);

    const cabinet = await callAccount(app, { action: "cabinet", initData });
    assert.deepEqual(cabinet.body.services, [
      { id: "device_logout", enabled: false, price: 25000 },
      { id: "change_email", enabled: false, price: 27000 },
    ]);

    supabase.settings.set("service_toggles:123456", { device_logout: true, change_email: true });
    const on = await callAccount(app, { action: "dl_bootstrap", initData });
    assert.deepEqual([on.body.enabled, on.body.paused], [true, false]);
    assert.deepEqual((await callAccount(app, { action: "cabinet", initData })).body.services.map((x) => x.enabled), [true, true]);
  } finally {
    net.restore();
  }
});

test("account app: device logout and change email need enough balance at every paid step", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true, changeEmailEnabled: true });
    const userId = 8800402;
    supabase.setBalance(userId, 1000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000, changeEmailPrice: 25000 });
    const initData = signInitData({ id: userId });

    const v1 = await callAccount(app, { action: "device_logout", initData, type: "verify-code1", email: "a@example.test", code: "123456" });
    assert.deepEqual([v1.statusCode, v1.body.error], [402, "insufficient_funds"]);
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("account app: every device logout step lands in the service journal without secrets", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: (call) => call.body?.type === "verify-code1"
      ? new Response(JSON.stringify({ success: false, error: "Wrong verification code" }), { status: 400, headers: { "content-type": "application/json" } })
      : jsonResponse({ success: true }),
  });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 8800403;
    supabase.setBalance(userId, 90000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });
    const initData = signInitData({ id: userId, username: "journal_user", first_name: "Jurnal" });

    await callAccount(app, { action: "device_logout", initData, type: "send-code", email: "a@example.test", password: "Pass1234" });
    const bad = await callAccount(app, { action: "device_logout", initData, type: "verify-code1", email: "a@example.test", code: "111111" });
    assert.equal(bad.statusCode, 422);
    const done = await callAccount(app, { action: "device_logout", initData, type: "verify-code2", email: "a@example.test", code: "222222" });
    assert.equal(done.statusCode, 200);

    const events = supabase.serviceEvents || [];
    assert.deepEqual(events.map((e) => [e.service, e.step, e.status]), [
      ["device_logout", "send-code", "success"],
      ["device_logout", "verify-code1", "error"],
      ["device_logout", "verify-code2", "success"],
    ]);
    assert.deepEqual([events[1].reason, events[1].http_status, events[1].provider_status, events[1].provider_message], ["wrong_code", 422, 400, "Wrong verification code"]);
    assert.deepEqual([events[2].amount, events[2].email, events[2].username, events[2].first_name, events[2].user_id], [25000, "a@example.test", "journal_user", "Jurnal", String(userId)]);
    const raw = JSON.stringify(events);
    for (const secret of ["Pass1234", "111111", "222222"]) assert.equal(raw.includes(secret), false);
  } finally {
    net.restore();
  }
});

test("bot: change email command is beta-only and opens its own Mini App", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const userId = 7700196;
    supabase.setBalance(userId, 50000);
    const bot = loadBot({ changeEmailEnabled: true });
    await sendUpdate(bot, textUpdate(94, userId, "/change_email"));
    const message = lastText(net.telegram);
    const button = buttonsOf(message).find((item) => item.web_app);
    assert.equal(new URL(button.web_app.url).searchParams.get("view"), "change_email");

    const off = loadBot();
    await sendUpdate(off, textUpdate(97, userId, "/change_email"));
    assert.equal(buttonsOf(lastText(net.telegram)).some((item) => item.web_app), false);
  } finally {
    net.restore();
  }
});

test("bot: device logout command stays unavailable without the beta flag", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const bot = loadBot();
    const userId = 7700198;
    await sendUpdate(bot, textUpdate(91, userId, "/device_logout"));
    const message = lastText(net.telegram);
    assert.ok(message.payload.text.includes("beta"));
    assert.equal(buttonsOf(message).some((item) => item.web_app), false);
  } finally {
    net.restore();
  }
});

// ---------------------------------------------------------------------------
// Mini App backend (api/account.js)
// ---------------------------------------------------------------------------
async function callAccount(app, body, headers = {}) {
  const res = createRes();
  await app({ method: "POST", headers, query: {}, body }, res);
  return res;
}

test("account app: rejects requests without a valid Telegram signature", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const app = loadAccountApp();
    assert.equal((await callAccount(app, { action: "bootstrap" })).statusCode, 401);
    const forged = signInitData({ id: 1 }, { token: "999:attacker" });
    assert.equal((await callAccount(app, { action: "bootstrap", initData: forged })).statusCode, 401);
    assert.equal(supabase.calls.length, 0);

    const page = createRes();
    await app({ method: "GET", headers: {}, query: {} }, page);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /telegram-web-app\.js/);
  } finally {
    net.restore();
  }
});

test("device logout: own lightweight page and bootstrap — no Arena, no accounts needed", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const page = createRes();
    await app({ method: "GET", headers: {}, query: { view: "device_logout" } }, page);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /telegram-web-app\.js/);
    assert.match(page.body, /dl_bootstrap/);
    assert.match(page.body, /mlbb_dl_flow/);
    assert.doesNotMatch(page.body, /ArenaWeb/, "Arena client must not be injected into the device logout page");

    const userId = 8800111;
    supabase.setBalance(userId, 30000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });
    const boot = await callAccount(app, { action: "dl_bootstrap", initData: signInitData({ id: userId, language_code: "ru" }) });
    assert.equal(boot.statusCode, 200);
    assert.deepEqual(
      [boot.body.enabled, boot.body.price, boot.body.balance, boot.body.affordable, boot.body.botUsername],
      [true, 25000, 30000, true, "checkmlbbidBot"]
    );
    assert.ok(!JSON.stringify(boot.body).includes("test-jebray-reseller-key"));
    assert.equal(net.arenaCalls.length, 0);
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("device logout: old ?device_logout=1 links hand off to the new page", async () => {
  const net = installFetch({ supabase: createFakeSupabase(), arenaHandler: defaultArenaHandler });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const page = createRes();
    await app({ method: "GET", headers: {}, query: { device_logout: "1" } }, page);
    assert.match(page.body, /location\.replace\(location\.pathname \+ "\?view=device_logout"\)/);
    assert.doesNotMatch(page.body, /function renderDeviceLogout\b/);
  } finally {
    net.restore();
  }
});

test("bot: registering commands keeps the chat menu button on the command list", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const bot = loadBot();
    await sendUpdate(bot, textUpdate(98, 7700178, "/start"));
    let call;
    for (let i = 0; i < 50 && !call; i += 1) {
      call = net.telegram.find((c) => c.method === "setChatMenuButton");
      if (!call) await new Promise((r) => setTimeout(r, 5));
    }
    assert.ok(call, "setChatMenuButton must be called");
    assert.deepEqual(call.payload.menu_button, { type: "commands" });
  } finally {
    net.restore();
  }
});

test("bot: main menu shows service buttons as plain text buttons (bot explains first)", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const uz = JSON.parse(require("node:fs").readFileSync(require.resolve("../api/locales/uz.json"), "utf8"));
    const bot = loadBot({ deviceLogoutEnabled: true, changeEmailEnabled: true });
    const userId = 7700177;
    await sendUpdate(bot, textUpdate(95, userId, "/start"));
    const withKeyboard = [...net.telegram].reverse().find((c) => c.payload?.reply_markup?.keyboard);
    const buttons = withKeyboard.payload.reply_markup.keyboard.flat();
    // Premium emoji yoqilganda boshidagi emoji ikonkaga aylanadi — matn bo'yicha qidiramiz.
    const label = (key) => uz[key].replace(/^\S+\s+/, "");
    const dl = buttons.find((b) => String(b.text || "").includes(label("btn_device_logout")));
    const ce = buttons.find((b) => String(b.text || "").includes(label("btn_change_email")));
    assert.ok(dl && !dl.web_app, "device logout must be a text button");
    assert.ok(ce && !ce.web_app, "change email must be a text button");

    const disabledBot = loadBot();
    await sendUpdate(disabledBot, textUpdate(96, userId, "/start"));
    const plain = [...net.telegram].reverse().find((c) => c.payload?.reply_markup?.keyboard);
    const texts = plain.payload.reply_markup.keyboard.flat().map((b) => String(b.text || "")).join("|");
    assert.ok(!texts.includes(label("btn_device_logout")) && !texts.includes(label("btn_change_email")));
  } finally {
    net.restore();
  }
});
function arenaWebFor() {
  const { createArenaWeb } = require("../api/_arena-web.js");
  return createArenaWeb({
    baseUrl: ARENA,
    fetch: (url, init) => global.fetch(url, init),
    rankTable: arena.RANK_TABLE,
    mythicStart: arena.MYTHIC_START,
  });
}

test("account app: ml_session gives the owner (only) the token; bootstrap never exposes it", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const app = loadAccountApp();
    const userId = 7700200;
    const rowId = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "1006613098", p_zone_id: "13019" }).id;
    supabase.rpc("set_user_account_ml_link", { p_user_id: userId, p_row_id: rowId, p_token: arena.sealArenaToken("jwt-abc", LINK_SECRET), p_nickname: "Lily•°" });
    const initData = signInitData({ id: userId, first_name: "Ali", language_code: "ru" });

    const boot = await callAccount(app, { action: "bootstrap", initData });
    assert.equal(boot.body.lang, "ru");
    assert.deepEqual(boot.body.accounts.map((a) => [a.id, a.ml_linked, a.ml_nickname]), [[String(rowId), true, "Lily•°"]]);
    assert.ok(!JSON.stringify(boot.body).includes("jwt-abc"));

    const session = await callAccount(app, { action: "ml_session", initData, rowId });
    assert.equal(session.statusCode, 200);
    assert.equal(session.body.token, "jwt-abc");
    assert.deepEqual([session.body.account.account_id, session.body.account.ml_nickname], ["1006613098", "Lily•°"]);

    const intruder = await callAccount(app, { action: "ml_session", initData: signInitData({ id: 7700301 }), rowId });
    assert.equal(intruder.statusCode, 404);
    assert.ok(!JSON.stringify(intruder.body).includes("jwt-abc"));

    const unlinkedRow = supabase.rpc("add_user_account", { p_user_id: userId, p_account_id: "11113333", p_zone_id: "3001" }).id;
    const notLinked = await callAccount(app, { action: "ml_session", initData, rowId: unlinkedRow });
    assert.deepEqual([notLinked.statusCode, notLinked.body.error], [409, "not_linked"]);

    // Logout faqat bazadan o'chiradi — server Arena'ga bormaydi (u yerdan bloklangan).
    const out = await callAccount(app, { action: "logout", initData, rowId });
    assert.equal(out.body.ok, true);
    assert.equal(supabase.rows[0].ml_token, null);
    assert.equal((await callAccount(app, { action: "ml_session", initData, rowId })).statusCode, 409);
    assert.equal(net.arenaCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("account app: device logout runs only for an enabled beta and the linked account owner", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: (call) => jsonResponse({
      success: true,
      message: "provider response must not be forwarded",
      cost: call.body.type === "verify-code2" ? 25000 : undefined,
      balance_after: 405000,
      password: "provider-secret",
    }),
  });

  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 7700188;
    supabase.setBalance(userId, 100000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 42000 });
    const rowId = supabase.rpc("add_user_account", {
      p_user_id: userId,
      p_account_id: "1006613098",
      p_zone_id: "13019",
    }).id;
    supabase.rpc("set_user_account_ml_link", {
      p_user_id: userId,
      p_row_id: rowId,
      p_token: arena.sealArenaToken("jwt-abc", LINK_SECRET),
      p_nickname: "Lily",
    });
    const initData = signInitData({ id: userId });

    const boot = await callAccount(app, { action: "bootstrap", initData });
    assert.equal(boot.body.deviceLogoutEnabled, true);
    assert.equal(boot.body.deviceLogoutPrice, 42000);
    assert.equal(boot.body.deviceLogoutBalance, 100000);
    assert.equal(boot.body.deviceLogoutAffordable, true);
    assert.ok(!JSON.stringify(boot.body).includes("test-jebray-reseller-key"));

    const send = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId,
      type: "send-code",
      email: "owner@example.test",
      password: "Pass1234",
    });
    assert.equal(send.statusCode, 200);
    assert.deepEqual(send.body, { ok: true, type: "send-code", cost: null });
    assert.equal(net.resellerCalls[0].url, "https://api.jebray.com/reseller/v1/logout");
    assert.equal(net.resellerCalls[0].headers["X-API-Key"], "test-jebray-reseller-key");
    assert.deepEqual(net.resellerCalls[0].body, {
      type: "send-code",
      email: "owner@example.test",
      password: "Pass1234",
    });
    assert.ok(!JSON.stringify(send.body).includes("Pass1234"));

    const firstCode = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId,
      type: "verify-code1",
      email: "owner@example.test",
      code: "123456",
    });
    assert.equal(firstCode.body.type, "verify-code1");

    const final = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId,
      type: "verify-code2",
      email: "owner@example.test",
      code: "654321",
    });
    assert.deepEqual(final.body, { ok: true, type: "verify-code2", cost: 25000, chargedAmount: 42000, balance: 58000, email: "ow***@example.test" });
    assert.equal(supabase.getBalance(userId), 58000);
    assert.deepEqual(supabase.walletAdjustments.at(-1), { userId: String(userId), delta: -42000, note: "Device logout · ow***@example.test" });
    // Muvaffaqiyat: foydalanuvchiga bot xabari (to'liq email) + guruhga e'lon (emailsiz).
    const dm = net.telegram.find((m) => m.method === "sendMessage" && String(m.payload.chat_id) === String(userId));
    assert.ok(dm, "foydalanuvchiga xabar ketdi");
    assert.match(dm.payload.text, /owner@example\.test/);
    assert.match(dm.payload.text, /42 000/);
    const group = net.telegram.find((m) => m.method === "sendMessage" && /#device_logout/.test(m.payload.text || ""));
    assert.ok(group, "guruhga e'lon ketdi");
    assert.ok(String(group.payload.chat_id).startsWith("-100"));
    assert.ok(!/example\.test/.test(group.payload.text));
    // Admin panel → "Bugun jami tekshirishlar" uchun hisob.
    assert.deepEqual(supabase.usageEvents, [{ user_id: String(userId), chat_id: String(userId), update_type: "miniapp", action: "device_logout" }]);
    assert.ok(!JSON.stringify(final.body).includes("provider-secret"));

    const unlinkedRowId = supabase.rpc("add_user_account", {
      p_user_id: userId,
      p_account_id: "11113333",
      p_zone_id: "3001",
    }).id;
    const withoutArenaSession = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId: unlinkedRowId,
      type: "cancel",
      email: "owner@example.test",
    });
    assert.equal(withoutArenaSession.statusCode, 200);
    assert.equal(withoutArenaSession.body.type, "cancel");

    const callsBeforeIntruder = net.resellerCalls.length;
    const intruder = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId + 1 }),
      rowId,
      type: "verify-code2",
      email: "owner@example.test",
      code: "654321",
    });
    assert.equal(intruder.statusCode, 404);
    assert.equal(net.resellerCalls.length, callsBeforeIntruder);

    const invalid = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId,
      type: "verify-code2",
      email: "owner@example.test",
      code: "not-a-code",
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal(invalid.body.error, "invalid_code");
    assert.equal(net.resellerCalls.length, callsBeforeIntruder);

    // Kabinetda akkaunt bo'lishi shart emas — Jebray faqat email + parol bilan ishlaydi.
    const withoutAccount = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId + 50 }),
      type: "cancel",
      email: "someone@example.test",
    });
    assert.equal(withoutAccount.statusCode, 200);
    assert.equal(withoutAccount.body.type, "cancel");
    assert.equal(net.resellerCalls.length, callsBeforeIntruder + 1);
  } finally {
    net.restore();
  }
});

test("account app: device logout checks wallet balance before opening or contacting Jebray", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 881177;
    const rowId = supabase.rpc("add_user_account", {
      p_user_id: userId,
      p_account_id: "21112222",
      p_zone_id: "3011",
    }).id;
    supabase.setBalance(userId, 24999);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });
    const initData = signInitData({ id: userId });

    const bootstrap = await callAccount(app, { action: "bootstrap", initData });
    assert.equal(bootstrap.body.deviceLogoutAffordable, false);
    assert.equal(bootstrap.body.deviceLogoutPrice, 25000);

    const send = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId,
      type: "send-code",
      email: "owner@example.test",
      password: "Pass1234",
    });
    assert.equal(send.statusCode, 402);
    assert.deepEqual(send.body, { ok: false, error: "insufficient_funds", price: 25000, balance: 24999 });
    assert.equal(net.resellerCalls.length, 0);

    const finalWithoutFunds = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId,
      type: "verify-code2",
      email: "owner@example.test",
      code: "123456",
    });
    assert.equal(finalWithoutFunds.statusCode, 402);
    assert.equal(finalWithoutFunds.body.error, "insufficient_funds");
    assert.equal(net.resellerCalls.length, 0);

    supabase.setBalance(userId, 50000);
    const unknownAccount = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId: rowId + 9999,
      type: "send-code",
      email: "owner@example.test",
      password: "Pass1234",
    });
    assert.equal(unknownAccount.statusCode, 404);
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("account app: refund device logout charge when provider rejects the final code", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: (call) => call.body.type === "verify-code2"
      ? jsonResponse({ success: false, error: "Wrong verification code" }, 400)
      : jsonResponse({ success: true }),
  });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 992277;
    const rowId = supabase.rpc("add_user_account", {
      p_user_id: userId,
      p_account_id: "31112222",
      p_zone_id: "3022",
    }).id;
    supabase.setBalance(userId, 60000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });

    const rejected = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId }),
      rowId,
      type: "verify-code2",
      email: "owner@example.test",
      code: "123456",
    });
    assert.equal(rejected.statusCode, 422);
    assert.equal(rejected.body.error, "wrong_code");
    assert.equal(supabase.getBalance(userId), 60000);
    assert.deepEqual(supabase.walletAdjustments.map(({ delta }) => delta), [-25000, 25000]);
  } finally {
    net.restore();
  }
});

test("account app: keep final charge when provider outcome is unknown to prevent unsafe retries", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: () => jsonResponse({ error: "temporary provider error" }, 503),
  });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 772299;
    const rowId = supabase.rpc("add_user_account", {
      p_user_id: userId,
      p_account_id: "41112222",
      p_zone_id: "4022",
    }).id;
    supabase.setBalance(userId, 60000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });

    const result = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId }),
      rowId,
      type: "verify-code2",
      email: "owner@example.test",
      code: "123456",
    });
    assert.equal(result.statusCode, 502);
    assert.equal(result.body.error, "result_unknown");
    assert.equal(supabase.getBalance(userId), 35000);
    assert.deepEqual(supabase.walletAdjustments.map(({ delta }) => delta), [-25000]);
    assert.equal(net.resellerCalls.length, 1);
  } finally {
    net.restore();
  }
});

test("account app: device logout is disabled by default and makes no provider request", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });

  try {
    const app = loadAccountApp();
    const initData = signInitData({ id: 7700187 });
    const boot = await callAccount(app, { action: "bootstrap", initData });
    assert.equal(boot.body.deviceLogoutEnabled, false);

    const result = await callAccount(app, {
      action: "device_logout",
      initData,
      rowId: "100",
      type: "verify-code2",
      email: "owner@example.test",
      code: "654321",
    });
    assert.equal(result.statusCode, 404);
    assert.equal(result.body.error, "not_available");
    assert.equal(net.resellerCalls.length, 0);
  } finally {
    net.restore();
  }
});

test("arena web client: overview / matches / logout keep the old server response shapes", async () => {
  const net = installFetch({ supabase: createFakeSupabase(), arenaHandler: defaultArenaHandler });
  try {
    const web = arenaWebFor();
    const account = { id: "5", account_id: "1006613098" };
    const overview = await web.call("overview", "jwt-abc", {}, "ru", account);
    assert.equal(overview.ok, true);
    assert.equal(overview.account, account);
    assert.equal(overview.info.name, "Lily•°");
    assert.equal(overview.rank.label, "Mythical Honor ★32");
    assert.deepEqual(overview.seasons, [40, 39]);
    assert.equal(overview.privacy.privacy, false);
    assert.equal(net.arenaCalls.find((c) => c.path === "/user/info").query.lang, "ru");
    assert.equal(net.arenaCalls.find((c) => c.path === "/user/info").auth, "Bearer jwt-abc");

    const matches = await web.call("matches", "jwt-abc", { sid: 40, cursor: "55" }, "en");
    assert.equal(matches.data.pageInfo.nextCursor, "77");
    assert.equal(net.arenaCalls.find((c) => c.path === "/user/matches").query.last_cursor, "55");

    assert.deepEqual(await web.call("matches", "jwt-abc", { sid: "x" }, "en"), { ok: false, error: "invalid_input" });
    assert.deepEqual(await web.call("overview", "expired-jwt", {}, "en"), { ok: false, error: "session_expired" });

    assert.equal((await web.call("logout", "jwt-abc", {}, "en")).ok, true);
    assert.equal(net.arenaCalls.find((c) => c.path === "/user/auth/logout").auth, "Bearer jwt-abc");
  } finally {
    net.restore();
  }
});

test("arena web client: send code / login map errors; a Cloudflare challenge is service_down", async () => {
  const net = installFetch({ supabase: createFakeSupabase(), arenaHandler: defaultArenaHandler });
  try {
    const web = arenaWebFor();
    assert.deepEqual(await web.sendCode("1006613098", "13019"), { ok: true });
    assert.deepEqual(net.arenaCalls[0].body, { role_id: 1006613098, zone_id: 13019 });
    assert.deepEqual(await web.sendCode("12", "1"), { ok: false, error: "invalid_input" });

    assert.deepEqual(await web.login("1006613098", "13019", "12 34", "en"), { ok: true, jwt: "jwt-abc", nickname: "Lily•°" });
    assert.deepEqual(await web.login("1006613098", "13019", "9999", "en"), { ok: false, error: "wrong_code" });
    assert.deepEqual(await web.login("1006613098", "13019", "ab", "en"), { ok: false, error: "invalid_format" });
  } finally {
    net.restore();
  }

  const blocked = installFetch({
    supabase: createFakeSupabase(),
    arenaHandler: () => new Response("<!DOCTYPE html><title>Just a moment...</title>", { status: 403, headers: { "content-type": "text/html" } }),
  });
  try {
    const web = arenaWebFor();
    assert.deepEqual(await web.sendCode("1006613098", "13019"), { ok: false, error: "service_down" });
    assert.deepEqual(await web.call("overview", "jwt-abc", {}, "en"), { ok: false, error: "service_down" });
  } finally {
    blocked.restore();
  }
});

test("arena/account app: Moonton-disabled endpoints (code 10407 接口下线) are reported as unavailable", async () => {
  const offline = (call) => (["/user/stats", "/user/season", "/user/privacy/settings", "/user/matches"].includes(call.path)
    ? jsonResponse({ code: 10407, data: null, msg: null, message: "接口下线" })
    : defaultArenaHandler(call));

  const client = arena.createArenaClient({ baseUrl: ARENA, fetchImpl: async (url) => offline({ path: new URL(url).pathname.replace(/^\/api/, ""), auth: "Bearer jwt-abc" }) });
  await assert.rejects(client.getStats("jwt-abc"), (error) => error.reason === "unavailable");

  const net = installFetch({ supabase: createFakeSupabase(), arenaHandler: offline });
  try {
    const web = arenaWebFor();
    const overview = await web.call("overview", "jwt-abc", {}, "en");
    assert.equal(overview.ok, true, "profile still works with /user/info only");
    assert.equal(overview.info.name, "Lily•°");
    assert.equal(overview.stats, null);
    assert.deepEqual(overview.unavailable, { stats: true, seasons: true, privacy: true });
    assert.deepEqual(await web.call("matches", "jwt-abc", { sid: 40 }, "en"), { ok: false, error: "unavailable" });
  } finally {
    net.restore();
  }
});

test("account app: rejected reseller key hides the cause from the user, refunds the charge and alerts the admin", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: () => jsonResponse({ success: false, error: "Invalid API key" }, 401),
  });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 552211;
    supabase.setBalance(userId, 60000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });

    const sent = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId }),
      type: "send-code",
      email: "owner@example.test",
      password: "Pass1234",
    });
    assert.equal(sent.statusCode, 502);
    assert.equal(sent.body.error, "service_unavailable");
    assert.equal(supabase.walletAdjustments.length, 0);

    const final = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId }),
      type: "verify-code2",
      email: "owner@example.test",
      code: "123456",
    });
    assert.equal(final.statusCode, 502);
    assert.equal(final.body.error, "service_unavailable");
    assert.equal(supabase.getBalance(userId), 60000);
    assert.deepEqual(supabase.walletAdjustments.map(({ delta }) => delta), [-25000, 25000]);

    const alerts = net.telegram.filter((c) => c.method === "sendMessage" && /Jebray API kaliti/.test(c.payload.text || ""));
    assert.equal(alerts.length, 1, "admin alert is sent once per cooldown window");
  } finally {
    net.restore();
  }
});

test("account app: unknown final outcome alerts the admin because the charge is kept", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: () => jsonResponse({ error: "temporary provider error" }, 503),
  });
  try {
    const app = loadAccountApp({ deviceLogoutEnabled: true });
    const userId = 552212;
    supabase.setBalance(userId, 60000);
    supabase.settings.set("wallet_config", { deviceLogoutPrice: 25000 });

    const result = await callAccount(app, {
      action: "device_logout",
      initData: signInitData({ id: userId }),
      type: "verify-code2",
      email: "owner@example.test",
      code: "123456",
    });
    assert.equal(result.body.error, "result_unknown");
    assert.equal(supabase.getBalance(userId), 35000);
    const alert = net.telegram.find((c) => c.method === "sendMessage" && /QAYTARILMAGAN/.test(c.payload.text || ""));
    assert.ok(alert, "admin must be told about a kept charge");
    assert.match(alert.payload.text, new RegExp(String(userId)));
  } finally {
    net.restore();
  }
});

test("change email: 5-step flow, session bound to the user, charged only on confirm, refunded on failure", async () => {
  const supabase = createFakeSupabase();
  let confirmFails = false;
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: (call) => {
      const step = call.body.step;
      if (step === "start") return jsonResponse({ success: true, message: "Login code sent to email", session_id: "sess_abc123xyz" });
      if (step === "confirm") {
        if (confirmFails) return jsonResponse({ success: false, error: "Invalid code" }, 400);
        return jsonResponse({ success: true, old_email: "old@gmail.com", new_email: "new@gmail.com", cost: 25000, balance_after: 400000 });
      }
      return jsonResponse({ success: true, message: "ok" });
    },
  });

  try {
    const app = loadAccountApp({ changeEmailEnabled: true });
    const userId = 7700300;
    const initData = signInitData({ id: userId, username: "ali_uz" });
    supabase.setBalance(userId, 40000);
    supabase.settings.set("wallet_config", { changeEmailPrice: 30000 });

    const page = createRes();
    await app({ method: "GET", headers: {}, query: { view: "change_email" } }, page);
    assert.match(page.body, /ce_bootstrap/);
    assert.match(page.body, /mlbb_ce_flow/);

    const boot = await callAccount(app, { action: "ce_bootstrap", initData });
    assert.deepEqual([boot.body.enabled, boot.body.price, boot.body.balance, boot.body.affordable], [true, 30000, 40000, true]);

    const start = await callAccount(app, { action: "change_email", initData, step: "start", email: "old@gmail.com" });
    assert.equal(start.statusCode, 200);
    assert.ok(start.body.session.startsWith("sess_abc123xyz."));
    assert.ok(!JSON.stringify(start.body).includes("test-jebray-reseller-key"));
    assert.deepEqual(net.resellerCalls.at(-1).body, { step: "start", email: "old@gmail.com" });
    assert.equal(net.resellerCalls.at(-1).url, "https://api.jebray.com/reseller/v1/changeemail");

    // Boshqa foydalanuvchi bu sessiyani davom ettira olmaydi.
    const intruder = await callAccount(app, { action: "change_email", initData: signInitData({ id: userId + 1 }), step: "login", session: start.body.session, code: "123456" });
    assert.deepEqual([intruder.statusCode, intruder.body.error], [410, "session_expired"]);
    const forged = await callAccount(app, { action: "change_email", initData, step: "login", session: "sess_abc123xyz.forged", code: "123456" });
    assert.equal(forged.statusCode, 410);

    const session = start.body.session;
    for (const [step, extra] of [["login", { code: "111111" }], ["verify_code_old", { code: "222222" }], ["set_new_email", { emailNew: "new@gmail.com" }]]) {
      const r = await callAccount(app, { action: "change_email", initData, step, session, email: "old@gmail.com", ...extra });
      assert.equal(r.statusCode, 200, step);
    }
    assert.deepEqual(net.resellerCalls.at(-1).body, { step: "set_new_email", session_id: "sess_abc123xyz", email_new: "new@gmail.com" });
    assert.equal(supabase.getBalance(userId), 40000, "nothing charged before confirm");

    // confirm rad etilsa — pul qaytariladi.
    confirmFails = true;
    const bad = await callAccount(app, { action: "change_email", initData, step: "confirm", session, code: "333333", email: "old@gmail.com", emailNew: "new@gmail.com" });
    assert.deepEqual([bad.statusCode, bad.body.error], [400, "wrong_code"]);
    assert.equal(supabase.getBalance(userId), 40000);
    assert.deepEqual(supabase.walletAdjustments.slice(-2).map((a) => [a.delta, a.note]), [
      [-30000, "Change email · ol***@gmail.com → ne***@gmail.com"],
      [30000, "Change email refund · ol***@gmail.com → ne***@gmail.com"],
    ]);

    confirmFails = false;
    const ok = await callAccount(app, { action: "change_email", initData, step: "confirm", session, code: "333333", email: "old@gmail.com", emailNew: "new@gmail.com" });
    assert.equal(ok.statusCode, 200);
    assert.deepEqual([ok.body.chargedAmount, ok.body.balance, ok.body.newEmail, ok.body.oldEmail], [30000, 10000, "new@gmail.com", "ol***@gmail.com"]);
    assert.deepEqual(net.resellerCalls.at(-1).body, { step: "confirm", session_id: "sess_abc123xyz", code: "333333" });

    const dm = net.telegram.find((m) => String(m.payload.chat_id) === String(userId) && /new@gmail\.com/.test(m.payload.text || ""));
    assert.ok(dm, "user DM");
    assert.match(dm.payload.text, /old@gmail\.com/);
    const group = net.telegram.find((m) => /#change_email/.test(m.payload.text || ""));
    assert.ok(group, "group notice");
    assert.ok(!/gmail/.test(group.payload.text));
    assert.deepEqual(supabase.usageEvents.at(-1), { user_id: String(userId), chat_id: String(userId), update_type: "miniapp", action: "change_email" });

    // Balans yetmasa — start'dayoq 402, provayderga so'rov ketmaydi.
    const calls = net.resellerCalls.length;
    const low = await callAccount(app, { action: "change_email", initData, step: "start", email: "old@gmail.com" });
    assert.deepEqual([low.statusCode, low.body.error, low.body.price, low.body.balance], [402, "insufficient_funds", 30000, 10000]);
    assert.equal(net.resellerCalls.length, calls);

    // Bayroqsiz — xizmat yopiq.
    const off = loadAccountApp();
    assert.equal((await callAccount(off, { action: "change_email", initData, step: "start", email: "old@gmail.com" })).statusCode, 404);
  } finally {
    net.restore();
  }
});

test("change email: Jebray's Indonesian errors map to clear reasons", async () => {
  const supabase = createFakeSupabase();
  const replies = {
    start: { status: 400, body: { success: false, error: "Gagal mengirim kode verifikasi. Silakan coba lagi." } },
  };
  const net = installFetch({
    supabase,
    arenaHandler: defaultArenaHandler,
    resellerHandler: (call) => jsonResponse(replies[call.body.step].body, replies[call.body.step].status),
  });
  try {
    const app = loadAccountApp({ changeEmailEnabled: true });
    const userId = 7700310;
    supabase.setBalance(userId, 50000);
    const initData = signInitData({ id: userId });
    const r = await callAccount(app, { action: "change_email", initData, step: "start", email: "a@gmail.com" });
    assert.deepEqual([r.statusCode, r.body.error], [422, "code_send_failed"]);
    replies.start = { status: 400, body: { success: false, error: "Akun tidak ditemukan" } };
    const r2 = await callAccount(app, { action: "change_email", initData, step: "start", email: "a@gmail.com" });
    assert.deepEqual([r2.statusCode, r2.body.error], [404, "account_not_found"]);
    assert.equal(supabase.getBalance(userId), 50000);
  } finally {
    net.restore();
  }
});

const UNBIND_PLATFORMS = [
  { index: 1, platform: "Google", name: "Ali" },
  { index: 2, platform: "Facebook", name: "Ali FB" },
];

// Jebray unbind: bosqich manzildan aniqlanadi, overrides bilan xato qaytarish mumkin.
function unbindProvider(overrides) {
  const ok = {
    "login/send-otp": { success: true, session_id: "sess_unbind123", message: "Kode login dikirim ke email kamu." },
    "login/verify-otp": { success: true, session_id: "sess_unbind123", platforms: UNBIND_PLATFORMS },
    "send-otp": { success: true, session_id: "sess_unbind123", platform: "Google" },
    confirm: { success: true, remaining_platforms: [{ index: 1, platform: "Facebook", name: "Ali FB" }], cost: 10000, balance_after: 123456 },
    cancel: { success: true, message: "Sesi dibatalkan." },
  };
  return (call) => {
    const step = call.url.split("/v1/unbind/")[1];
    const custom = overrides[step];
    if (custom instanceof Error) throw custom;
    return custom ? jsonResponse(custom.body, custom.status) : jsonResponse(ok[step]);
  };
}

test("unbind: documented endpoints, session bound to the user, each platform charged only on confirm", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler, resellerHandler: unbindProvider({}) });
  try {
    const app = loadAccountApp({ unbindEnabled: true });
    const userId = 7700500;
    const initData = signInitData({ id: userId, username: "ali_uz" });
    const call = (extra, as = initData) => callAccount(app, { action: "unbind", initData: as, email: "own@gmail.com", ...extra });
    supabase.setBalance(userId, 25000);
    supabase.settings.set("wallet_config", { unbindPrice: 12000 });

    const page = createRes();
    await app({ method: "GET", headers: {}, query: { view: "unbind" } }, page);
    assert.match(page.body, /ub_bootstrap/);

    const boot = await callAccount(app, { action: "ub_bootstrap", initData });
    assert.deepEqual([boot.body.enabled, boot.body.price, boot.body.balance, boot.body.affordable], [true, 12000, 25000, true]);

    const start = await call({ step: "start" });
    assert.equal(start.statusCode, 200);
    const session = start.body.session;

    const intruder = await call({ step: "login", session, code: "123456" }, signInitData({ id: userId + 1 }));
    assert.deepEqual([intruder.statusCode, intruder.body.error], [410, "session_expired"]);
    assert.equal((await call({ step: "login", session: "sess_unbind123.forged", code: "123456" })).statusCode, 410);

    const login = await call({ step: "login", session, code: "123456" });
    assert.deepEqual(login.body.platforms, UNBIND_PLATFORMS);
    assert.equal((await call({ step: "send_code", session })).body.error, "invalid_platform");
    const sent = await call({ step: "send_code", session, platformIndex: 1, platform: "Google" });
    assert.equal(sent.body.platform, "Google");
    assert.equal(supabase.getBalance(userId), 25000, "nothing charged before confirm");

    const done = await call({ step: "confirm", session, code: "654321", platform: "Google" });
    assert.equal(done.statusCode, 200);
    assert.deepEqual([done.body.chargedAmount, done.body.balance], [12000, 13000]);
    assert.deepEqual(done.body.platforms, [{ index: 1, platform: "Facebook", name: "Ali FB" }]);

    const base = "https://api.jebray.com/reseller/v1/unbind/";
    assert.deepEqual(net.resellerCalls.map((c) => [c.url, c.body]), [
      [`${base}login/send-otp`, { email: "own@gmail.com" }],
      [`${base}login/verify-otp`, { session_id: "sess_unbind123", otp: "123456" }],
      [`${base}send-otp`, { session_id: "sess_unbind123", platform_index: 1 }],
      [`${base}confirm`, { session_id: "sess_unbind123", otp: "654321" }],
    ]);
    assert.ok(net.resellerCalls.every((c) => c.headers["X-API-Key"] === "test-jebray-reseller-key"));

    // Ikkinchi platforma — o'sha sessiyada, alohida to'lov.
    await call({ step: "send_code", session, platformIndex: 1, platform: "Facebook" });
    const second = await call({ step: "confirm", session, code: "111222", platform: "Facebook" });
    assert.equal(second.body.balance, 1000);
    assert.deepEqual(supabase.walletAdjustments.map((a) => [a.delta, a.note]), [
      [-12000, "Unbind · Google · ow***@gmail.com"],
      [-12000, "Unbind · Facebook · ow***@gmail.com"],
    ]);

    // Balans tugadi — keyingi kod so'ralmaydi, lekin sessiyani yopish mumkin.
    const calls = net.resellerCalls.length;
    const low = await call({ step: "send_code", session, platformIndex: 1, platform: "Facebook" });
    assert.deepEqual([low.statusCode, low.body.error], [402, "insufficient_funds"]);
    assert.equal(net.resellerCalls.length, calls);
    assert.equal((await call({ step: "cancel", session })).statusCode, 200);
    assert.equal(net.resellerCalls.at(-1).url, `${base}cancel`);

    assert.ok(net.telegram.find((m) => String(m.payload.chat_id) === String(userId) && /own@gmail\.com/.test(m.payload.text || "")), "user DM");
    const group = net.telegram.find((m) => /#unbind/.test(m.payload.text || ""));
    assert.match(group.payload.text, /Google/);
    assert.ok(!/gmail/.test(group.payload.text), "email stays out of the group");
    assert.equal(supabase.usageEvents.filter((e) => e.action === "unbind").length, 2);

    const event = supabase.serviceEvents.find((e) => e.step === "confirm");
    assert.deepEqual([event.service, event.status, event.platform, event.amount], ["unbind", "success", "Google", 12000]);
    assert.ok(!/123456|654321/.test(JSON.stringify(supabase.serviceEvents)), "codes are never journaled");

    const off = loadAccountApp();
    assert.equal((await callAccount(off, { action: "unbind", initData, step: "start", email: "own@gmail.com" })).statusCode, 404);
  } finally {
    net.restore();
  }
});

test("unbind: a rejected confirm is refunded, an unknown result is kept and reported", async () => {
  const supabase = createFakeSupabase();
  const replies = {};
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler, resellerHandler: unbindProvider(replies) });
  try {
    const app = loadAccountApp({ unbindEnabled: true });
    const userId = 7700510;
    const initData = signInitData({ id: userId });
    supabase.setBalance(userId, 50000);
    const session = (await callAccount(app, { action: "unbind", initData, step: "start", email: "own@gmail.com" })).body.session;
    const confirm = () => callAccount(app, { action: "unbind", initData, step: "confirm", session, code: "654321", email: "own@gmail.com", platform: "Google" });

    const refunded = [
      [400, "Kode yang kamu masukkan salah, coba lagi ya.", 400, "wrong_code"],
      [404, "Sesi habis, mulai dari awal lagi ya.", 410, "session_expired"],
      [402, "Saldo tidak cukup.", 502, "service_unavailable"],
      [503, "Fitur Unbind sedang tidak tersedia.", 503, "service_paused"],
    ];
    for (const [status, error, ourStatus, reason] of refunded) {
      replies.confirm = { status, body: { success: false, error } };
      const r = await confirm();
      assert.deepEqual([r.statusCode, r.body.error, r.body.refunded], [ourStatus, reason, true], error);
      assert.equal(supabase.getBalance(userId), 50000, `${error} must be refunded`);
    }

    replies.confirm = { status: 502, body: { success: false, error: "Lagi ada gangguan, coba sebentar lagi." } };
    const unknown = await confirm();
    assert.deepEqual([unknown.body.error, unknown.body.refunded], ["result_unknown", undefined]);
    replies.confirm = new Error("socket hang up");
    assert.equal((await confirm()).body.error, "result_unknown");
    assert.equal(supabase.getBalance(userId), 30000, "default price 10 000 is kept twice");
    const alert = net.telegram.find((m) => /Platformani uzish: natija noma'lum/.test(m.payload.text || ""));
    assert.match(alert.payload.text, /Google/);
  } finally {
    net.restore();
  }
});

test("unbind: a short provider 502 is retried, but never on login or confirm", async () => {
  const { requestUnbind } = require("../api/_jebray-reseller.js");
  const session = "abcdef123456abcdef123456";
  const run = async (input, failures) => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return calls <= failures
        ? new Response("<html><head><title>502 Bad Gateway</title></head></html>", { status: 502 })
        : jsonResponse({ success: true, session_id: session, platforms: [], remaining_platforms: [] });
    };
    const result = await requestUnbind(input, { apiKey: "k", fetchImpl, retryDelaysMs: [0, 0] }).catch((error) => error);
    return { calls, result };
  };

  const start = await run({ step: "start", email: "own@gmail.com" }, 2);
  assert.deepEqual([start.calls, start.result.ok], [3, true]);

  const down = await run({ step: "start", email: "own@gmail.com" }, 9);
  assert.deepEqual([down.calls, down.result.reason, down.result.status], [3, "service_unavailable", 502]);
  assert.match(down.result.detail, /non-JSON: 502 Bad Gateway/);

  const login = await run({ step: "login", sessionId: session, code: "123456" }, 1);
  assert.deepEqual([login.calls, login.result.reason], [1, "service_unavailable"]);
  const confirm = await run({ step: "confirm", sessionId: session, code: "123456" }, 1);
  assert.deepEqual([confirm.calls, confirm.result.reason], [1, "result_unknown"]);
});

test("unbind: an error without text is journaled in detail, without codes, session or email", async () => {
  const supabase = createFakeSupabase();
  const replies = {};
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler, resellerHandler: unbindProvider(replies) });
  try {
    const app = loadAccountApp({ unbindEnabled: true });
    const userId = 7700511;
    const initData = signInitData({ id: userId });
    supabase.setBalance(userId, 50000);
    const { requestUnbind } = require("../api/_jebray-reseller.js");
    const session = "abcdef123456abcdef123456";
    const fail = (body, headers = {}) => requestUnbind(
      { step: "confirm", sessionId: session, code: "654321" },
      { apiKey: "k", fetchImpl: async () => new Response(JSON.stringify(body), { status: 502, headers }) }
    ).catch((error) => error);

    const e = await fail({
      success: false, error: "", stage: "moonton_unbind", status_code: 10, code: 654321, session_id: session, sid: session,
      otp: "654321", note: `kode 654321 own@gmail.com ${session}`, data: { reason: "upstream", session_id: session, list: [1, 2] },
    }, { "cf-ray": "9abc123def-SIN" });
    assert.deepEqual([e.reason, e.status], ["result_unknown", 502]);
    assert.match(e.detail, /matnsiz javob, \d+ ms, ray 9abc123def-SIN: /);
    assert.match(e.detail, /stage:"moonton_unbind", status_code:10/);
    assert.match(e.detail, /reason:"upstream"/);
    assert.doesNotMatch(e.detail, /654321|abcdef123456|own@/);

    assert.match((await fail({ success: false, error: { reason: "game_down" } })).detail, /game_down/);
    assert.equal((await fail({ success: false, error: "Lagi ada gangguan, coba sebentar lagi." })).detail, "Lagi ada gangguan, coba sebentar lagi.");
    assert.match((await fail(null)).detail, /: null$/);
    const cut = await requestUnbind({ step: "confirm", sessionId: session, code: "654321" }, { apiKey: "k", fetchImpl: async () => { throw new Error("reset"); } }).catch((error) => error);
    assert.deepEqual([cut.reason, /javob kelmadi: network/.test(cut.detail)], ["result_unknown", true]);

    // Jurnalga ham shu tafsilot tushadi.
    const call = (extra) => callAccount(app, { action: "unbind", initData, email: "own@gmail.com", ...extra });
    const sealed = (await call({ step: "start" })).body.session;
    replies.confirm = { status: 502, body: { success: false, stage: "moonton_unbind", session_id: "sess_unbind123", otp: "654321" } };
    assert.equal((await call({ step: "confirm", session: sealed, code: "654321", platform: "Google" })).body.error, "result_unknown");
    const row = supabase.serviceEvents.find((x) => x.step === "confirm");
    assert.match(row.provider_message, /stage:"moonton_unbind"/);
    assert.doesNotMatch(row.provider_message, /654321|sess_unbind123/);
  } finally {
    net.restore();
  }
});

test("unbind: bot command, menu button and admin pause", async () => {
  const supabase = createFakeSupabase();
  const net = installFetch({ supabase, arenaHandler: defaultArenaHandler });
  try {
    const uz = JSON.parse(require("node:fs").readFileSync(require.resolve("../api/locales/uz.json"), "utf8"));
    const bot = loadBot({ unbindEnabled: true });
    const userId = 7700520;
    supabase.setBalance(userId, 10000);
    for (const [id, text] of [[501, "/unbind"], [502, uz.btn_unbind], [503, "Platformani uzish"]]) {
      await sendUpdate(bot, textUpdate(id, userId, text));
      const message = lastText(net.telegram);
      assert.match(message.payload.text, /10 000/);
      assert.equal(new URL(buttonsOf(message).find((b) => b.web_app).web_app.url).searchParams.get("view"), "unbind");
    }
    supabase.settings.set("service_toggles:123456", { unbind: false });
    await sendUpdate(bot, textUpdate(504, userId, "/unbind"));
    assert.match(lastText(net.telegram).payload.text, /vaqtincha mavjud emas/);

    const app = loadAccountApp({ unbindEnabled: true });
    const paused = await callAccount(app, { action: "unbind", initData: signInitData({ id: userId }), step: "start", email: "a@gmail.com" });
    assert.deepEqual([paused.statusCode, paused.body.error], [503, "service_paused"]);

    const off = loadBot();
    await sendUpdate(off, textUpdate(505, userId, "/unbind"));
    assert.ok(!buttonsOf(lastText(net.telegram)).some((b) => b.web_app && /view=unbind/.test(b.web_app.url)));
  } finally {
    net.restore();
  }
});

test("035 migration: unbind rows are accepted, old rows and services survive, rerun is safe", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFileSync } = require("node:fs");
  const sql = (name) => readFileSync(`${__dirname}/../supabase/${name}.sql`, "utf8");
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role;");
  await db.exec(sql("034_reseller_service_events"));
  const insert = (service, extra = "") => db.exec(`insert into public.reseller_service_events (service, status, user_id${extra ? ", platform" : ""}) values ('${service}', 'success', '1'${extra})`);
  await insert("change_email");
  await assert.rejects(insert("unbind"));
  await db.exec(sql("035_unbind_service_events"));
  await db.exec(sql("035_unbind_service_events"));
  await insert("unbind", ", 'Google'");
  await insert("device_logout");
  await assert.rejects(insert("other"));
  const { rows } = await db.query("select service, platform from public.reseller_service_events order by id");
  assert.deepEqual(rows.map((r) => [r.service, r.platform]), [["change_email", null], ["unbind", "Google"], ["device_logout", null]]);
});
