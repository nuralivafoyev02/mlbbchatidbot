// Redeem (promo) kodlar: kod yaratish/normallashtirish (api/_redeem.js),
// SQL (supabase/032_redeem_codes.sql — haqiqiy Postgres, PGlite), botdagi
// /redeem buyrug'i va admin panel API.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const redeem = require("../api/_redeem.js");

// ---------------------------------------------------------------------------
// api/_redeem.js
// ---------------------------------------------------------------------------
test("redeem: codes are normalized from any messy input", () => {
  assert.equal(redeem.normalizeRedeemCode(" [abcde-fghjk] "), "ABCDEFGHJK");
  assert.equal(redeem.normalizeRedeemCode('"ABCDE FGHJK".'), "ABCDEFGHJK");
  assert.equal(redeem.normalizeRedeemCode("ａｂｃｄｅ—ｆｇｈｊｋ"), "ABCDEFGHJK", "to'liq kenglikdagi belgilar ham");
  assert.equal(redeem.normalizeRedeemCode("<b>bayram_2026</b>!"), "BBAYRAM2026B");
  assert.equal(redeem.formatRedeemCode("abcdefghjk"), "ABCDE-FGHJK");
  assert.equal(redeem.formatRedeemCode("BAYRAM2026"), "BAYRAM2026", "admin kodi bo'linmaydi");
  assert.equal(redeem.formatRedeemCode("PROMO"), "PROMO");
});

test("redeem: generated codes use the unambiguous alphabet and a batch never repeats or looks alike", () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(redeem.generateRedeemCode(), /^[A-HJ-NP-Z2-9]{10}$/);
  }
  const batch = redeem.generateRedeemBatch(20);
  assert.equal(new Set(batch).size, 20);
  for (let i = 0; i < batch.length; i += 1) {
    for (let j = i + 1; j < batch.length; j += 1) {
      let diff = 0;
      for (let k = 0; k < 10; k += 1) if (batch[i][k] !== batch[j][k]) diff += 1;
      assert.ok(diff >= 4, `${batch[i]} va ${batch[j]} juda o'xshash`);
    }
  }
});

test("redeem: admin input is validated", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const ok = redeem.normalizeRedeemInput({ kind: "balance", amount: "5 000", count: "1", max_uses: "10", expires_at: "2026-12-31T19:00:00Z", code: "bayram-2026" }, now);
  assert.deepEqual(ok.value, {
    kind: "balance",
    amount: 5000,
    maxBonus: null,
    count: 1,
    maxUses: 10,
    expiresAt: "2026-12-31T19:00:00.000Z",
    note: null,
    customCode: "BAYRAM2026",
  });
  const check = (input, error) => assert.equal(redeem.normalizeRedeemInput(input, now).error, error);
  check({ kind: "bind_info", amount: 1 }, "kind_invalid");
  check({ kind: "full_info", amount: "0" }, "amount_invalid");
  check({ kind: "full_info", amount: "-3" }, "amount_invalid");
  check({ kind: "topup_bonus", amount: "150" }, "percent_invalid");
  check({ kind: "topup_bonus", amount: "10", max_bonus: "abc" }, "max_bonus_invalid");
  check({ kind: "full_info", amount: 1, count: 21 }, "count_invalid");
  assert.equal(redeem.normalizeRedeemInput({ kind: "full_info", amount: 1, count: 20 }, now).value.count, 20);
  check({ kind: "full_info", amount: 1, max_uses: 0 }, "uses_invalid");
  check({ kind: "full_info", amount: 1, expires_at: "2026-11-01T00:00:00Z" }, "expiry_past");
  check({ kind: "full_info", amount: 1, expires_at: "ertaga" }, "expiry_invalid");
  check({ kind: "full_info", amount: 1, count: 2, code: "MYCODE" }, "custom_code_single");
  check({ kind: "full_info", amount: 1, code: "a-b" }, "custom_code_invalid");
  assert.equal(redeem.normalizeRedeemInput({ kind: "topup_bonus", amount: 10, max_bonus: "20 000" }, now).value.maxBonus, 20000);
});

