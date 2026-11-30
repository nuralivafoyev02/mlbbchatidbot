// Uzoq ishlar (to'liq ma'lumot, parolni tiklash) webhook ichida emas,
// AsyncRunner'da bajarilishi; takror update'lar; Telegram 429 qayta urinishi;
// foydalanuvchi bo'yicha tezlik cheklovi.
const assert = require("node:assert/strict");
const test = require("node:test");

const MODULE_PATH = require.resolve("../api/bot.js");
const KEY_PAYLOAD = Buffer.from(JSON.stringify({ ref: "trybbxovootehqvaiydn", role: "service_role" })).toString("base64url");
const SAMPLE = JSON.parse(require("node:fs").readFileSync(`${__dirname}/../full_info_1718026025.json`, "utf8"));
const ADMIN_ID = 5081175125;

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

// Toza bot moduli + soxta tashqi servislar. `telegram` — har Telegram
// chaqiruvi uchun javob beruvchi (ixtiyoriy).
function setup({ telegram } = {}) {
  const calls = { telegram: [], provider: 0, resetPw: 0, lookup: 0 };
  const originalFetch = global.fetch;

  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (href.includes("supabase.co")) {
      if (href.includes("/rpc/get_full_info_quota") || href.includes("/rpc/get_reset_pw_quota")) {
        return jsonResponse({ allowed: true, remaining: 5, total_limit: 5 });
      }
      if (href.includes("/rpc/consume_")) return jsonResponse({ ok: true, remaining: 4 });
      return jsonResponse([]);
    }
    if (href.includes("api.telegram.org/bot")) {
      const method = href.split("/").pop();
      const payload = JSON.parse(options.body || "{}");
      calls.telegram.push({ method, payload });
      if (telegram) {
        const custom = telegram(method, payload, calls.telegram.length);
        if (custom) return custom;
      }
      return jsonResponse({ ok: true, result: { message_id: 200 } });
    }
    if (href.includes("fullinfo.example.test")) {
      if (href.includes("reset")) {
        calls.resetPw += 1;
        return jsonResponse({ success: true, data: { email: "owner@example.com" } });
      }
      calls.provider += 1;
      return jsonResponse({ success: true, data: SAMPLE.data, elapsed: 1.2 });
    }
    if (href.includes("api.telegra.ph")) {
      return jsonResponse({ ok: true, result: href.includes("createAccount") ? { access_token: "t" } : { url: "https://telegra.ph/x" } });
    }
    calls.lookup += 1;
    return jsonResponse({ ok: false }, 404);
  };

  process.env.TELEGRAM_BOT_TOKEN = "123456:test-token";
  process.env.TELEGRAM_WEBHOOK_SECRET = "test-secret";
  process.env.ADMIN_IDS = String(ADMIN_ID);
  process.env.SUPABASE_URL = "https://trybbxovootehqvaiydn.supabase.co";
  process.env.SUPABASE_SERVICE_KEY = `header.${KEY_PAYLOAD}.signature`;
  process.env.MAIN_GROUP_ID = "";
  process.env.FULL_INFO_API = "https://fullinfo.example.test";
  process.env.FULL_INFO_API_KEY = "test-full-info-key";
  delete global.__MLBB_BOT_STATS__;
  delete require.cache[MODULE_PATH];
  const bot = require("../api/bot.js");

  const send = (body, extra = {}) => {
    const res = createRes();
    return bot(
      { method: "POST", headers: { "x-telegram-bot-api-secret-token": "test-secret" }, query: {}, body },
      res,
      {},
      null,
      extra
    ).then(() => res);
  };
  const message = (updateId, userId, text) => ({
    update_id: updateId,
    message: { message_id: updateId, chat: { id: userId, type: "private" }, from: { id: userId, first_name: "Ali" }, text },
  });

  const restore = () => {
    global.fetch = originalFetch;
    for (const key of ["TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "ADMIN_IDS", "SUPABASE_URL", "SUPABASE_SERVICE_KEY", "MAIN_GROUP_ID", "FULL_INFO_API", "FULL_INFO_API_KEY"]) {
      delete process.env[key];
    }
    delete global.__MLBB_BOT_STATS__;
    delete require.cache[MODULE_PATH];
  };

  return { bot, calls, send, message, restore };
}

