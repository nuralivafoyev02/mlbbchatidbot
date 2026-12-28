// ---------------------------------------------------------------------------
// Shaxsiy kabinetdan kelgan xarid so'rovini do'kon egasiga yuborish.
//
// Bot ichidagi Firstmail xaridi bilan bir xil qoida (api/bot.js →
// notifyShopBuyRequest): so'rov do'kon egasiga boradi — SHOP_NOTIFY_CHAT_ID,
// aks holda @Ksava_org (api/_contact.js) bo'yicha bot_users dan topilgan chat. Egasiga
// yetib bormasa — zaxira sifatida ADMIN_IDS ga.
// ---------------------------------------------------------------------------

const { ADMIN_CONTACT_USERNAME, DEVELOPER_CONTACT_USERNAME } = require("./_contact.js");
const { enrichPremiumEmojis } = require("./_premium-emoji.js");
const DEFAULT_ADMIN_IDS = "7396686285,5081175125";
// bot.js dagi MAIN_GROUP_ID bilan bir xil: env yo'q bo'lsa — shu guruh, bo'sh bo'lsa — o'chiq.
const DEFAULT_MAIN_GROUP_ID = "-1004434649076";

function cleanEnv(value) {
  return String(value ?? "").trim().replace(/^['"]|['"]$/g, "");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatSom(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${String(Math.round(number)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} so'm` : "—";
}

function resolveShopNotifyConfig(env = process.env) {
  // Aloqa manzili env'dan emas — api/_contact.js.
  const support = ADMIN_CONTACT_USERNAME;

  const mainGroupId = env.MAIN_GROUP_ID === undefined || env.MAIN_GROUP_ID === null
    ? DEFAULT_MAIN_GROUP_ID
    : cleanEnv(env.MAIN_GROUP_ID);

  return {
    notifyChatId: /^-?\d{1,20}$/.test(cleanEnv(env.SHOP_NOTIFY_CHAT_ID)) ? cleanEnv(env.SHOP_NOTIFY_CHAT_ID) : null,
    developerChatId: /^-?\d{1,20}$/.test(cleanEnv(env.DEV_ALERT_CHAT_ID)) ? cleanEnv(env.DEV_ALERT_CHAT_ID) : null,
    developerUsername: DEVELOPER_CONTACT_USERNAME,
    mainGroupId: /^-?\d{1,20}$/.test(mainGroupId) ? mainGroupId : null,
    supportUsername: /^[A-Za-z0-9_]{3,32}$/.test(support) ? support : null,
    adminIds: cleanEnv(env.ADMIN_IDS || DEFAULT_ADMIN_IDS)
      .split(/[\s,]+/)
      .filter((id) => /^-?\d{1,20}$/.test(id)),
  };
}

const LIMIT_KIND_LABELS = {
  full_info: "📋 To'liq ma'lumot",
  reset_pw: "🔐 Parolni tiklash",
};

function buyerLine(user) {
  const buyer = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  return `👤 Xaridor: ${buyer} (<code>${escapeHtml(user.id)}</code>)`;
}

function buildLimitBuyText(user, item) {
  return [
    "#dokon_sorov #limit",
    "",
    "🛒 <b>Yangi xarid so'rovi — Limit</b> (shaxsiy kabinet)",
    "",
    buyerLine(user),
    `📦 Paket: <b>${escapeHtml(LIMIT_KIND_LABELS[item.kind] || item.kind)}</b> × <b>${escapeHtml(item.amount)}</b>${item.title ? ` — ${escapeHtml(item.title)}` : ""}`,
    `💰 Narx: <b>${escapeHtml(formatSom(item.price))}</b>`,
    `🆔 Paket ID: <code>${escapeHtml(item.id)}</code>`,
    "",
    "To'lovdan keyin limitni admin panel yoki bot buyrug'i orqali qo'shing.",
  ].join("\n");
}

function buildFirstmailBuyText(user, item, priceText) {
  return [
    "#dokon_sorov",
    "",
    "🛒 <b>Yangi xarid so'rovi — Firstmail</b> (shaxsiy kabinet)",
    "",
    buyerLine(user),
    `✉️ Pochta: <code>${escapeHtml(item.email)}</code>`,
    `💰 Narx: <b>${escapeHtml(priceText)}</b>`,
    `🆔 Mahsulot ID: <code>${escapeHtml(item.id)}</code>`,
    "",
    "Sotilgach admin paneldagi <b>Do'kon → Firstmail</b> bo'limida «Sotildi» tugmasini bosing.",
  ].join("\n");
}

// Balansdan to'langan (avtomatik bajarilgan) sotuv — egasiga ma'lumot uchun.
function buildWalletSaleText(user, { kind, item, orderId, price }) {
  const what = kind === "firstmail"
    ? `✉️ Pochta: <code>${escapeHtml(item.email)}</code>`
    : `📦 Paket: <b>${escapeHtml(LIMIT_KIND_LABELS[item.kind] || item.kind)}</b> × <b>${escapeHtml(item.amount)}</b>`;

  return [
    kind === "firstmail" ? "#sotuv #firstmail" : "#sotuv #limit",
    "",
    "✅ <b>Balansdan xarid — avtomatik bajarildi</b>",
    "",
    buyerLine(user),
    what,
    `💰 Summa: <b>${escapeHtml(formatSom(price))}</b>`,
    `🧾 Buyurtma: <code>#${escapeHtml(orderId)}</code>`,
    "",
    "Xatolik bo'lsa admin paneldagi <b>Balans</b> bo'limidan pulni qaytarish mumkin.",
  ].join("\n");
}

// Asosiy guruhga (MAIN_GROUP_ID) — kim nimani sotib olgani (bot ichidagi va
// kabinetdagi xarid uchun bir xil). Parol hech qachon yozilmaydi.
function buildMainGroupSaleText(user, { kind, item, price }) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  const what = kind === "firstmail"
    ? `<b>${escapeHtml(item.email)}</b> ni sotib oldi`
    : `<b>${escapeHtml(LIMIT_KIND_LABELS[item.kind] || item.kind)}</b> limitidan <b>${escapeHtml(item.amount)} ta</b> sotib oldi`;

  return [
    kind === "firstmail" ? "#sotuv #firstmail" : "#sotuv #limit",
    `${mention} ${what} — ${escapeHtml(formatSom(price))}.`,
  ].join("\n");
}

// Asosiy guruhga — kim balansini qancha summaga to'ldirgani. Balans
// qoldig'i yozilmaydi (faqat foydalanuvchining o'ziga boradi).
function buildMainGroupTopupText(user, amount) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  return [
    "#balans #toldirish",
    `💰 ${mention} balansini <b>${escapeHtml(formatSom(amount))}</b>ga to'ldirdi.`,
  ].join("\n");
}

