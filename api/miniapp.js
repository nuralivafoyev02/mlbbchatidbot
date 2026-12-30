const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const shop = require("./_shop.js");
const donat = require("./_donat.js");
const limitPrices = require("./_limit-prices.js");
const redeem = require("./_redeem.js");
const quotaLog = require("./_quota-log.js");
const walletLib = require("./_wallet.js");
const cabinetGroups = require("./_cabinet-groups.js");
const shopOrders = require("./_shop-orders.js");
const adminAuth = require("./_admin-auth.js");
const { injectTelegramShell } = require("./_tg-shell.js");
const adminAudit = require("./_admin-audit.js");
const { verifyTelegramInitData } = require("./_mlbb-arena.js");
const { createShopNotifier, buildMainGroupTopupText, buildTopupCreditedText, topupBonusOf, buildReferralRewardText } = require("./_shop-notify.js");
const referral = require("./_referral.js");

// ---------------------------------------------------------------------------
// Config (same pattern as api/admin.js)
// ---------------------------------------------------------------------------
const SESSION_TTL_MS = 1000 * 60 * 60;                     // 1 hour (default)
const SESSION_TTL_REMEMBER_MS = 1000 * 60 * 60 * 24 * 30;  // 30 days (remember me)
const COOKIE_NAME = "mlbb_miniapp_session";
const USERS_PAGE_SIZE = 20;

const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
const SUPABASE_SERVICE_KEY = resolveServiceKey(process.env);
const ADMIN_IDS = parseIdList(process.env.ADMIN_IDS || "7396686285,5081175125");
const SUPPORT_USERNAME = require("./_contact.js").ADMIN_CONTACT_USERNAME;
const BOT_USERNAME = (process.env.TELEGRAM_BOT_USERNAME || "checkmlbbidBot").trim();
const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
// Majburiy kanal shu botning o'z kaliti bilan (api/_mandatory-channel-key.js).
const MANDATORY_CHANNEL_KEY = require("./_mandatory-channel-key.js").mandatoryChannelKey(TELEGRAM_BOT_TOKEN);
const serviceToggles = require("./_service-toggles.js");
const featureControl = require("./_feature-control.js");
const SERVICE_TOGGLES_KEY = serviceToggles.serviceTogglesKey(TELEGRAM_BOT_TOKEN);

const AUDITED_ACTIONS = new Set(adminAudit.AUDITED_ACTIONS);
const ADMIN_AUDIT_CHAT_ID = adminAudit.resolveAuditChatId(process.env);

const DEFAULT_FULLINFO_QUOTA = 3;
const DEFAULT_RESETPW_QUOTA = 3;

// Premium emoji enrichment (same as bot.js)
let PREMIUM_EMOJIS = {};
try {
  const emojisRaw = fs.readFileSync(path.join(__dirname, "emojis.json"), "utf8");
  const emojisData = JSON.parse(emojisRaw);
  PREMIUM_EMOJIS = Object.freeze(emojisData.premium || {});
} catch (e) {
  console.error("[EMOJIS_LOAD_ERROR]", e.message);
}

function telegramEmoji(emoji, emojiId) {
  return `<tg-emoji emoji-id="${emojiId}">${emoji}</tg-emoji>`;
}

