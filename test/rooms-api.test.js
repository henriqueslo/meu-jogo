import { test } from "node:test";
import assert from "node:assert/strict";
import { handleRooms, MAX_ROOMS_PER_MINUTE, MAX_INFO_PER_MINUTE } from "../worker/rooms-api.js";
import { isCode } from "../worker/rooms.js";

const NOW = new Date("2026-08-10T15:00:00Z");

/* Namespace de Durable Objects falso: guarda quais salas foram iniciadas. */
function fakeRoomNs() {
  const rooms = new Map(), forwarded = [];
  return {
    rooms, forwarded,
    idFromName: (n) => n,
    get: (id) => ({
      async fetch(urlOrReq, init) {
        if (typeof urlOrReq === "string" && urlOrReq.endsWith("/info")) {
          return rooms.has(id) ? Response.json({ phase: "lobby" }) : new Response(null, { status: 404 });
        }
        if (typeof urlOrReq === "string") {            // /init interno
          if (rooms.has(id)) return new Response(null, { status: 409 });
          rooms.set(id, JSON.parse(init.body)); return new Response(null, { status: 201 });
        }
        forwarded.push(id); return new Response("ok", { status: 200 });
      },
    }),
  };
}

/* Limitador falso, no formato do Rate Limiting binding da Cloudflare: limit({ key }) -> { success }.
 * (A janela de 1 minuto é do serviço; aqui só contamos as chamadas por chave.) */
function fakeLimiter(max) {
  const n = new Map(), keys = [];
  return { keys, async limit({ key }) { keys.push(key); const c = (n.get(key) ?? 0) + 1; n.set(key, c); return { success: c <= max }; } };
}
const mkEnv = () => ({
  DAILY_SECRET: "test-secret-0123456789", CUP: fakeRoomNs(),
  RATE_CREATE: fakeLimiter(MAX_ROOMS_PER_MINUTE), RATE_INFO: fakeLimiter(MAX_INFO_PER_MINUTE),
});
const post = (env, ip = "1.1.1.1") =>
  handleRooms(new Request("http://x/api/v1/cups", { method: "POST", headers: { "cf-connecting-ip": ip } }), env, NOW);
const ws = (env, code, headers = {}) =>
  handleRooms(new Request(`https://minhalineup.com/api/v1/cups/${code}/ws`, { headers }), env, NOW);

test("POST /cups cria sala com código válido e seed aleatória no DO", async () => {
  const env = mkEnv(), r = await post(env);
  assert.equal(r.status, 201);
  const { code } = await r.json();
  assert.ok(isCode(code)); assert.ok(env.CUP.rooms.get(code).seed >= 0);
});

test("rate limit: passou do limite por minuto/rede dá 429 (retry-after 60); outra rede não é afetada", async () => {
  const env = mkEnv();
  for (let i = 0; i < MAX_ROOMS_PER_MINUTE; i++) assert.equal((await post(env)).status, 201);
  const r = await post(env);
  assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "60");
  assert.equal((await post(env, "2.2.2.2")).status, 201);
  assert.equal(env.CUP.rooms.size, MAX_ROOMS_PER_MINUTE + 1);   // a recusada não criou DO
});

test("o limite é por minuto e não por hora: poucas salas legítimas nunca esbarram nele", () => {
  assert.ok(MAX_ROOMS_PER_MINUTE >= 3 && MAX_ROOMS_PER_MINUTE <= 10);
  assert.ok(MAX_INFO_PER_MINUTE >= 10 && MAX_INFO_PER_MINUTE <= 60);
});

