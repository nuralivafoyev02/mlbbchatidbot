// Referal tizimi: api/_referral.js, SQL (supabase/036 — haqiqiy Postgres,
// PGlite), bot havolasi va admin jurnali.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const referral = require("../api/_referral.js");

test("referral: start link, config defaults and admin input", () => {
  assert.equal(referral.parseReferralStart("/start ref_123"), "123");
  assert.equal(referral.parseReferralStart("/start@bot ref_123"), "123");
  assert.equal(referral.parseReferralStart("/start limits"), null);
  assert.equal(referral.parseReferralStart("/start ref_12x"), null);
  assert.equal(referral.referralLink("@checkmlbbidBot", 7), "https://t.me/checkmlbbidBot?start=ref_7");
  assert.equal(referral.referralLink("", 7), null);
  assert.deepEqual(referral.normalizeReferralConfig(null), { enabled: true, percent: 10, minTopup: 50000, welcomePercent: 10 });
  assert.deepEqual(referral.parseReferralInput({ enabled: true, percent: "5", minTopup: "30 000", welcomePercent: "0" }).value,
    { enabled: true, percent: 5, minTopup: 30000, welcomePercent: 0 });
  assert.equal(referral.parseReferralInput({ percent: "51", minTopup: 1, welcomePercent: 1 }).error, "percent_invalid");
  assert.equal(referral.parseReferralInput({ percent: 5, minTopup: "", welcomePercent: 1 }).error, "min_topup_invalid");
  assert.equal(referral.referralRewardOf({ ok: true }), null);
});

