// Pullik xizmatlar bahosi: api/_reviews.js, SQL (supabase/038 — haqiqiy Postgres,
// PGlite), botdagi oqim, xizmat tugagandagi so'rov va Mini App bloki.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const reviews = require("../api/_reviews.js");
const { WIDGET_TEXTS, injectReviews } = require("../api/_reviews-widget.js");

const LANGS = ["uz", "ru", "en", "id", "mn"];
const BOT_TOKEN = "123456:test-token";
const GROUP = "-100777";
const USER = 7700900;
const vars = (s) => (s.match(/\{\w+\}/g) || []).sort();

test("reviews: every text exists in all five languages with the same placeholders", () => {
  for (const map of [reviews.TEXTS, WIDGET_TEXTS]) {
    assert.deepEqual(Object.keys(map).sort(), [...LANGS].sort());
    for (const lang of LANGS) {
      assert.deepEqual(Object.keys(map[lang]).sort(), Object.keys(map.uz).sort(), lang);
      for (const key of Object.keys(map.uz)) assert.deepEqual(vars(map[lang][key]), vars(map.uz[key]), `${lang}.${key}`);
    }
  }
  assert.match(reviews.reviewText("uz", "ask", { service: reviews.reviewText("uz", "change_email") }), /«Pochta almashtirish» xizmatini baholang/);
});

test("reviews: callbacks, comment cleaning and what counts as a comment", () => {
  assert.deepEqual(reviews.parseReviewCallback("rv:12:5"), { kind: "rate", id: "12", rating: 5 });
  assert.deepEqual(reviews.parseReviewCallback("rva:12:1"), { kind: "anonymous", id: "12", anonymous: true });
  assert.deepEqual(reviews.parseReviewCallback("rvs:12"), { kind: "skip", id: "12" });
  for (const bad of ["rv:12:0", "rv:12:6", "rv:12", "rva:12:2", "rvs:12:1", "rv:x:1", "shop_fm:1"]) assert.equal(reviews.parseReviewCallback(bad), null, bad);
  assert.equal(reviews.cleanComment("  Zo'r!\u202e \n\n pochtam alisher@gmail.com "), "Zo'r!\npochtam al***@gmail.com");
  assert.equal(reviews.looksLikeComment("123456789 (1234)"), false);
  assert.equal(reviews.looksLikeComment("👍"), true);
  assert.equal(reviews.looksLikeComment("Rahmat"), true);
});

async function createDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "038_service_reviews.sql"), "utf8");
  await db.exec(sql);
  await db.exec(sql); // qayta ishga tushirish xavfsiz
  await db.exec("set role service_role");
  return db;
}

test("reviews sql: newest first, one service only, hidden and unrated stay out, anonymous names never leave", async () => {
  const db = await createDb();
  await db.exec(`
    insert into service_reviews (service, user_id, first_name, rating, comment, rated_at, hidden) values
      ('unbind', 1, 'Ali', 5, 'Zo''r', now() - interval '3 hours', false),
      ('unbind', 2, 'Vali', 2, null, now() - interval '1 hour', false),
      ('unbind', 3, 'Yomon', 1, 'haqorat', now(), true),
      ('change_email', 1, 'Ali', 4, null, now(), false);
    insert into service_reviews (service, user_id, first_name) values ('unbind', 4, 'Kutmoqda');
    insert into service_review_prefs values (1, true);
  `);
  const list = async (...args) => (await db.query("select service_reviews_list($1, $2, $3) as r", args)).rows[0].r;
  const all = await list("unbind", 10, 0);
  assert.deepEqual([all.count, Number(all.average)], [2, 3.5]);
  assert.deepEqual(all.items.map((r) => [r.rating, r.name, r.anonymous, r.comment]), [[2, "Vali", false, null], [5, null, true, "Zo'r"]]);
  assert.ok(!/Ali|user_id/.test(JSON.stringify(all)));
  assert.deepEqual((await list("unbind", 1, 1)).items.map((r) => r.rating), [5]);

  await assert.rejects(db.query("insert into service_reviews (service, user_id, rating, rated_at) values ('unbind', 1, 6, now())"));
  await assert.rejects(db.query("insert into service_reviews (service, user_id, comment) values ('unbind', 1, 'bahosiz')"));
  await db.exec("reset role; set role anon");
  await assert.rejects(db.query("select * from service_reviews"), /permission denied/);
  await assert.rejects(db.query("select service_reviews_list('unbind')"), /permission denied/);
  await db.close();
});

