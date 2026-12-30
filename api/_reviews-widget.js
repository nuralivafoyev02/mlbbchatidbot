// ---------------------------------------------------------------------------
// Xizmat Mini App'lari (device-logout, change-email, unbind) pastidagi izohlar
// bloki: o'rtacha baho, oxirgi izoh tepada, "Yana ko'rsatish" bilan davomi. Pastda o'ngda kichik "Baholash" tugmasi — 1–5 yulduz va izoh oynasi.
//
// Uchala sahifaga bitta kod: api/account.js serveHtml() </body> oldiga qo'yadi.
// Sahifa #app ichini qayta chizadi, shuning uchun blok undan tashqarida turadi.
// Ma'lumot — POST { action: "reviews", service, offset }. Funksiya
// o'chirilgan yoki baza javob bermasa blok ko'rinmaydi.
// ---------------------------------------------------------------------------

const { TEXTS: REVIEW_TEXTS } = require("./_reviews.js");

const WIDGET_TEXTS = Object.freeze({
  uz: { title: "Izohlar", anonymous: "Anonim", user: "Foydalanuvchi", more: "Yana ko'rsatish", count: "{n} ta baho", stars: "5 dan {n} yulduz",
    rate: "Baholash", rate_title: "«{s}» xizmatini baholang", placeholder: "Izohingiz (ixtiyoriy)", cancel: "Bekor qilish", save: "Saqlash", close: "Yopish", empty: "Hali izoh yo'q", no_use: "Baho qo'yish uchun avval shu xizmatdan foydalaning.", already: "Oxirgi foydalanishingizni allaqachon baholagansiz. Keyingi safar yana baho bera olasiz.", failed: "Saqlab bo'lmadi. Qayta urinib ko'ring." },
  ru: { title: "Отзывы", anonymous: "Аноним", user: "Пользователь", more: "Показать ещё", count: "Оценок: {n}", stars: "{n} из 5 звёзд",
    rate: "Оценить", rate_title: "Оцените услугу «{s}»", placeholder: "Ваш отзыв (необязательно)", cancel: "Отмена", save: "Сохранить", close: "Закрыть", empty: "Отзывов пока нет", no_use: "Чтобы поставить оценку, сначала воспользуйтесь этой услугой.", already: "Вы уже оценили последнее использование. В следующий раз сможете оценить снова.", failed: "Не удалось сохранить. Попробуйте ещё раз." },
  en: { title: "Reviews", anonymous: "Anonymous", user: "User", more: "Show more", count: "Ratings: {n}", stars: "{n} out of 5 stars",
    rate: "Rate", rate_title: "Rate “{s}”", placeholder: "Your comment (optional)", cancel: "Cancel", save: "Save", close: "Close", empty: "No reviews yet", no_use: "Use this service first, then you can rate it.", already: "You have already rated your last use. You can rate again next time.", failed: "Could not save it. Please try again." },
  id: { title: "Ulasan", anonymous: "Anonim", user: "Pengguna", more: "Tampilkan lagi", count: "{n} penilaian", stars: "{n} dari 5 bintang",
    rate: "Beri nilai", rate_title: "Beri nilai “{s}”", placeholder: "Komentar kamu (opsional)", cancel: "Batal", save: "Simpan", close: "Tutup", empty: "Belum ada ulasan", no_use: "Pakai layanan ini dulu, baru kamu bisa memberi nilai.", already: "Kamu sudah menilai pemakaian terakhir. Lain kali kamu bisa menilai lagi.", failed: "Gagal menyimpan. Coba lagi." },
  mn: { title: "Сэтгэгдэл", anonymous: "Нэргүй", user: "Хэрэглэгч", more: "Цааш үзэх", count: "{n} үнэлгээ", stars: "5-аас {n} од",
    rate: "Үнэлэх", rate_title: "«{s}» үйлчилгээг үнэлнэ үү", placeholder: "Таны сэтгэгдэл (заавал биш)", cancel: "Болих", save: "Хадгалах", close: "Хаах", empty: "Одоогоор сэтгэгдэл алга", no_use: "Үнэлэхийн тулд эхлээд энэ үйлчилгээг ашиглана уу.", already: "Та сүүлийн хэрэглээгээ аль хэдийн үнэлсэн байна. Дараагийн удаа дахин үнэлж болно.", failed: "Хадгалж чадсангүй. Дахин оролдоно уу." },
});

