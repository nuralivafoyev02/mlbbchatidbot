// ---------------------------------------------------------------------------
// 🎮 Mening akkauntim — foydalanuvchining shaxsiy Telegram Mini App'i.
//
// GET  → account-miniapp.html (Mini App)
// POST → { action, initData, ... } JSON API
// POST ?hook=hamyon → Hamyon API callback (prepare_url / complete_url), imzo
//      md5(shop_id + payment_id + amount + shop_key) bilan tekshiriladi
//      (kalitlar admin panel → Feat yoki env'dan).
//
// Autentifikatsiya: Telegram WebApp initData imzosi (TELEGRAM_BOT_TOKEN).
// Reply klaviaturadagi "💼 Shaxsiy kabinet" tugmasidan ochilganda initData
// bo'sh — o'rniga bot bergan imzolangan kalit (body.launch, api/_cabinet-launch.js).
// Arena JWT faqat serverda ochiladi (user_accounts.ml_token) va hech qachon
// brauzerga yuborilmaydi; har bir so'rov rowId bo'yicha egasiga tekshiriladi
// (Supabase RPC'lar user_id + row id juftligi bilan ishlaydi).
// ---------------------------------------------------------------------------

const fs = require("node:fs");
const path = require("node:path");
const arena = require("./_mlbb-arena.js");
const shop = require("./_shop.js");
const limitPrices = require("./_limit-prices.js");
const shopOrders = require("./_shop-orders.js");
const walletLib = require("./_wallet.js");
const cabinetGroups = require("./_cabinet-groups.js");
const referral = require("./_referral.js");
const reviews = require("./_reviews.js");
const { injectReviews } = require("./_reviews-widget.js");
const {
  createShopNotifier,
  buildFirstmailBuyText,
  buildWalletSaleText,
  buildTopupCreditedText,
  topupBonusOf,
  buildReferralRewardText,
  buildMainGroupSaleText,
  buildMainGroupTopupText,
  buildDeviceLogoutDoneText,
  buildMainGroupDeviceLogoutText,
  buildChangeEmailDoneText,
  buildMainGroupChangeEmailText,
  buildUnbindDoneText,
  buildMainGroupUnbindText,
  maskEmail,
} = require("./_shop-notify.js");
const { injectTelegramShell } = require("./_tg-shell.js");
const { injectArenaWeb } = require("./_arena-web.js");
const {
  JebrayResellerError,
  requestChangeEmail,
  requestDeviceLogout,
  requestUnbind,
  validateChangeEmailInput,
  validateDeviceLogoutInput,
  validateUnbindInput,
} = require("./_jebray-reseller.js");
const { enrichPremiumEmojis } = require("./_premium-emoji.js");
const { verifyCabinetLaunchToken } = require("./_cabinet-launch.js");
const serviceToggles = require("./_service-toggles.js");

const SUPPORTED_LANGS = ["uz", "ru", "en", "id", "mn"];
const INIT_DATA_MAX_AGE_SEC = 24 * 60 * 60;