// Supabase REST o'rnida PGlite: bot va API yuborgan filtrlar haqiqiy bazada ishlaydi.
async function setup({ toggles = null } = {}) {
  const db = await createDb();
  const telegram = [];
  const used = new Set(); // jurnalda yakunlangan xizmatlar: "eq.<xizmat>"
  const original = global.fetch;
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const lit = (v) => (v === null ? "null" : `'${String(v).replace(/'/g, "''")}'`);
  const where = (params) => [...params].filter(([k]) => !["select", "on_conflict", "limit", "order"].includes(k)).map(([k, v]) =>
    v === "is.null" ? `${k} is null` : v === "not.is.null" ? `${k} is not null` : `${k} = ${lit(v.replace(/^eq\./, ""))}`).join(" and ");
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const body = options.body ? JSON.parse(options.body) : {};
    if (href.startsWith("https://api.telegram.org/")) {
      telegram.push({ method: href.split("/").pop(), payload: body });
      return reply({ ok: true, result: { message_id: 900 + telegram.length } });
    }
    if (href.startsWith("https://api.jebray.com/")) return reply({ success: true, session_id: "sess_1234567", old_email: "old@gmail.com", new_email: "new@gmail.com" });
    const parsed = new URL(href);
    const table = parsed.pathname.replace("/rest/v1/", "");
    if (table === "service_reviews" || table === "service_review_prefs") {
      const keys = Object.keys(body);
      const sql = options.method === "POST"
        ? `insert into ${table} (${keys}) values (${keys.map((k) => lit(body[k]))}) ${table.endsWith("prefs") ? "on conflict (user_id) do update set anonymous = excluded.anonymous" : ""} returning *`
        : options.method === "PATCH"
          ? `update ${table} set ${keys.map((k) => `${k} = ${lit(body[k])}`)} where ${where(parsed.searchParams)} returning *`
          : `select * from ${table} where ${where(parsed.searchParams)} ${parsed.searchParams.get("order") ? "order by id desc" : ""}`;
      return reply((await db.query(sql)).rows);
    }
    if (table === "reseller_service_events" && options.method !== "POST") return reply(used.has(parsed.searchParams.get("service")) ? [{ id: 1 }] : []);
    if (table === "rpc/service_reviews_list") {
      return reply((await db.query("select service_reviews_list($1, $2, $3) as r", [body.p_service, body.p_limit, body.p_offset])).rows[0].r);
    }
    if (table === "rpc/wallet_get") return reply({ ok: true, balance: 100000 });
    if (table === "rpc/wallet_admin_adjust") return reply({ ok: true, balance: 70000 });
    if (table === "bot_settings" && /service_toggles/.test(parsed.search) && toggles) return reply([{ key: "x", value: toggles }]);
    return reply([]);
  };
  Object.assign(process.env, {
    TELEGRAM_BOT_TOKEN: BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET: "s", ADMIN_IDS: "1", MAIN_GROUP_ID: GROUP,
    SUPABASE_URL: "https://testproject.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test",
    JEBRAY_CHANGE_EMAIL_ENABLED: "true", JEBRAY_UNBIND_ENABLED: "true", JEBRAY_DEVICE_LOGOUT_ENABLED: "true", JEBRAY_RESELLER_API_KEY: "k",
  });
  delete global.__MLBB_BOT_STATS__;
  for (const file of ["../api/bot.js", "../api/account.js"]) delete require.cache[require.resolve(file)];

  const res = () => ({ statusCode: 200, status(c) { this.statusCode = c; return this; }, setHeader() { return this; }, json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, end() { return this; } });
  const bot = require("../api/bot.js");
  const account = require("../api/account.js");
  const from = { id: USER, first_name: "Ali <b>", username: "ali_uz", language_code: "uz" };
  let seq = 1;
  const update = async (body) => {
    await bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "s" }, query: {}, body: { update_id: seq += 1, ...body } }, res());
    await new Promise((r) => setImmediate(r));
  };
  const initData = () => {
    const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify(from) });
    const check = [...params].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("\n");
    const secret = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
    params.set("hash", crypto.createHmac("sha256", secret).update(check).digest("hex"));
    return params.toString();
  };
  return {
    db, telegram, used,
    tap: (data, id = USER) => update({ callback_query: { id: "c", from: { ...from, id }, message: { message_id: 50, chat: { id, type: "private" } }, data } }),
    say: (text, extra) => update({ message: { message_id: seq, chat: { id: USER, type: "private" }, from, text, ...extra } }),
    api: async (body) => { const r = res(); await account({ method: "POST", headers: {}, query: {}, body: { initData: initData(), ...body } }, r); return { status: r.statusCode, body: JSON.parse(r.body) }; },
    group: () => telegram.filter((c) => c.method === "sendMessage" && String(c.payload.chat_id) === GROUP).map((c) => c.payload.text),
    rows: async () => (await db.query("select * from service_reviews order by id")).rows,
    close: async () => { global.fetch = original; await db.close(); },
  };
}