const WIDGET_CSS = `
    .rv[hidden], .rv [hidden] { display: none; }
    .rv { margin-top: 20px; padding-bottom: 48px; scroll-margin-top: calc(var(--top-space, 0px) + 8px); } /* tugma oxirgi izohni yopmasin */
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
    .rv-text { margin-top: 6px; font-size: 13.5px; line-height: 1.45; white-space: pre-line; overflow-wrap: anywhere; }
    .rv-empty { padding: 14px; text-align: center; font-size: 12.5px; color: var(--text2); }
    .rv-open {
      position: fixed; z-index: 40; right: calc(12px + var(--safe-right, 0px)); bottom: calc(14px + var(--safe-bottom, 0px));
      display: flex; align-items: center; gap: 5px; height: 34px; padding: 0 13px; border: 0; border-radius: 99px;
      font-family: inherit; font-size: 12px; font-weight: 600; line-height: 1; color: #fff; background: var(--accent); box-shadow: var(--shadow-pop);
      transition: opacity .2s, transform .12s;
    }
    .rv-open:active { transform: scale(.96); }
    .rv-open.off { opacity: 0; pointer-events: none; visibility: hidden; }
    .rv-back {
      position: fixed; inset: 0; z-index: 1100; display: flex; padding: calc(16px + var(--top-space, 0px)) 16px calc(16px + var(--safe-bottom, 0px));
      overflow-y: auto; background: var(--backdrop); animation: rvFade .2s ease-out both;
    }
    .rv-dlg { width: 100%; max-width: 380px; margin: auto; padding: 18px 16px 16px; transition: transform .28s var(--ease); will-change: transform; border-radius: 20px; background: var(--sheet); box-shadow: var(--shadow-pop); animation: rvIn .28s var(--ease) backwards; }
    .rv-dlg h3 { font-size: 16px; font-weight: 650; line-height: 1.3; letter-spacing: -.01em; text-align: center; }
    .rv-pick { --gold: #ffb020; display: flex; justify-content: center; gap: 2px; margin: 12px 0; }
    .rv-pick button { position: relative; width: 48px; height: 48px; border: 0; background: none; font-size: 30px; line-height: 1; color: var(--hint); transition: color .15s; -webkit-tap-highlight-color: transparent; }
    .rv-pick button > i { display: inline-block; transition: transform .14s ease-out; }
    .rv-pick button:active > i { transform: scale(.82); }
    .rv-pick button.on { color: var(--gold); }
    .rv-pick button.pop > i { animation: rvStar .46s var(--d, 0ms) ease-out backwards; }
    .rv-burst { position: absolute; left: 50%; top: 50%; pointer-events: none; }
    .rv-burst::before {
      content: ""; position: absolute; width: 44px; height: 44px; margin: -22px; border-radius: 50%; border: 2px solid var(--gold);
      animation: rvRing .5s var(--d, 0ms) ease-out both;
    }
    .rv-burst b {
      position: absolute; width: 5px; height: 5px; margin: -2.5px; border-radius: 50%; background: var(--gold);
      animation: rvSpark .6s var(--d, 0ms) ease-out both;
    }
    .rv-dlg textarea {
      display: block; width: 100%; min-height: 92px; padding: 11px 13px; border: 0; border-radius: var(--r-sm); resize: none;
      background: var(--fill); color: var(--text); font-family: inherit; font-size: 16px; line-height: 1.4;
    }
    .rv-dlg textarea::placeholder { color: var(--hint); opacity: 1; }
    .rv-dlg textarea:focus { outline: none; box-shadow: inset 0 0 0 2px var(--accent); }
    .rv-msg { margin-top: 10px; font-size: 13px; line-height: 1.45; text-align: center; color: var(--text2); }
    .rv-msg.err { color: var(--red); }
    .rv-msg:empty { display: none; }
    .rv-btns { display: flex; gap: 8px; margin-top: 14px; }
    .rv-btns .btn { flex: 1; width: auto; margin: 0; }
    .rv-back.out { pointer-events: none; animation: rvFadeOut .16s ease-in both; }
    .rv-back.out .rv-dlg { animation: rvOut .16s ease-in both; }
    @keyframes rvFade { from { opacity: 0; } to { opacity: 1; } }
    @keyframes rvFadeOut { to { opacity: 0; } }
    @keyframes rvIn { from { opacity: 0; transform: translateY(28px) scale(.94); } to { opacity: 1; transform: none; } }
    @keyframes rvOut { to { opacity: 0; transform: translateY(14px) scale(.97); } }
    @keyframes rvStar {
      from { transform: scale(.3) rotate(-50deg); opacity: .2; }
      45% { transform: scale(1.32) rotate(8deg); opacity: 1; }
      70% { transform: scale(.92) rotate(-3deg); }
      to { transform: none; }
    }
    @keyframes rvRing { from { opacity: .7; transform: scale(.3); } to { opacity: 0; transform: scale(1.25); } }
    @keyframes rvSpark {
      from { opacity: 0; transform: rotate(var(--a)) translateY(-10px) scale(.2); }
      35% { opacity: 1; transform: rotate(var(--a)) translateY(-22px) scale(1); }
      to { opacity: 0; transform: rotate(var(--a)) translateY(-32px) scale(.2); }
    }
    @media (prefers-reduced-motion: reduce) { .rv-back, .rv-back.out, .rv-dlg, .rv-back.out .rv-dlg, .rv-pick button.pop > i { animation: none; } .rv-burst { display: none; } .rv-dlg { transition: none; } }`;

