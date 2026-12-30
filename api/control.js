// ---------------------------------------------------------------------------
// Umumiy boshqaruv paneli — https://admin-mlbb.nurali.uz (admin-site/ Worker'i
// shu funksiyaga yo'naltiradi). Prod va beta botni bitta joydan boshqaradi:
// funksiyalarni yoqish/o'chirish, holat, statistika, xizmat izohlari.
//
//   GET  /api/control            — sahifa (api/control-panel.html)
//   POST /api/control {action}   — amallar; "x-panel: 1" sarlavhasi shart (CSRF)
//
// Ikkala bot bitta Supabase'ni ishlatadi, shuning uchun kalitlar to'g'ridan-to'g'ri
// yoziladi (api/_service-toggles.js). Bot tokeni esa har muhitda faqat o'ziniki:
// boshqa botning webhook holati va buyruqlar menyusi uchun o'sha muhitdagi shu
// funksiya chaqiriladi (node_* amallari). Imzo kaliti umumiy Supabase kalitidan
// olinadi — alohida sir kerak emas, kalitning o'zi hech qayerga yuborilmaydi.
// ---------------------------------------------------------------------------

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const toggles = require("./_service-toggles.js");
const featureControl = require("./_feature-control.js");
const adminAudit = require("./_admin-audit.js");
const reviews = require("./_reviews.js");
const { createControlAuth } = require("./_control-auth.js");
const { injectTelegramShell } = require("./_tg-shell.js");

const BOTS = Object.freeze([
  { key: "prod", id: "8606040417", title: "Prod", username: "checkmlbbidBot", host: "mlbb.nurali.uz" },
  { key: "beta", id: "8868870476", title: "Beta", username: "devcheckmlbbidBot", host: "dev-mlbb.nurali.uz" },
]);
const PEER_MAX_AGE_MS = 60 * 1000;
const PEER_TIMEOUT_MS = 9000;
const STATS_CACHE_MS = 30 * 1000;
const STAT_ACTIONS = Object.freeze(["server_check", "full_info", "reset_pw", "ml_link", "feedback", "device_logout", "change_email", "unbind", "start"]);
const STAT_SERVICES = Object.freeze(["device_logout", "change_email", "unbind"]);
const RANGES = Object.freeze({ today: 1, week: 7, month: 30 });
const DAY_MS = 86400000;
const TASHKENT_MS = 5 * 3600 * 1000;

