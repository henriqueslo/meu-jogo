/* Contadores diários de uso/saúde, gravados no D1 (tabela `metrics`).
 * Só nomes de eventos e contagens — nada de IP, nome de time, token ou conteúdo.
 * Consulta: `wrangler d1 execute minhalineup --remote --command "SELECT ... FROM metrics ..."`
 * (ver docs/OPERACAO.md). Eventos dentro das salas (game_done, ws_*) vão para o log estruturado. */
import { dayOf } from "./handler.js";
import { log } from "./log.js";

/* Rota "genérica" (sem códigos de sala) para rótulos de log. */
export const routeOf = (pathname) => pathname.replace(/\/+$/, "").replace(/^\/api\/v1\/(cups|auctions)\/[^/]+/, "/api/v1/$1/:code");

/* Que contador esta resposta incrementa? (null = nenhum) */
export function metricFor(method, pathname, status) {
  const route = routeOf(pathname);
  if (status >= 500) return "server_error";
  if (status === 429) return "rate_limited";
  if (method === "POST" && status === 201) {
    if (route === "/api/v1/cups") return "cup_created";
    if (route === "/api/v1/auctions") return "auction_created";
    if (route === "/api/v1/daily/entries") return "daily_entry";
  }
  if (route === "/api/v1/daily/entries" && method === "POST") {
    if (status === 422) return "daily_rejected";
    if (status === 409) return "daily_duplicate";
  }
  if (/\/:code\/ws$/.test(route)) {
    if (status === 403) return "ws_forbidden_origin";
  }
  return null;
}

/* Os contadores NÃO vão ao D1 a cada resposta: são somados na memória e gravados juntos, uma vez por janela. Uma enxurrada
 * de requisições recusadas (422, 429, 409...) viraria uma escrita no D1 por requisição e queimaria a cota gratuita
 * (100 mil linhas escritas por dia). Com a janela, mil recusas viram um contador com n = 1000.
 * A janela é menor que os 30 s que o Cloudflare dá para o waitUntil terminar depois da resposta. */
export const FLUSH_MS = 20_000;
export const createMetricsBuffer = () => ({ pending: new Map(), scheduled: false });
const shared = createMetricsBuffer();                                // um por isolate
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Conta a resposta e registra 5xx. O 1º evento de uma janela devolve uma promessa que só termina depois de gravar o lote
 * (o index.js a entrega ao waitUntil); os demais entram nesse lote e devolvem na hora. Nunca lança: monitoramento não
 * pode derrubar o jogo. */
export async function observe(request, response, store, now = new Date(), { buffer = shared, flushMs = FLUSH_MS } = {}) {
  try {
    const { pathname } = new URL(request.url);
    const name = metricFor(request.method, pathname, response.status);
    if (!name) return;
    if (response.status >= 500) log("http_5xx", { route: routeOf(pathname), status: response.status, method: request.method }, "error");
    const key = `${dayOf(now)}|${name}`;
    buffer.pending.set(key, (buffer.pending.get(key) ?? 0) + 1);
    if (buffer.scheduled) return;                                    // já há uma gravação marcada: este evento entra nela
    buffer.scheduled = true;
    await sleep(flushMs);
    const lote = [...buffer.pending].map(([k, n]) => { const [dia, nome] = k.split("|"); return [dia, nome, n]; });
    buffer.pending.clear(); buffer.scheduled = false;                // se a gravação falhar, o lote se perde (são só contadores): sem tentar de novo para sempre
    await store.countMany(lote);
  } catch (e) {
    buffer.scheduled = false;
    log("metrics_failed", { message: String(e?.message ?? e) }, "warn");
  }
}
