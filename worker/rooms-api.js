/* Rotas HTTP/WebSocket das salas multiplayer (campeonato e leilão).
 *   POST /api/v1/{cups|auctions}            -> 201 { code }   (cria a sala; rate limit por rede)
 *   GET  /api/v1/{cups|auctions}/:code/ws   -> upgrade WebSocket (mesma origem obrigatória)
 * Protocolo das mensagens: docs/API.md. */
import { ApiError, json, problem, secretOf, sha256Hex } from "./handler.js";
import { newCode, isCode, normalizeCode, originAllowed } from "./rooms.js";
import { log } from "./log.js";

/* Limites por rede e por MINUTO (o Rate Limiting binding só tem janelas de 10 ou 60 s). Têm de bater com o wrangler.toml. */
export const MAX_ROOMS_PER_MINUTE = 3;
export const MAX_INFO_PER_MINUTE = 20;
export const MAX_WS_PER_MINUTE = 30;                                 // conexões novas por rede e minuto (reconectar e trocar de sala cabem folgado)
const KINDS = { cups: { ns: "CUP", key: "cup" }, auctions: { ns: "AUCTION", key: "auction" } };

const randomSeed = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0];

/* Pode seguir? Usa o limitador da Cloudflare (sem escrever no nosso banco). Se ele não existir ou falhar, deixa passar:
 * o limite é proteção contra abuso, nunca pode derrubar o jogo. A chave é um hash do IP (o IP não sai daqui). */
const avisados = new Set();                                          // um aviso por motivo e por binding em cada isolate: sem inundar o log
function avisa(evento, binding) {
  const k = evento + ":" + binding;
  if (avisados.has(k)) return;
  avisados.add(k); log(evento, { binding }, "warn");                   // só o nome do binding: nada do erro, da chave ou do IP
}
async function allowed(limiter, key, binding) {
  if (!limiter) { avisa("limiter_missing", binding); return true; }
  try { return (await limiter.limit({ key })).success; } catch { avisa("limiter_error", binding); return true; }
}
const keyOf = async (prefix, request, env) => prefix + ":" + (await sha256Hex(`${secretOf(env)}|${request.headers.get("cf-connecting-ip") ?? "0.0.0.0"}`));

export async function createRoom(request, env, kind = KINDS.cups) {
  if (!(await allowed(env.RATE_CREATE, await keyOf(kind.key, request, env), "RATE_CREATE"))) {
    throw new ApiError(429, "rate-limited", "Too many requests", "Muitas salas criadas em pouco tempo. Aguarde um minuto.", { retry_after: 60 });
  }
  for (let i = 0; i < 4; i++) {                                      // colisão de código é raríssima; tenta de novo
    const code = newCode();
    const res = await env[kind.ns].get(env[kind.ns].idFromName(code)).fetch("https://room/init", {
      method: "POST", body: JSON.stringify({ code, seed: randomSeed() }),
    });
    if (res.status === 201) return json({ code }, 201);
    if (res.status !== 409) break;
  }
  throw new Error("não foi possível criar a sala");
}

/* Existe? (usado para validar a sala guardada antes de oferecer "voltar"). Não revela mais que a fase. */
export async function roomInfo(request, env, rawCode, kind = KINDS.cups) {
  const code = normalizeCode(rawCode);
  if (!isCode(code)) throw new ApiError(404, "not-found", "Not found", "Sala inexistente.");
  // limite por rede: impede varrer códigos para descobrir salas existentes
  if (!(await allowed(env.RATE_INFO, await keyOf("info", request, env), "RATE_INFO"))) {
    throw new ApiError(429, "rate-limited", "Too many requests", "Muitas consultas. Aguarde um minuto.", { retry_after: 60 });
  }
  const res = await env[kind.ns].get(env[kind.ns].idFromName(code)).fetch("https://room/info");
  if (res.status === 404) throw new ApiError(404, "not-found", "Not found", "Sala inexistente.");
  return json({ exists: true, ...(await res.json()) });
}

export async function roomSocket(request, env, rawCode, kind = KINDS.cups) {
  const code = normalizeCode(rawCode);
  if (!isCode(code)) throw new ApiError(404, "not-found", "Not found", "Sala inexistente.");
  if (request.headers.get("upgrade") !== "websocket") throw new ApiError(426, "upgrade-required", "Upgrade required", "Use WebSocket.");
  if (!originAllowed(request)) throw new ApiError(403, "forbidden-origin", "Forbidden origin", "Origem não permitida.");
  // Só depois das checagens baratas: cada tentativa que passa daqui acorda um Durable Object (uma requisição da cota deles),
  // inclusive de sala que não existe. O limite por rede impede varrer códigos ou lotar a cota por esse caminho.
  if (!(await allowed(env.RATE_WS, await keyOf("ws", request, env), "RATE_WS"))) {
    throw new ApiError(429, "rate-limited", "Too many requests", "Muitas conexões em pouco tempo. Aguarde um minuto.", { retry_after: 60 });
  }
  return env[kind.ns].get(env[kind.ns].idFromName(code)).fetch(request);
}

/* Retorna Response se a rota for de salas, senão null. */
export async function handleRooms(request, env) {
  const { pathname } = new URL(request.url);
  const path = pathname.replace(/\/+$/, "");
  try {
    const c = path.match(/^\/api\/v1\/(cups|auctions)$/);
    if (c) {
      if (request.method !== "POST") throw new ApiError(405, "method-not-allowed", "Method not allowed", "Use POST.");
      return await createRoom(request, env, KINDS[c[1]]);
    }
    const m = path.match(/^\/api\/v1\/(cups|auctions)\/([^/]+)\/ws$/);
    if (m && request.method === "GET") return await roomSocket(request, env, m[2], KINDS[m[1]]);
    const i = path.match(/^\/api\/v1\/(cups|auctions)\/([^/]+)$/);
    if (i && request.method === "GET") return await roomInfo(request, env, i[2], KINDS[i[1]]);
    return null;
  } catch (e) {
    if (e instanceof ApiError) return problem(e, path);
    log("error", { where: "rooms", message: String(e?.message ?? e) }, "error");
    return problem(new ApiError(500, "internal", "Internal error", "Erro interno."), path);
  }
}