const clean = (value) => String(value ?? "").trim().replace(/^['"]|['"]$/g, "");
const env = process.env;
const BOT_TOKEN = clean(env.TELEGRAM_BOT_TOKEN);
const OWN_BOT_ID = BOT_TOKEN.split(":")[0];
const SUPABASE_URL = clean(env.SUPABASE_URL).replace(/\/+$/, "");
const SERVICE_KEY = [env.SUPABASE_SERVICE_ROLE_KEY, env.SUPABASE_SERVICE_KEY, env.SUPABASE_SECRET_KEY].map(clean).find(Boolean) || "";
// Panelga faqat shu odam kiradi: tasdiqlash kodi boshqa adminlarga (ADMIN_IDS) yuborilmaydi.
const PANEL_ADMIN_IDS = Object.freeze(["5081175125"]); // @vafoyev_n

const auth = createControlAuth({ request: supabaseRequest, adminIds: PANEL_ADMIN_IDS, sendCode });
let statsCache = new Map();
const NODE_ACTIONS = Object.freeze({
  node_status: () => nodeStatus(),
  node_sync_menu: async () => ({ synced: await syncOwnMenu() }),
  node_review_test: () => sendOwnReviewTest(),
  node_review_invite_test: () => sendOwnReviewTest({ service: "unbind", invite: true }),
  node_review_invite: () => inviteUnaskedCustomers(),
});

module.exports = async function handler(req, res) {
  try {
    if (req.method === "GET") return servePage(res);
    if (req.method !== "POST") return json(res, 405, { ok: false, error: "method_not_allowed" });

    const body = parseBody(req.body);
    const action = String(body.action || "");

    if (Object.hasOwn(NODE_ACTIONS, action)) {
      if (!verifyPeer(action, body)) return json(res, 401, { ok: false, error: "unauthorized" });
      return json(res, 200, { ok: true, data: await NODE_ACTIONS[action]() });
    }

    // Boshqa sayt bu sarlavhani CORS ruxsatisiz yubora olmaydi.
    if (String(req.headers?.["x-panel"] || "") !== "1") return json(res, 403, { ok: false, error: "forbidden" });
    if (!SUPABASE_URL || !SERVICE_KEY || !BOT_TOKEN) return json(res, 503, { ok: false, error: "not_configured" });

    if (action === "login") return authReply(res, await auth.login(req, { username: body.username, password: body.password, remember: body.remember === true }));
    if (action === "verify") return authReply(res, await auth.verify(req, { loginId: body.loginId, code: body.code }));

    const session = await auth.authenticate(req);
    if (!session) return json(res, 401, { ok: false, error: "unauthorized" });

    switch (action) {
      case "overview":
        return json(res, 200, { ok: true, data: await overview(session) });
      case "toggle":
        return await handleToggle(res, session, body);
      case "sync_menu":
        return json(res, 200, { ok: true, data: { synced: await syncMenu(findBot(body.bot)) } });
      case "servers":
        return json(res, 200, { ok: true, data: { servers: await Promise.all(BOTS.map(serverStatus)), checkedAt: Date.now() } });
      case "stats":
        return json(res, 200, { ok: true, data: await stats(body.range) });
      case "reviews":
        return await handleReviewList(res, body);
      case "review_update":
      case "review_delete":
        return await handleReviewChange(res, session, action, body);
      case "review_test":
        return await handleReviewTest(res, body);
      case "sessions":
        return json(res, 200, { ok: true, data: { sessions: await auth.listSessions(session.id) } });
      case "session_revoke":
        return json(res, (await auth.revoke(body.id)) ? 200 : 400, { ok: true });
      case "logout":
        await auth.revoke(session.id);
        res.setHeader("Set-Cookie", auth.clearCookie());
        return json(res, 200, { ok: true });
      default:
        return json(res, 400, { ok: false, error: "unknown_action" });
    }
  } catch (error) {
    console.error("[CONTROL_ERROR]", error?.message || error);
    return json(res, 500, { ok: false, error: "server_error" });
  }
};

function authReply(res, result) {
  if (result.cookie) res.setHeader("Set-Cookie", result.cookie);
  return json(res, result.status, result.error ? { ok: false, error: result.error, left: result.left } : { ok: true, data: result.data });
}

// ---------------------------------------------------------------------------
// Funksiyalar
// ---------------------------------------------------------------------------
function findBot(key) {
  return BOTS.find((b) => b.key === key) || null;
}

async function overview(session) {
  const states = await Promise.all(BOTS.map((bot) => featureControl.loadFeatureStates(supabaseRequest, toggles.serviceTogglesKeyForBot(bot.id))));
  return {
    me: { name: session.name, exp: session.exp },
    bots: BOTS.map(({ key, title, username, host }) => ({ key, title, username, host })),
    groups: toggles.FEATURE_GROUPS,
    features: toggles.FEATURES,
    states: Object.fromEntries(BOTS.map((bot, i) => [bot.key, states[i]])),
  };
}

async function handleToggle(res, session, body) {
  const bot = findBot(body.bot);
  const feature = toggles.getFeature(String(body.feature || ""));
  if (!bot || !feature || typeof body.enabled !== "boolean") return json(res, 400, { ok: false, error: "invalid_request" });

  await featureControl.setFeatureState(supabaseRequest, toggles.serviceTogglesKeyForBot(bot.id), feature.id, body.enabled);

  // Holat saqlandi — jurnal yuborilmasa ham amal bajarilgan hisoblanadi.
  const data = { title: feature.title, enabled: body.enabled, shared: Boolean(feature.shared), botLabel: `${bot.title} (@${bot.username})` };
  const entry = adminAudit.describeAdminAction("feature_toggle", {
    body: { feature: feature.id },
    data,
    actor: { id: session.admin, username: session.username, first_name: session.name, via: "boshqaruv paneli" },
  });
  if (entry) await adminAudit.sendAdminAudit({ botToken: BOT_TOKEN, chatId: adminAudit.resolveAuditChatId(env), text: entry.text });
  return json(res, 200, { ok: true, data: { bot: bot.key, feature: feature.id, enabled: body.enabled } });
}

// ---------------------------------------------------------------------------
// Xizmat izohlari. Baza umumiy — o'zgarish ikkala botning Mini App'ida ko'rinadi.
// ---------------------------------------------------------------------------
async function handleReviewList(res, body) {
  const service = String(body.service || "");
  const offset = Number(body.offset || 0);
  if ((service && !reviews.REVIEW_SERVICES.includes(service)) || !Number.isInteger(offset) || offset < 0 || offset > 100000) {
    return json(res, 400, { ok: false, error: "invalid_request" });
  }
  return json(res, 200, { ok: true, data: await reviews.adminListReviews(supabaseRequest, { service, offset, deleted: body.deleted === true }) });
}

async function handleReviewChange(res, session, action, body) {
  const id = String(body.id || "");
  let patch;
  if (action === "review_delete") {
    patch = typeof body.deleted === "boolean" ? { hidden: body.deleted } : null;
  } else {
    const comment = typeof body.comment === "string" ? reviews.cleanComment(body.comment) : null;
    const valid = Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5 && comment !== null && comment.length <= reviews.REVIEW_COMMENT_MAX;
    patch = valid ? { rating: body.rating, comment: comment || null } : null;
  }
  if (!/^\d{1,18}$/.test(id) || !patch) return json(res, 400, { ok: false, error: "invalid_request" });

  const result = await reviews.adminUpdateReview(supabaseRequest, id, patch);
  if (!result) return json(res, 404, { ok: false, error: "review_not_found" });
  const { before, after } = result;
  if (Object.keys(patch).some((key) => before[key] !== after[key])) {
    const users = await soft(supabaseRequest(`/bot_users?user_id=eq.${after.user_id}&select=username&limit=1`), "review_user");
    const entry = adminAudit.describeAdminAction(action, {
      data: { service: reviews.reviewText("uz", after.service), before, after },
      target: { id: after.user_id, username: users?.[0]?.username, first_name: after.first_name },
      actor: { id: session.admin, username: session.username, first_name: session.name, via: "boshqaruv paneli" },
    });
    if (entry) await adminAudit.sendAdminAudit({ botToken: BOT_TOKEN, chatId: adminAudit.resolveAuditChatId(env), ...entry });
  }
  return json(res, 200, { ok: true, data: { id, rating: after.rating, comment: after.comment, hidden: after.hidden } });
}

// Baholash xabarini panel egasining o'ziga yuboradi — xizmat sotib olmasdan sinash uchun.
async function sendOwnReviewTest({ service = "change_email", invite = false } = {}) {
  const id = PANEL_ADMIN_IDS[0];
  const users = await soft(supabaseRequest(`/bot_users?user_id=eq.${id}&select=first_name,preferred_language&limit=1`), "review_test");
  let premium = false; // Telegram tugmalardagi premium ikonkani qabul qildimi
  const sent = await reviews.askForReview({
    request: supabaseRequest,
    send: async (params) => {
      const message = await telegram("sendMessage", params);
      premium = Boolean(message?.reply_markup?.inline_keyboard?.flat().every((b) => b.icon_custom_emoji_id));
      return message;
    },
    user: { id, first_name: users?.[0]?.first_name },
    service,
    invite,
    lang: users?.[0]?.preferred_language || "uz",
  });
  return { sent, premium };
}

// Oldingi mijozlardan bir martalik so'rov — faqat prod bot (ular beta botda yo'q).
async function inviteUnaskedCustomers() {
  if (OWN_BOT_ID !== findBot("prod").id) return { error: "prod_only" };
  const adminIds = clean(env.ADMIN_IDS || "7396686285,5081175125").split(",").map(clean);
  const customers = await reviews.listUnaskedCustomers(supabaseRequest, [...adminIds, ...PANEL_ADMIN_IDS]);
  const result = { sent: [], failed: [] };
  for (const user of customers) {
    const ok = await soft(reviews.askForReview({
      request: supabaseRequest,
      send: (params) => telegram("sendMessage", params),
      user,
      service: user.service,
      lang: user.lang,
      invite: true,
    }), "review_invite");
    result[ok ? "sent" : "failed"].push(user.id);
  }
  return result;
}

async function handleReviewTest(res, body) {
  const bot = findBot(body.bot);
  if (!bot) return json(res, 400, { ok: false, error: "invalid_request" });
  const data = bot.id === OWN_BOT_ID ? await sendOwnReviewTest() : (await callPeer(bot, "node_review_test")).data;
  return data?.sent ? json(res, 200, { ok: true, data }) : json(res, 502, { ok: false, error: "review_not_sent" });
}

// Telegram'dagi "/" menyusi o'chirilgan buyruqni ko'rsatmasin.
async function syncOwnMenu() {
  return Boolean(await require("./bot.js").syncBotCommands());
}

async function syncMenu(bot) {
  if (!bot) return false;
  if (bot.id === OWN_BOT_ID) return syncOwnMenu();
  const result = await callPeer(bot, "node_sync_menu");
  return Boolean(result.data && result.data.synced);
}

// ---------------------------------------------------------------------------
// Serverlar
// ---------------------------------------------------------------------------
function peerSignature(action, ts) {
  const key = crypto.createHash("sha256").update(`mlbb-control-peer\n${SERVICE_KEY}`).digest();
  return crypto.createHmac("sha256", key).update(`${action}.${ts}`).digest("hex");
}

function verifyPeer(action, body) {
  const ts = Number(body.ts);
  if (!SERVICE_KEY || !Number.isFinite(ts) || Math.abs(Date.now() - ts) > PEER_MAX_AGE_MS) return false;
  const given = Buffer.from(String(body.sig || ""), "hex");
  const expected = Buffer.from(peerSignature(action, ts), "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function callPeer(bot, action) {
  const ts = Date.now();
  try {
    const response = await fetchWithTimeout(`https://${bot.host}/api/control`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ts, sig: peerSignature(action, ts) }),
      timeoutMs: PEER_TIMEOUT_MS,
    });
    const payload = await response.json().catch(() => null);
    if (payload && payload.ok) return { data: payload.data };
    return { error: response.status === 404 ? "not_deployed" : response.status === 401 ? "peer_unauthorized" : "peer_error" };
  } catch {
    return { error: "unreachable" };
  }
}