// Asosiy guruhga — referal bonusi: kim kimni taklif qilgan va kimga qancha
// tushgani. bonus — do'stning shu to'ldirishdagi bonusi (topupBonusOf) yoki null.
function buildMainGroupReferralText(referrer, friend, { amount, reward, bonus = null }) {
  const mention = (user) => user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  const line = (user, item) =>
    `➕ ${mention(user)}: <b>+${escapeHtml(formatSom(item.amount))}</b>${item.percent ? ` (${escapeHtml(String(item.percent))}%)` : ""}`;
  return [
    "#balans #referal",
    `🎁 ${mention(referrer)} taklif qilgan ${mention(friend)} balansini <b>${escapeHtml(formatSom(amount))}</b>ga to'ldirdi.`,
    "",
    line(referrer, reward),
    bonus ? line(friend, bonus) : "",
  ].filter((row, i) => row || i === 2).join("\n");
}

// "ab***@gmail.com" — guruh va tarix uchun (to'liq email faqat egasiga).
function maskEmail(email) {
  const [local, domain] = String(email || "").split("@");
  if (!local || !domain) return "";
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

// Asosiy guruhga — kim "Qurilmalardan chiqish" xizmatidan foydalangani. Email yozilmaydi.
function buildMainGroupDeviceLogoutText(user, price) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  return [
    "#sotuv #device_logout",
    `🔐 ${mention} akkauntini barcha qurilmalardan chiqardi — <b>${escapeHtml(formatSom(price))}</b>.`,
  ].join("\n");
}

