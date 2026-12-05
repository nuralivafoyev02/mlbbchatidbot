const assert = require("node:assert/strict");
const test = require("node:test");

const shop = require("../api/_shop.js");

// ---------------------------------------------------------------------------
// Soxta Supabase: faqat bot_settings jadvali (shop_fm:* va boshqa kalitlar).
// ---------------------------------------------------------------------------
function createFakeBotSettings() {
  const rows = new Map();

  function handle(path, options = {}) {
    const method = String(options.method || "GET").toUpperCase();
    const url = new URL(`https://fake.local/rest/v1${path}`);
    const table = url.pathname.replace(/^\/rest\/v1\//, "");

    if (table !== "bot_settings") {
      return method === "GET" ? [] : {};
    }

    const keyFilter = url.searchParams.get("key") || "";

    if (method === "GET") {
      if (keyFilter.startsWith("eq.")) {
        const row = rows.get(keyFilter.slice(3));
        return row ? [row] : [];
      }

      if (keyFilter.startsWith("like.")) {
        const prefix = keyFilter.slice(5).replace(/\*$/, "");
        const matched = [...rows.values()]
          .filter((row) => row.key.startsWith(prefix))
          .sort((a, b) => a.key.localeCompare(b.key));
        const offset = Number(url.searchParams.get("offset") || 0);
        const limit = Number(url.searchParams.get("limit") || matched.length);
        return matched.slice(offset, offset + limit);
      }

      return [...rows.values()];
    }

    if (method === "POST") {
      const body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
      const entries = Array.isArray(body) ? body : [body];
      const saved = entries.map((entry) => {
        const row = { key: entry.key, value: entry.value, updated_at: entry.updated_at || new Date().toISOString() };
        rows.set(row.key, row);
        return row;
      });
      return saved;
    }

    if (method === "DELETE") {
      rows.delete(keyFilter.slice(3));
      return [];
    }

    return [];
  }

  return { rows, handle };
}

// ---------------------------------------------------------------------------
// _shop.js — yordamchi funksiyalar
// ---------------------------------------------------------------------------
test("shop: email masking hides the local part", () => {
  assert.equal(shop.maskShopEmail("abcdef@firstmail.ltd"), "abc•••@firstmail.ltd");
  assert.equal(shop.maskShopEmail("ab@firstmail.ltd"), "a•••@firstmail.ltd");
  assert.equal(shop.maskShopEmail(""), "");
});

test("shop: numeric prices get thousands separators", () => {
  assert.equal(shop.formatShopPrice("15000"), "15 000 so'm");
  assert.equal(shop.formatShopPrice("1500000", "UZS"), "1 500 000 UZS");
  assert.equal(shop.formatShopPrice("$2"), "$2");
  assert.equal(shop.formatShopPrice(""), "");
});

test("shop: input validation rejects bad emails", () => {
  assert.equal(shop.normalizeFirstmailInput({ email: "" }).error, "email_required");
  assert.equal(shop.normalizeFirstmailInput({ email: "not-an-email" }).error, "email_invalid");
  const ok = shop.normalizeFirstmailInput({ email: " Test@FirstMail.ltd ", password: "p@ss word", price: " 10000 " });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.email, "test@firstmail.ltd");
  assert.equal(ok.value.password, "p@ss word");
  assert.equal(ok.value.price, "10000");
});

test("shop: bulk parser accepts common separators and skips duplicates", () => {
  const { items, invalid } = shop.parseBulkFirstmails([
    "one@firstmail.ltd:pass1",
    "two@firstmail.ltd pass2",
    "three@firstmail.ltd|pa:ss3",
    "one@firstmail.ltd:dup",
    "",
    "broken line",
  ].join("\n"));

  assert.deepEqual(items.map((i) => [i.email, i.password]), [
    ["one@firstmail.ltd", "pass1"],
    ["two@firstmail.ltd", "pass2"],
    ["three@firstmail.ltd", "pa:ss3"],
  ]);
  assert.equal(invalid.length, 1);
});

test("shop: sorting puts available first and sold last", () => {
  const sorted = shop.sortFirstmails([
    { id: "a", status: "sold", sold_at: "2026-01-01T00:00:00Z", created_at: "2025-01-01T00:00:00Z" },
    { id: "b", status: "available", created_at: "2026-01-01T00:00:00Z" },
    { id: "c", status: "available", created_at: "2026-02-01T00:00:00Z" },
  ]);

  assert.deepEqual(sorted.map((i) => i.id), ["c", "b", "a"]);
  assert.deepEqual(shop.filterFirstmails(sorted, "B").map((i) => i.id), ["b"]);
});

test("shop: store supports create, edit, sold and delete", async () => {
  const fake = createFakeBotSettings();
  const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));

  const created = await store.create({ email: "seller@firstmail.ltd", password: "x", price: "20000" });
  assert.equal(created.ok, true);
  assert.equal(created.item.status, "available");
  assert.ok(fake.rows.has(`shop_fm:${created.item.id}`));

  const dup = await store.create({ email: "SELLER@firstmail.ltd" });
  assert.equal(dup.error, "email_exists");

  const many = await store.createMany(
    [{ email: "a@firstmail.ltd", password: "1" }, { email: "seller@firstmail.ltd" }],
    { price: "5000" }
  );
  assert.equal(many.created.length, 1);
  assert.equal(many.created[0].price, "5000");
  assert.equal(many.skipped[0].error, "email_exists");

  const edited = await store.update(created.item.id, { price: "25000", note: "yangi" });
  assert.equal(edited.item.price, "25000");
  assert.equal(edited.item.note, "yangi");
  assert.equal(edited.item.email, "seller@firstmail.ltd");

  const sold = await store.setSold(created.item.id, true);
  assert.equal(sold.item.status, "sold");
  assert.ok(sold.item.sold_at);

  const list = await store.list();
  assert.equal(list[list.length - 1].id, created.item.id, "sold item goes to the end");

  const restored = await store.setSold(created.item.id, false);
  assert.equal(restored.item.status, "available");
  assert.equal(restored.item.sold_at, null);

  await store.remove(created.item.id);
  assert.equal(await store.get(created.item.id), null);
  assert.equal((await store.update("nonexistent1", {})).error, "not_found");
});

