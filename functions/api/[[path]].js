// Cloudflare Pages Function: forwards /api/* to the API on Render, so the
// browser sees one origin and the __Host- session cookie (SameSite=Lax) works.
export async function onRequest({ request, env }) {
  if (!env.API_ORIGIN) {
    return new Response("API_ORIGIN is not configured", { status: 503 });
  }
  const incoming = new URL(request.url);
  const target = new URL(incoming.pathname + incoming.search, env.API_ORIGIN);
  return fetch(new Request(target, request), { redirect: "manual" });
}
