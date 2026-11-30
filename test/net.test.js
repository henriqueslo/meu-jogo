/* DESTINO: test/net.test.js
 * Cobre site/js/net.js (cliente multiplayer, hoje 0 testes unitários; só o e2e com servidor falso o toca):
 * recuo exponencial, limite de 6 tentativas, códigos de fechamento, token de reconexão, "forget" e resolveRoomKind.
 * WebSocket, storages, location e fetch são falsos; setTimeout é controlado por mock.timers (sem espera real). */
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

class FakeStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}
class FakeWS {
  static all = [];
  constructor(url) { this.url = url; this.readyState = 0; this.sent = []; this.l = {}; FakeWS.all.push(this); }
  addEventListener(t, fn) { (this.l[t] ??= []).push(fn); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.l.open?.forEach((f) => f()); }
  msg(o) { this.l.message?.forEach((f) => f({ data: typeof o === "string" ? o : JSON.stringify(o) })); }
  async drop(code) { this.readyState = 3; for (const f of this.l.close ?? []) await f({ code }); }
}

const TOKEN = "a".repeat(32), CODE = "ABC234";
let fetchCalls;
const flush = () => new Promise((r) => setImmediate(r));
beforeEach(() => {
  FakeWS.all = []; fetchCalls = [];
  globalThis.WebSocket = FakeWS;
  globalThis.sessionStorage = new FakeStorage(); globalThis.localStorage = new FakeStorage();
  globalThis.location = { protocol: "https:", host: "minhalineup.com" };
  globalThis.fetch = async (url) => { fetchCalls.push(url); return new Response("{}", { status: 404 }); };
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
});
afterEach(() => { mock.timers.reset(); for (const k of ["WebSocket", "sessionStorage", "localStorage", "location", "fetch"]) delete globalThis[k]; });

const { connect, resolveRoomKind, roomExists, createRoom, validCode, adoptActive } = await import("../site/js/net.js");
const mk = (extra = {}) => {
  const ev = { states: [], notices: [], status: [] };
  const room = connect({ kind: "cups", code: CODE, name: "Time A", onState: (m) => ev.states.push(m), onNotice: (m) => ev.notices.push(m), onStatus: (m) => ev.status.push(m), ...extra });
  return { room, ev, sock: () => FakeWS.all.at(-1) };
};