function buildWidgetScript(service) {
  return `
    (function () {
      var SERVICE = ${JSON.stringify(service)};
      var TEXTS = ${JSON.stringify(WIDGET_TEXTS)};
      var NAMES = ${JSON.stringify(Object.fromEntries(Object.entries(REVIEW_TEXTS).map(([lang, map]) => [lang, map[service]])))};
      var tg = window.Telegram && window.Telegram.WebApp;
      var root = document.getElementById("svcReviews");
      var list = root.querySelector(".rv-list");
      var more = root.querySelector(".rv-more");
      var data = { items: [], count: 0, average: 0, hasMore: false };
      var loading = false;
      var openBtn = root.querySelector(".rv-open");
      var dialog = null;
      // ok | already | no_use — sahifa ochilganda izohlar bilan birga keladi; tugma
      // shundan keyin chiqadi. "" (tekshirib bo'lmadi) — saqlashda server aytadi.
      var status = "";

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
        root.hidden = false;
        openBtn.lastChild.textContent = w.rate;
        root.querySelector(".rv-head b").hidden = root.querySelector(".rv-count").hidden = !data.count;
        root.querySelector("h2").textContent = w.title;
        root.querySelector(".rv-avg").textContent = Number(data.average).toFixed(1);
        root.querySelector(".rv-count").textContent = w.count.replace("{n}", data.count);
        more.textContent = w.more;
        more.hidden = !data.hasMore;
        list.textContent = "";
        if (!data.count) list.appendChild(el("div", "rv-item rv-empty", w.empty));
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

      function post(action, extra) {
        return fetch(location.pathname, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(Object.assign({ action: action, service: SERVICE, initData: tg ? tg.initData : "", launch: launchToken() }, extra))
        }).then(function (r) { return r.json(); });
      }

      // ---- baholash oynasi
      function closeDialog() {
        if (!dialog) return;
        var node = dialog.node;
        node.classList.add("out");
        setTimeout(function () { node.remove(); }, 170);
        document.removeEventListener("keydown", onKey);
        watchViewport(false);
        openBtn.style.visibility = "";
        if (dialog.back) { try { tg.BackButton.show(); } catch (e) { /* eski mijoz */ } }
        dialog = null;
        openBtn.focus({ preventScroll: true });
      }
      function onKey(e) { if (e.key === "Escape" && dialog && !dialog.busy) closeDialog(); }

      // ---- klaviatura: oyna markazda ochiladi va balandligi muzlatiladi —
      // ekran kichrayganda markaz birdan ko'chmaydi. Yozish maydoni bosilganda
      // klaviaturani kutmay, u bilan birga silliq tepaga suriladi (transform).
      var touch = Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
      function placeDialog() {
        dialog.full = Math.max(window.innerHeight, (tg && tg.viewportStableHeight) || 0);
        dialog.width = window.innerWidth;
        dialog.node.style.bottom = "auto";
        dialog.node.style.height = dialog.full + "px";
      }
      var frame = 0;
      function onViewport() {
        if (frame) return;
        frame = requestAnimationFrame(function () {
          frame = 0;
          if (!dialog) return;
          if (window.innerWidth !== dialog.width) placeDialog(); // ekran burildi
          var vv = window.visualViewport;
          var top = vv ? vv.offsetTop : 0;
          var bottom = Math.min(window.innerHeight, vv ? top + vv.height : Infinity, (tg && tg.viewportHeight) || Infinity);
          var open = bottom - top < dialog.full * 0.85; // klaviatura ochiq
          if (open) dialog.expect = false; // endi haqiqiy o'lcham ma'lum
          else if (dialog.expect) bottom = dialog.full * 0.56; // klaviatura yo'lda — odatdagi balandligi
          var pad = parseFloat(getComputedStyle(dialog.node).paddingTop) || 0;
          var y = dialog.box.offsetTop - dialog.node.scrollTop; // transformsiz joyi
          var highest = top + pad - 8 - y;
          var lowest = bottom - 12 - y - dialog.box.offsetHeight;
          // Taxmin to'g'ri chiqqan bo'lsa ikkinchi marta qimirlamaydi.
          if (open && dialog.shift < 0 && dialog.shift <= lowest && dialog.shift >= highest) return;
          dialog.shift = Math.round(Math.max(Math.min(0, lowest), highest));
          dialog.box.style.transform = dialog.shift ? "translateY(" + dialog.shift + "px)" : "";
        });
      }
      function watchViewport(on) {
        var vv = window.visualViewport;
        var act = on ? "addEventListener" : "removeEventListener";
        window[act]("resize", onViewport);
        if (vv) { vv[act]("resize", onViewport); vv[act]("scroll", onViewport); }
        try { tg[on ? "onEvent" : "offEvent"]("viewportChanged", onViewport); } catch (e) { /* eski mijoz */ }
      }

      // Tanlangan yulduz atrofidagi halqa va uchqunlar.
      function burst(button, delay) {
        var node = el("span", "rv-burst");
        node.setAttribute("aria-hidden", "true");
        node.style.setProperty("--d", delay + "ms");
        for (var i = 0; i < 8; i += 1) node.appendChild(el("b")).style.setProperty("--a", i * 45 + "deg");
        button.appendChild(node);
        setTimeout(function () { node.remove(); }, delay + 650);
      }

      function openDialog() {
        var node = el("div", "rv-back");
        var box = el("div", "rv-dlg");
        box.setAttribute("role", "dialog");
        box.setAttribute("aria-modal", "true");
        box.setAttribute("aria-labelledby", "rvTitle");
        node.appendChild(box);
        // Orqaga tugmasi oyna ochiqligida xizmat jarayonini bekor qilmasin.
        var back = Boolean(tg && tg.BackButton && tg.BackButton.isVisible);
        dialog = { node: node, box: box, back: back, busy: false, input: null, shift: 0, expect: false };
        fillDialog();
        node.addEventListener("click", function (e) {
          if (e.target === node && dialog && !dialog.busy && !(dialog.input && dialog.input.value)) closeDialog();
        });
        document.body.appendChild(node);
        placeDialog();
        watchViewport(true);
        openBtn.style.visibility = "hidden"; // klaviatura uni ham ko'tarib yurmasin
        document.addEventListener("keydown", onKey);
        if (back) tg.BackButton.hide();
        box.querySelector("button").focus({ preventScroll: true });
      }

      function fillDialog() {
        var w = words();
        var rating = 0;
        var shown = status || "ok";
        var box = dialog.box;
        var heading = el("h3", "", w.rate_title.replace("{s}", NAMES[document.documentElement.lang] || NAMES.uz));
        heading.id = "rvTitle";
        box.appendChild(heading);
        var message = el("div", "rv-msg");
        var buttons = el("div", "rv-btns");
        var cancel = el("button", "btn", shown === "ok" ? w.cancel : w.close);
        cancel.type = "button";
        cancel.addEventListener("click", closeDialog);
        buttons.appendChild(cancel);

        if (shown === "ok") {
          var pick = el("div", "rv-pick");
          var stars = [1, 2, 3, 4, 5].map(function (n) {
            var b = el("button");
            b.type = "button";
            b.setAttribute("aria-label", w.stars.replace("{n}", n));
            b.appendChild(el("i", "bi bi-star"));
            b.addEventListener("click", function () {
              var from = n > rating ? rating : n - 1; // yangi yongan yulduzlar ketma-ket sakraydi
              rating = n;
              save.disabled = false;
              stars.forEach(function (x, i) {
                x.classList.remove("pop");
                x.classList.toggle("on", i < n);
                x.setAttribute("aria-pressed", String(i + 1 === n));
                x.firstChild.className = "bi " + (i < n ? "bi-star-fill" : "bi-star");
                if (i < from || i >= n) return;
                var delay = (i - from) * 55;
                void x.offsetWidth; // animatsiya qayta boshlansin
                x.style.setProperty("--d", delay + "ms");
                x.classList.add("pop");
                if (i === n - 1 || n === 5) burst(x, delay + 120);
              });
              try { tg.HapticFeedback.selectionChanged(); } catch (e) { /* eski mijoz */ }
            });
            pick.appendChild(b);
            return b;
          });
          var input = dialog.input = el("textarea");
          input.maxLength = 500;
          input.addEventListener("focus", function () { if (dialog && touch) { dialog.expect = true; onViewport(); } });
          input.addEventListener("blur", function () { if (dialog) { dialog.expect = false; onViewport(); } });
          input.placeholder = w.placeholder;
          input.setAttribute("aria-label", w.placeholder);
          var save = el("button", "btn primary", w.save);
          save.type = "button";
          save.disabled = true;
          save.addEventListener("click", function () {
            if (!dialog || dialog.busy) return;
            dialog.busy = true;
            message.textContent = "";
            save.disabled = cancel.disabled = true;
            save.classList.add("busy");
            post("review_submit", { rating: rating, comment: input.value }).catch(function () { return { ok: false }; }).then(function (r) {
              dialog.busy = false;
              cancel.disabled = false;
              save.classList.remove("busy");
              if (!r.ok) {
                var known = r.error === "already" || r.error === "no_use";
                if (known) status = r.error;
                save.disabled = known;
                message.className = "rv-msg err";
                message.textContent = known ? w[r.error] : w.failed;
                return;
              }
              status = r.status;
              closeDialog();
              try { tg.HapticFeedback.notificationOccurred("success"); } catch (e) { /* eski mijoz */ }
              if (r.list) { data = r.list; draw(); }
              else { data = { items: [], count: 0, average: 0, hasMore: false }; load(); }
              root.scrollIntoView({ block: "start" });
            });
          });
          buttons.appendChild(save);
          box.appendChild(pick);
          box.appendChild(input);
        } else message.textContent = w[shown] || w.failed;

        box.appendChild(message);
        box.appendChild(buttons);
      }

      openBtn.addEventListener("click", function () {
        if (dialog) return;
        openDialog();
      });
      // Xizmat shu sahifada hozirgina yakunlandi — endi baholash mumkin.
      window.addEventListener("service-done", function () { status = "ok"; });
      // Tugma izohlar bloki ekranda ko'ringanda chiqadi — xizmat formasini yopmaydi.
      if (window.IntersectionObserver) {
        new IntersectionObserver(function (entries) {
          openBtn.classList.toggle("off", !entries[entries.length - 1].isIntersecting);
        }, { rootMargin: "0px 0px -56px 0px" }).observe(root);
      }

      function load() {
        if (loading) return;
        loading = true;
        more.disabled = true;
        post("reviews", { offset: data.items.length }).then(function (r) {
          if (!r.ok) return;
          if (r.status) status = r.status;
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
    <button class="rv-open" type="button"><i class="bi bi-star-fill"></i><span></span></button>
  </section>
  <script id="svc-reviews-script">${buildWidgetScript(service)}
  </script>
`;
  const at = html.lastIndexOf("</body>");
  return at < 0 ? html : html.slice(0, at) + block + html.slice(at);
}

module.exports = { WIDGET_TEXTS, injectReviews };