test("shop: createBulk skips existing + in-file duplicates and writes unique keys", async () => {
  const fake = createFakeBotSettings();
  const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));

  await store.create({ email: "old@firstmail.ltd", password: "x", price: "1000" });

  const result = await store.createBulk(
    [
      { email: "new1@firstmail.ltd", password: "a" },
      { email: "OLD@firstmail.ltd", password: "dup-existing" },
      { email: "new2@firstmail.ltd", password: "b" },
      { email: "New1@firstmail.ltd", password: "dup-in-file" },
      { email: "not-an-email", password: "c" },
    ],
    { price: "3500" }
  );

  assert.equal(result.created, 2);
  assert.equal(result.skipped.length, 3);

  const list = await store.list();
  const emails = list.map((i) => i.email).sort();
  assert.deepEqual(emails, ["new1@firstmail.ltd", "new2@firstmail.ltd", "old@firstmail.ltd"]);
  // Yangilari berilgan narx bilan, available holatда
  const added = list.filter((i) => i.email.startsWith("new"));
  assert.ok(added.every((i) => i.price === "3500" && i.status === "available"));
  // Kalitlar noyob — hech bir akkaunt ustiga yozilib ketmagan
  assert.equal(fake.rows.size, 3);
});

test("shop: createBulk writes in chunks (one request per chunk)", async () => {
  let posts = 0;
  const fake = createFakeBotSettings();
  const store = shop.createFirstmailStore(async (path, options = {}) => {
    if (String(options.method || "GET").toUpperCase() === "POST") posts += 1;
    return fake.handle(path, options);
  });

  const inputs = Array.from({ length: 1200 }, (_, i) => ({ email: `u${i}@firstmail.ltd`, password: "p" }));
  const result = await store.createBulk(inputs, { price: "3500" });

  assert.equal(result.created, 1200);
  assert.equal(fake.rows.size, 1200);
  assert.equal(posts, 3, "1200 ta 500 talik 3 bo'lakда yoziladi");
});

// ---------------------------------------------------------------------------
// Bot oqimi: Do'kon tugmasi, shop rejimi, ro'yxat va xarid so'rovi.
// ---------------------------------------------------------------------------
function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader() {
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    send(body) {
      this.body = body;
      return this;
    },
    end(body) {
      this.body = body;
      return this;
    },
  };
}

function loadBotWithSupabase() {
  process.env.TELEGRAM_BOT_TOKEN = "123456:test-token";
  process.env.TELEGRAM_WEBHOOK_SECRET = "test-secret";
  process.env.SUPPORT_USERNAME = "Ksava_org";
  process.env.ADMIN_IDS = "5081175125";
  process.env.SUPABASE_URL = "https://testproject.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test-role-key";
  delete process.env.SUPABASE_SERVICE_KEY;
  delete process.env.MAIN_GROUP_ID;
  delete global.__MLBB_BOT_STATS__;
  delete require.cache[require.resolve("../api/bot.js")];

  return require("../api/bot.js");
}

