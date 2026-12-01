import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES } from "../site/js/data.js";
import { Draft, GameError, actionsToLog, verifyDraft, MAX_REFRESHES } from "../site/js/engine.js";
import { Cup } from "../worker/cup.js";

const eligible = (d) => { for (const id of d.offers) for (const p of d._byId(id).jogadores) if (!d.taken.roles.has(p.papel) && !d.taken.nicks.has(p.nick)) return [id, p.nick]; };
const pickOne = (d) => d.pick(...eligible(d));
const snap = (d) => JSON.stringify({ o: d.offers, p: d.picks, r: d.refreshesLeft, a: d.actions });
const estado = (d) => JSON.stringify({ o: d.offers, p: d.picks });                 // ofertas e escolhas (sem o saldo de atualizações)

test("undo: volta às MESMAS ofertas e ao mesmo estado de antes da escolha", () => {
  const d = new Draft(2026);
  pickOne(d); pickOne(d);
  const antes = snap(d);
  pickOne(d);
  assert.notEqual(snap(d), antes);
  d.undo();
  assert.equal(snap(d), antes);
});

test("undo descarta as ofertas sorteadas depois da escolha, mas NÃO devolve as atualizações que elas custaram", () => {
  const d = new Draft(7);
  pickOne(d);
  const antes = estado(d), saldo = d.refreshesLeft;
  pickOne(d); d.refresh(); d.refresh();
  d.undo();
  assert.equal(estado(d), antes, "mesmas ofertas e escolhas de antes");
  assert.equal(d.refreshesLeft, saldo - 2, "as 2 atualizações gastas continuam gastas (senão desfazer serviria para espiar as próximas ofertas de graça)");
});

test("undo sem escolhas lança erro de regra; desfazer repetido volta ao início (sem gastar nada)", () => {
  const d = new Draft(1);
  assert.equal(d.canUndo, false);
  assert.throws(() => d.undo(), (e) => e instanceof GameError && e.code === "nothing-to-undo");
  pickOne(d); pickOne(d); pickOne(d);
  d.undo(); d.undo(); d.undo();
  assert.equal(snap(d), snap(new Draft(1)));
});

test("undo depois do elenco completo reabre a última vaga", () => {
  const d = new Draft(99);
  for (let i = 0; i < 5; i++) pickOne(d);
  assert.equal(d.done, true);
  d.undo();
  assert.equal(d.done, false); assert.equal(Object.keys(d.picks).length, 4); assert.ok(d.offers.length > 0);
  pickOne(d); assert.equal(d.done, true);
});

test("o log do desafio continua VÁLIDO para o servidor depois de desfazer e escolher outro jogador", () => {
  for (const seed of [1, 42, 2026, 777777]) {
    const d = new Draft(seed);
    pickOne(d); d.refresh(); pickOne(d);
    d.undo();                                   // desfaz a 2ª escolha (e a atualização antes dela)
    d.refresh(); pickOne(d);                    // outra escolha, com outra atualização
    while (!d.done) pickOne(d);
    d.undo(); pickOne(d);
    const verified = verifyDraft(seed, actionsToLog(d.actions));   // o que o servidor do desafio faz
    assert.deepEqual(Object.keys(verified).sort(), [...ROLES].sort());
    for (const r of ROLES) assert.equal(verified[r].nick, d.picks[r].nick);
  }
});

test("actionsToLog: refreshes contados por vaga", () => {
  assert.deepEqual(actionsToLog([{ t: "refresh" }, { t: "refresh" }, { t: "pick", lineupId: "a", nick: "x" }, { t: "pick", lineupId: "b", nick: "y" }]),
    [{ refreshes: 2, lineupId: "a", nick: "x" }, { refreshes: 0, lineupId: "b", nick: "y" }]);
});

/* ----- multiplayer: mensagem 'undo' ----- */
const ALL = [true, true, true, true, true, true, true, true];
test("campeonato: undo só na fase de draft; persistência continua válida depois de desfazer", () => {
  const c = Cup.create("ABC234", 9); c.join("Alfa"); c.join("Beta");
  assert.throws(() => c.apply(0, { t: "undo" }), (e) => e.code === "bad-phase");   // ainda no lobby
  c.apply(0, { t: "start" });
  const [id, nick] = eligible(c.players[0].draft);
  c.apply(0, { t: "pick", lineupId: id, nick }); c.apply(0, { t: "undo" });
  const copy = Cup.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
  assert.deepEqual(copy.view(0, ALL), c.view(0, ALL));
});

/* ---------------- 3 atualizações no JOGO INTEIRO (não por vaga) ---------------- */
test("o orçamento é de 3 atualizações no jogo inteiro e não zera ao escolher um jogador", () => {
  assert.equal(MAX_REFRESHES, 3);
  const d = new Draft(11);
  assert.equal(d.refreshesLeft, 3);
  d.refresh(); d.refresh();
  assert.equal(d.refreshesLeft, 1);
  pickOne(d);
  assert.equal(d.refreshesLeft, 1, "escolher não devolve as atualizações (antes cada vaga ganhava 3 novas)");
  pickOne(d);
  d.refresh();
  assert.equal(d.refreshesLeft, 0);
  assert.throws(() => d.refresh(), (e) => e instanceof GameError && e.code === "no-refresh", "a 4ª atualização do jogo é recusada, em qualquer vaga");
});

