const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");

const audit = require("../api/_admin-audit.js");

const target = { id: "777", username: "ali" };

test("admin audit: chat resolution — ADMIN_LOG_CHAT_ID, then MAIN_GROUP_ID, empty disables", () => {
  assert.equal(audit.resolveAuditChatId({ ADMIN_LOG_CHAT_ID: "-100555", MAIN_GROUP_ID: "-100999" }), "-100555");
  assert.equal(audit.resolveAuditChatId({ MAIN_GROUP_ID: "-100999" }), "-100999");
  assert.equal(audit.resolveAuditChatId({}), "-1004434649076");
  assert.equal(audit.resolveAuditChatId({ ADMIN_LOG_CHAT_ID: "" }), null);
  assert.equal(audit.resolveAuditChatId({ MAIN_GROUP_ID: "" }), null);
});

test("admin audit: block / unblock / limits / balance texts", () => {
  const block = audit.describeAdminAction("user_block", { body: { blocked: true }, data: { is_blocked: true }, target });
  assert.match(block.text, /^#admin #blok\n/);
  assert.match(block.text, /@ali \(<code>777<\/code>\) <b>bloklandi<\/b>/);
  assert.match(block.text, /👮 Admin: Admin panel$/);
  assert.equal(block.userId, "777");

  const unblock = audit.describeAdminAction("user_block", { body: { blocked: false }, data: { is_blocked: false }, target });
  assert.match(unblock.text, /#blokdan_chiqarish/);
  assert.match(unblock.text, /blokdan chiqarildi/);

  const limits = audit.describeAdminAction("update_user", {
    body: { full_info_amount: "-2", reset_pw_amount: "5" },
    data: { full_info_quota: 1, reset_pw_quota: 8 },
    target,
    actor: { id: "5081175125", username: "boss", via: "panel" },
  });
  assert.match(limits.text, /To'liq ma'lumot: ➖ <b>-2<\/b> ta · qoldiq: <b>1<\/b>/);
  assert.match(limits.text, /Parolni tiklash: ➕ <b>\+5<\/b> ta · qoldiq: <b>8<\/b>/);
  assert.match(limits.text, /👮 Admin: @boss · panel/);
  assert.equal(audit.describeAdminAction("update_user", { body: {}, target }), null);

  const minus = audit.describeAdminAction("wallet_adjust", { body: { user_id: "777", delta: "-5 000", note: "<xato>" }, data: { balance: 99999 }, target });
  assert.match(minus.text, /#balans #ayirish/);
  assert.match(minus.text, /5 000 so'm/);
  assert.match(minus.text, /&lt;xato&gt;/);
  assert.doesNotMatch(minus.text, /99 999/, "balans qoldig'i guruhga yozilmaydi");
});

test("admin audit: secrets never reach the group", () => {
  const token = audit.describeAdminAction("api_token_create", {
    body: { title: "Partner", days: "30" },
    data: { token: "mlbb_live_SECRET_TOKEN_VALUE", id: 9 },
  });
  assert.match(token.text, /Partner/);
  assert.doesNotMatch(token.text, /SECRET_TOKEN_VALUE/);

  const provider = audit.describeAdminAction("wallet_provider_save", { body: { apiKey: "sk_live_KEY", secret: "S3CR3T" } });
  assert.doesNotMatch(provider.text, /sk_live_KEY|S3CR3T/);

  const redeem = audit.describeAdminAction("redeem_create", {
    body: { kind: "balance", amount: "10000", count: "2", max_uses: "5" },
    data: { codes: [{ code: "WINTER-AAAA" }, { code: "WINTER-BBBB" }] },
  });
  assert.match(redeem.text, /<b>2 ta<\/b>/);
  assert.match(redeem.text, /10 000 so'm/);
  assert.doesNotMatch(redeem.text, /WINTER-/);

  const fm = audit.describeAdminAction("shop_fm_create", { body: { email: "x@firstmail.ltd", password: "p@ss!", price: "9000" }, data: { created: 1 } });
  assert.doesNotMatch(fm.text, /p@ss!|x@firstmail/);
});

test("admin audit: every audited action has a describer that returns text", () => {
  for (const action of audit.AUDITED_ACTIONS) {
    const entry = audit.describeAdminAction(action, { body: { id: "1", user_id: "777", delta: "1", full_info_amount: "1" }, data: {}, target });
    assert.ok(entry && /^#admin/.test(entry.text), action);
  }
  assert.ok(!audit.AUDITED_ACTIONS.includes("get_users"));
  assert.ok(!audit.AUDITED_ACTIONS.includes("login"));
});

function signInitData(user, botToken) {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(user) });
  const check = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  params.set("hash", crypto.createHmac("sha256", secret).update(check).digest("hex"));
  return params.toString();
}

test("admin panel: user_block posts #admin to the group with the Telegram admin; failures post nothing", async () => {
  const originalFetch = global.fetch;
  const modulePath = require.resolve("../api/miniapp.js");
  const telegram = [];
  let blockRows = [{ user_id: 777, is_blocked: true, blocked_at: "2026-12-01T00:00:00Z" }];

  process.env.SUPABASE_URL = "https://testproject.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test-role-key";
  process.env.ADMIN_PANEL_SECRET = "panel-secret";
  process.env.ADMIN_PANEL_USERNAME = "shop-admin";
  process.env.ADMIN_PANEL_PASSWORD = "shop-pass-123";
  process.env.TELEGRAM_BOT_TOKEN = "123:abc";
  process.env.MAIN_GROUP_ID = "-100999";
  delete process.env.ADMIN_LOG_CHAT_ID;
  delete require.cache[modulePath];

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.telegram.org/")) {
      telegram.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    let payload = [];
    if (href.includes("/bot_users") && options.method === "PATCH") payload = blockRows;
    else if (href.includes("/bot_users")) payload = [{ user_id: 777, username: "ali", first_name: "Ali" }];
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };

  const call = async (action, body = {}, headers = {}) => {
    const out = { status: 200, payload: null, headers: {} };
    const res = {
      status(code) { out.status = code; return this; },
      setHeader(k, v) { out.headers[k.toLowerCase()] = v; return this; },
      send(text) { out.payload = JSON.parse(text); return this; },
    };
    await require("../api/miniapp.js")({ method: "POST", headers, query: { action }, body: { action, ...body } }, res);
    return out;
  };

  try {
    const login = await call("login", { username: "shop-admin", password: "shop-pass-123" });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const initData = signInitData({ id: 5081175125, username: "boss", first_name: "Boss" }, "123:abc");

    const blocked = await call("user_block", { user_id: "777", blocked: true }, { cookie, "x-tg-init-data": initData });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.payload.data.is_blocked, true);
    const msg = telegram.find((m) => m.chat_id === "-100999");
    assert.ok(msg, "guruhga xabar ketdi");
    assert.match(msg.text, /#admin #blok/);
    assert.match(msg.text, /@ali/);
    assert.match(msg.text, /Admin: @boss · panel/);
    assert.equal(msg.reply_markup.inline_keyboard[0][0].url, "tg://user?id=777");

    // Soxta initData — admin aniqlanmaydi, lekin amal baribir yoziladi.
    telegram.length = 0;
    blockRows = [{ user_id: 777, is_blocked: false, blocked_at: null }];
    await call("user_block", { user_id: "777", blocked: false }, { cookie, "x-tg-init-data": initData.replace(/hash=[^&]+/, "hash=" + "0".repeat(64)) });
    assert.match(telegram[0].text, /blokdan chiqarildi/);
    assert.match(telegram[0].text, /Admin: Admin panel/);

    // Topilmadi (404) va avtorizatsiyasiz (401) — guruhga hech narsa ketmaydi.
    telegram.length = 0;
    blockRows = [];
    assert.equal((await call("user_block", { user_id: "778", blocked: true }, { cookie })).status, 404);
    assert.equal((await call("user_block", { user_id: "777", blocked: true })).status, 401);
    assert.equal(telegram.length, 0);

    // O'qish amallari jurnalga yozilmaydi.
    await call("get_settings", {}, { cookie });
    assert.equal(telegram.length, 0);
  } finally {
    global.fetch = originalFetch;
    delete process.env.MAIN_GROUP_ID;
    delete require.cache[modulePath];
  }
});