const DEVICE_LOGOUT_DONE_TEXT = {
  uz: (d) => [
    "✅ <b>Barcha qurilmalardan chiqildi</b>",
    "",
    `📧 Akkaunt: <code>${d.email}</code>`,
    `💳 Balansdan yechildi: <b>${d.price}</b>`,
    `💰 Qoldiq: <b>${d.balance}</b>`,
    "",
    "Endi akkauntga faqat siz kira olasiz. Xavfsizlik uchun Moonton parolingizni ham almashtirib qo'ying.",
  ],
  ru: (d) => [
    "✅ <b>Выполнен выход со всех устройств</b>",
    "",
    `📧 Аккаунт: <code>${d.email}</code>`,
    `💳 Списано с баланса: <b>${d.price}</b>`,
    `💰 Остаток: <b>${d.balance}</b>`,
    "",
    "Теперь войти в аккаунт можете только вы. Для безопасности смените и пароль Moonton.",
  ],
  en: (d) => [
    "✅ <b>Logged out of all devices</b>",
    "",
    `📧 Account: <code>${d.email}</code>`,
    `💳 Charged from balance: <b>${d.price}</b>`,
    `💰 Balance left: <b>${d.balance}</b>`,
    "",
    "Only you can sign in to the account now. For safety, change your Moonton password as well.",
  ],
  id: (d) => [
    "✅ <b>Berhasil keluar dari semua perangkat</b>",
    "",
    `📧 Akun: <code>${d.email}</code>`,
    `💳 Dipotong dari saldo: <b>${d.price}</b>`,
    `💰 Sisa saldo: <b>${d.balance}</b>`,
    "",
    "Sekarang hanya kamu yang bisa masuk ke akun ini. Demi keamanan, ganti juga password Moonton kamu.",
  ],
  mn: (d) => [
    "✅ <b>Бүх төхөөрөмжөөс гарлаа</b>",
    "",
    `📧 Аккаунт: <code>${d.email}</code>`,
    `💳 Үлдэгдлээс суутгасан: <b>${d.price}</b>`,
    `💰 Үлдэгдэл: <b>${d.balance}</b>`,
    "",
    "Одоо аккаунтад зөвхөн та нэвтэрч чадна. Аюулгүй байдлын үүднээс Moonton нууц үгээ бас солиорой.",
  ],
};

function buildDeviceLogoutDoneText(lang, { email, price, balance }) {
  const unit = (!lang || lang === "uz") ? "so'm" : lang === "ru" ? "сум" : "UZS";
  const fmt = (v) => `${String(Math.max(0, Math.round(Number(v) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ${unit}`;
  return (DEVICE_LOGOUT_DONE_TEXT[lang] || DEVICE_LOGOUT_DONE_TEXT.uz)({
    email: escapeHtml(email),
    price: fmt(price),
    balance: fmt(balance),
  }).join("\n");
}

// Admin panel → Balans: admin qo'lda pul qo'shganda (bonus, kompensatsiya…).
function buildMainGroupAdminCreditText(user, amount) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  return [
    "#balans #admin",
    `💰 ${mention} balansiga admin tomonidan <b>${escapeHtml(formatSom(amount))}</b> qo'shildi.`,
  ].join("\n");
}