test("a chave do limitador é um hash (nunca o IP), separada por tipo de sala e por tipo de operação", async () => {
  const env = { ...mkEnv(), AUCTION: fakeRoomNs() };
  await post(env, "9.9.9.9");
  await handleRooms(new Request("http://x/api/v1/auctions", { method: "POST", headers: { "cf-connecting-ip": "9.9.9.9" } }), env, NOW);
  await handleRooms(new Request("http://x/api/v1/cups/ZZZZZZ", { headers: { "cf-connecting-ip": "9.9.9.9" } }), env, NOW);
  const [cup, auction] = env.RATE_CREATE.keys, [info] = env.RATE_INFO.keys;
  assert.match(cup, /^cup:[0-9a-f]{64}$/); assert.match(auction, /^auction:[0-9a-f]{64}$/); assert.match(info, /^info:[0-9a-f]{64}$/);
  for (const k of [cup, auction, info]) assert.ok(!k.includes("9.9.9.9"), "o IP não pode aparecer na chave");
  assert.equal(env.RATE_CREATE.keys.length, 2); assert.equal(env.RATE_INFO.keys.length, 1);
});

test("sem o limitador configurado, ou se ele falhar, o jogo NÃO é derrubado (falha aberta) e o log avisa UMA vez por motivo", async () => {
  const avisos = [], original = console.warn;
  console.warn = (linha) => avisos.push(JSON.parse(linha));
  try {
    const semBinding = { DAILY_SECRET: "test-secret-0123456789", CUP: fakeRoomNs() };
    for (let i = 0; i < 20; i++) assert.equal((await post(semBinding)).status, 201);
    const quebrado = { ...mkEnv(), RATE_CREATE: { async limit() { throw new Error("indisponível: segredo-xyz"); } } };
    for (let i = 0; i < 5; i++) assert.equal((await post(quebrado)).status, 201);
  } finally { console.warn = original; }
  const ausentes = avisos.filter((a) => a.event === "limiter_missing"), erros = avisos.filter((a) => a.event === "limiter_error");
  assert.equal(ausentes.length, 1, "25 chamadas, 1 aviso (não inunda o log)");
  assert.equal(erros.length, 1);
  assert.equal(ausentes[0].binding, "RATE_CREATE"); assert.equal(erros[0].binding, "RATE_CREATE");
  assert.ok(!JSON.stringify(avisos).includes("segredo-xyz"), "a mensagem do erro não vai para o log");
  assert.ok(!JSON.stringify(avisos).includes("1.1.1.1"), "nem IP");
});

test("nenhuma rota de sala escreve no D1: o handler nem recebe o banco", () => {
  assert.ok(handleRooms.length <= 3, "handleRooms(request, env, now): sem store");
});

test("método errado em /cups = 405 problem+json; rotas alheias e antigas retornam null", async () => {
  const env = mkEnv();
  const r = await handleRooms(new Request("http://x/api/v1/cups"), env, NOW);
  assert.equal(r.status, 405); assert.match(r.headers.get("content-type"), /problem\+json/);
  assert.equal(await handleRooms(new Request("http://x/api/v1/daily"), env, NOW), null);
  assert.equal(await handleRooms(new Request("http://x/api/v1/rooms", { method: "POST" }), env, NOW), null);   // o duelo 1×1 não existe mais
});

test("WebSocket: código inválido 404, sem upgrade 426, origem errada 403, ok encaminha ao DO", async () => {
  const env = mkEnv();
  const ok = { upgrade: "websocket", origin: "https://minhalineup.com" };
  assert.equal((await ws(env, "abc", ok)).status, 404);
  assert.equal((await ws(env, "ABC234", { origin: ok.origin })).status, 426);
  assert.equal((await ws(env, "ABC234", { upgrade: "websocket", origin: "https://evil.example" })).status, 403);
  assert.equal((await ws(env, "ABC234", { upgrade: "websocket" })).status, 403);
  assert.equal(env.CUP.forwarded.length, 0);
  assert.equal((await ws(env, "abc234", ok)).status, 200);          // minúsculas normalizadas
  assert.deepEqual(env.CUP.forwarded, ["ABC234"]);
});

test("sem DAILY_SECRET a criação de sala falha fechada (500 sem detalhes)", async () => {
  const r = await post({ CUP: fakeRoomNs(), RATE_CREATE: fakeLimiter(5) });
  assert.equal(r.status, 500); assert.ok(!(await r.text()).includes("SECRET"));
});

