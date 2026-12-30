// ---------------------------------------------------------------------------
// Pullik xizmatlar bahosi va izohlari (supabase/038_service_reviews.sql).
//
// 1. Xizmat muvaffaqiyatli tugadi → api/account.js askForReview(): qator
//    yoziladi va bot chatiga 1–5 yulduzli tugmalar boradi.
// 2. Baho, izoh va anonimlik tugmalari → api/bot.js (handleReviewCallback).
// 3. Izohlar xizmat Mini App'ining pastida ko'rinadi (api/_reviews-widget.js);
//    o'sha yerdagi "Baholash" tugmasi ham baho qo'yadi (submitReview).
//
// Har bir foydalanish — alohida qator. 038 qo'llanmagan bo'lsa qator yozilmaydi
// va hech narsa so'ralmaydi: xizmatning o'zi bunga bog'liq emas.
// ---------------------------------------------------------------------------
const { decorateReplyMarkup, plainReplyMarkup } = require("./_tg-buttons.js");
const { enrichPremiumEmojis } = require("./_premium-emoji.js");

const REVIEW_SERVICES = Object.freeze(["device_logout", "change_email", "unbind"]);
const REVIEW_COMMENT_MAX = 500;
const REVIEW_PAGE = 10;
const REVIEW_MODE_PREFIX = "rvc:";