async function telegram(method, params, timeoutMs = 6000) {
  const response = await fetchWithTimeout(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params || {}),
    timeoutMs,
  });
  const payload = await response.json().catch(() => null);
  return payload && payload.ok ? payload.result : null;
}

// Shu muhitning holati: bot, webhook, baza, sozlangan xizmatlar.
async function nodeStatus() {
  const startedAt = Date.now();
  const [me, hook, dbMs] = await Promise.all([
    telegram("getMe").catch(() => null),
    telegram("getWebhookInfo").catch(() => null),
    supabaseRequest("/bot_settings?select=key&limit=1").then(() => Date.now() - startedAt, () => null),
  ]);
  const resellerKey = Boolean(clean(env.JEBRAY_RESELLER_API_KEY));
  let hookHost = null;
  try { hookHost = hook && hook.url ? new URL(hook.url).host : null; } catch { hookHost = null; }
  return {
    bot: me ? { username: me.username, name: me.first_name } : null,
    webhook: hook
      ? {
          host: hookHost,
          pending: Number(hook.pending_update_count) || 0,
          lastError: hook.last_error_message || null,
          lastErrorAt: hook.last_error_date ? hook.last_error_date * 1000 : null,
        }
      : null,
    dbMs,
    commit: clean(env.VERCEL_GIT_COMMIT_SHA).slice(0, 7) || null,
    region: clean(env.VERCEL_REGION) || null,
    // Muhitda sozlanmagan xizmat kalit yoqilgan bo'lsa ham ishlamaydi.
    unavailable: [
      ["device_logout", env.JEBRAY_DEVICE_LOGOUT_ENABLED],
      ["change_email", env.JEBRAY_CHANGE_EMAIL_ENABLED],
      ["unbind", env.JEBRAY_UNBIND_ENABLED],
    ].filter(([, flag]) => flag !== "true" || !resellerKey).map(([id]) => id),
  };
}