test("sem atualizações o draft continua jogável até o fim (sempre há alguém escalável nas ofertas)", () => {
  for (const seed of [1, 5, 42, 99, 2026]) {
    const d = new Draft(seed);
    d.refresh(); d.refresh(); d.refresh();
    while (!d.done) pickOne(d);
    assert.equal(d.done, true);
    assert.equal(d.refreshesLeft, 0);
  }
});

test("o saldo sobrevive a refazer o draft a partir das ações (replay): é o que o servidor faz ao acordar a sala", () => {
  const d = new Draft(23);
  d.refresh(); pickOne(d); pickOne(d); d.refresh(); pickOne(d); d.undo();
  const copia = Draft.replay(d.seed, JSON.parse(JSON.stringify(d.actions)));
  assert.equal(copia.refreshesLeft, d.refreshesLeft);
  assert.equal(estado(copia), estado(d));
  assert.equal(d.refreshesLeft, 1, "gastou 2 (uma antes da 1ª escolha, uma depois da 2ª) e o undo não devolve");
});

test("undo com atualizações já gastas antes da escolha desfeita: tudo continua contado uma vez só", () => {
  const d = new Draft(5);
  d.refresh(); pickOne(d);            // 1 gasta, antes da escolha
  const gasto = 3 - d.refreshesLeft;
  d.undo();
  assert.equal(3 - d.refreshesLeft, gasto, "desfazer a escolha não devolve a atualização que a antecedeu");
  d.refresh(); d.refresh();
  assert.throws(() => d.refresh(), (e) => e.code === "no-refresh");
});

test("actionsToLog ignora o registro interno de atualizações queimadas (só conta refreshes reais por vaga)", () => {
  assert.deepEqual(actionsToLog([{ t: "refresh" }, { t: "burn", n: 2 }, { t: "pick", lineupId: "a", nick: "x" }]), [{ refreshes: 1, lineupId: "a", nick: "x" }]);
});

test("verifyDraft: o TOTAL de atualizações do desafio não passa de 3 (3 numa vaga só vale; 2+2 não)", () => {
  const seed = 31, d = new Draft(seed);
  d.refresh(); d.refresh(); d.refresh();
  while (!d.done) pickOne(d);
  const log = actionsToLog(d.actions);
  assert.equal(log.reduce((s, x) => s + x.refreshes, 0), 3);
  assert.ok(verifyDraft(seed, log), "exatamente 3 no total é válido, mesmo todas na 1ª vaga");
  const mais = log.map((x, i) => (i === 1 ? { ...x, refreshes: 1 } : x));        // o 4º, em outra vaga
  assert.throws(() => verifyDraft(seed, mais), /atualiza/i);
  assert.throws(() => verifyDraft(seed, log.map((x, i) => (i === 0 ? { ...x, refreshes: 4 } : x))), /atualiza/i);
});

test("campeonato: o orçamento de 3 vale por jogador, no jogo inteiro, e sobrevive a guardar e restaurar a sala", () => {
  const c = Cup.create("ABC234", 9); c.join("Alfa"); c.join("Beta"); c.apply(0, { t: "start" });
  c.apply(0, { t: "refresh" }); c.apply(0, { t: "refresh" });
  const [id, nick] = eligible(c.players[0].draft);
  c.apply(0, { t: "pick", lineupId: id, nick });
  assert.equal(c.view(0, ALL).you.refreshesLeft, 1, "a escolha não devolve as atualizações");
  assert.equal(c.view(1, ALL).you.refreshesLeft, 3, "o outro jogador tem o orçamento dele");
  c.apply(0, { t: "refresh" });
  assert.throws(() => c.apply(0, { t: "refresh" }), (e) => e.code === "no-refresh");
  const copia = Cup.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
  assert.equal(copia.view(0, ALL).you.refreshesLeft, 0);
  assert.throws(() => copia.apply(0, { t: "refresh" }), (e) => e.code === "no-refresh");
});

test("campeonato: desfazer não devolve atualizações (nem depois de restaurar a sala)", () => {
  const c = Cup.create("ABC234", 4); c.join("Alfa"); c.join("Beta"); c.apply(0, { t: "start" });
  const [id, nick] = eligible(c.players[0].draft);
  c.apply(0, { t: "pick", lineupId: id, nick }); c.apply(0, { t: "refresh" }); c.apply(0, { t: "refresh" });
  c.apply(0, { t: "undo" });
  assert.equal(c.view(0, ALL).you.refreshesLeft, 1);
  const copia = Cup.fromJSON(JSON.parse(JSON.stringify(c.toJSON())));
  assert.equal(copia.view(0, ALL).you.refreshesLeft, 1);
});
