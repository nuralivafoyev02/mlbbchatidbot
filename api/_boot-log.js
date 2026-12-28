// ---------------------------------------------------------------------------
// Mini App'larga kirishdagi yuklanish ekrani — aylanuvchi spinner o'rniga
// terminal log'i kabi qatorlar ketma-ket chiqadi:
//
//   ✓ Serverga ulanmoqda              120ms
//   ✓ Telegram orqali tasdiqlanmoqda  340ms
//   › Ma'lumotlar tayyorlanmoqda▌
//
// api/_tg-shell.js barcha sahifalarga qo'shadi. Sahifa body boshida:
//   <div class="bootlog" id="bootLog" data-kind="cabinet"></div>
//   <script>window.mlbbBoot && mlbbBoot.start()</script>
// va ma'lumot kelgach mlbbBoot.done() (yoki xatoda mlbbBoot.fail()) chaqiradi.
// Aylanadigan/pulslanadigan narsa yo'q — faqat yangi qator paydo bo'lishi va
// joriy qatordagi miltillovchi kursor.
// ---------------------------------------------------------------------------

const BOOT_STEPS = {
  uz: {
    cabinet: ["Serverga ulanmoqda", "Telegram orqali tasdiqlanmoqda", "Balans va limitlar yuklanmoqda", "Akkauntlar tekshirilmoqda", "Do'kon tayyorlanmoqda", "Interfeys yig'ilmoqda"],
    account: ["Serverga ulanmoqda", "Telegram orqali tasdiqlanmoqda", "Mobile Legends serveriga ulanmoqda", "Profil ma'lumotlari olinmoqda", "Reyting va statistika hisoblanmoqda", "Interfeys yig'ilmoqda"],
    service: ["Serverga ulanmoqda", "Telegram orqali tasdiqlanmoqda", "Balans tekshirilmoqda", "Ma'lumotlar tayyorlanmoqda"],
    admin: ["Serverga ulanmoqda", "Sessiya tekshirilmoqda", "Statistika yuklanmoqda", "Panel tayyorlanmoqda"],
    done: "Tayyor",
    fail: "Ulanib bo'lmadi",
  },
  ru: {
    cabinet: ["Подключаемся к серверу", "Проверяем вход через Telegram", "Загружаем баланс и лимиты", "Проверяем аккаунты", "Готовим магазин", "Собираем интерфейс"],
    account: ["Подключаемся к серверу", "Проверяем вход через Telegram", "Подключаемся к Mobile Legends", "Получаем данные профиля", "Считаем ранг и статистику", "Собираем интерфейс"],
    service: ["Подключаемся к серверу", "Проверяем вход через Telegram", "Проверяем баланс", "Готовим данные"],
    admin: ["Подключаемся к серверу", "Проверяем сессию", "Загружаем статистику", "Готовим панель"],
    done: "Готово",
    fail: "Не удалось подключиться",
  },
  en: {
    cabinet: ["Connecting to server", "Verifying with Telegram", "Loading balance and limits", "Checking accounts", "Preparing the shop", "Building the interface"],
    account: ["Connecting to server", "Verifying with Telegram", "Connecting to Mobile Legends", "Fetching your profile", "Calculating rank and stats", "Building the interface"],
    service: ["Connecting to server", "Verifying with Telegram", "Checking balance", "Preparing data"],
    admin: ["Connecting to server", "Checking session", "Loading statistics", "Preparing the panel"],
    done: "Ready",
    fail: "Could not connect",
  },
  id: {
    cabinet: ["Menghubungkan ke server", "Verifikasi lewat Telegram", "Memuat saldo dan limit", "Memeriksa akun", "Menyiapkan toko", "Menyusun tampilan"],
    account: ["Menghubungkan ke server", "Verifikasi lewat Telegram", "Menghubungkan ke Mobile Legends", "Mengambil profil kamu", "Menghitung rank dan statistik", "Menyusun tampilan"],
    service: ["Menghubungkan ke server", "Verifikasi lewat Telegram", "Memeriksa saldo", "Menyiapkan data"],
    admin: ["Menghubungkan ke server", "Memeriksa sesi", "Memuat statistik", "Menyiapkan panel"],
    done: "Siap",
    fail: "Gagal terhubung",
  },
  mn: {
    cabinet: ["Сервертэй холбогдож байна", "Telegram-аар баталгаажуулж байна", "Үлдэгдэл, лимит ачаалж байна", "Аккаунтуудыг шалгаж байна", "Дэлгүүрийг бэлтгэж байна", "Дэлгэцийг бүрдүүлж байна"],
    account: ["Сервертэй холбогдож байна", "Telegram-аар баталгаажуулж байна", "Mobile Legends-тэй холбогдож байна", "Профайлыг тань авч байна", "Зэрэглэл, статистикийг тооцож байна", "Дэлгэцийг бүрдүүлж байна"],
    service: ["Сервертэй холбогдож байна", "Telegram-аар баталгаажуулж байна", "Үлдэгдлийг шалгаж байна", "Мэдээллийг бэлтгэж байна"],
    admin: ["Сервертэй холбогдож байна", "Сессийг шалгаж байна", "Статистик ачаалж байна", "Самбарыг бэлтгэж байна"],
    done: "Бэлэн",
    fail: "Холбогдож чадсангүй",
  },
};