// Asosiy guruhga — kim qaysi redeem kodini ishlatib nima olgani.
// result — redeem_apply natijasi: { code, kind, amount, max_bonus? }.
function buildMainGroupRedeemText(user, result, displayCode = result.code) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  const amount = Number(result.amount) || 0;
  const gift =
    result.kind === "balance"
      ? `balansiga <b>+${escapeHtml(formatSom(amount))}</b>`
      : result.kind === "topup_bonus"
        ? `keyingi to'ldirishga <b>+${amount}%</b> bonus` +
          (result.max_bonus ? ` (ko'pi bilan ${escapeHtml(formatSom(result.max_bonus))})` : "")
        : `«${result.kind === "reset_pw" ? "Parolni tiklash" : "To'liq ma'lumot"}» limitiga <b>+${amount} ta</b>`;
  return [
    "#redeem",
    `🎟 ${mention} <code>${escapeHtml(displayCode)}</code> kodini ishga tushirib, ${gift} oldi.`,
  ].join("\n");
}

// Asosiy guruhga — kim "Email almashtirish" xizmatidan foydalangani. Email yozilmaydi.
function buildMainGroupChangeEmailText(user, price) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  return [
    "#sotuv #change_email",
    `✉️ ${mention} akkaunt emailini almashtirdi — <b>${escapeHtml(formatSom(price))}</b>.`,
  ].join("\n");
}

const CHANGE_EMAIL_DONE_TEXT = {
  uz: (d) => [
    "✅ <b>Akkaunt emaili almashtirildi</b>",
    "",
    `📤 Eski email: <code>${d.oldEmail}</code>`,
    `📥 Yangi email: <code>${d.newEmail}</code>`,
    `💳 Balansdan yechildi: <b>${d.price}</b>`,
    `💰 Qoldiq: <b>${d.balance}</b>`,
    "",
    "Endi akkauntga yangi email orqali kiriladi. Yangi emailga kirish ma'lumotlarini hech kimga bermang.",
  ],
  ru: (d) => [
    "✅ <b>Email аккаунта изменён</b>",
    "",
    `📤 Старый email: <code>${d.oldEmail}</code>`,
    `📥 Новый email: <code>${d.newEmail}</code>`,
    `💳 Списано с баланса: <b>${d.price}</b>`,
    `💰 Остаток: <b>${d.balance}</b>`,
    "",
    "Теперь вход в аккаунт — через новый email. Никому не передавайте доступ к нему.",
  ],
  en: (d) => [
    "✅ <b>Account email changed</b>",
    "",
    `📤 Old email: <code>${d.oldEmail}</code>`,
    `📥 New email: <code>${d.newEmail}</code>`,
    `💳 Charged from balance: <b>${d.price}</b>`,
    `💰 Balance left: <b>${d.balance}</b>`,
    "",
    "Sign in with the new email from now on. Never share access to it.",
  ],
  id: (d) => [
    "✅ <b>Email akun berhasil diganti</b>",
    "",
    `📤 Email lama: <code>${d.oldEmail}</code>`,
    `📥 Email baru: <code>${d.newEmail}</code>`,
    `💳 Dipotong dari saldo: <b>${d.price}</b>`,
    `💰 Sisa saldo: <b>${d.balance}</b>`,
    "",
    "Mulai sekarang masuk ke akun dengan email baru. Jangan pernah berikan akses email itu kepada siapa pun.",
  ],
  mn: (d) => [
    "✅ <b>Аккаунтын имэйл солигдлоо</b>",
    "",
    `📤 Хуучин имэйл: <code>${d.oldEmail}</code>`,
    `📥 Шинэ имэйл: <code>${d.newEmail}</code>`,
    `💳 Үлдэгдлээс суутгасан: <b>${d.price}</b>`,
    `💰 Үлдэгдэл: <b>${d.balance}</b>`,
    "",
    "Одооноос аккаунтад шинэ имэйлээр нэвтэрнэ. Имэйлийнхээ нэвтрэх эрхийг хэнд ч бүү өгөөрэй.",
  ],
};