function cleanEnv(value) {
  return String(value ?? "").trim().replace(/^['"]|['"]$/g, "");
}

function getConfig() {
  return {
    botToken: cleanEnv(process.env.TELEGRAM_BOT_TOKEN),
    botUsername: cleanEnv(process.env.TELEGRAM_BOT_USERNAME || process.env.BOT_USERNAME).replace(/^@/, ""),
    supabaseUrl: cleanEnv(process.env.SUPABASE_URL).replace(/\/+$/, ""),
    supabaseKey: resolveServiceKey(process.env),
    linkSecret: arena.resolveLinkSecret(process.env),
    resellerApiKey: cleanEnv(process.env.JEBRAY_RESELLER_API_KEY),
    deviceLogoutEnabled: process.env.JEBRAY_DEVICE_LOGOUT_ENABLED === "true",
    // Email almashtirish — env flag + admin panel o'chirgichi (Do'kon).
    changeEmailEnabled: process.env.JEBRAY_CHANGE_EMAIL_ENABLED === "true",
    // Platformani uzish (Google, Facebook, TikTok...) — xuddi shunday boshqariladi.
    unbindEnabled: process.env.JEBRAY_UNBIND_ENABLED === "true",
    // Admin panel (Do'kon) o'chirgichi — shu botning kaliti (api/_service-toggles.js).
    serviceTogglesKey: serviceToggles.serviceTogglesKey(process.env.TELEGRAM_BOT_TOKEN),
  };
}

// Xizmat holati: available — muhitda sozlangan (env flag + Jebray kaliti);
// paused — admin panelda vaqtincha o'chirilgan; enabled — foydalanuvchi ishlata oladi.
const SERVICE_FLAG_KEYS = Object.freeze({
  device_logout: "deviceLogoutEnabled",
  change_email: "changeEmailEnabled",
  unbind: "unbindEnabled",
});

// Kabinet amali → funksiya (api/_service-toggles.js). Pullik xizmatlar o'zi
// tekshiradi (resellerServiceStatus). topup_check / topup_cancel va Hamyon
// callback'i ataylab yo'q: boshlangan to'lov panel o'chirilsa ham tugallanadi.
const ACTION_FEATURES = Object.freeze({
  cabinet: "cabinet",
  bootstrap: "ml_link",
  ml_session: "ml_link",
  ml_link: "ml_link",
  account_add: "profile",
  firstmails: "shop_firstmail",
  buy_firstmail: "shop_firstmail",
  buy_limit: "shop_limits",
  topup_create: "topup",
  reviews: "reviews",
  review_check: "reviews",
  review_submit: "reviews",
});
// Butun bot o'chirilganda ham ishlaydi (pul va boshlangan jarayonlar).
const ALWAYS_ON_ACTIONS = new Set(["topup_check", "topup_cancel", "wallet", "logout", "avatar", "set_lang", "set_review_anonymous", "device_logout", "change_email", "unbind", "dl_bootstrap", "ce_bootstrap", "ub_bootstrap"]);

function pausedFeature(action, toggles, userId) {
  if (toggles.bot === false && !isAdminUser(userId) && !ALWAYS_ON_ACTIONS.has(action)) return "bot";
  const feature = ACTION_FEATURES[action];
  return feature && toggles[feature] === false ? feature : null;
}

async function resellerServiceStatus(config, service, user) {
  const flag = config[SERVICE_FLAG_KEYS[service]];
  const available = Boolean(flag && config.resellerApiKey);
  if (!flag) return { available: false, paused: false, enabled: false };
  const toggles = await serviceToggles.loadServiceToggles(storeRequest(config), config.serviceTogglesKey);
  // Butun bot o'chirilganda xizmatlar ham pauzada (adminlardan tashqari).
  const paused = toggles[service] === false || (toggles.bot === false && !isAdminUser(user.id));
  return { available, paused, enabled: available && !paused };
}

module.exports = async function handler(req, res) {
  try {
    if (req.method === "GET" && req.query && req.query.asset === "bg") {
      return serveBackground(res);
    }

    if (req.method === "GET") {
      const view = getView(req);
      if (view === "cabinet") return serveCabinet(res);
      if (view === "device_logout") return serveDeviceLogout(res);
      if (view === "change_email") return serveChangeEmail(res);
      if (view === "unbind") return serveUnbind(res);
      return serveApp(res);
    }

    if (req.method !== "POST") {
      return json(res, 405, { ok: false, error: "method_not_allowed" });
    }

    const config = getConfig();

    if (req.query && req.query.hook === "hamyon") {
      return await handleHamyonCallback(req, res, config);
    }
    const body = parseBody(req.body);
    let auth = arena.verifyTelegramInitData(
      body.initData || req.headers?.["x-telegram-init-data"],
      config.botToken,
      { maxAgeSec: INIT_DATA_MAX_AGE_SEC }
    );

    if (!auth.ok && body.launch) {
      const launch = verifyCabinetLaunchToken(body.launch, config.botToken);
      if (!launch.ok) {
        return json(res, 401, { ok: false, error: launch.error === "expired" ? "launch_expired" : "unauthorized" });
      }
      auth = { ok: true, user: await loadLaunchUser(config, launch.userId) };
    }

    if (!auth.ok) {
      return json(res, 401, { ok: false, error: "unauthorized" });
    }

    if (!config.supabaseUrl || !config.supabaseKey) {
      return json(res, 503, { ok: false, error: "not_configured" });
    }

    const ctx = { config, user: auth.user, body };
    const action = String(body.action || "");

    if (!ALWAYS_ON_ACTIONS.has(action)) {
      ctx.toggles = await serviceToggles.loadServiceToggles(storeRequest(config), config.serviceTogglesKey);
      const paused = pausedFeature(action, ctx.toggles, auth.user.id);
      if (paused) {
        return json(res, 503, { ok: false, error: "service_paused", feature: paused, lang: await loadPreferredLanguage(config, auth.user) });
      }
    }

    switch (action) {
      case "bootstrap":
        return await handleBootstrap(res, ctx);
      // Arena so'rovlarini Mini App o'zi yuboradi (api/_arena-web.js) —
      // server faqat JWT'ni egasiga beradi.
      case "ml_session":
        return await handleMlSession(res, ctx);
      case "logout":
        return await handleLogout(res, ctx);
      case "device_logout":
        return await withServiceJournal("device_logout", res, ctx, handleDeviceLogout);
      // Qurilmalardan chiqish sahifasi uchun yengil bootstrap (akkauntlar/Arena yo'q).
      case "dl_bootstrap":
        return await handleDeviceLogoutBootstrap(res, ctx);
      // Email almashtirish sahifasi (?view=change_email).
      case "ce_bootstrap":
        return await handleChangeEmailBootstrap(res, ctx);
      case "change_email":
        return await withServiceJournal("change_email", res, ctx, handleChangeEmail);
      // Platformani uzish sahifasi (?view=unbind).
      case "ub_bootstrap":
        return await handleUnbindBootstrap(res, ctx);
      case "unbind":
        return await withServiceJournal("unbind", res, ctx, handleUnbind);
      // Shaxsiy kabinet (?view=cabinet)
      case "cabinet":
        return await handleCabinet(res, ctx);
      // Telegram profil rasmi — kalit bilan kirilganda initData'da photo_url yo'q.
      case "avatar":
        return await handleAvatar(res, ctx);
      // Kabinet → Sozlamalar: til (bot bilan umumiy — bot_users.preferred_language).
      case "set_lang":
        return await handleSetLang(res, ctx);
      // Xizmat sahifasi pastidagi izohlar (api/_reviews-widget.js).
      case "reviews":
        return await handleReviews(res, ctx);
      case "review_check":
        return await handleReviewCheck(res, ctx);
      case "review_submit":
        return await handleReviewSubmit(res, ctx);
      // Kabinet → Sozlamalar: "Anonim izoh".
      case "set_review_anonymous":
        return await handleSetReviewAnonymous(res, ctx);
      case "account_add":
        return await handleAccountAdd(res, ctx);
      case "account_remove":
        return await handleAccountRemove(res, ctx);
      case "ml_link":
        return await handleMlLink(res, ctx);
      case "firstmails":
        return await handleFirstmails(res, ctx);
      case "buy_limit":
        return await handleBuyLimit(res, ctx);
      case "buy_firstmail":
        return await handleBuyFirstmail(res, ctx);
      case "topup_bonus":
        return await handleTopupBonus(res, ctx);
      case "referral":
        return await handleReferral(res, ctx);
      // Balans
      case "wallet":
        return await handleWallet(res, ctx);
      case "topup_create":
        return await handleTopupCreate(res, ctx);
      case "topup_check":
        return await handleTopupCheck(res, ctx);
      case "topup_cancel":
        return await handleTopupCancel(res, ctx);
      default:
        return json(res, 400, { ok: false, error: "unknown_action" });
    }
  } catch (error) {
    console.error("[ACCOUNT_APP_ERROR]", error?.message || error);
    return json(res, 500, { ok: false, error: "server_error" });
  }
};

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------
async function handleBootstrap(res, { config, user }) {
  const [accounts, lang] = await Promise.all([
    supabaseRpc(config, "list_user_accounts", { p_user_id: String(user.id) }),
    loadPreferredLanguage(config, user),
  ]);
  const deviceLogoutEnabled = (await resellerServiceStatus(config, "device_logout", user)).enabled;
  let deviceLogoutPrice = walletLib.TOPUP_DEFAULTS.deviceLogoutPrice;
  let deviceLogoutBalance = null;
  if (deviceLogoutEnabled) {
    const wallet = createWalletFor(config);
    const [walletConfig, balance] = await Promise.all([wallet.getConfig(), wallet.getBalance(user.id)]);
    deviceLogoutPrice = walletConfig.deviceLogoutPrice;
    deviceLogoutBalance = balance;
  }
  const list = (Array.isArray(accounts) ? accounts : []).map((acc) => ({
    id: String(acc.id),
    account_id: String(acc.account_id),
    zone_id: String(acc.zone_id),
    ml_linked: Boolean(acc.ml_linked),
    ml_nickname: acc.ml_nickname || null,
    ml_linked_at: acc.ml_linked_at || null,
  }));

  return json(res, 200, {
    ok: true,
    lang,
    deviceLogoutEnabled,
    deviceLogoutPrice,
    deviceLogoutBalance,
    deviceLogoutAffordable: deviceLogoutBalance !== null && deviceLogoutBalance >= deviceLogoutPrice,
    botUsername: config.botUsername || null,
    user: { id: String(user.id), first_name: user.first_name || "", photo_url: user.photo_url || null },
    accounts: list,
  });
}

// Logout: tokenni o'chiramiz (Arena sessiyasini Mini App o'zi yopadi —
// serverdan Arena'ga so'rov bloklanadi). Akkaunt ro'yxatda qoladi.
async function handleLogout(res, { config, user, body }) {
  const rowId = parseRowId(body.rowId);
  if (!rowId) {
    return json(res, 400, { ok: false, error: "invalid_account" });
  }

  const link = await supabaseRpc(config, "get_user_account_ml_link", { p_user_id: String(user.id), p_row_id: rowId });
  if (!link || link.ok !== true) {
    return json(res, 404, { ok: false, error: "not_found" });
  }

  const cleared = await supabaseRpc(config, "clear_user_account_ml_link", { p_user_id: String(user.id), p_row_id: rowId });
  return json(res, 200, { ok: Boolean(cleared && cleared.ok === true) });
}

async function handleDeviceLogoutBootstrap(res, { config, user }) {
  const status = await resellerServiceStatus(config, "device_logout", user);
  const enabled = status.enabled;
  const wallet = enabled ? createWalletFor(config) : null;
  const [lang, walletConfig, balance] = await Promise.all([
    loadPreferredLanguage(config, user),
    wallet ? wallet.getConfig() : null,
    wallet ? wallet.getBalance(user.id) : null,
  ]);
  const price = walletConfig?.deviceLogoutPrice || walletLib.TOPUP_DEFAULTS.deviceLogoutPrice;

  return json(res, 200, {
    ok: true,
    lang,
    enabled,
    paused: status.paused,
    price,
    balance: Number.isFinite(Number(balance)) ? Number(balance) : null,
    affordable: Number.isFinite(Number(balance)) && Number(balance) >= price,
    botUsername: config.botUsername || null,
  });
}

const deviceLogoutInFlight = new Set();
const deviceLogoutAlertedAt = new Map();
const DEVICE_LOGOUT_ALERT_COOLDOWN_MS = 10 * 60 * 1000;

// Dasturchiga (@vafoyev_n) best-effort xabar. Sozlama xatolari (kalit, provayder balansi)
// har so'rovda takrorlanmasligi uchun 10 daqiqada bir marta.
async function alertDeviceLogout(config, user, reason, details = {}) {
  const throttled = ["provider_auth", "insufficient_balance", "not_configured", "ce_not_configured", "ub_not_configured", "provider_disabled", "ce_provider_disabled", "ub_provider_disabled"].includes(reason);
  if (throttled) {
    const last = deviceLogoutAlertedAt.get(reason) || 0;
    if (Date.now() - last < DEVICE_LOGOUT_ALERT_COOLDOWN_MS) return;
    deviceLogoutAlertedAt.set(reason, Date.now());
  }
  const titles = {
    provider_auth: "Jebray API kaliti qabul qilinmadi (401/403) — kalit noto'g'ri yoki oylik to'lov tugagan",
    insufficient_balance: "Jebray hisobida mablag' yetarli emas",
    not_configured: "Qurilmalardan chiqish: API kaliti sozlanmagan",
    result_unknown: "Qurilmalardan chiqish: natija noma'lum, pul yechilgan va QAYTARILMAGAN",
    charge_refund_failed: "Qurilmalardan chiqish: provayder rad etdi, lekin pul QAYTARILMADI",
    ce_not_configured: "Email almashtirish: API kaliti sozlanmagan",
    provider_disabled: "Qurilmalardan chiqish: Jebray xizmatni o'z tomonida o'chirgan — admin paneldan pauza qiling",
    ce_provider_disabled: "Email almashtirish: Jebray xizmatni o'z tomonida o'chirgan — admin paneldan pauza qiling",
    ce_result_unknown: "Email almashtirish: natija noma'lum, pul yechilgan va QAYTARILMAGAN",
    ce_charge_refund_failed: "Email almashtirish: provayder rad etdi, lekin pul QAYTARILMADI",
    ub_not_configured: "Platformani uzish: API kaliti sozlanmagan",
    ub_provider_disabled: "Platformani uzish: Jebray xizmatni o'z tomonida o'chirgan — admin paneldan pauza qiling",
    ub_result_unknown: "Platformani uzish: natija noma'lum, pul yechilgan va QAYTARILMAGAN",
    ub_charge_refund_failed: "Platformani uzish: provayder rad etdi, lekin pul QAYTARILMADI",
  };
  const lines = [
    `⚠️ <b>${escapeHtml(titles[reason] || reason)}</b>`,
    "",
    `Foydalanuvchi: <code>${escapeHtml(user.id)}</code>`,
  ];
  if (details.email) lines.push(`Email: <code>${escapeHtml(details.email)}</code>`);
  if (details.emailNew) lines.push(`Yangi email: <code>${escapeHtml(details.emailNew)}</code>`);
  if (details.platform) lines.push(`Platforma: ${escapeHtml(details.platform)}`);
  if (details.price) lines.push(`Summa: ${escapeHtml(details.price)}`);
  if (details.status) lines.push(`Provayder HTTP: ${escapeHtml(details.status)}`);
  try {
    const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
    await notifier.notifyDeveloper(lines.join("\n"), user.id);
  } catch (error) {
    console.error("[DEVICE_LOGOUT_ALERT]", error?.message);
  }
}

// Tarix (wallet_transactions.note) uchun: "Device logout · ab***@gmail.com".
// Kabinet shu formatni taniydi va chiroyli ko'rsatadi.
function deviceLogoutNote(base, email) {
  const masked = maskEmail(email);
  return masked ? `${base} · ${masked}` : base;
}

// Admin panel → "Bugun jami tekshirishlar" va kunlik hisobot bot_usage_events
// dan sanaydi — muvaffaqiyatli chiqish action=device_logout bo'lib yoziladi.
// ---------------------------------------------------------------------------
// Device logout / email almashtirish / platformani uzish jurnali (034 + 035
// reseller_service_events).
// Handler javobi avval yoziladi, keyin jurnalga qator qo'shiladi va shundan
// keyingina mijozga yuboriladi (Vercel javobdan keyin funksiyani to'xtatadi).
// Handler provayder tafsilotini ctx.journal ga qo'yadi. Parol va kod yozilmaydi.
// ---------------------------------------------------------------------------
const JOURNAL_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function journalEmail(value) {
  const text = String(value || "").trim();
  return JOURNAL_EMAIL_RE.test(text) ? text.slice(0, 254) : null;
}

async function withServiceJournal(service, res, ctx, handler) {
  const captured = { status: 200, headers: [], body: undefined, sent: false };
  const proxy = {
    status(code) { captured.status = code; return proxy; },
    setHeader(name, value) { captured.headers.push([name, value]); return proxy; },
    send(body) { captured.body = body; captured.sent = true; return proxy; },
  };
  const journal = {};
  let thrown = null;
  try {
    await handler(proxy, { ...ctx, journal });
  } catch (error) {
    thrown = error;
  }

  await logServiceEvent(ctx, service, journal, thrown ? { status: 500, body: null, thrown } : captured);

  if (thrown) throw thrown;
  for (const [name, value] of captured.headers) res.setHeader(name, value);
  res.status(captured.status);
  return captured.sent ? res.send(captured.body) : res.end();
}

async function logServiceEvent({ config, user, body }, service, journal, outcome) {
  try {
    const payload = outcome.body ? safeJsonParse(String(outcome.body)) || {} : {};
    const ok = !outcome.thrown && outcome.status < 400 && payload.ok !== false;
    const step = String((service === "device_logout" ? body.type : body.step) || "").slice(0, 32);
    const message = journal.providerMessage ? String(journal.providerMessage).slice(0, 300) : null;
    const row = {
      service,
      step,
      status: ok ? "success" : "error",
      reason: ok ? null : String(journal.reason || payload.error || (outcome.thrown ? "exception" : "unknown")).slice(0, 64),
      http_status: outcome.status,
      provider_status: Number.isInteger(journal.providerStatus) ? journal.providerStatus : null,
      provider_message: message,
      user_id: String(user.id),
      username: user.username ? String(user.username).slice(0, 64) : null,
      first_name: user.first_name ? String(user.first_name).slice(0, 128) : null,
      email: journalEmail(journal.email || body.email),
      new_email: journalEmail(journal.newEmail || body.emailNew),
      amount: ok && Number.isFinite(Number(payload.chargedAmount)) ? Number(payload.chargedAmount) : null,
    };
    // platform ustuni 035 da qo'shilgan — boshqa xizmatlar unga bog'liq bo'lmasin.
    if (service === "unbind") row.platform = journal.platform || null;
    await supabaseRequest(config, "/reseller_service_events", { method: "POST", prefer: "return=minimal", body: row });
  } catch (error) {
    console.error("[SERVICE_JOURNAL]", service, error?.message);
  }
}

// Xizmat bajarildi — bot chatida baho so'raladi (api/_reviews.js). Best effort:
// xizmat natijasiga hech qachon ta'sir qilmaydi.
async function requestServiceReview(config, user, service) {
  if (!config.botToken) return;
  try {
    const toggles = await serviceToggles.loadServiceToggles(storeRequest(config), config.serviceTogglesKey);
    if (toggles.reviews === false) return;
    const [lang, who] = await Promise.all([
      loadPreferredLanguage(config, user),
      user.first_name ? user : loadLaunchUser(config, String(user.id)),
    ]);
    await reviews.askForReview({
      request: storeRequest(config),
      send: (params) => telegramBotApi(config, "sendMessage", params),
      user: who,
      service,
      lang,
    });
  } catch (error) {
    console.error("[REVIEW_ASK]", service, error?.message);
  }
}

async function handleReviews(res, { config, body }) {
  const service = String(body.service || "");
  if (!reviews.REVIEW_SERVICES.includes(service)) return json(res, 400, { ok: false, error: "invalid_input" });
  const offset = Math.max(0, Math.min(Number.parseInt(body.offset, 10) || 0, 100000));
  try {
    return json(res, 200, { ok: true, ...(await reviews.listReviews(storeRequest(config), service, offset)) });
  } catch (error) {
    // 038 migratsiyasi hali qo'llanmagan yoki baza javob bermadi — blok ko'rinmaydi.
    console.error("[REVIEWS_LIST]", error?.message);
    return json(res, 503, { ok: false, error: "reviews_unavailable" });
  }
}

// "Baholash" tugmasi bosildi: baholash mumkinmi (ok | already | no_use).
async function handleReviewCheck(res, { config, user, body }) {
  const service = String(body.service || "");
  if (!reviews.REVIEW_SERVICES.includes(service)) return json(res, 400, { ok: false, error: "invalid_input" });
  try {
    const { status } = await reviews.findReviewable(storeRequest(config), user.id, service);
    return json(res, 200, { ok: true, status });
  } catch (error) {
    console.error("[REVIEW_CHECK]", error?.message);
    return json(res, 503, { ok: false, error: "reviews_unavailable" });
  }
}

async function handleReviewSubmit(res, { config, user, body }) {
  const service = String(body.service || "");
  const rating = Number(body.rating);
  const comment = reviews.cleanComment(typeof body.comment === "string" ? body.comment : "");
  if (!reviews.REVIEW_SERVICES.includes(service) || !Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > reviews.REVIEW_COMMENT_MAX) {
    return json(res, 400, { ok: false, error: "invalid_input" });
  }
  const request = storeRequest(config);
  let who;
  let result;
  try {
    who = user.first_name ? user : await loadLaunchUser(config, String(user.id));
    result = await reviews.submitReview(request, who, service, rating, comment);
  } catch (error) {
    console.error("[REVIEW_SUBMIT]", error?.message);
    return json(res, 502, { ok: false, error: "save_failed" });
  }
  if (result.error) return json(res, 409, { ok: false, error: result.error });

  const notifyGroup = async () => {
    const anonymous = await reviews.loadAnonymous(request, user.id).catch(() => false);
    const notifier = createShopNotifier({ botToken: config.botToken, requestFn: request });
    await notifier.notifyMainGroup(reviews.buildMainGroupReviewText(who, { service, rating, comment, anonymous, together: true }), user.id);
  };
  // Ro'yxat yangi izoh bilan qaytadi — sahifa uni darhol ko'rsatadi.
  const [list] = await Promise.all([
    settle(reviews.listReviews(request, service), "REVIEWS"),
    settle(notifyGroup(), "REVIEW_GROUP"),
  ]);
  return json(res, 200, { ok: true, list });
}

async function handleSetReviewAnonymous(res, { config, user, body }) {
  if (typeof body.value !== "boolean") return json(res, 400, { ok: false, error: "invalid_input" });
  try {
    await reviews.saveAnonymous(storeRequest(config), user.id, body.value);
  } catch (error) {
    console.error("[REVIEW_ANONYMOUS]", error?.message);
    return json(res, 502, { ok: false, error: "save_failed" });
  }
  return json(res, 200, { ok: true, anonymous: body.value });
}

async function logResellerUsage(config, user, action) {
  try {
    await supabaseRequest(config, "/bot_usage_events", {
      method: "POST",
      prefer: "return=minimal",
      body: { user_id: String(user.id), chat_id: String(user.id), update_type: "miniapp", action },
    });
  } catch (error) {
    console.error("[RESELLER_USAGE]", action, error?.message);
  }
}

// Muvaffaqiyatli chiqishdan keyin: foydalanuvchiga bot xabari + asosiy guruhga
// e'lon (best effort — pul allaqachon yechilgan, xizmat bajarilgan).
async function notifyDeviceLogoutDone(config, user, { email, price, balance }) {
  if (!config.botToken) return;
  const sendUser = async () => {
    const lang = await loadPreferredLanguage(config, user);
    const response = await telegramFetch(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: String(user.id),
        text: enrichPremiumEmojis(buildDeviceLogoutDoneText(lang, { email, price, balance })),
        parse_mode: "HTML",
      }),
    });
    const data = await response.json().catch(() => null);
    if (!data || !data.ok) console.error("[DEVICE_LOGOUT_NOTIFY_USER]", response.status, String(data?.description || "").slice(0, 200));
  };
  const sendGroup = async () => {
    const who = user.username || user.first_name ? user : await loadLaunchUser(config, String(user.id));
    const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
    await notifier.notifyMainGroup(buildMainGroupDeviceLogoutText(who, price), user.id);
  };
  const results = await Promise.allSettled([sendUser(), sendGroup()]);
  results.forEach((r) => {
    if (r.status === "rejected") console.error("[DEVICE_LOGOUT_NOTIFY]", r.reason?.message || r.reason);
  });
}