test("webhook hands full info to the long-task runner after the wait message, the runner does the work", async () => {
  const ctx = setup();
  const submitted = [];
  const runner = { submit: async (task) => { submitted.push(task); return true; } };

  try {
    const res = await ctx.send(ctx.message(5101, 77801, "/full_info 1718026025 18308"), { longTaskRunner: runner });

    assert.equal(res.statusCode, 200);
    assert.ok(ctx.calls.telegram.some((c) => c.method === "sendMessage" && /Ma'lumot yig'ilmoqda/.test(c.payload.text)), "wait message first");
    assert.equal(ctx.calls.provider, 0, "provider is not called inside the webhook");
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].kind, "full_info");
    assert.equal(submitted[0].chatId, 77801);
    assert.equal(submitted[0].input, "1718026025 18308");
    assert.equal(submitted[0].updateId, 5101);
    assert.deepEqual(submitted[0].waitMessage, { chatId: "77801", messageId: 200 });

    // AsyncRunner tomoni: ish bajariladi, qayta topshirilmaydi, kutish xabari o'chadi.
    ctx.calls.telegram.length = 0;
    const result = await ctx.bot.runLongTask(JSON.parse(JSON.stringify(submitted[0])), { ctx: null });

    assert.deepEqual(result, { ok: true });
    assert.equal(submitted.length, 1, "deferred run is not re-submitted");
    assert.equal(ctx.calls.provider, 1);
    assert.ok(ctx.calls.telegram.some((c) => c.method === "sendMessage" && /Lily/.test(c.payload.text || "")), "result is sent");
    assert.ok(ctx.calls.telegram.some((c) => c.method === "deleteMessage" && c.payload.message_id === 200), "wait message is deleted");
    assert.ok(!ctx.calls.telegram.some((c) => /Ma'lumot yig'ilmoqda/.test(c.payload.text || "")), "no second wait message");
  } finally {
    ctx.restore();
  }
});

test("reset password is handed to the runner too", async () => {
  const ctx = setup();
  const submitted = [];

  try {
    await ctx.send(ctx.message(5102, 77802, "/resetpw owner@example.com"), {
      longTaskRunner: { submit: async (task) => { submitted.push(task); return true; } },
    });
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].kind, "reset_pw");
    assert.equal(ctx.calls.resetPw, 0, "provider is not called inside the webhook");
  } finally {
    ctx.restore();
  }
});

test("if the runner rejects the task the bot does the work itself", async () => {
  const ctx = setup();

  try {
    await ctx.send(ctx.message(5103, 77803, "/full_info 1718026025 18308"), {
      longTaskRunner: { submit: async () => false },
    });
    assert.equal(ctx.calls.provider, 1);
  } finally {
    ctx.restore();
  }
});

test("runLongTask rejects unknown task kinds", async () => {
  const ctx = setup();

  try {
    assert.deepEqual(await ctx.bot.runLongTask({ kind: "bind_info", chatId: 1, user: { id: 1 } }), { ok: false, error: "invalid_task" });
  } finally {
    ctx.restore();
  }
});

test("a re-delivered update (same update_id and body) is processed once", async () => {
  const ctx = setup();
  const update = ctx.message(5104, 77804, "/help");

  try {
    await ctx.send(update);
    const afterFirst = ctx.calls.telegram.filter((c) => c.method === "sendMessage").length;
    const res = await ctx.send(JSON.parse(JSON.stringify(update)));

    assert.ok(afterFirst > 0);
    assert.equal(res.body.duplicate, true);
    assert.equal(ctx.calls.telegram.filter((c) => c.method === "sendMessage").length, afterFirst);
  } finally {
    ctx.restore();
  }
});

test("Telegram 429 is retried after retry_after", async () => {
  let rejected = false;
  const ctx = setup({
    telegram(method) {
      if (method === "sendMessage" && !rejected) {
        rejected = true;
        return jsonResponse({ ok: false, error_code: 429, description: "Too Many Requests: retry after 0", parameters: { retry_after: 0 } }, 429);
      }
      return null;
    },
  });

  try {
    await ctx.send(ctx.message(5105, 77805, "/help"));
    const sends = ctx.calls.telegram.filter((c) => c.method === "sendMessage");
    assert.ok(rejected);
    assert.ok(sends.length >= 2, "the rejected message is sent again");
    assert.equal(sends[0].payload.text, sends[1].payload.text);
  } finally {
    ctx.restore();
  }
});

test("one user cannot send more than the per-minute server checks; admins are exempt", async () => {
  const ctx = setup();

  try {
    for (let index = 0; index < 13; index += 1) {
      await ctx.send(ctx.message(5200 + index, 77806, `/check ${1289050 + index} 10050`));
    }
    const lookupsForUser = ctx.calls.lookup;
    const throttled = ctx.calls.telegram.filter((c) => /Juda tez-tez so'rov/.test(c.payload.text || ""));

    assert.equal(throttled.length, 1, "13th check is throttled");
    assert.match(throttled[0].payload.text, /\d+ soniyadan keyin/);

    for (let index = 0; index < 13; index += 1) {
      await ctx.send(ctx.message(5300 + index, ADMIN_ID, `/check ${1389050 + index} 10050`));
    }
    assert.equal(ctx.calls.telegram.filter((c) => /Juda tez-tez so'rov/.test(c.payload.text || "")).length, 1, "admin is not throttled");
    assert.ok(ctx.calls.lookup > lookupsForUser);
  } finally {
    ctx.restore();
  }
});
