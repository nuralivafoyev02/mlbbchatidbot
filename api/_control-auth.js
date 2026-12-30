// ---------------------------------------------------------------------------
// Umumiy boshqaruv paneli (api/control.js) — kirish va sessiyalar.
//
//   1-qadam: login + parol (ADMIN_PANEL_USERNAME / ADMIN_PANEL_PASSWORD).
//   2-qadam: bot har bir adminga (ADMIN_IDS) Telegram'da O'Z 6 xonali kodini
//            yuboradi. Kiritilgan kod qaysi admin ekanini ham aniqlaydi, shuning
//            uchun sessiya va #admin jurnali aniq odamga bog'lanadi.
//
// Holat bot_settings'da (kalit → qiymat), ochiq qiymatlar saqlanmaydi:
//   panel_login:<id>          — kutilayotgan kirish: kodlarning HMAC'i, 5 daqiqa
//   panel_try:<id>:<rand>     — kod urinishi (har biri alohida qator)
//   panel_fail:<ip>:<rand>    — parol urinishi (har biri alohida qator)
//   panel_session:<sha256>    — sessiya; cookie'dagi tokenning faqat xeshi
// Urinish avval yoziladi, keyin sanaladi — parallel so'rovlar limitni aylanib
// o'ta olmaydi. Parol almashtirilsa (pv) yoki admin ADMIN_IDS'dan olinsa,
// sessiya o'z-o'zidan kuchini yo'qotadi.
// ---------------------------------------------------------------------------

const crypto = require("node:crypto");
const adminAuth = require("./_admin-auth.js");

const COOKIE_NAME = "__Host-mlbb_panel";
const LOGIN_TTL_MS = 5 * 60 * 1000;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_PASSWORD_TRIES = 8;
const MAX_CODE_TRIES = 5;
// Vercel manziliga to'g'ridan-to'g'ri kelgan so'rovda IP sarlavhasi soxta bo'lishi
// mumkin, shuning uchun IP limitidan tashqari umumiy limit ham bor.
const MAX_PASSWORD_TRIES_TOTAL = 100;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const SESSION_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;

const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");
const enc = encodeURIComponent;

function passwordVersion(env) {
  return sha256(adminAuth.getAdminSessionKey(env)).slice(0, 24);
}

function codeHash(env, loginId, adminId, code) {
  return crypto.createHmac("sha256", adminAuth.getAdminSessionKey(env)).update(`${loginId}:${adminId}:${code}`).digest("hex");
}