// Jebray faqat Moonton email + parol bilan ishlaydi — kabinetdagi akkaunt shart
// emas. rowId kelsa (eski "Mening akkauntim" oqimi) — u shu userniki bo'lishi kerak.
async function handleDeviceLogout(res, { config, user, body, journal = {} }) {
  if (!config.deviceLogoutEnabled) {
    return json(res, 404, { ok: false, error: "not_available" });
  }
  // O'chirilganda ham boshlangan jarayonni bekor qilish mumkin (pul yechilmaydi).
  if (String(body.type || "") !== "cancel" && (await resellerServiceStatus(config, "device_logout", user)).paused) {
    return json(res, 503, { ok: false, error: "service_paused" });
  }
  if (!config.resellerApiKey) {
    await alertDeviceLogout(config, user, "not_configured");
    return json(res, 503, { ok: false, error: "not_configured" });
  }

  if (body.rowId !== undefined && body.rowId !== null && body.rowId !== "") {
    const rowId = parseRowId(body.rowId);
    const account = rowId
      ? await supabaseRpc(config, "get_user_account_ml_link", { p_user_id: String(user.id), p_row_id: rowId })
      : null;
    if (!account || account.ok !== true) {
      return json(res, 404, { ok: false, error: "not_found" });
    }
  }

  let input;
  try {
    input = validateDeviceLogoutInput(body);
  } catch (error) {
    const reason = error instanceof JebrayResellerError ? error.reason : "invalid_input";
    return json(res, 400, { ok: false, error: reason });
  }

  const wallet = createWalletFor(config);
  const walletConfig = await wallet.getConfig();
  const price = walletConfig.deviceLogoutPrice;
  // Balans yetmasa hech bir bosqich bajarilmaydi; yakuniy bosqichda pul
  // atomik yechiladi (wallet_admin_adjust balansni manfiyga tushirmaydi).
  if (input.type !== "verify-code2" && input.type !== "cancel") {
    const balance = await wallet.getBalance(user.id);
    if (balance < price) {
      return json(res, 402, { ok: false, error: "insufficient_funds", price, balance });
    }
  }

  // Yakuniy bosqich pul yechadi: bir vaqtda ikkita so'rov (ikki marta bosish,
  // qayta yuborish) ikki marta yechmasligi uchun foydalanuvchi bo'yicha qulf.
  const lockKey = String(user.id);
  const isFinal = input.type === "verify-code2";
  if (isFinal) {
    if (deviceLogoutInFlight.has(lockKey)) {
      return json(res, 429, { ok: false, error: "rate_limited" });
    }
    deviceLogoutInFlight.add(lockKey);
  }

  try {
    let chargedBalance = null;
    if (isFinal) {
      const debit = await wallet.adminAdjust(user.id, -price, deviceLogoutNote("Device logout", input.email));
      if (!debit || debit.ok !== true) {
        return json(res, debit?.error === "insufficient_funds" ? 402 : 503, {
          ok: false,
          error: debit?.error === "insufficient_funds" ? "insufficient_funds" : "charge_failed",
          price,
          ...(Number.isFinite(Number(debit?.balance)) ? { balance: Number(debit.balance) } : {}),
        });
      }
      chargedBalance = debit.balance;
    }

    try {
      const result = await requestDeviceLogout(body, { apiKey: config.resellerApiKey });
      if (isFinal) {
        await Promise.allSettled([
          notifyDeviceLogoutDone(config, user, { email: input.email, price, balance: chargedBalance })
            .finally(() => requestServiceReview(config, user, "device_logout")),
          logResellerUsage(config, user, "device_logout"),
        ]);
        return json(res, 200, { ...result, chargedAmount: price, balance: chargedBalance, email: maskEmail(input.email) });
      }
      return json(res, 200, result);
    } catch (error) {
      const reason = error instanceof JebrayResellerError ? error.reason : "service_unavailable";
      const details = { email: input.email, price, status: error?.status || "" };
      Object.assign(journal, { reason, providerStatus: error?.status, providerMessage: error?.detail });
      if (isFinal && reason !== "result_unknown") {
        let refund = null;
        try {
          refund = await wallet.adminAdjust(user.id, price, deviceLogoutNote("Device logout refund", input.email));
        } catch (refundError) {
          console.error("[DEVICE_LOGOUT_REFUND_ERROR]", refundError?.message);
        }
        if (!refund || refund.ok !== true) {
          console.error("[DEVICE_LOGOUT_REFUND_FAILED]", user.id, price, refund?.error || "unknown");
          await alertDeviceLogout(config, user, "charge_refund_failed", details);
          return json(res, 500, { ok: false, error: "charge_refund_failed" });
        }
      }
      console.error("[DEVICE_LOGOUT_API_ERROR]", input.type, reason, error?.status || "", error?.detail || "", {
        keySource: "JEBRAY_RESELLER_API_KEY",
        keyLen: config.resellerApiKey.length,
        keySha: require("node:crypto").createHash("sha256").update(config.resellerApiKey).digest("hex").slice(0, 8),
      });

      if (isFinal && reason === "result_unknown") {
        await alertDeviceLogout(config, user, "result_unknown", details);
      } else if (reason === "provider_auth" || reason === "insufficient_balance" || reason === "provider_disabled") {
        await alertDeviceLogout(config, user, reason, details);
      }

      // Provayder kaliti/hisobi muammosi foydalanuvchiga "xizmat vaqtincha ishlamayapti".
      const publicReason = reason === "provider_auth" ? "service_unavailable" : reason === "provider_disabled" ? "service_paused" : reason;
      const status = {
        invalid_input: 400,
        invalid_email: 400,
        invalid_password: 400,
        invalid_code: 400,
        code_send_failed: 422,
        rate_limited: 429,
        not_configured: 503,
        provider_disabled: 503,
        provider_auth: 502,
        provider_unreachable: 503,
        timeout: 504,
        network: 502,
        result_unknown: 502,
        service_unavailable: 502,
      }[reason] || 422;
      return json(res, status, {
        ok: false,
        error: publicReason,
        ...(Number.isInteger(error?.remaining) ? { remaining: error.remaining } : {}),
      });
    }
  } finally {
    if (isFinal) deviceLogoutInFlight.delete(lockKey);
  }
}

// ---------------------------------------------------------------------------
// Email almashtirish (Jebray /reseller/v1/changeemail) — device logout bilan bir
// xil qoida: balans boshida tekshiriladi, pul FAQAT confirm bosqichida yechiladi,
// provayder rad etsa qaytariladi, natija noma'lum bo'lsa admin ogohlantiriladi.
// Jebray session_id foydalanuvchiga HMAC bilan bog'lanadi — boshqa user
// birovning sessiyasini o'z nomidan davom ettira olmaydi.
// ---------------------------------------------------------------------------
const changeEmailInFlight = new Set();

function changeEmailSecret(config) {
  return `${config.botToken}:change-email`;
}

function sealChangeEmailSession(config, userId, sessionId, secret = changeEmailSecret(config)) {
  const sig = require("node:crypto").createHmac("sha256", secret).update(`${userId}:${sessionId}`).digest("base64url").slice(0, 22);
  return `${sessionId}.${sig}`;
}

