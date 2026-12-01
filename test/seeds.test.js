import { test } from "node:test";
import assert from "node:assert/strict";
import { Draft, resolveSquad, createTournament, playToEnd, summarize, teamStrength } from "../site/js/engine.js";
import { SEEDS } from "../e2e/seeds.js";

function outcome(seed) {
  const d = new Draft(seed);
  while (!d.done) {
    let pick;
    for (const id of d.offers) for (const p of d._byId(id).jogadores) if (!pick && !d.taken.roles.has(p.papel) && !d.taken.nicks.has(p.nick)) pick = [id, p.nick];
    d.pick(...pick);
  }
  const t = createTournament({ teamName: "Teste", squad: resolveSquad(d.picks), style: "tatico", seed });
  playToEnd(t);
  return summarize(t);
}

test("sementes dos testes de interface ainda levam aos desfechos prometidos", () => {
  let s = outcome(SEEDS.eliminado_2_3);   assert.ok(!s.wasInPlayoffs && s.wins === 2 && s.losses === 3, "eliminado_2_3");
  s = outcome(SEEDS.eliminado_0_3);       assert.ok(!s.wasInPlayoffs && s.wins === 0 && s.losses === 3, "eliminado_0_3");
  s = outcome(SEEDS.playoffs_e_perdeu);   assert.ok(s.wasInPlayoffs && !s.isChampion, "playoffs_e_perdeu");
  s = outcome(SEEDS.campeao);             assert.ok(s.isChampion && !s.perfeito && s.wins === 3 && s.losses === 0, "campeao");
  s = outcome(SEEDS.perfeito);            assert.ok(s.perfeito, "perfeito");
});

test("retry: mesmo time (seed 2), novo torneio (seed 30) => desfecho diferente (eliminado)", () => {
  const [primeira, segunda] = SEEDS.retry;
  const d = new Draft(primeira);
  while (!d.done) {
    let pick;
    for (const id of d.offers) for (const p of d._byId(id).jogadores) if (!pick && !d.taken.roles.has(p.papel) && !d.taken.nicks.has(p.nick)) pick = [id, p.nick];
    d.pick(...pick);
  }
  const squad = resolveSquad(d.picks);
  const run = (seed) => { const t = createTournament({ teamName: "Teste", squad, style: "tatico", seed }); playToEnd(t); return summarize(t); };
  assert.ok(run(primeira).isChampion, "1º jogo: campeão");
  const s = run(segunda);
  assert.ok(!s.wasInPlayoffs && s.wins === 1 && s.losses === 3, "2º torneio: eliminado 1-3");
});

test("sementes de força: o time montado cai no nível prometido (acima / média / abaixo)", () => {
  const nivel = (seed) => {
    const d = new Draft(seed);
    while (!d.done) {
      let pick;
      for (const id of d.offers) for (const p of d._byId(id).jogadores) if (!pick && !d.taken.roles.has(p.papel) && !d.taken.nicks.has(p.nick)) pick = [id, p.nick];
      d.pick(...pick);
    }
    const sq = resolveSquad(d.picks);
    return teamStrength(Math.round(Object.values(sq).reduce((s, p) => s + p.forca, 0) / 5)).nivel;
  };
  assert.equal(nivel(SEEDS.forca.acima), "acima");
  assert.equal(nivel(SEEDS.forca.media), "media");
  assert.equal(nivel(SEEDS.forca.abaixo), "abaixo");
});