const TEXTS = Object.freeze({
  uz: {
    device_logout: "Qurilmalardan chiqish",
    change_email: "Pochta almashtirish",
    unbind: "Platformani uzish",
    invite: "Botimiz xizmat sifatini yaxshilash maqsadida oxirgi marta foydalangan xizmatingizni baholashingizni so'raymiz ☺️\n\nSizdan 1 daqiqa, bizdan yanada yaxshi natijalar 🤓",
    ask: "⭐ <b>«{service}» xizmatini baholang</b>\n\nQancha ko'p yulduz — shuncha yaxshi.",
    rated: "{stars}\n<b>«{service}»</b> xizmatiga <b>{rating}/5</b> baho berdingiz. Rahmat!",
    ask_comment: "💬 Shu xabarga reply qilib izoh yozib ketsangiz xursand bo'lamiz.",
    skip: "O'tkazib yuborish",
    anon_on: "🙈 Anonim: yoqilgan",
    anon_off: "👤 Anonim: o'chirilgan",
    thanks: "✅ Izohingiz qabul qilindi. Rahmat!",
    too_long: "Izoh {max} belgidan oshmasin. Qisqaroq yozib yuboring.",
    failed: "⚠️ Saqlab bo'lmadi. Birozdan keyin qayta urinib ko'ring.",
  },
  ru: {
    device_logout: "Выход с устройств",
    change_email: "Смена почты",
    unbind: "Отвязка платформы",
    invite: "Чтобы сделать сервис нашего бота лучше, просим вас оценить услугу, которой вы пользовались в последний раз ☺️\n\nС вас 1 минута, с нас ещё лучшие результаты 🤓",
    ask: "⭐ <b>Оцените услугу «{service}»</b>\n\nЧем больше звёзд, тем лучше.",
    rated: "{stars}\nВы оценили услугу <b>«{service}»</b> на <b>{rating}/5</b>. Спасибо!",
    ask_comment: "💬 Будем рады, если вы ответите на это сообщение и оставите отзыв.",
    skip: "Пропустить",
    anon_on: "🙈 Анонимно: вкл",
    anon_off: "👤 Анонимно: выкл",
    thanks: "✅ Ваш отзыв принят. Спасибо!",
    too_long: "Отзыв не должен быть длиннее {max} символов. Отправьте текст покороче.",
    failed: "⚠️ Не удалось сохранить. Попробуйте ещё раз чуть позже.",
  },
  en: {
    device_logout: "Device logout",
    change_email: "Email change",
    unbind: "Platform unlink",
    invite: "To make our bot better, we'd like to ask you to rate the service you used last ☺️\n\n1 minute from you, even better results from us 🤓",
    ask: "⭐ <b>Rate the “{service}” service</b>\n\nMore stars means better.",
    rated: "{stars}\nYou rated <b>“{service}”</b> <b>{rating}/5</b>. Thank you!",
    ask_comment: "💬 We'd be happy if you reply to this message with a comment.",
    skip: "Skip",
    anon_on: "🙈 Anonymous: on",
    anon_off: "👤 Anonymous: off",
    thanks: "✅ Your comment was saved. Thank you!",
    too_long: "Comments can be up to {max} characters. Please send a shorter one.",
    failed: "⚠️ Could not save it. Please try again a little later.",
  },
  id: {
    device_logout: "Keluar perangkat",
    change_email: "Ganti email",
    unbind: "Lepas platform",
    invite: "Untuk meningkatkan kualitas layanan bot kami, mohon beri nilai layanan yang terakhir kamu gunakan ☺️\n\n1 menit darimu, hasil yang lebih baik dari kami 🤓",
    ask: "⭐ <b>Beri nilai layanan “{service}”</b>\n\nMakin banyak bintang, makin bagus.",
    rated: "{stars}\nKamu memberi <b>“{service}”</b> nilai <b>{rating}/5</b>. Terima kasih!",
    ask_comment: "💬 Kami akan senang kalau kamu membalas pesan ini dengan komentar.",
    skip: "Lewati",
    anon_on: "🙈 Anonim: aktif",
    anon_off: "👤 Anonim: nonaktif",
    thanks: "✅ Komentar kamu sudah disimpan. Terima kasih!",
    too_long: "Komentar maksimal {max} karakter. Kirim yang lebih pendek.",
    failed: "⚠️ Gagal menyimpan. Coba lagi sebentar lagi.",
  },
  mn: {
    device_logout: "Төхөөрөмжөөс гарах",
    change_email: "Имэйл солих",
    unbind: "Платформ салгах",
    invite: "Ботынхоо үйлчилгээг сайжруулахын тулд таны хамгийн сүүлд ашигласан үйлчилгээг үнэлж өгөхийг хүсэж байна ☺️\n\nТанаас 1 минут, биднээс улам сайн үр дүн 🤓",
    ask: "⭐ <b>«{service}» үйлчилгээг үнэлнэ үү</b>\n\nОд олон байх тусам сайн.",
    rated: "{stars}\nТа <b>«{service}»</b> үйлчилгээг <b>{rating}/5</b> гэж үнэллээ. Баярлалаа!",
    ask_comment: "💬 Энэ мессежид хариулж сэтгэгдлээ бичвэл бид баяртай байх болно.",
    skip: "Алгасах",
    anon_on: "🙈 Нэргүй: асаалттай",
    anon_off: "👤 Нэргүй: унтраалттай",
    thanks: "✅ Таны сэтгэгдлийг хүлээн авлаа. Баярлалаа!",
    too_long: "Сэтгэгдэл {max} тэмдэгтээс хэтрэхгүй байх ёстой. Богинохон бичнэ үү.",
    failed: "⚠️ Хадгалж чадсангүй. Түр хүлээгээд дахин оролдоно уу.",
  },
});

function reviewText(lang, key, vars = {}) {
  const map = TEXTS[lang] || TEXTS.uz;
  return map[key].replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ""));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const starsOf = (rating) => "⭐".repeat(rating);

// --- Tugmalar ---------------------------------------------------------------
// rv:<id>:<1-5> — baho; rva:<id>:<0|1> — anonimlik; rvs:<id> — izohsiz tugatish.
function ratingKeyboard(reviewId) {
  return {
    inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: `⭐ ${n}`, callback_data: `rv:${reviewId}:${n}` }))],
  };
}

function commentKeyboard(lang, reviewId, anonymous) {
  return {
    inline_keyboard: [
      [{ text: reviewText(lang, anonymous ? "anon_on" : "anon_off"), callback_data: `rva:${reviewId}:${anonymous ? 0 : 1}` }],
      [{ text: reviewText(lang, "skip"), callback_data: `rvs:${reviewId}` }],
    ],
  };
}

function parseReviewCallback(data) {
  const match = /^(rv|rva|rvs):(\d{1,18})(?::(\d))?$/.exec(String(data || ""));
  if (!match) return null;
  const [, kind, id, value] = match;
  if (kind === "rv") return /^[1-5]$/.test(value || "") ? { kind: "rate", id, rating: Number(value) } : null;
  if (kind === "rva") return /^[01]$/.test(value || "") ? { kind: "anonymous", id, anonymous: value === "1" } : null;
  return value === undefined ? { kind: "skip", id } : null;
}

