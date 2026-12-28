const test = require("node:test");
const assert = require("node:assert/strict");

// Kabinetda tanlangan til bot xotirasidagi eskisidan ustun bo'lishi, bot
// tugmasidagi tanlov esa bazaga yozilib bo'lishi kerak.
test("languages: the bot picks up a language changed in the cabinet and stores its own choice", async () => {
  const saved = { fetch: global.fetch, env: { ...process.env } };
  Object.assign(process.env, { TELEGRAM_BOT_TOKEN: "1:t", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test-role-key", TELEGRAM_WEBHOOK_SECRET: "s" });
  const db = { lang: "ru" };
  const sent = [];
  global.fetch = async (url, init = {}) => {
    const u = String(url);
    const reply = (v) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("api.telegram.org")) {
      if (u.endsWith("/sendMessage")) sent.push(JSON.parse(init.body));
      return reply({ ok: true, result: { message_id: 1, status: "member" } });
    }
    if (u.includes("set_user_preferred_language")) {
      await new Promise((r) => setTimeout(r, 30));
      db.lang = JSON.parse(init.body).p_language;
      return reply(null);
    }
    if (u.includes("preferred_language")) return reply([{ preferred_language: db.lang, language_code: "uz" }]);
    return reply([]);
  };
  const file = require.resolve("../api/bot.js");
  const keep = Object.keys(global).filter((k) => k.startsWith("__MLBB"));
  keep.forEach((k) => delete global[k]);
  delete require.cache[file];
  try {
    const bot = require("../api/bot.js");
    const user = { id: 9911, first_name: "Bat", language_code: "uz" };
    const chat = { id: 9911, type: "private" };
    const update = async (body) => {
      const background = [];
      const res = { setHeader() {}, status() { return this; }, json() { return this; }, send() { return this; }, end() { return this; } };
      const req = { method: "POST", headers: { "x-telegram-bot-api-secret-token": "s" }, query: {}, body };
      await bot(req, res, {}, { waitUntil: (p) => background.push(p) });
      await Promise.allSettled(background);
    };
    const { t } = bot.__private;
    let n = 1;
    const language = () => update({ update_id: n++, message: { message_id: n, date: 0, chat, from: user, text: "/language" } });
    const last = () => sent.filter((m) => String(m.chat_id) === "9911").at(-1);

    await language();
    assert.ok(last().text.includes(t("lang_select", "ru")), last().text);
    assert.equal(last().reply_markup.inline_keyboard.flat().filter((b) => /^lang_select:/.test(b.callback_data || "")).length, 5);

    db.lang = "mn"; // kabinetda o'zgardi
    const realNow = Date.now;
    Date.now = () => realNow() + 61000;
    try { await language(); } finally { Date.now = realNow; }
    assert.ok(last().text.includes(t("lang_select", "mn")), last().text);

    await update({ update_id: n++, callback_query: { id: "c", from: user, data: "lang_select:id", message: { message_id: 5, chat } } });
    assert.equal(db.lang, "id");
    assert.ok(sent.some((m) => String(m.text).includes("<b>Bahasa Indonesia</b>")));
  } finally {
    global.fetch = saved.fetch;
    process.env = saved.env;
    delete require.cache[file];
  }
});