// Cloudflare Worker (bot + /v1 API) tirikligi: /v1 tokensiz ham javob beradi.
async function pingWorker(host) {
  const startedAt = Date.now();
  try {
    const response = await fetchWithTimeout(`https://${host}/v1`, { timeoutMs: 6000 });
    const payload = await response.json().catch(() => null);
    return { ok: Boolean(payload && payload.ok), ms: Date.now() - startedAt };
  } catch {
    return { ok: false, ms: null };
  }
}

async function serverStatus(bot) {
  const [node, worker] = await Promise.all([
    bot.id === OWN_BOT_ID ? nodeStatus().then((data) => ({ data })) : callPeer(bot, "node_status"),
    pingWorker(bot.host),
  ]);
  return { key: bot.key, worker, node: node.data || null, nodeError: node.error || null };
}

// ---------------------------------------------------------------------------
// Statistika. Baza umumiy — sonlar ikkala bot bo'yicha birga.
// ---------------------------------------------------------------------------
function dayStart(offsetDays = 0) {
  return Math.floor((Date.now() + TASHKENT_MS) / DAY_MS) * DAY_MS - TASHKENT_MS + offsetDays * DAY_MS;
}

const iso = (ms) => encodeURIComponent(new Date(ms).toISOString());

async function count(pathAndQuery) {
  const separator = pathAndQuery.includes("?") ? "&" : "?";
  const { count: total } = await supabaseRequest(`${pathAndQuery}${separator}limit=1`, { prefer: "count=exact", returnMeta: true });
  return total;
}

