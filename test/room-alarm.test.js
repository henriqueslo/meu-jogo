import { test } from "node:test";
import assert from "node:assert/strict";
import { decideAlarm, nextAlarm, keepAlarm, packRoom, unpackRoom } from "../worker/rooms.js";

const TTL = 60 * 60 * 1000;

test("nextAlarm: o alarme acorda no que vier primeiro, o prazo do jogo ou o fim da sala", () => {
  assert.equal(nextAlarm({ ttlAt: 5000, deadline: null }), 5000);
  assert.equal(nextAlarm({ ttlAt: 5000, deadline: 2000 }), 2000);
  assert.equal(nextAlarm({ ttlAt: 5000, deadline: 9000 }), 5000);           // o prazo do jogo nunca passa do fim da sala
  assert.equal(nextAlarm({ ttlAt: 5000, deadline: undefined }), 5000);
});

test("decideAlarm: sala vencida expira (mesmo se houver prazo); prazo vencido pede o relógio; senão espera", () => {
  assert.equal(decideAlarm({ now: 6000, ttlAt: 5000, deadline: 5500 }), "expire");
  assert.equal(decideAlarm({ now: 3000, ttlAt: 5000, deadline: 2500 }), "tick");
  assert.equal(decideAlarm({ now: 3000, ttlAt: 5000, deadline: 3000 }), "tick");        // exatamente no prazo
  assert.equal(decideAlarm({ now: 2000, ttlAt: 5000, deadline: 2500 }), "wait");        // acordou cedo: reagenda
  assert.equal(decideAlarm({ now: 2000, ttlAt: 5000, deadline: null }), "wait");
  assert.equal(decideAlarm({ now: 5000, ttlAt: 5000, deadline: null }), "expire");
});

test("um jogo sem relógio (campeonato) continua expirando só pelo tempo, como antes", () => {
  const t0 = 1_000_000;
  assert.equal(nextAlarm({ ttlAt: t0 + TTL, deadline: null }), t0 + TTL);
  assert.equal(decideAlarm({ now: t0 + TTL - 1, ttlAt: t0 + TTL, deadline: null }), "wait");
  assert.equal(decideAlarm({ now: t0 + TTL, ttlAt: t0 + TTL, deadline: null }), "expire");
});

/* ---- menos escritas no storage: o alarme só é regravado quando precisa ---- */
test("keepAlarm: um alarme já armado e AINDA futuro que acorda antes (ou na hora) basta; ele reagenda ao tocar", () => {
  assert.equal(keepAlarm({ armed: null, next: 5000, now: 1000 }), false);          // nada armado
  assert.equal(keepAlarm({ armed: 4000, next: 5000, now: 1000 }), true);           // acorda antes do necessário: basta
  assert.equal(keepAlarm({ armed: 5000, next: 5000, now: 1000 }), true);
  assert.equal(keepAlarm({ armed: 6000, next: 5000, now: 1000 }), false);          // acordaria TARDE: precisa regravar
  assert.equal(keepAlarm({ armed: 900, next: 5000, now: 1000 }), false);           // o alarme armado já passou (tocou)
});

test("sala sem relógio (campeonato): a atividade empurra o fim da sala, mas o alarme antigo continua valendo", () => {
  const t0 = 1_000_000, ttl1 = t0 + TTL;
  const armed = nextAlarm({ ttlAt: ttl1, deadline: null });
  for (let i = 1; i <= 50; i++) {                                                  // 50 mensagens ao longo de 10 min
    const now = t0 + i * 12_000, next = nextAlarm({ ttlAt: now + TTL, deadline: null });
    assert.equal(keepAlarm({ armed, next, now }), true, "mensagem " + i + ": não precisa regravar o alarme");
  }
  assert.equal(decideAlarm({ now: ttl1, ttlAt: t0 + 50 * 12_000 + TTL, deadline: null }), "wait");   // ao tocar: acordou cedo, reagenda
});

test("leilão: prazo novo mais cedo que o alarme armado (todos já deram lance) precisa regravar", () => {
  assert.equal(keepAlarm({ armed: 15_000, next: 3_000, now: 1_000 }), false);
  assert.equal(keepAlarm({ armed: 3_000, next: 20_000, now: 1_000 }), true);       // prazo mais tarde: o alarme cedo acorda e reagenda
});

test("packRoom/unpackRoom: o prazo da sala vai junto no MESMO registro do jogo (1 escrita em vez de 2)", () => {
  const game = { code: "ABC234", seed: 7, players: [{ name: "A" }] };
  const saved = packRoom(game, 123456);
  assert.deepEqual(Object.keys(saved).sort(), ["code", "players", "seed", "ttlAt"]);
  assert.deepEqual(unpackRoom(saved), { game, ttlAt: 123456 });
});

test("unpackRoom: sala gravada no formato antigo (prazo em chave separada) continua abrindo depois do deploy", () => {
  const game = { code: "ABC234", seed: 7, players: [] };
  assert.deepEqual(unpackRoom(game, 999), { game, ttlAt: 999 });
  assert.deepEqual(unpackRoom(game), { game, ttlAt: null });
});
