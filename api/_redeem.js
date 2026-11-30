// ---------------------------------------------------------------------------
// Redeem (promo) kodlar — admin panel → Do'kon → «Redeem kodlar» va botdagi
// /redeem <kod>. Baza: supabase/032_redeem_codes.sql.
//
// Kod faqat A-Z va 2-9 belgilaridan (0/O, 1/I kabi chalkash belgilarsiz),
// 10 ta belgi (~50 bit) — taxmin qilib bo'lmaydi. Ko'rsatishda "ABCDE-FGHJK",
// saqlashda chiziqchasiz. Foydalanuvchi kiritgan matndagi istalgan ortiqcha
// belgi (probel, chiziqcha, qavs, nuqta...) olib tashlanadi.
//
// Kodni qo'llash — faqat redeem_apply RPC orqali (bitta tranzaksiya).
// ---------------------------------------------------------------------------

const REDEEM_KINDS = Object.freeze(["full_info", "reset_pw", "balance", "topup_bonus"]);
const REDEEM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const REDEEM_CODE_LENGTH = 10;
const REDEEM_LIMITS = Object.freeze({
  maxCodes: 10,
  maxUses: 100000,
  maxUnits: 100000,
  maxBalance: 100_000_000,
  maxPercent: 100,
  note: 200,
});

function normalizeRedeemCode(input) {
  return String(input ?? "")
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase();
}

// Faqat tasodifiy yaratilgan kodlar "ABCDE-FGHJK" ko'rinishida; admin yozgan
// kod (masalan BAYRAM2026 — unda 0 bor) o'zgarishsiz ko'rsatiladi.
function formatRedeemCode(code) {
  const clean = normalizeRedeemCode(code);
  const generated = clean.length === REDEEM_CODE_LENGTH && [...clean].every((ch) => REDEEM_ALPHABET.includes(ch));
  return generated ? `${clean.slice(0, 5)}-${clean.slice(5)}` : clean;
}

function randomIndex(max) {
  // Modulo og'ishisiz: 256 ga bo'linadigan eng katta chegaradan kattasini tashlaymiz.
  const limit = 256 - (256 % max);
  const buf = new Uint8Array(1);
  for (;;) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

function generateRedeemCode() {
  let code = "";
  for (let i = 0; i < REDEEM_CODE_LENGTH; i += 1) {
    code += REDEEM_ALPHABET[randomIndex(REDEEM_ALPHABET.length)];
  }
  return code;
}

// Bir partiyadagi kodlar bir-biridan kamida 4 ta o'rinda farq qiladi —
// ko'z bilan ham adashtirib bo'lmaydi.
function differsEnough(a, b) {
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff += 1;
  return diff >= 4;
}

function generateRedeemBatch(count) {
  const codes = [];
  while (codes.length < count) {
    const code = generateRedeemCode();
    if (codes.every((other) => differsEnough(code, other))) codes.push(code);
  }
  return codes;
}

function parseIntField(value, min, max) {
  const text = String(value ?? "").replace(/[\s_]/g, "");
  if (!/^\d+$/.test(text)) return NaN;
  const number = Number(text);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : NaN;
}

function cleanNote(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REDEEM_LIMITS.note);
}

// Admin formasidan kelgan ma'lumotni tekshiradi.
// → { ok, value: { kind, amount, maxBonus, count, maxUses, expiresAt, note, customCode } } | { ok:false, error }
function normalizeRedeemInput(input = {}, now = Date.now()) {
  const kind = String(input.kind || "");
  if (!REDEEM_KINDS.includes(kind)) return { ok: false, error: "kind_invalid" };

  const amountMax =
    kind === "balance" ? REDEEM_LIMITS.maxBalance : kind === "topup_bonus" ? REDEEM_LIMITS.maxPercent : REDEEM_LIMITS.maxUnits;
  const amount = parseIntField(input.amount, 1, amountMax);
  if (Number.isNaN(amount)) return { ok: false, error: kind === "topup_bonus" ? "percent_invalid" : "amount_invalid" };

  let maxBonus = null;
  if (kind === "topup_bonus" && String(input.max_bonus ?? "").trim() !== "") {
    maxBonus = parseIntField(input.max_bonus, 1, REDEEM_LIMITS.maxBalance);
    if (Number.isNaN(maxBonus)) return { ok: false, error: "max_bonus_invalid" };
  }

  const count = parseIntField(input.count ?? 1, 1, REDEEM_LIMITS.maxCodes);
  if (Number.isNaN(count)) return { ok: false, error: "count_invalid" };

  const maxUses = parseIntField(input.max_uses ?? 1, 1, REDEEM_LIMITS.maxUses);
  if (Number.isNaN(maxUses)) return { ok: false, error: "uses_invalid" };

  let expiresAt = null;
  const rawExpiry = String(input.expires_at ?? "").trim();
  if (rawExpiry) {
    const ms = Date.parse(rawExpiry);
    if (!Number.isFinite(ms)) return { ok: false, error: "expiry_invalid" };
    if (ms <= now) return { ok: false, error: "expiry_past" };
    expiresAt = new Date(ms).toISOString();
  }

  let customCode = null;
  const rawCustom = String(input.code ?? "").trim();
  if (rawCustom) {
    if (count !== 1) return { ok: false, error: "custom_code_single" };
    customCode = normalizeRedeemCode(rawCustom);
    if (customCode.length < 4 || customCode.length > 32) return { ok: false, error: "custom_code_invalid" };
  }

  return {
    ok: true,
    value: { kind, amount, maxBonus, count, maxUses, expiresAt, note: cleanNote(input.note) || null, customCode },
  };
}

