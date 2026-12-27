// ---------------------------------------------------------------------------
// Barcha Mini App'lar uchun yagona dizayn (Hamyon Mini App uslubi).
//
// api/_tg-shell.js buni </head> oldiga — sahifaning o'z <style>'idan KEYIN
// qo'yadi, shuning uchun bir xil aniqlikdagi qoidalar shu yerdagisi bilan
// almashadi. Sahifalar tuzilma va harakatni, bu fayl — rang, sirt, o'lcham va
// mavzuni belgilaydi.
//
//   <html data-page="cabinet|account|service|admin">  — server qo'yadi
//   <html data-theme="light|dark">                     — skript (chizishdan oldin)
//
// Sahifaga xos qoidalar :where(html[data-page="…"]) bilan yoziladi — aniqlikni
// oshirmaydi, .btn.primary kabi holat klasslari o'z kuchida qoladi.
//
// Mavzu: localStorage `mlbb_theme` = system | light | dark (bir domendagi hamma
// Mini App uchun umumiy). "system" — Telegram mavzusi. Admin panel faqat to'q.
// API: window.mlbbTheme.get() / .set(v) / .segHtml(lang) / .bind(root, cb).
// Mavzu o'zgarsa window'da `mlbb:theme` hodisasi chiqadi (qor rangi yangilanadi).
//
// Shaffof ranglar rgba bilan yozilgan: color-mix() eski Android WebView'da yo'q.
// ---------------------------------------------------------------------------

const PAGES = Object.freeze(["cabinet", "account", "service", "admin"]);
const THEME_BG = Object.freeze({ light: "#f1f2f6", dark: "#0e1014" });

const DARK_TOKENS = `
      color-scheme: dark;
      --bg: #0e1014;
      --surface: #181b21;
      --surface-solid: #181b21;
      --surface2: rgba(238, 240, 243, .06);
      --fill: rgba(238, 240, 243, .06);
      --fill2: rgba(238, 240, 243, .11);
      --border: rgba(238, 240, 243, .08);
      --text: #eef0f3;
      --text2: #8b93a1;
      --hint: #6c7482;
      --accent: #4c8dff;
      --accent2: #7b5cff;
      --accent-soft: rgba(76, 141, 255, .14);
      --accent-line: rgba(76, 141, 255, .5);
      --green: #2fb56b;
      --green-solid: #22a05a;
      --green-soft: rgba(47, 181, 107, .14);
      --red: #ff6369;
      --red-soft: rgba(255, 99, 105, .12);
      --gold: #e9a23b;
      --gold-soft: rgba(233, 162, 59, .14);
      --pink: #f472b6;
      --pink-soft: rgba(244, 114, 182, .13);
      --bar: rgba(24, 27, 33, .88);
      --seg-on: #2a2e37;
      --sheet: #181b21;
      --card: #181b21;
      --card-strong: rgba(238, 240, 243, .08);
      --bg2: #181b21;
      --shadow-card: none;
      --shadow-pop: 0 8px 28px rgba(0, 0, 0, .35);
      --backdrop: rgba(4, 6, 10, .6);
      --toast-bg: rgba(238, 240, 243, .94);
      --toast-text: #0f1115;
      --cel-bg: radial-gradient(circle at 50% 38%, rgba(34, 160, 90, .3), rgba(10, 12, 16, .95) 62%);
      --snow-top: #ffffff;
      --snow-mid: #f1f6ff;
      --snow-low: #c5d6ff;
      --snow-shade: rgba(15, 23, 60, .35);`;