function openChangeEmailSession(config, userId, token, secret = changeEmailSecret(config)) {
  const text = String(token || "");
  const dot = text.lastIndexOf(".");
  if (dot <= 0) return null;
  const sessionId = text.slice(0, dot);
  const expected = sealChangeEmailSession(config, userId, sessionId, secret);
  const a = Buffer.from(expected);
  const b = Buffer.from(text);
  return a.length === b.length && require("node:crypto").timingSafeEqual(a, b) ? sessionId : null;
}

function changeEmailNote(base, oldEmail, newEmail) {
  const from = maskEmail(oldEmail);
  const to = maskEmail(newEmail);
  return from || to ? `${base} · ${from || "?"} → ${to || "?"}` : base;
}

async function handleChangeEmailBootstrap(res, { config, user }) {
  const status = await resellerServiceStatus(config, "change_email", user);
  const enabled = status.enabled;
  const wallet = enabled ? createWalletFor(config) : null;
  const [lang, walletConfig, balance] = await Promise.all([
    loadPreferredLanguage(config, user),
    wallet ? wallet.getConfig() : null,
    wallet ? wallet.getBalance(user.id) : null,
  ]);
  const price = walletConfig?.changeEmailPrice || walletLib.TOPUP_DEFAULTS.changeEmailPrice;
  return json(res, 200, {
    ok: true,
    lang,
    enabled,
    paused: status.paused,
    price,
    balance: Number.isFinite(Number(balance)) ? Number(balance) : null,
    affordable: Number.isFinite(Number(balance)) && Number(balance) >= price,
    botUsername: config.botUsername || null,
  });
}

const CHANGE_EMAIL_STATUS = {
  code_send_failed: 422,
  account_not_found: 404,
  invalid_input: 400,
  invalid_email: 400,
  invalid_new_email: 400,
  invalid_code: 400,
  wrong_code: 400,
  email_taken: 409,
  session_expired: 410,
  account_banned: 403,
  rate_limited: 429,
  not_configured: 503,
  maintenance: 503,
  provider_disabled: 503,
  provider_auth: 502,
  provider_unreachable: 503,
  insufficient_balance: 502,
  timeout: 504,
  network: 502,
  result_unknown: 502,
  service_unavailable: 502,
};

async function handleChangeEmail(res, { config, user, body, journal = {} }) {
  if (!config.changeEmailEnabled) {
    return json(res, 404, { ok: false, error: "not_available" });
  }
  if (String(body.step || "") !== "cancel" && (await resellerServiceStatus(config, "change_email", user)).paused) {
    return json(res, 503, { ok: false, error: "service_paused" });
  }
  if (!config.resellerApiKey) {
    await alertDeviceLogout(config, user, "ce_not_configured");
    return json(res, 503, { ok: false, error: "not_configured" });
  }

  const step = String(body.step || "");
  let sessionId = null;
  if (step && step !== "start") {
    sessionId = openChangeEmailSession(config, String(user.id), body.session);
    if (!sessionId) return json(res, 410, { ok: false, error: "session_expired" });
  }

  let input;
  try {
    input = validateChangeEmailInput({ ...body, sessionId });
  } catch (error) {
    const reason = error instanceof JebrayResellerError ? error.reason : "invalid_input";
    return json(res, CHANGE_EMAIL_STATUS[reason] || 400, { ok: false, error: reason });
  }

  const wallet = createWalletFor(config);
  const walletConfig = await wallet.getConfig();
  const price = walletConfig.changeEmailPrice;
  // Balans yetmasa hech bir bosqich bajarilmaydi; "confirm"da pul atomik yechiladi.
  if (step !== "confirm" && step !== "cancel") {
    const balance = await wallet.getBalance(user.id);
    if (balance < price) return json(res, 402, { ok: false, error: "insufficient_funds", price, balance });
  }

  // Ko'rsatish uchun (yozuv va xabar): eski/yangi email mijozdan keladi,
  // formati tekshiriladi; provayder javobidagisi ustun.
  const shownOld = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.email || "").trim()) ? String(body.email).trim().slice(0, 254) : "";
  const shownNew = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(body.emailNew || "").trim()) ? String(body.emailNew).trim().slice(0, 254) : "";

  const isFinal = step === "confirm";
  const lockKey = String(user.id);
  if (isFinal) {
    if (changeEmailInFlight.has(lockKey)) return json(res, 429, { ok: false, error: "rate_limited" });
    changeEmailInFlight.add(lockKey);
  }

  try {
    let chargedBalance = null;
    if (isFinal) {
      const debit = await wallet.adminAdjust(user.id, -price, changeEmailNote("Change email", shownOld, shownNew));
      if (!debit || debit.ok !== true) {
        return json(res, debit?.error === "insufficient_funds" ? 402 : 503, {
          ok: false,
          error: debit?.error === "insufficient_funds" ? "insufficient_funds" : "charge_failed",
          price,
          ...(Number.isFinite(Number(debit?.balance)) ? { balance: Number(debit.balance) } : {}),
        });
      }
      chargedBalance = debit.balance;
    }

    try {
      const result = await requestChangeEmail(input, { apiKey: config.resellerApiKey });
      if (step === "start") {
        return json(res, 200, { ok: true, step, session: sealChangeEmailSession(config, String(user.id), result.sessionId) });
      }
      if (!isFinal) return json(res, 200, { ok: true, step });

      const oldEmail = result.oldEmail || shownOld;
      const newEmail = result.newEmail || shownNew;
      Object.assign(journal, { email: oldEmail, newEmail });
      await Promise.allSettled([
        notifyChangeEmailDone(config, user, { oldEmail, newEmail, price, balance: chargedBalance })
          .finally(() => requestServiceReview(config, user, "change_email")),
        logResellerUsage(config, user, "change_email"),
      ]);
      return json(res, 200, {
        ok: true,
        step,
        chargedAmount: price,
        balance: chargedBalance,
        oldEmail: maskEmail(oldEmail),
        newEmail,
      });
    } catch (error) {
      const reason = error instanceof JebrayResellerError ? error.reason : "service_unavailable";
      const details = { email: shownOld, emailNew: shownNew, price, status: error?.status || "" };
      Object.assign(journal, { reason, providerStatus: error?.status, providerMessage: error?.detail });
      if (isFinal && reason !== "result_unknown") {
        let refund = null;
        try {
          refund = await wallet.adminAdjust(user.id, price, changeEmailNote("Change email refund", shownOld, shownNew));
        } catch (refundError) {
          console.error("[CHANGE_EMAIL_REFUND_ERROR]", refundError?.message);
        }
        if (!refund || refund.ok !== true) {
          console.error("[CHANGE_EMAIL_REFUND_FAILED]", user.id, price, refund?.error || "unknown");
          await alertDeviceLogout(config, user, "ce_charge_refund_failed", details);
          return json(res, 500, { ok: false, error: "charge_refund_failed" });
        }
      }
      console.error("[CHANGE_EMAIL_API_ERROR]", step, reason, error?.status || "", error?.detail || "");

      if (isFinal && reason === "result_unknown") {
        await alertDeviceLogout(config, user, "ce_result_unknown", details);
      } else if (reason === "provider_auth" || reason === "insufficient_balance") {
        await alertDeviceLogout(config, user, reason, details);
      } else if (reason === "provider_disabled") {
        await alertDeviceLogout(config, user, "ce_provider_disabled", details);
      }

      const publicReason = reason === "provider_auth" || reason === "insufficient_balance"
        ? "service_unavailable"
        : reason === "provider_disabled" ? "service_paused" : reason;
      return json(res, CHANGE_EMAIL_STATUS[reason] || 422, {
        ok: false,
        error: publicReason,
        ...(Number.isInteger(error?.remaining) ? { remaining: error.remaining } : {}),
      });
    }
  } finally {
    if (isFinal) changeEmailInFlight.delete(lockKey);
  }
}

async function notifyChangeEmailDone(config, user, { oldEmail, newEmail, price, balance }) {
  if (!config.botToken) return;
  const sendUser = async () => {
    const lang = await loadPreferredLanguage(config, user);
    const response = await telegramFetch(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: String(user.id),
        text: enrichPremiumEmojis(buildChangeEmailDoneText(lang, { oldEmail, newEmail, price, balance })),
        parse_mode: "HTML",
      }),
    });
    const data = await response.json().catch(() => null);
    if (!data || !data.ok) console.error("[CHANGE_EMAIL_NOTIFY_USER]", response.status, String(data?.description || "").slice(0, 200));
  };
  const sendGroup = async () => {
    const who = user.username || user.first_name ? user : await loadLaunchUser(config, String(user.id));
    const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
    await notifier.notifyMainGroup(buildMainGroupChangeEmailText(who, price), user.id);
  };
  const results = await Promise.allSettled([sendUser(), sendGroup()]);
  results.forEach((r) => {
    if (r.status === "rejected") console.error("[CHANGE_EMAIL_NOTIFY]", r.reason?.message || r.reason);
  });
}

// "Mening akkauntim": egasiga uning Arena JWT'si (Mini App Arena'ga o'zi boradi).
// ---------------------------------------------------------------------------
// Platformani uzish (Jebray /reseller/v1/unbind/*) — email almashtirish bilan bir
// xil qoida: balans boshida tekshiriladi, pul FAQAT confirm bosqichida yechiladi,
// provayder rad etsa qaytariladi, natija noma'lum bo'lsa admin ogohlantiriladi.
// Bitta sessiyada bir nechta platforma ketma-ket uziladi — har biri alohida to'lov.
// ---------------------------------------------------------------------------
const unbindInFlight = new Set();

function unbindSecret(config) {
  return `${config.botToken}:unbind`;
}

function unbindNote(base, platform, email) {
  return [base, platform, maskEmail(email)].filter(Boolean).join(" · ");
}

