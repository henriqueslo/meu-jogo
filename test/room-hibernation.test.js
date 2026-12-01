/* DESTINO: test/room-hibernation.test.js
 * A Hibernation API descarrega o Durable Object da memória e o reconstrói do storage no próximo evento. Cada lógica tem
 * toJSON/fromJSON testado sozinha, mas ninguém testa o OBJETO: construtor (blockConcurrencyWhile), anexos dos sockets,
 * prazo da sala, lances fechados e alarme depois de "dormir". Aqui a sala é recriada sobre o MESMO storage e os mesmos sockets.
 * Mesma infraestrutura de fakes de room-do.test.js (hook de `cloudflare:workers`, Date por mock.timers). */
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

const T0 = Date.parse("2026-08-10T15:00:00Z"), HOUR = 3_600_000;
class FakeWs {
  constructor() { this.att = { slot: null }; this.sent = []; this.closed = null; this.readyState = 1; }
  serializeAttachment(v) { this.att = v; } deserializeAttachment() { return this.att; }
  send(s) { this.sent.push(JSON.parse(s)); } close(code) { this.closed = code; this.readyState = 3; }
  get state() { return this.sent.filter((m) => m.t === "state").at(-1); }
}
/* "Hardware" persistente: storage e sockets sobrevivem; só a instância JS do objeto é trocada. */
function machine() {
  const data = new Map(), sockets = [], alarms = [];
  const mkCtx = () => { let boot; return {
    storage: { get: async (k) => structuredClone(data.get(k)), put: async (k, v) => { data.set(k, structuredClone(v)); }, deleteAll: async () => data.clear(), setAlarm: async (t) => { alarms.push(t); } },
    blockConcurrencyWhile: (fn) => { boot = fn(); }, getWebSockets: () => sockets.filter((s) => s.readyState !== 3), acceptWebSocket: (ws) => sockets.push(ws), ready: () => boot,
  }; };
  return {
    data, sockets, alarms,
    async wake(Room) { const ctx = mkCtx(), room = new Room(ctx, {}); await ctx.ready(); return room; },     // objeto novo, memória vazia
  };
}
const say = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const join = async (m, room, name) => { const ws = new FakeWs(); m.sockets.push(ws); await say(room, ws, { t: "hello", name }); return ws; };
const init = (room) => room.fetch(new Request("http://do/init", { method: "POST", body: JSON.stringify({ code: "ABC234", seed: 11 }) }));

beforeEach(() => { mock.timers.enable({ apis: ["Date"], now: T0 }); mock.method(console, "log", () => {}); mock.method(console, "warn", () => {}); });
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

test("campeonato no draft: depois de dormir, cada jogador recebe exatamente o mesmo estado e continua do ponto em que estava", async () => {
  const m = machine(); let room = await m.wake(CupRoom); await init(room);
  const a = await join(m, room, "Alfa"), b = await join(m, room, "Bravo");
  await say(room, a, { t: "start" });
  await say(room, b, { t: "refresh" });
  const antesB = structuredClone(b.state);
  assert.equal(a.state.phase, "draft");

  room = await m.wake(CupRoom);                                   // hibernou: objeto novo, mesmo storage e mesmos sockets
  assert.equal(room.game.phase, "draft"); assert.equal(room.ttlAt, T0 + HOUR);
  assert.equal(antesB.you.refreshesLeft, 2, "B gastou 1 troca antes de dormir");
  const offersB = antesB.you.offers;
  await say(room, a, { t: "refresh" });                           // um socket antigo volta a falar com o objeto novo
  await say(room, b, { t: "refresh" });
  assert.equal(b.state.you.refreshesLeft, 1, "o contador de trocas sobreviveu ao sono (2 -> 1)");
  assert.notDeepEqual(b.state.you.offers, offersB, "e a nova oferta é a próxima da sequência determinística");
  assert.equal(a.state.you.refreshesLeft, 2);
  assert.deepEqual(a.state.players.map((p) => p.name), ["Alfa", "Bravo"]);
  assert.equal(a.closed, null); assert.equal(b.closed, null);
});