const LIGHT_TOKENS = `
      color-scheme: light;
      --bg: #f1f2f6;
      --surface: #ffffff;
      --surface-solid: #ffffff;
      --surface2: rgba(15, 17, 21, .05);
      --fill: rgba(15, 17, 21, .05);
      --fill2: rgba(15, 17, 21, .1);
      --border: rgba(15, 17, 21, .08);
      --text: #0f1115;
      --text2: #646c79;
      --hint: #868e9a;
      --accent: #2f7cf6;
      --accent2: #7b5cff;
      --accent-soft: rgba(47, 124, 246, .12);
      --accent-line: rgba(47, 124, 246, .5);
      --green: #17864a;
      --green-solid: #22a05a;
      --green-soft: rgba(34, 160, 90, .13);
      --red: #d93a40;
      --red-soft: rgba(229, 72, 77, .1);
      --gold: #a96705;
      --gold-soft: rgba(224, 149, 27, .15);
      --pink: #c93a83;
      --pink-soft: rgba(219, 70, 145, .11);
      --bar: rgba(255, 255, 255, .9);
      --seg-on: #ffffff;
      --sheet: #ffffff;
      --card: #ffffff;
      --card-strong: rgba(15, 17, 21, .07);
      --bg2: #ffffff;
      --shadow-card: 0 1px 2px rgba(15, 17, 21, .04), 0 4px 16px rgba(15, 17, 21, .04);
      --shadow-pop: 0 8px 28px rgba(15, 17, 21, .13), 0 1px 3px rgba(15, 17, 21, .06);
      --backdrop: rgba(8, 10, 16, .42);
      --toast-bg: rgba(15, 17, 21, .9);
      --toast-text: #ffffff;
      --cel-bg: radial-gradient(circle at 50% 38%, rgba(34, 160, 90, .24), rgba(241, 242, 246, .97) 62%);
      --snow-top: #ffffff;
      --snow-mid: #dfeaff;
      --snow-low: #8fb0ee;
      --snow-shade: rgba(60, 95, 175, .42);`;