// Platforma nomi confirm so'rovida mijozdan keladi (provayder uni qaytarmaydi) —
// faqat ko'rsatish uchun; ledger ajratkichi "·" va boshqa belgilar o'tmaydi.
function cleanPlatform(value) {
  return String(value || "").replace(/[^\p{L}\p{N} ._+()-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);
}

async function handleUnbindBootstrap(res, { config, user }) {
  const status = await resellerServiceStatus(config, "unbind", user);
  const wallet = status.enabled ? createWalletFor(config) : null;
  const [lang, walletConfig, balance] = await Promise.all([
    loadPreferredLanguage(config, user),
    wallet ? wallet.getConfig() : null,
    wallet ? wallet.getBalance(user.id) : null,
  ]);
  const price = walletConfig?.unbindPrice || walletLib.TOPUP_DEFAULTS.unbindPrice;
  return json(res, 200, {
    ok: true,
    lang,
    enabled: status.enabled,
    paused: status.paused,
    price,
    balance: wallet ? Number(balance) : null,
    affordable: Boolean(wallet) && Number(balance) >= price,
    botUsername: config.botUsername || null,
  });
}

const UNBIND_STATUS = { ...CHANGE_EMAIL_STATUS, invalid_platform: 400 };

async function handleUnbind(res, { config, user, body, journal = {} }) {
  if (!config.unbindEnabled) {
    return json(res, 404, { ok: false, error: "not_available" });
  }
  const step = String(body.step || "");
  if (step !== "cancel" && (await resellerServiceStatus(config, "unbind", user)).paused) {
    return json(res, 503, { ok: false, error: "service_paused" });
  }
  if (!config.resellerApiKey) {
    await alertDeviceLogout(config, user, "ub_not_configured");
    return json(res, 503, { ok: false, error: "not_configured" });
  }

  const userId = String(user.id);
  let sessionId = null;
  if (step && step !== "start") {
    sessionId = openChangeEmailSession(config, userId, body.session, unbindSecret(config));
    if (!sessionId) return json(res, 410, { ok: false, error: "session_expired" });
  }

  let input;
  try {
    input = validateUnbindInput({ ...body, sessionId });
  } catch (error) {
    const reason = error instanceof JebrayResellerError ? error.reason : "invalid_input";
    return json(res, UNBIND_STATUS[reason] || 400, { ok: false, error: reason });
  }

  const wallet = createWalletFor(config);
  const price = (await wallet.getConfig()).unbindPrice;
  if (step !== "confirm" && step !== "cancel") {
    const balance = await wallet.getBalance(user.id);
    if (balance < price) return json(res, 402, { ok: false, error: "insufficient_funds", price, balance });
  }

  const email = journalEmail(body.email) || "";
  const platform = cleanPlatform(body.platform);
  journal.platform = platform;

  const isFinal = step === "confirm";
  if (isFinal) {
    if (unbindInFlight.has(userId)) return json(res, 429, { ok: false, error: "rate_limited" });
    unbindInFlight.add(userId);
  }

  try {
    let chargedBalance = null;
    if (isFinal) {
      const debit = await wallet.adminAdjust(user.id, -price, unbindNote("Unbind", platform, email));
      if (!debit || debit.ok !== true) {
        const low = debit?.error === "insufficient_funds";
        return json(res, low ? 402 : 503, {
          ok: false,
          error: low ? "insufficient_funds" : "charge_failed",
          price,
          ...(Number.isFinite(Number(debit?.balance)) ? { balance: Number(debit.balance) } : {}),
        });
      }
      chargedBalance = debit.balance;
    }

    let result;
    try {
      result = await requestUnbind(input, { apiKey: config.resellerApiKey });
    } catch (error) {
      const reason = error instanceof JebrayResellerError ? error.reason : isFinal ? "result_unknown" : "service_unavailable";
      const details = { email, platform, price, status: error?.status || "" };
      Object.assign(journal, { reason, providerStatus: error?.status, providerMessage: error?.detail });
      console.error("[UNBIND_API_ERROR]", step, reason, error?.status || "", error?.detail || "");

      if (isFinal && reason !== "result_unknown") {
        let refund = null;
        try {
          refund = await wallet.adminAdjust(user.id, price, unbindNote("Unbind refund", platform, email));
        } catch (refundError) {
          console.error("[UNBIND_REFUND_ERROR]", refundError?.message);
        }
        if (!refund || refund.ok !== true) {
          console.error("[UNBIND_REFUND_FAILED]", user.id, price, refund?.error || "unknown");
          await alertDeviceLogout(config, user, "ub_charge_refund_failed", details);
          return json(res, 500, { ok: false, error: "charge_refund_failed" });
        }
      }

      if (reason === "provider_auth" || reason === "insufficient_balance") {
        await alertDeviceLogout(config, user, reason, details);
      } else if (reason === "provider_disabled" || (isFinal && reason === "result_unknown")) {
        await alertDeviceLogout(config, user, `ub_${reason}`, details);
      }

      const publicReason = reason === "provider_auth" || reason === "insufficient_balance"
        ? "service_unavailable"
        : reason === "provider_disabled" ? "service_paused" : reason;
      return json(res, UNBIND_STATUS[reason] || 422, {
        ok: false,
        error: publicReason,
        // Yakuniy bosqichda "service_unavailable" ham aniq rad javobi: pul qaytarilgan.
        ...(isFinal && reason !== "result_unknown" ? { refunded: true } : {}),
        ...(Number.isInteger(error?.remaining) ? { remaining: error.remaining } : {}),
      });
    }

    if (step === "start") {
      return json(res, 200, { ok: true, step, session: sealChangeEmailSession(config, userId, result.sessionId, unbindSecret(config)) });
    }
    if (step === "login") return json(res, 200, { ok: true, step, platforms: result.platforms });
    if (step === "send_code") {
      journal.platform = cleanPlatform(result.platform) || platform;
      return json(res, 200, { ok: true, step, platform: journal.platform });
    }
    if (!isFinal) return json(res, 200, { ok: true, step });

    await Promise.allSettled([
      notifyUnbindDone(config, user, { email, platform, price, balance: chargedBalance })
        .finally(() => requestServiceReview(config, user, "unbind")),
      logResellerUsage(config, user, "unbind"),
    ]);
    return json(res, 200, { ok: true, step, chargedAmount: price, balance: chargedBalance, platform, platforms: result.platforms });
  } finally {
    if (isFinal) unbindInFlight.delete(userId);
  }
}

async function notifyUnbindDone(config, user, { email, platform, price, balance }) {
  if (!config.botToken) return;
  const sendUser = async () => {
    const lang = await loadPreferredLanguage(config, user);
    const data = await telegramBotApi(config, "sendMessage", {
      chat_id: String(user.id),
      text: enrichPremiumEmojis(buildUnbindDoneText(lang, { email, platform, price, balance })),
      parse_mode: "HTML",
    });
    if (!data) console.error("[UNBIND_NOTIFY_USER]", user.id);
  };
  const sendGroup = async () => {
    const who = user.username || user.first_name ? user : await loadLaunchUser(config, String(user.id));
    const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
    await notifier.notifyMainGroup(buildMainGroupUnbindText(who, platform, price), user.id);
  };
  const results = await Promise.allSettled([sendUser(), sendGroup()]);
  results.forEach((r) => {
    if (r.status === "rejected") console.error("[UNBIND_NOTIFY]", r.reason?.message || r.reason);
  });
}

async function handleMlSession(res, { config, user, body }) {
  const rowId = parseRowId(body.rowId);
  if (!rowId) {
    return json(res, 400, { ok: false, error: "invalid_account" });
  }

  const link = await supabaseRpc(config, "get_user_account_ml_link", { p_user_id: String(user.id), p_row_id: rowId });
  if (!link || link.ok !== true) {
    return json(res, 404, { ok: false, error: "not_found" });
  }

  const token = arena.openArenaToken(link.ml_token, config.linkSecret);
  if (!token) {
    return json(res, 409, { ok: false, error: "not_linked" });
  }

  return json(res, 200, { ok: true, token, account: publicLink(link) });
}

function publicLink(link) {
  return {
    id: String(link.id),
    account_id: String(link.account_id),
    zone_id: String(link.zone_id),
    ml_nickname: link.ml_nickname || null,
    ml_linked_at: link.ml_linked_at || null,
  };
}

function parseRowId(value) {
  const text = String(value ?? "").trim();
  return /^\d{1,19}$/.test(text) ? text : null;
}

// Telegram profil rasmi (kabinet sarlavhasi va Sozlamalar). Klaviatura
// tugmasidan ochilganda initData yo'q, demak photo_url ham yo'q — rasm Bot API
// orqali olinadi. Fayl havolasida bot tokeni bor, shuning uchun brauzerga
// havola emas, rasmning o'zi (data URL) beriladi; faqat egasining o'ziga.
const AVATAR_MAX_BYTES = 200 * 1024;

async function handleAvatar(res, { config, user }) {
  try {
    return json(res, 200, { ok: true, photo: await loadTelegramAvatar(config, user.id) });
  } catch (error) {
    console.error("[ACCOUNT_APP_AVATAR]", error?.message);
    return json(res, 200, { ok: true, photo: null });
  }
}

async function telegramFetch(url, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function telegramBotApi(config, method, params) {
  const response = await telegramFetch(`https://api.telegram.org/bot${config.botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await response.json().catch(() => null);
  return data && data.ok ? data.result : null;
}

async function loadTelegramAvatar(config, userId) {
  if (!config.botToken) return null;

  const photos = await telegramBotApi(config, "getUserProfilePhotos", { user_id: Number(userId), limit: 1 });
  const sizes = Array.isArray(photos?.photos?.[0]) ? photos.photos[0] : [];
  if (!sizes.length) return null;

  // Eng kichigi 160 px dan katta bo'lsa yetadi (sarlavhada 36 px).
  const sorted = sizes.slice().sort((a, b) => (a.width || 0) - (b.width || 0));
  const size = sorted.find((item) => (item.width || 0) >= 160) || sorted[sorted.length - 1];
  const file = await telegramBotApi(config, "getFile", { file_id: size.file_id });
  if (!file?.file_path || Number(file.file_size) > AVATAR_MAX_BYTES) return null;

  const response = await telegramFetch(`https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`);
  if (!response.ok) return null;

  const image = Buffer.from(await response.arrayBuffer());
  if (!image.length || image.length > AVATAR_MAX_BYTES) return null;

  const type = image[0] === 0x89 ? "image/png" : image.subarray(0, 4).toString() === "RIFF" ? "image/webp" : "image/jpeg";
  return `data:${type};base64,${image.toString("base64")}`;
}

// Kalit bilan kirilganda initData'dagi ism/username yo'q — bot_users dan.
async function loadLaunchUser(config, userId) {
  try {
    const rows = await supabaseRequest(
      config,
      `/bot_users?user_id=eq.${encodeURIComponent(userId)}&select=username,first_name,last_name,language_code&limit=1`
    );
    const row = Array.isArray(rows) ? rows[0] : null;
    if (row) {
      return {
        id: userId,
        username: row.username || undefined,
        first_name: row.first_name || "",
        last_name: row.last_name || "",
        language_code: row.language_code || undefined,
      };
    }
  } catch (error) {
    console.error("[ACCOUNT_APP_LAUNCH_USER]", error?.message);
  }

  return { id: userId };
}

async function loadPreferredLanguage(config, user) {
  let telegramLang = user.language_code;
  try {
    const rows = await supabaseRequest(config, `/bot_users?user_id=eq.${encodeURIComponent(String(user.id))}&select=preferred_language,language_code&limit=1`);
    const stored = Array.isArray(rows) ? rows[0]?.preferred_language : null;
    if (SUPPORTED_LANGS.includes(stored)) return stored;
    if (!telegramLang && Array.isArray(rows)) telegramLang = rows[0]?.language_code;
  } catch (error) {
    console.error("[ACCOUNT_APP_LANG]", error?.message);
  }

  const code = String(telegramLang || "").toLowerCase().slice(0, 2);
  return SUPPORTED_LANGS.includes(code) ? code : "uz";
}

// ---------------------------------------------------------------------------
// 👤 Shaxsiy kabinet (?view=cabinet)
//
// Botdagi "💼 Shaxsiy kabinet" klaviatura tugmasi ochadi (?open=topup —
// "Balansni to'ldirish" tugmalaridan, to'ldirish oynasi bilan): limitlar,
// akkauntlar, kimlar tekshirgani, limitlar tarixi, MLBB'ga ulash, limit
// narxlari va Firstmail xaridi. Xaridlar balansdan (api/_wallet.js,
// supabase/020_wallet.sql); balans karta orqali to'ldiriladi va to'lov
// Hamyon API orqali tekshiriladi (api/_hamyon.js). Narxi kelishiladigan pochta —
// eski yo'l: so'rov do'kon egasiga boradi (api/_shop-notify.js).
// ---------------------------------------------------------------------------
const CABINET_HISTORY_LIMIT = 50;
const CABINET_FIRSTMAIL_PAGE = 30; // Do'kon: pastga aylantirganda 30 tadan
const ACCOUNT_MAX_COUNT = 5;
const DEFAULT_ADMIN_IDS = "7396686285,5081175125";

function storeRequest(config) {
  return (urlPath, options) => supabaseRequest(config, urlPath, options);
}

function isAdminUser(userId) {
  return String(process.env.ADMIN_IDS || DEFAULT_ADMIN_IDS)
    .split(/[\s,]+/)
    .includes(String(userId));
}

// Bitta bo'lim yiqilsa butun kabinet yiqilmasin — o'rniga null.
async function settle(promise, label) {
  try {
    return await promise;
  } catch (error) {
    console.error(`[CABINET_${label}]`, error?.message);
    return null;
  }
}

function quotaNumber(result) {
  return result && typeof result.remaining === "number" ? result.remaining : null;
}

function publicAccount(acc) {
  return {
    id: String(acc.id),
    account_id: String(acc.account_id),
    zone_id: String(acc.zone_id),
    created_at: acc.created_at || null,
    ml_linked: Boolean(acc.ml_linked),
    ml_nickname: acc.ml_nickname || null,
    ml_linked_at: acc.ml_linked_at || null,
  };
}

function publicViewer(event) {
  return {
    id: String(event.id),
    account_id: String(event.account_id || ""),
    zone_id: String(event.zone_id || ""),
    checker_id: event.checker_user_id ? String(event.checker_user_id) : null,
    checker_username: event.checker_username || null,
    checker_name: event.checker_first_name || null,
    action: event.action || "server_check",
    created_at: event.created_at || null,
  };
}

function publicHistory(row) {
  return {
    id: String(row.id),
    kind: row.kind,
    delta: Number(row.delta) || 0,
    source: row.source || "use",
    account_id: row.account_id || null,
    zone_id: row.zone_id || null,
    target: row.target || null,
    remaining: typeof row.remaining === "number" ? row.remaining : null,
    created_at: row.created_at || null,
  };
}

function publicFirstmail(item) {
  return {
    id: item.id,
    email: shop.maskShopEmail(item.email),
    price: shop.parseShopPriceNumber(item.price) || null,
    price_text: shop.formatShopPrice(item.price) || "",
    note: item.note || "",
    // Kabinetdagi "batafsil" oynasi uchun — parolning o'zi emas, faqat bor-yo'qligi.
    has_password: Boolean(item.password),
    created_at: item.created_at || null,
  };
}

async function listUserAccounts(config, userId) {
  const rows = await supabaseRpc(config, "list_user_accounts", { p_user_id: String(userId) });
  return (Array.isArray(rows) ? rows : []).map(publicAccount);
}

async function handleCabinet(res, { config, user, toggles }) {
  const userId = String(user.id);
  const historyParams = new URLSearchParams({
    user_id: `eq.${userId}`,
    // Ulanmalar tekshiruvi botda yo'q — kabinetda faqat shu ikki limit.
    kind: "in.(full_info,reset_pw)",
    select: "id,kind,delta,source,account_id,zone_id,target,remaining,created_at",
    order: "created_at.desc",
    limit: String(CABINET_HISTORY_LIMIT),
  });

  const wallet = createWalletFor(config);
  // Oyna yopilib qolgan to'lovlar — balansni ko'rsatishdan oldin yoziladi.
  await settle(syncUserTopups(config, wallet, user), "TOPUP_SYNC");
  const [lang, accounts, fullInfo, resetPw, viewers, history, prices, firstmails, orders, balance, walletConfig, topup, paidTopups, transactions, groups, reviewAnonymous] = await Promise.all([
    loadPreferredLanguage(config, user),
    settle(listUserAccounts(config, userId), "ACCOUNTS"),
    settle(supabaseRpc(config, "get_full_info_quota", { p_user_id: userId }), "FULL_INFO"),
    settle(supabaseRpc(config, "get_reset_pw_quota", { p_user_id: userId }), "RESET_PW"),
    settle(supabaseRpc(config, "get_account_check_history", { p_user_id: userId, p_limit: CABINET_HISTORY_LIMIT }), "VIEWERS"),
    // 018 migratsiyasi qo'llanmagan bo'lsa — null, UI "tarix hali yo'q" deydi.
    settle(supabaseRequest(config, `/quota_usage_events?${historyParams.toString()}`), "HISTORY"),
    // O'chirilgan bo'lim ro'yxati bo'sh keladi.
    toggles.shop_limits === false ? null : settle(limitPrices.createLimitPriceStore(storeRequest(config)).list(), "PRICES"),
    toggles.shop_firstmail === false ? null : settle(loadFirstmailPage(config, 0), "FIRSTMAIL"),
    // 019 migratsiyasi qo'llanmagan bo'lsa — null, UI "tarix hali yo'q" deydi.
    settle(shopOrders.listUserShopOrders(storeRequest(config), userId, CABINET_HISTORY_LIMIT), "ORDERS"),
    // 020 migratsiyasi qo'llanmagan bo'lsa — null, UI balansni ko'rsatmaydi.
    settle(wallet.getBalance(userId), "WALLET"),
    settle(wallet.getConfig(), "WALLET_CONFIG"),
    settle(wallet.getActiveTopup(userId), "TOPUP"),
    settle(wallet.listPaidTopups(userId, CABINET_HISTORY_LIMIT), "TOPUPS"),
    settle(wallet.listTransactions(userId, CABINET_HISTORY_LIMIT), "TRANSACTIONS"),
    settle(cabinetGroups.createCabinetGroupsStore(storeRequest(config)).list(), "GROUPS"),
    // 038 migratsiyasi qo'llanmagan bo'lsa — null, UI kalitni ko'rsatmaydi.
    settle(reviews.loadAnonymous(storeRequest(config), userId), "REVIEW_PREFS"),
  ]);
  const services = await settle(cabinetServices(config, walletConfig, toggles), "SERVICES");

  return json(res, 200, {
    ok: true,
    lang,
    botUsername: config.botUsername || null,
    supportUsername: createShopNotifier({}).supportUsername,
    user: {
      id: userId,
      first_name: user.first_name || "",
      last_name: user.last_name || "",
      username: user.username || null,
      photo_url: user.photo_url || null,
    },
    unlimited: isAdminUser(userId),
    limits: {
      full_info: { remaining: quotaNumber(fullInfo) },
      reset_pw: { remaining: quotaNumber(resetPw) },
    },
    accounts: accounts || [],
    accountMax: ACCOUNT_MAX_COUNT,
    viewers: (Array.isArray(viewers) ? viewers : []).map(publicViewer),
    history: Array.isArray(history) ? history.map(publicHistory) : [],
    historyAvailable: Array.isArray(history),
    prices: (prices || []).map(limitPrices.toPublicLimitPrice),
    firstmails: firstmails ? firstmails.items : [],
    firstmailTotal: firstmails ? firstmails.total : 0,
    firstmailHasMore: firstmails ? firstmails.hasMore : false,
    orders: orders || [],
    ordersAvailable: Array.isArray(orders),
    wallet: typeof balance === "number" && walletConfig
      ? { balance, config: wallet.publicConfig(walletConfig), topup: topup || null }
      : null,
    // Tarix: balansga tushgan to'ldirishlar (xaridlar bilan bitta lentada).
    topups: Array.isArray(paidTopups) ? paidTopups : [],
    // Tarix → "To'lovlar": balansdagi har bir harakat (ledger). null — jadval yo'q.
    transactions: Array.isArray(transactions) ? transactions : null,
    // Sozlamalar → "Guruhlarimiz" (admin panelda boshqariladi).
    groups: (groups || []).map(cabinetGroups.toPublicGroup),
    // Bosh sahifa → "Xizmatlar": device logout / email almashtirish tugmalari.
    services: services || [],
    // Sozlamalar → "Anonim izoh" (true/false; null — mavjud emas).
    reviewAnonymous: toggles.reviews === false ? null : reviewAnonymous,
  });
}

// Kabinetdagi xizmat tugmalari: muhitda sozlangan xizmatlar ko'rsatiladi;
// o'chirilgani "vaqtincha o'chiq" belgisi bilan. Balans va holat baribir
// xizmat sahifasida (va serverda) qayta tekshiriladi.
async function cabinetServices(config, walletConfig, toggles) {
  const defs = [
    { id: "device_logout", flag: config.deviceLogoutEnabled, priceKey: "deviceLogoutPrice" },
    { id: "change_email", flag: config.changeEmailEnabled, priceKey: "changeEmailPrice" },
    { id: "unbind", flag: config.unbindEnabled, priceKey: "unbindPrice" },
  ].filter((d) => d.flag && config.resellerApiKey);
  return defs.map((d) => ({
    id: d.id,
    enabled: toggles[d.id] !== false,
    price: Number(walletConfig && walletConfig[d.priceKey]) || walletLib.TOPUP_DEFAULTS[d.priceKey],
  }));
}

async function handleSetLang(res, { config, user, body }) {
  const lang = String(body.value || "");
  if (!SUPPORTED_LANGS.includes(lang)) return json(res, 400, { ok: false, error: "invalid_input" });
  try {
    await supabaseRpc(config, "set_user_preferred_language", { p_user_id: String(user.id), p_language: lang });
  } catch (error) {
    console.error("[ACCOUNT_SET_LANG]", error?.message);
    return json(res, 502, { ok: false, error: "save_failed" });
  }
  return json(res, 200, { ok: true, lang });
}

// Sotuvdagi pochtalarning bitta sahifasi (offset dan boshlab 30 ta).
async function loadFirstmailPage(config, offsetRaw) {
  const offset = Math.max(0, Math.min(Number.parseInt(offsetRaw, 10) || 0, 100000));
  const available = (await shop.createFirstmailStore(storeRequest(config)).list())
    .filter((item) => item.status === shop.SHOP_FM_STATUS_AVAILABLE);
  const items = available.slice(offset, offset + CABINET_FIRSTMAIL_PAGE).map(publicFirstmail);

  return { items, total: available.length, hasMore: offset + items.length < available.length };
}

async function handleFirstmails(res, { config, body }) {
  const page = await loadFirstmailPage(config, body.offset);
  return json(res, 200, { ok: true, ...page });
}

async function handleAccountAdd(res, { config, user, body }) {
  const accountId = String(body.account_id ?? "").replace(/\D/g, "");
  const zoneId = String(body.zone_id ?? "").replace(/\D/g, "");

  if (!/^\d{5,12}$/.test(accountId) || !/^\d{1,8}$/.test(zoneId)) {
    return json(res, 400, { ok: false, error: "invalid_input" });
  }

  const result = await supabaseRpc(config, "add_user_account", {
    p_user_id: String(user.id),
    p_account_id: accountId,
    p_zone_id: zoneId,
  });

  if (!result || result.ok !== true) {
    const error = ["limit_reached", "already_exists", "invalid_input"].includes(result?.error) ? result.error : "add_failed";
    return json(res, 400, { ok: false, error });
  }

  return json(res, 200, { ok: true, accounts: await listUserAccounts(config, user.id) });
}

async function handleAccountRemove(res, { config, user, body }) {
  const rowId = parseRowId(body.rowId);
  const accounts = await listUserAccounts(config, user.id);
  const target = accounts.find((acc) => acc.id === rowId);

  if (!target) {
    return json(res, 404, { ok: false, error: "not_found" });
  }

  const result = await supabaseRpc(config, "remove_user_account", {
    p_user_id: String(user.id),
    p_account_id: target.account_id,
    p_zone_id: target.zone_id,
  });

  if (!result || result.ok !== true) {
    return json(res, 404, { ok: false, error: "not_found" });
  }

  return json(res, 200, { ok: true, accounts: accounts.filter((acc) => acc.id !== rowId) });
}

async function findUnlinkedAccount(config, user, rowIdRaw) {
  const rowId = parseRowId(rowIdRaw);
  const accounts = await listUserAccounts(config, user.id);
  const account = accounts.find((acc) => acc.id === rowId);

  if (!account) return { error: "not_found" };
  if (account.ml_linked) return { error: "already_linked" };
  return { account };
}

// Kabinet: Mini App Arena'da kod bilan kirib, olingan JWT'ni yuboradi.
// Serverdan Arena'ga so'rov yuborib bo'lmaydi (bloklangan), shuning uchun
// token formati va (bo'lsa) undagi role/zone tekshiriladi, keyin shifrlab
// saqlanadi. `ml_linked` faqat egasining o'ziga ko'rinadigan belgi.
async function handleMlLink(res, { config, user, body }) {
  const { account, error } = await findUnlinkedAccount(config, user, body.rowId);
  if (!account) {
    return json(res, error === "not_found" ? 404 : 409, { ok: false, error });
  }

  const token = String(body.token ?? "").trim();
  if (!isArenaJwtFor(token, account)) {
    return json(res, 400, { ok: false, error: "invalid_token" });
  }

  const nickname = String(body.nickname ?? "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 64);
  const saved = await supabaseRpc(config, "set_user_account_ml_link", {
    p_user_id: String(user.id),
    p_row_id: account.id,
    p_token: arena.sealArenaToken(token, config.linkSecret),
    p_nickname: nickname || null,
  }).catch((saveError) => {
    console.error("[CABINET_ML_SAVE]", saveError?.message);
    return null;
  });

  if (!saved || saved.ok !== true) {
    return json(res, 500, { ok: false, error: "save_failed" });
  }

  return json(res, 200, { ok: true, accounts: await listUserAccounts(config, user.id) });
}

// JWT ko'rinishi (header.payload.signature). Payload'da role/zone bo'lsa —
// shu akkauntniki bo'lishi shart (boshqa akkaunt tokeni bilan ulab bo'lmaydi).
function isArenaJwtFor(token, account) {
  if (token.length < 20 || token.length > 4096 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(token)) {
    return false;
  }
  let claims = null;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  } catch {
    claims = null;
  }
  if (!claims || typeof claims !== "object") return false;
  const pick = (...keys) => keys.map((k) => claims[k]).find((v) => v !== undefined && v !== null && v !== "");
  const role = pick("roleid", "role_id", "roleId");
  const zone = pick("zoneid", "zone_id", "zoneId");
  if (role !== undefined && String(role) !== String(account.account_id)) return false;
  if (zone !== undefined && String(zone) !== String(account.zone_id)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// 💰 Balans: to'ldirish va balansdan xarid
// ---------------------------------------------------------------------------
function createWalletFor(config) {
  return walletLib.createWallet(storeRequest(config));
}

// Pul bilan bog'liq RPC xatosi (masalan 020 migratsiyasi yo'q) — 503.
function walletUnavailable(res, error, label) {
  console.error(`[WALLET_${label}]`, error?.message);
  return json(res, 503, { ok: false, error: "wallet_unavailable" });
}

// To'lab, kabinetni yopib qo'ygan foydalanuvchi pulini yo'qotmasin.
async function syncUserTopups(config, wallet, user) {
  const credited = await wallet.syncRecentTopups({ userId: user.id, limit: 5 });
  for (const item of credited) {
    await notifyTopupCredited(config, user, { pay_amount: item.amount }, item.balance, topupBonusOf(item));
    await notifyReferralReward(config, item);
  }
}

async function handleWallet(res, { config, user }) {
  const wallet = createWalletFor(config);
  try {
    await settle(syncUserTopups(config, wallet, user), "TOPUP_SYNC");
    const [balance, walletConfig, topup, transactions] = await Promise.all([
      wallet.getBalance(user.id),
      wallet.getConfig(),
      wallet.getActiveTopup(user.id),
      wallet.listTransactions(user.id),
    ]);
    return json(res, 200, { ok: true, balance, config: wallet.publicConfig(walletConfig), topup, transactions });
  } catch (error) {
    return walletUnavailable(res, error, "GET");
  }
}

async function handleTopupCreate(res, { config, user, body }) {
  try {
    const result = await createWalletFor(config).createTopup(user.id, body.amount);
    return json(res, result.ok ? 200 : 400, result);
  } catch (error) {
    return walletUnavailable(res, error, "TOPUP_CREATE");
  }
}

async function handleTopupCancel(res, { config, user, body }) {
  try {
    return json(res, 200, await createWalletFor(config).cancelTopup(user.id, body.id));
  } catch (error) {
    return walletUnavailable(res, error, "TOPUP_CANCEL");
  }
}

async function handleTopupCheck(res, { config, user, body }) {
  let result;
  try {
    result = await createWalletFor(config).checkTopup(user.id, body.id);
  } catch (error) {
    return walletUnavailable(res, error, "TOPUP_CHECK");
  }

  if (result.credited) {
    await notifyTopupCredited(config, user, result.topup, result.balance, topupBonusOf(result));
    await notifyReferralReward(config, { ...result, user_id: user.id, amount: result.topup.paid_amount || result.topup.pay_amount });
  }
  delete result.referral;
  return json(res, result.ok ? 200 : result.error === "not_found" ? 404 : 502, result);
}

// Hamyon to'lov holatini o'zi yuboradi (initData yo'q — imzo tekshiriladi).
// Body application/x-www-form-urlencoded; Vercel uni obyektga aylantiradi.
async function handleHamyonCallback(req, res, config) {
  if (!config.supabaseUrl || !config.supabaseKey) {
    return json(res, 503, { error: "not_configured" });
  }

  const fields = parseFormBody(req.body);
  const wallet = createWalletFor(config);
  let outcome;
  try {
    outcome = await wallet.handleProviderCallback(fields, "hamyon");
  } catch (error) {
    // 2xx bo'lmasa Hamyon qayta yuboradi — vaqtinchalik xatoda shu kerak.
    console.error("[WALLET_HAMYON_CALLBACK]", error?.message);
    await wallet.events.record("error", "callback", `Callback'ni qayta ishlashda xato: ${error?.message}`, {
      provider: "hamyon",
      data: { payment_id: fields.payment_id || null, status: fields.status || null },
    });
    return json(res, 500, { error: "temporary" });
  }

  console.log("[WALLET_HAMYON_CALLBACK]", fields.status || "-", fields.payment_id || "-", outcome.httpStatus, outcome.status || "-");
  if (outcome.credited && outcome.userId) {
    await notifyTopupCredited(config, { id: outcome.userId }, { pay_amount: outcome.amount }, outcome.result?.balance, topupBonusOf(outcome.result));
    await notifyReferralReward(config, outcome.result);
  }
  if (outcome.httpStatus !== 200) {
    return json(res, outcome.httpStatus, { error: "rejected" });
  }
  return json(res, 200, { result: "ok" });
}

