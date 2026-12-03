/* API do Desafio Semanal (v1). Independe de Cloudflare: recebe um `store` e um `env`,
 * então roda igual em teste (store em memória) e em produção (D1).
 *
 *   GET  /api/v1/weekly               -> { week, day, seed, ends_at, google_client_id }
 *   POST /api/v1/weekly/me            -> { week, submitted, rank?, podium? }     (com o login do Google)
 *   POST /api/v1/weekly/entries       -> 201 { entry, rank }                     (com o login do Google)
 *   GET  /api/v1/weekly/leaderboard   -> { week, day, data:[...] }
 *   POST /api/v1/weekly/prize         -> { week, pos }                           (top 3 da semana que fechou)
 *   (/api/v1/daily* continua respondendo igual: é o nome antigo, para quem ainda tiver a página velha aberta.)
 *
 * A semana vira na SEGUNDA 00:00 de Brasília e o ranking fecha domingo 23:59. Cada conta Google participa UMA vez por semana.
 * Da conta guardamos só um código embaralhado (HMAC do número da conta), nunca nome, foto ou e-mail. O e-mail só é guardado
 * para quem ficou no TOP 3 e pediu o prêmio (é o contato da premiação); ver docs/PRIVACIDADE-CHECKLIST.md.
 * O cliente NUNCA envia resultado: envia o log do draft; o servidor re-simula.
 * Erros: application/problem+json (RFC 7807). */
import {
  verifyDraft, resolveSquad, createTournament, playToEnd, summarize,
  sanitizeTeamName, STYLES, MAX_REFRESHES,
} from "../site/js/engine.js";
import { moderateName, NAME_BLOCKED_MESSAGE } from "../site/js/moderation.js";
import { log } from "./log.js";
import { RANK_CAP } from "./rank.js";
import { verifyGoogleIdToken, TokenError } from "./google.js";

export { RANK_CAP };

const MAX_BODY = 8192;                                     // o ID token do Google ocupa ~1-2 KB
/* Uma conta = uma participação; o limite por rede só barra quem cria contas em massa (casas e repúblicas dividem a rede). */
export const MAX_ENTRIES_PER_IP_PER_WEEK = 10;
export const PODIUM = 3;
const DAY_MS = 86_400_000, WEEK_MS = 7 * DAY_MS;
const ERR = (s) => `https://minhalineup.com/errors/${s}`;

export class ApiError extends Error {
  constructor(status, slug, title, detail, extra = {}) { super(detail); Object.assign(this, { status, slug, title, detail, extra }); }
}

export const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export const problem = (e, instance) =>
  new Response(JSON.stringify({ type: ERR(e.slug), title: e.title, status: e.status, detail: e.detail, instance, ...e.extra }), {
    status: e.status, headers: { "content-type": "application/problem+json; charset=utf-8", "cache-control": "no-store", ...(e.extra.retry_after ? { "retry-after": String(e.extra.retry_after) } : {}) },
  });

/* Dia no fuso de São Paulo. */
export function dayOf(now) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/* Segundos até a meia-noite de São Paulo (o Brasil está sem horário de verão: UTC-3 fixo). */
export function secondsToNextDay(now) {
  const next = Date.parse(`${dayOf(now)}T00:00:00-03:00`) + DAY_MS;
  return Math.ceil((next - now.getTime()) / 1000);
}

/* A semana do desafio = a data (YYYY-MM-DD) da SEGUNDA-FEIRA dela, no fuso de São Paulo. */
export function weekOf(now) {
  const meioDia = Date.parse(`${dayOf(now)}T12:00:00Z`);
  const voltar = (new Date(meioDia).getUTCDay() + 6) % 7;              // segunda = 0 … domingo = 6
  return new Date(meioDia - voltar * DAY_MS).toISOString().slice(0, 10);
}
/* Quando a semana `week` acaba (segunda seguinte, 00:00 de Brasília), em ms. */
export const weekEndsAt = (week) => Date.parse(`${week}T00:00:00-03:00`) + WEEK_MS;
export const secondsToNextWeek = (now) => Math.ceil((weekEndsAt(weekOf(now)) - now.getTime()) / 1000);
/* A semana anterior (a que acabou de fechar). */
export const previousWeek = (week) => new Date(Date.parse(`${week}T12:00:00Z`) - WEEK_MS).toISOString().slice(0, 10);

