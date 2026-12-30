const DEFAULT_BASE_URL = "https://api.jebray.com";
const DEVICE_LOGOUT_PATH = "/reseller/v1/logout";
const DEVICE_LOGOUT_TYPES = new Set(["send-code", "verify-code1", "verify-code2", "cancel"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_RE = /^\d{4,8}$/;
const PASSWORD_RE = /^(?=.*[A-Z])(?=.*\d)[A-Za-z0-9]{8,128}$/;
// Jebray xizmatni o'z tomonida o'chirib qo'yganda, masalan
// 503 "Change Email is currently disabled". Bu matnda "email" so'zi bor,
// shuning uchun email regexlaridan OLDIN tekshirilishi shart.
const PROVIDER_DISABLED_RE = /\b(currently|temporarily) (disabled|unavailable)|\bis disabled\b|under maintenance|sedang (dinonaktifkan|nonaktif|maintenance|dalam perbaikan)|dinonaktifkan|tidak aktif/;

class JebrayResellerError extends Error {
  constructor(reason, status = null, remaining = null, detail = null) {
    super(reason);
    this.name = "JebrayResellerError";
    this.reason = reason;
    this.status = status;
    this.remaining = remaining;
    this.detail = detail;
  }
}

function validateDeviceLogoutInput(input) {
  const type = String(input?.type || "");
  const email = String(input?.email || "").trim();

  if (!DEVICE_LOGOUT_TYPES.has(type)) {
    throw new JebrayResellerError("invalid_input");
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    throw new JebrayResellerError("invalid_email");
  }

  if (type === "send-code") {
    if (!PASSWORD_RE.test(String(input?.password || ""))) {
      throw new JebrayResellerError("invalid_password");
    }
  } else if (type === "verify-code1" || type === "verify-code2") {
    if (!CODE_RE.test(String(input?.code || "").trim())) {
      throw new JebrayResellerError("invalid_code");
    }
  }

  return { type, email };
}

function classifyProviderError(status, payload, type) {
  const error = String(payload?.error || payload?.message || "").toLowerCase();
  // Kalit noto'g'ri / muddati tugagan / oylik to'lov qilinmagan — foydalanuvchi
  // aybi emas, administrator darhol bilishi kerak.
  // Kod xatosi birinchi: Jebray "Kode verifikasi salah atau expired" qaytaradi —
  // undagi "expired" so'zi kalit xatosi deb tushunilmasligi kerak.
  if (/wrong verification code|kode (verifikasi )?(salah|tidak valid|tidak sesuai)|invalid code|code expired/.test(error)) {
    return "wrong_code";
  }
  if (status === 401 || status === 403 || /api key|unauthori[sz]ed|forbidden|subscription|key expired|plan reseller/.test(error)) {
    return "provider_auth";
  }
  if (PROVIDER_DISABLED_RE.test(error)) return "provider_disabled";
  // Provayder serveri o'yin serveriga ulana olmadi — foydalanuvchi aybi emas.
  if (/gagal terhubung|tidak dapat terhubung|tidak bisa terhubung|failed to connect|could not connect|unable to connect|connection (refused|failed|error)|silakan coba lagi dalam beberapa saat/.test(error)) {
    return "provider_unreachable";
  }
  if (/gagal mengirim|tidak dapat mengirim|failed to send|could not send|unable to send/.test(error)) {
    return "code_send_failed";
  }
  if (/password/.test(error)) {
    return "invalid_password";
  }
  if (/max verification attempts/.test(error)) {
    return "attempts_exceeded";
  }
  if (status === 402 || /insufficient balance|insufficient funds/.test(error)) {
    return "insufficient_balance";
  }
  if (status === 429) {
    return "rate_limited";
  }
  if (type === "verify-code2" && status >= 500) {
    return "result_unknown";
  }
  return status >= 500 ? "service_unavailable" : "request_failed";
}

async function requestDeviceLogout(input, options = {}) {
  const { type, email } = validateDeviceLogoutInput(input);
  const apiKey = String(
    options.apiKey ?? process.env.JEBRAY_RESELLER_API_KEY ?? ""
  ).trim();
  if (!apiKey) {
    throw new JebrayResellerError("not_configured");
  }

  const baseUrl = String(options.baseUrl || process.env.JEBRAY_RESELLER_API_URL || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  let url;
  try {
    url = new URL(`${baseUrl}${DEVICE_LOGOUT_PATH}`);
  } catch {
    throw new JebrayResellerError("not_configured");
  }
  if (url.protocol !== "https:") {
    throw new JebrayResellerError("not_configured");
  }

  const body = { type, email };
  if (type === "send-code") body.password = String(input.password);
  if (type === "verify-code1" || type === "verify-code2") body.code = String(input.code).trim();

  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 12000, 1000), 12000);
  const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let responseText;
  try {
    response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-API-Key": apiKey,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    responseText = await response.text();
  } catch (error) {
    const reason = error?.name === "AbortError"
      ? (type === "verify-code2" ? "result_unknown" : "timeout")
      : (type === "verify-code2" ? "result_unknown" : "network");
    throw new JebrayResellerError(reason);
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = JSON.parse(responseText);
  } catch {
    throw new JebrayResellerError(type === "verify-code2" ? "result_unknown" : "service_unavailable", response.status);
  }

  if (!response.ok || payload?.success !== true) {
    const remaining = Number.isInteger(payload?.remaining) && payload.remaining >= 0
      ? payload.remaining
      : null;
    throw new JebrayResellerError(
      classifyProviderError(response.status, payload, type),
      response.status,
      remaining,
      String(payload?.error || payload?.message || "").slice(0, 120)
    );
  }

  return {
    ok: true,
    type,
    cost: type === "verify-code2" && Number.isFinite(Number(payload.cost)) ? Number(payload.cost) : null,
  };
}

// ---------------------------------------------------------------------------
// Email almashtirish — POST /reseller/v1/changeemail (5 bosqich, hujjat:
// https://api.jebray.com/reseller/docs):
//   start(email)               → joriy emailga login kodi, session_id
//   login(session_id, code)    → login kodi + o'yin serveri, joriy emailga 1-kod
//   verify_code_old(…, code)   → 1-kod tasdiqlanadi
//   set_new_email(…, email_new)→ yangi emailga 2-kod
//   confirm(…, code)           → 2-kod; FAQAT shu yerda provayder pul yechadi
//   cancel(session_id)         → bepul
// ---------------------------------------------------------------------------
const CHANGE_EMAIL_PATH = "/reseller/v1/changeemail";
const CHANGE_EMAIL_STEPS = new Set(["start", "login", "verify_code_old", "set_new_email", "confirm", "cancel"]);
const SESSION_RE = /^[A-Za-z0-9._~:+\/=-]{6,200}$/;

function validateChangeEmailInput(input) {
  const step = String(input?.step || "");
  if (!CHANGE_EMAIL_STEPS.has(step)) throw new JebrayResellerError("invalid_input");

  if (step === "start") {
    const email = String(input?.email || "").trim();
    if (email.length > 254 || !EMAIL_RE.test(email)) throw new JebrayResellerError("invalid_email");
    return { step, email };
  }

  const sessionId = String(input?.sessionId || "").trim();
  if (!SESSION_RE.test(sessionId)) throw new JebrayResellerError("session_expired");
  const out = { step, sessionId };
  if (step === "login" || step === "verify_code_old" || step === "confirm") {
    const code = String(input?.code || "").trim();
    if (!CODE_RE.test(code)) throw new JebrayResellerError("invalid_code");
    out.code = code;
  }
  if (step === "set_new_email") {
    const emailNew = String(input?.emailNew || "").trim();
    if (emailNew.length > 254 || !EMAIL_RE.test(emailNew)) throw new JebrayResellerError("invalid_new_email");
    out.emailNew = emailNew;
  }
  return out;
}

function classifyChangeEmailError(status, payload, step) {
  const error = String(payload?.error || payload?.message || "").toLowerCase();
  if (status === 401 || status === 403 || /api key|unauthori[sz]ed|forbidden|subscription|plan reseller/.test(error)) {
    return "provider_auth";
  }
  if (status === 402 || /insufficient balance|insufficient funds|saldo/.test(error)) return "insufficient_balance";
  if (PROVIDER_DISABLED_RE.test(error)) return "provider_disabled";
  // Provayder serveri o'yin serveriga ulana olmadi — foydalanuvchi aybi emas.
  if (/gagal terhubung|tidak dapat terhubung|tidak bisa terhubung|failed to connect|could not connect|unable to connect|connection (refused|failed|error)|silakan coba lagi dalam beberapa saat/.test(error)) return "provider_unreachable";
  // Jebray xatolari ko'pincha indonezcha keladi.
  if (/gagal mengirim|tidak dapat mengirim|failed to send|could not send|unable to send/.test(error)) return "code_send_failed";
  if (/akun tidak ditemukan|email tidak terdaftar|tidak terdaftar|account not found|not registered|no account/.test(error)) return "account_not_found";
  if (/terlalu banyak|too many|coba lagi (dalam|nanti) \d/.test(error)) return "rate_limited";
  if (/sesi (tidak ditemukan|kedaluwarsa|kadaluarsa|habis|berakhir)/.test(error)) return "session_expired";
  if (/kode (salah|tidak valid|tidak sesuai|invalid)|kode verifikasi salah/.test(error)) return "wrong_code";
  if (/email (sudah|telah) (digunakan|terdaftar|terikat|dipakai)/.test(error)) return "email_taken";
  if (/session not found|expired|session/.test(error)) return "session_expired";
  if (/kontak gm|banned/.test(error)) return "account_banned";
  if (/invalid code|wrong code|incorrect code|code/.test(error)) return "wrong_code";
  if (/same email|already (used|registered|bound)|email.*(exist|taken|used)/.test(error)) return "email_taken";
  if (/invalid email|email/.test(error)) return step === "set_new_email" ? "invalid_new_email" : "invalid_email";
  if (status === 429) return "rate_limited";
  if (status === 503) return "maintenance";
  if (step === "confirm" && status >= 500) return "result_unknown";
  return status >= 500 ? "service_unavailable" : "request_failed";
}

async function requestChangeEmail(input, options = {}) {
  const parsed = validateChangeEmailInput(input);
  const { step } = parsed;
  const apiKey = String(options.apiKey ?? process.env.JEBRAY_RESELLER_API_KEY ?? "").trim();
  if (!apiKey) throw new JebrayResellerError("not_configured");

  const baseUrl = String(options.baseUrl || process.env.JEBRAY_RESELLER_API_URL || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  let url;
  try {
    url = new URL(`${baseUrl}${CHANGE_EMAIL_PATH}`);
  } catch {
    throw new JebrayResellerError("not_configured");
  }
  if (url.protocol !== "https:") throw new JebrayResellerError("not_configured");

  const body = { step };
  if (step === "start") body.email = parsed.email;
  else body.session_id = parsed.sessionId;
  if (parsed.code) body.code = parsed.code;
  if (parsed.emailNew) body.email_new = parsed.emailNew;

  // login bosqichi o'yin serveriga ulanadi — sekinroq bo'lishi mumkin.
  const defaultTimeout = step === "login" || step === "confirm" ? 25000 : 15000;
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || defaultTimeout, 1000), 25000);
  const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  let responseText;
  try {
    response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    responseText = await response.text();
  } catch (error) {
    if (step === "confirm") throw new JebrayResellerError("result_unknown");
    throw new JebrayResellerError(error?.name === "AbortError" ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = JSON.parse(responseText);
  } catch {
    throw new JebrayResellerError(step === "confirm" ? "result_unknown" : "service_unavailable", response.status);
  }

  if (!response.ok || payload?.success !== true) {
    const remaining = Number.isInteger(payload?.remaining) && payload.remaining >= 0 ? payload.remaining : null;
    throw new JebrayResellerError(
      classifyChangeEmailError(response.status, payload, step),
      response.status,
      remaining,
      String(payload?.error || payload?.message || "").slice(0, 160)
    );
  }

  const result = { ok: true, step };
  if (step === "start") {
    const sessionId = String(payload.session_id || "").trim();
    if (!SESSION_RE.test(sessionId)) throw new JebrayResellerError("service_unavailable", response.status);
    result.sessionId = sessionId;
  }
  if (step === "set_new_email") result.emailNew = parsed.emailNew;
  if (step === "confirm") {
    result.oldEmail = String(payload.old_email || "") || null;
    result.newEmail = String(payload.new_email || "") || null;
    result.cost = Number.isFinite(Number(payload.cost)) ? Number(payload.cost) : null;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Platformani uzish — POST /reseller/v1/unbind/* (hujjat:
// https://api.jebray.com/reseller/docs). Har bosqich alohida manzil:
//   start(email)                    → login/send-otp: emailga kirish kodi, session_id
//   login(session_id, code)         → login/verify-otp: bog'langan platformalar ro'yxati
//   send_code(session_id, index)    → send-otp: tanlangan platforma uchun uzish kodi
//   confirm(session_id, code)       → confirm: FAQAT shu yerda provayder pul yechadi
//   cancel(session_id)              → cancel: bepul
// Bitta sessiya oxirgi harakatdan 60 daqiqa yashaydi; send_code + confirm
// qolgan platformalar (yangi index'lar) uchun takrorlanadi, har biri alohida pullik.
// ---------------------------------------------------------------------------
const UNBIND_PATHS = Object.freeze({
  start: "/reseller/v1/unbind/login/send-otp",
  login: "/reseller/v1/unbind/login/verify-otp",
  send_code: "/reseller/v1/unbind/send-otp",
  confirm: "/reseller/v1/unbind/confirm",
  cancel: "/reseller/v1/unbind/cancel",
});

function validateUnbindInput(input) {
  const step = String(input?.step || "");
  if (!Object.hasOwn(UNBIND_PATHS, step)) throw new JebrayResellerError("invalid_input");

  if (step === "start") {
    const email = String(input?.email || "").trim();
    if (email.length > 254 || !EMAIL_RE.test(email)) throw new JebrayResellerError("invalid_email");
    return { step, email };
  }

  const sessionId = String(input?.sessionId || "").trim();
  if (!SESSION_RE.test(sessionId)) throw new JebrayResellerError("session_expired");
  const out = { step, sessionId };
  if (step === "login" || step === "confirm") {
    const code = String(input?.code || "").trim();
    if (!CODE_RE.test(code)) throw new JebrayResellerError("invalid_code");
    out.code = code;
  }
  if (step === "send_code") {
    const index = Number(input?.platformIndex);
    if (!Number.isInteger(index) || index < 0 || index > 100) throw new JebrayResellerError("invalid_platform");
    out.platformIndex = index;
  }
  return out;
}

function classifyUnbindError(status, payload, step) {
  const error = String(payload?.error || payload?.message || "").toLowerCase();
  if (status === 401 || status === 403 || /api key|unauthori[sz]ed|forbidden|plan reseller/.test(error)) return "provider_auth";
  if (status === 402 || /saldo tidak cukup|insufficient (balance|funds)/.test(error)) return "insufficient_balance";
  if (status === 429 || /terlalu banyak|too many/.test(error)) return "rate_limited";
  if (status === 503 || PROVIDER_DISABLED_RE.test(error) || /sedang tidak tersedia/.test(error)) return "provider_disabled";
  if (status === 404 && !/akun|email|platform/.test(error)) return "session_expired";
  if (/sesi\b.*(habis|tidak ditemukan|kedaluwarsa|kadaluarsa|berakhir)|session (not found|expired)/.test(error)) return "session_expired";
  if (/kode.*(salah|tidak valid|tidak sesuai|kedaluwarsa|kadaluarsa|expired)|(wrong|invalid|incorrect).*code|code.*(expired|invalid)/.test(error)) return "wrong_code";
  // Uzish yakuniy bosqichda bajarilgan-bajarilmagani noma'lum — pul qaytarilmaydi, admin tekshiradi.
  if (step === "confirm" && status >= 500) return "result_unknown";
  if (/gagal terhubung|(tidak dapat|tidak bisa) terhubung|failed to connect|(could not|unable to) connect/.test(error)) return "provider_unreachable";
  if (/gagal (mengirim|kirim)|tidak dapat mengirim|(failed|unable) to send|could not send/.test(error)) return "code_send_failed";
  if (/(akun|email).*(tidak (ditemukan|terdaftar))|account not found|not registered/.test(error)) return "account_not_found";
  if (/platform/.test(error)) return "invalid_platform";
  if (/email/.test(error)) return "invalid_email";
  return status >= 500 ? "service_unavailable" : "request_failed";
}

function normalizePlatforms(list) {
  return (Array.isArray(list) ? list : [])
    .filter((item) => Number.isInteger(Number(item?.index)) && String(item?.platform || "").trim())
    .slice(0, 30)
    .map((item) => ({
      index: Number(item.index),
      platform: String(item.platform).trim().slice(0, 40),
      name: String(item.name ?? "").trim().slice(0, 80),
    }));
}

// Jebray'ning qisqa uzilishi (502/504; hujjatda "coba sebentar lagi") — o'zimiz
// qayta urinamiz. Faqat pul yechilmaydigan va emaildagi kod sarflanmaydigan
// bosqichlarda: login/confirm qayta yuborilmaydi. Umumiy vaqt maxDuration (30 s) ichida.
const UNBIND_RETRY_STEPS = new Set(["start", "send_code", "cancel"]);
const UNBIND_RETRY_DELAYS_MS = [1000, 2500];
const UNBIND_TOTAL_MS = 24000;

async function requestUnbind(input, options = {}) {
  const startedAt = Date.now();
  const delays = UNBIND_RETRY_STEPS.has(String(input?.step || "")) ? options.retryDelaysMs || UNBIND_RETRY_DELAYS_MS : [];

  for (let attempt = 0; ; attempt += 1) {
    const left = UNBIND_TOTAL_MS - (Date.now() - startedAt);
    try {
      return await requestUnbindOnce(input, { ...options, timeoutMs: Math.min(Number(options.timeoutMs) || 20000, left) });
    } catch (error) {
      const gateway = error instanceof JebrayResellerError && (error.status === 502 || error.status === 504);
      const delay = delays[attempt];
      if (!gateway || delay === undefined || left - delay < 5000) throw error;
      console.warn("[UNBIND_RETRY]", input.step, error.status, error.detail || "");
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

// Jurnal uchun: kod (4+ raqam), sessiya/kalit kabi uzun belgilar va email yashiriladi.
const HIDDEN_KEY_RE = /otp|session|token|secret|pass|cookie|auth|key|email|name/i;

function maskSecrets(value) {
  return String(value)
    .replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, "***@***")
    .replace(/[A-Za-z0-9._~:+/=-]{16,}/g, "***")
    .replace(/\d{4,}/g, "***");
}

function summarizePayload(value, depth = 0) {
  if (typeof value === "string") return JSON.stringify(maskSecrets(value.slice(0, 300)).slice(0, 80));
  if (typeof value === "number") return maskSecrets(value);
  if (value === null || typeof value !== "object") return String(value);
  if (Array.isArray(value)) return `[${value.length}]`;
  if (depth > 1) return "{…}";
  return `{${Object.entries(value).slice(0, 12)
    .map(([key, item]) => `${maskSecrets(key).slice(0, 30)}:${HIDDEN_KEY_RE.test(key) ? "***" : summarizePayload(item, depth + 1)}`)
    .join(", ")}}`;
}

// Provayder xato matnini yuborsa — o'sha; yubormasa — javobning qisqa tafsiloti.
// Vaqt va cf-ray Jebray'ga murojaatda so'rovni o'z logidan topishi uchun.
function unbindErrorDetail(response, payload, elapsedMs) {
  const text = [payload?.error, payload?.message].find((item) => typeof item === "string" && item.trim());
  if (text) return maskSecrets(text).slice(0, 160);
  const ray = String(response.headers?.get?.("cf-ray") || "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
  return `matnsiz javob, ${elapsedMs} ms${ray ? `, ray ${ray}` : ""}: ${summarizePayload(payload)}`.slice(0, 300);
}

async function requestUnbindOnce(input, options = {}) {
  const parsed = validateUnbindInput(input);
  const { step } = parsed;
  const apiKey = String(options.apiKey ?? process.env.JEBRAY_RESELLER_API_KEY ?? "").trim();
  if (!apiKey) throw new JebrayResellerError("not_configured");

  const baseUrl = String(options.baseUrl || process.env.JEBRAY_RESELLER_API_URL || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  let url;
  try {
    url = new URL(`${baseUrl}${UNBIND_PATHS[step]}`);
  } catch {
    throw new JebrayResellerError("not_configured");
  }
  if (url.protocol !== "https:") throw new JebrayResellerError("not_configured");

  const body = step === "start" ? { email: parsed.email } : { session_id: parsed.sessionId };
  if (parsed.code) body.otp = parsed.code;
  if (step === "send_code") body.platform_index = parsed.platformIndex;

  // api/account.js maxDuration (vercel.json) dan kichik bo'lishi shart: funksiya
  // confirm paytida to'xtatilsa, yechilgan pul na qaytariladi, na xabar qilinadi.
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 20000, 1000), 20000);
  const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  let response;
  let responseText;
  try {
    response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "X-API-Key": apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    responseText = await response.text();
  } catch (error) {
    const kind = error?.name === "AbortError" ? "timeout" : "network";
    throw new JebrayResellerError(step === "confirm" ? "result_unknown" : kind, null, null, `javob kelmadi: ${kind}, ${Date.now() - startedAt} ms`);
  } finally {
    clearTimeout(timer);
  }

  let payload = null;
  try {
    payload = JSON.parse(responseText);
  } catch {
    // JSON emas — odatda gateway'ning HTML xato sahifasi; sababi jurnalda ko'rinsin.
    const page = responseText.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    throw new JebrayResellerError(
      step === "confirm" ? "result_unknown" : "service_unavailable",
      response.status,
      null,
      `non-JSON: ${maskSecrets(page) || "(empty)"}`.slice(0, 160)
    );
  }

  if (!response.ok || payload?.success !== true) {
    throw new JebrayResellerError(
      classifyUnbindError(response.status, payload, step),
      response.status,
      Number.isInteger(payload?.remaining) && payload.remaining >= 0 ? payload.remaining : null,
      unbindErrorDetail(response, payload, Date.now() - startedAt)
    );
  }

  const result = { ok: true, step };
  if (step === "start") {
    const sessionId = String(payload.session_id || "").trim();
    if (!SESSION_RE.test(sessionId)) {
      throw new JebrayResellerError("service_unavailable", response.status, null, unbindErrorDetail(response, payload, Date.now() - startedAt));
    }
    result.sessionId = sessionId;
  }
  if (step === "login") {
    // Ro'yxat umuman kelmasa — "platforma yo'q" deb emas, nosozlik deb olinadi.
    if (!Array.isArray(payload.platforms)) {
      throw new JebrayResellerError("service_unavailable", response.status, null, unbindErrorDetail(response, payload, Date.now() - startedAt));
    }
    result.platforms = normalizePlatforms(payload.platforms);
  }
  if (step === "send_code") result.platform = String(payload.platform || "").trim().slice(0, 40) || null;
  if (step === "confirm") {
    result.platforms = normalizePlatforms(payload.remaining_platforms);
    result.cost = Number.isFinite(Number(payload.cost)) ? Number(payload.cost) : null;
  }
  return result;
}

// Admin statistikasi uchun: GET /reseller/v1/me (bepul) — balans va xizmatlar
// bo'yicha jami foydalanish. Javobdagi api_key qaytarilmaydi.
const ACCOUNT_PATH = "/reseller/v1/me";

async function requestResellerAccount(options = {}) {
  const apiKey = String(options.apiKey ?? process.env.JEBRAY_RESELLER_API_KEY ?? "").trim();
  if (!apiKey) {
    return { ok: false, reason: "not_configured" };
  }

  const baseUrl = String(options.baseUrl || process.env.JEBRAY_RESELLER_API_URL || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 5000, 1000), 12000);
  const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(`${baseUrl}${ACCOUNT_PATH}`, {
      method: "GET",
      headers: { Accept: "application/json", "X-API-Key": apiKey },
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);

    if (!response.ok || payload?.success !== true) {
      return { ok: false, reason: `http_${response.status}` };
    }

    const stats = {};
    for (const [key, value] of Object.entries(payload.stats || {})) {
      if (Number.isFinite(Number(value))) stats[key] = Number(value);
    }

    return {
      ok: true,
      balance: Number.isFinite(Number(payload.balance)) ? Number(payload.balance) : null,
      plan: payload.plan ? String(payload.plan) : null,
      stats,
    };
  } catch (error) {
    return { ok: false, reason: error?.name === "AbortError" ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

// GET /reseller/v1/history (bepul) — shu kalitning oxirgi so'rovlari, yangisi
// tepada. Provayder bir so'rovda ko'pi bilan 50 tasini beradi.
const HISTORY_PATH = "/reseller/v1/history";
const HISTORY_LIMIT = 50;

async function requestResellerHistory(options = {}) {
  const apiKey = String(options.apiKey ?? process.env.JEBRAY_RESELLER_API_KEY ?? "").trim();
  if (!apiKey) return { ok: false, reason: "not_configured" };

  const baseUrl = String(options.baseUrl || process.env.JEBRAY_RESELLER_API_URL || DEFAULT_BASE_URL)
    .trim()
    .replace(/\/+$/, "");
  const fetchImpl = options.fetchImpl || ((...args) => fetch(...args));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetchImpl(`${baseUrl}${HISTORY_PATH}?limit=${HISTORY_LIMIT}${options.endpoint ? `&endpoint=${encodeURIComponent(options.endpoint)}` : ""}`, {
      method: "GET",
      headers: { Accept: "application/json", "X-API-Key": apiKey },
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);

    if (!response.ok || payload?.success !== true || !Array.isArray(payload.history)) {
      return { ok: false, reason: `http_${response.status}` };
    }

    return { ok: true, history: payload.history.filter((entry) => entry && typeof entry === "object") };
  } catch (error) {
    return { ok: false, reason: error?.name === "AbortError" ? "timeout" : "network" };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  HISTORY_LIMIT,
  CHANGE_EMAIL_STEPS,
  requestResellerHistory,
  requestResellerAccount,
  DEVICE_LOGOUT_TYPES,
  JebrayResellerError,
  requestChangeEmail,
  requestDeviceLogout,
  requestUnbind,
  validateChangeEmailInput,
  validateDeviceLogoutInput,
  validateUnbindInput,
};