function parseFormBody(body) {
  if (!body) return {};
  if (typeof body === "object" && !Buffer.isBuffer(body)) return body;
  const text = String(body);
  const parsed = safeJsonParse(text);
  if (parsed && typeof parsed === "object") return parsed;
  return Object.fromEntries(new URLSearchParams(text));
}

// Foydalanuvchiga bot orqali "balans to'ldirildi" xabari (best effort).
async function notifyTopupCredited(config, user, topup, balance, bonus = null) {
  if (!config.botToken) return;
  try {
    await fetch(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: String(user.id),
        // ✅ ➕ 💳 — premium (custom) emoji ko'rinishida (api/emojis.json).
        text: enrichPremiumEmojis(buildTopupCreditedText(topup.paid_amount || topup.pay_amount, balance, bonus)),
        parse_mode: "HTML",
      }),
    });
  } catch (error) {
    console.error("[WALLET_NOTIFY_USER]", error?.message);
  }
  await notifyMainGroupTopup(config, user, topup.paid_amount || topup.pay_amount);
}

// Taklif qilgan odamga va asosiy guruhga referal bonusi haqida xabar (best effort).
async function notifyReferralReward(config, result) {
  const reward = referral.referralRewardOf(result);
  if (!reward || !config.botToken) return;
  try {
    await fetch(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: reward.userId,
        text: enrichPremiumEmojis(buildReferralRewardText(reward)),
        parse_mode: "HTML",
      }),
    });
  } catch (error) {
    console.error("[REFERRAL_NOTIFY]", error?.message);
  }
  await createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) }).notifyMainGroupReferral(reward, result);
}