function enrichPremiumEmojis(text) {
  const sourceText = String(text ?? "");
  if (!sourceText) return sourceText;

  const protectedParts = [];
  const protectedText = sourceText.replace(
    /<(?:tg-emoji|code|pre)\b[^>]*>.*?<\/(?:tg-emoji|code|pre)>/gis,
    (match) => {
      const token = `__PROTECTED_${protectedParts.length}__`;
      protectedParts.push(match);
      return token;
    }
  );

  const enrichedText = Object.entries(PREMIUM_EMOJIS).reduce(
    (value, [emoji, emojiId]) => {
      if (!emojiId) return value;
      return value.split(emoji).join(telegramEmoji(emoji, emojiId));
    },
    protectedText
  );

  return protectedParts.reduce(
    (value, part, index) => value.replace(`__PROTECTED_${index}__`, part),
    enrichedText
  );
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
module.exports = async function handler(req, res) {
  try {
    if (req.method === "GET" && req.query && req.query.asset === "bg") {
      return serveBackground(res);
    }

    if (req.method === "GET" && !isApiAction(req)) {
      const session = readSession(req);
      const authed = session ? await isAuthed(session) : false;
      if (authed) {
        return serveApp(req, res);
      }
      return serveApp(req, res); // Login is handled client-side
    }

    if (req.method === "POST") {
      const body = parseBody(req.body);
      const action = String(body.action || req.query?.action || "");

      if (!AUDITED_ACTIONS.has(action)) {
        return await routeAction(action, req, res, body);
      }
      // Admin o'zgarishi: javobni ushlab turamiz, muvaffaqiyatli bo'lsa guruhga
      // #admin xabarini yuboramiz, keyin javobni qaytaramiz (api/_admin-audit.js).
      const held = holdResponse(res);
      try {
        await routeAction(action, req, res, body);
        if (held.status >= 200 && held.status < 300 && held.payload && held.payload.ok === true) {
          await postAdminAudit(req, action, body, held.payload.data);
        }
      } finally {
        held.release();
      }
      return;
    }

    return json(res, 405, { ok: false, error: "method_not_allowed" });
  } catch (error) {
    console.error("[MINIAPP_ERROR]", error);
    return json(res, 500, { ok: false, error: "server_error" });
  }
};

// ---------------------------------------------------------------------------
// Action router
// ---------------------------------------------------------------------------
async function routeAction(action, req, res, body) {
  switch (action) {
    case "login":
      return handleLogin(req, res, body);
    case "logout":
      return handleLogout(req, res);
    case "get_stats":
      return handleGetStats(req, res);
    case "get_users":
      return handleGetUsers(req, res, body);
    case "search_users":
      return handleSearchUsers(req, res, body);
    case "get_user":
      return handleGetUser(req, res, body);
    case "update_user":
      return handleUpdateUser(req, res, body);
    case "user_block":
      return handleUserBlock(req, res, body);
    case "get_settings":
      return handleGetSettings(req, res);
    case "update_settings":
      return handleUpdateSettings(req, res, body);
    case "get_admins":
      return handleGetAdmins(req, res);
    case "cabinet_groups_list":
      return handleCabinetGroupsList(req, res);
    case "cabinet_groups_save":
      return handleCabinetGroupsSave(req, res, body);
    case "update_admins":
      return handleUpdateAdmins(req, res, body);
    case "get_active_users":
      return handleGetActiveUsers(req, res, body);
    case "get_user_actions":
      return handleGetUserActions(req, res, body);
    case "check_api_status":
      return handleCheckApiStatus(req, res);
    case "get_mandatory":
      return handleGetMandatory(req, res);
    case "set_mandatory":
      return handleSetMandatory(req, res, body);
    case "update_mandatory":
      return handleUpdateMandatory(req, res, body);
    case "shop_fm_list":
      return handleShopFmList(req, res, body);
    case "shop_fm_create":
      return handleShopFmCreate(req, res, body);
    case "shop_fm_update":
      return handleShopFmUpdate(req, res, body);
    case "shop_fm_set_sold":
      return handleShopFmSetSold(req, res, body);
    case "shop_fm_delete":
      return handleShopFmDelete(req, res, body);
    case "shop_dn_list":
      return handleShopDnList(req, res, body);
    case "shop_dn_game_save":
      return handleShopDnGameSave(req, res, body);
    case "shop_dn_game_delete":
      return handleShopDnGameDelete(req, res, body);
    case "shop_dn_pack_save":
      return handleShopDnPackSave(req, res, body);
    case "shop_dn_pack_delete":
      return handleShopDnPackDelete(req, res, body);
    case "referral_get":
      return handleReferralGet(req, res);
    case "referral_friends":
      return handleReferralFriends(req, res, body);
    case "referral_save":
      return handleReferralSave(req, res, body);
    case "redeem_list":
      return handleRedeemList(req, res, body);
    case "redeem_create":
      return handleRedeemCreate(req, res, body);
    case "redeem_set_active":
      return handleRedeemSetActive(req, res, body);
    case "redeem_delete":
      return handleRedeemDelete(req, res, body);
    case "redeem_uses":
      return handleRedeemUses(req, res, body);
    case "shop_lp_list":
      return handleShopLpList(req, res, body);
    case "shop_lp_save":
      return handleShopLpSave(req, res, body);
    case "shop_lp_delete":
      return handleShopLpDelete(req, res, body);
    case "shop_dl_get":
      return handleShopDeviceLogoutGet(req, res, body);
    case "shop_dl_save":
      return handleShopDeviceLogoutSave(req, res, body);
    case "shop_dl_toggle":
      return handleShopDeviceLogoutToggle(req, res, body);
    case "shop_dl_history":
      return handleShopDeviceLogoutHistory(req, res, body);
    case "features_get":
      return handleFeaturesGet(req, res);
    case "feature_toggle":
      return handleFeatureToggle(req, res, body);
    case "wallet_overview":
      return handleWalletOverview(req, res, body);
    case "wallet_config_save":
      return handleWalletConfigSave(req, res, body);
    case "wallet_user":
      return handleWalletUser(req, res, body);
    case "wallet_adjust":
      return handleWalletAdjust(req, res, body);
    case "wallet_refund":
      return handleWalletRefund(req, res, body);
    case "wallet_topup_confirm":
      return handleWalletTopupConfirm(req, res, body);
    case "wallet_provider_save":
      return handleWalletProviderSave(req, res, body);
    case "wallet_provider_test":
      return handleWalletProviderTest(req, res, body);
    case "wallet_events":
      return handleWalletEvents(req, res, body);
    case "api_tokens_list":
      return handleApiTokensList(req, res);
    case "api_token_create":
      return handleApiTokenCreate(req, res, body);
    case "api_token_revoke":
      return handleApiTokenRevoke(req, res, body);
    case "api_token_extend":
      return handleApiTokenExtend(req, res, body);
    case "api_token_stats":
      return handleApiTokenStats(req, res, body);
    case "api_stats_overview":
      return handleApiStatsOverview(req, res, body);
    case "api_token_set_active":
      return handleApiTokenSetActive(req, res, body);
    case "api_token_set_expiry":
      return handleApiTokenSetExpiry(req, res, body);
    case "api_token_owner":
      return handleApiTokenOwner(req, res, body);
    default:
      return json(res, 400, { ok: false, error: "unknown_action" });
  }
}

// ---------------------------------------------------------------------------
// Admin amallari jurnali (api/_admin-audit.js)
// ---------------------------------------------------------------------------
// Handler json() bilan javob yozganda uni darhol yubormaymiz — status va
// payload'ni eslab qolamiz; release() asl res.send bilan yuboradi.
function holdResponse(res) {
  const held = { status: 200, payload: null, sent: null };
  const originalStatus = res.status;
  const originalSend = res.send;
  res.status = function (code) {
    held.status = code;
    return originalStatus.call(res, code);
  };
  res.send = function (bodyText) {
    held.sent = [bodyText];
    try { held.payload = JSON.parse(String(bodyText)); } catch { held.payload = null; }
    return res;
  };
  held.release = function () {
    res.status = originalStatus;
    res.send = originalSend;
    if (held.sent) originalSend.apply(res, held.sent);
  };
  return held;
}

// Admin Telegram'dan aniqlansa (panel inline/menu tugmasidan ochilganda
// initData keladi) — @username; aniqlanmasa — "Admin panel".
function auditActor(req) {
  const raw = req.headers?.["x-tg-init-data"];
  if (!raw || !TELEGRAM_BOT_TOKEN) return null;
  try {
    const result = verifyTelegramInitData(String(raw), TELEGRAM_BOT_TOKEN, { maxAgeSec: 7 * 24 * 60 * 60 });
    if (!result.ok) return null;
    return { id: String(result.user.id), username: result.user.username || null, first_name: result.user.first_name || null, via: "panel" };
  } catch {
    return null;
  }
}

async function loadAuditUser(userId) {
  if (!userId) return null;
  try {
    const rows = await supabaseRequest(`/bot_users?user_id=eq.${encodeURIComponent(userId)}&select=user_id,username,first_name&limit=1`);
    const row = Array.isArray(rows) && rows[0] ? rows[0] : {};
    return { id: String(userId), username: row.username || null, first_name: row.first_name || null };
  } catch {
    return { id: String(userId) };
  }
}

async function postAdminAudit(req, action, body, data) {
  if (!ADMIN_AUDIT_CHAT_ID || !TELEGRAM_BOT_TOKEN) return;
  try {
    const target = await loadAuditUser(adminAudit.auditTargetUserId(action, body, data));
    const entry = adminAudit.describeAdminAction(action, { body, data, target, actor: auditActor(req) });
    if (!entry) return;
    await adminAudit.sendAdminAudit({ botToken: TELEGRAM_BOT_TOKEN, chatId: ADMIN_AUDIT_CHAT_ID, text: entry.text, userId: entry.userId });
  } catch (e) {
    console.error("[ADMIN_AUDIT]", action, e && e.message);
  }
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------
function readSession(req) {
  const cookies = parseCookies(req.headers?.cookie);
  const value = cookies[COOKIE_NAME];
  if (!value) return null;
  const [payloadB64, signature] = value.split(".");
  if (!payloadB64 || !signature) return null;
  const payload = safeJsonParse(base64Decode(payloadB64));
  if (!payload || typeof payload.exp !== "number" || Date.now() > payload.exp) return null;
  const expected = sign(payloadB64);
  if (!timingSafeEqualStr(expected, signature)) return null;
  return payload;
}

function sign(value) {
  return crypto.createHmac("sha256", adminAuth.getAdminSessionKey()).update(String(value)).digest("base64url");
}

function createSession(res, remember) {
  const ttl = remember ? SESSION_TTL_REMEMBER_MS : SESSION_TTL_MS;
  const payloadB64 = base64Encode(JSON.stringify({ sub: adminAuth.getAdminSessionSubject(), iat: Date.now(), exp: Date.now() + ttl }));
  const value = `${payloadB64}.${sign(payloadB64)}`;

  // "Eslab qolish" belgilansa — cookie'ga Max-Age/Expires beramiz, shunda u
  // "persistent" bo'ladi va Telegram butunlay yopilib qayta ochilса ham saqlanib
  // qoladi. Belgilanmasa — Max-Age'siz "session cookie": ilova yopilganda o'chadi.
  let cookie = `${COOKIE_NAME}=${value}; HttpOnly; Path=/; SameSite=Lax; Secure`;
  if (remember) {
    const maxAgeSec = Math.floor(SESSION_TTL_REMEMBER_MS / 1000);
    const expires = new Date(Date.now() + SESSION_TTL_REMEMBER_MS).toUTCString();
    cookie += `; Max-Age=${maxAgeSec}; Expires=${expires}`;
  }

  res.setHeader("Set-Cookie", cookie);
  return value;
}

function clearSession(res) {
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=0`);
}

async function isAuthed(session) {
  if (!session || !adminAuth.isAdminLoginConfigured()) return false;
  if (session.sub !== adminAuth.getAdminSessionSubject()) return false;
  return true;
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------
async function handleLogin(req, res, body) {
  if (!adminAuth.isAdminLoginConfigured()) {
    console.error("[MINIAPP_LOGIN] ADMIN_PANEL_USERNAME / ADMIN_PANEL_PASSWORD env sozlanmagan");
    return json(res, 503, { ok: false, error: "login_not_configured" });
  }
  const username = String(body.username || "").trim();
  const password = String(body.password || "");
  if (!adminAuth.verifyAdminLogin(username, password)) {
    return json(res, 401, { ok: false, error: "invalid_credentials" });
  }
  const remember = body.remember_me === true || body.remember_me === "true";
  createSession(res, remember);
  return json(res, 200, { ok: true });
}

function handleLogout(req, res) {
  clearSession(res);
  return json(res, 200, { ok: true });
}

async function handleGetStats(req, res) {
  if (!(await requireAuth(req, res))) return;

  const stats = { totalUsers: 0, monthlyUsers: 0, dailyUsers: 0, todayActions: 0, totalActions: 0 };

  try {
    // Total users
    const totalResult = await supabaseRequest("/bot_users?select=user_id&limit=1", { prefer: "count=exact", returnMeta: true });
    stats.totalUsers = Number(totalResult.count) || 0;
  } catch (e) {
    console.error("[STATS_TOTAL]", e.message);
  }

  try {
    // Monthly active users
    const monthly = await supabaseRequest("/bot_monthly_active_users?select=month,active_users,updates&order=month.desc&limit=6");
    if (Array.isArray(monthly) && monthly.length > 0) {
      stats.monthlyUsers = Number(monthly[0].active_users) || 0;
      stats.monthlyHistory = monthly;
    }
  } catch (e) {
    console.error("[STATS_MONTHLY]", e.message);
  }

  try {
    // Today's active users (Tashkent timezone)
    const bounds = getTashkentDayBounds();
    const todayResult = await supabaseRequest(
      `/bot_users?select=user_id&last_seen_at=gte.${bounds.startIso}&last_seen_at=lt.${bounds.endIso}&limit=1`,
      { prefer: "count=exact", returnMeta: true }
    );
    stats.dailyUsers = Number(todayResult.count) || 0;
  } catch (e) {
    console.error("[STATS_DAILY]", e.message);
  }

  try {
    // Today's actions breakdown by type
    const bounds = getTashkentDayBounds();
    const allTodayEvents = await supabaseRequest(
      `/bot_usage_events?select=action&created_at=gte.${bounds.startIso}&created_at=lt.${bounds.endIso}&limit=5000`
    );
    const events = Array.isArray(allTodayEvents) ? allTodayEvents : [];
    stats.todayActions = events.length;
    const breakdown = {};
    events.forEach(function(e) {
      const a = e.action || "unknown";
      breakdown[a] = (breakdown[a] || 0) + 1;
    });
    stats.todayBreakdown = breakdown;
  } catch (e) {
    console.error("[STATS_ACTIONS]", e.message);
    stats.todayBreakdown = {};
  }

  try {
    // Total actions
    const totalActionsResult = await supabaseRequest("/bot_usage_events?select=id&limit=1", { prefer: "count=exact", returnMeta: true });
    stats.totalActions = Number(totalActionsResult.count) || 0;
  } catch (e) {
    console.error("[STATS_TOTAL_ACTIONS]", e.message);
  }

  return json(res, 200, { ok: true, data: stats });
}

async function handleGetUsers(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const page = Math.max(0, parseInt(body.page, 10) || 0);
  const offset = page * USERS_PAGE_SIZE;

  try {
    const params = new URLSearchParams();
    params.set("select", "user_id,chat_id,username,first_name,last_name,full_info_quota,reset_pw_quota,updates_count,first_seen_at,last_seen_at");
    params.set("order", "last_seen_at.desc.nullslast");
    params.set("limit", String(USERS_PAGE_SIZE));
    params.set("offset", String(offset));

    const [result, blockedIds] = await Promise.all([
      supabaseRequest(`/bot_users?${params.toString()}`, { prefer: "count=exact", returnMeta: true }),
      loadBlockedUserIds(),
    ]);
    return json(res, 200, {
      ok: true,
      data: {
        blockedIds,
        users: Array.isArray(result.data) ? result.data : [],
        total: Number(result.count) || 0,
        page,
        pageSize: USERS_PAGE_SIZE,
      },
    });
  } catch (e) {
    console.error("[GET_USERS]", e.message);
    return json(res, 200, { ok: true, data: { users: [], total: 0, page, pageSize: USERS_PAGE_SIZE } });
  }
}

async function handleSearchUsers(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const query = String(body.query || "").trim();
  if (!query) {
    return handleGetUsers(req, res, body);
  }

  try {
    const params = new URLSearchParams();
    params.set("select", "user_id,chat_id,username,first_name,last_name,full_info_quota,reset_pw_quota,updates_count,first_seen_at,last_seen_at");
    params.set("order", "last_seen_at.desc.nullslast");
    params.set("limit", "50");

    // Search by username, first_name, or user_id
    if (/^\d+$/.test(query)) {
      params.set("or", `(user_id.eq.${query},username.ilike.*${encodeURIComponent(query)}*)`);
    } else {
      params.set("or", `(username.ilike.*${encodeURIComponent(query)}*,first_name.ilike.*${encodeURIComponent(query)}*)`);
    }

    const [result, blockedIds] = await Promise.all([
      supabaseRequest(`/bot_users?${params.toString()}`, { returnMeta: true }),
      loadBlockedUserIds(),
    ]);
    return json(res, 200, {
      ok: true,
      data: {
        blockedIds,
        users: Array.isArray(result.data) ? result.data : [],
        total: Array.isArray(result.data) ? result.data.length : 0,
        query,
      },
    });
  } catch (e) {
    console.error("[SEARCH_USERS]", e.message);
    return json(res, 200, { ok: true, data: { users: [], total: 0, query } });
  }
}

async function handleGetUser(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const userId = String(body.user_id || "").trim();
  if (!userId) {
    return json(res, 400, { ok: false, error: "user_id_required" });
  }

  try {
    const data = await supabaseRequest(
      `/bot_users?user_id=eq.${encodeURIComponent(userId)}&select=user_id,chat_id,username,first_name,last_name,full_info_quota,reset_pw_quota,updates_count,first_seen_at,last_seen_at,phone_number&limit=1`
    );

    if (!Array.isArray(data) || data.length === 0) {
      return json(res, 404, { ok: false, error: "user_not_found" });
    }

    // Also get today's usage events
    let todayActions = [];
    try {
      const bounds = getTashkentDayBounds();
      const events = await supabaseRequest(
        `/bot_usage_events?user_id=eq.${encodeURIComponent(userId)}&created_at=gte.${bounds.startIso}&created_at=lt.${bounds.endIso}&select=action,created_at&order=created_at.desc&limit=50`
      );
      todayActions = Array.isArray(events) ? events : [];
    } catch (e) {
      console.error("[GET_USER_ACTIONS]", e.message);
    }

    // Blok holati alohida so'raladi — 028 migratsiyasi bo'lmasa ham modal ochilaversin.
    let block = { is_blocked: false, blocked_at: null, blockAvailable: true };
    try {
      const rows = await supabaseRequest(`/bot_users?user_id=eq.${encodeURIComponent(userId)}&select=is_blocked,blocked_at&limit=1`);
      if (Array.isArray(rows) && rows[0]) block = { is_blocked: rows[0].is_blocked === true, blocked_at: rows[0].blocked_at || null, blockAvailable: true };
    } catch (e) {
      block.blockAvailable = false;
      console.error("[GET_USER_BLOCK]", e.message);
    }

    return json(res, 200, { ok: true, data: { ...data[0], ...block, isAdmin: ADMIN_IDS.includes(String(data[0].user_id)), todayActions } });
  } catch (e) {
    console.error("[GET_USER]", e.message);
    return json(res, 500, { ok: false, error: "server_error" });
  }
}

// ---------------------------------------------------------------------------
// Foydalanuvchini bloklash (bot_users.is_blocked — supabase/028). Bot ro'yxatni
// 60 soniyada yangilaydi, shuning uchun blok ko'pi bilan 1 daqiqada amal qiladi.
// ---------------------------------------------------------------------------
async function loadBlockedUserIds() {
  try {
    const rows = await supabaseRequest("/bot_users?is_blocked=eq.true&select=user_id&limit=10000");
    return (Array.isArray(rows) ? rows : []).map((row) => String(row.user_id));
  } catch {
    return [];
  }
}

async function handleUserBlock(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const userId = toPgBigint(body.user_id);
  if (!userId) return json(res, 400, { ok: false, error: "user_id_required" });
  const blocked = body.blocked === true || body.blocked === "true";
  if (blocked && ADMIN_IDS.includes(String(userId))) {
    return json(res, 400, { ok: false, error: "cannot_block_admin", message: "Adminni bloklab bo'lmaydi" });
  }
  try {
    const rows = await supabaseRequest(`/bot_users?user_id=eq.${userId}&select=user_id,is_blocked,blocked_at`, {
      method: "PATCH",
      prefer: "return=representation",
      body: {
        is_blocked: blocked,
        blocked_at: blocked ? new Date().toISOString() : null,
        blocked_by: blocked ? adminAuth.getAdminSessionSubject() || "admin" : null,
      },
    });
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return json(res, 404, { ok: false, error: "user_not_found" });
    return json(res, 200, { ok: true, data: { user_id: String(row.user_id), is_blocked: row.is_blocked === true, blocked_at: row.blocked_at || null } });
  } catch (e) {
    console.error("[USER_BLOCK]", e.message);
    const missing = /is_blocked|blocked_at|blocked_by|PGRST204|42703/.test(String(e.message));
    return json(res, missing ? 503 : 500, {
      ok: false,
      error: missing ? "migration_required" : "server_error",
      message: missing ? "Avval supabase/028_user_block_api_owner.sql ni Supabase SQL Editor'da ishga tushiring" : "Xatolik",
    });
  }
}

async function handleUpdateUser(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const userId = String(body.user_id || "").trim();
  const fullInfoAmount = body.full_info_amount !== undefined ? parseInt(body.full_info_amount, 10) : undefined;
  const resetPwAmount = body.reset_pw_amount !== undefined ? parseInt(body.reset_pw_amount, 10) : undefined;

  if (!userId) {
    return json(res, 400, { ok: false, error: "user_id_required" });
  }

  const updates = {};

  // Full info quota: add (positive) or reduce (negative) quota
  if (fullInfoAmount !== undefined && !isNaN(fullInfoAmount) && fullInfoAmount !== 0) {
    try {
      if (fullInfoAmount > 0) {
        const result = await supabaseRpc("add_full_info_quota", {
          p_user_id: toPgBigint(userId),
          p_amount: fullInfoAmount,
        });
        updates.full_info_quota = result?.remaining || 0;
        void sendTelegramMessage(userId,
          "🎉 <b>Tabriklayman!</b>\n\nSizga <b>" + fullInfoAmount + " ta</b> to'liq ma'lumot tekshirish uchun paket berildi.\n📦 Sizda jami <b>" + updates.full_info_quota + "</b> ta tekshirish imkoni mavjud.").catch(function() {});
      } else {
        // Negative: reduce quota via consume with refund action
        const absAmount = Math.abs(fullInfoAmount);
        const result = await supabaseRpc("consume_full_info_quota", {
          p_user_id: toPgBigint(userId),
          p_action: "consume",
          p_amount: absAmount,
        });
        updates.full_info_quota = result?.remaining ?? 0;
        void sendTelegramMessage(userId,
          "⚠️ <b>Limit kamaytirildi!</b>\n\nSizning to'liq malumot tekshirish limitingiz <b>" + absAmount + " ta</b> ga kamaytirildi.\n📦 Qoldiq: <b>" + updates.full_info_quota + "</b> ta.").catch(function() {});
      }
      await logAdminQuotaEvent(userId, "full_info", fullInfoAmount, updates.full_info_quota);
    } catch (e) {
      console.error("[UPDATE_FULLINFO_QUOTA]", e.message);
      return json(res, 500, { ok: false, error: "fullinfo_quota_update_failed", detail: e.message });
    }
  }

  // Reset pw quota: add (positive) or reduce (negative) quota
  if (resetPwAmount !== undefined && !isNaN(resetPwAmount) && resetPwAmount !== 0) {
    try {
      if (resetPwAmount > 0) {
        const result = await supabaseRpc("add_reset_pw_quota", {
          p_user_id: toPgBigint(userId),
          p_amount: resetPwAmount,
        });
        updates.reset_pw_quota = result?.remaining || 0;
        void sendTelegramMessage(userId,
          "🎉 <b>Tabriklayman!</b>\n\nSizga <b>" + resetPwAmount + " ta</b> parolni tiklash uchun paket berildi.\n📦 Sizda jami <b>" + updates.reset_pw_quota + "</b> ta imkoniyat mavjud.").catch(function() {});
      } else {
        const absAmount = Math.abs(resetPwAmount);
        const result = await supabaseRpc("consume_reset_pw_quota", {
          p_user_id: toPgBigint(userId),
          p_action: "consume",
          p_amount: absAmount,
        });
        updates.reset_pw_quota = result?.remaining ?? 0;
        void sendTelegramMessage(userId,
          "⚠️ <b>Limit kamaytirildi!</b>\n\nSizning parolni tiklash limitingiz <b>" + absAmount + " ta</b> ga kamaytirildi.\n📦 Qoldiq: <b>" + updates.reset_pw_quota + "</b> ta.").catch(function() {});
      }
      await logAdminQuotaEvent(userId, "reset_pw", resetPwAmount, updates.reset_pw_quota);
    } catch (e) {
      console.error("[UPDATE_RESETPW_QUOTA]", e.message);
      return json(res, 500, { ok: false, error: "resetpw_quota_update_failed", detail: e.message });
    }
  }

  return json(res, 200, { ok: true, data: updates });
}

// Shaxsiy kabinetdagi limitlar tarixi uchun (018 migratsiyasi). Xato — e'tiborsiz.
async function logAdminQuotaEvent(userId, kind, delta, remaining) {
  try {
    await quotaLog.logQuotaEvent((reqPath, options) => supabaseRequest(reqPath, options), {
      userId,
      kind,
      delta,
      source: "admin",
      remaining: typeof remaining === "number" ? remaining : null,
    });
  } catch (e) {
    console.error("[QUOTA_EVENT_LOG]", e.message);
  }
}

async function sendTelegramMessage(chatId, text) {
  if (!TELEGRAM_BOT_TOKEN) return;
  const enriched = enrichPremiumEmojis(text);
  try {
    await fetchWithTimeout(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: enriched,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
        timeoutMs: 5000,
      }
    );
  } catch (e) {
    console.error("[TELEGRAM_NOTIFY_ERROR]", e.message);
  }
}

async function handleGetSettings(req, res) {
  if (!(await requireAuth(req, res))) return;

  const settings = { defaultFullinfoQuota: DEFAULT_FULLINFO_QUOTA, defaultResetPwQuota: DEFAULT_RESETPW_QUOTA };

  try {
    const rows = await supabaseRequest("/admin_settings?key=eq.miniapp_settings&select=value&limit=1");
    if (Array.isArray(rows) && rows.length > 0 && rows[0]?.value) {
      Object.assign(settings, rows[0].value);
    }
  } catch (e) {
    console.error("[GET_SETTINGS]", e.message);
  }

  return json(res, 200, { ok: true, data: settings });
}

async function handleUpdateSettings(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const defaultFullinfoQuota = parseInt(body.defaultFullinfoQuota, 10);
  const defaultResetPwQuota = parseInt(body.defaultResetPwQuota, 10);

  const settings = {};
  if (!isNaN(defaultFullinfoQuota) && defaultFullinfoQuota >= 0) settings.defaultFullinfoQuota = defaultFullinfoQuota;
  if (!isNaN(defaultResetPwQuota) && defaultResetPwQuota >= 0) settings.defaultResetPwQuota = defaultResetPwQuota;

  try {
    await supabaseRequest("/admin_settings?on_conflict=key", {
      method: "POST",
      prefer: "resolution=merge-duplicates",
      body: { key: "miniapp_settings", value: settings },
    });
    return json(res, 200, { ok: true, data: settings });
  } catch (e) {
    console.error("[UPDATE_SETTINGS]", e.message);
    return json(res, 500, { ok: false, error: "settings_update_failed" });
  }
}

async function handleGetAdmins(req, res) {
  if (!(await requireAuth(req, res))) return;

  try {
    const rows = await supabaseRequest("/admin_settings?key=eq.admin_ids&select=value&limit=1");
    const ids = (Array.isArray(rows) && rows.length > 0 && rows[0]?.value?.ids) ? rows[0].value.ids : ADMIN_IDS;
    return json(res, 200, { ok: true, data: { adminIds: ids } });
  } catch {
    return json(res, 200, { ok: true, data: { adminIds: ADMIN_IDS } });
  }
}

// ---------------------------------------------------------------------------
// Shaxsiy kabinet → Sozlamalar → "Guruhlarimiz" (api/_cabinet-groups.js)
// ---------------------------------------------------------------------------
const CABINET_GROUP_ERROR_TEXTS = {
  groups_limit: `Ko'pi bilan ${cabinetGroups.CABINET_GROUPS_MAX} ta guruh bo'ladi`,
  group_name_invalid: "Guruh nomini kiriting (40 belgigacha)",
  group_link_invalid: "Havola https://... yoki @username ko'rinishida bo'lsin",
};

function getCabinetGroupsStore() {
  return cabinetGroups.createCabinetGroupsStore((reqPath, options) => supabaseRequest(reqPath, options));
}

async function handleCabinetGroupsList(req, res) {
  if (!(await requireAuth(req, res))) return;
  try {
    return json(res, 200, { ok: true, data: { items: await getCabinetGroupsStore().list(), max: cabinetGroups.CABINET_GROUPS_MAX } });
  } catch (e) {
    console.error("[CABINET_GROUPS_LIST]", e.message);
    return json(res, 500, { ok: false, error: "server_error", message: "Yuklab bo'lmadi" });
  }
}

async function handleCabinetGroupsSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getCabinetGroupsStore().save(body.items);
    if (!result.ok) {
      return json(res, 400, { ok: false, error: result.error, index: result.index ?? null, message: CABINET_GROUP_ERROR_TEXTS[result.error] || "Xatolik" });
    }
    return json(res, 200, { ok: true, data: { items: result.items } });
  } catch (e) {
    console.error("[CABINET_GROUPS_SAVE]", e.message);
    return json(res, 500, { ok: false, error: "server_error", message: "Saqlab bo'lmadi" });
  }
}

async function handleUpdateAdmins(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const ids = Array.isArray(body.adminIds) ? body.adminIds.map(String).filter(Boolean) : [];
  try {
    await supabaseRequest("/admin_settings?on_conflict=key", {
      method: "POST",
      prefer: "resolution=merge-duplicates",
      body: { key: "admin_ids", value: { ids } },
    });
    return json(res, 200, { ok: true, data: { adminIds: ids } });
  } catch (e) {
    return json(res, 500, { ok: false, error: "admins_update_failed" });
  }
}

async function handleGetActiveUsers(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const period = String(body.period || "today").trim();
  const limit = Math.min(Math.max(parseInt(body.limit, 10) || 10, 1), 50);

  try {
    const dateFilter = buildActiveUsersDateFilter(period);
    const params = `select=user_id&action=not.is.null${dateFilter}&limit=5000`;
    const events = await supabaseRequest(`/bot_usage_events?${params}`);
    const eventsArr = Array.isArray(events) ? events : [];

    // Count by user_id
    const userCounts = {};
    eventsArr.forEach(function (e) {
      const uid = String(e.user_id);
      userCounts[uid] = (userCounts[uid] || 0) + 1;
    });

    // Sort and take top N
    const sorted = Object.entries(userCounts)
      .sort(function (a, b) { return b[1] - a[1]; })
      .slice(0, limit);

    if (sorted.length === 0) {
      return json(res, 200, { ok: true, data: { users: [], period } });
    }

    // Fetch user details
    const userIds = sorted.map(function (s) { return s[0]; });
    const userParams = `select=user_id,username,first_name,last_name,updates_count&or=(user_id.in.(${userIds.map(encodeURIComponent).join(',')}))`;
    const usersData = await supabaseRequest(`/bot_users?${userParams}`);
    const usersMap = {};
    if (Array.isArray(usersData)) {
      usersData.forEach(function (u) { usersMap[String(u.user_id)] = u; });
    }

    const result = sorted.map(function (entry, index) {
      const uid = entry[0];
      const count = entry[1];
      const u = usersMap[uid] || {};
      return {
        rank: index + 1,
        user_id: uid,
        username: u.username || null,
        first_name: u.first_name || null,
        last_name: u.last_name || null,
        action_count: count,
        total_updates: u.updates_count || 0,
      };
    });

    return json(res, 200, { ok: true, data: { users: result, period } });
  } catch (e) {
    console.error("[GET_ACTIVE_USERS]", e.message);
    return json(res, 200, { ok: true, data: { users: [], period } });
  }
}

function buildActiveUsersDateFilter(period) {
  if (period === "today") {
    const bounds = getTashkentDayBounds();
    return `&created_at=gte.${bounds.startIso}&created_at=lt.${bounds.endIso}`;
  }

  if (period === "week") {
    // Current week: Monday 00:00 Tashkent to now
    const tashkentNow = new Date(Date.now() + 5 * 60 * 60 * 1000);
    const dayOfWeek = tashkentNow.getUTCDay();
    const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const mondayMs = Date.UTC(
      tashkentNow.getUTCFullYear(),
      tashkentNow.getUTCMonth(),
      tashkentNow.getUTCDate() - mondayOffset
    ) - 5 * 60 * 60 * 1000;
    return `&created_at=gte.${new Date(mondayMs).toISOString()}`;
  }

  // period === 'all' → no date filter
  return "";
}

async function handleGetUserActions(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const userId = String(body.user_id || "").trim();
  const period = String(body.period || "today").trim();

  if (!/^-?\d{1,19}$/.test(userId)) {
    return json(res, 200, { ok: true, data: { user_id: userId, actions: [], total: 0, period } });
  }

  try {
    const dateFilter = buildActiveUsersDateFilter(period);
    const params = `user_id=eq.${userId}&action=not.is.null${dateFilter}&select=action&limit=5000`;
    const events = await supabaseRequest(`/bot_usage_events?${params}`);
    const eventsArr = Array.isArray(events) ? events : [];

    const counts = {};
    eventsArr.forEach(function (e) {
      const action = e.action || "unknown";
      counts[action] = (counts[action] || 0) + 1;
    });

    const actions = Object.entries(counts)
      .map(function (entry) {
        return { action: entry[0], count: entry[1] };
      })
      .sort(function (a, b) {
        return b.count - a.count;
      });

    return json(res, 200, { ok: true, data: { user_id: userId, actions, total: eventsArr.length, period } });
  } catch (e) {
    console.error("[GET_USER_ACTIONS]", e.message);
    return json(res, 200, { ok: true, data: { user_id: userId, actions: [], total: 0, period } });
  }
}

async function handleCheckApiStatus(req, res) {
  if (!(await requireAuth(req, res))) return;

  const status = { supabase: false, telegram: false, fullInfoApi: false };

  // Check Supabase
  try {
    await supabaseRequest("/bot_users?select=user_id&limit=1");
    status.supabase = true;
  } catch (e) {
    status.supabaseError = String(e.message || "").slice(0, 100);
  }

  // Check Telegram Bot API
  if (TELEGRAM_BOT_TOKEN) {
    try {
      const resp = await fetchWithTimeout(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getMe`, { timeoutMs: 5000 });
      const data = await resp.json();
      status.telegram = data.ok === true;
      if (data.ok && data.result) {
        status.botUsername = data.result.username;
        status.botName = data.result.first_name;
      }
    } catch (e) {
      status.telegramError = String(e.message || "").slice(0, 100);
    }
  }

  // Check Full Info API
  const fullInfoApiUrl = process.env.FULL_INFO_API || "https://api.jebray.com";
  try {
    const resp = await fetchWithTimeout(`${fullInfoApiUrl}/health`, { timeoutMs: 5000 });
    status.fullInfoApi = resp.ok;
    status.fullInfoApiUrl = fullInfoApiUrl;
  } catch (e) {
    status.fullInfoApiUrl = fullInfoApiUrl;
    status.fullInfoApiError = String(e.message || "").slice(0, 100);
  }

  return json(res, 200, { ok: true, data: status });
}

