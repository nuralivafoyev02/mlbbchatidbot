// admin-mlbb.nurali.uz → Vercel'dagi api/control.js. Faqat panel yo'llari
// o'tadi: bu domen orqali boshqa sahifa yoki API ochilmaydi.
const PANEL_PATH = "/api/control";
const STATIC_PATHS = new Set(["/logo.jpg", "/favicon.ico"]);

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const isPage = pathname === "/" && (request.method === "GET" || request.method === "HEAD");
    const isApi = pathname === PANEL_PATH && request.method === "POST";
    const isStatic = STATIC_PATHS.has(pathname) && request.method === "GET";

    if (pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n");
    if (!isPage && !isApi && !isStatic) {
      return request.method === "GET" ? Response.redirect(new URL("/", request.url).toString(), 302) : new Response("Not found", { status: 404 });
    }

    const headers = new Headers(request.headers);
    headers.delete("host");
    // Kirish limiti shu IP bo'yicha hisoblanadi — mijoz yuborgan qiymat o'tmasin.
    headers.set("x-real-ip", request.headers.get("cf-connecting-ip") || "");
    try {
      const upstream = await fetch(`${env.UPSTREAM}${isStatic ? pathname : PANEL_PATH}`, {
        method: request.method,
        headers,
        body: isApi ? request.body : undefined,
        redirect: "manual",
      });
      const response = new Response(upstream.body, upstream);
      response.headers.set("strict-transport-security", "max-age=31536000");
      return response;
    } catch {
      return isApi
        ? Response.json({ ok: false, error: "upstream_unavailable" }, { status: 502 })
        : new Response("Panel vaqtincha ochilmayapti. Birozdan keyin qayta urinib ko'ring.", { status: 502, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  },
};