function parseReviewMode(mode) {
  return /^rvc:(\d{1,18})$/.exec(String(mode || ""))?.[1] || null;
}

// Izoh so'rovining o'ziga reply: tugmasidagi raqamdan qaysi baho ekani ma'lum —
// rejim muddati (15 daqiqa) o'tgan bo'lsa ham izoh qabul qilinadi.
function parseReviewReply(message) {
  const buttons = message?.reply_to_message?.reply_markup?.inline_keyboard?.flat() || [];
  return buttons.map((b) => parseReviewCallback(b.callback_data)).find((a) => a?.kind === "anonymous")?.id || null;
}

// Izoh hammaga ko'rinadi: ichida yozilgan email yashiriladi.
function cleanComment(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/([^\s@]{1,2})[^\s@]*@([^\s@]+\.[^\s@]+)/g, "$1***@$2")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

// ID + server yoki kod kabi faqat raqamli xabar izoh emas — odam boshqa
// funksiyaga o'tgan.
function looksLikeComment(text) {
  return /\p{L}|\p{Extended_Pictographic}/u.test(String(text || "").replace(/\d/g, ""));
}

// --- Baza (request — Supabase REST: (path, { method, body, prefer })) --------
const RETURN_ROW = "return=representation";
const firstRow = (rows) => (Array.isArray(rows) ? rows[0] : null) || null;

async function createReview(request, user, service) {
  if (!REVIEW_SERVICES.includes(service)) return null;
  const row = firstRow(await request("/service_reviews?select=id", {
    method: "POST",
    prefer: RETURN_ROW,
    body: { service, user_id: String(user.id), first_name: String(user.first_name || "").trim().slice(0, 64) || null },
  }));
  return row?.id ? String(row.id) : null;
}

// Faqat o'ziniki va faqat bir marta: aks holda null.
async function saveRating(request, userId, reviewId, rating, comment = "") {
  return firstRow(await request(`/service_reviews?id=eq.${reviewId}&user_id=eq.${encodeURIComponent(String(userId))}&rating=is.null&select=id,service,rating`, {
    method: "PATCH",
    prefer: RETURN_ROW,
    body: { rating, rated_at: new Date().toISOString(), ...(comment ? { comment } : {}) },
  }));
}

async function saveComment(request, userId, reviewId, comment) {
  return firstRow(await request(`/service_reviews?id=eq.${reviewId}&user_id=eq.${encodeURIComponent(String(userId))}&rating=not.is.null&comment=is.null&select=id,service,rating`, {
    method: "PATCH",
    prefer: RETURN_ROW,
    body: { comment },
  }));
}

// Mini App'dan baholash: har foydalanishga bitta baho. status: "ok" (id — baho
// kutayotgan qator; null — xizmat baholash tizimidan oldin bajarilgan, qator
// yo'q), "already" (oxirgi foydalanish baholangan), "no_use" (foydalanmagan).
// unlimited (admin) — cheklovsiz: foydalanmagan bo'lsa ham, istagancha.
async function findReviewable(request, userId, service, { unlimited = false } = {}) {
  const user = encodeURIComponent(String(userId));
  const [pending, any, used] = (await Promise.all([
    request(`/service_reviews?user_id=eq.${user}&service=eq.${service}&rating=is.null&select=id&order=id.desc&limit=1`),
    request(`/service_reviews?user_id=eq.${user}&service=eq.${service}&select=id&limit=1`),
    // amount faqat pul yechilgan (yakunlangan) bosqichda yoziladi.
    request(`/reseller_service_events?user_id=eq.${user}&service=eq.${service}&status=eq.success&amount=not.is.null&select=id&limit=1`),
  ])).map(firstRow);
  if (pending) return { status: "ok", id: String(pending.id) };
  if (unlimited) return { status: "ok", id: null };
  if (any) return { status: "already" };
  return used ? { status: "ok", id: null } : { status: "no_use" };
}

