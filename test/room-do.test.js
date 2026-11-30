/* DESTINO: test/room-do.test.js
 * Cobre worker/room-do.js (hoje 0 testes): limites de mensagem, rate limit, hello obrigatório, reconexão (4000),
 * sala lotada, alarme (expire / tick / wait), formato legado de ttl e log de abuso uma vez por conexão.
 *
 * Como roda em Node puro: `cloudflare:workers` é resolvido por um hook síncrono (module.registerHooks) para um
 * DurableObject mínimo, e o relógio (Date) é controlado por mock.timers. Nenhum timer real, nenhuma rede. */
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers") return { url: "data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }", shortCircuit: true };
    return next(spec, ctx);
  },
});
const { CupRoom, AuctionRoom } = await import("../worker/room-do.js");
const { MAX_MESSAGE_BYTES } = await import("../worker/rooms.js");

const T0 = Date.parse("2026-08-10T15:00:00Z"), HOUR = 3_600_000;

class FakeWs {
  constructor(slot = null) { this.att = { slot }; this.sent = []; this.closed = null; this.readyState = 1; }
  serializeAttachment(v) { this.att = v; }
  deserializeAttachment() { return this.att; }
  send(s) { this.sent.push(JSON.parse(s)); }
  close(code, reason) { this.closed = { code, reason }; this.readyState = 3; }
  get last() { return this.sent.at(-1); }
  of(t) { return this.sent.filter((m) => m.t === t); }
}

function fakeCtx(initial = {}) {
  const data = new Map(Object.entries(initial)), sockets = [], alarms = [];
  let boot;
  const ctx = {
    data, sockets, alarms,
    storage: {
      get: async (k) => data.get(k), put: async (k, v) => { data.set(k, structuredClone(v)); },
      deleteAll: async () => data.clear(), setAlarm: async (t) => { alarms.push(t); },
    },
    blockConcurrencyWhile: (fn) => { boot = fn(); },
    getWebSockets: () => sockets.filter((s) => s.readyState !== 3),
    acceptWebSocket: (ws) => sockets.push(ws),
    ready: () => boot,
  };
  return ctx;
}

async function newRoom(Room = CupRoom, initial) {
  const ctx = fakeCtx(initial), room = new Room(ctx, {});
  await ctx.ready();
  return { ctx, room };
}
async function initRoom(Room = CupRoom) {
  const r = await newRoom(Room);
  const res = await r.room.fetch(new Request("http://do/init", { method: "POST", body: JSON.stringify({ code: "ABC234", seed: 7 }) }));
  assert.equal(res.status, 201);
  return r;
}
const hello = async (room, ctx, name, token) => {
  const ws = new FakeWs(); ctx.sockets.push(ws);
  await room.webSocketMessage(ws, JSON.stringify({ t: "hello", name, token }));
  return ws;
};
const logs = [];
let origWarn, origErr, origLog;
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: T0 });
  logs.length = 0;
  origWarn = console.warn; origErr = console.error; origLog = console.log;
  console.warn = console.error = console.log = (l) => logs.push(JSON.parse(l));
});
afterEach(() => { mock.timers.reset(); console.warn = origWarn; console.error = origErr; console.log = origLog; });

test("/init cria uma vez só (409 na segunda), grava no storage e arma o alarme do fim da sala (1 h)", async () => {
  const { ctx, room } = await initRoom();
  assert.ok(ctx.data.get("game").ttlAt === T0 + HOUR);
  assert.deepEqual(ctx.alarms, [T0 + HOUR]);
  assert.equal((await room.fetch(new Request("http://do/init", { method: "POST", body: JSON.stringify({ code: "ZZZ222", seed: 1 }) }))).status, 409);
  const info = await room.fetch(new Request("http://do/info"));
  assert.deepEqual(await info.json(), { phase: "lobby" });
});