// Kabinet → Sozlamalar → Referal: havola, qoidalar va natijalar.
async function handleReferral(res, { config, user }) {
  try {
    const [info, botUsername, friends] = await Promise.all([
      supabaseRpc(config, "referral_info", { p_user_id: String(user.id) }),
      referral.resolveBotUsername(config.botToken, config.botUsername),
      settle(referral.listReferralFriends(storeRequest(config), user.id), "REFERRAL_FRIENDS"),
    ]);
    if (!info || typeof info !== "object") throw new Error("empty referral_info");
    return json(res, 200, {
      ok: true,
      ...referral.normalizeReferralConfig(info),
      invited: Number(info.invited) || 0,
      paying: Number(info.paying) || 0,
      earned: Number(info.earned) || 0,
      link: referral.referralLink(botUsername, user.id),
      // Taklif qilganga faqat ism ko'rinadi (ID/username emas). null — olib bo'lmadi.
      friends: friends
        ? friends.map((f) => ({ name: f.first_name, joined_at: f.joined_at, earned: f.earned, topups: f.topups }))
        : null,
    });
  } catch (error) {
    console.error("[REFERRAL_INFO]", error?.message);
    return json(res, 503, { ok: false, error: "referral_unavailable" });
  }
}

// To'ldirish oynasi: keyingi to'ldirishga bonus bormi (supabase/037). Faqat
// ma'lumot — olib bo'lmasa to'ldirish bonussiz yozuv bilan davom etadi.
async function handleTopupBonus(res, { config, user }) {
  const info = await settle(supabaseRpc(config, "topup_bonus_preview", { p_user_id: String(user.id) }), "TOPUP_BONUS");
  const percent = Number(info?.percent) || 0;
  return json(res, 200, {
    ok: true,
    bonus: info?.source && percent > 0
      ? { source: info.source, percent, min: Number(info.min) || 0, max: Number(info.max) || null }
      : null,
  });
}

// Asosiy guruhga "X balansini N so'mga to'ldirdi" (best effort). Callback'da
// faqat user_id bor — ism/username bot_users dan olinadi.
async function notifyMainGroupTopup(config, user, amount) {
  try {
    const who = user.username || user.first_name ? user : await loadLaunchUser(config, String(user.id));
    const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
    await notifier.notifyMainGroup(buildMainGroupTopupText(who, amount), user.id);
  } catch (error) {
    console.error("[WALLET_NOTIFY_MAIN_GROUP_TOPUP]", error?.message);
  }
}

const FIRSTMAIL_DELIVERY_TEXT = {
  uz: (d) => [
    "✅ <b>Firstmail xaridingiz</b>",
    "",
    `✉️ Pochta: <code>${d.email}</code>`,
    `🔑 Parol: <code>${d.password}</code>`,
    "",
    `💳 Balansdan yechildi: <b>${d.price}</b>`,
    `💰 Qoldiq: <b>${d.balance}</b>`,
    `🧾 Buyurtma: <code>#${d.order}</code>`,
    "",
    "Ma'lumotlar Shaxsiy kabinet → Do'kon → Tarix bo'limida ham saqlanadi.",
  ],
  ru: (d) => [
    "✅ <b>Ваша покупка Firstmail</b>",
    "",
    `✉️ Почта: <code>${d.email}</code>`,
    `🔑 Пароль: <code>${d.password}</code>`,
    "",
    `💳 Списано с баланса: <b>${d.price}</b>`,
    `💰 Остаток: <b>${d.balance}</b>`,
    `🧾 Заказ: <code>#${d.order}</code>`,
    "",
    "Данные также сохранены в Личном кабинете → Магазин → История.",
  ],
  en: (d) => [
    "✅ <b>Your Firstmail purchase</b>",
    "",
    `✉️ Email: <code>${d.email}</code>`,
    `🔑 Password: <code>${d.password}</code>`,
    "",
    `💳 Charged from balance: <b>${d.price}</b>`,
    `💰 Balance left: <b>${d.balance}</b>`,
    `🧾 Order: <code>#${d.order}</code>`,
    "",
    "The details are also saved in Personal cabinet → Shop → History.",
  ],
  id: (d) => [
    "✅ <b>Pembelian Firstmail kamu</b>",
    "",
    `✉️ Email: <code>${d.email}</code>`,
    `🔑 Password: <code>${d.password}</code>`,
    "",
    `💳 Dipotong dari saldo: <b>${d.price}</b>`,
    `💰 Sisa saldo: <b>${d.balance}</b>`,
    `🧾 Pesanan: <code>#${d.order}</code>`,
    "",
    "Datanya juga tersimpan di Kabinet pribadi → Toko → Riwayat.",
  ],
  mn: (d) => [
    "✅ <b>Таны Firstmail худалдан авалт</b>",
    "",
    `✉️ Имэйл: <code>${d.email}</code>`,
    `🔑 Нууц үг: <code>${d.password}</code>`,
    "",
    `💳 Үлдэгдлээс суутгасан: <b>${d.price}</b>`,
    `💰 Үлдэгдэл: <b>${d.balance}</b>`,
    `🧾 Захиалга: <code>#${d.order}</code>`,
    "",
    "Мэдээлэл Хувийн кабинет → Дэлгүүр → Түүх хэсэгт мөн хадгалагдана.",
  ],
};

