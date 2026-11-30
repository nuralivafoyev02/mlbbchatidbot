// ---------------------------------------------------------------------------
// Qorli rejim — barcha Mini App'lar uchun (api/_tg-shell.js orqali qo'shiladi).
//
// Ikki qism:
//   1. Yog'ayotgan qor — bitta <canvas>, sahifaning ENG USTIDA (z-index 2000),
//      pointer-events: none — bosish/scroll'ga xalaqit bermaydi.
//      Nega eng ustida: kartalarda backdrop-filter (blur) bor. Canvas ular
//      ostida bo'lsa, har kadrda har bir kartaning blur'i qayta hisoblanadi —
//      telefon qiziydi. Ustida bo'lsa blur bir marta chiziladi.
//   2. Qor uyumlari — katta kartalarning tepa chetiga statik SVG (bir marta
//      chiziladi, animatsiya yo'q → GPU/CPU sarfi ~0).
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
//
// Qaysi elementlarga uyum qo'yiladi — <html data-snow-caps="..."> bilan
// o'zgartirish mumkin, bo'lmasa DEFAULT_CAP_SELECTOR.
// ---------------------------------------------------------------------------

const DEFAULT_CAP_SELECTOR = [
  ".card",
  ".hero-card",
  ".stat-card",
  ".set-group",
  ".settings-group",
  ".login-card",
  ".paybox",
].join(",");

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

    .snow-cap {
      position: absolute;
      left: 8px;
      right: 8px;
      top: -11px;
      height: 20px;
      z-index: 3;
      pointer-events: none;
      transform-origin: 50% 100%
    }

    .snow-cap.inside {
      top: -4px
    }

    .snow-cap svg {
      display: block;
      width: 100%;
      height: 100%;
      overflow: visible
    }

    .snow-cap.grow {
      animation: snowCapIn 1.6s cubic-bezier(.2, .8, .3, 1) both
    }

    @keyframes snowCapIn {
      from { transform: scaleY(0); opacity: 0 }
      to { transform: none; opacity: 1 }
    }

    html.snow-off .snow-cap,
    html.snow-off .snow-canvas {
      display: none
    }`;
}

function buildSnowScript() {
  return `
    (function () {
      var KEY = "mlbb_snow";
      var CAP_SELECTOR = ${JSON.stringify(DEFAULT_CAP_SELECTOR)};
      var MAX_CAPS = 40;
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

      var enabled = readPref();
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
        grad.addColorStop(0, "rgba(255,255,255,1)");
        grad.addColorStop(0.45, "rgba(255,255,255,0.85)");
        grad.addColorStop(1, "rgba(255,255,255,0)");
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

      // Batareya kam va zaryadlanmayapti — yog'ishni to'xtatamiz (uyumlar qoladi).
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

      // ------------------------------------------------ qor uyumlari
      var capCount = 0;
      var growUntil = 0;
      var scanTimer = 0;

      function rand(a, b) { return a + Math.random() * (b - a); }

      // Tasodifiy, chetlari ingichkalashgan qor uyumi (statik SVG).
      function capSvg(w) {
        var h = 20;
        var base = h - 6;
        var steps = Math.max(3, Math.round(w / 52));
        var seg = w / steps;
        var d = "M0," + base;
        for (var i = 0; i < steps; i++) {
          // Chetlarda past, o'rtada baland — tabiiy uyum.
          var edge = Math.min(1, (Math.min(i + 0.5, steps - i - 0.5) / (steps / 2)) * 1.8);
          var x0 = seg * i, x1 = seg * (i + 1);
          var peak = base - edge * rand(6, 13);
          var ey = i === steps - 1 ? base : base - edge * rand(2, 6);
          d += " C" + (x0 + seg * 0.25).toFixed(1) + "," + peak.toFixed(1) + " " +
            (x0 + seg * 0.75).toFixed(1) + "," + peak.toFixed(1) + " " + x1.toFixed(1) + "," + ey.toFixed(1);
        }
        // Pastki chet — kartaga yopishgan, tasodifiy joylarda tomchilar.
        var drips = [];
        var n = Math.max(2, Math.round(w / 60));
        for (var k = 0; k < n; k++) drips.push(rand(14, w - 14));
        drips.sort(function (a, b) { return b - a; });
        d += " L" + w.toFixed(1) + "," + (base + 1);
        for (var j = 0; j < drips.length; j++) {
          var dx = drips[j];
          var dw = rand(2.5, 4.5);
          var dl = rand(2, 6);
          d += " L" + (dx + dw).toFixed(1) + "," + (base + 1) +
            " C" + (dx + dw * 0.4).toFixed(1) + "," + (base + 1 + dl).toFixed(1) + " " +
            (dx - dw * 0.4).toFixed(1) + "," + (base + 1 + dl).toFixed(1) + " " + (dx - dw).toFixed(1) + "," + (base + 1);
        }
        d += " L0," + (base + 1) + " Z";
        var id = "sg" + Math.random().toString(36).slice(2, 8);
        return '<svg viewBox="0 0 ' + w.toFixed(1) + " " + h + '" preserveAspectRatio="none" aria-hidden="true">' +
          '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0" stop-color="#ffffff"/><stop offset=".7" stop-color="#eef4ff"/><stop offset="1" stop-color="#c9d9ff"/></linearGradient></defs>' +
          '<path d="' + d + '" fill="rgba(110,140,230,.38)" transform="translate(0,1.6)"/>' +
          '<path d="' + d + '" fill="url(#' + id + ')"/>' +
          "</svg>";
      }

      function addCap(el) {
        var w = el.offsetWidth;
        if (w < 140) return false;
        var cs = getComputedStyle(el);
        if (cs.position === "static") el.style.position = "relative";
        var cap = document.createElement("span");
        cap.className = "snow-cap" +
          (cs.overflow !== "visible" || cs.overflowY !== "visible" ? " inside" : "") +
          (performance.now() < growUntil ? " grow" : "");
        var radius = parseFloat(cs.borderTopLeftRadius) || 0;
        var inset = Math.max(6, Math.min(18, radius * 0.6));
        cap.style.left = cap.style.right = inset + "px";
        cap.innerHTML = capSvg(w - inset * 2);
        el.insertBefore(cap, el.firstChild);
        el.setAttribute("data-snow-cap", "");
        return true;
      }

      function scanCaps() {
        scanTimer = 0;
        if (!enabled || !document.body) return;
        var sel = root.getAttribute("data-snow-caps") || CAP_SELECTOR;
        var list;
        try { list = document.querySelectorAll(sel); } catch (e) { return; }
        capCount = document.querySelectorAll(".snow-cap").length;
        for (var i = 0; i < list.length && capCount < MAX_CAPS; i++) {
          var el = list[i];
          if (el.hasAttribute("data-snow-cap") && el.querySelector(":scope > .snow-cap")) continue;
          if (el.classList.contains("skeleton") || el.closest(".skeleton")) continue;
          var parent = el.parentElement && el.parentElement.closest("[data-snow-cap]");
          if (parent) continue;
          if (addCap(el)) capCount++;
        }
      }

      function scheduleScan() {
        if (scanTimer || !enabled) return;
        scanTimer = setTimeout(scanCaps, 300);
      }

      function startCaps() {
        if (!document.body) return;
        if (!window.__snowObserver && window.MutationObserver) {
          window.__snowObserver = new MutationObserver(scheduleScan);
          window.__snowObserver.observe(document.body, {
            childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"]
          });
        }
        scheduleScan();
      }

      // ------------------------------------------------ boshqaruv
      function apply() {
        root.classList.toggle("snow-off", !enabled);
        if (enabled) {
          growUntil = performance.now() + 5000;
          start();
          startCaps();
        } else {
          stop(true);
        }
      }

      window.mlbbSnow = {
        isOn: function () { return enabled; },
        set: function (on) {
          enabled = Boolean(on);
          try { localStorage.setItem(KEY, enabled ? "1" : "0"); } catch (e) { /* xotira yopiq */ }
          apply();
        }
      };

      if (document.body) apply();
      else document.addEventListener("DOMContentLoaded", apply);
    })();`;
}

module.exports = {
  DEFAULT_CAP_SELECTOR,
  buildSnowCss,
  buildSnowScript,
};
