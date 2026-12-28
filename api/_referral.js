// ---------------------------------------------------------------------------
// Referal tizimi (supabase/036_referrals.sql). Pul hisobi SQL tomonda —
// wallet_credit_topup ichida; bu yerda sozlama, havola va xabar matni.
// Beta va prod bitta bazani ishlatadi: sozlama ham, natijalar ham umumiy.
// ---------------------------------------------------------------------------
const REFERRAL_CONFIG_KEY = "referral_config";
const REFERRAL_DEFAULTS = Object.freeze({ enabled: true, percent: 10, minTopup: 50000, welcomePercent: 10 });
const MAX_PERCENT = 50;
const MAX_MIN_TOPUP = 100000000;

function intIn(value, min, max) {
  const text = String(value ?? "").replace(/\s+/g, "");
  if (!/^\d{1,9}$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}

function normalizeReferralConfig(stored) {
  const value = stored && typeof stored === "object" ? stored : {};
  return {
    enabled: value.enabled !== false,
    percent: intIn(value.percent, 0, MAX_PERCENT) ?? REFERRAL_DEFAULTS.percent,
    minTopup: intIn(value.minTopup, 0, MAX_MIN_TOPUP) ?? REFERRAL_DEFAULTS.minTopup,
    welcomePercent: intIn(value.welcomePercent, 0, MAX_PERCENT) ?? REFERRAL_DEFAULTS.welcomePercent,
  };
}

// Admin formasi: noto'g'ri qiymat jimgina standartga aylanmasin.
function parseReferralInput(input = {}) {
  const percent = intIn(input.percent, 0, MAX_PERCENT);
  const welcomePercent = intIn(input.welcomePercent, 0, MAX_PERCENT);
  const minTopup = intIn(input.minTopup, 0, MAX_MIN_TOPUP);
  if (percent === null || welcomePercent === null) return { ok: false, error: "percent_invalid" };
  if (minTopup === null) return { ok: false, error: "min_topup_invalid" };
  return { ok: true, value: { enabled: input.enabled === true || input.enabled === "true", percent, minTopup, welcomePercent } };
}

async function loadReferralConfig(request) {
  const rows = await request(`/bot_settings?key=eq.${REFERRAL_CONFIG_KEY}&select=value&limit=1`);
  return normalizeReferralConfig(Array.isArray(rows) && rows[0] ? rows[0].value : null);
}

async function saveReferralConfig(request, value) {
  await request("/bot_settings?on_conflict=key", {
    method: "POST",
    prefer: "resolution=merge-duplicates",
    body: { key: REFERRAL_CONFIG_KEY, value },
  });
  return value;
}

// "/start ref_123" → "123"
function parseReferralStart(text) {
  return /^\/start(?:@\w+)?\s+ref_(\d{1,18})$/i.exec(String(text || "").trim())?.[1] || null;
}

function referralLink(botUsername, userId) {
  const name = String(botUsername || "").replace(/^@/, "");
  return name ? `https://t.me/${name}?start=ref_${userId}` : null;
}

// Havoladagi bot nomi token egasidan (getMe) olinadi: env qiymati bo'sh yoki
// boshqa botniki bo'lsa ham havola to'g'ri botga olib boradi. Nom bir marta
// so'raladi; Telegram javob bermasa — env qiymati.
const botNames = new Map();
async function resolveBotUsername(token, fallback = "", fetchFn = fetch) {
  if (botNames.has(token)) return botNames.get(token);
  try {
    const response = await fetchFn(`https://api.telegram.org/bot${token}/getMe`, { signal: AbortSignal.timeout(4000) });
    const name = (await response.json())?.result?.username;
    if (/^\w{4,40}$/.test(name || "")) {
      botNames.set(token, name);
      return name;
    }
  } catch {
    // tarmoq xatosi — quyidagi zaxira qiymat (xatoda token matnga tushmasin).
    console.error("[REFERRAL_BOT_NAME] getMe javob bermadi");
  }
  return fallback;
}

// Taklif qilingan do'stlar va har biridan tushgan bonus: eng ko'p bonus
// bergani yuqorida, tenglarda — oxirgi qo'shilgani.
async function listReferralFriends(request, referrerId, limit = 100) {
  const id = encodeURIComponent(String(referrerId));
  const [refs, rewards] = await Promise.all([
    request(`/referrals?referrer_id=eq.${id}&select=user_id,created_at&order=created_at.desc&limit=1000`),
    request(`/referral_rewards?referrer_id=eq.${id}&select=user_id,amount&order=id.desc&limit=1000`),
  ]);
  const friends = new Map();
  const get = (userId) => {
    const key = String(userId);
    if (!friends.has(key)) friends.set(key, { user_id: key, joined_at: null, earned: 0, topups: 0 });
    return friends.get(key);
  };
  for (const row of Array.isArray(refs) ? refs : []) get(row.user_id).joined_at = row.created_at;
  for (const row of Array.isArray(rewards) ? rewards : []) {
    const friend = get(row.user_id);
    friend.earned += Number(row.amount) || 0;
    friend.topups += 1;
  }
  const list = [...friends.values()]
    .sort((a, b) => b.earned - a.earned || String(b.joined_at || "").localeCompare(String(a.joined_at || "")))
    .slice(0, limit);
  if (!list.length) return [];

  const users = await request(`/bot_users?user_id=in.(${list.map((f) => f.user_id).join(",")})&select=user_id,username,first_name&limit=${list.length}`);
  const names = new Map((Array.isArray(users) ? users : []).map((u) => [String(u.user_id), u]));
  return list.map((f) => ({
    ...f,
    username: names.get(f.user_id)?.username || null,
    first_name: String(names.get(f.user_id)?.first_name || "").slice(0, 64),
  }));
}

// wallet_credit_topup natijasidagi mukofot: { userId, amount, percent, balance, friend } yoki null.
function referralRewardOf(result) {
  const reward = result?.referral;
  const amount = Number(reward?.amount) || 0;
  if (amount <= 0 || !/^\d{1,20}$/.test(String(reward.referrer_id || ""))) return null;
  return { userId: String(reward.referrer_id), amount, percent: Number(reward.percent) || null, balance: Number(reward.balance) || 0, friend: String(reward.friend || "").slice(0, 64) };
}

module.exports = {
  REFERRAL_CONFIG_KEY,
  REFERRAL_DEFAULTS,
  normalizeReferralConfig,
  parseReferralInput,
  loadReferralConfig,
  saveReferralConfig,
  parseReferralStart,
  referralLink,
  resolveBotUsername,
  listReferralFriends,
  referralRewardOf,
};