// ---------------------------------------------------------------------------
// Mandatory Group Settings
// ---------------------------------------------------------------------------

async function getMandatoryChannelFromSupabase() {
  try {
    const data = await supabaseRequest(`/bot_settings?key=eq.${encodeURIComponent(MANDATORY_CHANNEL_KEY)}&select=value`);
    if (Array.isArray(data) && data.length > 0 && data[0]?.value) {
      return data[0].value;
    }
  } catch (e) {
    console.error("[GET_MANDATORY]", e.message);
  }
  return null;
}

async function setMandatoryChannelInSupabase(value) {
  if (value) {
    await supabaseRequest(`/bot_settings?on_conflict=key`, {
      method: "POST",
      prefer: "resolution=merge-duplicates",
      body: { key: MANDATORY_CHANNEL_KEY, value },
    });
  } else {
    await supabaseRequest(`/bot_settings?key=eq.${encodeURIComponent(MANDATORY_CHANNEL_KEY)}`, {
      method: "DELETE" });
  }
}

async function checkBotAdminInChat(chatId) {
  if (!TELEGRAM_BOT_TOKEN) return false;
  try {
    const botInfo = await fetchWithTimeout(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getMe`, { timeoutMs: 5000 });
    const botData = await botInfo.json();
    if (!botData.ok || !botData.result) return false;
    const botId = botData.result.id;

    const resp = await fetchWithTimeout(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getChatMember`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, user_id: botId }),
        timeoutMs: 8000,
      }
    );
    const data = await resp.json();
    if (!data.ok || !data.result) return false;
    const status = data.result.status;
    return status === "administrator" || status === "creator";
  } catch (e) {
    console.error("[CHECK_BOT_ADMIN]", e.message);
    return false;
  }
}