function buildUiCss() {
  return `
    :root {${DARK_TOKENS}
      --radius: 16px;
      --r-sm: 11px;
      --hero-bg: linear-gradient(135deg, #3f7ae6 0%, #6d6bff 100%);
      --hero-shadow: 0 8px 24px rgba(76, 125, 255, .25);
      --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      --ease: cubic-bezier(.2, .8, .2, 1);
    }
    :root[data-theme="light"] {${LIGHT_TOKENS}
    }

    html, body {
      background: var(--bg); color: var(--text); font-size: 14px; letter-spacing: -.005em;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased; -webkit-text-size-adjust: 100%; text-size-adjust: 100%;
    }
    .bg-wrap { background: var(--bg); }
    .bg-blob { display: none; }

    /* Fullscreen'dagi yuqori qator va MLBBBOT yorlig'i */
    .tg-topbar { background: var(--bg); -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; }
    .tg-topbar::after { background: var(--border); }
    .tg-brand span { font-family: inherit; font-size: 11px; font-weight: 700; letter-spacing: .14em; color: var(--text); background: var(--fill); border-color: transparent; box-shadow: none; }
    .tg-brand i { color: var(--accent); }

    /* =========================================== umumiy (cabinet/account/service) */
    :where(html:not([data-page="admin"])) body {
      padding-left: calc(12px + var(--safe-left, 0px)); padding-right: calc(12px + var(--safe-right, 0px));
    }
    :where(html:not([data-page="admin"])) .card {
      background: var(--surface); border: 0; border-radius: var(--radius); box-shadow: var(--shadow-card);
    }

    :where(html:not([data-page="admin"])) .btn {
      min-height: 0; height: 44px; padding: 0 14px; border: 0; border-radius: 13px; display: flex; align-items: center; justify-content: center; gap: 7px;
      font-size: 14px; font-weight: 600; background: var(--fill); color: var(--text);
      transition: transform .12s, opacity .2s;
    }
    :where(html:not([data-page="admin"])) .btn:active { transform: scale(.98); }
    :where(html:not([data-page="admin"])) .btn .bi { margin: 0; }
    :where(html:not([data-page="admin"])) .btn.primary { background: var(--accent); color: #fff; }
    :where(html:not([data-page="admin"])) .btn.green { background: var(--green-solid); color: #fff; }
    :where(html:not([data-page="admin"])) .btn.danger { background: var(--red-soft); color: var(--red); }
    :where(html:not([data-page="admin"])) .btn.ghost { background: transparent; color: var(--text2); font-weight: 500; height: 40px; }
    :where(html:not([data-page="admin"])) .btn:disabled { opacity: .45; }
    :where(html:not([data-page="admin"])) .btn.busy::after { border-color: var(--fill2); border-top-color: var(--accent); }
    :where(html:not([data-page="admin"])) .btn.primary.busy::after, :where(html:not([data-page="admin"])) .btn.green.busy::after { border-color: rgba(255, 255, 255, .35); border-top-color: #fff; }
    :where(html:not([data-page="admin"])) .btn.danger.busy::after { border-color: var(--red-soft); border-top-color: var(--red); }

    .section-title { display: flex; align-items: center; font-size: 11px; font-weight: 600; color: var(--text2); text-transform: uppercase; letter-spacing: .04em; margin: 16px 4px 7px; }
    .section-title .bi { margin-right: 6px; color: var(--accent); }

    .skeleton { background: linear-gradient(90deg, var(--fill) 25%, var(--fill2) 50%, var(--fill) 75%); background-size: 200% 100%; border-radius: var(--radius); }

    .state .big, .result .big { width: 64px; height: 64px; border-radius: 50%; font-size: 28px; background: var(--accent-soft); color: var(--accent); }
    .state .big.ok, .result .big { background: var(--green-soft); color: var(--green); }
    .state .big.warn, .result .big.warn { background: var(--gold-soft); color: var(--gold); }
    .state .big.err { background: var(--red-soft); color: var(--red); }
    .state h2, .result h2 { font-size: 18px; font-weight: 650; letter-spacing: -.015em; }
    .state p, .result p { font-size: 13px; }

    /* Pastdan chiqadigan oyna */
    .sheet-backdrop { background: var(--backdrop); touch-action: none; }
    .sheet {
      background: var(--sheet); border: 0; border-radius: 22px 22px 0 0; padding: 8px 16px calc(18px + var(--safe-bottom, 0px));
      max-width: 640px; margin: 0 auto; overscroll-behavior: contain;
      box-shadow: 0 -12px 40px rgba(0, 0, 0, .18); animation: sheetUp .34s cubic-bezier(.16, 1, .3, 1) both;
    }
    .sheet-handle { width: 38px; height: 5px; background: var(--fill2); margin: 0 auto 12px; }
    .sheet h2 { font-size: 18px; font-weight: 650; letter-spacing: -.015em; }
    .sheet .lead { font-size: 12.5px; }

    /* Tasdiqlash oynasi */
    .dlg-backdrop { background: var(--backdrop); }
    .dlg { background: var(--sheet); border: 0; box-shadow: var(--shadow-pop); }
    .dlg h3 { font-weight: 650; letter-spacing: -.015em; }
    .dlg-ico { border-radius: 50%; background: var(--green-soft); color: var(--green); }
    .dlg-ico.danger { background: var(--red-soft); color: var(--red); }
    :where(html[data-page="account"]) .dlg-ico { background: var(--red-soft); color: var(--red); }

    /* Pastki tab bar — suzuvchi "pill" */
    .nav { border-radius: 22px; padding: 5px; background: var(--bar); border: 1px solid var(--border); box-shadow: var(--shadow-pop); }
    .nav button { border-radius: 17px; font-size: 10px; font-weight: 550; color: var(--hint); padding: 6px 0 5px; gap: 2px; }
    .nav button .bi { font-size: 19px; }
    .nav button.active, .nav button.active .bi, .dock.shop .nav button.active .bi { color: var(--accent); }
    .nav-indicator, .dock.shop .nav-indicator { top: 5px; bottom: 5px; border-radius: 17px; background: var(--accent-soft); box-shadow: none; }

    /* Toast */
    .toast { width: fit-content; max-width: calc(100% - 32px); padding: 9px 16px; border: 0; border-radius: 99px; font-size: 13px; font-weight: 550; background: var(--toast-bg); color: var(--toast-text); box-shadow: var(--shadow-pop); -webkit-backdrop-filter: none; backdrop-filter: none; }

    /* Muvaffaqiyat ekrani */
    .cel { background: var(--cel-bg); }
    .cel-title { color: var(--green); }
    .cel-head, .cel-sum { background: none; color: var(--text); -webkit-text-fill-color: currentColor; }
    .cel-bal, .cel-pill { background: var(--fill); border-color: transparent; }
    :where(html:not([data-page="admin"])) .cel .btn { height: 46px; }

    /* Kiritish maydonlari — 16px: iOS fokusda sahifani kattalashtirmasin */
    :where(html:not([data-page="admin"])) :is(input[type="text"], input[type="email"], input[type="password"], input[type="tel"], input:not([type]), select) {
      height: 46px; padding: 0 13px; border: 0; border-radius: var(--r-sm); background: var(--fill); color: var(--text); font-size: 16px;
      transition: box-shadow .15s, background .15s;
    }
    :where(html:not([data-page="admin"])) :is(input, select)::placeholder { color: var(--hint); opacity: 1; }
    :where(html:not([data-page="admin"])) :is(input[type="text"], input[type="email"], input[type="password"], input[type="tel"], input:not([type]), select):focus { outline: none; box-shadow: inset 0 0 0 2px var(--accent); background: var(--accent-soft); }
    .field input { border: 0; background: var(--fill); font-size: 16px; }
    .field input:focus { border: 0; box-shadow: inset 0 0 0 2px var(--accent); background: var(--accent-soft); }
    .field input.code { height: 52px; font: 600 22px/1 var(--mono); letter-spacing: .32em; }

    /* Mavzu tanlagich (Sozlamalar) */
    .theme-seg { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding: 10px; border-radius: var(--radius); background: var(--surface); box-shadow: var(--shadow-card); }
    .theme-seg button { display: grid; justify-items: center; gap: 4px; padding: 10px 0 8px; border-radius: var(--r-sm); background: var(--fill); font-size: 11.5px; font-weight: 550; color: var(--text2); border: 1.5px solid transparent; transition: border-color .2s, color .2s, background .2s; }
    .theme-seg button .bi { font-size: 17px; line-height: 1; }
    .theme-seg button.on { border-color: var(--accent); color: var(--accent); background: var(--accent-soft); }

    /* =========================================== kabinet */
    :where(html[data-page="cabinet"]) .hero {
      overflow: visible; background: var(--hero-bg); box-shadow: var(--hero-shadow);
    }
    .bal-btn { color: var(--green); background: var(--green-soft); }
    .bal-btn .bal-ico { background: var(--green-soft); }
    .bal-btn.off { color: var(--text2); background: var(--fill); }
    .limit, .stat, .item, .acc, .cta, .price, .strip, .svc, .list-card, .set-group, .lang-opt {
      background: var(--surface); border: 0; box-shadow: var(--shadow-card);
    }
    .list-card, .set-group { overflow: visible; }
    .list-card .item { box-shadow: none; }
    .acc.linked { background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--accent-line); }
    .item, .price { border-radius: var(--radius); }
    .item-ico { background: var(--accent-soft); color: var(--accent); }
    .item-ico.green { background: var(--green-soft); color: var(--green); }
    .item-ico.red { background: var(--red-soft); color: var(--red); }
    .item-ico.gold { background: var(--gold-soft); color: var(--gold); }
    .item-ico.pink { background: var(--pink-soft); color: var(--pink); }
    .item-title, .set-title { font-size: 13.5px; font-weight: 600; }
    .pill { border-radius: 99px; font-weight: 600; background: var(--fill); }
    .pill.accent { background: var(--accent-soft); color: var(--accent); }
    .pill.green { background: var(--green-soft); color: var(--green); }
    .pill.gold { background: var(--gold-soft); color: var(--gold); }
    .pill.red { background: var(--red-soft); color: var(--red); }
    .price.hit { background: var(--surface); box-shadow: inset 0 0 0 1.5px var(--gold); }
    .price-amount { font-weight: 700; letter-spacing: -.02em; }
    .price-sum, .fm-price { font-weight: 650; }
    .fm-price { background: var(--green-soft); border-radius: 99px; padding: 5px 10px; }
    .seg { background: var(--fill); border: 0; }
    .seg button.active { background: var(--seg-on); color: var(--text); box-shadow: 0 1px 3px rgba(0, 0, 0, .12); }
    .set-ico { width: 30px; height: 30px; border-radius: 9px; font-size: 15px; background: var(--accent-soft); color: var(--accent); }
    .set-row { padding: 11px 12px; }
    .set-sub { font-size: 11.5px; }
    .set-group > .set-row:first-child, .set-group > .snow-cap + .set-row { border-top-left-radius: var(--radius); border-top-right-radius: var(--radius); }
    .set-group > .set-row:last-child { border-bottom-left-radius: var(--radius); border-bottom-right-radius: var(--radius); }
    .set-group > .snow-cap + .set-row { border-top: 0; }
    .acc-actions .btn { margin-top: 0; height: 40px; }
    button.set-row:active, label.set-row:active { background: var(--fill); }
    .soon-badge { font-size: 10px; font-weight: 700; letter-spacing: .03em; border: 0; border-radius: 99px; color: var(--accent); background: var(--accent-soft); }
    .prof-id { background: var(--surface); border: 0; border-radius: 99px; box-shadow: var(--shadow-card); }
    .prof-name { font-weight: 700; letter-spacing: -.02em; }
    .tgl { width: 40px; height: 24px; }
    .tgl i { background: var(--fill2); border: 0; }
    .tgl i::after { width: 20px; height: 20px; top: 2px; left: 2px; box-shadow: 0 1px 3px rgba(0, 0, 0, .2); }
    .tgl input:checked + i { background: var(--green-solid); }
    .tgl input:checked + i::after { transform: translateX(16px); }
    .lang-opt { background: var(--fill); box-shadow: none; font-weight: 600; }
    .lang-opt.active { background: var(--accent-soft); box-shadow: inset 0 0 0 1.5px var(--accent); }
    .lang-opt .bi-check-circle-fill { color: var(--accent); }
    .lang-opt.loading::after { border-color: var(--fill2); border-top-color: var(--accent); }
    .paybox { background: var(--fill); border: 0; }
    .payrow + .payrow { border-top: 1px solid var(--border); }
    .payrow .v { font-weight: 700; }
    .payrow .v.big { color: var(--green); }
    .copy { border: 0; border-radius: var(--r-sm); background: var(--accent-soft); color: var(--accent); }
    .warnbox { color: var(--gold); background: var(--gold-soft); border: 0; }
    .kp-badge { background: var(--fill); border: 0; border-radius: 99px; }
    :where(html[data-page="cabinet"]) .chip { background: var(--fill); border: 0; border-radius: var(--r-sm); font-weight: 650; font-size: 14px; }
    :where(html[data-page="cabinet"]) .chip.active { background: var(--accent-soft); color: var(--accent); box-shadow: inset 0 0 0 1.5px var(--accent); }
    .wsheet .w-ico { border-radius: 50%; background: var(--green-soft); color: var(--green); box-shadow: none; }
    .wsheet .w-big { font-weight: 750; }
    .dock-side.to-shop { background: var(--green-solid); box-shadow: 0 8px 22px rgba(34, 160, 90, .32); }
    .dock-side.to-home { color: var(--text); background: var(--bar); border: 1px solid var(--border); box-shadow: var(--shadow-pop); }
    .dock-side.to-home .bi { color: var(--accent); }
    .warp.shop { background: linear-gradient(150deg, #22a05a, #14784a); }
    .warp.home { background: var(--hero-bg); }
    .warp-ico { border-radius: 50%; background: rgba(255, 255, 255, .18); border: 0; box-shadow: none; }
    .warp-label { font-weight: 700; letter-spacing: -.01em; }
    .soon .big { border-radius: 50%; background: var(--accent-soft); color: var(--accent); box-shadow: none; }
    .soon h2 { background: none; color: var(--text); -webkit-text-fill-color: currentColor; font-size: 24px; letter-spacing: -.02em; }

    /* =========================================== Mening akkauntim */
    .hero-card { overflow: visible; padding: 16px; border: 0; color: #fff; background: var(--hero-bg); box-shadow: var(--hero-shadow); }
    .hero-card .hero-id { color: rgba(255, 255, 255, .78); }
    .hero-card .avatar { border-radius: 50%; border: 2px solid rgba(255, 255, 255, .35); background: rgba(255, 255, 255, .16); box-shadow: none; }
    .hero-card .badge { background: rgba(255, 255, 255, .18); border: 0; border-radius: 99px; font-size: 11.5px; }
    .hero-card .badge .bi { color: #fff; }
    :where(html[data-page="account"]) .hero-name { font-size: 18px; font-weight: 700; letter-spacing: -.02em; }
    :where(html[data-page="account"]) .chip { background: var(--surface); border: 0; box-shadow: var(--shadow-card); font-size: 12.5px; }
    :where(html[data-page="account"]) .chip.active { background: var(--accent); color: #fff; }
    :where(html[data-page="account"]) .grid .stat { border-radius: var(--radius); }
    .stat-value { font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; }
    .stat .bi { color: var(--accent); }
    .item-title .bi { color: var(--accent); }
    .winrate-bar { height: 6px; background: var(--red-soft); }
    .winrate-bar > div { background: var(--green-solid); }
    .list-item { background: var(--surface); border: 0; border-radius: var(--radius); box-shadow: var(--shadow-card); margin-bottom: 6px; }
    .sheet .list-item { background: var(--fill); box-shadow: none; }
    .hero-img, .items img { background: var(--fill); }
    .kda { font-weight: 700; font-variant-numeric: tabular-nums; }
    .tag { border-radius: 99px; }
    .tag.win { background: var(--green-soft); color: var(--green); }
    .tag.loss { background: var(--red-soft); color: var(--red); }
    .tag.mvp { background: var(--gold-soft); color: var(--gold); }
    .switch { width: 40px; height: 24px; }
    .switch span { background: var(--fill2); border: 0; }
    .switch span::after { width: 20px; height: 20px; left: 2px; top: 2px; box-shadow: 0 1px 3px rgba(0, 0, 0, .2); }
    .switch input:checked + span { background: var(--green-solid); }
    .switch input:checked + span::after { transform: translateX(16px); }
    .switch.busy::before { border-color: var(--fill2); border-top-color: var(--accent); }

    /* =========================================== xizmat sahifalari */
    :where(html[data-page="service"]) .hero { padding: 14px; margin-bottom: 8px; border-radius: 20px; color: #fff; background: var(--hero-bg); box-shadow: var(--hero-shadow); }
    :where(html[data-page="service"]) .hero h1 { font-size: 16px; font-weight: 650; letter-spacing: -.01em; }
    :where(html[data-page="service"]) .hero p { font-size: 12px; color: rgba(255, 255, 255, .8); }
    .hero-ic { width: 40px; height: 40px; border-radius: 12px; font-size: 19px; background: rgba(255, 255, 255, .18); box-shadow: none; }
    .lang-btn { height: 32px; min-width: 46px; border: 0; border-radius: 99px; font-size: 16px; background: rgba(255, 255, 255, .18); color: #fff; }
    .lang-btn .bi { color: rgba(255, 255, 255, .85); }
    .lang-menu { background: var(--surface-solid); color: var(--text); border: 1px solid var(--border); box-shadow: var(--shadow-pop); }
    .lang-menu button.on { background: var(--fill); }
    .lang-menu button .bi { color: var(--accent); }
    :where(html[data-page="service"]) .chips { display: grid; grid-template-columns: repeat(auto-fit, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
    :where(html[data-page="service"]) .chip { flex-wrap: wrap; gap: 0 5px; padding: 10px 12px; border: 0; border-radius: var(--radius); font-size: 11.5px; font-weight: 500; color: var(--text2); background: var(--surface); box-shadow: var(--shadow-card); }
    :where(html[data-page="service"]) .chip b { flex-basis: 100%; margin-top: 2px; font-size: 16px; font-weight: 700; letter-spacing: -.02em; color: var(--text); font-variant-numeric: tabular-nums; }
    :where(html[data-page="service"]) .chip .bi { color: var(--accent); }
    :where(html[data-page="service"]) .chip.low b { color: var(--gold); }
    .step { font-size: 11px; color: var(--hint); }
    .step .bar { height: 5px; border-radius: 99px; background: var(--fill2); }
    .step .bar i { background: var(--accent); }
    .step.done { color: var(--green); }
    .step.done .bar i { background: var(--green-solid); }
    .step.active { color: var(--text); }
    :where(html[data-page="service"]) .card { padding: 14px; }
    :where(html[data-page="service"]) .card h2 { font-size: 15px; font-weight: 650; letter-spacing: -.01em; }
    :where(html[data-page="service"]) .card h2 .bi { color: var(--accent); }
    :where(html[data-page="service"]) .card p { font-size: 12.5px; }
    .email-pill { background: var(--fill); }
    .check input { accent-color: var(--accent); }
    .notice { border: 0; border-radius: var(--r-sm); font-size: 12.5px; padding: 10px 12px; }
    .notice.info { background: var(--accent-soft); border: 0; }
    .notice.info .bi { color: var(--accent); }
    .notice.warn, :where(html[data-page="account"]) .notice { background: var(--gold-soft); border: 0; }
    .notice.err { background: var(--red-soft); border: 0; }
    .notice.ok { background: var(--green-soft); border: 0; }
    .plat { border: 0; background: var(--fill); transition: transform .12s; }
    .plat:active { transform: scale(.985); }
    .plat .ic { border-radius: 10px; background: var(--accent-soft); color: var(--accent); }
    .plat b { font-size: 13.5px; font-weight: 600; }
    .plat small { font-size: 11.5px; }
    .plat.busy::after { border-color: var(--fill2); border-top-color: var(--accent); }

    /* =========================================== admin panel (faqat to'q) */
    html[data-page="admin"] {
      --card-border: transparent; --glass: var(--fill); --surface-blur: none; --shadow: none;
      --accent3: var(--accent); --yellow: var(--gold); --blue: var(--accent);
      --line: var(--border); --surface-2: var(--fill); --ok: var(--green); --warn: var(--gold); --err: var(--red);
    }
    :where(html[data-page="admin"]) .content { padding-left: 12px; padding-right: 12px; }
    .login-screen { background: var(--bg); }
    .login-card { border: 0; border-radius: 22px; padding: 32px 20px 24px; }
    .login-logo { width: 64px; height: 64px; margin: 0 auto 14px; border-radius: 20px; display: grid; place-items: center; font-size: 30px; color: #fff; background: var(--hero-bg); box-shadow: var(--hero-shadow); }
    .login-title { background: none; color: var(--text); -webkit-text-fill-color: currentColor; font-size: 20px; letter-spacing: -.02em; }
    .login-field, .modal-field input, .settings-input { border: 0; border-radius: var(--r-sm); background: var(--fill); font-size: 16px; transition: box-shadow .15s, background .15s; }
    .login-field:focus, .modal-field input:focus, .settings-input:focus { box-shadow: inset 0 0 0 2px var(--accent); background: var(--accent-soft); }
    .login-btn, .btn-save { background: var(--accent); border-radius: 13px; font-weight: 600; }
    .login-btn { font-size: 14.5px; }
    .login-btn:hover { box-shadow: none; }
    .btn-cancel { background: var(--fill); }
    .modal-actions button { height: 44px; padding: 0 12px; border-radius: 13px; }
    .modal-overlay { background: var(--backdrop); -webkit-backdrop-filter: none; backdrop-filter: none; }
    .modal { background: var(--sheet); border: 0; border-radius: 22px 22px 0 0; padding: 8px 16px calc(18px + var(--safe-bottom, 0px)); }
    .modal-handle { width: 38px; height: 5px; border-radius: 99px; background: var(--fill2); margin-bottom: 14px; }
    .modal h2 { font-weight: 650; letter-spacing: -.015em; }
    .modal-field label { font-size: 11px; letter-spacing: .04em; }

    .v2-brand { color: var(--text2); font-size: 10.5px; opacity: 1; }
    .v2-header h1 { font-size: 22px; font-weight: 750; }
    .v2-icon-btn { border: 0; background: var(--fill); }
    :where(html[data-page="admin"]) .card { border: 0; border-radius: var(--radius); }
    .v2-kpi, .v2-health, .v2-health-list, .v2-list, .v2-stat, .v2-tok-row, .v2-tok-block, .v2-recent { border: 0; border-radius: var(--radius); }
    .v2-health.err { background: var(--red-soft); }
    .v2-kpi-value { font-weight: 700; font-size: 24px; }
    .v2-stat { border-radius: var(--r-sm); }
    .v2-stat b { font-weight: 700; }
    .v2-seg { border: 0; background: var(--fill); }
    .v2-seg button.active, .v2-seg button.active-tab { background: var(--seg-on); color: var(--text); box-shadow: 0 1px 3px rgba(0, 0, 0, .2); }
    .v2-group-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
    .v2-row-title, .v2-tok-title { font-size: 13.5px; font-weight: 600; }
    .v2-notice { border: 0; background: var(--gold-soft); color: var(--gold); }
    .v2-bar-col { background: var(--accent); }
    .v2-more { border: 0; background: var(--fill); }
    .v2-shift button { border: 0; background: var(--fill2); }
    .v2-shift button.plus { background: var(--green-soft); }
    .v2-until-row input { border: 0; background: var(--fill2); }
    .pay-tabs { background: var(--surface-solid); -webkit-backdrop-filter: none; backdrop-filter: none; }

    :where(html[data-page="admin"]) .nav { box-shadow: var(--shadow-pop); -webkit-backdrop-filter: none; backdrop-filter: none; }
    #bottomNav .nav-item { font-size: 9.5px; color: var(--hint); border-radius: 17px; padding: 7px 0 6px; }
    #bottomNav .nav-item.active, #bottomNav .nav-item.active i { color: var(--accent); }
    .nav-feat { border: 0; border-radius: 22px; background: var(--hero-bg); box-shadow: var(--hero-shadow); }
    .shop-fab { background: var(--accent); box-shadow: var(--hero-shadow); }
    .shop-cat, .shop-cat.donat, .shop-cat.limits, .shop-cat.devlogout, .shop-cat.wallet, .shop-cat.redeem { background: var(--surface); border-color: transparent; padding: 13px 14px; margin-bottom: 8px; }
    .shop-cat .shop-cat-icon, .shop-cat.devlogout .shop-cat-icon { width: 40px; height: 40px; border-radius: 12px; font-size: 19px; background: var(--accent-soft); color: var(--accent); box-shadow: none; }
    .shop-cat.donat .shop-cat-icon { background: var(--gold-soft); color: var(--gold); box-shadow: none; }
    .shop-cat.limits .shop-cat-icon, .shop-cat.wallet .shop-cat-icon { background: var(--green-soft); color: var(--green); box-shadow: none; }
    .shop-cat.redeem .shop-cat-icon { background: var(--pink-soft); color: var(--pink); box-shadow: none; }
    .shop-cat-title { font-size: 14.5px; font-weight: 600; }
    .dl-stat, .dl-stat:first-child { background: var(--surface); border-color: transparent; }
    .dl-stat-count { font-weight: 700; }
    .feat-screen { background: var(--bg); }
    .nav-back { background: var(--accent); border: 0; }
    :where(html[data-page="admin"]) .toast.success { background: var(--green-solid); color: #fff; }
    :where(html[data-page="admin"]) .toast.error { background: #d93a40; color: #fff; }

    @media (prefers-reduced-motion: reduce) { .sheet { animation: none; } }`;
}

