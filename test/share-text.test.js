/* Textos de compartilhar: um por modo, cada um com o que importa naquele modo. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { soloShare, dailyShare, roomShare, classificarAmigos, diaCurto } from "../site/js/share-text.js";

const URL_ = "https://minhalineup.com";
const lineup = [{ papel: "AWP", nick: "s1mple" }, { papel: "IGL", nick: "karrigan" }];
const base = { team: "Meu Time", wins: 3, losses: 1, perfeito: false, champion: false, playoffs: true, lineup, url: URL_ };

test("modo rápido: abertura por desfecho, sequência do suíço, lineup e endereço", () => {
  assert.match(soloShare({ ...base, perfeito: true, champion: true, losses: 0 }), /MAJOR PERFEITO/);
  assert.match(soloShare({ ...base, champion: true }), /CAMPEÃO DO MAJOR/);
  assert.match(soloShare(base), /playoffs do Major/);
  const fora = soloShare({ ...base, playoffs: false, wins: 1, losses: 3 });
  assert.match(fora, /caiu na Primeira Fase \(1-3\)/); assert.match(fora, /🟩🟥🟥🟥 \(1-3\)/);
  assert.match(fora, /s1mple, karrigan/); assert.ok(fora.endsWith(URL_));
});

test("desafio semanal: tem a semana, a posição no ranking e o convite para o MESMO draft", () => {
  const t = dailyShare({ ...base, champion: true, day: "2026-12-01", rank: 3 });
  assert.match(t, /DESAFIO SEMANAL · semana de 01\/12/); assert.match(t, /Estou em #3 no ranking da semana/); assert.match(t, /MESMO draft a semana toda/); assert.match(t, /top 3 ganha prêmio/);
  assert.ok(t.endsWith(URL_));
  assert.doesNotMatch(dailyShare({ ...base, day: "2026-12-01" }), /ranking da semana/, "sem posição enquanto não enviou ao ranking");
  assert.match(dailyShare({ ...base, day: "2026-12-01", rank: 101, capped: true }), /Além do #100/);
  assert.equal(diaCurto("2026-12-01"), "01/12"); assert.equal(diaCurto("hoje"), "hoje");
});

const humans = [
  { slot: 0, name: "Meu Time", wins: 3, losses: 2, status: "out:Final" },
  { slot: 1, name: "Rival FC", wins: 3, losses: 0, status: "champion" },
  { slot: 2, name: "Terceiro", wins: 1, losses: 3, status: "eliminated" },
  { slot: 3, name: "Quarto", wins: 3, losses: 1, status: "out:Semifinal" },
];

test("classificarAmigos: campeão, vice, semifinal, depois quem caiu no suíço", () => {
  assert.deepEqual(classificarAmigos(humans).map((h) => [h.name, h.pos]), [["Rival FC", 1], ["Meu Time", 2], ["Quarto", 3], ["Terceiro", 4]]);
  const empate = classificarAmigos([{ slot: 0, name: "A", wins: 2, losses: 3, status: "eliminated" }, { slot: 1, name: "B", wins: 1, losses: 3, status: "eliminated" }]);
  assert.deepEqual(empate.map((h) => h.name), ["A", "B"], "no mesmo estágio, o melhor saldo vem antes");
});

test("campeonato: resumo da sala com a posição de cada amigo (não só o resultado individual)", () => {
  const t = roomShare({ kind: "cups", team: "Meu Time", humans, meSlot: 0, lineup, url: URL_, campeaoNome: "Rival FC" });
  assert.match(t, /CAMPEONATO ENTRE AMIGOS · 4 jogadores/);
  assert.match(t, /🥇 Rival FC — campeão \(3-0\)/); assert.match(t, /🥈 Meu Time \(eu\) — vice \(3-2\)/);
  assert.match(t, /🥉 Quarto — semifinal/); assert.match(t, /4º Terceiro — caiu no suíço/);
  assert.match(t, /Terminei em 2º de 4 entre os amigos/);
  assert.match(t, /Campeão: Rival FC/); assert.match(t, /Cria a sua sala/); assert.ok(t.endsWith(URL_));
});

test("campeonato: ganchos para campeão, perfeito, melhor sem título e último", () => {
  const eu = (over) => roomShare({ kind: "cups", team: "Meu Time", humans: humans.map((h) => (h.slot === 0 ? { ...h, ...over.me } : h)), meSlot: 0, lineup, url: URL_, ...over.o });
  assert.match(eu({ me: { status: "champion", wins: 3, losses: 0 }, o: { champion: true } }), /Fui o campeão da nossa sala/);
  assert.match(eu({ me: { status: "champion", wins: 3, losses: 0 }, o: { champion: true, perfeito: true } }), /SEM perder um único mapa/);
  assert.match(eu({ me: { status: "eliminated", wins: 0, losses: 3 }, o: {} }), /Fiquei em último/);
  const so = roomShare({ kind: "cups", team: "Eu", humans: [{ slot: 0, name: "Eu", wins: 2, losses: 3, status: "out:Final" }], meSlot: 0, lineup, url: URL_ });
  assert.match(so, /· 1 jogador$/m);
});

test("leilão: vocabulário próprio (nunca 'campeonato'), com gasto de moedas e o craque mais caro", () => {
  const t = roomShare({ kind: "auctions", team: "Meu Time", humans, meSlot: 0, lineup, url: URL_, gasto: 87, caro: { nick: "s1mple", price: 46 }, campeaoNome: "Rival FC" });
  assert.match(t, /LEILÃO · 4 jogadores/); assert.match(t, /Gastei 87 de 100 moedas · o mais caro: s1mple \(46\)/);
  assert.match(t, /Campeão do torneio: Rival FC/); assert.match(t, /próximo leilão/);
  assert.doesNotMatch(t, /campeonato/i);
  assert.doesNotMatch(roomShare({ kind: "auctions", team: "T", humans, meSlot: 0, lineup, url: URL_ }), /moedas/, "sem dados de compra, não inventa gasto");
});

test("cada modo tem texto diferente para o mesmo resultado", () => {
  const solo = soloShare({ ...base, champion: true }), diario = dailyShare({ ...base, champion: true, day: "2026-12-01", rank: 1 });
  const camp = roomShare({ kind: "cups", team: "Meu Time", humans, meSlot: 1, champion: true, lineup, url: URL_ });
  const leilao = roomShare({ kind: "auctions", team: "Meu Time", humans, meSlot: 1, champion: true, lineup, url: URL_ });
  assert.equal(new Set([solo, diario, camp, leilao]).size, 4);
});
