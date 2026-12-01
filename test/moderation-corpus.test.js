/* DESTINO: test/moderation-corpus.test.js
 * moderation.test.js cobre ~100 nomes escritos à mão. Faltam: (1) o CORPUS REAL do jogo (times e nicks de data.js) não pode
 * ser bloqueado por engano; (2) entradas hostis (lixo aleatório, strings enormes) não lançam nem travam; (3) a sanitização é
 * idempotente (cliente e servidor sanitizam; se não fosse, cada um veria um nome diferente); (4) as lacunas conhecidas da lista
 * ficam registradas como `todo` (não quebram o `npm test`; viram verdes quando a lista for melhorada). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { moderateName } from "../site/js/moderation.js";
import { sanitizeTeamName, TEAM_NAME_MAX } from "../site/js/engine.js";
import { LINEUPS } from "../site/js/data.js";

const blocked = (n) => !moderateName(sanitizeTeamName(n)).ok;

test("nenhum nick de jogador de data.js é bloqueado (falso positivo no corpus real)", () => {
  const nicks = [...new Set(LINEUPS.flatMap((l) => l.jogadores.map((j) => j.nick)))];
  assert.ok(nicks.length > 100, "corpus real carregado");
  assert.deepEqual(nicks.filter(blocked), []);
});

test("nenhum nome de time de data.js é bloqueado, exceto os registrados abaixo", () => {
  const times = [...new Set(LINEUPS.map((l) => l.time))];
  // 'Team LDLC.com' é um time real do jogo e é recusado pelo filtro de links (.com). Se isso for tratado
  // (ex.: o filtro só vale para o que o jogador digita), remova a exceção.
  assert.deepEqual(times.filter(blocked), ["Team LDLC.com"]);
});

test("entrada hostil: tipos errados, lixo aleatório (semente fixa) e strings enormes não lançam e respondem rápido", () => {
  for (const v of [undefined, null, 0, 12, {}, [], true, Symbol.iterator.toString()]) assert.doesNotThrow(() => moderateName(v));
  let s = 123456789;
  const rnd = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32;
  const pool = "abcxyzXYZ019 ._-@/:çãéñ́​😀你好ВЯ\n\t";
  const chars = [...pool];
  for (let i = 0; i < 2000; i++) {
    const t = Array.from({ length: Math.floor(rnd() * 40) }, () => chars[Math.floor(rnd() * chars.length)]).join("");
    assert.doesNotThrow(() => moderateName(sanitizeTeamName(t)), JSON.stringify(t));
  }
  const t0 = performance.now();
  for (const big of ["a".repeat(100_000), "a ".repeat(50_000), "k".repeat(100_000), "f.".repeat(50_000), ".com".repeat(25_000), "1".repeat(100_000)]) moderateName(big);
  assert.ok(performance.now() - t0 < 1000, "entradas grandes não podem causar backtracking catastrófico");
});

test("sanitizeTeamName: idempotente, no máximo TEAM_NAME_MAX, sem espaços nas pontas nem duplos", () => {
  for (const raw of ["  Time   Legal  ", "Ｆｕｃｋ  Ｔeam", "a".repeat(200), "Açãó́", "x​y", "_-_.", "😀 Time 😀", "Аdmin"]) {
    const a = sanitizeTeamName(raw);
    assert.equal(sanitizeTeamName(a), a, JSON.stringify(raw));
    assert.ok(a.length <= TEAM_NAME_MAX); assert.equal(a, a.trim()); assert.ok(!/ {2}/.test(a));
  }
  for (const v of [null, undefined, 5, {}, ["a"]]) assert.equal(sanitizeTeamName(v), "");
});

test("a moderação é a mesma função nos dois lados: um nome aprovado no cliente, sanitizado de novo, continua aprovado", () => {
  for (const n of ["Falcons BR", "s1mple", "G2.Esports", "Time 4 Ever"]) {
    const once = sanitizeTeamName(n);
    assert.deepEqual(moderateName(once), moderateName(sanitizeTeamName(once)));
  }
});

/* ("kkkk" é a risada do pt-BR: deixar passar é decisão razoável, por isso não está na lista.) */
/* ---- Lacunas conhecidas (caracterização do que a lista NÃO pega hoje). `todo`: roda, aparece no relatório, não falha. ---- */
const lacunas = {
  "diminutivo/aumentativo de termo só-palavra": ["Bucetinha", "Viadão"],
  "leet no fim vira outra letra (5 → s)": ["Nazi5"],
  "símbolos no meio da palavra são apagados antes (f*ck → fck, sh!t → sht)": ["f*ck", "sh!t", "b!tch"],
  "troca fonética": ["Fvck", "phuck", "fuk"],
};
for (const [motivo, nomes] of Object.entries(lacunas)) {
  for (const n of nomes) test(`lacuna: ${n} deveria ser bloqueado (${motivo})`, { todo: "ampliar a lista de moderation.js" }, () => assert.ok(blocked(n)));
}