test("abre wss:// em https, envia hello com nome (e token guardado na aba) ao conectar", () => {
  adoptActive({ kind: "cups", code: CODE, token: TOKEN });
  const { sock } = mk();
  assert.equal(sock().url, `wss://minhalineup.com/api/v1/cups/${CODE}/ws`);
  sock().open();
  assert.deepEqual(sock().sent, [{ t: "hello", name: "Time A", token: TOKEN }]);
  globalThis.location = { protocol: "http:", host: "localhost:8787" };
  mk(); assert.match(FakeWS.all.at(-1).url, /^ws:\/\/localhost:8787\//);
});

test("welcome guarda token na aba e a sala ativa no localStorage; state chega à UI e renova o prazo da sala ativa", () => {
  const { sock, ev } = mk(); sock().open();
  sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  assert.equal(sessionStorage.getItem(`ml_cups_${CODE}`), TOKEN);
  const salvo1 = JSON.parse(localStorage.getItem("ml_active"));
  assert.equal(salvo1.token, TOKEN);
  mock.timers.tick(60_000);
  sock().msg({ t: "state", phase: "lobby" });
  assert.deepEqual(ev.states, [{ t: "state", phase: "lobby" }]);
  assert.equal(JSON.parse(localStorage.getItem("ml_active")).ts, salvo1.ts + 60_000);
});

test("mensagem que não é JSON é ignorada (nada quebra, nada vai à UI)", () => {
  const { sock, ev } = mk(); sock().open();
  assert.doesNotThrow(() => sock().msg("<<lixo>>"));
  assert.deepEqual([ev.states, ev.notices], [[], []]);
});

test("queda: reconecta com recuo exponencial 0,5 s, 1 s, 2 s, 4 s, 8 s, 15 s (teto) e o status avisa", async () => {
  const { sock, ev } = mk(); sock().open();
  const esperas = [500, 1000, 2000, 4000, 8000, 15000];
  for (const [i, ms] of esperas.entries()) {
    const n = FakeWS.all.length;
    await sock().drop(1006);
    mock.timers.tick(ms - 1); assert.equal(FakeWS.all.length, n, `tentativa ${i + 1}: ainda não abriu antes de ${ms} ms`);
    mock.timers.tick(1); assert.equal(FakeWS.all.length, n + 1, `tentativa ${i + 1}: abriu em ${ms} ms`);
  }
  assert.equal(ev.status.length, 6); assert.ok(ev.status.every((s) => /Reconectando/.test(s)));
});

test("conexão que volta zera a contagem: a próxima queda recomeça em 0,5 s", async () => {
  const { sock } = mk(); sock().open();
  for (let i = 0; i < 3; i++) { await sock().drop(1006); mock.timers.tick(15_000); }
  sock().open();
  const n = FakeWS.all.length;
  await sock().drop(1006); mock.timers.tick(500);
  assert.equal(FakeWS.all.length, n + 1);
});

test("depois de 6 tentativas sem sucesso: se a sala sumiu (404) esquece tudo; se não deu para saber, só avisa e guarda a sala ativa", async () => {
  const a = mk(); a.sock().open(); a.sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  for (let i = 0; i < 6; i++) { await a.sock().drop(1006); mock.timers.tick(15_000); }
  await a.sock().drop(1006); await flush();
  assert.match(a.ev.notices.at(-1), /não existe mais/);
  assert.equal(localStorage.getItem("ml_active"), null); assert.equal(sessionStorage.getItem(`ml_cups_${CODE}`), null);

  FakeWS.all = [];
  globalThis.fetch = async () => { throw new Error("offline"); };
  const b = mk(); b.sock().open(); b.sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  for (let i = 0; i < 6; i++) { await b.sock().drop(1006); mock.timers.tick(15_000); }
  await b.sock().drop(1006); await flush();
  assert.match(b.ev.notices.at(-1), /voltar à sala/);
  assert.ok(localStorage.getItem("ml_active"), "rede fora do ar não apaga a sala: dá para voltar depois");
});

test("códigos de fechamento: 1000 encerra e esquece; 4000 (outra aba) e 4008/4009/4013 NÃO reconectam", async () => {
  const casos = [[1000, /encerrada/], [4000, /outra aba/], [4008, /encerrada pelo servidor/], [4009, /encerrada pelo servidor/], [4013, /encerrada pelo servidor/]];
  for (const [code, re] of casos) {
    FakeWS.all = [];
    const { sock, ev } = mk(); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
    await sock().drop(code); mock.timers.tick(60_000);
    assert.equal(FakeWS.all.length, 1, `${code}: sem nova conexão`);
    assert.match(ev.notices.at(-1), re, String(code));
    if (code === 1000) assert.equal(localStorage.getItem("ml_active"), null, "1000 esquece a sala");
    else assert.ok(localStorage.getItem("ml_active"), `${code} mantém a sala ativa`);
  }
});

test("erros fatais do servidor (nome ruim/repetido, sala cheia, já começou) esquecem a sala; outros erros só avisam", () => {
  for (const code of ["room-full", "cup-started", "invalid-name", "name-taken", "name-blocked"]) {
    localStorage.setItem("ml_active", "x"); sessionStorage.setItem("ml_in_room", "x");
    const { sock, ev } = mk(); sock().open();
    sock().msg({ t: "error", code, detail: "ruim " + code });
    assert.equal(ev.notices.at(-1), "ruim " + code);
    assert.equal(localStorage.getItem("ml_active"), null, code); assert.equal(sessionStorage.getItem("ml_in_room"), null, code);
  }
  localStorage.setItem("ml_active", "x");
  const { sock } = mk(); sock().open(); sock().msg({ t: "error", code: "bad-phase", detail: "d" });
  assert.equal(localStorage.getItem("ml_active"), "x");
});

test("leave(): fecha, cancela a reconexão agendada e esquece; detach(): fecha mas guarda token e sala ativa", async () => {
  const a = mk(); a.sock().open(); a.sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  await a.sock().drop(1006);                       // reconexão agendada
  a.room.leave(); mock.timers.tick(60_000);
  assert.equal(FakeWS.all.length, 1, "leave cancelou o timer");
  assert.equal(localStorage.getItem("ml_active"), null);

  FakeWS.all = [];
  const b = mk(); b.sock().open(); b.sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  b.room.detach(); await b.sock().drop(1000); mock.timers.tick(60_000);
  assert.ok(localStorage.getItem("ml_active")); assert.equal(sessionStorage.getItem(`ml_cups_${CODE}`), TOKEN);
  assert.equal(sessionStorage.getItem("ml_in_room"), null);
  assert.deepEqual(b.ev?.notices ?? [], []);        // fechar de propósito não gera aviso
});

test("send só envia com o socket aberto (readyState 1): antes disso é descartado sem lançar", () => {
  const { room, sock } = mk();
  assert.doesNotThrow(() => room.send({ t: "start" }));
  assert.deepEqual(sock().sent, []);
  sock().open(); room.send({ t: "start" });
  assert.deepEqual(sock().sent.at(-1), { t: "start" });
});

test("storages indisponíveis (modo privado) não impedem de conectar", () => {
  const boom = { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); }, removeItem() { throw new Error("x"); } };
  globalThis.sessionStorage = boom; globalThis.localStorage = boom;
  const { sock } = mk();
  assert.doesNotThrow(() => { sock().open(); sock().msg({ t: "welcome", token: TOKEN }); });
});