function buildChangeEmailDoneText(lang, { oldEmail, newEmail, price, balance }) {
  const unit = (!lang || lang === "uz") ? "so'm" : lang === "ru" ? "сум" : "UZS";
  const fmt = (v) => `${String(Math.max(0, Math.round(Number(v) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ${unit}`;
  return (CHANGE_EMAIL_DONE_TEXT[lang] || CHANGE_EMAIL_DONE_TEXT.uz)({
    oldEmail: escapeHtml(oldEmail || "—"),
    newEmail: escapeHtml(newEmail || "—"),
    price: fmt(price),
    balance: fmt(balance),
  }).join("\n");
}

// Asosiy guruhga — kim "Platformani uzish" xizmatidan foydalangani. Email yozilmaydi.
function buildMainGroupUnbindText(user, platform, price) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  return [
    "#sotuv #unbind",
    `🔗 ${mention} akkauntidan ${platform ? `<b>${escapeHtml(platform)}</b> platformasini` : "platformani"} uzdi — <b>${escapeHtml(formatSom(price))}</b>.`,
  ].join("\n");
}

const UNBIND_DONE_TEXT = {
  uz: (d) => [
    "✅ <b>Platforma akkauntdan uzildi</b>",
    "",
    `🔗 Platforma: <b>${d.platform}</b>`,
    `📧 Akkaunt: <code>${d.email}</code>`,
    `💳 Balansdan yechildi: <b>${d.price}</b>`,
    `💰 Qoldiq: <b>${d.balance}</b>`,
    "",
    "Endi bu platforma orqali akkauntga kirib bo'lmaydi. Moonton email va parolingizni saqlab qo'ying.",
  ],
  ru: (d) => [
    "✅ <b>Платформа отвязана от аккаунта</b>",
    "",
    `🔗 Платформа: <b>${d.platform}</b>`,
    `📧 Аккаунт: <code>${d.email}</code>`,
    `💳 Списано с баланса: <b>${d.price}</b>`,
    `💰 Остаток: <b>${d.balance}</b>`,
    "",
    "Войти в аккаунт через эту платформу больше нельзя. Сохраните email и пароль Moonton.",
  ],
  en: (d) => [
    "✅ <b>Platform unlinked from the account</b>",
    "",
    `🔗 Platform: <b>${d.platform}</b>`,
    `📧 Account: <code>${d.email}</code>`,
    `💳 Charged from balance: <b>${d.price}</b>`,
    `💰 Balance left: <b>${d.balance}</b>`,
    "",
    "This platform can no longer be used to sign in. Keep your Moonton email and password safe.",
  ],
  id: (d) => [
    "✅ <b>Platform dilepas dari akun</b>",
    "",
    `🔗 Platform: <b>${d.platform}</b>`,
    `📧 Akun: <code>${d.email}</code>`,
    `💳 Dipotong dari saldo: <b>${d.price}</b>`,
    `💰 Sisa saldo: <b>${d.balance}</b>`,
    "",
    "Platform ini tidak bisa lagi dipakai untuk masuk ke akun. Simpan baik-baik email dan password Moonton kamu.",
  ],
  mn: (d) => [
    "✅ <b>Платформ аккаунтаас салгагдлаа</b>",
    "",
    `🔗 Платформ: <b>${d.platform}</b>`,
    `📧 Аккаунт: <code>${d.email}</code>`,
    `💳 Үлдэгдлээс суутгасан: <b>${d.price}</b>`,
    `💰 Үлдэгдэл: <b>${d.balance}</b>`,
    "",
    "Энэ платформоор аккаунтад нэвтрэх боломжгүй боллоо. Moonton имэйл, нууц үгээ сайн хадгалаарай.",
  ],
};

