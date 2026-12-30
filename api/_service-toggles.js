// ---------------------------------------------------------------------------
// Funksiyalarni yoqish/o'chirish — yagona manba. Boshqaruv paneli
// (api/control.js), admin panel (api/miniapp.js), bot (api/bot.js), kabinet
// (api/account.js) va ommaviy API (public-api.mjs) shu ro'yxat bilan ishlaydi.
//
// Beta va prod bitta Supabase'ni ishlatadi, shuning uchun holat har bir bot
// uchun alohida saqlanadi (majburiy kanal kabi):
//   bot_settings.key = "service_toggles:<bot_id>"
//   value = { <funksiya id>: true|false, ... }
// Yozuv yo'q yoki qiymat aniq `false` emas — funksiya yoqilgan hisoblanadi.
//
// Referal bundan mustasno: bonuslar SQL ichida hisoblanadi va ikkala bot uchun
// umumiy (bot_settings.referral_config.enabled) — shared: true.
//
// Env flag (JEBRAY_*_ENABLED) va JEBRAY_RESELLER_API_KEY bu yerda tekshirilmaydi —
// ular muhit darajasidagi shart bo'lib qoladi, bu esa uning ustidagi o'chirgich.
// ---------------------------------------------------------------------------
const SERVICE_TOGGLES_PREFIX = "service_toggles";
const TOGGLE_SERVICES = Object.freeze(["device_logout", "change_email", "unbind"]);

const FEATURE_GROUPS = Object.freeze([
  { id: "core", title: "Asosiy" },
  { id: "tools", title: "Bot funksiyalari" },
  { id: "services", title: "Pullik xizmatlar" },
  { id: "shop", title: "Do'kon va balans" },
  { id: "system", title: "Tizim" },
]);

// command: true — Telegram buyruqlar menyusida bor (o'zgarsa menyu yangilanadi).
const FEATURES = Object.freeze([
  { id: "bot", group: "core", title: "Butun bot", desc: "O'chirilsa faqat adminlar ishlata oladi", icon: "robot", danger: true },
  { id: "cabinet", group: "core", title: "Shaxsiy kabinet", desc: "Kabinet Mini App'i va tugmasi", icon: "person-badge" },
  { id: "mandatory", group: "core", title: "Majburiy a'zolik", desc: "Guruh/kanalga obuna tekshiruvi", icon: "megaphone" },
  { id: "server_check", group: "tools", title: "Server aniqlash", desc: "ID bo'yicha nickname va region", icon: "search", command: true },
  { id: "inline", group: "tools", title: "Inline rejim", desc: "Istalgan chatda @bot orqali tekshirish", icon: "at" },
  { id: "full_info", group: "tools", title: "To'liq ma'lumot", desc: "Akkauntning to'liq ma'lumoti", icon: "file-earmark-text", command: true },
  { id: "reset_pw", group: "tools", title: "Parolni tiklash", desc: "Email orqali parol tiklash", icon: "key", command: true },
  { id: "profile", group: "tools", title: "Profil", desc: "Profilim va akkaunt qo'shish", icon: "person" },
  { id: "ml_link", group: "tools", title: "Mobile Legends'ga ulash", desc: "O'yin akkauntini ulash va ko'rish", icon: "controller" },
  { id: "feedback", group: "tools", title: "Fikr va izohlar", desc: "Foydalanuvchi izohlari", icon: "chat-dots", command: true },
  { id: "device_logout", group: "services", title: "Qurilmalardan chiqish", desc: "Barcha qurilmalardan chiqarish", icon: "phone-flip", command: true },
  { id: "change_email", group: "services", title: "Email almashtirish", desc: "Moonton emailini almashtirish", icon: "envelope-arrow-up", command: true },
  { id: "unbind", group: "services", title: "Platformani uzish", desc: "Google, Facebook, TikTok...", icon: "link-45deg", command: true },
  { id: "reviews", group: "services", title: "Baho va izohlar", desc: "Xizmatdan keyin 1–5 yulduz so'rash", icon: "star" },
  { id: "shop_limits", group: "shop", title: "Limit sotuvi", desc: "Limit paketlari", icon: "lightning-charge" },
  { id: "shop_firstmail", group: "shop", title: "Firstmail sotuvi", desc: "Pochta do'koni", icon: "envelope" },
  { id: "topup", group: "shop", title: "Balansni to'ldirish", desc: "Yangi to'lovlar (boshlanganlari tugallanadi)", icon: "wallet2" },
  { id: "redeem", group: "shop", title: "Promo kod", desc: "Redeem kodlarni ishlatish", icon: "gift", command: true },
  { id: "referral", group: "shop", title: "Referal tizimi", desc: "Taklif bonuslari", icon: "people", shared: true },
  { id: "broadcast", group: "system", title: "Ommaviy xabar", desc: "/message orqali tarqatish", icon: "send" },
  { id: "public_api", group: "system", title: "Ommaviy API", desc: "/v1 so'rovlari (10 soniyagacha)", icon: "braces" },
]);
const FEATURE_IDS = Object.freeze(FEATURES.map((f) => f.id));