test("fetch: sem jogo 404; sem upgrade 426; sala com 16 sockets identificados responde 503", async () => {
  const vazio = await newRoom();
  assert.equal((await vazio.room.fetch(new Request("http://do/info"))).status, 404);
  assert.equal((await vazio.room.fetch(new Request("http://do/ws", { headers: { upgrade: "websocket" } }))).status, 404);
  const { ctx, room } = await initRoom();
  assert.equal((await room.fetch(new Request("http://do/ws"))).status, 426);
  for (let i = 0; i < 16; i++) ctx.sockets.push(new FakeWs(i % 8));
  assert.equal((await room.fetch(new Request("http://do/ws", { headers: { upgrade: "websocket" } }))).status, 503);
});

test("sala lotada de sockets que nunca se identificaram: eles são derrubados (4013) para abrir vaga", async () => {
  const { ctx, room } = await initRoom();
  const anon = Array.from({ length: 16 }, () => new FakeWs(null)); ctx.sockets.push(...anon);
  globalThis.WebSocketPair = class { constructor() { throw new Error("chegou ao accept"); } };   // Response 101 não existe em Node
  try { await assert.rejects(room.fetch(new Request("http://do/ws", { headers: { upgrade: "websocket" } })), /chegou ao accept/); }
  finally { delete globalThis.WebSocketPair; }
  assert.ok(anon.every((s) => s.closed?.code === 4013));
});

test("mensagem grande demais ou binária: fecha com 4009 e registra ws_too_big UMA vez por conexão", async () => {
  const { room } = await initRoom();
  const ws = new FakeWs();
  await room.webSocketMessage(ws, "x".repeat(MAX_MESSAGE_BYTES + 1));
  assert.equal(ws.closed.code, 4009);
  await room.webSocketMessage(ws, new ArrayBuffer(4));              // a fila ainda entrega mais lixo depois do close
  await room.webSocketMessage(ws, "y".repeat(MAX_MESSAGE_BYTES + 1));
  assert.equal(logs.filter((l) => l.event === "ws_too_big").length, 1);
  const ok = new FakeWs(); await room.webSocketMessage(ok, JSON.stringify({ t: "hello", name: "x".repeat(MAX_MESSAGE_BYTES - 40) }));
  assert.ok(ok.closed === null, "no limite exato a mensagem ainda é aceita");
});

test("rate limit por socket: a 13ª mensagem em rajada fecha com 4008 (log uma vez); um socket novo não é afetado", async () => {
  const { ctx, room } = await initRoom();
  const ws = await hello(room, ctx, "Alfa");
  for (let i = 0; i < 20; i++) await room.webSocketMessage(ws, JSON.stringify({ t: "ping" }));
  assert.equal(ws.closed.code, 4008);
  assert.equal(logs.filter((l) => l.event === "ws_rate_limited").length, 1);
  const outro = await hello(room, ctx, "Bravo");
  assert.equal(outro.last.t, "state"); assert.equal(outro.closed, null);
});

test("rate limit repõe com o tempo: 3 fichas por segundo", async () => {
  const { ctx, room } = await initRoom();
  const ws = await hello(room, ctx, "Alfa");
  for (let i = 0; i < 10; i++) await room.webSocketMessage(ws, JSON.stringify({ t: "ping" }));   // 1 hello + 10 = 11 de 12 fichas
  mock.timers.tick(3000);                                            // +9 fichas: cabem exatamente 10 (sem reposição a 11ª já fecharia)
  for (let i = 0; i < 10; i++) await room.webSocketMessage(ws, JSON.stringify({ t: "ping" }));
  assert.equal(ws.closed, null);
});

test("antes do hello: qualquer outra mensagem fecha com 4003; JSON inválido devolve erro e mantém o socket", async () => {
  const { room } = await initRoom();
  const a = new FakeWs(); await room.webSocketMessage(a, JSON.stringify({ t: "start" }));
  assert.equal(a.closed.code, 4003);
  const b = new FakeWs(); await room.webSocketMessage(b, "{nao e json");
  assert.deepEqual(b.last, { t: "error", code: "bad-json", detail: "JSON inválido." }); assert.equal(b.closed, null);
});

test("hello: token que não tem 32 caracteres é ignorado (entra como jogador novo); hello repetido é erro", async () => {
  const { ctx, room } = await initRoom();
  const a = await hello(room, ctx, "Alfa", "curto");
  assert.equal(a.last.t, "state");
  const welcome = a.of("welcome")[0];
  assert.equal(welcome.slot, 0); assert.equal(welcome.token.length, 32); assert.equal(welcome.code, "ABC234");
  await room.webSocketMessage(a, JSON.stringify({ t: "hello", name: "Alfa" }));
  assert.equal(a.of("error").at(-1).code, "bad-message");
});

