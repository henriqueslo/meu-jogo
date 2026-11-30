/* Leilão: prazo do lance com tolerância de rede, quem está offline não fecha o lote por ninguém, e quem
 * está offline desde o início também é contado. Pacote "lance e reconexão" (R2, R6, R7). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { GameError } from "../site/js/engine.js";
import { Auction, BID_MS, BID_GRACE_MS, REVEAL_MS, AWAY_MS } from "../worker/auction.js";

const T0 = 1_000_000;
const ALL = [true, true, true];
const OFF2 = [true, true, false];                                  // o jogador 2 está offline
const lobby = (n = 3) => { const a = Auction.create("ABC234", 7); for (let i = 0; i < n; i++) a.join("Time " + "ABC"[i]); return a; };
const begun = (n = 3) => { const a = lobby(n); a.apply(0, { t: "start" }, { now: T0, connected: ALL }); return a; };
const apply = (a, slot, msg, now = T0, connected = ALL) => a.apply(slot, msg, { now, connected });
const view = (a, slot, now = T0, connected = ALL) => a.view(slot, connected, now);
const throwsCode = (fn, code) => assert.throws(fn, (e) => e instanceof GameError && e.code === code, `esperava ${code}`);

/* ------------------------------ R2: o prazo vale no servidor, com uma folga para a rede ------------------------------ */
test("tolerância de rede: uma folga curta depois do prazo mostrado, para o lance enviado no último instante chegar", () => {
  assert.ok(BID_GRACE_MS >= 200 && BID_GRACE_MS <= 1000, String(BID_GRACE_MS));
});

test("no prazo mostrado (0 s) o lote ainda está aberto; só fecha depois da folga", () => {
  const a = begun();
  apply(a, 0, { t: "bid", amount: 20 });
  assert.equal(view(a, 0, T0 + BID_MS).msLeft, 0, "o relógio do jogador chega a 0 e não fica negativo");
  assert.equal(a.tick(T0 + BID_MS, ALL), false);
  assert.equal(view(a, 0, T0 + BID_MS).step, "bidding");
  assert.equal(a.tick(T0 + BID_MS + BID_GRACE_MS - 1, ALL), false);
  assert.equal(a.tick(T0 + BID_MS + BID_GRACE_MS, ALL), true);
  assert.equal(view(a, 0, T0 + BID_MS + BID_GRACE_MS).step, "reveal");
});

test("lance que chega dentro da folga vale e entra na revelação", () => {
  const a = begun();
  apply(a, 0, { t: "bid", amount: 20 });
  apply(a, 1, { t: "bid", amount: 25 }, T0 + BID_MS + BID_GRACE_MS - 1);        // chegou 1 ms antes de fechar
  a.tick(T0 + BID_MS + BID_GRACE_MS, ALL);
  const last = view(a, 0, T0 + BID_MS + BID_GRACE_MS).last;
  assert.equal(last.winner, 1); assert.equal(last.price, 25);
});

test("lance depois da folga é recusado MESMO se o relógio (alarme) ainda não rodou, e não é gravado", () => {
  const a = begun();
  throwsCode(() => apply(a, 1, { t: "bid", amount: 25 }, T0 + BID_MS + BID_GRACE_MS), "bad-phase");
  throwsCode(() => apply(a, 1, { t: "pass" }, T0 + BID_MS + BID_GRACE_MS + 5000), "bad-phase");
  assert.deepEqual(a.bids, {});
});

test("o relógio acorda no fim da folga (nextDeadline), não no prazo mostrado", () => {
  const a = begun();
  assert.equal(a.nextDeadline(), T0 + BID_MS + BID_GRACE_MS);
});

test("a folga não alonga o ritmo: a revelação continua começando no prazo e durando 5 s", () => {
  const a = begun();
  a.tick(T0 + BID_MS + BID_GRACE_MS, ALL);
  assert.equal(view(a, 0, T0 + BID_MS).step, "reveal");
  assert.equal(view(a, 0, T0 + BID_MS).msLeft, REVEAL_MS, "revelação medida a partir do prazo do lance");
  assert.equal(a.tick(T0 + BID_MS + REVEAL_MS, ALL), true);                     // próximo leilão no mesmo ritmo de antes
  assert.equal(view(a, 0, T0 + BID_MS + REVEAL_MS).step, "bidding");
});