async function createDb() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table public.bot_users (user_id bigint primary key, username text, first_name text,
      first_seen_at timestamptz not null default now(), is_blocked boolean not null default false,
      updated_at timestamptz default now());
    grant all on public.bot_users to service_role;
  `);
  for (const file of [
    "007_bot_settings.sql", "012_full_info_quota.sql", "014_reset_pw_quota.sql", "018_quota_usage_events.sql",
    "019_shop_orders.sql", "020_wallet.sql", "021_wallet_exact_amount.sql", "022_wallet_hamyon.sql",
    "023_wallet_provider_columns.sql", "032_redeem_codes.sql",
    "036_referrals.sql", "036_referrals.sql", // qayta ishga tushirish xavfsiz
    "037_referral_min_topup.sql", "037_referral_min_topup.sql",
  ]) {
    await db.exec(fs.readFileSync(path.join(__dirname, "..", "supabase", file), "utf8"));
  }
  // 1..5 — eski foydalanuvchilar, 11..15 — hozir kirganlar.
  await db.exec(`
    insert into bot_users (user_id, first_seen_at) select g, now() - interval '10 days' from generate_series(1, 5) g;
    insert into bot_users (user_id) select generate_series(11, 15);
    grant all on public.bot_settings to service_role;
    set role service_role;
  `);
  const one = async (sql, params) => Object.values((await db.query(sql, params)).rows[0])[0];
  let seq = 0;
  const pay = async (user, amount) => {
    const { topup } = await one("select wallet_create_topup($1, $2, 5, 10, true)", [user, amount]);
    seq += 1;
    const args = [`t${seq}`, topup.pay_amount, topup.id];
    const credit = () => one("select wallet_credit_topup('hamyon', $1, $2, now(), $3)", args);
    return { first: await credit(), again: await credit() };
  };
  const balance = (user) => one("select (wallet_get($1)->>'balance')::int", [user]);
  return { db, one, pay, balance };
}

test("referral sql: only a genuinely new user is bound, once, and never to themselves", async () => {
  const { db, one } = await createDb();
  const bind = (user, ref) => one("select referral_bind($1, $2)", [user, ref]);
  assert.equal((await bind(11, 1)).ok, true);
  assert.equal((await bind(11, 2)).error, "already_bound");
  assert.equal((await bind(2, 1)).error, "not_new");
  assert.equal((await bind(12, 12)).error, "self");
  assert.equal((await bind(12, 999)).error, "referrer_not_found");
  assert.equal((await bind(99, 1)).ok, true, "bot_users yozuvi hali tushmagan yangi odam");
  assert.equal((await bind(13, 12)).ok, true);
  assert.equal((await bind(12, 13)).error, "mutual");
  await db.query("update bot_users set is_blocked = true where user_id = 3");
  assert.equal((await bind(14, 3)).error, "referrer_not_found");
  await db.query(`insert into bot_settings (key, value) values ('referral_config', '{"enabled": false}')`);
  assert.equal((await bind(14, 1)).error, "disabled");
  await db.close();
});

test("referral sql: from 50 000 both sides get 10%, the friend only once, never twice per payment", async () => {
  const { db, one, pay, balance } = await createDb();
  await one("select referral_bind(11, 1)");

  await db.query("update bot_users set first_name = 'Vali' where user_id = 11");
  const small = await pay(11, 49999);
  assert.deepEqual([small.first.bonus, small.first.referral], [undefined, undefined], "50 000 dan kam — ikkalasiga ham yo'q");
  assert.deepEqual(await one("select topup_bonus_preview(11)"), { source: "referral", percent: 10, min: 50000, max: null }, "bonus sarflanmadi");
  assert.equal(await balance(1), 0);

  const big = await pay(11, 50000);
  assert.deepEqual([big.first.bonus, big.first.bonus_percent], [5000, 10]);
  assert.deepEqual(big.first.referral, { referrer_id: 1, amount: 5000, percent: 10, balance: 5000, friend: "Vali" });
  assert.equal((await one("select topup_bonus_preview(11)")).source, null);
  assert.equal(big.again.referral, undefined, "qayta callback mukofot bermaydi");
  assert.equal(await balance(1), 5000);
  assert.equal(await balance(11), 49999 + 50000 + 5000);

  assert.equal((await pay(11, 100000)).first.bonus, undefined, "yangi mijoz bonusi faqat bir marta");
  assert.equal(await balance(1), 15000, "har bir mos to'ldirishdan");
  assert.equal(await one("select count(*)::int from wallet_transactions where kind = 'referral'"), 2);

  const info = await one("select referral_info(1)");
  assert.deepEqual([info.invited, info.paying, info.earned, info.minTopup], [1, 1, 15000, 50000]);
  const stats = await one("select referral_admin_stats()");
  assert.deepEqual([stats.invited, stats.paying, stats.topups, stats.rewards, stats.top[0].user_id], [1, 1, 150000, 15000, "1"]);
  await db.close();
});

test("referral sql: users without a referrer are unaffected; promo bonus does not stack; settings apply", async () => {
  const { db, one, pay, balance } = await createDb();
  const plain = await pay(2, 80000);
  assert.deepEqual([plain.first.balance, plain.first.bonus, plain.first.referral], [80000, undefined, undefined]);

  await one("select referral_bind(12, 1)");
  await db.query("insert into redeem_codes (code, batch_id, kind, amount, max_uses) values ('PROMO20', 'b', 'topup_bonus', 20, 1)");
  await one("select redeem_apply(12, 'PROMO20')");
  assert.deepEqual(await one("select topup_bonus_preview(12)"), { source: "promo", percent: 20, min: 0, max: null });
  const promo = await pay(12, 10000);
  assert.deepEqual([promo.first.bonus, promo.first.bonus_percent], [2000, 20]);
  assert.deepEqual((await pay(12, 50000)).first.bonus, 5000, "referal bonusi keyingisiga qoldi");
  assert.equal((await one("select topup_bonus_preview(2)")).source, null);

  await db.query(`insert into bot_settings (key, value) values ('referral_config', '{"enabled": true, "percent": 5, "minTopup": 20000, "welcomePercent": 0}')`);
  assert.equal((await pay(12, 20000)).first.referral.amount, 1000);
  await db.query(`update bot_settings set value = '{"percent": "abc", "minTopup": -1}'`);
  assert.equal((await pay(12, 50000)).first.referral.amount, 5000, "buzuq sozlama to'lovni yiqitmaydi");
  await db.query(`update bot_settings set value = '{"enabled": false}'`);
  assert.equal((await pay(12, 90000)).first.referral, undefined);
  await db.query(`delete from bot_settings`);
  await db.query("update bot_users set is_blocked = true where user_id = 1");
  assert.equal((await pay(12, 90000)).first.referral, undefined, "bloklangan taklifchiga berilmaydi");
  assert.equal(await balance(1), 11000);
  await db.close();
});

const KEY_PAYLOAD = Buffer.from(JSON.stringify({ ref: "trybbxovootehqvaiydn", role: "service_role" })).toString("base64url");

function setupBot(rpc, { gate = true } = {}) {
  const originalFetch = global.fetch;
  const originalUsername = process.env.TELEGRAM_BOT_USERNAME;
  Object.assign(process.env, {
    TELEGRAM_BOT_TOKEN: "111:test-token", TELEGRAM_WEBHOOK_SECRET: "test-secret", TELEGRAM_BOT_USERNAME: "testbot",
    ADMIN_IDS: "1", SUPABASE_URL: "https://trybbxovootehqvaiydn.supabase.co", SUPABASE_SERVICE_KEY: `header.${KEY_PAYLOAD}.signature`, MAIN_GROUP_ID: "",
  });
  delete global.__MLBB_BOT_STATS__;
  const BOT_PATH = require.resolve("../api/bot.js");
  delete require.cache[BOT_PATH];
  const sent = [];
  const rpcCalls = [];
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { "content-type": "application/json" } });
    if (href.startsWith("https://api.telegram.org/")) {
      if (href.endsWith("/sendMessage")) sent.push(JSON.parse(options.body));
      if (href.endsWith("/getChatMember")) return ok({ ok: true, result: { status: gate ? "left" : "member" } });
      return ok({ ok: true, result: { message_id: 1 } });
    }
    const name = /\/rpc\/(\w+)/.exec(href)?.[1];
    if (name && rpc[name]) {
      rpcCalls.push({ name, args: JSON.parse(options.body) });
      return ok(rpc[name]);
    }
    if (gate && href.includes("/bot_settings") && href.includes("mandatory_channel")) {
      return ok([{ value: { enabled: true, link: "https://t.me/kanal", chat_id: "@kanal" } }]);
    }
    return ok([]);
  };
  const bot = require("../api/bot.js");
  let id = 9900;
  return {
    sent,
    rpcCalls,
    say: (userId, text) => {
      id += 1;
      const res = { status() { return this; }, json() { return this; } };
      return bot({ method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body: {
        update_id: id,
        message: { message_id: id, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Ali", language_code: "uz" }, text },
      } }, res, {});
    },
    restore: () => {
      global.fetch = originalFetch;
      for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "ADMIN_IDS", "SUPABASE_URL", "SUPABASE_SERVICE_KEY", "MAIN_GROUP_ID"]) delete process.env[key];
      if (originalUsername === undefined) delete process.env.TELEGRAM_BOT_USERNAME;
      else process.env.TELEGRAM_BOT_USERNAME = originalUsername;
      delete global.__MLBB_BOT_STATS__;
      delete require.cache[BOT_PATH];
    },
  };
}

test("bot: the referral link binds before the membership gate and both sides are told", async () => {
  const ctx = setupBot({ referral_bind: { ok: true } });
  try {
    await ctx.say(8801, "/start ref_77");
    assert.deepEqual(ctx.rpcCalls[0], { name: "referral_bind", args: { p_user_id: "8801", p_referrer_id: "77" } });
    assert.match(ctx.sent.find((m) => String(m.chat_id) === "8801").text, /50 000.*\+10%/s);
    assert.match(ctx.sent.find((m) => String(m.chat_id) === "77").text, /50 000/);
  } finally {
    ctx.restore();
  }

  const old = setupBot({ referral_bind: { ok: false, error: "not_new" } });
  try {
    await old.say(8802, "/start ref_77");
    assert.equal(old.sent.filter((m) => String(m.chat_id) === "77").length, 0);
  } finally {
    old.restore();
  }
});

test("bot: /referral shows the personal link, rules and results with a share button", async () => {
  const ctx = setupBot({ referral_info: { enabled: true, percent: 10, minTopup: 50000, welcomePercent: 0, invited: 4, earned: 15000 } }, { gate: false });
  try {
    await ctx.say(8803, "/referral");
    const reply = ctx.sent.at(-1);
    assert.match(reply.text, /t\.me\/testbot\?start=ref_8803/);
    assert.match(reply.text, /15 000/);
    assert.doesNotMatch(reply.text, /\+0%|\{/, "o'chirilgan bonus ko'rsatilmaydi");
    assert.match(reply.reply_markup.inline_keyboard[0][0].url, /^https:\/\/t\.me\/share\/url/);
  } finally {
    ctx.restore();
  }
});

test("reward message and admin journal", () => {
  const { buildReferralRewardText } = require("../api/_shop-notify.js");
  const reward = referral.referralRewardOf({ referral: { referrer_id: 1, amount: 5000, percent: 10, balance: 7000, friend: "<Vali>" } });
  assert.match(buildReferralRewardText(reward), /&lt;Vali&gt;<\/b> balansini to'ldirdi/);
  assert.match(buildReferralRewardText(reward), /\(10%\): <b>\+5 000 so'm/);
  const { describeAdminAction } = require("../api/_admin-audit.js");
  const entry = describeAdminAction("referral_save", { body: {}, data: { config: { enabled: true, percent: 10, minTopup: 50000, welcomePercent: 5 } } });
  assert.match(entry.text, /10%.*50 000 so'm/s);
});

test("main group is told who invited whom and what both sides got", async () => {
  const { createShopNotifier } = require("../api/_shop-notify.js");
  const reward = referral.referralRewardOf({ referral: { referrer_id: 1, amount: 5000, percent: 10, balance: 987654 } });
  const sent = [];
  const make = (requestFn) => createShopNotifier({
    botToken: "1:t",
    env: { MAIN_GROUP_ID: "-100777" },
    requestFn,
    fetchFn: async (url, options) => { sent.push(JSON.parse(options.body)); return new Response('{"ok":true}', { status: 200 }); },
  });
  const credit = { user_id: 11, amount: 50000, bonus: 5000, bonus_percent: 10 };

  await make(async () => [{ user_id: 1, username: "ali" }, { user_id: 11, first_name: "<Vali>" }]).notifyMainGroupReferral(reward, credit);
  assert.equal(String(sent[0].chat_id), "-100777");
  assert.match(sent[0].text, /#referal/);
  assert.match(sent[0].text, /@ali taklif qilgan .*&lt;Vali&gt;<\/a> balansini <b>50 000/);
  assert.equal(sent[0].text.match(/\+5 000 so'm<\/b> \(10%\)/g).length, 2);
  assert.doesNotMatch(sent[0].text, /987/, "balans qoldig'i guruhga chiqmaydi");
  assert.match(JSON.stringify(sent[0].reply_markup), /user\?id=1"/);

  // Keyingi to'ldirish (do'stga bonus yo'q), ismlarni olib bo'lmasa ham xabar ketadi.
  await make(async () => { throw new Error("db"); }).notifyMainGroupReferral(reward, { user_id: 11, amount: 60000 });
  assert.equal(sent[1].text.match(/➕|\+\d/g).filter((x) => x.startsWith("+")).length, 1);
});

test("the link's bot name comes from the token owner, asked once; env is only a fallback", async () => {
  let calls = 0;
  const ok = async () => { calls += 1; return new Response('{"ok":true,"result":{"username":"checkmlbbidBot"}}'); };
  assert.equal(await referral.resolveBotUsername("1:a", "wrongbot", ok), "checkmlbbidBot");
  assert.equal(await referral.resolveBotUsername("1:a", "", ok), "checkmlbbidBot");
  assert.equal(calls, 1);
  assert.equal(await referral.resolveBotUsername("2:b", "envbot", async () => { throw new Error("net"); }), "envbot");
  assert.equal(await referral.resolveBotUsername("2:b", "", ok), "checkmlbbidBot", "xato eslab qolinmaydi");
});

test("friends list: biggest bonus first, then the newest; names attached", async () => {
  const data = {
    referrals: [
      { user_id: 13, created_at: "2026-12-28T10:00:00Z" },
      { user_id: 12, created_at: "2026-12-27T10:00:00Z" },
      { user_id: 11, created_at: "2026-12-26T10:00:00Z" },
      { user_id: 14, created_at: "2026-12-25T10:00:00Z" },
    ],
    referral_rewards: [{ user_id: 11, amount: 5000 }, { user_id: 12, amount: 7000 }, { user_id: 11, amount: 6000 }],
    bot_users: [{ user_id: 11, first_name: "Vali", username: "vali" }],
  };
  const urls = [];
  const list = await referral.listReferralFriends(async (url) => { urls.push(url); return data[/^\/(\w+)/.exec(url)[1]]; }, 1);
  assert.deepEqual(list.map((f) => [f.user_id, f.earned, f.topups]), [["11", 11000, 2], ["12", 7000, 1], ["13", 0, 0], ["14", 0, 0]]);
  assert.deepEqual([list[0].first_name, list[0].username, list[1].first_name], ["Vali", "vali", ""]);
  assert.ok(urls.slice(0, 2).every((u) => u.includes("referrer_id=eq.1&")), "faqat o'z do'stlari");
  assert.deepEqual(await referral.listReferralFriends(async () => [], 1), []);
});