function codeStatus(row, now = Date.now()) {
  if (!row.is_active) return "inactive";
  if (row.expires_at && Date.parse(row.expires_at) <= now) return "expired";
  if (Number(row.used_count) >= Number(row.max_uses)) return "exhausted";
  return "active";
}

function toPublicCode(row, now = Date.now()) {
  return {
    id: Number(row.id),
    code: row.code,
    display: formatRedeemCode(row.code),
    batch_id: row.batch_id,
    kind: row.kind,
    amount: Number(row.amount),
    max_bonus: row.max_bonus === null || row.max_bonus === undefined ? null : Number(row.max_bonus),
    max_uses: Number(row.max_uses),
    used_count: Number(row.used_count),
    expires_at: row.expires_at || null,
    is_active: row.is_active !== false,
    note: row.note || "",
    created_at: row.created_at,
    status: codeStatus(row, now),
  };
}

function isUniqueViolation(error) {
  return /HTTP 409|23505|duplicate key/i.test(String(error?.message || ""));
}

// requestFn(path, { method, body, prefer }) — Supabase REST (service role).
function createRedeemStore(requestFn) {
  async function create(input, { createdBy = null, now = Date.now() } = {}) {
    const parsed = normalizeRedeemInput(input, now);
    if (!parsed.ok) return parsed;
    const v = parsed.value;
    const batchId = `b${now.toString(36)}${generateRedeemCode().slice(0, 4).toLowerCase()}`;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const codes = v.customCode ? [v.customCode] : generateRedeemBatch(v.count);
      const rows = codes.map((code) => ({
        code,
        batch_id: batchId,
        kind: v.kind,
        amount: v.amount,
        max_bonus: v.maxBonus,
        max_uses: v.maxUses,
        expires_at: v.expiresAt,
        note: v.note,
        created_by: createdBy,
      }));
      try {
        const inserted = await requestFn("/redeem_codes", { method: "POST", body: rows, prefer: "return=representation" });
        return { ok: true, batch_id: batchId, codes: (Array.isArray(inserted) ? inserted : []).map((r) => toPublicCode(r, now)) };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (v.customCode) return { ok: false, error: "code_taken" };
      }
    }
    return { ok: false, error: "code_generation_failed" };
  }

  async function list({ limit = 200 } = {}) {
    const rows = await requestFn(`/redeem_codes?select=*&order=created_at.desc,id.asc&limit=${Math.min(Math.max(Number(limit) || 200, 1), 500)}`);
    const now = Date.now();
    return (Array.isArray(rows) ? rows : []).map((r) => toPublicCode(r, now));
  }

  async function setActive(id, active) {
    const codeId = String(id ?? "");
    if (!/^\d{1,19}$/.test(codeId)) return { ok: false, error: "not_found" };
    const rows = await requestFn(`/redeem_codes?id=eq.${codeId}`, {
      method: "PATCH",
      body: { is_active: Boolean(active) },
      prefer: "return=representation",
    });
    if (!Array.isArray(rows) || !rows.length) return { ok: false, error: "not_found" };
    return { ok: true, code: toPublicCode(rows[0]) };
  }

  // Ishlatilgan kod o'chirilmaydi (tarix qolsin) — faqat o'chirib qo'yiladi.
  async function remove(id) {
    const codeId = String(id ?? "");
    if (!/^\d{1,19}$/.test(codeId)) return { ok: false, error: "not_found" };
    const rows = await requestFn(`/redeem_codes?id=eq.${codeId}&used_count=eq.0`, {
      method: "DELETE",
      prefer: "return=representation",
    });
    if (Array.isArray(rows) && rows.length) return { ok: true };
    const exists = await requestFn(`/redeem_codes?id=eq.${codeId}&select=id`);
    return { ok: false, error: Array.isArray(exists) && exists.length ? "code_used" : "not_found" };
  }

  async function uses(id) {
    const codeId = String(id ?? "");
    if (!/^\d{1,19}$/.test(codeId)) return { ok: false, error: "not_found" };
    const rows = await requestFn(`/redeem_uses?code_id=eq.${codeId}&select=user_id,amount,created_at&order=created_at.desc&limit=200`);
    const list = Array.isArray(rows) ? rows : [];
    const ids = [...new Set(list.map((r) => String(r.user_id)))].filter((x) => /^\d+$/.test(x));
    let people = {};
    if (ids.length) {
      const users = await requestFn(`/bot_users?user_id=in.(${ids.join(",")})&select=user_id,username,first_name`);
      people = Object.fromEntries((Array.isArray(users) ? users : []).map((u) => [String(u.user_id), u]));
    }
    return {
      ok: true,
      uses: list.map((r) => ({
        user_id: String(r.user_id),
        username: people[String(r.user_id)]?.username || null,
        first_name: people[String(r.user_id)]?.first_name || null,
        amount: Number(r.amount),
        created_at: r.created_at,
      })),
    };
  }

  return { create, list, setActive, remove, uses };
}

module.exports = {
  REDEEM_KINDS,
  REDEEM_ALPHABET,
  REDEEM_CODE_LENGTH,
  REDEEM_LIMITS,
  normalizeRedeemCode,
  formatRedeemCode,
  generateRedeemCode,
  generateRedeemBatch,
  normalizeRedeemInput,
  codeStatus,
  toPublicCode,
  createRedeemStore,
};