function buildBootLogCss() {
  return `
    .bootlog {
      position: fixed; inset: 0; z-index: 1500; display: flex; align-items: center; justify-content: center;
      padding: 24px; background: var(--bg, #0e1014); transition: opacity .28s ease, visibility .28s;
    }
    .bootlog.bl-hide { opacity: 0; visibility: hidden; pointer-events: none; }
    .bl-box { width: 100%; max-width: 330px; }
    .bl-head {
      display: flex; align-items: center; gap: 8px; margin-bottom: 14px;
      font: 600 12px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", sans-serif;
      color: var(--text2, #8b93a1); letter-spacing: .04em; text-transform: uppercase;
    }
    .bl-head b { color: var(--text, #eef0f3); font-weight: 700; }
    .bl-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent, #4c8dff); }
    .bl-lines {
      list-style: none; margin: 0; padding: 12px 14px; border-radius: 14px; background: var(--surface-solid, #181b21); box-shadow: var(--shadow-card, none);
      font: 12.5px/1.75 ui-monospace, "SF Mono", Menlo, Consolas, monospace; color: var(--text, #c9ced8); min-height: 60px;
    }
    /* Barcha qatorlar oldindan joy egallaydi (ko'rinmas) — yangi qator chiqqanda
       hech narsa surilmaydi, har biri o'z joyida paydo bo'ladi. */
    .bl-lines li { display: flex; align-items: baseline; gap: 9px; white-space: nowrap; opacity: 0; transform: translateY(4px); transition: opacity .26s ease-out, transform .26s ease-out; }
    .bl-lines li.show { opacity: 1; transform: none; }
    .bl-mark { width: 12px; flex: none; text-align: center; color: var(--accent, #4c8dff); font-weight: 700; }
    .bl-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    .bl-ms { flex: none; color: var(--hint, #6c7482); font-size: 11px; }
    .bl-lines li.ok .bl-mark { color: var(--green, #22a05a); }
    .bl-lines li.ok .bl-text { color: var(--text2, #8b93a1); }
    .bl-lines li.err .bl-mark, .bl-lines li.err .bl-text { color: var(--red, #ff6369); }
    .bl-lines li.final .bl-text { color: var(--text, #eef0f3); font-weight: 600; }
    .bl-cur { display: inline-block; width: 7px; height: 13px; margin-left: 3px; vertical-align: -2px; background: var(--accent, #4c8dff); animation: blBlink 1s steps(1) infinite; }
    @keyframes blBlink { 50% { opacity: 0; } }
    @media (prefers-reduced-motion: reduce) { .bl-lines li { transition: none; } .bl-cur { animation: none; } }`;
}