async function handleGetMandatory(req, res) {
  if (!(await requireAuth(req, res))) return;

  const [channel, toggles] = await Promise.all([
    getMandatoryChannelFromSupabase(),
    serviceToggles.loadServiceToggles(supabaseRequest, SERVICE_TOGGLES_KEY),
  ]);
  const enabled = !!channel && toggles.mandatory;
  let group = null;

  if (channel) {
    let isAdmin = true;
    let chatType = channel.chatType || null;
    if (channel.id) {
      isAdmin = await checkBotAdminInChat(channel.id);
      // Agar chatType saqlanmagan bo'lsa, Telegram dan olamiz
      if (!chatType && TELEGRAM_BOT_TOKEN) {
        try {
          const resp = await fetchWithTimeout(
            `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getChat`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ chat_id: channel.id }),
              timeoutMs: 5000,
            }
          );
          const data = await resp.json();
          if (data.ok && data.result) {
            chatType = data.result.type || null;
            // chatType ni keyingi safar uchun saqlab qo'yamiz
            if (chatType) {
              channel.chatType = chatType;
              await setMandatoryChannelInSupabase(channel).catch(() => {});
            }
          }
        } catch (e) {
          // ignore
        }
      }
    }
    group = {
      id: channel.id,
      title: channel.title || "Noma'lum",
      username: channel.username || null,
      invite_link: channel.invite_link || null,
      chatType: chatType || "group",
      isAdmin,
    };
  }

  return json(res, 200, { ok: true, data: { enabled, group } });
}

async function handleSetMandatory(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const chatIdRaw = String(body.chat_id || "").trim();
  if (!chatIdRaw) {
    return json(res, 400, { ok: false, error: "chat_id kiritilmagan" });
  }
  if (!TELEGRAM_BOT_TOKEN) {
    return json(res, 500, { ok: false, error: "TELEGRAM_BOT_TOKEN sozlanmagan" });
  }

  try {
    const resp = await fetchWithTimeout(
      `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/getChat`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatIdRaw }),
        timeoutMs: 8000,
      }
    );
    const data = await resp.json();
    if (!data.ok || !data.result) {
      const errDesc = data.description || "";
      if (/not found|chat not found/i.test(errDesc)) {
        return json(res, 404, { ok: false, error: "not found" });
      }
      if (/forbidden|not a member|bot is not a member/i.test(errDesc)) {
        return json(res, 403, { ok: false, error: "Bot bu guruh/kanalda emas. Avval botni qo'shing." });
      }
      return json(res, 404, { ok: false, error: "Guruh topilmadi yoki bot u yerda emas" });
    }
    const chat = data.result;
    const inviteLink = chat.invite_link || (chat.username ? `https://t.me/${chat.username}` : null);
    const chatType = chat.type || "group";

    const isAdmin = await checkBotAdminInChat(chat.id);

    const channelData = {
      id: chat.id,
      title: chat.title,
      invite_link: inviteLink,
      username: chat.username || null,
    };

    await setMandatoryChannelInSupabase(channelData);
    await enableMandatoryToggle();

    return json(res, 200, {
      ok: true,
      data: {
        enabled: true,
        group: {
          id: chat.id,
          title: chat.title,
          username: chat.username || null,
          invite_link: inviteLink,
          chatType,
          isAdmin,
        },
      },
    });
  } catch (e) {
    console.error("[SET_MANDATORY]", e.message);
    return json(res, 500, { ok: false, error: e.message || "Guruh o'rnatishda xatolik" });
  }
}

// Funksiyalar bo'limida o'chirib qo'yilgan bo'lsa — bu yerda yoqish uni ham yoqadi.
async function enableMandatoryToggle() {
  const toggles = await serviceToggles.loadServiceToggles(supabaseRequest, SERVICE_TOGGLES_KEY);
  if (!toggles.mandatory) await serviceToggles.saveServiceToggle(supabaseRequest, SERVICE_TOGGLES_KEY, "mandatory", true);
}

async function handleUpdateMandatory(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  const enabled = body.enabled === true || body.enabled === "true";

  if (!enabled) {
    try {
      await setMandatoryChannelInSupabase(null);
      return json(res, 200, { ok: true, data: { enabled: false, group: null } });
    } catch (e) {
      console.error("[UPDATE_MANDATORY]", e.message);
      return json(res, 500, { ok: false, error: "O'chirishda xatolik" });
    }
  }

  // Enabled = true — mavjud guruhni saqlab qo'yamiz
  await enableMandatoryToggle();
  const channel = await getMandatoryChannelFromSupabase();
  return json(res, 200, { ok: true, data: { enabled: true, group: channel || null } });
}

// ---------------------------------------------------------------------------
// Do'kon → Firstmail (bot_settings: shop_fm:<id>)
// ---------------------------------------------------------------------------
const SHOP_ERROR_TEXTS = {
  email_required: "Email kiritilmagan",
  email_invalid: "Email noto'g'ri formatda",
  email_exists: "Bu email allaqachon qo'shilgan",
  not_found: "Pochta topilmadi",
  bulk_empty: "Hech bir to'g'ri qator topilmadi",
};

function shopErrorResponse(res, error, status = 400) {
  return json(res, status, { ok: false, error, message: SHOP_ERROR_TEXTS[error] || error });
}

function getShopStore() {
  return shop.createFirstmailStore((reqPath, options) => supabaseRequest(reqPath, options));
}

const SHOP_FM_LIST_MAX_LIMIT = 500;

async function handleShopFmList(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const items = await getShopStore().list();
    const status = [shop.SHOP_FM_STATUS_AVAILABLE, shop.SHOP_FM_STATUS_SOLD].includes(body.status) ? body.status : "";
    const filtered = shop.filterFirstmails(status ? items.filter((item) => item.status === status) : items, body.query);
    const summary = shop.summarizeFirstmails(items);

    // limit berilmasa — eski xatti-harakat (hammasi); admin panel 30 tadan so'raydi.
    const hasLimit = body.limit !== undefined && body.limit !== null;
    const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
    const limit = hasLimit ? Math.min(SHOP_FM_LIST_MAX_LIMIT, Math.max(0, Math.floor(Number(body.limit) || 0))) : filtered.length;
    const page = filtered.slice(offset, offset + limit);

    return json(res, 200, {
      ok: true,
      data: {
        items: page,
        total: filtered.length,
        has_more: offset + page.length < filtered.length,
        counts: summary.counts,
        sums: summary.sums,
      },
    });
  } catch (e) {
    console.error("[SHOP_FM_LIST]", e.message);
    return json(res, 500, { ok: false, error: "shop_list_failed", message: "Ro'yxatni yuklab bo'lmadi" });
  }
}

async function handleShopFmCreate(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const store = getShopStore();

    if (typeof body.bulk === "string" && body.bulk.trim()) {
      const parsed = shop.parseBulkFirstmails(body.bulk);

      if (!parsed.items.length) {
        return shopErrorResponse(res, "bulk_empty");
      }

      const result = await store.createMany(parsed.items, { price: body.price, note: body.note });
      return json(res, 200, {
        ok: true,
        data: {
          created: result.created.length,
          skipped: result.skipped.length + parsed.invalid.length,
          items: result.created,
        },
      });
    }

    const result = await store.create({
      email: body.email,
      password: body.password,
      price: body.price,
      note: body.note,
    });

    if (!result.ok) {
      return shopErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true, data: { created: 1, skipped: 0, items: [result.item] } });
  } catch (e) {
    console.error("[SHOP_FM_CREATE]", e.message);
    return json(res, 500, { ok: false, error: "shop_create_failed", message: "Saqlashda xatolik" });
  }
}

async function handleShopFmUpdate(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const patch = {};
    ["email", "password", "price", "note"].forEach((field) => {
      if (body[field] !== undefined) patch[field] = body[field];
    });

    const result = await getShopStore().update(String(body.id || ""), patch);

    if (!result.ok) {
      return shopErrorResponse(res, result.error, result.error === "not_found" ? 404 : 400);
    }

    return json(res, 200, { ok: true, data: { item: result.item } });
  } catch (e) {
    console.error("[SHOP_FM_UPDATE]", e.message);
    return json(res, 500, { ok: false, error: "shop_update_failed", message: "Saqlashda xatolik" });
  }
}

async function handleShopFmSetSold(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const sold = !(body.sold === false || body.sold === "false");
    const result = await getShopStore().setSold(String(body.id || ""), sold);

    if (!result.ok) {
      return shopErrorResponse(res, result.error, 404);
    }

    return json(res, 200, { ok: true, data: { item: result.item } });
  } catch (e) {
    console.error("[SHOP_FM_SET_SOLD]", e.message);
    return json(res, 500, { ok: false, error: "shop_update_failed", message: "Saqlashda xatolik" });
  }
}

async function handleShopFmDelete(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getShopStore().remove(String(body.id || ""));

    if (!result.ok) {
      return shopErrorResponse(res, result.error, 404);
    }

    return json(res, 200, { ok: true });
  } catch (e) {
    console.error("[SHOP_FM_DELETE]", e.message);
    return json(res, 500, { ok: false, error: "shop_delete_failed", message: "O'chirishda xatolik" });
  }
}

// ---------------------------------------------------------------------------
// 💰 Balans va to'lovlar (supabase/020_wallet.sql, api/_wallet.js)
//
// Admin panel → Feat (to'lovlar markazi): provayder (Hamyon/ElderPay/qo'lda)
// va uning shop_id/shop_key sozlamasi, ulanishni tekshirish, holat va
// xatolar jurnali, statistika va kartalar bo'yicha tushumlar; karta
// rekvizitlari, kutilayotgan to'ldirishlarni qo'lda tasdiqlash (provayder
// ishlamay qolsa — zaxira), buyurtma pulini qaytarish va foydalanuvchi
// balansini tuzatish. Har bir pul harakati foydalanuvchiga bot orqali xabar qilinadi.
// ---------------------------------------------------------------------------
function getWallet() {
  return walletLib.createWallet((reqPath, options) => supabaseRequest(reqPath, options));
}

const WALLET_ERROR_TEXTS = {
  card_invalid: "Karta raqami 16 ta raqamdan iborat bo'lishi kerak",
  min_invalid: "Eng kam summa noto'g'ri",
  max_invalid: "Eng ko'p summa eng kamidan kichik bo'lmasin",
  device_logout_price_invalid: "Qurilmalardan chiqish narxi 1 dan 1 000 000 000 so'mgacha bo'lishi kerak",
  change_email_price_invalid: "Email almashtirish narxi 1 dan 1 000 000 000 so'mgacha bo'lishi kerak",
  unbind_price_invalid: "Platformani uzish narxi 1 dan 1 000 000 000 so'mgacha bo'lishi kerak",
  invalid_amount: "Summa noto'g'ri",
  insufficient_funds: "Balansda buncha mablag' yo'q",
  not_found: "Topilmadi",
  not_paid: "Bu buyurtma balansdan to'lanmagan — qaytaradigan pul yo'q",
  not_matched: "To'ldirish so'rovi topilmadi",
  invalid_user: "Foydalanuvchi ID noto'g'ri",
  provider_invalid: "Provayderni tanlang",
  shop_id_invalid: "shop_id noto'g'ri (faqat harf, raqam, - va _)",
  shop_key_invalid: "shop_key noto'g'ri (4–128 belgi, bo'shliqsiz)",
};

const PROVIDER_TEST_TEXTS = {
  auth: "Kalitlar noto'g'ri — shop_id yoki shop_key'ni tekshiring",
  not_configured: "shop_id va shop_key kiritilmagan",
  manual_mode: "Qo'lda rejimda tekshiradigan provayder yo'q",
  timeout: "Provayder javob bermadi (timeout)",
  unavailable: "Provayder bilan bog'lanib bo'lmadi",
  invalid: "Provayder so'rovni qabul qilmadi",
};

// Hamyon @HamyonAPIBot → do'kon sozlamalariga qo'yiladigan manzil.
function hamyonCallbackUrl(req) {
  const host = String(req.headers?.["x-forwarded-host"] || req.headers?.host || "").split(",")[0].trim();
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return null;
  const proto = /^(localhost|127\.)/.test(host) ? "http" : "https";
  return `${proto}://${host}/api/account?hook=hamyon`;
}

async function walletMonitor(req, wallet) {
  const client = await wallet.getPayClient();
  const [settings, health, stats, journal] = await Promise.all([
    wallet.getProviderSettings(),
    wallet.events.health(client.provider === "manual" ? null : client.provider),
    wallet.getStats(),
    wallet.events.list({ limit: 40 }),
  ]);
  // Eski yozuvlar vaqti-vaqti bilan tozalanadi (30 kun).
  if (Math.random() < 0.05) wallet.events.prune();
  return {
    provider: { ...settings, active: client.provider, enabled: client.enabled, callbackUrl: hamyonCallbackUrl(req) },
    health,
    stats,
    events: journal.events,
    eventsAvailable: journal.available,
  };
}

