// ---------------------------------------------------------------------------
// Admin amallari jurnali — tizim va foydalanuvchilardagi har bir admin
// o'zgarishi guruhga `#admin` xabari bo'lib boradi.
//
// Qayerga: ADMIN_LOG_CHAT_ID (env) bo'lsa — o'sha chat, bo'lmasa MAIN_GROUP_ID
// (bot.js / _shop-notify.js bilan bir xil default). Bo'sh qiymat — o'chiq.
//
// Kim: admin panel login/parol bilan ochiladi (bitta umumiy akkaunt), shuning
// uchun admin Telegram'dan aniqlansa (initData, api/miniapp.js) — @username,
// aniqlanmasa "Admin panel". Bot buyruqlarida — buyruqni yozgan admin.
//
// HECH QACHON yozilmaydi: API token qiymati, provayder kalitlari, Firstmail
// parollari, redeem kodlarning o'zi, foydalanuvchi balans qoldig'i (u faqat
// egasiga boradi — _shop-notify.js bilan bir xil qoida).
//
// describeAdminAction(action, ctx) — sof funksiya (testlanadi):
//   ctx = { body, data, target, actor }
//   → { text, userId } yoki null (bu amal jurnalga yozilmaydi).
// ---------------------------------------------------------------------------

const { enrichPremiumEmojis } = require("./_premium-emoji.js");

const DEFAULT_MAIN_GROUP_ID = "-1004434649076";