// null — o'qib bo'lmadi; panel 0 emas, "—" ko'rsatadi.
function soft(promise, label) {
  return promise.catch((error) => {
    console.error("[CONTROL_STATS]", label, error?.message || error);
    return null;
  });
}

async function sumTopups(since) {
  let total = 0;
  let rowsCount = 0;
  for (let offset = 0; offset < 20000; offset += 1000) {
    const rows = await supabaseRequest(`/wallet_topups?status=eq.paid&paid_at=gte.${iso(since)}&select=id,amount&order=id.asc&limit=1000&offset=${offset}`);
    for (const row of rows) total += Number(row.amount) || 0;
    rowsCount += rows.length;
    if (rows.length < 1000) break;
  }
  return { sum: total, count: rowsCount };
}

async function sumApi(since) {
  const day = new Date(since + TASHKENT_MS).toISOString().slice(0, 10);
  const rows = await supabaseRequest(`/api_token_daily?day=gte.${day}&select=requests,errors&limit=1000`);
  return rows.reduce((acc, row) => ({ requests: acc.requests + (Number(row.requests) || 0), errors: acc.errors + (Number(row.errors) || 0) }), { requests: 0, errors: 0 });
}

async function stats(rangeRaw) {
  const range = RANGES[rangeRaw] ? rangeRaw : "today";
  const cached = statsCache.get(range);
  if (cached && Date.now() - cached.at < STATS_CACHE_MS) return cached.data;

  const since = dayStart(-(RANGES[range] - 1));
  const days = Array.from({ length: 14 }, (_, i) => dayStart(i - 13));
  const [totalUsers, newUsers, activeUsers, blocked, topups, api, actions, services, series] = await Promise.all([
    soft(count("/bot_users?select=user_id"), "users"),
    soft(count(`/bot_users?select=user_id&first_seen_at=gte.${iso(since)}`), "new"),
    soft(count(`/bot_users?select=user_id&last_seen_at=gte.${iso(since)}`), "active"),
    soft(count("/bot_users?select=user_id&is_blocked=eq.true"), "blocked"),
    soft(sumTopups(since), "topups"),
    soft(sumApi(since), "api"),
    Promise.all(STAT_ACTIONS.map((action) => soft(count(`/bot_usage_events?select=id&action=eq.${action}&created_at=gte.${iso(since)}`), action))),
    Promise.all(STAT_SERVICES.map((name) => soft(count(`/reseller_service_events?select=id&service=eq.${name}&status=eq.error&created_at=gte.${iso(since)}`), `${name}_errors`))),
    Promise.all(days.map((start) => soft(count(`/bot_usage_events?select=id&action=not.is.null&created_at=gte.${iso(start)}&created_at=lt.${iso(start + DAY_MS)}`), "series"))),
  ]);
  const data = {
    range,
    users: { total: totalUsers, fresh: newUsers, active: activeUsers, blocked },
    topups,
    api,
    actions: Object.fromEntries(STAT_ACTIONS.map((name, i) => [name, actions[i]])),
    serviceErrors: Object.fromEntries(STAT_SERVICES.map((name, i) => [name, services[i]])),
    series: days.map((start, i) => ({ day: new Date(start + TASHKENT_MS).toISOString().slice(0, 10), count: series[i] })),
    at: Date.now(),
  };
  statsCache.set(range, { at: Date.now(), data });
  return data;
}

