// Soxta Supabase REST (bot_settings) va Telegram — control.test.js uchun.
const SUPABASE = "https://control.supabase.test";

function createControlBackend() {
  const rows = new Map();
  const telegram = [];
  const peers = [];
  const state = { failDb: false, peer: null };
  const reviews = []; // service_reviews

  function matches(row, params) {
    for (const [name, filter] of params) {
      if (!["key", "value", "updated_at"].includes(name)) continue;
      const at = filter.indexOf(".");
      const op = filter.slice(0, at);
      const arg = filter.slice(at + 1);
      const cell = name === "value" ? JSON.stringify(row.value) : String(row[name] || "");
      if (op === "eq" && cell !== arg) return false;
      if (op === "like" && !cell.startsWith(arg.replace(/\*$/, ""))) return false;
      if (op === "gte" && !(cell >= arg)) return false;
      if (op === "lt" && !(cell < arg)) return false;
    }
    return true;
  }

  const respond = (payload, status = 200, headers = {}) => new Response(JSON.stringify(payload), { status, headers });

  async function fetchFn(input, options = {}) {
    const url = new URL(String(input));
    const method = String(options.method || "GET").toUpperCase();
    const body = options.body ? JSON.parse(options.body) : undefined;

    if (url.host === "api.telegram.org") {
      const name = url.pathname.split("/").pop();
      telegram.push({ method: name, body });
      if (name === "sendMessage") return respond({ ok: true, result: { chat: { id: Number(body.chat_id), username: `admin${body.chat_id}`, first_name: "Admin" } } });
      if (name === "getMe") return respond({ ok: true, result: { username: "devcheckmlbbidBot", first_name: "Beta" } });
      if (name === "getWebhookInfo") return respond({ ok: true, result: { url: "https://dev-mlbb.nurali.uz/tg", pending_update_count: 0 } });
      return respond({ ok: true, result: true });
    }
    if (url.pathname === "/v1") return respond({ ok: true });
    if (url.pathname === "/api/control") {
      peers.push(body);
      return state.peer ? state.peer(body) : respond({ error: "not found" }, 404);
    }
    if (url.origin !== SUPABASE) throw new Error(`unexpected fetch ${url}`);
    if (state.failDb) return respond({ message: "down" }, 500);

    if (url.pathname.endsWith("/service_reviews")) {
      if (method === "POST") {
        const row = { id: reviews.length + 1, rating: null, comment: null, hidden: false, ...body };
        reviews.push(row);
        return respond([row], 201);
      }
      const q = url.searchParams;
      const found = reviews.filter((r) => r.rating !== null && ["id", "service", "hidden"].every((k) => !q.has(k) || q.get(k) === `eq.${r[k]}`));
      if (method === "PATCH") for (const row of found) Object.assign(row, body);
      const offset = Number(q.get("offset") || 0);
      return respond(found.map((r) => ({ ...r })).slice(offset, offset + Number(q.get("limit") || 100)));
    }
    if (url.pathname.endsWith("/service_review_prefs")) return respond([{ user_id: 11 }]);
    if (url.pathname.endsWith("/bot_users") && /username|preferred_language/.test(url.searchParams.get("select"))) return respond([{ user_id: 11, username: "ali", first_name: "Ali" }]);

    if (!url.pathname.endsWith("/bot_settings")) {
      return respond(url.pathname.endsWith("/wallet_topups") || url.pathname.endsWith("/api_token_daily") ? [] : [{}], 200, { "content-range": "0-0/7" });
    }
    const prefer = String(options.headers?.prefer || "");
    if (method === "POST") {
      if (rows.has(body.key)) {
        if (prefer.includes("ignore-duplicates")) return respond([]);
        if (!prefer.includes("merge-duplicates")) return respond({ message: "duplicate key" }, 409);
      }
      const row = { updated_at: new Date().toISOString(), ...rows.get(body.key), ...body };
      rows.set(body.key, row);
      return respond([row], 201);
    }
    const found = [...rows.values()].filter((row) => matches(row, url.searchParams));
    if (method === "PATCH") for (const row of found) Object.assign(row, body);
    if (method === "DELETE") for (const row of found) rows.delete(row.key);
    return respond(found);
  }

  return { rows, telegram, peers, reviews, state, fetchFn };
}

module.exports = { SUPABASE, createControlBackend };