function getFeature(id) {
  return FEATURES.find((f) => f.id === id) || null;
}

function serviceTogglesKeyForBot(botId) {
  const id = String(botId || "").trim();
  return /^\d{3,20}$/.test(id) ? `${SERVICE_TOGGLES_PREFIX}:${id}` : SERVICE_TOGGLES_PREFIX;
}

function serviceTogglesKey(botToken) {
  return serviceTogglesKeyForBot(String(botToken || "").trim().split(":")[0]);
}

function normalizeServiceToggles(value) {
  const source = value && typeof value === "object" ? value : {};
  const out = {};
  for (const name of FEATURE_IDS) out[name] = source[name] !== false;
  return out;
}

async function readServiceToggles(request, key) {
  const rows = await request(`/bot_settings?key=eq.${encodeURIComponent(key)}&select=value&limit=1`);
  const value = Array.isArray(rows) && rows[0] ? rows[0].value : null;
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

// request(path, { method, body, prefer }) — Supabase REST yordamchisi.
// Xatoda xizmatlar yoqilgan deb olinadi: Supabase ishlamasa balans ham
// ishlamaydi va pul yechilmagan holda xizmat baribir bajarilmaydi.
async function loadServiceToggles(request, key) {
  try {
    return normalizeServiceToggles(await readServiceToggles(request, key));
  } catch (error) {
    console.error("[SERVICE_TOGGLES_LOAD]", error?.message || error);
    return normalizeServiceToggles(null);
  }
}

// Bitta qatorni ikki admin (yoki ikki panel) bir vaqtda o'zgartirsa, biri
// ikkinchisining o'zgarishini o'chirib yubormasin: yozuv faqat o'qilgan qiymat
// hali o'sha bo'lsa bajariladi, aks holda qayta o'qib, yana urinadi.
const SAVE_ATTEMPTS = 5;

async function saveServiceToggle(request, key, service, enabled) {
  const feature = getFeature(service);
  if (!feature || feature.shared) throw new Error("unknown_service");
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
    const stored = await readServiceToggles(request, key);
    const next = {};
    for (const name of FEATURE_IDS) {
      if (stored && typeof stored[name] === "boolean") next[name] = stored[name];
      else if (TOGGLE_SERVICES.includes(name)) next[name] = true;
    }
    next[service] = Boolean(enabled);
    const rows = stored
      ? await request(`/bot_settings?key=eq.${encodeURIComponent(key)}&value=eq.${encodeURIComponent(JSON.stringify(stored))}&select=value`, {
          method: "PATCH",
          prefer: "return=representation",
          body: { value: next, updated_at: new Date().toISOString() },
        })
      : await request("/bot_settings?on_conflict=key&select=value", {
          method: "POST",
          prefer: "resolution=ignore-duplicates,return=representation",
          body: { key, value: next },
        });
    if (Array.isArray(rows) && rows.length) return normalizeServiceToggles(next);
  }
  throw new Error("toggle_conflict");
}

module.exports = {
  SERVICE_TOGGLES_PREFIX,
  TOGGLE_SERVICES,
  FEATURES,
  FEATURE_GROUPS,
  FEATURE_IDS,
  getFeature,
  serviceTogglesKey,
  serviceTogglesKeyForBot,
  normalizeServiceToggles,
  readServiceToggles,
  loadServiceToggles,
  saveServiceToggle,
};