test("redeem store: creates a batch in one insert and retries on a rare collision", async () => {
  const calls = [];
  let fail = true;
  const store = redeem.createRedeemStore(async (reqPath, options = {}) => {
    calls.push({ reqPath, options });
    if (options.method === "POST") {
      if (fail) {
        fail = false;
        throw new Error('Supabase HTTP 409: duplicate key value violates unique constraint "redeem_codes_code_key"');
      }
      return options.body.map((row, i) => ({ id: i + 1, used_count: 0, is_active: true, created_at: "2026-12-01T00:00:00Z", ...row }));
    }
    return [];
  });
  const result = await store.create({ kind: "full_info", amount: 5, count: 3, max_uses: 1 });
  assert.equal(result.ok, true);
  assert.equal(result.codes.length, 3);
  assert.equal(calls.filter((c) => c.options.method === "POST").length, 2);
  assert.ok(result.codes.every((c) => c.batch_id === result.batch_id && c.status === "active" && /^[A-Z2-9]{5}-[A-Z2-9]{5}$/.test(c.display)));

  const taken = redeem.createRedeemStore(async () => { throw new Error("Supabase HTTP 409: 23505"); });
  assert.equal((await taken.create({ kind: "balance", amount: 5000, code: "BAYRAM" })).error, "code_taken");
});