function buildBootLogScript() {
  return `
    (function () {
      var STEPS = ${JSON.stringify(BOOT_STEPS)};
      var STEP_MS = 420;
      var el = null, list = null, steps = [], words = STEPS.uz, idx = 0, timer = 0, t0 = 0, tStep = 0, finished = false;

      function lang() {
        var tg = window.Telegram && window.Telegram.WebApp;
        var code = String((tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code) ||
          document.documentElement.lang || "uz").slice(0, 2);
        return STEPS[code] ? code : "uz";
      }
      function now() { return (window.performance && performance.now()) || Date.now(); }
      // Joriy qator — oxirgi ko'rsatilgani.
      function current() {
        var shown = list ? list.querySelectorAll("li.show") : [];
        return shown.length ? shown[shown.length - 1] : null;
      }
      function closeLine(li, cls) {
        if (!li || li.classList.contains("ok") || li.classList.contains("err")) return;
        li.classList.add(cls);
        li.querySelector(".bl-mark").textContent = cls === "ok" ? "\\u2713" : "\\u2715";
        var cur = li.querySelector(".bl-cur");
        if (cur) cur.remove();
        li.querySelector(".bl-ms").textContent = Math.max(1, Math.round(now() - tStep)) + "ms";
      }
      // Navbatdagi oldindan chizilgan (ko'rinmas) joyni to'ldirib ko'rsatadi.
      function showSlot(text, cls) {
        var li = list.children[idx++];
        if (!li) return null;
        li.querySelector(".bl-text").textContent = text;
        if (cls) li.className = cls;
        else {
          var cur = document.createElement("span");
          cur.className = "bl-cur";
          li.querySelector(".bl-text").appendChild(cur);
        }
        void li.offsetWidth;
        li.classList.add("show");
        tStep = now();
        return li;
      }
      function next() {
        // Oxirgi joy "Tayyor" uchun; oxirgi qadam javob kelguncha kursor bilan turadi.
        if (finished || idx >= steps.length) { timer = 0; return; }
        closeLine(current(), "ok");
        showSlot(steps[idx]);
        timer = idx < steps.length ? setTimeout(next, STEP_MS) : 0;
      }
      function hide(delay) {
        var node = el;
        var ready = window.tgShellReady || Promise.resolve();
        ready.then(function () {
          setTimeout(function () {
            node.classList.add("bl-hide");
            setTimeout(function () { if (node.parentNode) node.parentNode.removeChild(node); }, 320);
          }, delay);
        });
      }

      window.mlbbBoot = {
        // kind: cabinet | account | service | admin (yoki <div data-kind>).
        start: function (kind) {
          el = document.getElementById("bootLog");
          if (!el || el.getAttribute("data-started")) return;
          el.setAttribute("data-started", "1");
          el.setAttribute("role", "status");
          el.setAttribute("aria-live", "polite");
          kind = kind || el.getAttribute("data-kind") || "service";
          words = STEPS[lang()];
          steps = words[kind] || words.service;
          var title = el.getAttribute("data-title") || "MLBBBOT";
          el.innerHTML = '<div class="bl-box"><div class="bl-head"><span class="bl-dot"></span><b></b></div><ul class="bl-lines"></ul></div>';
          el.querySelector(".bl-head b").textContent = title;
          list = el.querySelector(".bl-lines");
          var slot = '<li><span class="bl-mark">\\u203a</span><span class="bl-text">\\u00a0</span><span class="bl-ms"></span></li>';
          list.innerHTML = new Array(steps.length + 2).join(slot);
          idx = 0;
          t0 = now();
          next();
        },
        // Ma'lumot keldi: qolgan qadamlar tez yopiladi, "Tayyor" va ekran so'nadi.
        done: function () {
          if (!el || finished) return;
          finished = true;
          clearTimeout(timer);
          closeLine(current(), "ok");
          var li = showSlot(words.done, "ok final");
          if (li) {
            li.querySelector(".bl-mark").textContent = "\\u2713";
            li.querySelector(".bl-ms").textContent = Math.round(now() - t0) + "ms";
          }
          hide(260);
        },
        // Xato: joriy qator qizil — sahifa o'z xato ekranini ko'rsatadi.
        fail: function () {
          if (!el || finished) return;
          finished = true;
          clearTimeout(timer);
          closeLine(current(), "err");
          var li = showSlot(words.fail, "err final");
          if (li) li.querySelector(".bl-mark").textContent = "\\u2715";
          hide(700);
        },
        // Sahifa yashirilgan loader'ni qayta ko'rsatishi kerak bo'lmaydi; qayta
        // urinishda (Qayta urinish tugmasi) sahifa o'z holatini ko'rsatadi.
        active: function () { return Boolean(el && !finished); }
      };
    })();`;
}

module.exports = {
  BOOT_STEPS,
  buildBootLogCss,
  buildBootLogScript,
};