function walletError(res, error, status = 400) {
  return json(res, status, { ok: false, error, message: WALLET_ERROR_TEXTS[error] || error });
}

function walletFailure(res, label, e) {
  console.error(`[WALLET_${label}]`, e.message);
  const missing = /wallet_|shop_orders|42P01|PGRST20/.test(String(e.message));
  return json(res, missing ? 503 : 500, {
    ok: false,
    error: missing ? "wallet_unavailable" : "server_error",
    message: missing ? "Balans jadvali topilmadi — supabase/020_wallet.sql migratsiyasini qo'llang" : "Xatolik",
  });
}

function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatSomText(value) {
  return `${String(Math.round(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} so'm`;
}

async function notifyWalletUser(userId, text) {
  if (!TELEGRAM_BOT_TOKEN || !/^\d{1,20}$/.test(String(userId))) return;
  try {
    await fetchWithTimeout(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: String(userId), text: enrichPremiumEmojis(text), parse_mode: "HTML" }),
    });
  } catch (e) {
    console.error("[WALLET_NOTIFY]", e.message);
  }
}

async function notifyReferralReward(result) {
  const reward = referral.referralRewardOf(result);
  if (!reward) return;
  await notifyWalletUser(reward.userId, buildReferralRewardText(reward));
  await createShopNotifier({ botToken: TELEGRAM_BOT_TOKEN, requestFn: supabaseRequest }).notifyMainGroupReferral(reward, result);
}

// Asosiy guruhga "X balansini N so'mga to'ldirdi" (best effort).
async function notifyMainGroupTopup(userId, amount) {
  if (!TELEGRAM_BOT_TOKEN || !/^\d{1,20}$/.test(String(userId))) return;
  try {
    const rows = await supabaseRequest(`/bot_users?user_id=eq.${encodeURIComponent(String(userId))}&select=username,first_name&limit=1`).catch(() => null);
    const row = Array.isArray(rows) && rows[0] ? rows[0] : {};
    const notifier = createShopNotifier({ botToken: TELEGRAM_BOT_TOKEN, requestFn: (path, options) => supabaseRequest(path, options) });
    const who = { id: userId, username: row.username, first_name: row.first_name };
    await notifier.notifyMainGroup(buildMainGroupTopupText(who, amount), userId);
  } catch (e) {
    console.error("[WALLET_NOTIFY_MAIN_GROUP_TOPUP]", e.message);
  }
}

async function handleWalletOverview(req, res) {
  if (!(await requireAuth(req, res))) return;

  try {
    const wallet = getWallet();
    // To'lanib, foydalanuvchi tekshirmay qolgan buyurtmalar shu yerda yoziladi.
    const synced = await wallet.syncRecentTopups({ limit: 20 }).catch((e) => {
      console.error("[WALLET_SYNC]", e.message);
      return [];
    });
    for (const item of synced) {
      await notifyWalletUser(item.user_id, buildTopupCreditedText(item.amount, item.balance, topupBonusOf(item)));
      await notifyMainGroupTopup(item.user_id, item.amount);
      await notifyReferralReward(item);
    }
    const [config, pending, recent, orders] = await Promise.all([
      wallet.getConfig(),
      wallet.listTopups({ status: "pending", limit: 50 }),
      wallet.listTopups({ limit: 30 }),
      shopOrders.listShopOrders((reqPath, options) => supabaseRequest(reqPath, options), { limit: 40 }),
    ]);
    const monitor = await walletMonitor(req, wallet);
    return json(res, 200, {
      ok: true,
      data: {
        config,
        auto: config.auto,
        provider: config.provider,
        synced: synced.length,
        pending,
        topups: recent,
        orders: orders.filter((o) => o.paid_amount > 0),
        ...monitor,
      },
    });
  } catch (e) {
    return walletFailure(res, "OVERVIEW", e);
  }
}

// Do'kon → Qurilmalardan chiqish: narx (wallet_config.deviceLogoutPrice) va
// qisqa statistika (ledger: kind=admin, note "Device logout[ refund]…").
// Pullik Jebray xizmatlari: narx (wallet_config) va ledger statistikasi
// (kind=admin, note "Device logout…" / "Change email…" / "Unbind…").
const RESELLER_ADMIN_SERVICES = {
  device_logout: { flag: "JEBRAY_DEVICE_LOGOUT_ENABLED", priceKey: "deviceLogoutPrice", note: "Device logout", error: "device_logout_price_invalid" },
  change_email: { flag: "JEBRAY_CHANGE_EMAIL_ENABLED", priceKey: "changeEmailPrice", note: "Change email", error: "change_email_price_invalid" },
  unbind: { flag: "JEBRAY_UNBIND_ENABLED", priceKey: "unbindPrice", note: "Unbind", error: "unbind_price_invalid" },
};

function resellerService(body) {
  const name = String(body?.service || "device_logout");
  return RESELLER_ADMIN_SERVICES[name] ? { name, ...RESELLER_ADMIN_SERVICES[name] } : null;
}

// enabled — foydalanuvchilar uchun haqiqatda ishlaydimi (env flag + kalit +
// admin o'chirgichi); toggleOn — admin paneldagi o'chirgich holati.
function resellerServiceState(svc, toggles) {
  const flagOn = process.env[svc.flag] === "true";
  const keySet = Boolean(String(process.env.JEBRAY_RESELLER_API_KEY || "").trim());
  const toggleOn = serviceToggles.normalizeServiceToggles(toggles)[svc.name] !== false;
  return { enabled: flagOn && keySet && toggleOn, flagOn, keySet, toggleOn, flag: svc.flag };
}

async function resellerServiceStats(svc) {
  const params = new URLSearchParams({
    kind: "eq.admin",
    note: `like.${svc.note}*`,
    select: "delta,note,created_at",
    order: "id.desc",
    limit: "2000",
  });
  const rows = await supabaseRequest(`/wallet_transactions?${params.toString()}`).catch(() => null);
  if (!Array.isArray(rows)) return null;
  const startOfDay = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tashkent" }) + "T00:00:00+05:00").getTime();
  const refundRe = new RegExp(`^${svc.note} refund`);
  const stats = { total: 0, sum: 0, today: 0, todaySum: 0, refunds: 0, lastAt: null };
  for (const row of rows) {
    const delta = Number(row.delta) || 0;
    const refund = refundRe.test(row.note || "");
    const sign = refund ? -1 : 1;
    if (refund) stats.refunds += 1;
    stats.total += sign;
    stats.sum += -delta;
    if (Date.parse(row.created_at) >= startOfDay) {
      stats.today += sign;
      stats.todaySum += -delta;
    }
    if (!refund && !stats.lastAt) stats.lastAt = row.created_at;
  }
  return stats;
}

async function handleShopDeviceLogoutGet(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const svc = resellerService(body);
  if (!svc) return walletError(res, "not_found");
  try {
    const [config, stats, toggles] = await Promise.all([
      getWallet().getConfig(),
      resellerServiceStats(svc),
      serviceToggles.loadServiceToggles(supabaseRequest, SERVICE_TOGGLES_KEY),
    ]);
    return json(res, 200, { ok: true, data: { service: svc.name, price: config[svc.priceKey], state: resellerServiceState(svc, toggles), stats } });
  } catch (e) {
    return walletFailure(res, "DL_GET", e);
  }
}

// Tarix (034_reseller_service_events): eng yangisi birinchi, 30 tadan;
// "before" — oldingi sahifaning eng kichik id'si (keyingi sahifa uchun).
const SHOP_DL_HISTORY_PAGE = 30;
const SHOP_DL_HISTORY_FIELDS = "id,service,step,status,reason,http_status,provider_status,provider_message,user_id,username,first_name,email,new_email,amount,created_at";

async function handleShopDeviceLogoutHistory(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const svc = resellerService(body);
  if (!svc) return walletError(res, "not_found");
  const before = /^\d{1,18}$/.test(String(body.before ?? "")) ? String(body.before) : null;
  const status = body.status === "success" || body.status === "error" ? body.status : null;
  const params = new URLSearchParams({
    // platform — 035 migratsiyasi; qolgan xizmatlar usiz ham ishlayveradi.
    select: svc.name === "unbind" ? `${SHOP_DL_HISTORY_FIELDS},platform` : SHOP_DL_HISTORY_FIELDS,
    service: `eq.${svc.name}`,
    order: "id.desc",
    limit: String(SHOP_DL_HISTORY_PAGE + 1),
  });
  if (before) params.append("id", `lt.${before}`);
  if (status) params.append("status", `eq.${status}`);
  try {
    const rows = await supabaseRequest(`/reseller_service_events?${params}`);
    const list = Array.isArray(rows) ? rows : [];
    const items = list.slice(0, SHOP_DL_HISTORY_PAGE);
    return json(res, 200, { ok: true, data: { items, hasMore: list.length > SHOP_DL_HISTORY_PAGE } });
  } catch (e) {
    return walletFailure(res, "DL_HISTORY", e);
  }
}

async function handleShopDeviceLogoutSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const svc = resellerService(body);
  if (!svc) return walletError(res, "not_found");
  const raw = String(body.price ?? "").replace(/\s+/g, "");
  if (!/^\d{1,10}$/.test(raw) || Number(raw) < 1 || Number(raw) > 1000000000) {
    return walletError(res, svc.error);
  }
  try {
    const wallet = getWallet();
    // Faqat narx o'zgaradi — karta, limitlar va boshqa sozlamalar saqlanib qoladi.
    const current = await wallet.getConfig();
    const result = await wallet.saveConfig({ ...current, [svc.priceKey]: raw });
    if (!result.ok) return walletError(res, result.error);
    return json(res, 200, { ok: true, data: { service: svc.name, price: result.config[svc.priceKey] } });
  } catch (e) {
    return walletFailure(res, "DL_SAVE", e);
  }
}

// Do'kon → xizmatni vaqtincha o'chirish/yoqish (faqat shu bot uchun).
// O'chiq bo'lsa bot buyrug'i/tugmasi "vaqtincha mavjud emas" deydi, Mini App
// sahifalari va server action'lari ham ishlamaydi.
async function handleShopDeviceLogoutToggle(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const svc = resellerService(body);
  if (!svc) return walletError(res, "not_found");
  const raw = body.enabled;
  if (![true, false, "true", "false", 1, 0, "1", "0"].includes(raw)) return walletError(res, "invalid_request");
  const enabled = raw === true || raw === "true" || raw === 1 || raw === "1";
  try {
    const toggles = await serviceToggles.saveServiceToggle(supabaseRequest, SERVICE_TOGGLES_KEY, svc.name, enabled);
    return json(res, 200, { ok: true, data: { service: svc.name, state: resellerServiceState(svc, toggles) } });
  } catch (e) {
    return walletFailure(res, "DL_TOGGLE", e);
  }
}

// Sozlamalar → Funksiyalar: umumiy boshqaruv paneli (api/control.js) bilan
// bitta yozuv — birida o'zgargani ikkinchisida ham darhol ko'rinadi.
async function handleFeaturesGet(req, res) {
  if (!(await requireAuth(req, res))) return;
  try {
    const states = await featureControl.loadFeatureStates(supabaseRequest, SERVICE_TOGGLES_KEY);
    return json(res, 200, { ok: true, data: { groups: serviceToggles.FEATURE_GROUPS, features: serviceToggles.FEATURES, states } });
  } catch (e) {
    console.error("[FEATURES_GET]", e.message);
    return json(res, 503, { ok: false, error: "unavailable", message: "Holatni o'qib bo'lmadi" });
  }
}

async function handleFeatureToggle(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const feature = serviceToggles.getFeature(String(body.feature || ""));
  if (!feature || typeof body.enabled !== "boolean") return json(res, 400, { ok: false, error: "invalid_request" });
  try {
    await featureControl.setFeatureState(supabaseRequest, SERVICE_TOGGLES_KEY, feature.id, body.enabled);
    return json(res, 200, {
      ok: true,
      data: { feature: feature.id, title: feature.title, enabled: body.enabled, shared: Boolean(feature.shared), botLabel: `@${BOT_USERNAME}` },
    });
  } catch (e) {
    console.error("[FEATURE_TOGGLE]", e.message);
    return json(res, 500, { ok: false, error: "save_failed", message: "Saqlab bo'lmadi" });
  }
}

async function handleWalletConfigSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getWallet().saveConfig(body);
    if (!result.ok) return walletError(res, result.error);
    return json(res, 200, { ok: true, data: { config: result.config } });
  } catch (e) {
    return walletFailure(res, "CONFIG", e);
  }
}

async function handleWalletUser(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const userId = String(body.user_id || "").trim();
  if (!/^\d{1,20}$/.test(userId)) return walletError(res, "invalid_user");

  try {
    const wallet = getWallet();
    const [balance, transactions, orders, topups] = await Promise.all([
      wallet.getBalance(userId),
      wallet.listTransactions(userId, 50),
      shopOrders.listShopOrders((reqPath, options) => supabaseRequest(reqPath, options), { userId, limit: 50 }),
      wallet.listTopups({ userId, limit: 20 }),
    ]);
    return json(res, 200, { ok: true, data: { user_id: userId, balance, transactions, orders, topups } });
  } catch (e) {
    return walletFailure(res, "USER", e);
  }
}