// page — PAGES dan biri; admin panel doim to'q.
function buildUiScript(page) {
  const locked = page === "admin";
  return `
    (function () {
      var KEY = "mlbb_theme";
      var LOCKED = ${locked};
      var BG = ${JSON.stringify(THEME_BG)};
      var WORDS = {
        uz: ["Tizim", "Yorug'", "Qorong'i"],
        ru: ["Система", "Светлая", "Тёмная"],
        en: ["System", "Light", "Dark"]
      };
      var root = document.documentElement;
      var tg = window.Telegram && window.Telegram.WebApp;
      var inTelegram = Boolean(tg && tg.platform && tg.platform !== "unknown");
      var media = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;

      function read() {
        try {
          var v = localStorage.getItem(KEY);
          if (v === "light" || v === "dark") return v;
        } catch (e) { /* xotira yopiq */ }
        return "system";
      }
      var pref = read();

      function resolve() {
        if (LOCKED) return "dark";
        if (pref !== "system") return pref;
        if (inTelegram && tg.colorScheme) return tg.colorScheme === "light" ? "light" : "dark";
        return media && media.matches ? "light" : "dark";
      }

      function apply() {
        var theme = resolve();
        var changed = root.getAttribute("data-theme") !== theme;
        root.setAttribute("data-theme", theme);
        if (inTelegram) {
          ["setHeaderColor", "setBackgroundColor", "setBottomBarColor"].forEach(function (name) {
            try { if (typeof tg[name] === "function") tg[name](BG[theme]); } catch (e) { /* eski mijoz */ }
          });
        }
        if (changed) {
          try { window.dispatchEvent(new CustomEvent("mlbb:theme", { detail: theme })); } catch (e) { /* noop */ }
        }
      }

      window.mlbbTheme = {
        get: function () { return pref; },
        current: function () { return root.getAttribute("data-theme"); },
        set: function (value) {
          pref = value === "light" || value === "dark" ? value : "system";
          try { localStorage.setItem(KEY, pref); } catch (e) { /* xotira yopiq */ }
          apply();
        },
        segHtml: function (lang) {
          var words = WORDS[lang] || WORDS.uz;
          return '<div class="theme-seg" data-no-swipe>' + [["system", "circle-half"], ["light", "sun"], ["dark", "moon-stars"]].map(function (o, i) {
            var on = o[0] === pref;
            return '<button type="button" data-theme-set="' + o[0] + '" class="' + (on ? "on" : "") + '" aria-pressed="' + on + '"><i class="bi bi-' + o[1] + '" aria-hidden="true"></i>' + words[i] + "</button>";
          }).join("") + "</div>";
        },
        bind: function (scope, onChange) {
          var buttons = scope.querySelectorAll("[data-theme-set]");
          Array.prototype.forEach.call(buttons, function (b) {
            b.addEventListener("click", function () {
              window.mlbbTheme.set(b.getAttribute("data-theme-set"));
              Array.prototype.forEach.call(buttons, function (x) {
                x.classList.toggle("on", x === b);
                x.setAttribute("aria-pressed", String(x === b));
              });
              if (onChange) onChange();
            });
          });
        }
      };

      apply();
      if (inTelegram) { try { tg.onEvent("themeChanged", apply); } catch (e) { /* eski mijoz */ } }
      if (media && media.addEventListener) media.addEventListener("change", apply);
    })();`;
}

module.exports = {
  PAGES,
  THEME_BG,
  buildUiCss,
  buildUiScript,
};
