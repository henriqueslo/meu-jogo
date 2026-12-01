/* Entrada do Cloudflare Worker.
 *   /api/v1/cups*, /api/v1/auctions* -> salas de campeonato e de leilão (Durable Objects)
 *   /api/*                         -> desafio do dia, saúde (D1)
 *   resto                          -> arquivos estáticos
 * Cada resposta de API é contada em segundo plano (metrics.js) sem atrasar o jogador. */
import { handle } from "./handler.js";
import { handleRooms } from "./rooms-api.js";
import { d1Store } from "./d1store.js";
import { observe } from "./metrics.js";
import { runPurge } from "./retention.js";
import { log } from "./log.js";

export { CupRoom, AuctionRoom } from "./room-do.js";

/* GETs públicos que todo visitante pede e que mudam pouco: ficam no cache de borda da Cloudflare (Cache API) pelo tempo que a própria
 * resposta declara em Cache-Control (/daily até 60 s, ranking e health 30 s). Assim o D1 é lido uma vez por janela e por
 * ponto de presença, e não uma vez por visita. (O Worker ainda roda a cada visita: a cota de requisições não muda.) */
const CACHEAVEL = new Set(["/api/v1/daily", "/api/v1/daily/leaderboard", "/api/v1/health"]);
async function comCacheDeBorda(request, ctx, calcula) {
  const url = new URL(request.url), cache = globalThis.caches?.default;
  if (!cache || request.method !== "GET" || !CACHEAVEL.has(url.pathname.replace(/\/+$/, ""))) return calcula();
  const chave = new Request(url.toString(), { method: "GET" });         // sem cabeçalhos: IP, cookie e origem não entram na chave
  try { const guardada = await cache.match(chave); if (guardada) return guardada; }
  catch (e) { log("cache_failed", { op: "match", message: String(e?.message ?? e) }, "warn"); return calcula(); }
  const res = await calcula();
  if (res.status === 200 && /max-age=[1-9]/.test(res.headers.get("cache-control") ?? "")) {
    const copia = res.clone();
    ctx.waitUntil((async () => { try { await cache.put(chave, copia); } catch (e) { log("cache_failed", { op: "put", message: String(e?.message ?? e) }, "warn"); } })());
  }
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const store = d1Store(env.DB);
    const res = (await handleRooms(request, env)) ?? (await comCacheDeBorda(request, ctx, () => handle(request, env, store)));
    ctx.waitUntil(observe(request, res, store, new Date(), { flushMs: env.METRICS_FLUSH_MS === undefined ? undefined : Number(env.METRICS_FLUSH_MS) }));
    return res;
  },
  // Cron diário (wrangler.toml [triggers]): aplica os prazos de retenção da Política de Privacidade.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runPurge(d1Store(env.DB)));
  },
};