function sameHex(a, b) {
  const left = Buffer.from(String(a || ""), "hex");
  const right = Buffer.from(String(b || ""), "hex");
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

function readCookie(req) {
  for (const part of String(req.headers?.cookie || "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === COOKIE_NAME) {
      const value = part.slice(at + 1).trim();
      return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
    }
  }
  return null;
}

function buildCookie(token, maxAgeSec) {
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict${maxAgeSec === null ? "" : `; Max-Age=${maxAgeSec}`}`;
}

function clientIp(req) {
  const raw = req.headers?.["cf-connecting-ip"] || req.headers?.["x-real-ip"] || "";
  return String(raw).split(",")[0].trim().slice(0, 45) || "noma'lum";
}

function describeDevice(req) {
  const ua = String(req.headers?.["user-agent"] || "");
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /YaBrowser/.test(ua) ? "Yandex" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return [browser, os].filter(Boolean).join(" · ") || "Noma'lum qurilma";
}

// request — Supabase REST; adminIds — ruxsatli Telegram ID'lar;
// sendCode(adminId, { code, ip, device }) → { username, first_name } yoki null.
function createControlAuth({ request, adminIds, sendCode, env = process.env, now = () => Date.now() }) {
  async function insert(key, value) {
    await request("/bot_settings", { method: "POST", body: { key, value, updated_at: new Date(now()).toISOString() } });
  }

  async function read(key) {
    const rows = await request(`/bot_settings?key=eq.${enc(key)}&select=value&limit=1`);
    return Array.isArray(rows) && rows[0] ? rows[0].value : null;
  }

  // Urinishni yozadi va oynadagi urinishlarni (shu bilan birga) sanaydi:
  // own — shu egasiniki (IP yoki kirish), total — turdagi hammasi.
  async function countAttempt(type, owner, windowMs) {
    const own = `${type}:${owner}:`;
    await insert(`${own}${crypto.randomUUID()}`, {});
    const since = new Date(now() - windowMs).toISOString();
    const rows = await request(`/bot_settings?key=like.${enc(`${type}:*`)}&updated_at=gte.${enc(since)}&select=key&limit=1000`);
    return { own: rows.filter((row) => row.key.startsWith(own)).length, total: rows.length };
  }

  async function cleanup() {
    const old = (ms) => enc(new Date(now() - ms).toISOString());
    await Promise.all([
      request(`/bot_settings?key=like.${enc("panel_login:*")}&updated_at=lt.${old(FAIL_WINDOW_MS)}`, { method: "DELETE" }),
      request(`/bot_settings?key=like.${enc("panel_try:*")}&updated_at=lt.${old(FAIL_WINDOW_MS)}`, { method: "DELETE" }),
      request(`/bot_settings?key=like.${enc("panel_fail:*")}&updated_at=lt.${old(FAIL_WINDOW_MS)}`, { method: "DELETE" }),
      request(`/bot_settings?key=like.${enc("panel_session:*")}&updated_at=lt.${old(SESSION_REMEMBER_MS)}`, { method: "DELETE" }),
    ]).catch((error) => console.error("[PANEL_CLEANUP]", error?.message || error));
  }

  async function login(req, { username, password, remember }) {
    if (!adminAuth.isAdminLoginConfigured(env)) return { status: 503, error: "login_not_configured" };
    const ip = clientIp(req);
    const tries = await countAttempt("panel_fail", sha256(ip).slice(0, 24), FAIL_WINDOW_MS);
    if (tries.own > MAX_PASSWORD_TRIES || tries.total > MAX_PASSWORD_TRIES_TOTAL) return { status: 429, error: "too_many_attempts" };
    if (!adminAuth.verifyAdminLogin(username, password, env)) return { status: 401, error: "invalid_credentials" };

    const loginId = crypto.randomBytes(18).toString("base64url");
    const device = describeDevice(req);
    const used = new Set();
    const codes = adminIds.map((id) => {
      let code;
      do code = String(crypto.randomInt(0, 1000000)).padStart(6, "0"); while (used.has(code));
      used.add(code);
      return { id: String(id), code };
    });
    const sent = await Promise.all(codes.map(async (entry) => {
      const profile = await sendCode(entry.id, { code: entry.code, ip, device }).catch(() => null);
      return profile ? { ...entry, name: profile.username ? `@${profile.username}` : profile.first_name || entry.id, username: profile.username || null } : null;
    }));
    const delivered = sent.filter(Boolean);
    if (!delivered.length) return { status: 502, error: "code_not_sent" };

    await insert(`panel_login:${loginId}`, {
      admins: delivered.map((a) => ({ id: a.id, name: a.name, username: a.username, hash: codeHash(env, loginId, a.id, a.code) })),
      exp: now() + LOGIN_TTL_MS,
      remember: remember === true,
      pv: passwordVersion(env),
    });
    await cleanup();
    return { status: 200, data: { loginId, sentTo: delivered.length, expiresIn: LOGIN_TTL_MS / 1000 } };
  }

  async function verify(req, { loginId, code }) {
    if (!/^[A-Za-z0-9_-]{24}$/.test(String(loginId || "")) || !/^\d{6}$/.test(String(code || ""))) {
      return { status: 400, error: "invalid_code" };
    }
    const key = `panel_login:${loginId}`;
    const pending = await read(key);
    if (!pending || !(pending.exp > now()) || pending.pv !== passwordVersion(env)) return { status: 410, error: "code_expired" };
    const { own: tries } = await countAttempt("panel_try", loginId, FAIL_WINDOW_MS);
    if (tries > MAX_CODE_TRIES) return { status: 429, error: "too_many_attempts" };

    const admin = pending.admins.find((a) => adminIds.includes(a.id) && sameHex(a.hash, codeHash(env, loginId, a.id, code)));
    if (!admin) return { status: 401, error: "invalid_code", left: Math.max(0, MAX_CODE_TRIES - tries) };

    // Kod bir marta ishlaydi: qatorni kim o'chirsa, o'sha kiradi.
    const removed = await request(`/bot_settings?key=eq.${enc(key)}&select=key`, { method: "DELETE", prefer: "return=representation" });
    if (!Array.isArray(removed) || !removed.length) return { status: 410, error: "code_expired" };

    const token = crypto.randomBytes(32).toString("base64url");
    const ttl = pending.remember ? SESSION_REMEMBER_MS : SESSION_TTL_MS;
    await insert(`panel_session:${sha256(token)}`, {
      admin: admin.id,
      name: admin.name,
      username: admin.username,
      created: now(),
      exp: now() + ttl,
      remember: pending.remember,
      device: describeDevice(req),
      ip: clientIp(req),
      pv: pending.pv,
    });
    return { status: 200, cookie: buildCookie(token, pending.remember ? Math.floor(ttl / 1000) : null), data: { name: admin.name } };
  }

  function isLive(session) {
    return Boolean(session && session.exp > now() && session.pv === passwordVersion(env) && adminIds.includes(String(session.admin)));
  }

  async function authenticate(req) {
    const token = readCookie(req);
    if (!token || !adminAuth.isAdminLoginConfigured(env)) return null;
    const id = sha256(token);
    const session = await read(`panel_session:${id}`);
    return isLive(session) ? { ...session, id } : null;
  }

  async function listSessions(currentId) {
    const rows = await request(`/bot_settings?key=like.${enc("panel_session:*")}&select=key,value&order=updated_at.desc&limit=100`);
    return (Array.isArray(rows) ? rows : [])
      .filter((row) => isLive(row.value))
      .map((row) => {
        const id = row.key.slice("panel_session:".length);
        const { name, created, exp, device, ip } = row.value;
        return { id, name, created, exp, device, ip, current: id === currentId };
      });
  }

  async function revoke(id) {
    if (!/^[a-f0-9]{64}$/.test(String(id || ""))) return false;
    await request(`/bot_settings?key=eq.${enc(`panel_session:${id}`)}`, { method: "DELETE" });
    return true;
  }

  return { login, verify, authenticate, listSessions, revoke, clearCookie: () => buildCookie("", 0) };
}

module.exports = { COOKIE_NAME, createControlAuth, describeDevice };