test("resolveRoomKind: acha o tipo; 404 nos dois = null; qualquer dúvida (500/rede) = 'error'", async () => {
  const resp = (map) => async (url) => { const s = map(url); if (s === "throw") throw new Error("rede"); return new Response("{}", { status: s }); };
  globalThis.fetch = resp((u) => (u.includes("/auctions/") ? 200 : 404));
  assert.equal(await resolveRoomKind(CODE), "auctions");
  globalThis.fetch = resp((u) => (u.includes("/cups/") ? 200 : 404));
  assert.equal(await resolveRoomKind(CODE), "cups");
  globalThis.fetch = resp(() => 404); assert.equal(await resolveRoomKind(CODE), null);
  globalThis.fetch = resp((u) => (u.includes("/cups/") ? 404 : 429)); assert.equal(await resolveRoomKind(CODE), "error");
  globalThis.fetch = resp(() => "throw"); assert.equal(await resolveRoomKind(CODE), "error");
});

test("roomExists e createRoom: true/false/null e mensagens de erro (limite 429, rede fora)", async () => {
  globalThis.fetch = async () => new Response("{}", { status: 404 }); assert.equal(await roomExists("cups", CODE), false);
  globalThis.fetch = async () => new Response("{}", { status: 503 }); assert.equal(await roomExists("cups", CODE), null);
  globalThis.fetch = async () => new Response(JSON.stringify({ code: CODE }), { status: 201 }); assert.deepEqual(await createRoom("cups"), { ok: true, code: CODE });
  globalThis.fetch = async () => new Response(JSON.stringify({ detail: "Muitas salas." }), { status: 429 }); assert.deepEqual(await createRoom("cups"), { ok: false, detail: "Muitas salas." });
  globalThis.fetch = async () => new Response("<html>", { status: 502 }); assert.equal((await createRoom("cups")).ok, false);
  globalThis.fetch = async () => { throw new Error("x"); }; assert.deepEqual(await createRoom("auctions"), { ok: false, detail: "Sem conexão com o servidor." });
});

test("validCode: normaliza caixa/espacos e recusa alfabeto proibido (I, L, O, 0, 1)", () => {
  assert.ok(validCode(" abc234 ")); assert.ok(!validCode("ABC230")); assert.ok(!validCode("ABCIL1")); assert.ok(!validCode("ABC23"));
});

/* ------------------------------ pacote "lance e reconexão": R1, R3, R5 ------------------------------ */
test("R1: send diz se a mensagem saiu (true) ou foi descartada porque o socket não está aberto (false)", () => {
  const { room, sock } = mk();
  assert.equal(room.send({ t: "bid", amount: 5 }), false);          // ainda conectando
  sock().open();
  assert.equal(room.send({ t: "bid", amount: 5 }), true);
  sock().readyState = 3;
  assert.equal(room.send({ t: "bid", amount: 5 }), false);          // caiu
  assert.equal(sock().sent.filter((m) => m.t === "bid").length, 1);
});

test("R3: ao reconectar (welcome) o aviso 'Reconectando…' é desfeito; o primeiro welcome também avisa 'sem aviso'", async () => {
  const { sock, ev } = mk(); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  await sock().drop(1006);
  assert.match(ev.status.at(-1), /Reconectando/);
  mock.timers.tick(500); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  assert.equal(ev.status.at(-1), "", "o aviso some quando a conexão volta");
});

test("R3: cair de novo depois de voltar avisa de novo", async () => {
  const { sock, ev } = mk(); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  await sock().drop(1006); mock.timers.tick(500); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  await sock().drop(1006);
  assert.match(ev.status.at(-1), /Reconectando/);
});

test("R5: depois de detach() o socket antigo não entrega mais nada à tela (sem conexão fantasma)", () => {
  const { room, sock, ev } = mk(); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  const velho = sock();
  room.detach();
  velho.msg({ t: "state", phase: "lobby" });
  velho.msg({ t: "error", code: "bad-phase", detail: "atrasado" });
  assert.deepEqual(ev.states, []); assert.deepEqual(ev.notices, []);
});

test("R5: depois de leave() o socket antigo também não entrega mais nada nem muda o status", () => {
  const { room, sock, ev } = mk(); sock().open(); sock().msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  const velho = sock(), estados = ev.states.length, avisos = ev.status.length;
  room.leave();
  velho.msg({ t: "state", phase: "lobby" }); velho.msg({ t: "welcome", slot: 0, token: TOKEN, code: CODE });
  assert.equal(ev.states.length, estados); assert.equal(ev.status.length, avisos);
});