test("reconexão: o mesmo token derruba a conexão antiga (4000), mantém o slot e NÃO regrava o jogo (só o prazo em memória)", async () => {
  const { ctx, room } = await initRoom();
  const a = await hello(room, ctx, "Alfa");
  const { token } = a.of("welcome")[0];
  const writes = []; const put = ctx.storage.put; ctx.storage.put = async (k, v) => { writes.push(k); return put(k, v); };
  mock.timers.tick(10 * 60_000);
  const a2 = await hello(room, ctx, "qualquer", token);
  assert.equal(a.closed.code, 4000);
  assert.equal(a2.of("welcome")[0].slot, 0);
  assert.deepEqual(writes, [], "reconexão não grava");
  assert.equal(logs.find((l) => l.event === "player_joined" && l.reconnected === true)?.slot, 0);
  // o prazo renovou: a sala sobrevive a T0 + 1 h e só expira 1 h depois da reconexão
  mock.timers.tick(HOUR - 10 * 60_000 + 1000); await room.alarm();
  assert.ok(room.game, "ainda viva");
});

test("nome ruim no hello: erro tipado ao cliente, o socket continua sem slot e nada é gravado", async () => {
  const { ctx, room } = await initRoom();
  const ws = await hello(room, ctx, "f.u.c.k");
  assert.equal(ws.last.code, "name-blocked"); assert.equal(ws.att.slot, null);
  assert.equal(room.game.players.length, 0);
});

test("erro inesperado da lógica: o cliente recebe 'internal' (sem a mensagem real) e o log registra só o motivo", async () => {
  const { ctx, room } = await initRoom();
  const ws = await hello(room, ctx, "Alfa");
  room.game.apply = () => { throw new TypeError("segredo-interno"); };
  await room.webSocketMessage(ws, JSON.stringify({ t: "start" }));
  assert.deepEqual(ws.last, { t: "error", code: "internal", detail: "Erro interno." });
  assert.ok(logs.some((l) => l.event === "error" && l.where === "room"));
  assert.ok(!JSON.stringify(ws.sent).includes("segredo-interno"));
});

test("alarme: antes do fim da sala reagenda (acordou cedo); no fim apaga tudo, fecha os sockets com 1000 e a sala some", async () => {
  const { ctx, room } = await initRoom();
  const ws = await hello(room, ctx, "Alfa");
  mock.timers.tick(HOUR - 1000); await room.alarm();
  assert.ok(room.game); assert.ok(ctx.data.size > 0); assert.equal(ws.closed, null);
  mock.timers.tick(2000);
  ctx.alarms.length = 0;
  await room.alarm();
  assert.equal(room.game, null); assert.equal(ctx.data.size, 0);
  assert.equal(ws.closed.code, 1000);
  assert.equal((await room.fetch(new Request("http://do/info"))).status, 404);
  await room.alarm();                                              // alarme repetido numa sala já apagada: não lança
});

test("alarme sem jogo carregado (objeto acordou vazio) é inofensivo", async () => {
  const { room } = await newRoom();
  await assert.doesNotReject(room.alarm());
});

test("a atividade de um jogador empurra o fim da sala; o alarme antigo continua armado (nenhuma regravação)", async () => {
  const { ctx, room } = await initRoom();
  const ws = await hello(room, ctx, "Alfa");
  const armadas = ctx.alarms.length;
  mock.timers.tick(30 * 60_000);
  await room.webSocketMessage(ws, JSON.stringify({ t: "start" }));   // erro de regra (precisa de 2), mas não é atividade gravada
  const ttl = ctx.data.get("game").ttlAt;
  assert.ok(ttl >= T0 + HOUR);
  assert.equal(ctx.alarms.length, armadas, "setAlarm não é chamado de novo para a mesma sala");
});