test("reconexão depois de dormir: o token antigo devolve o mesmo slot (não cria jogador novo)", async () => {
  const m = machine(); let room = await m.wake(CupRoom); await init(room);
  const a = await join(m, room, "Alfa"); await join(m, room, "Bravo");
  const token = a.sent.find((x) => x.t === "welcome").token;
  room = await m.wake(CupRoom);
  const a2 = new FakeWs(); m.sockets.push(a2);
  await say(room, a2, { t: "hello", name: "Qualquer", token });
  assert.equal(a2.sent.find((x) => x.t === "welcome").slot, 0);
  assert.equal(a.closed, 4000, "a conexão velha foi substituída");
  assert.equal(room.game.players.length, 2);
});

test("leilão com lance fechado: depois de dormir o lance continua guardado, escondido do rival, e a revelação sai no prazo", async () => {
  const m = machine(); let room = await m.wake(AuctionRoom); await init(room);
  const a = await join(m, room, "Alfa"), b = await join(m, room, "Bravo");
  await say(room, a, { t: "start" });
  await say(room, a, { t: "bid", amount: 7 });
  const prazo = m.alarms.at(-1);
  assert.equal(b.state.you.submitted, false); assert.equal(b.state.last, null, "B ainda não vê o lance de A");
  assert.equal(b.state.players[0].submitted, true, "só se sabe QUE A enviou, não quanto");
  assert.ok(!JSON.stringify(b.state).includes("\"amount\":7"));

  room = await m.wake(AuctionRoom);                               // dorme com o lance de A guardado
  await say(room, b, { t: "pass" });                              // todos responderam: revela
  assert.deepEqual(a.state.last.bids.map((x) => x.amount), [7, 0]);
  assert.equal(a.state.last.winner, 0); assert.equal(a.state.last.price, 7);
  assert.equal(a.state.players[0].coins, 93, "o preço foi cobrado uma única vez");
  assert.ok(m.alarms.at(-1) > prazo - 15_000, "alarme rearmado para o fim da revelação");
  assert.equal(a.closed, null);
});

test("alarme depois de dormir: o objeto novo lê o prazo do storage e expira a sala na hora certa", async () => {
  const m = machine(); let room = await m.wake(CupRoom); await init(room);
  const a = await join(m, room, "Alfa");
  room = await m.wake(CupRoom);
  mock.timers.tick(HOUR - 1); await room.alarm();
  assert.ok(room.game, "ainda não expirou");
  mock.timers.tick(2); await room.alarm();
  assert.equal(room.game, null); assert.equal(m.data.size, 0); assert.equal(a.closed, 1000);
  const depois = await m.wake(CupRoom);                           // e acordar de novo não ressuscita a sala
  assert.equal(depois.game, null);
  assert.equal((await depois.fetch(new Request("http://do/info"))).status, 404);
});

test("leilão: quem ficou offline enquanto o objeto dormia conta a partir do primeiro relógio e o leilão cancela depois da tolerância", async () => {
  const m = machine(); let room = await m.wake(AuctionRoom); await init(room);
  const a = await join(m, room, "Alfa"), b = await join(m, room, "Bravo");
  await say(room, a, { t: "start" });
  b.readyState = 3;                                               // B cai (sem evento entregue ainda)
  room = await m.wake(AuctionRoom);
  await room.alarm();                                             // primeiro alarme: marca B como ausente (se o prazo já venceu)
  mock.timers.tick(15_000 + 1); await room.alarm();               // o leilão do lote vence (ainda na folga de rede: o relógio só anota quem saiu)
  for (let i = 0; i < 4 && !room.game.cancelled; i++) { mock.timers.tick(30_000); await room.alarm(); }   // bem além da tolerância (AWAY_MS < 1 min)
  assert.equal(room.game.cancelled?.why, "offline", "ausência prolongada cancela (não fica preso para sempre)");
  assert.equal(a.state.phase, "cancelled");
});
