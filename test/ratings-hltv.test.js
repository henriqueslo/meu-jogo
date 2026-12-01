/* Ratings dos jogadores da era atual (2024-2026) seguem o HLTV Top 20 de 2025 (docs/RATINGS.md):
 * quem ficou no top 5 tem nota alta, quem ficou entre 11 e 20 não pode passar de quem ficou entre 6 e 10 de forma gritante. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { LINEUPS } from "../site/js/data.js";

const FAIXA = { top5: [92, 99], top10: [88, 93], top20: [83, 89] };
const RANK = {                                  // HLTV Top 20 players of 2025 (posição)
  ZywOo: 1, donk: 2, ropz: 3, m0NESY: 4, sh1ro: 5, molodoy: 6, flameZ: 7, KSCERATO: 9, mezii: 12, YEKINDAR: 15, NiKo: 18, iM: 19, b1t: 20,
};
const faixa = (r) => (r <= 5 ? FAIXA.top5 : r <= 10 ? FAIXA.top10 : FAIXA.top20);

test("era atual: cada jogador do HLTV Top 20 de 2025 está na faixa de nota da sua posição", () => {
  const vistos = new Set();
  for (const l of LINEUPS.filter((x) => x.ano >= 2024)) for (const p of l.jogadores) {
    const r = RANK[p.nick]; if (!r) continue;
    vistos.add(p.nick);
    const [min, max] = faixa(r);
    assert.ok(p.forca >= min && p.forca <= max, `${l.id}/${p.nick} (#${r}): nota ${p.forca} fora de ${min}-${max}`);
  }
  assert.ok(vistos.size >= 10, "o teste precisa cobrir a maioria do top 20 presente nas lineups");
});

test("o mesmo jogador não tem notas absurdamente diferentes entre lineups da mesma era", () => {
  const por = {};
  for (const l of LINEUPS.filter((x) => x.ano >= 2024)) for (const p of l.jogadores) (por[p.nick] ??= []).push(p.forca);
  for (const [nick, v] of Object.entries(por)) assert.ok(Math.max(...v) - Math.min(...v) <= 6, `${nick}: ${v}`);
});