// ---------------------------------------------------------------------------
// supabase/032_redeem_codes.sql — haqiqiy Postgres (PGlite)
// ---------------------------------------------------------------------------
async function createDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.bot_users (user_id bigint primary key, updated_at timestamptz default now());
    grant all on public.bot_users to service_role;
  `);
  for (const file of [
    "007_bot_settings.sql",
    "012_full_info_quota.sql",
    "014_reset_pw_quota.sql",
    "018_quota_usage_events.sql",
    "019_shop_orders.sql",
    "020_wallet.sql",
    "021_wallet_exact_amount.sql",
    "022_wallet_hamyon.sql",
    "023_wallet_provider_columns.sql",
    "032_redeem_codes.sql",
    "032_redeem_codes.sql", // qayta ishga tushirish xavfsiz
  ]) {
    await db.exec(fs.readFileSync(path.join(__dirname, "..", "supabase", file), "utf8"));
  }
  await db.exec(`
    insert into bot_users (user_id) select generate_series(1, 30);
    set role service_role;
  `);
  const one = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];
  const addCode = (code, kind, amount, extra = {}) =>
    db.query(
      `insert into redeem_codes (code, batch_id, kind, amount, max_uses, max_bonus, expires_at, is_active)
       values ($1, 'b1', $2, $3, $4, $5, $6, $7)`,
      [code, kind, amount, extra.uses ?? 1, extra.maxBonus ?? null, extra.expiresAt ?? null, extra.active ?? true]
    );
  return { db, one, addCode };
}

test("redeem sql: limit codes add quota once per person and run out after max_uses", async () => {
  const { db, one, addCode } = await createDb();
  await addCode("LIMITFIVE1", "full_info", 5, { uses: 2 });

  const first = await one("select redeem_apply(1, ' [limit-five-1] ')");
  assert.deepEqual([first.ok, first.kind, first.amount, first.remaining], [true, "full_info", 5, 8]);
  assert.equal(await one("select full_info_quota from bot_users where user_id = 1"), 8);
  assert.equal((await one("select redeem_apply(1, 'limitfive1')")).error, "already_used");
  assert.equal((await one("select redeem_apply(2, 'LIMIT FIVE 1')")).ok, true);
  assert.equal((await one("select redeem_apply(3, 'LIMITFIVE1')")).error, "exhausted");
  assert.equal(await one("select used_count from redeem_codes where code = 'LIMITFIVE1'"), 2);
  assert.equal(await one("select count(*)::int from quota_usage_events where source = 'redeem'"), 2);

  await addCode("RESETCODE1", "reset_pw", 2);
  assert.equal((await one("select redeem_apply(4, 'RESETCODE1')")).remaining, 5);
  await db.close();
});

test("redeem sql: balance code gives each of N people the amount; expired / disabled codes do nothing", async () => {
  const { db, one, addCode } = await createDb();
  await addCode("PULBERAMIZ", "balance", 5000, { uses: 10 });
  for (let user = 1; user <= 10; user += 1) {
    const r = await one("select redeem_apply($1, 'PULBERAMIZ')", [user]);
    assert.deepEqual([r.ok, r.balance], [true, 5000]);
  }
  assert.equal((await one("select redeem_apply(11, 'PULBERAMIZ')")).error, "exhausted");
  assert.equal(await one("select sum(balance)::int from wallets"), 50000);
  assert.equal(await one("select kind from wallet_transactions where user_id = 3"), "redeem");

  await addCode("ESKIKOD123", "balance", 1000, { expiresAt: new Date(Date.now() - 60000).toISOString() });
  await addCode("OCHIQ12345", "balance", 1000, { active: false });
  assert.equal((await one("select redeem_apply(1, 'ESKIKOD123')")).error, "expired");
  assert.equal((await one("select redeem_apply(1, 'OCHIQ12345')")).error, "inactive");
  assert.equal(await one("select balance from wallets where user_id = 1"), 5000);
  await db.close();
});

test("redeem sql: top-up bonus is added to the next payment once, capped by max_bonus", async () => {
  const { db, one, addCode } = await createDb();
  await addCode("BONUSTEN10", "topup_bonus", 10, { uses: 5, maxBonus: 3000 });
  await addCode("BONUSTWO20", "topup_bonus", 20, { uses: 5 });

  const got = await one("select redeem_apply(1, 'BONUSTEN10')");
  assert.deepEqual([got.ok, got.kind, got.amount, got.max_bonus], [true, "topup_bonus", 10, 3000]);
  assert.equal((await one("select redeem_apply(1, 'BONUSTWO20')")).error, "bonus_pending", "bir vaqtda bitta bonus");

  const { topup } = await one("select wallet_create_topup(1, 50000, 5, 10, true)");
  const credit = await one("select wallet_credit_topup('hamyon', 'p1', $1, now(), $2)", [topup.pay_amount, topup.id]);
  assert.deepEqual([credit.status, credit.amount, credit.bonus, credit.bonus_percent, credit.balance], ["credited", 50000, 3000, 10, 53000]);
  assert.equal(await one("select status from wallet_bonuses where user_id = 1"), "applied");

  // Bonus ishlatildi — keyingi to'ldirishga qo'shilmaydi, yangi bonus kodi esa endi ishlaydi.
  const second = (await one("select wallet_create_topup(1, 10000, 5, 10, true)")).topup;
  const plain = await one("select wallet_credit_topup('hamyon', 'p2', $1, now(), $2)", [second.pay_amount, second.id]);
  assert.equal(plain.bonus, undefined);
  assert.equal((await one("select redeem_apply(1, 'BONUSTWO20')")).ok, true);
  const third = (await one("select wallet_create_topup(1, 15000, 5, 10, true)")).topup;
  assert.equal((await one("select wallet_credit_topup('hamyon', 'p3', $1, now(), $2)", [third.pay_amount, third.id])).bonus, 3000);

  const ledger = (await db.query("select kind, delta from wallet_transactions where user_id = 1 order by id")).rows;
  assert.deepEqual(ledger.map((r) => [r.kind, Number(r.delta)]), [
    ["topup", 50000],
    ["bonus", 3000],
    ["topup", 10000],
    ["topup", 15000],
    ["bonus", 3000],
  ]);
  await db.close();
});

test("redeem sql: an expired bonus is not paid; guessing is stopped after 10 wrong codes", async () => {
  const { db, one, addCode } = await createDb();
  await addCode("BONUSSOON1", "topup_bonus", 10, { expiresAt: new Date(Date.now() + 60000).toISOString() });
  assert.equal((await one("select redeem_apply(2, 'BONUSSOON1')")).ok, true);
  await db.query("update wallet_bonuses set expires_at = now() - interval '1 minute'");
  const { topup } = await one("select wallet_create_topup(2, 20000, 5, 10, true)");
  const credit = await one("select wallet_credit_topup('hamyon', 'x1', $1, now(), $2)", [topup.pay_amount, topup.id]);
  assert.deepEqual([credit.balance, credit.bonus], [20000, undefined]);
  assert.equal(await one("select status from wallet_bonuses where user_id = 2"), "expired");

  for (let i = 0; i < 10; i += 1) {
    assert.equal((await one("select redeem_apply(5, $1)", [`WRONG${i}CODE`])).error, "not_found");
  }
  await addCode("REALCODE99", "full_info", 1);
  assert.equal((await one("select redeem_apply(5, 'REALCODE99')")).error, "too_many_attempts");
  assert.equal((await one("select redeem_apply(6, 'REALCODE99')")).ok, true, "boshqa foydalanuvchiga ta'sir qilmaydi");
  assert.equal((await one("select redeem_apply(999, 'REALCODE99')")).error, "exhausted");
  await db.close();
});

test("redeem sql: a limit code for an unknown user changes nothing", async () => {
  const { db, one, addCode } = await createDb();
  await addCode("NOUSER1234", "full_info", 3);
  assert.equal((await one("select redeem_apply(777, 'NOUSER1234')")).error, "user_not_found");
  assert.equal(await one("select used_count from redeem_codes where code = 'NOUSER1234'"), 0);
  await db.close();
});

// ---------------------------------------------------------------------------
// api/bot.js — /redeem
// ---------------------------------------------------------------------------
const BOT_PATH = require.resolve("../api/bot.js");
const KEY_PAYLOAD = Buffer.from(JSON.stringify({ ref: "trybbxovootehqvaiydn", role: "service_role" })).toString("base64url");

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function setupBot(rpcResult, { mainGroupId = "" } = {}) {
  const calls = { rpc: [], sent: [] };
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes("supabase.co")) {
      if (href.includes("/rpc/redeem_apply")) {
        const body = JSON.parse(options.body);
        calls.rpc.push(body);
        return jsonResponse(typeof rpcResult === "function" ? rpcResult(body) : rpcResult);
      }
      return jsonResponse([]);
    }
    if (href.includes("api.telegram.org/bot")) {
      const method = href.split("/").pop();
      const payload = JSON.parse(options.body || "{}");
      if (method === "sendMessage") calls.sent.push(payload);
      return jsonResponse({ ok: true, result: { message_id: 200 } });
    }
    return jsonResponse({ ok: false }, 404);
  };
  process.env.TELEGRAM_BOT_TOKEN = "123456:test-token";
  process.env.TELEGRAM_WEBHOOK_SECRET = "test-secret";
  process.env.ADMIN_IDS = "1";
  process.env.SUPABASE_URL = "https://trybbxovootehqvaiydn.supabase.co";
  process.env.SUPABASE_SERVICE_KEY = `header.${KEY_PAYLOAD}.signature`;
  process.env.MAIN_GROUP_ID = mainGroupId;
  delete global.__MLBB_BOT_STATS__;
  delete require.cache[BOT_PATH];
  const bot = require("../api/bot.js");
  let updateId = 9100;
  const say = (userId, text) => {
    updateId += 1;
    const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json() { return this; } };
    return bot(
      { method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body: {
        update_id: updateId,
        message: { message_id: updateId, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Ali", language_code: "uz" }, text },
      } },
      res,
      {}
    );
  };
  const restore = () => {
    global.fetch = originalFetch;
    for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "ADMIN_IDS", "SUPABASE_URL", "SUPABASE_SERVICE_KEY", "MAIN_GROUP_ID"]) delete process.env[key];
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[BOT_PATH];
  };
  return { calls, say, restore };
}

test("bot: /redeem with extra symbols sends the clean code and reports the gift", async () => {
  const ctx = setupBot({ ok: true, kind: "balance", amount: 5000, balance: 12000, code: "ABCDEFGHJK" });
  try {
    await ctx.say(4401, "/redeem@checkmlbbidBot  [abcde - fghjk]!");
    assert.deepEqual(ctx.calls.rpc, [{ p_user_id: "4401", p_code: "ABCDEFGHJK" }]);
    const text = ctx.calls.sent.at(-1).text;
    assert.match(text, /Kod qabul qilindi/);
    assert.match(text, /5 000/);
    assert.match(text, /12 000/);
  } finally {
    ctx.restore();
  }
});

test("bot: a successful redeem is posted to the main group with a profile button", async () => {
  const ctx = setupBot({ ok: true, kind: "balance", amount: 5000, balance: 5000, code: "KE6FYFCEPU" }, { mainGroupId: "-1004434649076" });
  try {
    await ctx.say(4404, "/redeem ke6fy-fcepu");
    const group = ctx.calls.sent.filter((m) => String(m.chat_id) === "-1004434649076");
    assert.equal(group.length, 1);
    assert.match(group[0].text, /#redeem/);
    assert.match(group[0].text, /tg:\/\/user\?id=4404/);
    assert.match(group[0].text, /KE6FY-FCEPU/);
    assert.match(group[0].text, /balansiga <b>\+5 000/);
    assert.deepEqual(group[0].reply_markup.inline_keyboard[0][0].url, "tg://user?id=4404");
    assert.match(group[0].reply_markup.inline_keyboard[0][0].text, /Profilni ochish/);
  } finally {
    ctx.restore();
  }

  // Xato bo'lsa guruhga hech narsa ketmaydi.
  const failed = setupBot({ ok: false, error: "already_used" }, { mainGroupId: "-1004434649076" });
  try {
    await failed.say(4405, "/redeem KE6FYFCEPU");
    assert.equal(failed.calls.sent.filter((m) => String(m.chat_id) === "-1004434649076").length, 0);
  } finally {
    failed.restore();
  }
});

test("main group redeem text names what was received for every kind", () => {
  const { buildMainGroupRedeemText } = require("../api/_shop-notify.js");
  const user = { id: 7, username: "ali_ml" };
  assert.match(buildMainGroupRedeemText(user, { code: "X", kind: "full_info", amount: 5 }), /@ali_ml <code>X<\/code> kodini ishga tushirib, «To'liq ma'lumot» limitiga <b>\+5 ta<\/b> oldi/);
  assert.match(buildMainGroupRedeemText(user, { code: "X", kind: "reset_pw", amount: 2 }), /«Parolni tiklash» limitiga <b>\+2 ta/);
  assert.match(buildMainGroupRedeemText(user, { code: "X", kind: "topup_bonus", amount: 10, max_bonus: 20000 }), /\+10%<\/b> bonus \(ko'pi bilan 20 000/);
  assert.match(buildMainGroupRedeemText({ id: 8, first_name: "<Vali>" }, { code: "X", kind: "balance", amount: 1 }), /&lt;Vali&gt;/);
});

test("bot: bare /redeem asks for the code and takes the next message as the code", async () => {
  const ctx = setupBot({ ok: true, kind: "topup_bonus", amount: 10, max_bonus: 20000, expires_at: "2026-12-31T19:00:00Z" });
  try {
    await ctx.say(4402, "/redeem");
    assert.equal(ctx.calls.rpc.length, 0);
    assert.match(ctx.calls.sent.at(-1).text, /Promo kod/);

    await ctx.say(4402, "bonus-kod-2026");
    assert.deepEqual(ctx.calls.rpc, [{ p_user_id: "4402", p_code: "BONUSKOD2026" }]);
    const reply = ctx.calls.sent.at(-1);
    assert.match(reply.text, /\+10%/);
    assert.match(reply.text, /20 000/);
    assert.match(reply.text, /01\.01\.2027 00:00/, "Toshkent vaqtida");
    assert.ok(JSON.stringify(reply.reply_markup).includes("Balansni"), "to'ldirish tugmasi");
  } finally {
    ctx.restore();
  }
});

test("bot: redeem errors are explained in the user's language", async () => {
  const ctx = setupBot(({ p_code }) => ({ ok: false, error: p_code === "USEDCODE" ? "already_used" : p_code === "OLDCODE1" ? "expired" : "boom" }));
  try {
    await ctx.say(4403, "/redeem used-code");
    assert.match(ctx.calls.sent.at(-1).text, /avval ishlatgansiz/);
    await ctx.say(4403, "/redeem OLDCODE1");
    assert.match(ctx.calls.sent.at(-1).text, /muddati tugagan/);
    await ctx.say(4403, "/redeem OTHER123");
    assert.match(ctx.calls.sent.at(-1).text, /tekshirib bo'lmadi/);
  } finally {
    ctx.restore();
  }
});

// ---------------------------------------------------------------------------
// _shop-notify.js — to'ldirish xabari bonus bilan
// ---------------------------------------------------------------------------
test("topup credited text shows the bonus line only when there is a bonus", () => {
  const { buildTopupCreditedText, topupBonusOf } = require("../api/_shop-notify.js");
  const withBonus = buildTopupCreditedText(50000, 53000, topupBonusOf({ bonus: 3000, bonus_percent: 10 }));
  assert.match(withBonus, /Bonus \(10%\): <b>\+3 000/);
  const plain = buildTopupCreditedText(50000, 50000, topupBonusOf({}));
  assert.doesNotMatch(plain, /Bonus/);
});