function buildUnbindDoneText(lang, { email, platform, price, balance }) {
  const unit = (!lang || lang === "uz") ? "so'm" : lang === "ru" ? "сум" : "UZS";
  const fmt = (v) => `${String(Math.max(0, Math.round(Number(v) || 0))).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} ${unit}`;
  return (UNBIND_DONE_TEXT[lang] || UNBIND_DONE_TEXT.uz)({
    email: escapeHtml(email || "—"),
    platform: escapeHtml(platform || "—"),
    price: fmt(price),
    balance: fmt(balance),
  }).join("\n");
}

// bonus — { amount, percent } (redeem kodidagi top-up bonusi), bo'lmasa null.
function buildTopupCreditedText(amount, balance, bonus = null) {
  const bonusAmount = Number(bonus?.amount) || 0;
  return [
    "✅ <b>Balans to'ldirildi</b>",
    "",
    `➕ Tushgan summa: <b>${escapeHtml(formatSom(amount))}</b>`,
    bonusAmount > 0
      ? `🎁 Bonus${bonus.percent ? ` (${escapeHtml(String(bonus.percent))}%)` : ""}: <b>+${escapeHtml(formatSom(bonusAmount))}</b>`
      : "",
    `💳 Joriy balans: <b>${escapeHtml(formatSom(balance))}</b>`,
  ].filter(Boolean).join("\n");
}

// Taklif qilgan odamga: do'sti balansini to'ldirdi (supabase/036). Do'stning
// ismi aytiladi, to'lov summasi — yo'q.
function buildReferralRewardText(reward) {
  return [
    "🎁 <b>Referal bonusi</b>",
    "",
    reward.friend
      ? `Do'stingiz <b>${escapeHtml(reward.friend)}</b> balansini to'ldirdi va sizga bonus berildi.`
      : "Siz taklif qilgan do'stingiz balansini to'ldirdi va sizga bonus berildi.",
    `➕ Sizga${reward.percent ? ` (${escapeHtml(String(reward.percent))}%)` : ""}: <b>+${escapeHtml(formatSom(reward.amount))}</b>`,
    `💳 Joriy balans: <b>${escapeHtml(formatSom(reward.balance))}</b>`,
  ].join("\n");
}

function topupBonusOf(result) {
  const amount = Number(result?.bonus) || 0;
  return amount > 0 ? { amount, percent: Number(result.bonus_percent) || null } : null;
}