/* Falha FECHADA: sem segredo configurado o desafio fica indisponível (500), em vez de
 * cair num valor padrão público que permitiria prever as seeds de qualquer semana. */
export function secretOf(env) {
  if (typeof env?.DAILY_SECRET !== "string" || env.DAILY_SECRET.length < 16) throw new Error("DAILY_SECRET ausente ou curto demais");
  return env.DAILY_SECRET;
}

/* Seed da semana: HMAC-SHA256 com o segredo do servidor (32 bits do resultado). Quem vê a seed desta semana (ela é pública)
 * não consegue calcular a das outras nem o segredo: um HMAC não se inverte. (O hash de 32 bits que o jogo usa
 * para embaralhar, hashSeed, é invertível passo a passo e NÃO serve para isso.) */
const enc = new TextEncoder();
let chaveEm = { secret: null, key: null };
async function hmacKey(secret) {
  if (chaveEm.secret !== secret) chaveEm = { secret, key: await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]) };
  return chaveEm.key;
}
const hmac = async (texto, env) => new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secretOf(env)), enc.encode(texto)));
export async function seedForWeek(week, env) {
  const mac = await hmac(`seed|week|${week}`, env);
  return ((mac[0] << 24) | (mac[1] << 16) | (mac[2] << 8) | mac[3]) >>> 0;
}
/* O "jogador" no ranking: o número da conta Google embaralhado com o segredo (128 bits). Não dá para voltar à conta,
 * e sem o segredo ninguém liga o código a uma pessoa. */
