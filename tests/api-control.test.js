// Admin panel → API nazorati: token statistikasi, faol/nofaol, muddatni qisqartirish.
const assert = require("node:assert/strict");
const test = require("node:test");

const SUPABASE = "https://testproject.supabase.co/rest/v1";

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
}

function tashkentDay(offset = 0) {
  return new Date(Date.now() + 5 * 3600 * 1000 + offset * 86400000).toISOString().slice(0, 10);
}

function install(state) {
  const original = global.fetch;
  global.fetch = async (url, options = {}) => {
    const href = String(url);
    if (!href.startsWith(SUPABASE)) return jsonResponse({});
    const path = decodeURIComponent(href.slice(SUPABASE.length));
    const body = options.body ? JSON.parse(options.body) : null;
    state.db.push({ path, method: options.method || "GET", body });
    if (path.startsWith("/api_token_daily?")) {
      if (state.missing) return jsonResponse({ code: "42P01", message: 'relation "public.api_token_daily" does not exist' }, 404);
      return jsonResponse(state.daily.filter((row) => !path.includes("token_id=eq.") || path.includes(`token_id=eq.${row.token_id}&`)));
    }
    if (path.startsWith("/api_tokens?id=eq.") && options.method === "PATCH") {
      Object.assign(state.token, body);
      state.patches.push(body);
      return jsonResponse([]);
    }
    if (path.startsWith("/api_tokens?id=eq.")) return jsonResponse([state.token]);
    return jsonResponse(null);
  };
  return () => { global.fetch = original; };
}

async function adminCall(action, body, cookie = "") {
  let status = 200;
  let payload = null;
  const res = { status(c) { status = c; return this; }, setHeader(k, v) { this.h = this.h || {}; this.h[k.toLowerCase()] = v; return this; }, send(t) { payload = JSON.parse(t); return this; } };
  await require("../api/miniapp.js")({ method: "POST", headers: { cookie }, query: { action }, body: { action, ...body } }, res);
  return { status, payload, headers: res.h || {} };
}

async function withAdmin(state, fn) {
  const restore = install(state);
  process.env.SUPABASE_URL = "https://testproject.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_test-role-key";
  process.env.ADMIN_PANEL_SECRET = "panel-secret";
  process.env.ADMIN_PANEL_USERNAME = "shop-admin";
  process.env.ADMIN_PANEL_PASSWORD = "shop-pass-123";
  delete require.cache[require.resolve("../api/miniapp.js")];
  try {
    const login = await adminCall("login", { username: "shop-admin", password: "shop-pass-123" });
    await fn(String(login.headers["set-cookie"]).split(";")[0]);
  } finally {
    restore();
    for (const key of ["ADMIN_PANEL_SECRET", "ADMIN_PANEL_USERNAME", "ADMIN_PANEL_PASSWORD", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"]) delete process.env[key];
    delete require.cache[require.resolve("../api/miniapp.js")];
  }
}

test("token stats: totals, average latency, errors and recent requests", async () => {
  const state = {
    db: [], patches: [],
    token: { id: 9, expires_at: "2099-01-01T00:00:00.000Z", recent_requests: [{ t: "2026-11-30T10:00:00Z", id: "1", zone: "2", s: 200, ms: 12, c: "HIT-MEM" }] },
    daily: [
      { token_id: 9, day: tashkentDay(-1), requests: 10, ok: 8, not_found: 1, rate_limited: 0, errors: 1, latency_sum_ms: 1000, latency_count: 10, latency_max_ms: 400 },
      { token_id: 9, day: tashkentDay(), requests: 5, ok: 4, not_found: 0, rate_limited: 1, errors: 0, latency_sum_ms: 200, latency_count: 4, latency_max_ms: 90 },
    ],
  };
  await withAdmin(state, async (cookie) => {
    assert.equal((await adminCall("api_token_stats", { id: 9 })).status, 401);
    const r = await adminCall("api_token_stats", { id: 9, days: 7 }, cookie);
    assert.equal(r.status, 200);
    const d = r.payload.data;
    assert.deepEqual(d.today, { requests: 5, ok: 4, not_found: 0, rate_limited: 1, errors: 0, avg_ms: 50, max_ms: 90 });
    assert.equal(d.period.requests, 15);
    assert.equal(d.period.avg_ms, 86);
    assert.equal(d.period.max_ms, 400);
    assert.equal(d.period.errors, 1);
    assert.equal(d.series.length, 7);
    assert.equal(d.series.at(-1).day, tashkentDay());
    assert.equal(d.series.at(-1).requests, 5);
    assert.equal(d.series[0].requests, 0);
    assert.equal(d.recent.length, 1);

    const o = await adminCall("api_stats_overview", { days: 7 }, cookie);
    assert.equal(o.payload.data.today.requests, 5);
    assert.equal(o.payload.data.perTokenToday["9"].requests, 5);
  });
});

test("stats without the 030 migration report migrationMissing instead of failing", async () => {
  const state = { db: [], patches: [], token: { id: 9 }, daily: [], missing: true };
  await withAdmin(state, async (cookie) => {
    const r = await adminCall("api_token_stats", { id: 9 }, cookie);
    assert.equal(r.status, 200);
    assert.equal(r.payload.data.migrationMissing, true);
  });
});

test("set active / inactive and shorten the expiry", async () => {
  const future = new Date(Date.now() + 30 * 86400000).toISOString();
  const state = { db: [], patches: [], token: { id: 9, expires_at: future, is_revoked: false }, daily: [] };
  await withAdmin(state, async (cookie) => {
    const off = await adminCall("api_token_set_active", { id: 9, active: false }, cookie);
    assert.deepEqual(off.payload.data, { is_revoked: true });
    assert.equal(state.token.is_revoked, true);
    await adminCall("api_token_set_active", { id: 9, active: true }, cookie);
    assert.equal(state.token.is_revoked, false);

    const shorter = await adminCall("api_token_set_expiry", { id: 9, shift_days: -10 }, cookie);
    assert.equal(shorter.status, 200);
    assert.equal(Date.parse(shorter.payload.data.expires_at), Date.parse(future) - 10 * 86400000);

    const past = await adminCall("api_token_set_expiry", { id: 9, shift_days: -60 }, cookie);
    assert.equal(past.payload.error, "until_in_past");

    const until = await adminCall("api_token_set_expiry", { id: 9, until: tashkentDay(3) }, cookie);
    assert.equal(until.status, 200);
    assert.equal(until.payload.data.expires_at, new Date(`${tashkentDay(3)}T23:59:59+05:00`).toISOString());

    assert.equal((await adminCall("api_token_set_expiry", { id: 9 }, cookie)).payload.error, "invalid_shift");
    assert.equal((await adminCall("api_token_set_expiry", { id: 9, until: "01.01.2030" }, cookie)).payload.error, "invalid_until");
  });
});