// ---------------------------------------------------------------------------
// Kirish kodi
// ---------------------------------------------------------------------------
const esc = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function sendCode(adminId, { code, ip, device }) {
  const time = new Date(Date.now() + TASHKENT_MS).toISOString().slice(11, 16);
  const message = await telegram("sendMessage", {
    chat_id: adminId,
    parse_mode: "HTML",
    protect_content: true,
    text: [
      "🔐 <b>Boshqaruv paneliga kirish</b>",
      "",
      `Tasdiqlash kodi: <code>${code}</code>`,
      `🌐 ${esc(device)} · ${esc(ip)} · ${time}`,
      "",
      "Kod 5 daqiqa amal qiladi, uni hech kimga bermang. Agar siz kirmayotgan bo'lsangiz — parolni kimdir biladi, uni darhol almashtiring.",
    ].join("\n"),
  });
  return message && message.chat ? { username: message.chat.username || null, first_name: message.chat.first_name || null } : null;
}

// ---------------------------------------------------------------------------
// Yordamchilar
// ---------------------------------------------------------------------------
function servePage(res) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const html = injectTelegramShell(fs.readFileSync(path.join(__dirname, "control-panel.html"), "utf8"), { page: "control" })
    .replace(/<script(?=[\s>])/g, () => `<script nonce="${nonce}"`);
  return res
    .status(200)
    .setHeader("Content-Type", "text/html; charset=utf-8")
    .setHeader("Cache-Control", "no-store")
    .setHeader("X-Robots-Tag", "noindex, nofollow")
    .setHeader("X-Content-Type-Options", "nosniff")
    .setHeader("X-Frame-Options", "DENY")
    .setHeader("Referrer-Policy", "no-referrer")
    .setHeader("Content-Security-Policy", [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'`,
      "style-src 'unsafe-inline' https://cdn.jsdelivr.net",
      "font-src https://cdn.jsdelivr.net",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "))
    .send(html);
}

function json(res, status, payload) {
  return res.status(status).setHeader("Content-Type", "application/json; charset=utf-8").setHeader("Cache-Control", "no-store").send(JSON.stringify(payload));
}

function parseBody(body) {
  if (body && typeof body === "object") return body;
  try {
    const parsed = JSON.parse(String(body || "{}"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function supabaseRequest(pathAndQuery, { method = "GET", body, prefer, returnMeta = false } = {}) {
  const headers = { apikey: SERVICE_KEY, accept: "application/json" };
  // sb_secret_ kaliti faqat apikey'da yuboriladi.
  if (!SERVICE_KEY.startsWith("sb_")) headers.authorization = `Bearer ${SERVICE_KEY}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  if (prefer) headers.prefer = prefer;
  const response = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1${pathAndQuery}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    timeoutMs: 7000,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Supabase HTTP ${response.status}: ${text.slice(0, 200)}`);
  const data = text ? JSON.parse(text) : null;
  if (!returnMeta) return data;
  const total = /\/(\d+)$/.exec(response.headers.get("content-range") || "");
  if (!total) throw new Error("count_missing");
  return { data, count: Number(total[1]) };
}

async function fetchWithTimeout(url, { timeoutMs = 6000, ...options } = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(timeoutMs) });
}

module.exports.__private = { peerSignature, BOTS };