test("shop: Do'kon mode disables ID checks and lists firstmails with sold ones struck through", async () => {
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];
  const externalCalls = [];

  global.fetch = async (url, options = {}) => {
    const href = String(url);

    if (href.startsWith("https://api.telegram.org/")) {
      const payload = options.body ? JSON.parse(options.body) : {};
      telegramCalls.push({ method: href.split("/").pop(), payload });
      return new Response(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (href.startsWith("https://testproject.supabase.co/rest/v1")) {
      const path = href.slice("https://testproject.supabase.co/rest/v1".length);
      const data = path.startsWith("/rpc/") ? null : fake.handle(path, options);
      return new Response(data === null ? "" : JSON.stringify(data), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    externalCalls.push(href);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  const send = async (bot, body) => {
    await bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body }, createRes());
    await new Promise((resolve) => setImmediate(resolve));
  };

  const userId = 7700123;
  const message = (updateId, text) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: userId, type: "private" },
      from: { id: userId, first_name: "Ali", username: "ali_buyer" },
      text,
    },
  });

  try {
    const bot = loadBotWithSupabase();
    const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));
    const available = (await store.create({ email: "freshmail@firstmail.ltd", password: "secret-pass", price: "15000" })).item;
    const soldItem = (await store.create({ email: "oldmail@firstmail.ltd", password: "x", price: "9000" })).item;
    await store.setSold(soldItem.id, true);

    // Asosiy klaviaturada Do'kon tugmasi bor (emojisiz — faqat rangli).
    assert.match(JSON.stringify(bot.__private.mainKeyboard({ id: userId })), /"text":"Do'kon"/);

    // 1) Do'kon tugmasi — shop klaviaturasi (yangi klaviatura emojisiz matn yuboradi).
    await send(bot, message(9101, "Do'kon"));
    const welcome = telegramCalls.find((c) => c.method === "sendMessage" && /Do'kon/.test(c.payload.text));
    assert.ok(welcome, "shop welcome should be sent");
    const welcomeButtons = welcome.payload.reply_markup.keyboard.flat().map((b) => b.text);
    // Tugma emojisi premium ikonkaga o'tadi (api/_tg-buttons.js).
    assert.deepEqual(welcomeButtons, ["Limitlar", "Firstmail", "Orqaga"]);
    assert.ok(welcome.payload.reply_markup.keyboard.flat().every((b) => /^\d+$/.test(b.icon_custom_emoji_id)));

    // 2) Shop rejimida ID + server yuborilsa tekshiruv ishlamaydi.
    telegramCalls.length = 0;
    await send(bot, message(9102, "1289050 10050"));
    assert.equal(externalCalls.length, 0, "MLBB lookup must not run inside the shop");
    const blocked = telegramCalls.find((c) => c.method === "sendMessage");
    assert.match(blocked.payload.text, /Do'kon<\/b> bo'limidasiz/);

    // 3) Firstmail ro'yxati: sotilgani ustidan chizilgan, parol ko'rinmaydi.
    // Eski klaviaturadagi yorliq ("📧 Firstmail sotib olish") ham tanilsin.
    telegramCalls.length = 0;
    await send(bot, message(9103, "📧 Firstmail sotib olish"));
    const list = telegramCalls.find((c) => c.method === "sendMessage" && /Firstmail/.test(c.payload.text));
    assert.ok(list, "firstmail list should be sent");
    // Post matnida ro'yxat yo'q — faqat qisqa ko'rsatma; pochtalar tugmalarda.
    assert.match(list.payload.text, /pastdagi tugmalardan/);
    assert.doesNotMatch(list.payload.text, /@firstmail|•••|secret-pass/);
    const buttonTexts = list.payload.reply_markup.inline_keyboard.flat().map((b) => b.text).join("\n");
    assert.match(buttonTexts, /fre•••@firstmail\.ltd · 15 000 so'm/);
    assert.doesNotMatch(buttonTexts, /old•••|freshmail@/, "sold items and full emails stay hidden");
    const itemButtons = list.payload.reply_markup.inline_keyboard.flat().filter((b) => b.callback_data?.startsWith("shop_fm:"));
    assert.deepEqual(itemButtons.map((b) => b.callback_data), [`shop_fm:${available.id}`], "only available items are buyable");

    // 4) Xarid so'rovi — adminga to'liq email bilan xabar boradi.
    telegramCalls.length = 0;
    await send(bot, {
      update_id: 9104,
      callback_query: {
        id: "cb-buy",
        data: `shop_fm_buy:${available.id}`,
        from: { id: userId, first_name: "Ali", username: "ali_buyer" },
        message: { message_id: 55, chat: { id: userId, type: "private" } },
      },
    });
    const adminNotice = telegramCalls.find((c) => c.method === "sendMessage" && String(c.payload.chat_id) === "5081175125");
    assert.ok(adminNotice, "admin should be notified");
    assert.match(adminNotice.payload.text, /freshmail@firstmail\.ltd/);
    assert.match(adminNotice.payload.text, /@ali_buyer/);
    const buyerReply = telegramCalls.find((c) => c.method === "editMessageText" && String(c.payload.chat_id) === String(userId));
    assert.ok(buyerReply, "buyer message should be edited");
    assert.match(buyerReply.payload.text, /adminga yuborildi/);
    assert.equal(buyerReply.payload.reply_markup.inline_keyboard[0][0].url, "https://t.me/Ksava_org");

    // 5) Sotilgan mahsulotni sotib olib bo'lmaydi.
    telegramCalls.length = 0;
    await send(bot, {
      update_id: 9105,
      callback_query: {
        id: "cb-sold",
        data: `shop_fm_buy:${soldItem.id}`,
        from: { id: userId, first_name: "Ali" },
        message: { message_id: 56, chat: { id: userId, type: "private" } },
      },
    });
    const soldReply = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(soldReply.payload.text, /allaqachon sotilgan/);
    assert.equal(telegramCalls.filter((c) => String(c.payload.chat_id) === "5081175125").length, 0);

    // 6) Orqaga — asosiy klaviatura qaytadi, ID tekshiruv yana ishlaydi.
    telegramCalls.length = 0;
    await send(bot, message(9106, "⬅️ Orqaga"));
    const back = telegramCalls.find((c) => c.method === "sendMessage");
    assert.match(JSON.stringify(back.payload.reply_markup), /"text":"Server aniqlash"/);

    await send(bot, message(9107, "1289050 10050"));
    assert.ok(externalCalls.length > 0, "server check should run again after leaving the shop");
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("shop: slash commands leave the shop mode", async () => {
  const originalFetch = global.fetch;
  const telegramCalls = [];

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: href.split("/").pop(), payload: options.body ? JSON.parse(options.body) : {} });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  };

  try {
    const bot = loadBotWithSupabase();
    const req = (updateId, text) => ({
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "test-secret" },
      query: {},
      body: {
        update_id: updateId,
        message: { chat: { id: 7700200, type: "private" }, from: { id: 7700200, first_name: "Vali" }, text },
      },
    });

    await bot(req(9201, "🛒 Do'kon"), createRes());
    telegramCalls.length = 0;
    await bot(req(9202, "/start"), createRes());

    const start = telegramCalls.find((c) => c.method === "sendMessage");
    assert.match(JSON.stringify(start.payload.reply_markup), /"text":"Server aniqlash"/);
    assert.equal(global.__MLBB_BOT_STATS__.userModes.get("7700200"), undefined);
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

// ---------------------------------------------------------------------------
// Admin panel (miniapp) — Do'kon → Firstmail API
// ---------------------------------------------------------------------------
test("shop: admin panel API requires login and manages firstmails", async () => {
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const modulePath = require.resolve("../api/miniapp.js");

  process.env.SUPABASE_URL = "https://testproject.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test-role-key";
  process.env.ADMIN_PANEL_SECRET = "panel-secret";
  process.env.ADMIN_PANEL_USERNAME = "shop-admin";
  process.env.ADMIN_PANEL_PASSWORD = "shop-pass-123";
  delete require.cache[modulePath];

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const path = href.slice("https://testproject.supabase.co/rest/v1".length);
    return new Response(JSON.stringify(fake.handle(path, options)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const call = async (action, body = {}, cookie = "") => {
    const headers = {};
    let status = 200;
    let payload = null;
    const res = {
      status(code) { status = code; return this; },
      setHeader(key, value) { headers[key.toLowerCase()] = value; return this; },
      send(text) { payload = JSON.parse(text); return this; },
    };
    await require("../api/miniapp.js")(
      { method: "POST", headers: { cookie }, query: { action }, body: { action, ...body } },
      res
    );
    return { status, payload, headers };
  };

  try {
    const denied = await call("shop_fm_list");
    assert.equal(denied.status, 401);

    const login = await call("login", { username: "shop-admin", password: "shop-pass-123" });
    assert.equal(login.payload.ok, true);
    const cookie = String(login.headers["set-cookie"]).split(";")[0];

    const created = await call("shop_fm_create", { email: "panel@firstmail.ltd", password: "pw", price: "10000" }, cookie);
    assert.equal(created.payload.ok, true);
    const id = created.payload.data.items[0].id;

    const dup = await call("shop_fm_create", { email: "panel@firstmail.ltd" }, cookie);
    assert.equal(dup.status, 400);
    assert.equal(dup.payload.error, "email_exists");

    const bulk = await call("shop_fm_create", { bulk: "b1@firstmail.ltd:1\nb2@firstmail.ltd:2\nxx", price: "8000" }, cookie);
    assert.equal(bulk.payload.data.created, 2);
    assert.equal(bulk.payload.data.skipped, 1);

    const sold = await call("shop_fm_set_sold", { id, sold: true }, cookie);
    assert.equal(sold.payload.data.item.status, "sold");

    const edited = await call("shop_fm_update", { id, note: "tahrir" }, cookie);
    assert.equal(edited.payload.data.item.note, "tahrir");
    assert.equal(edited.payload.data.item.status, "sold", "editing keeps sold status");

    const list = await call("shop_fm_list", { query: "panel" }, cookie);
    assert.equal(list.payload.data.items.length, 1);
    assert.deepEqual(list.payload.data.counts, { total: 3, available: 2, sold: 1 });

    const removed = await call("shop_fm_delete", { id }, cookie);
    assert.equal(removed.payload.ok, true);
    assert.equal(fake.rows.has(`shop_fm:${id}`), false);
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.ADMIN_PANEL_SECRET;
    delete process.env.ADMIN_PANEL_USERNAME;
    delete process.env.ADMIN_PANEL_PASSWORD;
    delete require.cache[modulePath];
  }
});

test("shop: buy request goes only to the shop owner (@Ksava_org)", async () => {
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];

  global.fetch = async (url, options = {}) => {
    const href = String(url);

    if (href.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: href.split("/").pop(), payload: JSON.parse(options.body || "{}") });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }

    const path = href.slice("https://testproject.supabase.co/rest/v1".length);
    let data;
    if (path.startsWith("/bot_users") && /username=ilike\.Ksava_org/.test(path)) {
      data = [{ user_id: 6100000001, chat_id: 6100000001, username: "Ksava_org" }];
    } else if (path.startsWith("/rpc/")) {
      data = null;
    } else {
      data = fake.handle(path, options);
    }
    return new Response(data === null ? "" : JSON.stringify(data), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const bot = loadBotWithSupabase();
    const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));
    const item = (await store.create({ email: "owner.test@firstmail.ltd", price: "5000" })).item;

    await bot(
      {
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "test-secret" },
        query: {},
        body: {
          update_id: 9301,
          callback_query: {
            id: "cb-owner",
            data: `shop_fm_buy:${item.id}`,
            from: { id: 7700300, first_name: "Buyer" },
            message: { message_id: 77, chat: { id: 7700300, type: "private" } },
          },
        },
      },
      createRes()
    );

    const notices = telegramCalls.filter((c) => c.method === "sendMessage" && /#dokon_sorov/.test(c.payload.text || ""));
    assert.deepEqual(notices.map((c) => String(c.payload.chat_id)), ["6100000001"]);
    assert.match(notices[0].payload.text, /owner\.test@firstmail\.ltd/);
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("shop: list reads past the 1000-row page limit", async () => {
  const fake = createFakeBotSettings();
  const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));

  for (let i = 0; i < 1005; i += 1) {
    const id = `p${String(i).padStart(6, "0")}`;
    fake.rows.set(`shop_fm:${id}`, { key: `shop_fm:${id}`, value: { email: `u${i}@firstmail.ltd`, status: "available" } });
  }

  assert.equal((await store.list()).length, 1005);

  const result = await store.createMany([{ email: "u1004@firstmail.ltd", password: "x" }]);
  assert.equal(result.created.length, 0);
  assert.equal(result.skipped[0].error, "email_exists");
});

