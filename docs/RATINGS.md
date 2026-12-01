# Ratings dos jogadores

Cada jogador tem uma nota (`forca`, 0-99) por lineup, em `site/js/data.js`; a força do time é a média arredondada das cinco notas
(o teste `engine.test.js` confere). As notas das lineups **antigas** são estimativas históricas; as da **era atual (2024-2026)** seguem
o **HLTV Top 20 Players of 2025**, para que o jogo bata com a lista que a comunidade conhece.

## Faixas (era atual)

| Posição no HLTV Top 20 de 2025 | Nota |
|---|---|
| 1º a 5º | 92 a 99 |
| 6º a 10º | 88 a 93 |
| 11º a 20º | 83 a 89 |

Top 20 de 2025 (publicado em 10/01/2026): 1 ZywOo · 2 donk · 3 ropz · 4 m0NESY · 5 sh1ro · 6 molodoy · 7 flameZ · 8 frozen · 9 KSCERATO ·
10 Spinx · 11 Twistzz · 12 mezii · 13 Senzu · 14 XANTARES · 15 YEKINDAR · 16 xertioN · 17 torzsi · 18 NiKo · 19 iM · 20 b1t.
(1º a 5º conforme reportagens; 6º a 20º conforme a lista do pley.gg. Confira sempre em hltv.org.)

## Ajustes desta revisão

| Jogador | Lineup | Antes | Depois | Motivo |
|---|---|---|---|---|
| molodoy | FURIA 2026 | 88 | 92 | #6 do ano, estreante do ano |
| sh1ro | Spirit 2024 | 91 | 94 | #5 do ano |
| mezii | Vitality 2025 | 84 / 85 | 87 / 88 | #12 do ano |
| NiKo | Falcons 2026 | 93 | 88 | #18 do ano |

Os elencos de FURIA (FalleN, yuurih, YEKINDAR, KSCERATO, molodoy) e Falcons (karrigan, NiKo, TeSeS, m0NESY, kyousuke) conferem com o
ranking de times do HLTV de 16/11/2026 (FURIA #1, Falcons #5).

## Equilíbrio do motor

Medido com 4 000 séries Bo3 por estilo, times iguais, contra um campo de estilos sorteados: antes, Rush vencia 54,8% e Tático 45,4%
(o bônus por round do Rush e do Aim era maior que o custo da variância). Agora Rush tem +0,8% por round e Aim +0,4%, e a diferença
entre os estilos fica abaixo de 7 pontos (`strength.test.js`). Tático continua sendo a escolha de quem está acima da média; Rush, a do azarão.