async function handleWalletAdjust(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const userId = String(body.user_id || "").trim();
  const delta = Number(String(body.delta ?? "").replace(/\s+/g, ""));
  if (!/^\d{1,20}$/.test(userId)) return walletError(res, "invalid_user");
  if (!Number.isInteger(delta) || delta === 0) return walletError(res, "invalid_amount");

  try {
    const result = await getWallet().adminAdjust(userId, delta, body.note);
    if (!result || !result.ok) return walletError(res, result?.error || "invalid_amount");
    await notifyWalletUser(userId, [
      delta > 0 ? "💰 <b>Balansingizga mablag' qo'shildi</b>" : "💰 <b>Balansingizdan mablag' yechildi</b>",
      "",
      `${delta > 0 ? "➕" : "➖"} Summa: <b>${formatSomText(Math.abs(delta))}</b>`,
      body.note ? `📝 Izoh: ${escapeHtml(String(body.note).slice(0, 300))}` : "",
      `💳 Joriy balans: <b>${formatSomText(result.balance)}</b>`,
    ].filter(Boolean).join("\n"));
    // Guruhga xabar — admin amallari jurnali (#admin #balans), api/_admin-audit.js.
    return json(res, 200, { ok: true, data: { balance: result.balance } });
  } catch (e) {
    return walletFailure(res, "ADJUST", e);
  }
}

async function handleWalletRefund(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const orderId = String(body.order_id || "").trim();
  if (!/^\d{1,19}$/.test(orderId)) return walletError(res, "not_found");

  try {
    const result = await getWallet().refundOrder(orderId, body.reason, body.reverse === true || body.reverse === "true");
    if (!result || !result.ok) return walletError(res, result?.error || "not_found");
    if (result.status === "refunded") {
      await notifyWalletUser(result.user_id, [
        "↩️ <b>Xarid puli qaytarildi</b>",
        "",
        `🧾 Buyurtma: <code>#${escapeHtml(orderId)}</code>`,
        `➕ Summa: <b>${formatSomText(result.amount)}</b>`,
        body.reason ? `📝 Sabab: ${escapeHtml(String(body.reason).slice(0, 300))}` : "",
        `💳 Joriy balans: <b>${formatSomText(result.balance)}</b>`,
      ].filter(Boolean).join("\n"));
    }
    return json(res, 200, { ok: true, data: { status: result.status, balance: result.balance ?? null, user_id: result.user_id ? String(result.user_id) : null, amount: result.amount ?? null } });
  } catch (e) {
    return walletFailure(res, "REFUND", e);
  }
}

async function handleWalletProviderSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getWallet().saveProviderSettings(body);
    if (!result.ok) return walletError(res, result.error);
    return json(res, 200, { ok: true, data: { settings: result.settings } });
  } catch (e) {
    return walletFailure(res, "PROVIDER_SAVE", e);
  }
}

async function handleWalletProviderTest(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getWallet().testProvider(String(body.mode || ""));
    const message = result.ok
      ? "Ulanish ishlayapti"
      : result.shop
        ? `Kassa holati: ${result.shop.status || "noma'lum"}`
        : PROVIDER_TEST_TEXTS[result.error] || result.message || "Tekshirib bo'lmadi";
    return json(res, 200, { ok: true, data: { ...result, text: message, detail: result.ok ? null : result.message || null } });
  } catch (e) {
    return walletFailure(res, "PROVIDER_TEST", e);
  }
}

async function handleWalletEvents(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const level = ["info", "warn", "error", "problems"].includes(body.level) ? body.level : undefined;
    const journal = await getWallet().events.list({ level, kind: body.kind, limit: 100 });
    return json(res, 200, { ok: true, data: journal });
  } catch (e) {
    return walletFailure(res, "EVENTS", e);
  }
}

// Hamyon ishlamay qolsa yoki boshqa summa tushsa — admin chekka qarab qo'lda
// tasdiqlaydi. Summa sukut bo'yicha so'rovdagi aniq summa.
async function handleWalletTopupConfirm(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const topupId = String(body.id || "").trim();
  const amount = Number(String(body.amount ?? "").replace(/\s+/g, ""));
  if (!/^\d{1,19}$/.test(topupId)) return walletError(res, "not_matched");
  if (!Number.isInteger(amount) || amount <= 0) return walletError(res, "invalid_amount");

  try {
    const result = await getWallet().creditIncoming(
      { id: `manual-${topupId}`, amount, paid_at: new Date().toISOString() },
      { topupId, confirmedBy: "admin", provider: "manual" }
    );
    if (!result || !result.ok) return walletError(res, result?.error || "not_matched");
    if (result.status === "credited") {
      await notifyWalletUser(result.user_id, buildTopupCreditedText(result.amount, result.balance, topupBonusOf(result)));
      await notifyMainGroupTopup(result.user_id, result.amount);
      await notifyReferralReward(result);
    }
    return json(res, 200, { ok: true, data: { status: result.status, balance: result.balance ?? null, user_id: result.user_id ? String(result.user_id) : null, amount: result.amount ?? null } });
  } catch (e) {
    return walletFailure(res, "TOPUP_CONFIRM", e);
  }
}

// ---------------------------------------------------------------------------
// Do'kon → Limit narxlari (bot_settings: shop_lp:<id>) — shaxsiy kabinetdagi
// "$" tugmasi shu ro'yxatni ko'rsatadi.
// ---------------------------------------------------------------------------
const LIMIT_PRICE_ERROR_TEXTS = {
  kind_invalid: "Limit turini tanlang",
  amount_invalid: "Miqdor musbat butun son bo'lishi kerak",
  price_invalid: "Narx musbat butun son bo'lishi kerak (so'm)",
  item_exists: "Bu tur va miqdordagi paket allaqachon bor",
  item_not_found: "Paket topilmadi",
  item_limit: `Ko'pi bilan ${limitPrices.SHOP_LP_MAX_ITEMS} ta paket bo'ladi`,
};

function limitPriceErrorResponse(res, error) {
  const status = error === "item_not_found" ? 404 : 400;
  return json(res, status, { ok: false, error, message: LIMIT_PRICE_ERROR_TEXTS[error] || error });
}

function getLimitPriceStore() {
  return limitPrices.createLimitPriceStore((reqPath, options) => supabaseRequest(reqPath, options));
}

async function handleShopLpList(req, res) {
  if (!(await requireAuth(req, res))) return;

  try {
    return json(res, 200, { ok: true, data: { items: await getLimitPriceStore().list() } });
  } catch (e) {
    console.error("[SHOP_LP_LIST]", e.message);
    return json(res, 500, { ok: false, error: "shop_list_failed", message: "Ro'yxatni yuklab bo'lmadi" });
  }
}

async function handleShopLpSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getLimitPriceStore().save({
      id: body.id || "",
      kind: body.kind,
      amount: body.amount,
      price: body.price,
      title: body.title,
      note: body.note,
      hit: body.hit,
    });

    if (!result.ok) {
      return limitPriceErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true, data: { item: result.item } });
  } catch (e) {
    console.error("[SHOP_LP_SAVE]", e.message);
    return json(res, 500, { ok: false, error: "shop_update_failed", message: "Saqlashda xatolik" });
  }
}

async function handleShopLpDelete(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getLimitPriceStore().remove(String(body.id || ""));

    if (!result.ok) {
      return limitPriceErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true });
  } catch (e) {
    console.error("[SHOP_LP_DELETE]", e.message);
    return json(res, 500, { ok: false, error: "shop_delete_failed", message: "O'chirishda xatolik" });
  }
}

// ---------------------------------------------------------------------------
// Do'kon → Redeem kodlar (supabase/032_redeem_codes.sql, api/_redeem.js)
// ---------------------------------------------------------------------------
const REDEEM_ERROR_TEXTS = {
  kind_invalid: "Kod turini tanlang",
  amount_invalid: "Miqdor musbat butun son bo'lishi kerak",
  percent_invalid: "Bonus foizi 1 dan 100 gacha bo'lishi kerak",
  max_bonus_invalid: "Eng ko'p bonus musbat butun son bo'lishi kerak (so'm)",
  count_invalid: `Kodlar soni 1 dan ${redeem.REDEEM_LIMITS.maxCodes} gacha bo'lishi kerak`,
  uses_invalid: "Har bir kod necha kishi uchun — musbat butun son",
  expiry_invalid: "Muddat noto'g'ri",
  expiry_past: "Muddat kelajakdagi vaqt bo'lishi kerak",
  custom_code_single: "O'z kodingizni faqat bitta kod yaratishda yozish mumkin",
  custom_code_invalid: "Kod 4–32 ta harf yoki raqamdan iborat bo'lishi kerak",
  code_taken: "Bu kod allaqachon bor",
  code_generation_failed: "Kod yaratib bo'lmadi, qayta urinib ko'ring",
  code_used: "Ishlatilgan kodni o'chirib bo'lmaydi — uni o'chirib qo'ying (nofaol)",
  not_found: "Kod topilmadi",
};

function redeemErrorResponse(res, error) {
  const status = error === "not_found" ? 404 : 400;
  return json(res, status, { ok: false, error, message: REDEEM_ERROR_TEXTS[error] || error });
}

// 032 migratsiyasi ishlatilmagan bo'lsa — panelda aniq xabar.
// ---------------------------------------------------------------------------
// Do'kon → Referal (supabase/036_referrals.sql, api/_referral.js)
// ---------------------------------------------------------------------------
const REFERRAL_ERROR_TEXTS = {
  percent_invalid: "Foiz 0 dan 50 gacha butun son bo'lishi kerak",
  min_topup_invalid: "Eng kam summa 0 dan 100 000 000 so'mgacha bo'lishi kerak",
};

function referralFailure(res, label, e) {
  console.error(`[REFERRAL_${label}]`, e.message);
  if (/referral|PGRST20|42P01/.test(String(e.message))) {
    return json(res, 503, { ok: false, error: "referral_unavailable", message: "Supabase'da 036_referrals.sql ni ishga tushiring" });
  }
  return json(res, 500, { ok: false, error: "referral_failed", message: "Server xatosi" });
}

async function handleReferralGet(req, res) {
  if (!(await requireAuth(req, res))) return;
  try {
    const [config, stats] = await Promise.all([
      referral.loadReferralConfig(supabaseRequest),
      supabaseRequest("/rpc/referral_admin_stats", { method: "POST", body: {} }),
    ]);
    return json(res, 200, { ok: true, data: { config, stats } });
  } catch (e) {
    return referralFailure(res, "GET", e);
  }
}

async function handleReferralFriends(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const userId = String(body.user_id || "");
  if (!/^\d{1,20}$/.test(userId)) return json(res, 400, { ok: false, error: "invalid_user", message: "Foydalanuvchi topilmadi" });
  try {
    return json(res, 200, { ok: true, data: { friends: await referral.listReferralFriends(supabaseRequest, userId) } });
  } catch (e) {
    return referralFailure(res, "FRIENDS", e);
  }
}

async function handleReferralSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const parsed = referral.parseReferralInput(body);
  if (!parsed.ok) return json(res, 400, { ok: false, error: parsed.error, message: REFERRAL_ERROR_TEXTS[parsed.error] });
  try {
    return json(res, 200, { ok: true, data: { config: await referral.saveReferralConfig(supabaseRequest, parsed.value) } });
  } catch (e) {
    return referralFailure(res, "SAVE", e);
  }
}

function redeemFailure(res, label, e) {
  console.error(`[REDEEM_${label}]`, e.message);
  if (/redeem_codes|redeem_uses|PGRST205|42P01/.test(String(e.message))) {
    return json(res, 503, { ok: false, error: "redeem_unavailable", message: "Supabase'da 032_redeem_codes.sql ni ishga tushiring" });
  }
  return json(res, 500, { ok: false, error: "redeem_failed", message: "Server xatosi" });
}

function getRedeemStore() {
  return redeem.createRedeemStore((reqPath, options) => supabaseRequest(reqPath, options));
}

async function handleRedeemList(req, res) {
  if (!(await requireAuth(req, res))) return;
  try {
    return json(res, 200, { ok: true, data: { codes: await getRedeemStore().list() } });
  } catch (e) {
    return redeemFailure(res, "LIST", e);
  }
}

async function handleRedeemCreate(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getRedeemStore().create(
      {
        kind: body.kind,
        amount: body.amount,
        max_bonus: body.max_bonus,
        count: body.count,
        max_uses: body.max_uses,
        expires_at: body.expires_at,
        note: body.note,
        code: body.code,
      },
      { createdBy: "admin_panel" }
    );
    if (!result.ok) return redeemErrorResponse(res, result.error);
    return json(res, 200, { ok: true, data: { batch_id: result.batch_id, codes: result.codes } });
  } catch (e) {
    return redeemFailure(res, "CREATE", e);
  }
}

async function handleRedeemSetActive(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getRedeemStore().setActive(body.id, body.active === true || body.active === "true");
    if (!result.ok) return redeemErrorResponse(res, result.error);
    return json(res, 200, { ok: true, data: { code: result.code } });
  } catch (e) {
    return redeemFailure(res, "SET_ACTIVE", e);
  }
}

async function handleRedeemDelete(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getRedeemStore().remove(body.id);
    if (!result.ok) return redeemErrorResponse(res, result.error);
    return json(res, 200, { ok: true });
  } catch (e) {
    return redeemFailure(res, "DELETE", e);
  }
}

async function handleRedeemUses(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  try {
    const result = await getRedeemStore().uses(body.id);
    if (!result.ok) return redeemErrorResponse(res, result.error);
    return json(res, 200, { ok: true, data: { uses: result.uses } });
  } catch (e) {
    return redeemFailure(res, "USES", e);
  }
}