export async function playerIdOf(sub, env) {
  return [...(await hmac(`pid|google|${sub}`, env)).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* tier: 4 perfeito · 3 campeão · 2 playoffs · 1 eliminado no suíço */
const tierOf = (s) => (s.perfeito ? 4 : s.isChampion ? 3 : s.wasInPlayoffs ? 2 : 1);

async function readJson(request) {
  const len = Number(request.headers.get("content-length") ?? 0);
  if (len > MAX_BODY) throw new ApiError(413, "payload-too-large", "Payload too large", "Corpo da requisição acima do limite.");
  /* O tipo de mídia tem de SER application/json (parâmetros como charset são aceitos). Um "contém" deixava passar
   * "text/plain; x=application/json": um site de terceiros consegue mandar isso sem pedir permissão (sem preflight). */
  const tipo = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (tipo !== "application/json") {
    throw new ApiError(415, "unsupported-media-type", "Unsupported media type", "Use Content-Type: application/json.");
  }
  const text = await request.text();
  if (text.length > MAX_BODY) throw new ApiError(413, "payload-too-large", "Payload too large", "Corpo da requisição acima do limite.");
  try { return JSON.parse(text); } catch { throw new ApiError(400, "invalid-json", "Invalid JSON", "O corpo não é JSON válido."); }
}

/* O navegador sempre manda Origin num POST entre sites. Se veio e não é o próprio site, não é o nosso jogo falando
 * (clientes sem Origin, como curl, continuam valendo: o login, o limite por rede e a re-simulação são a defesa deles). */
function sameOrigin(request, url) {
  const o = request.headers.get("origin");
  if (o === null) return true;
  try { return new URL(o).host === url.host; } catch { return false; }   // "null" (iframe isolado, arquivo local) não vale
}

/* Confere o login do Google que veio no corpo. Devolve { pid, claims }. Sem Client ID configurado, o ranking fica fechado (503). */
async function loginOf(body, env, now, deps) {
  if (typeof env?.GOOGLE_CLIENT_ID !== "string" || !env.GOOGLE_CLIENT_ID) {
    throw new ApiError(503, "login-unavailable", "Login unavailable", "O login com Google ainda não foi configurado. Tente mais tarde.");
  }
  let claims;
  try { claims = await deps.verifyIdToken(body?.id_token, { clientId: env.GOOGLE_CLIENT_ID, now: now.getTime() }); }
  catch (e) {
    if (e instanceof TokenError) throw new ApiError(401, "login-required", "Login required", `Entre com o Google para participar (${e.message}).`);
    throw e;
  }
  return { pid: await playerIdOf(claims.sub, env), claims };
}

async function podiumOf(store, week, pid) {
  const pos = (await store.leaderboard(week, PODIUM)).findIndex((r) => r.player_id === pid) + 1;
  return pos > 0 ? pos : null;
}

async function submitEntry(request, env, store, now, deps) {
  if (!sameOrigin(request, new URL(request.url))) throw new ApiError(403, "forbidden-origin", "Forbidden", "Origem não permitida.");
  const body = await readJson(request);
  const week = weekOf(now);
  const teamName = sanitizeTeamName(body?.team_name);
  if (teamName.length < 2) throw new ApiError(422, "validation-error", "Validation error", "team_name precisa de 2–24 caracteres válidos.", { errors: [{ field: "team_name" }] });
  if (!moderateName(teamName).ok) throw new ApiError(422, "validation-error", "Validation error", NAME_BLOCKED_MESSAGE, { errors: [{ field: "team_name" }] });
  if (!STYLES.includes(body?.style)) throw new ApiError(422, "validation-error", "Validation error", "style inválido.", { errors: [{ field: "style" }] });
  const { pid } = await loginOf(body, env, now, deps);
  const seed = await seedForWeek(week, env);

  let squad;
  try { squad = resolveSquad(verifyDraft(seed, body?.draft)); }
  catch (e) { throw new ApiError(422, "invalid-draft", "Invalid draft", `Draft não confere com o desafio desta semana: ${e.message}.`, { errors: [{ field: "draft" }] }); }

  // Anti-abuso: IP só em forma de hash com sal da semana (não guardamos o IP).
  const ip = request.headers.get("cf-connecting-ip") ?? "0.0.0.0";
  const ipHash = await sha256Hex(`${secretOf(env)}|${week}|${ip}`);
  const limite = () => new ApiError(429, "rate-limited", "Too many requests", "Limite semanal de participações por rede atingido.", { retry_after: 3600 });
  const jaParticipou = () => new ApiError(409, "already-submitted", "Already submitted", "Esta conta Google já participou do desafio desta semana.");
  // Estas duas leituras só evitam a simulação (cara) de quem já não pode entrar; quem decide de verdade é a gravação abaixo.
  if ((await store.countByIp(week, ipHash)) >= MAX_ENTRIES_PER_IP_PER_WEEK) throw limite();
  if (await store.hasEntry(week, pid)) throw jaParticipou();

  // Re-simulação autoritativa
  const t = createTournament({ teamName, squad, style: body.style, seed });
  playToEnd(t);
  const s = summarize(t);
  const entry = {
    day: week, player_id: pid, team_name: teamName, style: s.style, forca: s.forca,
    wins: s.wins, losses: s.losses, tier: tierOf(s), champion: s.isChampion ? 1 : 0, perfeito: s.perfeito ? 1 : 0,
    squad_json: JSON.stringify(Object.fromEntries(Object.entries(squad).map(([r, p]) => [r, p.nick]))),
    ip_hash: ipHash, created_at: now.toISOString(),
  };
  // Conferir e gravar numa só operação: requisições simultâneas não furam o limite por rede nem a regra de um envio por conta.
  const gravou = await store.insertEntryLimited(entry, MAX_ENTRIES_PER_IP_PER_WEEK);
  if (gravou === "limit") throw limite();
  if (gravou === "duplicate") throw jaParticipou();
  const rank = await store.rankOf(week, entry, RANK_CAP);
  const { ip_hash, squad_json, player_id, day, ...pub } = entry;
  return json({ entry: { ...pub, week: day, day, squad: JSON.parse(squad_json) }, rank, ...(rank > RANK_CAP ? { rank_capped: true } : {}) }, 201);
}

/* Situação da conta: já jogou esta semana? Ficou no pódio da semana que fechou (e já pediu o prêmio)? Não grava nada. */
async function me(request, env, store, now, deps) {
  if (!sameOrigin(request, new URL(request.url))) throw new ApiError(403, "forbidden-origin", "Forbidden", "Origem não permitida.");
  const { pid } = await loginOf(await readJson(request), env, now, deps);
  const week = weekOf(now), anterior = previousWeek(week);
  const minha = await store.entryOf(week, pid);
  const pos = await podiumOf(store, anterior, pid);
  return json({
    week, submitted: !!minha,
    ...(minha ? { rank: await store.rankOf(week, minha, RANK_CAP) } : {}),
    ...(pos ? { podium: { week: anterior, pos, claimed: await store.hasPrize(anterior, pid) } } : {}),
  });
}

/* Prêmio: só o TOP 3 da semana que acabou de fechar. Para quem está no pódio guardamos o e-mail (verificado pelo Google) para
 * o contato da premiação; para qualquer outra conta NADA é gravado. */
async function claimPrize(request, env, store, now, deps) {
  if (!sameOrigin(request, new URL(request.url))) throw new ApiError(403, "forbidden-origin", "Forbidden", "Origem não permitida.");
  const { pid, claims } = await loginOf(await readJson(request), env, now, deps);
  const week = previousWeek(weekOf(now));
  const pos = await podiumOf(store, week, pid);
  if (!pos) throw new ApiError(404, "not-on-podium", "Not on podium", "Esta conta Google não ficou no top 3 da semana passada. Nada foi guardado.");
  if (typeof claims.email !== "string" || claims.email_verified !== true || claims.email.length > 254) {
    throw new ApiError(422, "email-unverified", "Email unverified", "O Google não confirmou o e-mail desta conta.");
  }
  await store.savePrize({ week, pos, player_id: pid, email: claims.email, claimed_at: now.toISOString() });
  return json({ week, pos });
}

const ALIAS = (p) => p.replace(/^\/api\/v1\/daily(?=\/|$)/, "/api/v1/weekly");
const isWeek = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s ?? "");

export async function handle(request, env, store, now = new Date(), deps = { verifyIdToken: verifyGoogleIdToken }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const rota = ALIAS(path);
  try {
    // Saúde (para monitor externo de uptime): confirma que o Worker e o D1 respondem. Sem dados sensíveis.
    if (path === "/api/v1/health" && request.method === "GET") {
      let db = false;
      try { db = await store.ping(); } catch { db = false; }
      return json({ ok: db, db, time: now.toISOString() }, db ? 200 : 503, { "cache-control": db ? "public, max-age=30" : "no-store" });
    }
    if (rota === "/api/v1/weekly" && request.method === "GET") {
      const week = weekOf(now);
      // Cache curto no navegador (menos invocações do Worker), mas nunca atravessa a virada da semana: a seed não fica velha.
      const maxAge = Math.max(1, Math.min(60, secondsToNextWeek(now)));
      return json({ week, day: week, seed: await seedForWeek(week, env), max_refreshes: MAX_REFRESHES, ends_at: new Date(weekEndsAt(week)).toISOString(),
        google_client_id: typeof env?.GOOGLE_CLIENT_ID === "string" ? env.GOOGLE_CLIENT_ID : null }, 200, { "cache-control": `public, max-age=${maxAge}` });
    }
    const soPost = (fn) => { if (request.method !== "POST") throw new ApiError(405, "method-not-allowed", "Method not allowed", "Use POST."); return fn(request, env, store, now, deps); };
    if (rota === "/api/v1/weekly/entries") return await soPost(submitEntry);
    if (rota === "/api/v1/weekly/me") return await soPost(me);
    if (rota === "/api/v1/weekly/prize") return await soPost(claimPrize);
    if (rota === "/api/v1/weekly/leaderboard" && request.method === "GET") {
      const pedida = url.searchParams.get("week") ?? url.searchParams.get("day");
      const week = isWeek(pedida) ? weekOf(new Date(`${pedida}T12:00:00-03:00`)) : weekOf(now);      // qualquer dia da semana leva à segunda dela
      const limit = Math.min(50, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "20", 10) || 20));
      const rows = await store.leaderboard(week, limit);
      return json({ week, day: week, data: rows.map((r, i) => ({ rank: i + 1, team_name: r.team_name, style: r.style, forca: r.forca, wins: r.wins, losses: r.losses, tier: r.tier, champion: !!r.champion, perfeito: !!r.perfeito, squad: JSON.parse(r.squad_json) })) },
        200, { "cache-control": "public, max-age=30" });
    }
    throw new ApiError(404, "not-found", "Not found", "Recurso inexistente.");
  } catch (e) {
    if (e instanceof ApiError) return problem(e, path);
    log("error", { where: "api", message: String(e?.message ?? e) }, "error"); // não vaza detalhes ao cliente; sem corpo/IP
    return problem(new ApiError(500, "internal", "Internal error", "Erro interno."), path);
  }
}