test("formato antigo: jogo salvo sem ttlAt e prazo em chave separada continua abrindo", async () => {
  const ref = await initRoom();
  const { ttlAt, ...game } = ref.ctx.data.get("game");
  const { room } = await newRoom(CupRoom, { game, ttlAt: T0 + 5000 });
  assert.equal(room.ttlAt, T0 + 5000); assert.equal(room.game.code, "ABC234");
  mock.timers.tick(6000); await room.alarm();
  assert.equal(room.game, null);
});

test("leilão: o alarme do prazo dispara o relógio (tick), grava e transmite o novo estado a quem está conectado", async () => {
  const { ctx, room } = await initRoom(AuctionRoom);
  const a = await hello(room, ctx, "Alfa"), b = await hello(room, ctx, "Bravo");
  await room.webSocketMessage(a, JSON.stringify({ t: "start" }));
  assert.equal(a.last.phase, "auction", "leilão aberto");
  const prazo = ctx.alarms.at(-1);
  assert.ok(prazo < T0 + HOUR && prazo > T0, "o alarme é o prazo do lance, não o fim da sala");
  const antes = a.sent.length;
  mock.timers.setTime(prazo + 1); await room.alarm();
  assert.ok(a.sent.length > antes && b.sent.length > 0, "estado novo transmitido");
  assert.notEqual(ctx.alarms.at(-1), prazo, "armou o próximo prazo (revelação)");
});

test("leilão: quem sai (webSocketClose) não segura o relógio; fechar um socket não lança mesmo já fechado", async () => {
  const { ctx, room } = await initRoom(AuctionRoom);
  const a = await hello(room, ctx, "Alfa"), b = await hello(room, ctx, "Bravo");
  await room.webSocketMessage(a, JSON.stringify({ t: "start" }));
  b.readyState = 3;
  await assert.doesNotReject(room.webSocketClose(b));
  await assert.doesNotReject(room.webSocketError());
  assert.equal(a.last.t, "state");
});

/* ------------------------------ pacote "lance e reconexão": R2 ------------------------------ */
const BID_MS = 15_000, GRACE = 500;
async function leilaoAberto() {
  const { ctx, room } = await initRoom(AuctionRoom);
  const a = await hello(room, ctx, "Alfa"), b = await hello(room, ctx, "Bravo");
  await room.webSocketMessage(a, JSON.stringify({ t: "start" }));
  assert.equal(a.last.phase, "auction");
  return { ctx, room, a, b };
}

test("R2: lance que chega depois do prazo, com o alarme atrasado, é recusado e o lote já fica fechado e gravado", async () => {
  const { ctx, room, a, b } = await leilaoAberto();
  mock.timers.setTime(T0 + BID_MS + GRACE + 100);                    // o prazo passou e o alarme ainda não tocou
  await room.webSocketMessage(b, JSON.stringify({ t: "bid", amount: 20 }));
  assert.equal(b.of("error").at(-1)?.code, "bad-phase");
  assert.equal(room.game.history.length, 1, "o lote vencido foi fechado antes de olhar o lance");
  assert.equal(ctx.data.get("game").history.length, 1, "e isso foi gravado, mesmo o lance sendo recusado");
  assert.equal(b.last.step, "reveal", "e quem tentou já vê a revelação");
  assert.equal(a.last.step, "reveal");
});

test("R2: lance dentro da folga de rede, mesmo com o alarme atrasado, ainda vale", async () => {
  const { room, a, b } = await leilaoAberto();
  mock.timers.setTime(T0 + BID_MS + 100);                            // passou do 0 s mostrado, dentro da folga
  await room.webSocketMessage(b, JSON.stringify({ t: "bid", amount: 20 }));
  assert.equal(b.of("error").length, 0);
  assert.equal(b.last.you.submitted, true);
  assert.equal(a.last.step, "bidding");
});

test("R2: o campeonato não é afetado (não tem relógio): a mensagem segue o caminho normal", async () => {
  const { ctx, room } = await initRoom(CupRoom);
  const a = await hello(room, ctx, "Alfa");
  await assert.doesNotReject(room.webSocketMessage(a, JSON.stringify({ t: "start" })));
  assert.equal(a.of("error").at(-1)?.code, "not-enough");
});
