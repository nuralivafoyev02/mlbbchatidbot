// ---------------------------------------------------------------------------
// Xizmat Mini App'lari (device-logout, change-email, unbind) pastidagi izohlar
// bloki: o'rtacha baho, oxirgi izoh tepada, "Yana ko'rsatish" bilan davomi.
//
// Uchala sahifaga bitta kod: api/account.js serveHtml() </body> oldiga qo'yadi.
// Sahifa #app ichini qayta chizadi, shuning uchun blok undan tashqarida turadi.
// Ma'lumot — POST { action: "reviews", service, offset }. Baho bo'lmasa,
// funksiya o'chirilgan yoki baza javob bermasa blok ko'rinmaydi.
// ---------------------------------------------------------------------------

const WIDGET_TEXTS = Object.freeze({
  uz: { title: "Izohlar", anonymous: "Anonim", user: "Foydalanuvchi", more: "Yana ko'rsatish", count: "{n} ta baho", stars: "5 dan {n} yulduz" },
  ru: { title: "Отзывы", anonymous: "Аноним", user: "Пользователь", more: "Показать ещё", count: "Оценок: {n}", stars: "{n} из 5 звёзд" },
  en: { title: "Reviews", anonymous: "Anonymous", user: "User", more: "Show more", count: "Ratings: {n}", stars: "{n} out of 5 stars" },
  id: { title: "Ulasan", anonymous: "Anonim", user: "Pengguna", more: "Tampilkan lagi", count: "{n} penilaian", stars: "{n} dari 5 bintang" },
  mn: { title: "Сэтгэгдэл", anonymous: "Нэргүй", user: "Хэрэглэгч", more: "Цааш үзэх", count: "{n} үнэлгээ", stars: "5-аас {n} од" },
});

const WIDGET_CSS = `
    .rv[hidden] { display: none; }
    .rv { margin-top: 20px; }
    .rv-head { display: flex; align-items: baseline; gap: 8px; margin: 0 4px 8px; }
    .rv-head h2 { flex: 1; font-size: 15px; font-weight: 650; letter-spacing: -.01em; }
    .rv-head b { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }
    .rv-head b .bi { color: var(--gold); font-size: 13px; margin-right: 4px; }
    .rv-head small { font-size: 12px; color: var(--text2); }
    .rv-item { padding: 12px 14px; margin-bottom: 6px; border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-card); }
    .rv-top { display: flex; align-items: baseline; gap: 8px; font-size: 12px; color: var(--text2); }
    .rv-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; color: var(--text); }
    .rv-name.anon { color: var(--text2); }
    .rv-stars { margin-top: 5px; font-size: 13px; letter-spacing: 2px; color: var(--gold); }
    .rv-stars .bi-star { color: var(--hint); }
    .rv-text { margin-top: 6px; font-size: 13.5px; line-height: 1.45; white-space: pre-line; overflow-wrap: anywhere; }`;

function buildWidgetScript(service) {
  return `
    (function () {
      var SERVICE = ${JSON.stringify(service)};
      var TEXTS = ${JSON.stringify(WIDGET_TEXTS)};
      var tg = window.Telegram && window.Telegram.WebApp;
      var root = document.getElementById("svcReviews");
      var list = root.querySelector(".rv-list");
      var more = root.querySelector(".rv-more");
      var data = { items: [], count: 0, average: 0, hasMore: false };
      var loading = false;

      function words() { return TEXTS[document.documentElement.lang] || TEXTS.uz; }
      function launchToken() { try { return sessionStorage.getItem("cabinet_lt") || ""; } catch (e) { return ""; } }
      function el(tag, cls, text) {
        var node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined) node.textContent = text; // izoh — begona matn, HTML emas
        return node;
      }
      function dateText(iso) {
        var d = new Date(iso);
        if (isNaN(d)) return "";
        function two(n) { return (n < 10 ? "0" : "") + n; }
        return two(d.getDate()) + "." + two(d.getMonth() + 1) + "." + d.getFullYear();
      }

      function draw() {
        var w = words();
        root.hidden = !data.count;
        root.querySelector("h2").textContent = w.title;
        root.querySelector(".rv-avg").textContent = Number(data.average).toFixed(1);
        root.querySelector(".rv-count").textContent = w.count.replace("{n}", data.count);
        more.textContent = w.more;
        more.hidden = !data.hasMore;
        list.textContent = "";
        data.items.forEach(function (r) {
          var item = el("div", "rv-item");
          var top = el("div", "rv-top");
          top.appendChild(el("span", "rv-name" + (r.anonymous ? " anon" : ""), r.anonymous ? w.anonymous : r.name || w.user));
          top.appendChild(el("span", "", dateText(r.rated_at)));
          item.appendChild(top);
          var stars = el("div", "rv-stars");
          stars.setAttribute("role", "img");
          stars.setAttribute("aria-label", w.stars.replace("{n}", r.rating));
          for (var i = 1; i <= 5; i += 1) stars.appendChild(el("i", "bi " + (i <= r.rating ? "bi-star-fill" : "bi-star")));
          item.appendChild(stars);
          if (r.comment) item.appendChild(el("div", "rv-text", r.comment));
          list.appendChild(item);
        });
      }

      function load() {
        if (loading) return;
        loading = true;
        more.disabled = true;
        fetch(location.pathname, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "reviews", service: SERVICE, offset: data.items.length, initData: tg ? tg.initData : "", launch: launchToken() })
        }).then(function (r) { return r.json(); }).then(function (r) {
          if (!r.ok) return;
          data = { items: data.items.concat(r.items), count: r.count, average: r.average, hasMore: r.hasMore };
          draw();
        }).catch(function () { /* izohlar shart emas — xizmat ishlayveradi */ }).then(function () {
          loading = false;
          more.disabled = false;
        });
      }

      more.addEventListener("click", load);
      // Til sahifadagi bayroqdan almashadi (<html lang>).
      new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
      if (tg && (tg.initData || launchToken())) load();
    })();`;
}

function injectReviews(html, service) {
  const block = `  <style id="svc-reviews-style">${WIDGET_CSS}
  </style>
  <section class="rv" id="svcReviews" hidden>
    <div class="rv-head"><h2></h2><b><i class="bi bi-star-fill"></i><span class="rv-avg"></span></b><small class="rv-count"></small></div>
    <div class="rv-list"></div>
    <button class="btn rv-more" type="button" hidden></button>
  </section>
  <script id="svc-reviews-script">${buildWidgetScript(service)}
  </script>
`;
  const at = html.lastIndexOf("</body>");
  return at < 0 ? html : html.slice(0, at) + block + html.slice(at);
}

module.exports = { WIDGET_TEXTS, injectReviews };