function cleanEnv(value) {
  return String(value ?? "").trim().replace(/^['"]|['"]$/g, "");
}

function resolveAuditChatId(env = process.env) {
  if (env.ADMIN_LOG_CHAT_ID !== undefined && env.ADMIN_LOG_CHAT_ID !== null) {
    const own = cleanEnv(env.ADMIN_LOG_CHAT_ID);
    if (own === "") return null;
    if (/^-?\d{1,20}$/.test(own)) return own;
  }
  const main = env.MAIN_GROUP_ID === undefined || env.MAIN_GROUP_ID === null
    ? DEFAULT_MAIN_GROUP_ID
    : cleanEnv(env.MAIN_GROUP_ID);
  return /^-?\d{1,20}$/.test(main) ? main : null;
}

function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function som(value) {
  const n = Number(value);
  return Number.isFinite(n) ? `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} so'm` : "—";
}

function short(value, max = 120) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Foydalanuvchi: @username, bo'lmasa ism (tg://user havola) + ID.
function userRef(user) {
  if (!user || !user.id) return "—";
  const id = esc(user.id);
  if (user.username) return `@${esc(user.username)} (<code>${id}</code>)`;
  const name = esc(short(user.first_name || "Foydalanuvchi", 40));
  return `<a href="tg://user?id=${id}">${name}</a> (<code>${id}</code>)`;
}

function actorLine(actor) {
  if (actor && actor.id) {
    const who = actor.username ? `@${esc(actor.username)}` : esc(short(actor.first_name || actor.id, 40));
    return `👮 Admin: ${who}${actor.via ? ` · ${esc(actor.via)}` : ""}`;
  }
  return `👮 Admin: ${esc((actor && actor.via) || "Admin panel")}`;
}

const LIMIT_LABELS = {
  full_info: "📋 To'liq ma'lumot",
  reset_pw: "🔐 Parolni tiklash",
};

const REDEEM_KIND_LABELS = {
  full_info: "📋 To'liq ma'lumot limiti",
  reset_pw: "🔐 Parolni tiklash limiti",
  balance: "💰 Balans",
  topup_bonus: "🎁 To'ldirish bonusi",
};

const SERVICE_LABELS = {
  device_logout: "🔐 Qurilmalardan chiqish",
  change_email: "📧 Email almashtirish",
  unbind: "🔗 Platformani uzish",
};

function limitLine(kind, delta, remaining) {
  const n = Number(delta);
  const sign = n > 0 ? `➕ <b>+${n}</b>` : `➖ <b>${n}</b>`;
  const rest = Number.isFinite(Number(remaining)) && remaining !== null && remaining !== undefined
    ? ` · qoldiq: <b>${esc(remaining)}</b> ta`
    : "";
  return `${LIMIT_LABELS[kind] || esc(kind)}: ${sign} ta${rest}`;
}

function onOff(on) {
  return on ? "✅ yoqildi" : "⛔ o'chirildi";
}

function itemId(id) {
  return id ? ` <code>#${esc(short(id, 40))}</code>` : "";
}

// Har bir amal uchun: { tags, lines, userId? } yoki null.
const DESCRIBERS = {
  // ------------------------------------------------ foydalanuvchilar
  user_block({ body, data, target }) {
    const blocked = data && typeof data.is_blocked === "boolean"
      ? data.is_blocked
      : body.blocked === true || body.blocked === "true";
    return {
      tags: [blocked ? "#blok" : "#blokdan_chiqarish"],
      lines: [blocked ? `⛔ ${userRef(target)} <b>bloklandi</b>` : `✅ ${userRef(target)} <b>blokdan chiqarildi</b>`],
      userId: target && target.id,
    };
  },

  update_user({ body, data, target }) {
    const lines = [];
    const fi = parseInt(body.full_info_amount, 10);
    const rp = parseInt(body.reset_pw_amount, 10);
    if (Number.isInteger(fi) && fi !== 0) lines.push(limitLine("full_info", fi, data && data.full_info_quota));
    if (Number.isInteger(rp) && rp !== 0) lines.push(limitLine("reset_pw", rp, data && data.reset_pw_quota));
    if (!lines.length) return null;
    return {
      tags: ["#limit"],
      lines: [`👤 ${userRef(target)} — limit o'zgartirildi`, ...lines],
      userId: target && target.id,
    };
  },

  wallet_adjust({ body, target }) {
    const delta = Number(String(body.delta ?? "").replace(/\s+/g, ""));
    if (!Number.isFinite(delta) || delta === 0) return null;
    return {
      tags: ["#balans", delta > 0 ? "#qoshish" : "#ayirish"],
      lines: [
        `👤 ${userRef(target)}`,
        delta > 0 ? `➕ Balansga qo'shildi: <b>${som(delta)}</b>` : `➖ Balansdan ayirildi: <b>${som(Math.abs(delta))}</b>`,
        body.note ? `📝 Izoh: ${esc(short(body.note, 200))}` : "",
      ],
      userId: target && target.id,
    };
  },

  wallet_refund({ body, data, target }) {
    const refunded = data && data.status === "refunded";
    return {
      tags: ["#balans", "#qaytarish"],
      lines: [
        target ? `👤 ${userRef(target)}` : "",
        `↩️ Buyurtma${itemId(body.order_id)} ${refunded ? "puli qaytarildi" : `holati: <b>${esc(data && data.status)}</b>`}`,
        data && data.amount ? `💵 Summa: <b>${som(data.amount)}</b>` : "",
        body.reason ? `📝 Sabab: ${esc(short(body.reason, 200))}` : "",
      ],
      userId: target && target.id,
    };
  },

  wallet_topup_confirm({ body, data, target }) {
    return {
      tags: ["#balans", "#qolda_tasdiq"],
      lines: [
        target ? `👤 ${userRef(target)}` : "",
        `✅ To'lov so'rovi${itemId(body.id)} qo'lda tasdiqlandi${data && data.status && data.status !== "credited" ? ` (holat: ${esc(data.status)})` : ""}`,
        `💵 Summa: <b>${som((data && data.amount) || body.amount)}</b>`,
      ],
      userId: target && target.id,
    };
  },

  // ------------------------------------------------ tizim sozlamalari
  update_settings({ data }) {
    const d = data || {};
    const lines = [];
    if (d.defaultFullinfoQuota !== undefined) lines.push(`📋 Yangi userga to'liq ma'lumot limiti: <b>${esc(d.defaultFullinfoQuota)}</b>`);
    if (d.defaultResetPwQuota !== undefined) lines.push(`🔐 Yangi userga parol tiklash limiti: <b>${esc(d.defaultResetPwQuota)}</b>`);
    return { tags: ["#sozlamalar"], lines: ["⚙️ Standart limitlar o'zgartirildi", ...lines] };
  },

  update_admins({ data }) {
    const ids = (data && Array.isArray(data.adminIds) ? data.adminIds : []).map((id) => `<code>${esc(id)}</code>`);
    return { tags: ["#sozlamalar", "#adminlar"], lines: ["👮 Adminlar ro'yxati yangilandi", ids.length ? ids.join(", ") : "—"] };
  },

  cabinet_groups_save({ data }) {
    const items = data && Array.isArray(data.items) ? data.items : [];
    return {
      tags: ["#sozlamalar", "#kabinet"],
      lines: [
        `🔗 Kabinetdagi foydali havolalar yangilandi (${items.length} ta)`,
        ...items.slice(0, 10).map((g) => `• ${esc(short(g.name, 40))}`),
      ],
    };
  },

  set_mandatory({ data }) {
    const g = (data && data.group) || {};
    return {
      tags: ["#sozlamalar", "#majburiy_guruh"],
      lines: [`📢 Majburiy guruh belgilandi: <b>${esc(short(g.title || g.id, 60))}</b>${g.username ? ` (@${esc(g.username)})` : ""}`],
    };
  },

  update_mandatory({ data }) {
    const on = Boolean(data && data.enabled);
    return {
      tags: ["#sozlamalar", "#majburiy_guruh"],
      lines: [`📢 Majburiy a'zolik ${onOff(on)}`],
    };
  },

  wallet_config_save() {
    return { tags: ["#sozlamalar", "#balans"], lines: ["💳 Balans (hamyon) sozlamalari o'zgartirildi"] };
  },

  wallet_provider_save() {
    // Kalitlar/tokenlar ataylab yozilmaydi.
    return { tags: ["#sozlamalar", "#tolov"], lines: ["🏦 To'lov provayderi sozlamalari o'zgartirildi"] };
  },

  // ------------------------------------------------ do'kon
  shop_fm_create({ body, data }) {
    const count = data && (data.created ?? (Array.isArray(data.items) ? data.items.length : data.item ? 1 : null));
    return {
      tags: ["#dokon", "#firstmail"],
      lines: [
        `📦 Firstmail qo'shildi${count ? `: <b>${esc(count)} ta</b>` : ""}`,
        body.price ? `💵 Narx: <b>${som(body.price)}</b>` : "",
      ],
    };
  },

  shop_fm_update({ body }) {
    return { tags: ["#dokon", "#firstmail"], lines: [`✏️ Firstmail${itemId(body.id)} tahrirlandi`] };
  },

  shop_fm_set_sold({ body }) {
    const sold = !(body.sold === false || body.sold === "false");
    return { tags: ["#dokon", "#firstmail"], lines: [`🏷 Firstmail${itemId(body.id)} ${sold ? "sotilgan deb belgilandi" : "sotuvga qaytarildi"}`] };
  },

  shop_fm_delete({ body }) {
    return { tags: ["#dokon", "#firstmail"], lines: [`🗑 Firstmail${itemId(body.id)} o'chirildi`] };
  },

  shop_dn_game_save({ body }) {
    return {
      tags: ["#dokon", "#donat"],
      lines: [
        `${body.id ? "✏️ O'yin tahrirlandi" : "🎮 Yangi o'yin qo'shildi"}: <b>${esc(short(body.name, 60))}</b>`,
        body.markup !== undefined && body.markup !== "" ? `📈 Ustama: <b>${esc(body.markup)}</b>` : "",
      ],
    };
  },

  shop_dn_game_delete({ body }) {
    return { tags: ["#dokon", "#donat"], lines: [`🗑 O'yin${itemId(body.id)} o'chirildi`] };
  },

  shop_dn_pack_save({ body, data }) {
    const game = data && data.game && data.game.name;
    return {
      tags: ["#dokon", "#donat"],
      lines: [
        `${body.id ? "✏️ Paket tahrirlandi" : "💎 Yangi paket qo'shildi"}: <b>${esc(short(body.name, 60))}</b>${game ? ` (${esc(short(game, 40))})` : ""}`,
        body.cost !== undefined && body.cost !== "" ? `💵 Tannarx: <b>${som(body.cost)}</b>` : "",
        body.markup !== undefined && body.markup !== "" ? `📈 Ustama: <b>${esc(body.markup)}</b>` : "",
      ],
    };
  },

  shop_dn_pack_delete({ body, data }) {
    const game = data && data.game && data.game.name;
    return { tags: ["#dokon", "#donat"], lines: [`🗑 Paket${itemId(body.id)} o'chirildi${game ? ` (${esc(short(game, 40))})` : ""}`] };
  },

  shop_lp_save({ body }) {
    return {
      tags: ["#dokon", "#limit_narx"],
      lines: [
        `${body.id ? "✏️ Limit paketi tahrirlandi" : "🏷 Yangi limit paketi"}: ${LIMIT_LABELS[body.kind] || esc(body.kind)} — <b>${esc(body.amount)} ta</b>`,
        body.price !== undefined ? `💵 Narx: <b>${som(body.price)}</b>` : "",
      ],
    };
  },

  shop_lp_delete({ body }) {
    return { tags: ["#dokon", "#limit_narx"], lines: [`🗑 Limit paketi${itemId(body.id)} o'chirildi`] };
  },

  shop_dl_save({ data }) {
    const svc = data && data.service;
    return {
      tags: ["#dokon", "#xizmat"],
      lines: [`💵 ${SERVICE_LABELS[svc] || esc(svc || "Xizmat")} narxi: <b>${som(data && data.price)}</b>`],
    };
  },

  shop_dl_toggle({ body, data }) {
    const svc = data && data.service;
    const on = body.enabled === true || body.enabled === "true" || body.enabled === 1 || body.enabled === "1";
    return {
      tags: ["#dokon", "#xizmat"],
      lines: [`${SERVICE_LABELS[svc] || esc(svc || "Xizmat")} ${onOff(on)}`],
    };
  },

  // Funksiyalar (boshqaruv paneli yoki admin panel): body.bot — qaysi bot.
  feature_toggle({ body, data }) {
    const d = data || {};
    return {
      tags: ["#funksiya", d.enabled ? "#yoqildi" : "#ochirildi"],
      lines: [
        `🎛 ${esc(d.title || body.feature)} ${onOff(d.enabled)}`,
        `🤖 Bot: <b>${d.shared ? "ikkala bot" : esc(d.botLabel || "—")}</b>`,
      ],
    };
  },

  // Mijoz izohi panelda o'zgartirildi (avval → keyin), o'chirildi yoki qaytarildi.
  review_update({ data, target }) {
    const { service, before = {}, after = {} } = data || {};
    const comment = (r) => (r.comment ? `«${esc(short(r.comment, 300))}»` : "izohsiz");
    return {
      tags: ["#izoh", "#tahrir"],
      lines: [
        `✏️ «${esc(service)}» xizmatidagi izoh tahrirlandi`,
        `👤 Foydalanuvchi: ${userRef(target)}`,
        before.rating !== after.rating ? `⭐ Baho: ${before.rating} → <b>${after.rating}</b>` : "",
        (before.comment || "") !== (after.comment || "") ? `💬 Avval: ${comment(before)}\n💬 Keyin: ${comment(after)}` : "",
      ],
      userId: target && target.id,
    };
  },

  review_delete({ data, target }) {
    const { service, after = {} } = data || {};
    return {
      tags: ["#izoh", after.hidden ? "#ochirildi" : "#qaytarildi"],
      lines: [
        `${after.hidden ? "🗑" : "↩️"} «${esc(service)}» xizmatidagi izoh ${after.hidden ? "o'chirildi" : "qaytarildi"}`,
        `👤 Foydalanuvchi: ${userRef(target)}`,
        `⭐ ${after.rating}/5${after.comment ? ` · «${esc(short(after.comment, 300))}»` : ""}`,
      ],
      userId: target && target.id,
    };
  },

  referral_save({ data }) {
    const c = (data && data.config) || {};
    return {
      tags: ["#referal", "#sozlama"],
      lines: [
        `🎁 Referal tizimi ${onOff(c.enabled)}`,
        `Taklif qilganga: <b>${esc(c.percent)}%</b> (${som(c.minTopup)}dan boshlab)`,
        `Yangi mijozga bir marta: <b>+${esc(c.welcomePercent)}%</b> (o'sha summadan boshlab)`,
      ],
    };
  },

  // ------------------------------------------------ redeem kodlar (kodning o'zi yozilmaydi)
  redeem_create({ body, data }) {
    const count = data && Array.isArray(data.codes) ? data.codes.length : parseInt(body.count, 10) || 1;
    const kind = body.kind;
    const amount = kind === "balance" ? som(body.amount) : kind === "topup_bonus" ? `${esc(body.amount)}%` : `${esc(body.amount)} ta`;
    return {
      tags: ["#redeem", "#yaratish"],
      lines: [
        `🎟 Redeem kod yaratildi: <b>${esc(count)} ta</b>`,
        `${REDEEM_KIND_LABELS[kind] || esc(kind)}: <b>${amount}</b> (har bir kishiga)`,
        body.max_uses ? `👥 Bitta kodni ishlata oladi: <b>${esc(body.max_uses)}</b> kishi` : "",
        body.expires_at ? `⏳ Muddati: <b>${esc(short(body.expires_at, 30))}</b>` : "",
        body.note ? `📝 ${esc(short(body.note, 120))}` : "",
      ],
    };
  },

  redeem_set_active({ body }) {
    const on = body.active === true || body.active === "true";
    return { tags: ["#redeem"], lines: [`🎟 Redeem kod${itemId(body.id)} ${onOff(on)}`] };
  },

  redeem_delete({ body }) {
    return { tags: ["#redeem"], lines: [`🗑 Redeem kod${itemId(body.id)} o'chirildi`] };
  },

  // ------------------------------------------------ ommaviy API tokenlar (token qiymati yozilmaydi)
  api_token_create({ body, data }) {
    const days = parseInt(body.days, 10);
    return {
      tags: ["#api", "#token"],
      lines: [
        `🔑 Yangi API token${itemId(data && data.id)}: <b>${esc(short(body.title || "nomsiz", 60))}</b>`,
        Number.isInteger(days) && days > 0 ? `⏳ Muddat: <b>${days} kun</b>` : "",
        body.owner_user_id ? `👤 Egasi: <code>${esc(body.owner_user_id)}</code>` : "",
      ],
    };
  },

  api_token_revoke({ body }) {
    return { tags: ["#api", "#token"], lines: [`⛔ API token${itemId(body.id)} bekor qilindi`] };
  },

  api_token_set_active({ body }) {
    const on = body.active === true || body.active === "true";
    return { tags: ["#api", "#token"], lines: [`🔑 API token${itemId(body.id)} ${onOff(on)}`] };
  },

  api_token_extend({ body, data }) {
    return {
      tags: ["#api", "#token"],
      lines: [`⏳ API token${itemId(body.id)} uzaytirildi${data && data.expires_at ? ` — <b>${esc(String(data.expires_at).slice(0, 10))}</b> gacha` : ""}`],
    };
  },

  api_token_set_expiry({ body, data }) {
    return {
      tags: ["#api", "#token"],
      lines: [`📅 API token${itemId(body.id)} muddati o'zgardi${data && data.expires_at ? ` — <b>${esc(String(data.expires_at).slice(0, 10))}</b>` : ""}`],
    };
  },

  api_token_owner({ body, data }) {
    const owner = data && data.owner_user_id;
    return {
      tags: ["#api", "#token"],
      lines: [`👤 API token${itemId(body.id)} egasi: ${owner ? `<code>${esc(owner)}</code>` : "olib tashlandi"}`],
    };
  },

  // ------------------------------------------------ bot buyruqlari (api/bot.js)
  bot_limit({ body, target }) {
    return {
      tags: ["#limit"],
      lines: [`👤 ${userRef(target)} — limit o'zgartirildi`, limitLine(body.kind, body.delta, body.remaining)],
      userId: target && target.id,
    };
  },

  bot_mandatory({ body }) {
    return {
      tags: ["#sozlamalar", "#majburiy_guruh"],
      lines: [`📢 Majburiy guruh belgilandi: <b>${esc(short(body.title || body.id, 60))}</b>${body.username ? ` (@${esc(body.username)})` : ""}`],
    };
  },

  bot_broadcast({ body }) {
    return {
      tags: ["#broadcast"],
      lines: [`📣 Ommaviy xabar yuborish boshlandi${body.audience ? ` — <b>${esc(body.audience)}</b> ta qabul qiluvchi` : ""}`],
    };
  },
};

const AUDITED_ACTIONS = Object.freeze(Object.keys(DESCRIBERS).filter((a) => !a.startsWith("bot_")));

// Amallar uchun user_id qayerda: body.user_id (yoki javobdagi user_id).
function auditTargetUserId(action, body, data) {
  if (data && /^\d{1,20}$/.test(String(data.user_id || ""))) return String(data.user_id);
  if (/^\d{1,20}$/.test(String(body && body.user_id ? body.user_id : "").trim())) return String(body.user_id).trim();
  return null;
}

function describeAdminAction(action, { body = {}, data = null, target = null, actor = null } = {}) {
  const describe = DESCRIBERS[action];
  if (!describe) return null;
  let entry;
  try {
    entry = describe({ body: body || {}, data: data || null, target, actor });
  } catch (e) {
    console.error("[ADMIN_AUDIT_DESCRIBE]", action, e && e.message);
    return null;
  }
  if (!entry) return null;
  const text = [
    ["#admin", ...(entry.tags || [])].join(" "),
    ...entry.lines.filter(Boolean),
    actorLine(actor),
  ].join("\n");
  return { text, userId: entry.userId ? String(entry.userId) : null };
}

// Guruhga yuborish (best effort). userId bo'lsa — "👤 Profilni ochish" tugmasi;
// user maxfiyligi tufayli tugma rad etilsa — tugmasiz qayta yuboriladi.
async function sendAdminAudit({ botToken, chatId, text, userId, fetchFn = fetch, timeoutMs = 4000 }) {
  if (!botToken || !chatId || !text) return false;
  const body = enrichPremiumEmojis(text);

  async function send(replyMarkup) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await fetchFn(`https://api.telegram.org/bot${botToken}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text: body,
          parse_mode: "HTML",
          disable_web_page_preview: true,
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        }),
        signal: controller ? controller.signal : undefined,
      });
      const json = await response.json().catch(() => null);
      return Boolean(json && json.ok);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  try {
    if (userId && /^\d{1,20}$/.test(String(userId))) {
      if (await send({ inline_keyboard: [[{ text: "👤 Profilni ochish", url: `tg://user?id=${userId}` }]] })) return true;
    }
    return await send(null);
  } catch (e) {
    console.error("[ADMIN_AUDIT_SEND]", e && e.message);
    return false;
  }
}

module.exports = {
  AUDITED_ACTIONS,
  auditTargetUserId,
  describeAdminAction,
  resolveAuditChatId,
  sendAdminAudit,
};
