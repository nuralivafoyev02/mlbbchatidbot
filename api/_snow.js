// ---------------------------------------------------------------------------
// Qorli rejim — barcha Mini App'lar uchun (api/_tg-shell.js orqali qo'shiladi).
//
// Yog'ayotgan qor — bitta <canvas>, sahifaning ENG USTIDA (z-index 2000),
// pointer-events: none — bosish/scroll'ga xalaqit bermaydi.
// Nega eng ustida: kartalarda backdrop-filter (blur) bor. Canvas ular ostida
// bo'lsa, har kadrda har bir kartaning blur'i qayta hisoblanadi — telefon
// qiziydi. Ustida bo'lsa blur bir marta chiziladi.
//
// Telefon qizimasligi uchun:
//   • parchalar oldindan offscreen canvas'ga chizilgan sprite (har kadrda
//     gradient/arc yo'q, faqat drawImage);
//   • parcha soni ekran maydoniga qarab 14…54, past qurilmalarda kamroq;
//   • devicePixelRatio ≤ 1.5 (past qurilmada 1) — qor yumshoq, sifat sezilmaydi;
//   • kadr chastotasi 60 fps'dan oshmaydi (120 Hz ekranlarda ham), past
//     qurilmada 30 fps; user 40 s tegmasa — 20 fps;
//   • kadrlar sekinlashsa (qurilma qiynalsa) — parchalar va fps avtomatik
//     kamayadi;
//   • sahifa yashirin / Mini App yig'ilgan (Telegram `deactivated`) — to'liq
//     to'xtaydi; batareya ≤15% va zaryadlanmayapti — yog'ish to'xtaydi.
//
// Sozlama: localStorage `mlbb_snow` ("1"/"0") — bir domendagi barcha Mini
// App'lar uchun umumiy. Default — yoqilgan (OS'da "harakatni kamaytirish"
// yoqilgan bo'lsa — o'chiq, user o'zi yoqishi mumkin).
// API: window.mlbbSnow.isOn() / .set(bool) — Sozlamalar sahifasi chaqiradi.
// ---------------------------------------------------------------------------

function buildSnowCss() {
  return `
    .snow-canvas {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      z-index: 2000;
      pointer-events: none;
      contain: strict
    }

    html.snow-off .snow-canvas {
      display: none
    }`;
}

// Qaysi sahifalarda qor yog'adi. Admin panelda o'chiq — qaytarish uchun true.
const SNOW_PAGES = Object.freeze({ cabinet: true, account: true, service: true, admin: false, control: false });