// deps: { botToken, requestFn (Supabase REST), fetchFn? }
function createShopNotifier({ botToken, requestFn, fetchFn = fetch, env = process.env } = {}) {
  const config = resolveShopNotifyConfig(env);

  async function telegramSend(chatId, text, replyMarkup) {
    const response = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    const data = await response.json().catch(() => null);
    return Boolean(data && data.ok);
  }

  async function sendTo(chatId, text, buyerId) {
    // tg://user tugmasi xaridorning maxfiylik sozlamasi sabab rad etilishi mumkin.
    const button = { inline_keyboard: [[{ text: "💬 Xaridorga yozish", url: `tg://user?id=${buyerId}` }]] };

    try {
      if (await telegramSend(chatId, text, button)) return true;
      return await telegramSend(chatId, text, null);
    } catch (error) {
      console.error("[SHOP_NOTIFY_SEND]", chatId, error?.message);
      return false;
    }
  }

  async function findChatIdByUsername(username) {
    if (!username || typeof requestFn !== "function") {
      return null;
    }

    try {
      const rows = await requestFn(
        `/bot_users?username=ilike.${encodeURIComponent(username)}&select=user_id,chat_id,username&limit=5`
      );
      const match = (Array.isArray(rows) ? rows : []).find(
        (row) => String(row.username || "").toLowerCase() === username.toLowerCase()
      );
      const chatId = match ? String(match.chat_id || match.user_id || "") : "";
      return /^-?\d{1,20}$/.test(chatId) ? chatId : null;
    } catch (error) {
      console.error("[SHOP_NOTIFY_LOOKUP]", error?.message);
      return null;
    }
  }

  async function resolveOwnerChatId() {
    return config.notifyChatId || findChatIdByUsername(config.supportUsername);
  }

  // Texnik ogohlantirishlar (Jebray xatolari) — do'kon egasiga emas, dasturchiga:
  // DEV_ALERT_CHAT_ID, aks holda @vafoyev_n bo'yicha bot_users dan topilgan chat.
  // Yetib bormasa — zaxira sifatida ADMIN_IDS ga.
  async function notifyDeveloper(text, userId) {
    if (!botToken) {
      return false;
    }

    const developer = config.developerChatId || (await findChatIdByUsername(config.developerUsername));

    if (developer && (await sendTo(developer, text, userId))) {
      return true;
    }

    let delivered = false;
    for (const adminId of config.adminIds) {
      if (await sendTo(adminId, text, userId)) delivered = true;
    }
    return delivered;
  }

  async function notify(text, buyerId) {
    if (!botToken) {
      return false;
    }

    const owner = await resolveOwnerChatId();

    if (owner && (await sendTo(owner, text, buyerId))) {
      return true;
    }

    let delivered = false;
    for (const adminId of config.adminIds) {
      if (await sendTo(adminId, text, buyerId)) delivered = true;
    }
    return delivered;
  }

  // Asosiy guruhga — "👤 Profilni ochish" tugmasi bilan; tg://user tugmasini
  // xaridorning maxfiylik sozlamasi rad etsa — tugmasiz.
  async function notifyMainGroup(text, buyerId) {
    if (!botToken || !config.mainGroupId) {
      return false;
    }

    const button = { inline_keyboard: [[{ text: "👤 Profilni ochish", url: `tg://user?id=${buyerId}` }]] };
    const body = enrichPremiumEmojis(text);

    try {
      if (await telegramSend(config.mainGroupId, body, button)) return true;
      return await telegramSend(config.mainGroupId, body, null);
    } catch (error) {
      console.error("[SHOP_MAIN_GROUP_NOTIFY]", error?.message);
      return false;
    }
  }

  // Referal bonusi berildi. credit — { user_id, amount, bonus, bonus_percent },
  // reward — referralRewardOf(). Tugma taklif qilgan odam profilini ochadi.
  async function notifyMainGroupReferral(reward, credit) {
    if (!botToken || !config.mainGroupId) return false;
    const friendId = String(credit.user_id);
    let rows = null;
    try {
      rows = await requestFn(`/bot_users?user_id=in.(${encodeURIComponent(reward.userId)},${encodeURIComponent(friendId)})&select=user_id,username,first_name`);
    } catch (error) {
      console.error("[REFERRAL_GROUP_USERS]", error?.message);
    }
    const who = (id) => ({ ...(Array.isArray(rows) ? rows : []).find((row) => String(row.user_id) === id), id });
    return notifyMainGroup(
      buildMainGroupReferralText(who(reward.userId), who(friendId), { amount: credit.amount, reward, bonus: topupBonusOf(credit) }),
      reward.userId
    );
  }

  return {
    notifyMainGroupReferral,
    supportUsername: config.supportUsername,
    notify,
    notifyDeveloper,
    notifyMainGroup,
  };
}

module.exports = {
  LIMIT_KIND_LABELS,
  buildFirstmailBuyText,
  buildLimitBuyText,
  buildMainGroupSaleText,
  buildChangeEmailDoneText,
  buildDeviceLogoutDoneText,
  buildUnbindDoneText,
  buildMainGroupUnbindText,
  buildMainGroupChangeEmailText,
  buildMainGroupDeviceLogoutText,
  buildMainGroupAdminCreditText,
  buildMainGroupTopupText,
  buildMainGroupReferralText,
  buildTopupCreditedText,
  topupBonusOf,
  buildReferralRewardText,
  buildMainGroupRedeemText,
  maskEmail,
  buildWalletSaleText,
  createShopNotifier,
  resolveShopNotifyConfig,
};