// ---------------------------------------------------------------------------
// Do'kon → Donat (bot_settings: shop_dn:<id>) — hozircha faqat admin panelda
// ---------------------------------------------------------------------------
const DONAT_ERROR_TEXTS = {
  game_name_required: "O'yin nomini kiriting",
  game_exists: "Bu nomli o'yin allaqachon bor",
  game_not_found: "O'yin topilmadi",
  pack_name_required: "Paket nomini kiriting",
  pack_exists: "Bu nomli paket allaqachon bor",
  pack_not_found: "Paket topilmadi",
  pack_limit: `Bitta o'yinda ko'pi bilan ${donat.SHOP_DN_MAX_PACKS} ta paket bo'ladi`,
  cost_invalid: "Tannarx musbat butun son bo'lishi kerak (so'm)",
  markup_invalid: "Foiz 0–1000 oralig'ida bo'lishi kerak (masalan: 15 yoki 12.5)",
};

function donatErrorResponse(res, error) {
  const status = /_not_found$/.test(error) ? 404 : 400;
  return json(res, status, { ok: false, error, message: DONAT_ERROR_TEXTS[error] || error });
}

function getDonatStore() {
  return donat.createDonatStore((reqPath, options) => supabaseRequest(reqPath, options));
}

async function handleShopDnList(req, res) {
  if (!(await requireAuth(req, res))) return;

  try {
    const games = await getDonatStore().list();
    return json(res, 200, { ok: true, data: { games, summary: donat.summarizeGames(games) } });
  } catch (e) {
    console.error("[SHOP_DN_LIST]", e.message);
    return json(res, 500, { ok: false, error: "shop_list_failed", message: "Ro'yxatni yuklab bo'lmadi" });
  }
}

async function handleShopDnGameSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getDonatStore().saveGame({
      id: body.id || "",
      name: body.name,
      markup: body.markup,
      note: body.note,
    });

    if (!result.ok) {
      return donatErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true, data: { game: result.game } });
  } catch (e) {
    console.error("[SHOP_DN_GAME_SAVE]", e.message);
    return json(res, 500, { ok: false, error: "shop_update_failed", message: "Saqlashda xatolik" });
  }
}

async function handleShopDnGameDelete(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getDonatStore().removeGame(String(body.id || ""));

    if (!result.ok) {
      return donatErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true });
  } catch (e) {
    console.error("[SHOP_DN_GAME_DELETE]", e.message);
    return json(res, 500, { ok: false, error: "shop_delete_failed", message: "O'chirishda xatolik" });
  }
}

async function handleShopDnPackSave(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getDonatStore().savePack(String(body.game_id || ""), {
      id: body.id || "",
      name: body.name,
      cost: body.cost,
      markup: body.markup,
    });

    if (!result.ok) {
      return donatErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true, data: { game: result.game } });
  } catch (e) {
    console.error("[SHOP_DN_PACK_SAVE]", e.message);
    return json(res, 500, { ok: false, error: "shop_update_failed", message: "Saqlashda xatolik" });
  }
}

async function handleShopDnPackDelete(req, res, body) {
  if (!(await requireAuth(req, res))) return;

  try {
    const result = await getDonatStore().removePack(String(body.game_id || ""), String(body.id || ""));

    if (!result.ok) {
      return donatErrorResponse(res, result.error);
    }

    return json(res, 200, { ok: true, data: { game: result.game } });
  } catch (e) {
    console.error("[SHOP_DN_PACK_DELETE]", e.message);
    return json(res, 500, { ok: false, error: "shop_delete_failed", message: "O'chirishda xatolik" });
  }
}

// ---------------------------------------------------------------------------
// Mini App HTML
// ---------------------------------------------------------------------------
function serveApp(req, res) {
  try {
    const htmlPath = path.join(__dirname, "index.html");
    const html = injectTelegramShell(fs.readFileSync(htmlPath, "utf8"), { page: "admin" });
    return res
      .status(200)
      .setHeader("Content-Type", "text/html; charset=utf-8")
      .setHeader("Cache-Control", "no-store")
      .send(html);
  } catch (e) {
    console.error("[MINIAPP_HTML_ERROR]", e.message);
    return res
      .status(500)
      .setHeader("Content-Type", "text/html; charset=utf-8")
      .send("<h1>Mini App HTML topilmadi</h1><p>api/index.html fayli mavjud emas.</p>");
  }
}

// Admin panel fon rasmi (api/mlbblogo-bg.png). `api/` ichidagi fayllar Vercel'da
// statik berilmaydi, shuning uchun funksiya o'zi qaytaradi. Fayl kengaytmasi
// .png bo'lsa ham ichida JPEG bo'lishi mumkin — turi baytlardan aniqlanadi.
function serveBackground(res) {
  try {
    const image = fs.readFileSync(path.join(__dirname, "mlbblogo-bg.png"));
    const isJpeg = image[0] === 0xff && image[1] === 0xd8;
    return res
      .status(200)
      .setHeader("Content-Type", isJpeg ? "image/jpeg" : "image/png")
      .setHeader("Cache-Control", "public, max-age=604800, immutable")
      .send(image);
  } catch (e) {
    console.error("[MINIAPP_BG_ERROR]", e.message);
    return res.status(404).setHeader("Content-Type", "text/plain; charset=utf-8").send("not found");
  }
}

// ---------------------------------------------------------------------------
// Ommaviy API tokenlari (/v1/check — public-api.mjs, Cloudflare Worker)
// ---------------------------------------------------------------------------
const API_TOKEN_FIELDS = "id,token_prefix,title,created_at,expires_at,last_used_at,usage_count,is_revoked";

// Worker mlbb.nurali.uz/v1* va dev-mlbb.nurali.uz/v1* route'larida ishlaydi —
// panel qaysi domendan ochilgan bo'lsa, o'sha domenning /v1 manzili.
function publicApiBaseUrl(req) {
  const fromEnv = (process.env.PUBLIC_API_BASE_URL || "").trim().replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  const host = String(req.headers?.["x-forwarded-host"] || req.headers?.host || "").split(",")[0].trim().toLowerCase();
  if (/^([a-z0-9-]+\.)*nurali\.uz$/.test(host)) return `https://${host}/v1`;
  return "https://mlbb.nurali.uz/v1";
}

async function handleApiTokensList(req, res) {
  if (!(await requireAuth(req, res))) return;
  try {
    // owner_user_id — 028 migratsiyasidan keyin; bo'lmasa eski maydonlar bilan.
    const tokens = await supabaseRequest(`/api_tokens?select=${API_TOKEN_FIELDS},owner_user_id&order=created_at.desc&limit=200`)
      .catch(() => supabaseRequest(`/api_tokens?select=${API_TOKEN_FIELDS}&order=created_at.desc&limit=200`));
    return json(res, 200, { ok: true, data: { baseUrl: publicApiBaseUrl(req), tokens: Array.isArray(tokens) ? tokens : [] } });
  } catch (e) {
    console.error("[API_TOKENS_LIST]", e.message);
    return json(res, 500, { ok: false, error: "tokens_unavailable", data: { baseUrl: publicApiBaseUrl(req), tokens: [] } });
  }
}

async function handleApiTokenCreate(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const title = String(body.title || "").trim().slice(0, 80);
  const days = parseInt(body.days, 10);
  if (!title) return json(res, 400, { ok: false, error: "title_required" });
  if (!Number.isFinite(days) || days < 1 || days > 3650) return json(res, 400, { ok: false, error: "invalid_days" });

  const ownerRaw = String(body.owner_user_id ?? "").trim();
  if (ownerRaw && !/^\d{3,20}$/.test(ownerRaw)) return json(res, 400, { ok: false, error: "invalid_owner", message: "Telegram ID faqat raqamlardan iborat" });

  const rawToken = `mlbb_${crypto.randomBytes(20).toString("hex")}`;
  try {
    const rows = await supabaseRequest("/api_tokens", {
      method: "POST",
      prefer: "return=representation",
      body: {
        token_hash: crypto.createHash("sha256").update(rawToken).digest("hex"),
        token_prefix: rawToken.slice(0, 14) + "...",
        title,
        created_by: adminAuth.getAdminSessionSubject() || "admin",
        expires_at: new Date(Date.now() + days * 86400000).toISOString(),
        is_revoked: false,
        usage_count: 0,
        ...(ownerRaw ? { owner_user_id: ownerRaw } : {}),
      },
    });
    const row = Array.isArray(rows) ? rows[0] : null;
    return json(res, 200, { ok: true, data: { token: rawToken, id: row?.id || null, baseUrl: publicApiBaseUrl(req) } });
  } catch (e) {
    console.error("[API_TOKEN_CREATE]", e.message);
    return json(res, 500, { ok: false, error: "create_failed" });
  }
}

async function handleApiTokenRevoke(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const id = toPgBigint(body.id);
  if (!id) return json(res, 400, { ok: false, error: "invalid_id" });
  try {
    await supabaseRequest(`/api_tokens?id=eq.${id}`, { method: "PATCH", body: { is_revoked: true } });
    return json(res, 200, { ok: true });
  } catch (e) {
    console.error("[API_TOKEN_REVOKE]", e.message);
    return json(res, 500, { ok: false, error: "revoke_failed" });
  }
}

// ---------------------------------------------------------------------------
// API nazorati: token statistikasi (030_api_token_stats.sql), faol/nofaol,
// muddatni istalgan tomonga o'zgartirish.
// ---------------------------------------------------------------------------
function tashkentDay(offsetDays = 0) {
  return new Date(Date.now() + 5 * 3600 * 1000 + offsetDays * 86400000).toISOString().slice(0, 10);
}

function summarizeApiDaily(rows) {
  const total = { requests: 0, ok: 0, not_found: 0, rate_limited: 0, errors: 0, latency_sum_ms: 0, latency_count: 0, latency_max_ms: 0 };
  for (const row of rows) {
    for (const key of ["requests", "ok", "not_found", "rate_limited", "errors", "latency_sum_ms", "latency_count"]) {
      total[key] += Number(row[key]) || 0;
    }
    total.latency_max_ms = Math.max(total.latency_max_ms, Number(row.latency_max_ms) || 0);
  }
  return {
    requests: total.requests,
    ok: total.ok,
    not_found: total.not_found,
    rate_limited: total.rate_limited,
    errors: total.errors,
    avg_ms: total.latency_count ? Math.round(total.latency_sum_ms / total.latency_count) : null,
    max_ms: total.latency_max_ms || null,
  };
}

// Kunlar bo'yicha (eskidan yangiga), bo'sh kunlar 0 bilan.
function apiDailySeries(rows, days) {
  const byDay = new Map();
  for (const row of rows) {
    const list = byDay.get(row.day) || [];
    list.push(row);
    byDay.set(row.day, list);
  }
  const series = [];
  for (let offset = -(days - 1); offset <= 0; offset += 1) {
    const day = tashkentDay(offset);
    series.push({ day, ...summarizeApiDaily(byDay.get(day) || []) });
  }
  return series;
}

const API_DAILY_FIELDS = "token_id,day,requests,ok,not_found,rate_limited,errors,latency_sum_ms,latency_count,latency_max_ms";

async function handleApiTokenStats(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const id = toPgBigint(body.id);
  if (!id) return json(res, 400, { ok: false, error: "invalid_id" });
  const days = Math.min(Math.max(parseInt(body.days, 10) || 14, 1), 60);
  try {
    const [rows, tokenRows] = await Promise.all([
      supabaseRequest(`/api_token_daily?token_id=eq.${id}&day=gte.${tashkentDay(-(days - 1))}&select=${API_DAILY_FIELDS}&order=day.asc`),
      supabaseRequest(`/api_tokens?id=eq.${id}&select=recent_requests&limit=1`),
    ]);
    const list = Array.isArray(rows) ? rows : [];
    const today = tashkentDay();
    return json(res, 200, {
      ok: true,
      data: {
        days,
        today: summarizeApiDaily(list.filter((row) => row.day === today)),
        period: summarizeApiDaily(list),
        series: apiDailySeries(list, days),
        recent: Array.isArray(tokenRows) && Array.isArray(tokenRows[0]?.recent_requests) ? tokenRows[0].recent_requests : [],
      },
    });
  } catch (e) {
    // 030 migratsiyasi hali ishga tushirilmagan.
    const missing = /api_token_daily|recent_requests|42P01|42703|PGRST205/.test(String(e.message || ""));
    if (!missing) console.error("[API_TOKEN_STATS]", e.message);
    return json(res, missing ? 200 : 500, { ok: missing, error: missing ? undefined : "stats_unavailable", data: { migrationMissing: missing, days, series: [], recent: [] } });
  }
}

async function handleApiStatsOverview(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const days = Math.min(Math.max(parseInt(body.days, 10) || 7, 1), 60);
  try {
    const rows = await supabaseRequest(`/api_token_daily?day=gte.${tashkentDay(-(days - 1))}&select=${API_DAILY_FIELDS}&order=day.asc&limit=5000`);
    const list = Array.isArray(rows) ? rows : [];
    const today = tashkentDay();
    const todayRows = list.filter((row) => row.day === today);
    const perToken = {};
    for (const row of todayRows) perToken[row.token_id] = summarizeApiDaily([row]);
    return json(res, 200, {
      ok: true,
      data: { days, today: summarizeApiDaily(todayRows), period: summarizeApiDaily(list), series: apiDailySeries(list, days), perTokenToday: perToken },
    });
  } catch (e) {
    const missing = /api_token_daily|42P01|PGRST205/.test(String(e.message || ""));
    if (!missing) console.error("[API_STATS_OVERVIEW]", e.message);
    return json(res, missing ? 200 : 500, { ok: missing, error: missing ? undefined : "stats_unavailable", data: { migrationMissing: missing, days, series: [], perTokenToday: {} } });
  }
}