test("reviews: each finished service asks separately; rating, comment and anonymity go to the group and the mini app", async () => {
  const x = await setup();
  try {
    const start = await x.api({ action: "change_email", step: "start", email: "old@gmail.com" });
    const confirm = () => x.api({ action: "change_email", step: "confirm", session: start.body.session, code: "123456", email: "old@gmail.com", emailNew: "new@gmail.com" });
    assert.equal((await x.rows()).length, 0, "tugamagan xizmat baholanmaydi");
    assert.equal((await confirm()).status, 200);
    const asks = () => x.telegram.filter((c) => /xizmatini baholang/.test(c.payload.text || ""));
    assert.equal(asks().length, 1);
    assert.match(asks()[0].payload.text, /Pochta almashtirish/);
    const buttons = asks()[0].payload.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map((b) => [b.text, b.callback_data]), [1, 2, 3, 4, 5].map((n) => [String(n), `rv:1:${n}`]));
    assert.ok(buttons.every((b) => /^\d+$/.test(b.icon_custom_emoji_id)), "har bir tugmada yulduz ikonkasi");
    await confirm();
    assert.equal(asks().length, 2, "har foydalanishda alohida so'raladi");

    await x.tap("rv:1:4", USER + 1);
    assert.equal((await x.rows())[0].rating, null, "begona odam baholay olmaydi");
    await x.tap("rv:1:4");
    await x.tap("rv:1:1");
    const prompts = x.telegram.filter((c) => c.method === "sendMessage" && /Shu xabarga reply qilib izoh/.test(c.payload.text));
    assert.deepEqual(prompts.map((c) => c.payload.reply_parameters?.message_id), [50], "izoh baholangan postga reply qilib, bir marta so'raladi");
    assert.equal((await x.rows())[0].rating, 4, "baho bir marta qo'yiladi");
    assert.match(x.group().at(-1), /#baho #change_email\n⭐⭐⭐⭐ @ali_uz <b>«Pochta almashtirish»<\/b> xizmatini <b>4 yulduz/);

    await x.tap("rva:1:1");
    await x.say("Zo'r xizmat <script>, pochtam alisher@gmail.com");
    assert.equal((await x.rows())[0].comment, "Zo'r xizmat <script>, pochtam al***@gmail.com");
    assert.match(x.group().at(-1), /#izoh #change_email[\s\S]*&lt;script&gt;[\s\S]*anonim/);

    const listed = await x.api({ action: "reviews", service: "change_email" });
    assert.deepEqual([listed.body.count, listed.body.average, listed.body.hasMore], [1, 4, false]);
    assert.deepEqual([listed.body.items[0].name, listed.body.items[0].anonymous], ["", true]);
    assert.equal((await x.api({ action: "reviews", service: "unbind" })).body.count, 0);
    assert.equal((await x.api({ action: "reviews", service: "x" })).status, 400);

    // Kabinetdagi kalit — o'sha sozlama.
    assert.equal((await x.api({ action: "cabinet" })).body.reviewAnonymous, true);
    assert.equal((await x.api({ action: "set_review_anonymous", value: "yes" })).status, 400);
    assert.equal((await x.api({ action: "set_review_anonymous", value: false })).body.anonymous, false);
    assert.equal((await x.api({ action: "reviews", service: "change_email" })).body.items[0].name, "Ali <b>");
  } finally {
    await x.close();
  }
});

test("reviews: commands, menu buttons and IDs are not comments; a long comment is asked again; skip ends it", async () => {
  const x = await setup();
  try {
    for (let i = 0; i < 5; i += 1) await x.db.query("insert into service_reviews (service, user_id) values ('unbind', $1)", [USER]);
    let id = 0;
    for (const text of ["/help", "🌐 Tilni o'zgartirish", "123456789 (1234)"]) {
      const label = text.startsWith("🌐") ? require("../api/locales/uz.json").btn_language : text;
      await x.tap(`rv:${id += 1}:5`);
      await x.say(label);
      await x.say("keyingi oddiy matn");
      assert.equal((await x.rows())[id - 1].comment, null, text);
    }
    await x.tap("rv:4:3");
    await x.say("a".repeat(501));
    assert.match(x.telegram.at(-1).payload.text, /500/);
    await x.say("qisqa izoh");
    assert.equal((await x.rows())[3].comment, "qisqa izoh");

    await x.tap("rv:5:2");
    await x.tap("rvs:5");
    assert.equal(x.telegram.at(-1).method, "deleteMessage");
    await x.say("bu izoh emas");
    assert.equal((await x.rows())[4].comment, null);

    // Rejim yopilgan (yoki muddati o'tgan) bo'lsa ham so'rovning o'ziga reply — izoh.
    const reply_to_message = { message_id: 60, reply_markup: reviews.commentKeyboard("uz", "5", false) };
    await x.say("kechikkan izoh", { reply_to_message });
    assert.equal((await x.rows())[4].comment, "kechikkan izoh");
    await x.say("ikkinchi marta", { reply_to_message });
    assert.equal((await x.rows())[4].comment, "kechikkan izoh", "izoh bir marta yoziladi");
  } finally {
    await x.close();
  }
});

test("reviews: rating from the mini app — one per use, only after using the service, listed at once", async () => {
  const x = await setup();
  try {
    const check = async () => (await x.api({ action: "reviews", service: "unbind" })).body.status;
    const submit = (extra) => x.api({ action: "review_submit", service: "unbind", rating: 5, comment: "Ajoyib", ...extra });
    assert.equal(await check(), "no_use");
    assert.deepEqual([(await submit()).status, (await submit()).body.error], [409, "no_use"]);
    for (const bad of [{ rating: 0 }, { rating: 6 }, { rating: 4.5 }, { rating: "x" }, { comment: "a".repeat(501) }, { service: "x" }]) assert.equal((await submit(bad)).status, 400);
    assert.equal((await x.rows()).length, 0);

    // Baholash tizimidan oldin foydalangan odam — bitta baho.
    x.used.add("eq.unbind");
    assert.equal(await check(), "ok");
    const saved = await submit();
    assert.deepEqual([saved.status, saved.body.list.count, saved.body.list.items[0].comment, saved.body.list.items[0].name], [200, 1, "Ajoyib", "Ali <b>"]);
    assert.equal(x.group().length, 1, "guruhga bitta xabar");
    assert.match(x.group()[0], /#baho #izoh #unbind\n⭐{5} @ali_uz[\s\S]*<blockquote>Ajoyib/);
    assert.equal(saved.body.status, "already");
    assert.equal(await check(), "already");
    assert.equal((await x.api({ action: "reviews", service: "unbind", offset: 10 })).body.status, undefined, "keyingi sahifalarda so'ralmaydi");
    assert.equal((await submit()).body.error, "already");

    // Yangi foydalanish — kutayotgan qator to'ldiriladi, botdagi tugma endi ishlamaydi.
    await x.db.query("insert into service_reviews (service, user_id) values ('unbind', $1)", [USER]);
    const second = await submit({ rating: 2, comment: "" });
    assert.deepEqual([second.body.list.count, second.body.list.items[0].rating], [2, 2]);
    await x.tap("rv:2:5");
    assert.deepEqual((await x.rows()).map((r) => r.rating), [5, 2]);
  } finally {
    await x.close();
  }
});

test("reviews: admins rate from the mini app without having used the service, as often as they like", async () => {
  const x = await setup();
  try {
    process.env.ADMIN_IDS = `1,${USER}`;
    const status = async () => (await x.api({ action: "reviews", service: "unbind" })).body.status;
    for (const rating of [5, 3]) {
      assert.equal(await status(), "ok");
      const r = await x.api({ action: "review_submit", service: "unbind", rating, comment: "Admin" });
      assert.deepEqual([r.status, r.body.status, r.body.list.items[0].rating], [200, "ok", rating]);
    }
    assert.equal((await x.api({ action: "review_submit", service: "unbind", rating: 6 })).status, 400);
    process.env.ADMIN_IDS = "1";
    assert.equal(await status(), "already", "admin bo'lmaganda cheklov joyida");
  } finally {
    await x.close();
  }
});

test("reviews: past customers are invited once, for their last service, without admins", async () => {
  const reply = {
    reseller_service_events: [{ user_id: "5", service: "unbind" }, { user_id: "5", service: "device_logout" }, { user_id: "6", service: "change_email" }, { user_id: "7", service: "unbind" }, { user_id: "1", service: "unbind" }],
    service_reviews: [{ user_id: 7 }],
    bot_users: [{ user_id: 5, username: "gojo", first_name: "G", preferred_language: null, language_code: "ru-RU" }, { user_id: 6, preferred_language: "mn", language_code: "en" }],
  };
  const list = await reviews.listUnaskedCustomers(async (url) => reply[/^\/(\w+)/.exec(url)[1]], ["1"]);
  assert.deepEqual(list.map((u) => [u.id, u.service, u.lang]), [["5", "unbind", "ru"], ["6", "change_email", "mn"]]);
});

test("reviews: switched off in the panel, nothing is asked or shown and the service still works", async () => {
  const x = await setup({ toggles: { reviews: false } });
  try {
    const start = await x.api({ action: "change_email", step: "start", email: "old@gmail.com" });
    const done = await x.api({ action: "change_email", step: "confirm", session: start.body.session, code: "123456", email: "old@gmail.com" });
    assert.equal(done.status, 200);
    assert.equal((await x.rows()).length, 0);
    for (const action of ["reviews", "review_submit"]) assert.equal((await x.api({ action, service: "change_email", rating: 5 })).status, 503);
    assert.equal((await x.api({ action: "cabinet" })).body.reviewAnonymous, null);
  } finally {
    await x.close();
  }
});

test("reviews: without migration 038 the service finishes normally and nothing is sent", async () => {
  const sent = [];
  const request = async () => { throw new Error("Supabase HTTP 404: PGRST205"); };
  await assert.rejects(reviews.askForReview({ request, send: async (m) => sent.push(m), user: { id: 1 }, service: "unbind", lang: "uz" }));
  assert.equal(sent.length, 0);

  const page = injectReviews("<body>x</body>", "unbind");
  assert.ok(page.indexOf("svcReviews") < page.indexOf("</body>") && /var SERVICE = "unbind"/.test(page));
  assert.doesNotThrow(() => new Function(page.split('<script id="svc-reviews-script">')[1].split("</script>")[0]));
});
