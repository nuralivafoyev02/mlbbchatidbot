// Jebray texnik ogohlantirishlari do'kon egasiga emas, dasturchiga (@vafoyev_n) boradi.
const assert = require("node:assert/strict");
const test = require("node:test");
const { createShopNotifier } = require("../api/_shop-notify.js");

function fakeTelegram(sent) {
  return async (url, options) => {
    sent.push(JSON.parse(options.body).chat_id);
    return { json: async () => ({ ok: true }) };
  };
}

test("notifyDeveloper resolves @vafoyev_n from bot_users, not the shop owner", async () => {
  const sent = [];
  const queries = [];
  const notifier = createShopNotifier({
    botToken: "t",
    env: { ADMIN_IDS: "1,2" },
    fetchFn: fakeTelegram(sent),
    requestFn: async (path) => {
      queries.push(path);
      return path.includes("vafoyev_n") ? [{ user_id: 555, chat_id: 555, username: "vafoyev_n" }] : [{ user_id: 999, chat_id: 999, username: "Ksava_org" }];
    },
  });

  assert.equal(await notifier.notifyDeveloper("x", 42), true);
  assert.deepEqual(sent, ["555"]);
  assert.ok(queries.every((q) => !/Ksava_org/i.test(q)));
});

test("DEV_ALERT_CHAT_ID overrides the lookup; failure falls back to ADMIN_IDS", async () => {
  const sent = [];
  const notifier = createShopNotifier({ botToken: "t", env: { DEV_ALERT_CHAT_ID: "777", ADMIN_IDS: "1" }, fetchFn: fakeTelegram(sent), requestFn: async () => [] });
  await notifier.notifyDeveloper("x", 42);
  assert.deepEqual(sent, ["777"]);

  const fallback = [];
  const noDev = createShopNotifier({ botToken: "t", env: { ADMIN_IDS: "1,2" }, fetchFn: fakeTelegram(fallback), requestFn: async () => [] });
  await noDev.notifyDeveloper("x", 42);
  assert.deepEqual(fallback, ["1", "2"]);
});