// Faol / nofaol. Worker token natijasini 60 s keshda saqlaydi — o'zgarish
// shu vaqt ichida kuchga kiradi.
async function handleApiTokenSetActive(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const id = toPgBigint(body.id);
  if (!id) return json(res, 400, { ok: false, error: "invalid_id" });
  const active = body.active === true || body.active === "true";
  try {
    await supabaseRequest(`/api_tokens?id=eq.${id}`, { method: "PATCH", body: { is_revoked: !active } });
    return json(res, 200, { ok: true, data: { is_revoked: !active } });
  } catch (e) {
    console.error("[API_TOKEN_SET_ACTIVE]", e.message);
    return json(res, 500, { ok: false, error: "update_failed", message: "Saqlab bo'lmadi" });
  }
}

// Muddatni qisqartirish yoki aniq sanaga qo'yish (uzaytirish — api_token_extend,
// u egasiga xabar ham yuboradi). shift_days manfiy bo'lishi mumkin; yangi
// muddat hozirdan keyin bo'lishi shart. Egasiga xabar yuborilmaydi.
async function handleApiTokenSetExpiry(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const id = toPgBigint(body.id);
  if (!id) return json(res, 400, { ok: false, error: "invalid_id" });
  const untilRaw = String(body.until || "").trim();
  const shift = parseInt(body.shift_days, 10);

  try {
    const rows = await supabaseRequest(`/api_tokens?id=eq.${id}&select=id,expires_at&limit=1`);
    const token = Array.isArray(rows) ? rows[0] : null;
    if (!token) return json(res, 404, { ok: false, error: "not_found", message: "Token topilmadi" });

    let target;
    if (untilRaw) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(untilRaw)) return json(res, 400, { ok: false, error: "invalid_until", message: "Sana noto'g'ri" });
      target = Date.parse(`${untilRaw}T23:59:59+05:00`);
    } else if (Number.isFinite(shift) && shift !== 0 && Math.abs(shift) <= 3650) {
      target = Date.parse(token.expires_at) + shift * 86400000;
    } else {
      return json(res, 400, { ok: false, error: "invalid_shift", message: "Kun soni yoki sanani tanlang" });
    }

    if (!Number.isFinite(target)) return json(res, 400, { ok: false, error: "invalid_until", message: "Sana noto'g'ri" });
    if (target <= Date.now()) return json(res, 400, { ok: false, error: "until_in_past", message: "Yangi muddat bugundan keyin bo'lishi kerak. To'xtatish uchun tokenni nofaol qiling." });
    if (target - Date.now() > 3660 * 86400000) return json(res, 400, { ok: false, error: "invalid_until", message: "Ko'pi bilan 10 yil oldinga" });

    const expiresAt = new Date(target).toISOString();
    await supabaseRequest(`/api_tokens?id=eq.${id}`, { method: "PATCH", body: { expires_at: expiresAt } });
    return json(res, 200, { ok: true, data: { expires_at: expiresAt, previous: token.expires_at } });
  } catch (e) {
    console.error("[API_TOKEN_SET_EXPIRY]", e.message);
    return json(res, 500, { ok: false, error: "update_failed", message: "Saqlab bo'lmadi" });
  }
}

// Kalit egasini (Telegram ID) uzaytirmasdan saqlash yoki olib tashlash.
async function handleApiTokenOwner(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const id = toPgBigint(body.id);
  const ownerRaw = String(body.owner_user_id ?? "").trim();
  if (!id) return json(res, 400, { ok: false, error: "invalid_id" });
  if (ownerRaw && !/^\d{3,20}$/.test(ownerRaw)) return json(res, 400, { ok: false, error: "invalid_owner", message: "Telegram ID faqat raqamlardan iborat" });
  try {
    await supabaseRequest(`/api_tokens?id=eq.${id}`, { method: "PATCH", body: { owner_user_id: ownerRaw || null } });
    return json(res, 200, { ok: true, data: { owner_user_id: ownerRaw || null } });
  } catch (e) {
    console.error("[API_TOKEN_OWNER]", e.message);
    return json(res, 500, { ok: false, error: "owner_failed", message: "Saqlab bo'lmadi" });
  }
}

// "Muddatni uzaytirish": yangi muddat = max(hozir, joriy muddat) + N kun.
// Egasining Telegram ID'si (owner_user_id) saqlanadi va bot orqali xabar boradi.
function formatTashkentDate(iso) {
  const d = new Date(new Date(iso).getTime() + 5 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

function buildApiTokenExtendedText(title, fromIso, toIso) {
  return [
    "Xaridingiz uchun raxmat!",
    `Sizning kalitingiz muddati <b>${escapeHtml(title || "API")}</b> ${formatTashkentDate(fromIso)} dan ${formatTashkentDate(toIso)} gacha uzaytirildi.`,
    "Aloqa va yordam uchun: @vafoyev_n",
  ].join("\n");
}

async function handleApiTokenExtend(req, res, body) {
  if (!(await requireAuth(req, res))) return;
  const id = toPgBigint(body.id);
  // Ikki usul: N kunga (days) yoki aniq sanagacha (until = YYYY-MM-DD, Toshkent
  // vaqti bo'yicha o'sha kunning oxirigacha).
  const untilRaw = String(body.until || "").trim();
  const days = parseInt(body.days, 10);
  if (!id) return json(res, 400, { ok: false, error: "invalid_id" });
  let untilIso = null;
  if (untilRaw) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(untilRaw) || !Number.isFinite(Date.parse(`${untilRaw}T23:59:59+05:00`))) {
      return json(res, 400, { ok: false, error: "invalid_until", message: "Sana noto'g'ri" });
    }
    untilIso = new Date(`${untilRaw}T23:59:59+05:00`).toISOString();
  } else if (!Number.isFinite(days) || days < 1 || days > 3650) {
    return json(res, 400, { ok: false, error: "invalid_days", message: "Muddat 1–3650 kun" });
  }
  const ownerRaw = String(body.owner_user_id ?? "").trim();
  if (ownerRaw && !/^\d{3,20}$/.test(ownerRaw)) return json(res, 400, { ok: false, error: "invalid_owner", message: "Telegram ID faqat raqamlardan iborat" });

  try {
    const rows = await supabaseRequest(`/api_tokens?id=eq.${id}&select=id,title,expires_at,is_revoked&limit=1`);
    const token = Array.isArray(rows) ? rows[0] : null;
    if (!token) return json(res, 404, { ok: false, error: "not_found", message: "Token topilmadi" });
    if (token.is_revoked) return json(res, 400, { ok: false, error: "revoked", message: "Bekor qilingan tokenni uzaytirib bo'lmaydi" });

    const current = Date.parse(token.expires_at);
    const from = new Date(Math.max(Date.now(), Number.isFinite(current) ? current : 0)).toISOString();
    const to = untilIso || new Date(Date.parse(from) + days * 86400000).toISOString();
    if (untilIso) {
      if (Date.parse(untilIso) <= Date.parse(from)) {
        return json(res, 400, { ok: false, error: "until_too_early", message: `Sana hozirgi muddatdan (${formatTashkentDate(from)}) keyin bo'lishi kerak` });
      }
      if (Date.parse(untilIso) - Date.now() > 3660 * 86400000) {
        return json(res, 400, { ok: false, error: "invalid_until", message: "Ko'pi bilan 10 yil oldinga" });
      }
    }

    const patch = { expires_at: to };
    if (ownerRaw) patch.owner_user_id = ownerRaw;
    try {
      await supabaseRequest(`/api_tokens?id=eq.${id}`, { method: "PATCH", body: patch });
    } catch (e) {
      // owner_user_id ustuni yo'q (028 qo'llanmagan) — muddat baribir saqlansin.
      if (!ownerRaw || !/owner_user_id|PGRST204|42703/.test(String(e.message))) throw e;
      await supabaseRequest(`/api_tokens?id=eq.${id}`, { method: "PATCH", body: { expires_at: to } });
      return json(res, 200, { ok: true, data: { expires_at: to, from, notified: false, ownerSaved: false } });
    }

    let notified = false;
    if (ownerRaw && TELEGRAM_BOT_TOKEN) {
      try {
        const response = await fetchWithTimeout(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: ownerRaw, text: buildApiTokenExtendedText(token.title, from, to), parse_mode: "HTML", disable_web_page_preview: true }),
          timeoutMs: 5000,
        });
        const data = await response.json().catch(() => null);
        notified = Boolean(data && data.ok);
        if (!notified) console.error("[API_TOKEN_EXTEND_NOTIFY]", response.status, String(data?.description || "").slice(0, 200));
      } catch (e) {
        console.error("[API_TOKEN_EXTEND_NOTIFY]", e.message);
      }
    }
    return json(res, 200, { ok: true, data: { expires_at: to, from, notified, ownerSaved: Boolean(ownerRaw) } });
  } catch (e) {
    console.error("[API_TOKEN_EXTEND]", e.message);
    return json(res, 500, { ok: false, error: "extend_failed", message: "Muddatni saqlab bo'lmadi" });
  }
}

function isApiAction(req) {
  return req.query && typeof req.query.action === "string";
}

// ---------------------------------------------------------------------------
// Supabase helpers (adapted from admin.js and bot.js)
// ---------------------------------------------------------------------------
async function supabaseRequest(path, options = {}) {
  const { method = "GET", body, prefer, returnMeta = false } = options;
  if (!SUPABASE_URL) throw new Error("SUPABASE_URL not configured");
  if (!SUPABASE_SERVICE_KEY) throw new Error("SUPABASE_SERVICE_KEY not configured");

  const headers = {
    apikey: SUPABASE_SERVICE_KEY,
    Accept: "application/json",
  };
  // Yangi sb_secret_ kaliti faqat apikey'da yuboriladi (Bearer'da JWT bo'lmasa rad etiladi).
  if (!SUPABASE_SERVICE_KEY.startsWith("sb_")) headers.Authorization = `Bearer ${SUPABASE_SERVICE_KEY}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers.Prefer = prefer;

  const response = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase HTTP ${response.status}: ${String(text).slice(0, 200)}`);
  }

  const data = text ? safeJsonParse(text) ?? text : null;

  if (returnMeta) {
    return { data, count: parseContentRangeTotal(response.headers.get("content-range")) };
  }
  return data;
}

async function supabaseRpc(functionName, args) {
  return supabaseRequest(`/rpc/${encodeURIComponent(functionName)}`, { method: "POST", body: args });
}

function parseContentRangeTotal(contentRange) {
  const match = String(contentRange || "").match(/\/(\d+|\*)$/);
  if (!match || match[1] === "*") return null;
  const total = Number(match[1]);
  return Number.isFinite(total) ? total : null;
}

function toPgBigint(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return String(Math.trunc(n));
}

// ---------------------------------------------------------------------------
// Utility functions
// ---------------------------------------------------------------------------
function getTashkentDayBounds(now = new Date()) {
  const tashkentOffsetMs = 5 * 60 * 60 * 1000;
  const local = new Date(now.getTime() + tashkentOffsetMs);
  const startMs = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - tashkentOffsetMs;
  const endMs = startMs + 24 * 60 * 60 * 1000;
  return { startMs, endMs, startIso: new Date(startMs).toISOString(), endIso: new Date(endMs).toISOString() };
}

function json(res, status, body) {
  return res.status(status).setHeader("Content-Type", "application/json").send(JSON.stringify(body));
}

function parseBody(body) {
  if (!body) return {};
  if (typeof body === "object") return body;
  const raw = String(body);
  if (raw.charAt(0) === "{" || raw.charAt(0) === "[") {
    try { return JSON.parse(raw); } catch { /* fall */ }
  }
  const out = {};
  for (const part of raw.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq === -1) { out[safeDecode(part)] = ""; continue; }
    out[safeDecode(part.slice(0, eq))] = safeDecode(part.slice(eq + 1));
  }
  return out;
}

function safeDecode(value) {
  try { return decodeURIComponent(value.replace(/\+/g, " ")); } catch { return value; }
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of String(cookieHeader).split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) { try { out[k] = decodeURIComponent(v.join("=")); } catch { out[k] = v.join("="); } }
  }
  return out;
}

function base64Encode(value) { return Buffer.from(String(value), "utf8").toString("base64url"); }
function base64Decode(value) { return Buffer.from(value, "base64url").toString("utf8"); }
function safeJsonParse(value) { try { return JSON.parse(value); } catch { return null; } }

function timingSafeEqualStr(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function resolveServiceKey(env) {
  for (const key of [env.SUPABASE_SERVICE_ROLE_KEY, env.SUPABASE_SERVICE_KEY, env.SUPABASE_SECRET_KEY]) {
    if (key && String(key).trim()) return String(key).trim();
  }
  return "";
}

function parseIdList(value) {
  return String(value || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function safeErrorMessage(error) {
  try { return String(error?.message || error || "").slice(0, 220); } catch { return "xatolik"; }
}

async function fetchWithTimeout(url, options = {}) {
  const { timeoutMs = 5000, ...rest } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { ...rest, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

async function requireAuth(req, res) {
  const session = readSession(req);
  if (!(await isAuthed(session))) {
    json(res, 401, { ok: false, error: "unauthorized" });
    return false;
  }
  return true;
}