async function submitReview(request, user, service, rating, comment, options) {
  const found = await findReviewable(request, user.id, service, options);
  if (found.status !== "ok") return { error: found.status };
  const id = found.id || (await createReview(request, user, service));
  const review = id ? await saveRating(request, user.id, id, rating, comment) : null;
  return review ? { review } : { error: "already" };
}

async function loadAnonymous(request, userId) {
  const row = firstRow(await request(`/service_review_prefs?user_id=eq.${encodeURIComponent(String(userId))}&select=anonymous&limit=1`));
  return row?.anonymous === true;
}

async function saveAnonymous(request, userId, anonymous) {
  await request("/service_review_prefs?on_conflict=user_id", {
    method: "POST",
    prefer: "resolution=merge-duplicates,return=minimal",
    body: { user_id: String(userId), anonymous: Boolean(anonymous), updated_at: new Date().toISOString() },
  });
}

async function listReviews(request, service, offset = 0) {
  const data = await request("/rpc/service_reviews_list", {
    method: "POST",
    body: { p_service: service, p_limit: REVIEW_PAGE, p_offset: offset },
  });
  const items = Array.isArray(data?.items) ? data.items : [];
  const count = Number(data?.count) || 0;
  return {
    count,
    average: Number(data?.average) || 0,
    items: items.map((r) => ({
      rating: Number(r.rating),
      comment: r.comment || "",
      anonymous: r.anonymous === true,
      name: r.anonymous === true ? "" : String(r.name || ""),
      rated_at: r.rated_at || null,
    })),
    hasMore: offset + items.length < count,
  };
}

// Baho so'ralmagan oldingi mijozlar: xizmatni yakunlagan, lekin service_reviews'da
// qatori yo'q odamlar va ularning OXIRGI xizmati. So'rov yuborilgach qator paydo
// bo'ladi — shuning uchun qayta chaqirilsa hech kimga ikkinchi marta bormaydi.
async function listUnaskedCustomers(request, excludeIds = []) {
  const events = await request("/reseller_service_events?status=eq.success&amount=not.is.null&select=user_id,service&order=id.desc&limit=1000");
  const last = new Map();
  for (const e of events) if (!last.has(String(e.user_id))) last.set(String(e.user_id), e.service);
  for (const id of excludeIds) last.delete(String(id));
  const ids = [...last.keys()].filter((id) => /^\d{1,18}$/.test(id));
  if (!ids.length) return [];
  const [asked, users] = await Promise.all([
    request(`/service_reviews?user_id=in.(${ids.join(",")})&select=user_id`),
    request(`/bot_users?user_id=in.(${ids.join(",")})&select=user_id,username,first_name,preferred_language,language_code`),
  ]);
  const skip = new Set(asked.map((r) => String(r.user_id)));
  const byId = new Map(users.map((u) => [String(u.user_id), u]));
  return ids.filter((id) => !skip.has(id)).map((id) => {
    const u = byId.get(id) || {};
    const lang = [u.preferred_language, String(u.language_code || "").slice(0, 2)].find((code) => TEXTS[code]) || "uz";
    return { id, username: u.username || "", first_name: u.first_name || "", service: last.get(id), lang };
  });
}

// --- Boshqaruv paneli --------------------------------------------------------
// O'chirish — hidden=true: Mini App'da ko'rinmaydi, o'rtacha bahoga kirmaydi,
// lekin qaytarsa bo'ladi va odam o'sha foydalanishni qayta baholay olmaydi.
const ADMIN_FIELDS = "id,service,user_id,first_name,rating,comment,hidden,rated_at";
const ADMIN_PAGE = 20;