function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Sotib olingan pochta login/paroli bot chatiga ham yuboriladi (best effort —
// ma'lumot kabinet tarixida baribir saqlangan).
// Kabinetdan sotib olingan pochta: login, parol va qolgan balans bot chatiga
// ham yuboriladi (bot ichidagi xarid bilan bir xil). Telegram rad etsa —
// sababi log'ga yoziladi (avval javob tekshirilmasdi, xato ko'rinmasdi).
async function sendFirstmailToUser(config, user, result, langRaw) {
  if (!config.botToken) return false;
  const lang = SUPPORTED_LANGS.includes(langRaw) ? langRaw : "uz";
  const unit = lang === "uz" ? "so'm" : lang === "ru" ? "сум" : "UZS";
  const som = (value) => `${String(Math.max(0, Math.round(Number(value) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ${unit}`;
  const text = FIRSTMAIL_DELIVERY_TEXT[lang]({
    email: escapeHtml(result.email),
    password: escapeHtml(result.password || "—"),
    price: som(result.price),
    balance: som(result.balance),
    order: escapeHtml(result.order_id),
  }).join("\n");

  try {
    const response = await telegramFetch(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: String(user.id), text: enrichPremiumEmojis(text), parse_mode: "HTML" }),
    });
    const data = await response.json().catch(() => null);
    if (data && data.ok) return true;
    console.error("[WALLET_FM_DELIVERY]", response.status, String(data?.description || "").slice(0, 200), { userId: String(user.id), order: result.order_id });
  } catch (error) {
    console.error("[WALLET_FM_DELIVERY]", error?.message, { userId: String(user.id), order: result.order_id });
  }
  return false;
}

// Sotuv haqida do'kon egasiga va asosiy guruhga (#sotuv) xabar (best effort —
// xarid allaqachon bajarilgan). details: { kind, item, orderId, price }.
async function notifyWalletSale(config, user, details) {
  const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
  try {
    await notifier.notify(buildWalletSaleText(user, details), user.id);
  } catch (error) {
    console.error("[WALLET_NOTIFY_SALE]", error?.message);
  }
  try {
    await notifier.notifyMainGroup(buildMainGroupSaleText(user, details), user.id);
  } catch (error) {
    console.error("[WALLET_NOTIFY_MAIN_GROUP]", error?.message);
  }
}

function purchaseFailure(res, result) {
  const error = ["insufficient_funds", "not_available"].includes(result?.error) ? result.error : "purchase_failed";
  const status = error === "insufficient_funds" ? 402 : error === "not_available" ? 404 : 500;
  return json(res, status, {
    ok: false,
    error,
    balance: typeof result?.balance === "number" ? result.balance : undefined,
    price: typeof result?.price === "number" ? result.price : undefined,
  });
}

async function loadOrder(config, userId, orderId) {
  const orders = await shopOrders.listUserShopOrders(storeRequest(config), userId, 5).catch(() => []);
  return orders.find((order) => String(order.id) === String(orderId)) || null;
}

async function handleBuyLimit(res, { config, user, body }) {
  const item = await limitPrices.createLimitPriceStore(storeRequest(config)).get(String(body.id || ""));
  if (!item) {
    return json(res, 404, { ok: false, error: "not_available" });
  }

  let result;
  try {
    result = await createWalletFor(config).buyLimit(user.id, item.id);
  } catch (error) {
    return walletUnavailable(res, error, "BUY_LIMIT");
  }

  if (!result || result.ok !== true) {
    return purchaseFailure(res, result);
  }

  await notifyWalletSale(config, user, { kind: "limit", item, orderId: result.order_id, price: result.price });

  return json(res, 200, {
    ok: true,
    balance: result.balance,
    limit: { kind: result.kind, amount: result.amount, remaining: result.remaining },
    order: await loadOrder(config, user.id, result.order_id),
  });
}

async function handleBuyFirstmail(res, { config, user, body }) {
  const store = shop.createFirstmailStore(storeRequest(config));
  const item = await store.get(String(body.id || ""));
  if (!item || item.status !== shop.SHOP_FM_STATUS_AVAILABLE) {
    return json(res, 404, { ok: false, error: "not_available" });
  }

  // Narxi kelishiladigan pochta — balansdan sotib bo'lmaydi, eski so'rov yo'li.
  if (!shop.parseShopPriceNumber(item.price)) {
    return requestFirstmailManually(res, config, user, item);
  }

  let result;
  try {
    result = await createWalletFor(config).buyFirstmail(user.id, item.id);
  } catch (error) {
    return walletUnavailable(res, error, "BUY_FIRSTMAIL");
  }

  if (result && result.error === "price_not_set") {
    return requestFirstmailManually(res, config, user, item);
  }

  if (!result || result.ok !== true) {
    return purchaseFailure(res, result);
  }

  await notifyWalletSale(config, user, { kind: "firstmail", item: { ...item, email: result.email || item.email }, orderId: result.order_id, price: result.price });
  await sendFirstmailToUser(config, user, result, body.lang);

  return json(res, 200, {
    ok: true,
    balance: result.balance,
    delivery: { email: result.email, password: result.password },
    order: await loadOrder(config, user.id, result.order_id),
  });
}

async function requestFirstmailManually(res, config, user, item) {
  const notifier = createShopNotifier({ botToken: config.botToken, requestFn: storeRequest(config) });
  const text = buildFirstmailBuyText(user, item, shop.formatShopPrice(item.price) || "kelishiladi");
  const delivered = await notifier.notify(text, user.id);
  const order = delivered
    ? await shopOrders.recordShopOrder(storeRequest(config), {
      userId: user.id,
      kind: "firstmail",
      itemId: item.id,
      title: shop.maskShopEmail(item.email),
      price: shop.parseShopPriceNumber(item.price),
      priceText: shop.formatShopPrice(item.price),
    })
    : null;
  return json(res, delivered ? 200 : 502, {
    ok: delivered,
    manual: true,
    error: delivered ? undefined : "notify_failed",
    supportUsername: notifier.supportUsername,
    order,
  });
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------
// Yo'llar literal yoziladi — Vercel (nft) HTML fayllarni bundle'ga shundan topadi.
function serveApp(res) {
  return serveHtml(res, path.join(__dirname, "account-miniapp.html"), "account");
}

function serveCabinet(res) {
  return serveHtml(res, path.join(__dirname, "cabinet-miniapp.html"), "cabinet");
}

// Kabinet orqa foni — admin paneldagi rasm (api/miniapp.js → ?asset=bg bilan bir xil).
function serveBackground(res) {
  try {
    const image = fs.readFileSync(path.join(__dirname, "mlbblogo-bg.png"));
    const isJpeg = image[0] === 0xff && image[1] === 0xd8;
    return res
      .status(200)
      .setHeader("Content-Type", isJpeg ? "image/jpeg" : "image/png")
      .setHeader("Cache-Control", "public, max-age=604800, immutable")
      .send(image);
  } catch (error) {
    console.error("[CABINET_BG_ERROR]", error?.message);
    return res.status(404).setHeader("Content-Type", "text/plain; charset=utf-8").send("not found");
  }
}

// /api/account?view=cabinet — shaxsiy kabinet; boshqasi — "Mening akkauntim".
function getView(req) {
  const fromQuery = req.query && req.query.view;
  if (fromQuery) return String(fromQuery);

  try {
    return new URL(String(req.url || ""), "http://local").searchParams.get("view") || "";
  } catch {
    return "";
  }
}

// "Qurilmalardan chiqish" — alohida yengil sahifa (Arena skripti kerak emas).
function serveChangeEmail(res) {
  return serveHtml(res, path.join(__dirname, "change-email.html"), "service", { arena: false, reviewsFor: "change_email" });
}

function serveUnbind(res) {
  return serveHtml(res, path.join(__dirname, "unbind.html"), "service", { arena: false, reviewsFor: "unbind" });
}

function serveDeviceLogout(res) {
  return serveHtml(res, path.join(__dirname, "device-logout.html"), "service", { arena: false, reviewsFor: "device_logout" });
}

function serveHtml(res, filePath, page, { arena = true, reviewsFor = "" } = {}) {
  const fileName = path.basename(filePath);
  try {
    const shell = injectTelegramShell(fs.readFileSync(filePath, "utf8"), { page });
    const html = arena ? injectArenaWeb(shell) : reviewsFor ? injectReviews(shell, reviewsFor) : shell;
    return res
      .status(200)
      .setHeader("Content-Type", "text/html; charset=utf-8")
      .setHeader("Cache-Control", "no-store")
      .send(html);
  } catch (error) {
    console.error("[ACCOUNT_APP_HTML]", fileName, error?.message);
    return res.status(500).setHeader("Content-Type", "text/plain; charset=utf-8").send(`${fileName} topilmadi`);
  }
}

// ---------------------------------------------------------------------------
// Supabase / util
// ---------------------------------------------------------------------------
async function supabaseRequest(config, urlPath, { method = "GET", body, prefer } = {}) {
  const headers = {
    apikey: config.supabaseKey,
    Accept: "application/json",
  };
  // Yangi sb_secret_ kaliti faqat apikey'da yuboriladi (Bearer'da JWT bo'lmasa rad etiladi).
  if (!String(config.supabaseKey).startsWith("sb_")) headers.Authorization = `Bearer ${config.supabaseKey}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers.Prefer = prefer;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  let response;
  try {
    response = await fetch(`${config.supabaseUrl}/rest/v1${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase HTTP ${response.status}: ${String(text).slice(0, 200)}`);
  }
  return text ? safeJsonParse(text) : null;
}

function supabaseRpc(config, name, args) {
  return supabaseRequest(config, `/rpc/${encodeURIComponent(name)}`, { method: "POST", body: args });
}

function resolveServiceKey(env) {
  for (const key of [env.SUPABASE_SERVICE_ROLE_KEY, env.SUPABASE_SERVICE_KEY, env.SUPABASE_SECRET_KEY]) {
    if (key && String(key).trim()) return String(key).trim();
  }
  return "";
}

function json(res, status, payload) {
  return res
    .status(status)
    .setHeader("Content-Type", "application/json")
    .setHeader("Cache-Control", "no-store")
    .send(JSON.stringify(payload));
}

function parseBody(body) {
  if (!body) return {};
  if (typeof body === "object") return body;
  return safeJsonParse(String(body)) || {};
}

function safeJsonParse(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}