/* Ordem do ranking: melhor tier, mais vitórias, MENOR força (zebra vale mais), quem enviou antes. */
export const ORDER = (a, b) => b.tier - a.tier || b.wins - a.wins || a.forca - b.forca || (a.created_at < b.created_at ? -1 : 1);

/* Store em memória (testes e dev local). */
export function memoryStore() {
  const rows = [];
  return {
    rows,
    counts: new Map(),
    async count(day, name, n = 1) { const k = day + "|" + name; this.counts.set(k, (this.counts.get(k) ?? 0) + n); },
    async countMany(lista) { for (const [day, name, n] of lista) await this.count(day, name, n); },
    async ping() { return true; },
    async purge({ today, entriesBefore, metricsBefore, prizesBefore = "" }) {
      const before = this.rows.length;
      const premiosAntes = this.prizes.length;
      this.prizes = this.prizes.filter((p) => p.week >= prizesBefore);
      for (let i = this.rows.length - 1; i >= 0; i--) if (this.rows[i].day < entriesBefore) this.rows.splice(i, 1);
      let cleared = 0;
      for (const r of this.rows) if (r.day < today && r.ip_hash) { r.ip_hash = ""; cleared++; }
      let metrics = 0;
      for (const k of [...this.counts.keys()]) if (k.split("|")[0] < metricsBefore) { this.counts.delete(k); metrics++; }
      return { entries_deleted: before - this.rows.length, ip_hashes_cleared: cleared, metrics_deleted: metrics, rate_limits_deleted: 0, prizes_deleted: premiosAntes - this.prizes.length };
    },
    async countByIp(day, h) { return rows.filter((r) => r.day === day && r.ip_hash === h).length; },
    async hasEntry(day, id) { return rows.some((r) => r.day === day && r.player_id === id); },
    async insertEntry(e) { rows.push(e); },
    /* Mesma regra do SQL do D1: limite por rede primeiro, depois duplicata (dia + jogador). Sem await no meio: atômico. */
    async insertEntryLimited(e, max) {
      if (rows.filter((r) => r.day === e.day && r.ip_hash === e.ip_hash).length >= max) return "limit";
      if (rows.some((r) => r.day === e.day && r.player_id === e.player_id)) return "duplicate";
      rows.push(e); return "ok";
    },
    async entryOf(day, id) { return rows.find((r) => r.day === day && r.player_id === id) ?? null; },
    prizes: [],
    async hasPrize(week, id) { return this.prizes.some((p) => p.week === week && p.player_id === id); },
    async savePrize(p) { const i = this.prizes.findIndex((x) => x.week === p.week && x.player_id === p.player_id); if (i >= 0) this.prizes[i] = p; else this.prizes.push(p); },
    async rankOf(day, e, cap = RANK_CAP) { return Math.min(cap + 1, rows.filter((r) => r.day === day).sort(ORDER).findIndex((r) => r === e) + 1); },
    async leaderboard(day, limit) { return rows.filter((r) => r.day === day).sort(ORDER).slice(0, limit); },
  };
}