async function adminListReviews(request, { service = "", deleted = false, offset = 0 } = {}) {
  const rows = await request(`/service_reviews?rating=not.is.null&hidden=eq.${deleted}${service ? `&service=eq.${service}` : ""}&select=${ADMIN_FIELDS}&order=rated_at.desc,id.desc&limit=${ADMIN_PAGE + 1}&offset=${offset}`);
  const page = rows.slice(0, ADMIN_PAGE);
  const ids = [...new Set(page.map((r) => String(r.user_id)))].join(",");
  const [users, prefs] = ids
    ? await Promise.all([
        request(`/bot_users?user_id=in.(${ids})&select=user_id,username`),
        request(`/service_review_prefs?user_id=in.(${ids})&anonymous=is.true&select=user_id`),
      ])
    : [[], []];
  const names = new Map(users.map((u) => [String(u.user_id), u.username || ""]));
  const anonymous = new Set(prefs.map((p) => String(p.user_id)));
  return {
    items: page.map((r) => ({
      ...r,
      id: String(r.id),
      user_id: String(r.user_id),
      username: names.get(String(r.user_id)) || "",
      anonymous: anonymous.has(String(r.user_id)),
    })),
    hasMore: rows.length > ADMIN_PAGE,
  };
}

// patch: { rating, comment } yoki { hidden }. Natija: { before, after } yoki null (topilmadi).
async function adminUpdateReview(request, reviewId, patch) {
  const where = `/service_reviews?id=eq.${reviewId}&rating=not.is.null&select=${ADMIN_FIELDS}`;
  const before = firstRow(await request(`${where}&limit=1`));
  if (!before) return null;
  const after = firstRow(await request(where, { method: "PATCH", prefer: RETURN_ROW, body: patch }));
  return after ? { before, after } : null;
}

// --- Xabarlar ---------------------------------------------------------------
// send(params) — Telegram sendMessage: natija yoki null (rad etilgan).
// invite — oldingi mijozlarga: so'rov oldidan iltimos matni qo'shiladi.
async function askForReview({ request, send, user, service, lang, invite = false }) {
  const reviewId = await createReview(request, user, service);
  if (!reviewId) return false;
  const markup = ratingKeyboard(reviewId);
  const message = {
    chat_id: String(user.id),
    text: enrichPremiumEmojis((invite ? `${reviewText(lang, "invite")}\n\n` : "") + reviewText(lang, "ask", { service: reviewText(lang, service) })),
    parse_mode: "HTML",
  };
  // Premium ikonka rad etilsa — oddiy tugmalar bilan.
  return Boolean(await send({ ...message, reply_markup: decorateReplyMarkup(markup) }) || await send({ ...message, reply_markup: plainReplyMarkup(markup) }));
}

function ratedText(lang, service, rating) {
  return reviewText(lang, "rated", { service: reviewText(lang, service), stars: starsOf(rating), rating });
}

// Asosiy guruhga: kim qaysi xizmatni necha yulduzga baholadi / nima yozdi.
function buildMainGroupReviewText(user, { service, rating, comment = "", anonymous = false, together = false }) {
  const mention = user.username
    ? `@${escapeHtml(user.username)}`
    : `<a href="tg://user?id=${escapeHtml(user.id)}">${escapeHtml(user.first_name || "Foydalanuvchi")}</a>`;
  const name = `<b>«${escapeHtml(reviewText("uz", service))}»</b>`;
  return [
    // together — baho va izoh bir vaqtda (Mini App'dagi oyna).
    together && comment ? `#baho #izoh #${service}` : comment ? `#izoh #${service}` : `#baho #${service}`,
    comment && !together
      ? `💬 ${mention} ${name} xizmatiga izoh yozdi (${rating}/5):`
      : `${starsOf(rating)} ${mention} ${name} xizmatini <b>${rating} yulduz</b>ga baholadi.`,
    comment ? `<blockquote>${escapeHtml(comment)}</blockquote>` : "",
    anonymous ? "🙈 Mini App'da ismi yashirilgan (anonim)." : "",
  ].filter(Boolean).join("\n");
}

module.exports = {
  REVIEW_COMMENT_MAX,
  REVIEW_MODE_PREFIX,
  REVIEW_SERVICES,
  TEXTS,
  adminListReviews,
  adminUpdateReview,
  askForReview,
  buildMainGroupReviewText,
  cleanComment,
  commentKeyboard,
  createReview,
  findReviewable,
  listReviews,
  listUnaskedCustomers,
  loadAnonymous,
  looksLikeComment,
  parseReviewCallback,
  parseReviewMode,
  parseReviewReply,
  ratedText,
  ratingKeyboard,
  reviewText,
  saveAnonymous,
  saveComment,
  saveRating,
  submitReview,
};