test("shop: summarize counts and sums numeric prices by status", () => {
  const result = shop.summarizeFirstmails([
    { status: "available", price: "3500" },
    { status: "available", price: "15 000" },
    { status: "available", price: "$2" },
    { status: "sold", price: "5000" },
  ]);

  assert.deepEqual(result.counts, { total: 4, available: 3, sold: 1 });
  assert.deepEqual(result.sums, { available: 18500, sold: 5000 });
});

test("shop: firstmail is paid from the balance inside the bot — confirm, then credentials", async () => {
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];
  const rpcCalls = [];
  let balance = 20000;

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: href.split("/").pop(), payload: JSON.parse(options.body || "{}") });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    const path = href.slice("https://testproject.supabase.co/rest/v1".length);
    let data;
    if (path === "/rpc/wallet_get") {
      data = { ok: true, balance };
    } else if (path === "/rpc/wallet_buy_firstmail") {
      const args = JSON.parse(options.body);
      rpcCalls.push(args);
      const row = fake.rows.get(`shop_fm:${args.p_item_id}`);
      if (!row || row.value.status !== "available") {
        data = { ok: false, error: "not_available" };
      } else {
        balance -= 15000;
        row.value.status = "sold";
        data = { ok: true, order_id: 9, balance, price: 15000, email: row.value.email, password: row.value.password };
      }
    } else if (path.startsWith("/rpc/")) {
      data = null;
    } else {
      data = fake.handle(path, options);
    }
    return new Response(data === null ? "" : JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  };

  const tap = async (bot, data, updateId) => {
    await bot({
      method: "POST",
      headers: { "x-telegram-bot-api-secret-token": "test-secret" },
      query: {},
      body: {
        update_id: updateId,
        callback_query: { id: `cb-${updateId}`, data, from: { id: 7700400, first_name: "Buyer" }, message: { message_id: 80, chat: { id: 7700400, type: "private" } } },
      },
    }, createRes());
  };

  try {
    const bot = loadBotWithSupabase();
    const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));
    const item = (await store.create({ email: "paid.box@firstmail.ltd", password: "pw-777", price: "15 000" })).item;

    await tap(bot, `shop_fm_buy:${item.id}`, 9401);
    const confirm = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(confirm.payload.text, /Xaridni tasdiqlang/);
    assert.match(confirm.payload.text, /20 000 so'm/);
    assert.doesNotMatch(confirm.payload.text, /paid\.box@/, "to'lovdan oldin to'liq pochta ko'rinmaydi");
    assert.equal(confirm.payload.reply_markup.inline_keyboard[0][0].callback_data, `shop_fm_pay:${item.id}`);
    assert.equal(rpcCalls.length, 0, "tasdiqlashdan oldin pul yechilmaydi");

    telegramCalls.length = 0;
    await tap(bot, `shop_fm_pay:${item.id}`, 9402);
    const paid = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(paid.payload.text, /paid\.box@firstmail\.ltd/);
    assert.match(paid.payload.text, /pw-777/);
    assert.match(paid.payload.text, /Qoldiq: <b>5 000 so'm<\/b>/, "bot ichida ham qolgan balans");
    const groupSale = telegramCalls.find((c) => c.method === "sendMessage" && String(c.payload.chat_id) === "-1004434649076");
    assert.ok(groupSale, "pochta xaridi asosiy guruhga boradi");
    assert.match(groupSale.payload.text, /#sotuv #firstmail/);
    assert.match(groupSale.payload.text, /Buyer<\/a> <b>paid\.box@firstmail\.ltd<\/b> ni sotib oldi — 15 000 so'm\./);
    assert.ok(!groupSale.payload.text.includes("pw-777"), "parol guruhga chiqmaydi");
    assert.equal(groupSale.payload.reply_markup.inline_keyboard[0][0].url, "tg://user?id=7700400");

    // Ikkinchi bosish — pochta endi yo'q, pul yechilmaydi.
    telegramCalls.length = 0;
    await tap(bot, `shop_fm_pay:${item.id}`, 9403);
    assert.match(telegramCalls.find((c) => c.method === "editMessageText").payload.text, /allaqachon sotilgan/);
    assert.equal(balance, 5000);

    // Balans yetmasa — to'lash tugmasi o'rniga kabinetdagi to'ldirish.
    const second = (await store.create({ email: "next.box@firstmail.ltd", price: "15000" })).item;
    telegramCalls.length = 0;
    await tap(bot, `shop_fm_buy:${second.id}`, 9404);
    const poor = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(poor.payload.text, /yetarli emas/);
    assert.ok(poor.payload.reply_markup.inline_keyboard[0][0].web_app, "to'ldirish kabinetda ochiladi");
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("shop: Limitlar posts the packages and sells them from the balance", async () => {
  const limitPrices = require("../api/_limit-prices.js");
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];
  const rpcCalls = [];
  let balance = 20000;
  let fullInfoQuota = 3;

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: href.split("/").pop(), payload: JSON.parse(options.body || "{}") });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    const path = href.slice("https://testproject.supabase.co/rest/v1".length);
    let data;
    if (path === "/rpc/wallet_get") {
      data = { ok: true, balance };
    } else if (path === "/rpc/wallet_buy_limit") {
      const args = JSON.parse(options.body);
      rpcCalls.push(args);
      const pkg = fake.rows.get(`shop_lp:${args.p_package_id}`)?.value;
      if (!pkg) {
        data = { ok: false, error: "not_available" };
      } else if (balance < pkg.price) {
        data = { ok: false, error: "insufficient_funds", price: pkg.price, balance };
      } else {
        balance -= pkg.price;
        fullInfoQuota += pkg.amount;
        data = { ok: true, order_id: 12, balance, kind: pkg.kind, amount: pkg.amount, price: pkg.price, remaining: fullInfoQuota };
      }
    } else if (path.startsWith("/rpc/")) {
      data = null;
    } else {
      data = fake.handle(path, options);
    }
    return new Response(data === null ? "" : JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
  };

  const userId = 7700500;
  const send = async (bot, body) => {
    await bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body }, createRes());
  };
  const tap = (bot, data, updateId) => send(bot, {
    update_id: updateId,
    callback_query: { id: `cb-${updateId}`, data, from: { id: userId, first_name: "Buyer" }, message: { message_id: 81, chat: { id: userId, type: "private" } } },
  });

  try {
    const bot = loadBotWithSupabase();
    const store = limitPrices.createLimitPriceStore(async (path, options) => fake.handle(path, options));
    const fullInfo = (await store.save({ kind: "full_info", amount: 10, price: 15000, hit: true })).item;
    const resetPw = (await store.save({ kind: "reset_pw", amount: 20, price: 9000 })).item;

    // 1) "📦 Limitlar" — yangi post: turlar bo'yicha narxlar, balans, premium emoji.
    await send(bot, {
      update_id: 9501,
      message: { message_id: 9501, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Buyer" }, text: "📦 Limitlar" },
    });
    const post = telegramCalls.find((c) => c.method === "sendMessage" && /Limit paketlari/.test(c.payload.text));
    assert.ok(post, "limit packages post should be sent");
    assert.match(post.payload.text, /10 ta — <b>15 000 so'm<\/b>/);
    assert.match(post.payload.text, /20 ta — <b>9 000 so'm<\/b>/);
    assert.match(post.payload.text, /Balansingiz: <b>20 000 so'm<\/b>/);
    assert.match(post.payload.text, /<tg-emoji emoji-id="\d+">📦<\/tg-emoji>/, "premium emoji in the post");
    const rows = post.payload.reply_markup.inline_keyboard;
    assert.deepEqual(
      rows.flat().filter((b) => b.callback_data).map((b) => b.callback_data),
      [`shop_lp:${fullInfo.id}`, `shop_lp:${resetPw.id}`]
    );
    assert.match(rows.at(-1)[0].web_app?.url || "", /open=topup/);

    // 2) Paket tanlandi — tasdiqlash, pul hali yechilmaydi.
    telegramCalls.length = 0;
    await tap(bot, `shop_lp:${fullInfo.id}`, 9502);
    const confirm = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(confirm.payload.text, /Xaridni tasdiqlang/);
    assert.equal(confirm.payload.reply_markup.inline_keyboard[0][0].callback_data, `shop_lp_pay:${fullInfo.id}`);
    assert.equal(rpcCalls.length, 0);

    // 3) To'lash — limit qo'shiladi.
    telegramCalls.length = 0;
    await tap(bot, `shop_lp_pay:${fullInfo.id}`, 9503);
    const paid = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(paid.payload.text, /Limit qo'shildi/);
    assert.match(paid.payload.text, /\+10/);
    assert.match(paid.payload.text, /<b>13<\/b> ta/);
    assert.match(paid.payload.text, /Qoldiq: <b>5 000 so'm<\/b>/);
    assert.deepEqual(rpcCalls, [{ p_user_id: String(userId), p_package_id: fullInfo.id }]);
    const groupSale = telegramCalls.find((c) => c.method === "sendMessage" && String(c.payload.chat_id) === "-1004434649076");
    assert.ok(groupSale, "limit xaridi asosiy guruhga boradi");
    assert.match(groupSale.payload.text, /#sotuv #limit/);
    assert.match(groupSale.payload.text, /To'liq ma'lumot.*limitidan <b>10 ta<\/b> sotib oldi — 15 000 so'm\./);

    // 4) Balans yetmasa — to'lash o'rniga to'ldirish tugmasi.
    telegramCalls.length = 0;
    await tap(bot, `shop_lp:${resetPw.id}`, 9504);
    const poor = telegramCalls.find((c) => c.method === "editMessageText");
    assert.match(poor.payload.text, /yetarli emas/);
    assert.match(poor.payload.reply_markup.inline_keyboard[0][0].web_app?.url || "", /view=cabinet&open=topup/);

    // 5) O'chirilgan paket.
    telegramCalls.length = 0;
    await tap(bot, "shop_lp:zzzzzz", 9505);
    assert.match(telegramCalls.find((c) => c.method === "editMessageText").payload.text, /sotuvda yo'q/);
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("shop: sale notice reaches the main group without the profile button when the buyer's privacy blocks it", async () => {
  const { createShopNotifier, buildMainGroupSaleText } = require("../api/_shop-notify.js");
  const privacyError = { ok: false, error_code: 400, description: "Bad Request: BUTTON_USER_PRIVACY_RESTRICTED" };
  const fakeTelegram = (sent) => async (url, options = {}) => {
    const payload = JSON.parse(options.body || "{}");
    sent.push(payload);
    const ok = !payload.reply_markup?.inline_keyboard;
    return new Response(JSON.stringify(ok ? { ok: true, result: { message_id: 1 } } : privacyError), { status: ok ? 200 : 400 });
  };
  const sale = { kind: "firstmail", item: { email: "box@firstmail.ltd" }, price: 12000 };
  const buyer = { id: 7700600, first_name: "Vali <x>" };

  assert.equal(
    buildMainGroupSaleText(buyer, sale),
    `#sotuv #firstmail\n<a href="tg://user?id=7700600">Vali &lt;x&gt;</a> <b>box@firstmail.ltd</b> ni sotib oldi — 12 000 so'm.`
  );

  // Kabinet (Vercel) yo'li.
  const cabinetSent = [];
  const notifier = createShopNotifier({ botToken: "1:t", fetchFn: fakeTelegram(cabinetSent), env: { MAIN_GROUP_ID: "-100777" } });
  assert.equal(await notifier.notifyMainGroup(buildMainGroupSaleText(buyer, sale), buyer.id), true);
  assert.deepEqual(cabinetSent.map((p) => [p.chat_id, Boolean(p.reply_markup)]), [["-100777", true], ["-100777", false]]);
  assert.equal(await createShopNotifier({ botToken: "1:t", fetchFn: fakeTelegram([]), env: { MAIN_GROUP_ID: "" } })
    .notifyMainGroup("x", 1), false, "bo'sh MAIN_GROUP_ID — o'chiq");

  // Bot (Cloudflare) yo'li.
  const originalFetch = global.fetch;
  const botSent = [];
  global.fetch = fakeTelegram(botSent);
  try {
    const bot = loadBotWithSupabase();
    await bot.__private.notifyMainGroupSale(buyer, { kind: "limit", item: { kind: "reset_pw", amount: 20 }, price: 9000 });
    const delivered = botSent.filter((p) => String(p.chat_id) === "-1004434649076" && !p.reply_markup?.inline_keyboard);
    assert.equal(delivered.length, 1, "tugmasiz qayta yuborildi");
    assert.match(delivered[0].text, /#sotuv #limit/);
    assert.match(delivered[0].text, /limitidan <b>20 ta<\/b> sotib oldi — 9 000 so'm\./);
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("shop: limit buttons from the 'limit reached' message don't trap the user in shop mode; /start limits opens the packages", async () => {
  const limitPrices = require("../api/_limit-prices.js");
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];
  const externalCalls = [];

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: href.split("/").pop(), payload: JSON.parse(options.body || "{}") });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    if (href.startsWith("https://testproject.supabase.co/rest/v1")) {
      const path = href.slice("https://testproject.supabase.co/rest/v1".length);
      const data = path === "/rpc/wallet_get" ? { ok: true, balance: 3000 } : path.startsWith("/rpc/") ? null : fake.handle(path, options);
      return new Response(data === null ? "" : JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }
    externalCalls.push(href);
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  const userId = 7700700;
  const send = (bot, body) => bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body }, createRes());
  const text = (updateId, value) => send(global.__bot, {
    update_id: updateId,
    message: { message_id: updateId, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Ali" }, text: value },
  });

  try {
    const bot = loadBotWithSupabase();
    global.__bot = bot;
    await limitPrices.createLimitPriceStore(async (path, options) => fake.handle(path, options)).save({ kind: "full_info", amount: 5, price: 10000 });

    // "Limit tugadi" xabaridagi tugma — Limitlar ro'yxati, lekin do'kon rejimisiz.
    await send(bot, {
      update_id: 9701,
      callback_query: { id: "cb-9701", data: "shop_lp_list", from: { id: userId, first_name: "Ali" }, message: { message_id: 90, chat: { id: userId, type: "private" } } },
    });
    assert.ok(telegramCalls.some((c) => c.method === "editMessageText" && /Limit paketlari/.test(c.payload.text)));

    telegramCalls.length = 0;
    await text(9702, "1289050 10050");
    assert.ok(!telegramCalls.some((c) => /bo'limidasiz/.test(c.payload.text || "")), "ID tekshiruvi do'kon rejimida bloklanmaydi");
    assert.ok(externalCalls.length > 0, "server check runs");

    // Guruhdagi tugma: t.me/<bot>?start=limits → salomlashuv + Limitlar posti.
    telegramCalls.length = 0;
    await text(9703, "/start limits");
    const posts = telegramCalls
      .filter((c) => c.method === "sendMessage" && String(c.payload.chat_id) === String(userId))
      .map((c) => c.payload.text);
    // Bazada yozuvi yo'q user — yangi: salomlashuvdan keyin foydalanish shartlari.
    assert.equal(posts.length, 3);
    assert.match(posts[1], /BOTDAN FOYDALANISH SHARTLARI/);
    assert.match(posts[2], /Limit paketlari/);

    // Shartlar faqat bir marta yuboriladi.
    telegramCalls.length = 0;
    await text(9704, "/start");
    assert.ok(!telegramCalls.some((c) => /FOYDALANISH SHARTLARI/.test(c.payload.text || "")));
  } finally {
    global.fetch = originalFetch;
    delete global.__bot;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("start: existing bot users don't get the terms of use, recently created ones do", async () => {
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];
  const firstSeen = { 7700801: "2025-01-01T00:00:00.000Z", 7700802: new Date().toISOString() };

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.startsWith("https://api.telegram.org/")) {
      telegramCalls.push({ method: href.split("/").pop(), payload: JSON.parse(options.body || "{}") });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    }
    if (href.startsWith("https://testproject.supabase.co/rest/v1")) {
      const path = href.slice("https://testproject.supabase.co/rest/v1".length);
      const seen = path.match(/^\/bot_users\?user_id=eq\.(\d+)&select=first_seen_at/);
      const data = seen
        ? [{ first_seen_at: firstSeen[seen[1]] }]
        : path.startsWith("/rpc/") ? null : fake.handle(path, options);
      return new Response(data === null ? "" : JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  const termsTo = (userId) => telegramCalls.filter(
    (c) => c.method === "sendMessage" && String(c.payload.chat_id) === String(userId) && /FOYDALANISH SHARTLARI/.test(c.payload.text || "")
  );

  try {
    const bot = loadBotWithSupabase();
    for (const [index, userId] of [7700801, 7700802].entries()) {
      await bot({
        method: "POST",
        headers: { "x-telegram-bot-api-secret-token": "test-secret" },
        query: {},
        body: { update_id: 9801 + index, message: { message_id: 1, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Ali" }, text: "/start" } },
      }, createRes());
    }
    assert.equal(termsTo(7700801).length, 0, "eski user — shartlar yuborilmaydi");
    assert.equal(termsTo(7700802).length, 1, "hozirgina yaratilgan user — shartlar yuboriladi");
    assert.match(termsTo(7700802)[0].payload.text, /<blockquote expandable>/);
  } finally {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[require.resolve("../api/bot.js")];
  }
});

test("shop: main group topup notice names the user and amount, never the balance", () => {
  const { buildMainGroupTopupText } = require("../api/_shop-notify.js");
  assert.equal(
    buildMainGroupTopupText({ id: 7700600, username: "vali_uz" }, 25000),
    "#balans #toldirish\n💰 @vali_uz balansini <b>25 000 so'm</b>ga to'ldirdi."
  );
  assert.equal(
    buildMainGroupTopupText({ id: 7700600, first_name: "Vali <x>" }, 5001),
    `#balans #toldirish\n💰 <a href="tg://user?id=7700600">Vali &lt;x&gt;</a> balansini <b>5 001 so'm</b>ga to'ldirdi.`
  );
});

test("shop: device logout texts — masked email in group, full email only to the user", () => {
  const { buildMainGroupDeviceLogoutText, buildDeviceLogoutDoneText, maskEmail } = require("../api/_shop-notify.js");
  assert.equal(maskEmail("player123@gmail.com"), "pl***@gmail.com");
  assert.equal(maskEmail("a@x.io"), "a***@x.io");
  assert.equal(maskEmail("bad"), "");
  const group = buildMainGroupDeviceLogoutText({ id: 42, username: "vali_uz" }, 25000);
  assert.equal(group, "#sotuv #device_logout\n🔐 @vali_uz akkauntini barcha qurilmalardan chiqardi — <b>25 000 so'm</b>.");
  assert.ok(!/@gmail/.test(group));
  const dm = buildDeviceLogoutDoneText("ru", { email: "p<1>@gmail.com", price: 25000, balance: 1500 });
  assert.match(dm, /<code>p&lt;1&gt;@gmail\.com<\/code>/);
  assert.match(dm, /25 000 сум/);
  assert.match(dm, /1 500 сум/);
});

test("mandatory channel key is per bot (beta and prod share one database)", () => {
  const { mandatoryChannelKey, LEGACY_MANDATORY_CHANNEL_KEY } = require("../api/_mandatory-channel-key.js");
  assert.equal(mandatoryChannelKey("8606040417:AAAA"), "mandatory_channel:8606040417");
  assert.equal(mandatoryChannelKey(" 8868870476:BBBB "), "mandatory_channel:8868870476");
  assert.notEqual(mandatoryChannelKey("8606040417:x"), mandatoryChannelKey("8868870476:y"));
  assert.equal(mandatoryChannelKey(""), LEGACY_MANDATORY_CHANNEL_KEY);
  assert.equal(mandatoryChannelKey("not-a-token"), LEGACY_MANDATORY_CHANNEL_KEY);
});

test("027: new bot users get the admin panel default quotas; existing users untouched", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const fs = require("node:fs");
  const path = require("node:path");
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.bot_users (user_id bigint primary key, updated_at timestamptz default now());
    create table public.admin_settings (key text primary key, value jsonb, updated_at timestamptz default now());
  `);
  for (const file of ["012_full_info_quota.sql", "014_reset_pw_quota.sql"]) {
    await db.exec(fs.readFileSync(path.join(__dirname, "..", "supabase", file), "utf8"));
  }
  await db.exec("insert into public.bot_users (user_id) values (1)"); // eski foydalanuvchi: 3 / 3
  await db.exec(fs.readFileSync(path.join(__dirname, "..", "supabase", "027_default_quotas_from_settings.sql"), "utf8"));
  // Qayta ishga tushirish xavfsiz.
  await db.exec(fs.readFileSync(path.join(__dirname, "..", "supabase", "027_default_quotas_from_settings.sql"), "utf8"));

  const quotas = async (id) => (await db.query("select full_info_quota f, reset_pw_quota r from public.bot_users where user_id = $1", [id])).rows[0];

  await db.exec("insert into public.bot_users (user_id) values (2)");
  assert.deepEqual(await quotas(2), { f: 1, r: 1 }, "no setting → 1 / 1");

  await db.exec(`insert into public.admin_settings (key, value) values ('miniapp_settings', '{"defaultFullinfoQuota": 2, "defaultResetPwQuota": 0}')`);
  await db.exec("insert into public.bot_users (user_id) values (3)");
  assert.deepEqual(await quotas(3), { f: 2, r: 0 });

  await db.exec(`update public.admin_settings set value = '{"defaultFullinfoQuota": "x"}'`);
  await db.exec("insert into public.bot_users (user_id) values (4)");
  assert.deepEqual(await quotas(4), { f: 1, r: 1 }, "bad value → 1");

  assert.deepEqual(await quotas(1), { f: 3, r: 3 }, "existing rows untouched");
  await db.exec("update public.bot_users set full_info_quota = 9 where user_id = 2");
  assert.deepEqual(await quotas(2), { f: 9, r: 1 }, "updates are not affected");
  await db.close();
});

test("shop: admin uploads a .txt without price → bot asks price → confirm adds only new accounts; non-admin gets unknown", async () => {
  const originalFetch = global.fetch;
  const fake = createFakeBotSettings();
  const telegramCalls = [];
  const fileText = [
    "Order #x",
    "Package: forever",
    "==========",
    "",
    "existing@firstmail.ltd:old-pass",
    "fresh1@otpzmail.com:pass1",
    "fresh2@durovmail.com:pass2",
    "FRESH1@otpzmail.com:dup-in-file",
  ].join("\n");

  global.fetch = async (url, options = {}) => {
    const href = String(url);

    if (href.startsWith("https://api.telegram.org/file/")) {
      return new Response(fileText, { status: 200, headers: { "content-type": "text/plain" } });
    }

    if (href.startsWith("https://api.telegram.org/")) {
      const method = href.split("/").pop();
      const payload = options.body ? JSON.parse(options.body) : {};
      telegramCalls.push({ method, payload });
      const result = method === "getFile" ? { file_path: "documents/order.txt" } : { message_id: telegramCalls.length };
      return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { "content-type": "application/json" } });
    }

    if (href.startsWith("https://testproject.supabase.co/rest/v1")) {
      const path = href.slice("https://testproject.supabase.co/rest/v1".length);
      const data = path.startsWith("/rpc/") ? null : fake.handle(path, options);
      return new Response(data === null ? "" : JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    }

    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };

  const send = async (bot, body) => {
    await bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body }, createRes());
    await new Promise((resolve) => setImmediate(resolve));
  };
  const docMessage = (updateId, fromId, caption) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: fromId, type: "private" },
      from: { id: fromId, first_name: "A" },
      document: { file_id: "FILE1", file_name: "order.txt", mime_type: "text/plain", file_size: 500 },
      ...(caption ? { caption } : {}),
    },
  });
  const sentTexts = () => telegramCalls.filter((c) => c.method === "sendMessage" || c.method === "editMessageText").map((c) => c.payload.text);

  try {
    const bot = loadBotWithSupabase();
    const adminId = 5081175125;
    const store = shop.createFirstmailStore(async (path, options) => fake.handle(path, options));
    await store.create({ email: "existing@firstmail.ltd", password: "x", price: "1000" });

    // Oddiy foydalanuvchi — odatiy "tushunmadim" javobi, hech narsa yuklanmaydi.
    await send(bot, docMessage(9301, 7700999));
    assert.ok(sentTexts().some((t) => /tushunmadim/.test(t)), "non-admin gets unknown text");
    assert.ok(!telegramCalls.some((c) => c.method === "getFile"), "non-admin file is not downloaded");

    // Admin narxsiz yuboradi — bot narx so'raydi.
    telegramCalls.length = 0;
    await send(bot, docMessage(9302, adminId));
    const prompt = sentTexts().find((t) => /Narxni yozing/.test(t));
    assert.ok(prompt, "admin is asked for a price");
    assert.match(prompt, /Yangi qo'shiladi: <b>2<\/b>/);
    // Fayl ichidagi takror (FRESH1) parserda tushib qoladi; do'kondagisi 1 ta.
    assert.match(prompt, /Faylda yaroqli: <b>3<\/b>/);
    assert.match(prompt, /Do'konda bor \(tashlanadi\): <b>1<\/b>/);

    // Admin narxni yozadi — tasdiq tugmasi chiqadi.
    telegramCalls.length = 0;
    await send(bot, { update_id: 9303, message: { message_id: 9303, chat: { id: adminId, type: "private" }, from: { id: adminId, first_name: "A" }, text: "3 500" } });
    const confirm = telegramCalls.find((c) => c.method === "sendMessage" && /Qo'shamizmi/.test(c.payload.text));
    assert.ok(confirm, "confirm message after price");
    assert.match(confirm.payload.text, /3 500<\/b> so'm/);
    const okButton = confirm.payload.reply_markup.inline_keyboard.flat().find((b) => b.callback_data.startsWith("fm_up_ok:"));

    // Tasdiq — faqat 2 ta yangi akkaunt qo'shiladi.
    await send(bot, { update_id: 9304, callback_query: { id: "cb1", data: okButton.callback_data, from: { id: adminId, first_name: "A" }, message: { message_id: 1, chat: { id: adminId, type: "private" } } } });
    const items = await store.list();
    assert.deepEqual(items.map((i) => i.email).sort(), ["existing@firstmail.ltd", "fresh1@otpzmail.com", "fresh2@durovmail.com"]);
    assert.ok(items.filter((i) => i.email.startsWith("fresh")).every((i) => i.price === "3500" && i.status === "available"));
    assert.equal([...fake.rows.keys()].filter((k) => k.startsWith("fm_upload:")).length, 0, "pending upload is cleaned up");
  } finally {
    global.fetch = originalFetch;
  }
});