test("GET /cups/:code (info): sala existente 200; inexistente ou inválida 404", async () => {
  const env = mkEnv();
  const { code } = await (await post(env)).json();
  const get = (path) => handleRooms(new Request("http://x" + path, { headers: { "cf-connecting-ip": "4.4.4.4" } }), env, NOW);
  const ok = await get(`/api/v1/cups/${code}`);
  assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { exists: true, phase: "lobby" });
  assert.equal((await get(`/api/v1/cups/ZZZZZZ`)).status, 404);
  assert.equal((await get(`/api/v1/cups/abc`)).status, 404);
});

test("info tem rate limit por rede (anti-varredura de códigos)", async () => {
  const env = mkEnv();
  const get = () => handleRooms(new Request("http://x/api/v1/cups/ZZZZZZ", { headers: { "cf-connecting-ip": "5.5.5.5" } }), env, NOW);
  for (let i = 0; i < MAX_INFO_PER_MINUTE; i++) assert.equal((await get()).status, 404);
  const r = await get();
  assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "60");
});

test("leilão: POST /auctions usa o namespace AUCTION e tem limite próprio (independente do campeonato)", async () => {
  const env = { ...mkEnv(), AUCTION: fakeRoomNs() };
  const mk = () => handleRooms(new Request("http://x/api/v1/auctions", { method: "POST", headers: { "cf-connecting-ip": "6.6.6.6" } }), env, NOW);
  for (let i = 0; i < MAX_ROOMS_PER_MINUTE; i++) assert.equal((await mk()).status, 201);
  assert.equal((await mk()).status, 429);
  assert.equal(env.AUCTION.rooms.size, MAX_ROOMS_PER_MINUTE); assert.equal(env.CUP.rooms.size, 0);
  assert.equal((await post(env, "6.6.6.6")).status, 201);       // campeonato na mesma rede não foi afetado
});

test("leilão: WebSocket e consulta de sala vão para o DO AUCTION, com as mesmas checagens", async () => {
  const env = { ...mkEnv(), AUCTION: fakeRoomNs() };
  const req = (h) => handleRooms(new Request("https://minhalineup.com/api/v1/auctions/abc234/ws", { headers: h }), env, NOW);
  assert.equal((await req({ upgrade: "websocket", origin: "https://evil.example" })).status, 403);
  assert.equal((await req({ upgrade: "websocket", origin: "https://minhalineup.com" })).status, 200);
  assert.deepEqual(env.AUCTION.forwarded, ["ABC234"]); assert.deepEqual(env.CUP.forwarded, []);
  const { code } = await (await handleRooms(new Request("http://x/api/v1/auctions", { method: "POST", headers: { "cf-connecting-ip": "7.7.7.7" } }), env, NOW)).json();
  const info = await handleRooms(new Request(`http://x/api/v1/auctions/${code}`, { headers: { "cf-connecting-ip": "7.7.7.7" } }), env, NOW);
  assert.equal(info.status, 200);
  const outro = await handleRooms(new Request(`http://x/api/v1/cups/${code}`, { headers: { "cf-connecting-ip": "7.7.7.7" } }), env, NOW);
  assert.equal(outro.status, 404);                                      // o código é de leilão, não de campeonato
});

test("wrangler.toml declara os dois limitadores com os mesmos números do código (e janela válida de 60 s)", async () => {
  const { readFileSync } = await import("node:fs");
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const bloco = (name) => new RegExp(String.raw`\[\[ratelimits\]\]\s*name = "${name}"\s*namespace_id = "(\d+)"\s*simple = \{ limit = (\d+), period = (\d+) \}`).exec(toml);
  const c = bloco("RATE_CREATE"), i = bloco("RATE_INFO");
  assert.ok(c && i, "os dois [[ratelimits]] precisam existir");
  assert.equal(Number(c[2]), MAX_ROOMS_PER_MINUTE); assert.equal(Number(i[2]), MAX_INFO_PER_MINUTE);
  assert.ok([10, 60].includes(Number(c[3])) && [10, 60].includes(Number(i[3])), "o binding só aceita janelas de 10 ou 60 s");
  assert.notEqual(c[1], i[1], "namespace_id diferente: contadores separados");
});
