/* Suspense das partidas: a transmissão "ao vivo" de uma série (mapa a mapa, round a round) é calculada por funções PURAS, sem relógio nem
 * DOM, então dá para provar que ela nunca mostra um placar impossível, termina exatamente no resultado real e cabe no tempo. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTimeline, roundSequence, MAX_MS, estadoFinal } from "../site/js/suspense.js";

const bo1 = { bo: 1, winsA: 1, winsB: 0, maps: [{ map: "Mirage", a: 13, b: 8, ot: 0 }] };
const bo3 = { bo: 3, winsA: 2, winsB: 1, maps: [{ map: "Inferno", a: 13, b: 11, ot: 0 }, { map: "Nuke", a: 9, b: 13, ot: 0 }, { map: "Ancient", a: 16, b: 14, ot: 1 }] };
const bo5 = { bo: 5, winsA: 2, winsB: 3, maps: [{ map: "Mirage", a: 13, b: 7, ot: 0 }, { map: "Anubis", a: 6, b: 13, ot: 0 }, { map: "Dust2", a: 13, b: 12, ot: 0 }, { map: "Vertigo", a: 11, b: 13, ot: 0 }, { map: "Overpass", a: 19, b: 22, ot: 3 }] };
const SERIES = [["bo1", bo1], ["bo3 com prorrogação", bo3], ["bo5 com 2 prorrogações", bo5]];

test("roundSequence: cada mapa termina exatamente no placar real, sem nunca passar dele", () => {
  for (const m of [{ map: "A", a: 13, b: 0, ot: 0 }, { map: "B", a: 13, b: 11, ot: 0 }, { map: "C", a: 4, b: 13, ot: 0 }, { map: "D", a: 16, b: 14, ot: 1 }, { map: "E", a: 19, b: 22, ot: 3 }]) {
    const seq = roundSequence(m);
    let a = 0, b = 0;
    for (const w of seq) { if (w === "A") a++; else b++; assert.ok(a <= m.a && b <= m.b, `${m.map}: passou do placar ${a}-${b}`); }
    assert.deepEqual([a, b], [m.a, m.b], m.map);
  }
});

test("roundSequence: sem prorrogação ninguém chega a 13 antes do round final; o último round é do vencedor", () => {
  for (let ladoB = 0; ladoB <= 11; ladoB++) for (const vencA of [true, false]) {
    const m = vencA ? { map: "X" + ladoB, a: 13, b: ladoB, ot: 0 } : { map: "X" + ladoB, a: ladoB, b: 13, ot: 0 };
    const seq = roundSequence(m); let a = 0, b = 0;
    seq.forEach((w, i) => { if (w === "A") a++; else b++; if (i < seq.length - 1) assert.ok(a < 13 && b < 13, `${m.a}-${m.b}: já tinha ganho no round ${i + 1}`); });
    assert.equal(seq.at(-1), vencA ? "A" : "B");
  }
});

test("roundSequence: com prorrogação o mapa passa por 12-12 e o vencedor leva o último round", () => {
  for (const m of [{ map: "OT1", a: 16, b: 14, ot: 1 }, { map: "OT2", a: 13 + 3, b: 13 + 0, ot: 1 }, { map: "OT3", a: 19, b: 22, ot: 3 }]) {
    const seq = roundSequence(m); let a = 0, b = 0, empate = false;
    seq.forEach((w) => { if (w === "A") a++; else b++; if (a === 12 && b === 12) empate = true; });
    assert.ok(empate, `${m.map}: nunca passou por 12-12`);
    assert.equal(seq.at(-1), m.a > m.b ? "A" : "B");
  }
});

test("roundSequence é determinística: o mesmo mapa e placar sempre contam a mesma história (o suspense é igual para quem recarrega)", () => {
  const m = { map: "Mirage", a: 13, b: 9, ot: 0 };
  assert.deepEqual(roundSequence(m), roundSequence({ ...m }));
  assert.notDeepEqual(roundSequence(m), roundSequence({ map: "Inferno", a: 13, b: 9, ot: 0 }), "outro mapa, outra história");
});

for (const [nome, serie] of SERIES) {
  test(`buildTimeline (${nome}): termina no resultado real, em ordem de tempo e dentro do limite`, () => {
    const { steps, total } = buildTimeline(serie);
    assert.equal(steps.at(-1).kind, "final");
    for (let i = 1; i < steps.length; i++) assert.ok(steps[i].at >= steps[i - 1].at, `passo ${i} volta no tempo`);
    assert.ok(total <= MAX_MS[serie.bo], `${total} ms passa do limite de ${MAX_MS[serie.bo]} ms`);
    assert.ok(total >= 2000, "tem suspense de verdade (não pode ser instantâneo)");
    const fins = steps.filter((s) => s.kind === "mapEnd");
    assert.equal(fins.length, serie.maps.length);
    assert.deepEqual([fins.at(-1).winsA, fins.at(-1).winsB], [serie.winsA, serie.winsB]);
    fins.forEach((f, i) => assert.deepEqual([f.a, f.b], [serie.maps[i].a, serie.maps[i].b], "placar do mapa " + (i + 1)));
  });

  test(`buildTimeline (${nome}): cada round soma exatamente 1 e o placar do mapa nunca passa do final`, () => {
    const { steps } = buildTimeline(serie);
    serie.maps.forEach((m, i) => {
      const rounds = steps.filter((s) => s.kind === "round" && s.i === i);
      assert.equal(rounds.length, m.a + m.b);
      let pa = 0, pb = 0;
      for (const r of rounds) { assert.equal(r.a + r.b, pa + pb + 1); assert.ok(r.a >= pa && r.b >= pb); assert.ok(r.a <= m.a && r.b <= m.b); pa = r.a; pb = r.b; }
    });
  });
}

test("buildTimeline: a reta final desacelera (mais tensão no fim do mapa do que no começo)", () => {
  const { steps } = buildTimeline(bo1);
  const r = steps.filter((s) => s.kind === "round"), gaps = r.slice(1).map((s, i) => s.at - r[i].at);
  const media = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
  assert.ok(media(gaps.slice(-3)) > media(gaps.slice(0, 5)) * 1.5, "os últimos rounds precisam demorar mais que os primeiros");
});

test("buildTimeline: quanto maior a série, mais tempo (mas com teto), e o mata-mata não vira novela", () => {
  const [t1, t3, t5] = [bo1, bo3, bo5].map((s) => buildTimeline(s).total);
  assert.ok(t1 < t3 && t3 <= t5 + 4000, `${t1} ${t3} ${t5}`);
  assert.ok(t5 <= 13500);
});

test("buildTimeline: mapa com nome e começo anunciado antes dos rounds; cada mapa tem exatamente um início e um fim", () => {
  const { steps } = buildTimeline(bo3);
  assert.deepEqual(steps.filter((s) => s.kind === "mapStart").map((s) => s.map), ["Inferno", "Nuke", "Ancient"]);
  const kinds = steps.map((s) => s.kind + (s.i ?? ""));
  assert.ok(kinds.indexOf("mapStart0") < kinds.indexOf("round0") && kinds.lastIndexOf("round0") < kinds.indexOf("mapEnd0") && kinds.indexOf("mapEnd0") < kinds.indexOf("mapStart1"));
});

test("estadoFinal: o que a tela mostra quando se pula o suspense (placar da série, mapas e vencedor)", () => {
  const e = estadoFinal({ ...bo3, a: { nome: "Meu Time" }, b: { nome: "Rival" } });
  assert.deepEqual([e.winsA, e.winsB, e.vencedor], [2, 1, "A"]);
  assert.equal(e.mapas.length, 3);
  assert.equal(estadoFinal({ ...bo5 }).vencedor, "B");
});

test("a mesma série gera o mesmo roteiro (ninguém vê um jogo diferente do outro)", () => {
  assert.deepEqual(buildTimeline(bo3), buildTimeline(JSON.parse(JSON.stringify(bo3))));
});