function buildSnowScript(page = "service") {
  return `
    (function () {
      var KEY = "mlbb_snow";
      var root = document.documentElement;
      var tg = window.Telegram && window.Telegram.WebApp;

      function readPref() {
        try {
          var v = localStorage.getItem(KEY);
          if (v === "1") return true;
          if (v === "0") return false;
        } catch (e) { /* xotira yopiq */ }
        try {
          if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
        } catch (e) { /* noop */ }
        return true;
      }

      // Sahifa uchun o'chirilgan bo'lsa foydalanuvchi tanlovi (umumiy kalit) o'zgarmaydi.
      var PAGE_ON = ${SNOW_PAGES[page] !== false};
      var enabled = PAGE_ON && readPref();
      root.classList.toggle("snow-off", !enabled);

      // ------------------------------------------------ qurilma darajasi
      // 0 — past, 1 — o'rta, 2 — kuchli. Telegram Android user-agent'da
      // "(...; SDK 34; AVERAGE)" ko'rinishida performance class yuboradi.
      function deviceTier() {
        var ua = navigator.userAgent || "";
        var m = ua.match(/Telegram-Android\\/[^(]*\\([^)]*\\b(LOW|AVERAGE|HIGH)\\s*\\)/i);
        if (m) {
          var c = m[1].toUpperCase();
          return c === "LOW" ? 0 : c === "AVERAGE" ? 1 : 2;
        }
        if (/iPhone|iPad|iPod/.test(ua)) return 2;
        var cores = navigator.hardwareConcurrency || 4;
        var mem = navigator.deviceMemory || 4;
        if (cores <= 2 || mem <= 2) return 0;
        if (cores <= 4 || mem <= 3) return 1;
        return 2;
      }

      var tier = deviceTier();

      // ------------------------------------------------ yog'ayotgan qor
      var canvas = null, ctx = null, sprites = [], flakes = [];
      var W = 0, H = 0, dpr = 1;
      var raf = 0, last = 0, lastDraw = 0, t0 = 0;
      var minFrame = tier === 0 ? 33 : 16;
      var density = tier === 0 ? 0.5 : tier === 1 ? 0.75 : 1;
      var hidden = false, lowBattery = false, idle = false, idleTimer = 0;
      var slowFrames = 0, sampleFrames = 0;
      var SIZES = [1.3, 2.1, 3.0];

      function makeSprite(r) {
        var size = Math.ceil((r * 2 + 2) * dpr);
        var c = document.createElement("canvas");
        c.width = c.height = size;
        var g = c.getContext("2d");
        var mid = size / 2;
        var grad = g.createRadialGradient(mid, mid, 0, mid, mid, mid);
        // Yorug' fonda oq qor ko'rinmaydi — parchalar moviy tusda.
        var rgb = root.getAttribute("data-theme") === "light" ? "122,160,226" : "255,255,255";
        grad.addColorStop(0, "rgba(" + rgb + ",1)");
        grad.addColorStop(0.45, "rgba(" + rgb + ",0.85)");
        grad.addColorStop(1, "rgba(" + rgb + ",0)");
        g.fillStyle = grad;
        g.fillRect(0, 0, size, size);
        return { img: c, half: size / 2 };
      }

      function newFlake(randomY) {
        var s = Math.random();
        var idx = s < 0.5 ? 0 : s < 0.85 ? 1 : 2;
        return {
          s: idx,
          x: Math.random() * W,
          y: randomY ? Math.random() * H : -6 - Math.random() * 40,
          vy: 14 + idx * 9 + Math.random() * 12,
          ph: Math.random() * 6.28,
          phs: 0.4 + Math.random() * 0.8,
          amp: 6 + Math.random() * 14,
          a: 0.35 + idx * 0.18 + Math.random() * 0.15
        };
      }

      function targetCount() {
        var n = Math.round((W * H) / 8500 * density);
        return Math.max(10, Math.min(54, n));
      }

      function resize() {
        if (!canvas) return;
        W = window.innerWidth || root.clientWidth || 360;
        H = window.innerHeight || root.clientHeight || 640;
        var nextDpr = tier === 2 ? Math.min(window.devicePixelRatio || 1, 1.5) : 1;
        if (nextDpr !== dpr || !sprites.length) {
          dpr = nextDpr;
          sprites = SIZES.map(makeSprite);
        }
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        var want = targetCount();
        while (flakes.length < want) flakes.push(newFlake(true));
        if (flakes.length > want) flakes.length = want;
      }

      var resizeTimer = 0;
      function onResize() {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(resize, 180);
      }

      function frame(now) {
        raf = 0;
        if (!running()) return;
        raf = requestAnimationFrame(frame);

        var budget = idle ? 50 : minFrame;
        if (now - lastDraw < budget - 2) return;
        var dt = Math.min((now - (last || now)) / 1000, 0.1);
        last = now;

        // Qurilma qiynalyaptimi? (kadrlar orasi kutilganidan ancha uzoq)
        if (!idle && lastDraw) {
          sampleFrames++;
          if (now - lastDraw > minFrame * 1.8 + 6) slowFrames++;
          if (sampleFrames >= 90) {
            if (slowFrames > 30) degrade();
            sampleFrames = slowFrames = 0;
          }
        }
        lastDraw = now;

        var wind = Math.sin((now - t0) / 7000) * 9;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        for (var i = 0; i < flakes.length; i++) {
          var f = flakes[i];
          f.y += f.vy * dt;
          f.ph += f.phs * dt;
          f.x += wind * dt;
          if (f.y > H + 8) {
            flakes[i] = f = newFlake(false);
          }
          var x = f.x + Math.sin(f.ph) * f.amp;
          if (x < -10) f.x += W + 20;
          else if (x > W + 10) f.x -= W + 20;
          var sp = sprites[f.s];
          ctx.globalAlpha = f.a;
          ctx.drawImage(sp.img, Math.round(x * dpr - sp.half), Math.round(f.y * dpr - sp.half));
        }
        ctx.globalAlpha = 1;
      }

      function degrade() {
        if (density > 0.4) {
          density *= 0.7;
          var want = targetCount();
          if (flakes.length > want) flakes.length = want;
        } else if (minFrame < 33) {
          minFrame = 33;
        }
      }

      function running() {
        return enabled && !hidden && !lowBattery && canvas;
      }

      function start() {
        if (!document.body) return;
        if (!canvas) {
          canvas = document.createElement("canvas");
          canvas.className = "snow-canvas";
          canvas.setAttribute("aria-hidden", "true");
          ctx = canvas.getContext("2d");
          document.body.appendChild(canvas);
          window.addEventListener("resize", onResize, { passive: true });
          resize();
          t0 = performance.now();
        }
        if (running() && !raf) {
          last = lastDraw = 0;
          raf = requestAnimationFrame(frame);
        }
      }

      function stop(destroy) {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        if (ctx && canvas) ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (destroy && canvas) {
          window.removeEventListener("resize", onResize);
          canvas.remove();
          canvas = ctx = null;
          flakes = [];
        }
      }

      function refresh() {
        if (running()) start();
        else stop(false);
      }

      // Mavzu almashdi (api/_ui.js) — parchalar yangi rangda qayta chiziladi.
      window.addEventListener("mlbb:theme", function () {
        if (canvas) sprites = SIZES.map(makeSprite);
      });

      // Sahifa yashirin / Mini App yig'ilgan — to'liq to'xtaymiz.
      document.addEventListener("visibilitychange", function () {
        hidden = document.hidden;
        refresh();
      });
      if (tg && typeof tg.onEvent === "function") {
        try {
          tg.onEvent("deactivated", function () { hidden = true; refresh(); });
          tg.onEvent("activated", function () { hidden = document.hidden; refresh(); });
          tg.onEvent("viewportChanged", onResize);
        } catch (e) { /* eski mijoz */ }
      }

      // User uzoq tegmasa — 20 fps (telefon stolda ochiq qolsa qizimasin).
      function wake() {
        if (idle) { idle = false; }
        clearTimeout(idleTimer);
        idleTimer = setTimeout(function () { idle = true; }, 40000);
      }
      ["pointerdown", "touchstart", "keydown", "wheel", "scroll"].forEach(function (name) {
        window.addEventListener(name, wake, { passive: true, capture: true });
      });
      wake();

      // Batareya kam va zaryadlanmayapti — yog'ishni to'xtatamiz.
      try {
        if (navigator.getBattery) {
          navigator.getBattery().then(function (b) {
            function check() {
              lowBattery = !b.charging && b.level <= 0.15;
              refresh();
            }
            b.addEventListener("levelchange", check);
            b.addEventListener("chargingchange", check);
            check();
          }).catch(function () { /* noop */ });
        }
      } catch (e) { /* noop */ }

      // ------------------------------------------------ boshqaruv
      function apply() {
        root.classList.toggle("snow-off", !enabled);
        if (enabled) {
          start();
        } else {
          stop(true);
        }
      }

      window.mlbbSnow = {
        isOn: function () { return enabled; },
        set: function (on) {
          enabled = PAGE_ON && Boolean(on);
          try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (e) { /* xotira yopiq */ }
          apply();
        }
      };

      if (document.body) apply();
      else document.addEventListener("DOMContentLoaded", apply);
    })();`;
}

module.exports = {
  SNOW_PAGES,
  buildSnowCss,
  buildSnowScript,
};