/* ------------------------------ R7: quem está offline (F5, sinal) não faz o lote fechar sem ele ------------------------------ */
test("jogador que PODE dar lance e está offline segura o lote: os outros enviam e o lote segue aberto", () => {
  const a = begun();
  apply(a, 0, { t: "bid", amount: 5 }, T0, OFF2); apply(a, 1, { t: "bid", amount: 6 }, T0 + 1000, OFF2);
  assert.equal(view(a, 0, T0 + 1000, OFF2).step, "bidding", "o 2 pode estar só recarregando a página");
  a.tick(T0 + 2000, OFF2);                                                      // o relógio anota quem saiu, mas não fecha o lote
  assert.equal(view(a, 0, T0 + 2000, OFF2).step, "bidding");
});

test("quando o jogador volta (F5) dentro da tolerância ele ainda dá o lance e o lote fecha na hora", () => {
  const a = begun();
  apply(a, 0, { t: "bid", amount: 5 }, T0, OFF2); apply(a, 1, { t: "bid", amount: 6 }, T0 + 1000, OFF2);
  a.tick(T0 + 2000, OFF2);
  apply(a, 2, { t: "bid", amount: 7 }, T0 + 4000, ALL);                         // voltou 4 s depois
  assert.equal(view(a, 0, T0 + 4000).step, "reveal");
  assert.equal(view(a, 0, T0 + 4000).last.winner, 2);
});

test("se ele não voltar, o lote fecha no prazo (e o leilão é cancelado pela tolerância de 20 s)", () => {
  const a = begun();
  apply(a, 0, { t: "bid", amount: 5 }, T0, OFF2); apply(a, 1, { t: "bid", amount: 6 }, T0 + 1000, OFF2);
  a.tick(T0 + 1000, OFF2);                                                      // o servidor nota na hora que o 2 caiu (webSocketClose)
  assert.equal(a.tick(T0 + BID_MS + BID_GRACE_MS, OFF2), true);
  assert.equal(view(a, 0, T0 + BID_MS + BID_GRACE_MS, OFF2).step, "reveal");
  a.tick(T0 + 1000 + AWAY_MS, OFF2);
  assert.equal(a.phase, "cancelled");
});

test("quem está offline mas JÁ TEM o papel do lote não segura nada (não poderia dar lance mesmo)", () => {
  const a = begun(2);
  const papel = view(a, 0).lot.role;
  apply(a, 0, { t: "bid", amount: 10 }); apply(a, 1, { t: "pass" });
  let now = T0 + REVEAL_MS; a.tick(now, [true, true]);
  for (let i = 0; i < 40 && !(view(a, 0, now).step === "bidding" && view(a, 0, now).lot?.role === papel); i++) {
    for (const s of [0, 1]) if (view(a, s, now).you.canBid) apply(a, s, { t: "pass" }, now, [true, true]);
    now += REVEAL_MS; a.tick(now, [true, true]);
  }
  assert.equal(view(a, 0, now).you.canBid, false, "o 0 já tem o papel");
  apply(a, 1, { t: "pass" }, now + 100, [true, false]);                        // o 1 (único que pode) responde; o 0 está offline
  assert.equal(view(a, 1, now + 100, [true, false]).step, "reveal");
});

test("ninguém conectado (queda geral): nada fecha antes do prazo, como antes", () => {
  const a = begun();
  a.tick(T0 + 200, [false, false, false]);
  assert.equal(view(a, 0, T0 + 200, [false, false, false]).step, "bidding");
});

/* ------------------------------ R6: quem já está offline quando o leilão começa também é contado ------------------------------ */
test("start com alguém offline: a tolerância de 20 s conta desde o início (sem esperar a próxima batida do relógio)", () => {
  const a = lobby(3);
  a.apply(0, { t: "start" }, { now: T0, connected: OFF2 });
  assert.ok(a.nextDeadline() <= T0 + AWAY_MS, "o relógio já acorda a tempo de cancelar");
  a.tick(T0 + AWAY_MS - 1, OFF2);
  assert.notEqual(a.phase, "cancelled");
  a.tick(T0 + AWAY_MS, OFF2);
  assert.equal(a.phase, "cancelled");
  assert.deepEqual(view(a, 0, T0 + AWAY_MS, OFF2).cancelled, { slot: 2, name: "Time C", why: "offline" });
});

test("start com todos conectados continua sem anotar ninguém como ausente", () => {
  const a = begun();
  assert.deepEqual(a.away, {});
});
