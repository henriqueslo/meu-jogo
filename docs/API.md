# API v1 — Desafio semanal

Base: mesma origem do site (`/api/v1`). JSON em UTF‑8. Erros em `application/problem+json` (RFC 7807). Versão no caminho; mudanças incompatíveis entram em `/api/v2` e a v1 segue ativa por pelo menos 90 dias.

## Modelo
`daily_entries(day, player_id, team_name, style, forca, wins, losses, tier, champion, perfeito, squad_json, ip_hash, created_at)` — chave `(day, player_id)`. Ver `worker/schema.sql`.
A coluna `day` guarda a **semana**: a data da segunda-feira (fuso `America/Sao_Paulo`). A semana vira **segunda 00:00 de Brasília**; o ranking fecha domingo 23:59. Seed da semana = 32 bits de `HMAC-SHA256(DAILY_SECRET, "seed|week|" + segunda)` (segredo só no servidor): conhecer a seed de uma semana não permite calcular a de outra.
`player_id` = `HMAC-SHA256(DAILY_SECRET, "pid|google|" + sub)` (128 bits em hex), onde `sub` é o número da conta Google do ID token. Linhas antigas (do desafio diário) têm um UUID do navegador.
`weekly_starts(week, player_id, started_at)` — chave `(week, player_id)`: a tentativa da conta, registrada no `/start`; o envio exige que ela exista. Apagada quando a semana vira. (O hash de 32 bits do motor, `hashSeed`, é invertível e não é usado para isso.)

## Regras e ordem do ranking (dez/2026)
O desafio é o **modo difícil**: `createTournament({ ..., regras: DESAFIO_REGRAS })` (`site/js/engine.js`), com o campo formado pelos **15 times mais fortes** da história e **+2 de forma**. Cliente e servidor leem a mesma constante; o servidor re-simula.
Ordem (`ORDER` em `worker/handler.js` = `ORDER_SQL` em `worker/d1store.js`, índice `idx_daily_rank2`):
1. `fase` (6 perfeito · 5 campeão · 4 vice · 3 semifinal · 2 quartas · 1 suíço), maior primeiro;
2. `wins` maior, depois `losses` menor (3-0 > 3-1 > 3-2; entre eliminados 2-3 > 1-3 > 0-3);
3. `mapas_perdidos` nos playoffs, menor primeiro;
4. `saldo` de rounds no Major inteiro, maior primeiro;
5. `forca` menor primeiro (zebra vale mais);
6. `created_at` (quem enviou antes).
Banco que já existia: rodar uma vez `worker/migrations/0002-ranking-semanal.sql` (entradas antigas: `fase` vem do `tier`; quem foi aos playoffs fica como quartas).

## Endpoints
| Método | Caminho | Descrição |
|---|---|---|
| GET | `/api/v1/weekly` | `{ week, day (= week), seed, max_refreshes, ends_at, google_client_id }` |
| POST | `/api/v1/weekly/me` | Corpo `{ id_token }`. `{ week, started, submitted, rank? }`. Não grava nada. |
| POST | `/api/v1/weekly/start` | Corpo `{ id_token }`. Registra a tentativa da conta na semana (`weekly_starts`): **201** `{ week, started_at }`; **409** `already-started` (já começou) ou `already-submitted`. Começou, vale: não dá para recomeçar. |
| POST | `/api/v1/weekly/entries` | Envia a participação. Corpo: `{ id_token, team_name, style, draft:[{refreshes, lineupId, nick} ×5] }`. **201** `{ entry, rank }` (`rank` vai só até **#100**: acima disso vem `rank: 101` e `rank_capped: true`, o que limita o custo de leitura do D1 por envio) |
| GET | `/api/v1/weekly/leaderboard?week=YYYY-MM-DD&limit=1..50` (qualquer dia da semana serve; `day=` também é aceito) | `{ week, day, data:[{rank, team_name, style, forca, wins, losses, tier, champion, perfeito, squad}] }` |

`/api/v1/daily*` continua respondendo como apelido de `/api/v1/weekly*` (páginas antigas abertas).

**Login (ID token do Google).** O navegador carrega o Google Identity Services só quando a pessoa pede o desafio e recebe um JWT. O servidor (`worker/google.js`) confere a assinatura RS256 com as chaves públicas do Google (`/oauth2/v3/certs`, 1 h de cache por instância), `aud = GOOGLE_CLIENT_ID`, `iss` do Google, `exp`/`iat` (60 s de tolerância). Sem sessão e sem cookie: o token vai em cada POST e não é guardado.

O cliente **não envia resultado**. O servidor reexecuta `verifyDraft` (mesma seed, mesmas atualizações, a escolha tinha de estar na tela) e depois `createTournament`+`playToEnd`.

Ranking: `tier` (4 perfeito · 3 campeão · 2 playoffs · 1 suíço) ↓, vitórias ↓, **menor força** ↑ (zebra vale mais), envio mais antigo.

## Erros (`type` = `https://minhalineup.com/errors/<slug>`)
| Status | slug | Quando |
|---|---|---|
| 400 | `invalid-json` | corpo não é JSON |
| 404 / 405 | `not-found` / `method-not-allowed` | rota/método |
| 401 | `login-required` | sem `id_token`, token inválido/expirado ou de outro site |
| 409 | `not-started` | envio de uma conta que não deu `/start` nesta semana (ex.: trocou de conta no meio) |
| 409 | `already-started` | `/start` de novo da mesma conta na mesma semana |
| 409 | `already-submitted` | a mesma conta Google já jogou nesta semana (inclusive dois envios simultâneos: a chave primária decide e o perdedor recebe 409, nunca 500) |
| 413 | `payload-too-large` | corpo > 8 KB |
| 403 | `forbidden-origin` | o POST trouxe um `Origin` que não é o do próprio site (sem `Origin`, como curl, passa) |
| 415 | `unsupported-media-type` | o tipo de mídia não é exatamente `application/json` (aceita `; charset=utf-8`; `text/plain; x=application/json` não vale) |
| 422 | `validation-error` / `invalid-draft` | campo inválido / draft não confere com o desafio |
| 429 | `rate-limited` | > 10 participações/semana por rede (`Retry-After`). Conferido e gravado numa instrução só (`INSERT ... SELECT ... WHERE COUNT < 10`): envios simultâneos não furam o limite |
| 503 | `login-unavailable` | `GOOGLE_CLIENT_ID` não configurado |
| 500 | `internal` | erro interno (sem detalhes) |

## Segurança e privacidade
Sem cadastro: o login do Google só prova "uma pessoa, uma participação"; da conta fica só o HMAC do `sub` (nunca nome, foto ou e-mail). IP nunca é gravado (só hash SHA‑256 com sal semanal). Consultas D1 sempre parametrizadas. Nomes: allowlist no servidor + escape no render. Respostas `no-store` (exceto leaderboard, 30 s).

## Colocar no ar
Ver `wrangler.toml` (criar D1, aplicar `schema.sql`, definir o segredo `DAILY_SECRET` e a variável `GOOGLE_CLIENT_ID`, `wrangler deploy`) e `docs/OPERACAO.md`. Sem a API, o Desafio semanal, o Top 5 e o Multiplayer simplesmente não aparecem (o Modo rápido segue igual).

---

# Salas multiplayer: campeonato

2–8 jogadores humanos + lineups históricas (IA) até completar 16 times; suíço + playoffs como no jogo livre, simulados pelo servidor. (O duelo 1×1 foi removido: a migration `v3` apaga a classe `Room`.)

## HTTP
| Método | Caminho | Descrição |
|---|---|---|
| POST | `/api/v1/cups` | Cria a sala → **201** `{ code }` (6 chars sem `I L O 0 1`). Limite: **3 salas/minuto por rede** (429 + `Retry-After: 60`), pelo Rate Limiting binding da Cloudflare (sem gravar no D1). |
| GET | `/api/v1/cups/{code}/ws` | Upgrade WebSocket. Limite: **30 conexões/minuto por rede** (429 + `Retry-After: 60`; Rate Limiting binding). Exige `Origin` = host do site (403 `forbidden-origin`), código válido (404) e `Upgrade: websocket` (426). Sala inexistente recusa o handshake. |

## Protocolo WebSocket (JSON, `v:1`)
Limites: mensagem ≤ 2 KB (fecha com 4009), rajada > ~12 msgs/3 msgs·s⁻¹ (fecha com 4008), 1ª mensagem tem de ser `hello` (senão 4003). Conexão duplicada do mesmo jogador derruba a antiga (4000).

**Cliente → servidor** (só *intenções*; nunca ofertas, ratings ou resultado)
| `t` | Quem | Efeito |
|---|---|---|
| `hello` `{name, token?}` | todos | Entra na sala (máx. 8) ou reconecta com o token → `welcome` + `state` |
| `start` | dono (slot 0), ≥ 2 jogadores, no lobby | inicia o draft; depois disso ninguém novo entra (`cup-started`) |
| `refresh` | jogador | Atualiza as ofertas (máx. **3 no jogo inteiro**, não por vaga; desfazer não devolve as gastas) |
| `pick` `{lineupId, nick}` | jogador | Escolhe um jogador que **está nas ofertas** e é escalável |
| `undo` | jogador | Desfaz a última escolha (ver “Desfazer no draft”) |
| `style` `{style}` | jogador | `rush` \| `tatico` \| `aim` (definitivo) |
| `force` | dono — ou qualquer jogador **se o dono estiver offline** | completa o elenco de quem não terminou (1º jogador escalável) e define estilo Tático |
| `advance` | dono — ou qualquer jogador se o dono estiver offline | simula a próxima etapa (rodada suíça → chaveamento → quartas → semi → final) |

**Servidor → cliente**: `welcome {slot, token, code}` · `state` (a cada mudança, só com o que aquele jogador pode ver) · `error {code, detail}` (`room-full`, `invalid-name`, `name-blocked`, `name-taken`, `cup-started`, `not-host`, `not-enough`, `not-offered`, `not-eligible`, `no-refresh`, `draft-incomplete`, `style-locked`, `bad-phase`, `bad-message`, `bad-json`, `internal`).

`state` traz `phase` (`lobby` → `draft` → `running` → `done`), `you` (inclui `canControl`), `players[]` (conexão/progresso), `teams[]` (16 times: campanha e situação), `events[]` (todas as etapas já jogadas, com placares por mapa) e, no fim, `result` (campeão, humanos com campanha/situação/elenco, MVP). Os elencos dos rivais só aparecem em `result`.

## Estado e ciclo de vida
Uma sala = um Durable Object `CupRoom` (SQLite). Persistido: seed + ações do draft + estilos + nº de etapas; o torneio é reconstruído por replay determinístico (validado: reinício do servidor devolve o mesmo campeão e placares), então sobrevive à hibernação e a reinícios. A sala é apagada após 1 h sem atividade (alarm). O token de reconexão fica em `sessionStorage` da aba, nunca em URL. O estado fica sob a chave `game` do storage do Durable Object.

## Colocar no ar
`npx wrangler deploy` — aplica a migration `v3` (apaga a classe `Room` do duelo; salas de duelo abertas somem). Não há mudança de banco. O `GET /api/v1/rooms` e o `POST /api/v1/rooms` deixam de existir (404).

---

# Leilão multiplayer

2–5 jogadores (sem bots). Mesmas rotas e protocolo base das salas, em `/api/v1/auctions` (Durable Object `AuctionRoom`, lógica pura em `worker/auction.js`): `POST /api/v1/auctions`, `GET /api/v1/auctions/{code}` e `GET /api/v1/auctions/{code}/ws`, com os mesmos limites. Fases: `lobby` → `auction` → `style` → `running` → `done` (as duas últimas são o mesmo campeonato simulado, `worker/run.js`). Regras: `docs/MULTIPLAYER.md`.

**Mensagens** (além de `hello`, `start`, `style`, `force` e `advance`, iguais às do campeonato)
| `t` | Efeito |
|---|---|
| `bid` `{amount}` | Lance fechado: inteiro de 1 até o máximo (saldo − 1 moeda por vaga que ainda falta depois desta). Um por leilão |
| `pass` | Passa. Conta como lance enviado |
| `quit` | Desiste: cancela o leilão para todos (só durante o leilão; no lobby, estilo e torneio responde `bad-phase`) |

Erros novos: `bid-too-high`, `already-bid`, `role-filled` (e `bad-message` para lance não inteiro ou < 1).

**`state`** (`kind: "auction"`): `phase`, `step` (`bidding` | `reveal`), `msLeft` (quanto falta; o cliente só conta a partir daí), `lot` (o jogador em leilão), `idx`/`total`, `remaining` (leilões que ainda vão aparecer, por papel), `last` (o último leilão resolvido, com o lance de **todos** e `tie`: `"speed"` = empate decidido por quem deu o lance primeiro, `"draw"` = mesmo instante, sorteio, `null` = sem empate; o instante de cada lance nunca é enviado), `fills` (vagas completadas de graça), `you` (`coins`, `squad`, `maxBid`, `canBid`, `why`, `submitted`, `bid`) e `players[]` (moedas, vagas, `submitted`, `eligible`). **Durante o lance ninguém recebe o valor do lance de outro jogador**: só se ele já enviou. Depois da revelação os lances são públicos.

**Relógio.** Prazo de **15 s** por lance e **5 s** de revelação (`BID_MS`, `REVEAL_MS`). O servidor fecha o leilão quando todos os que podem dar lance **e estão conectados** já enviaram (quem caiu conta como passou; se ninguém está conectado, segue o prazo normal). O Durable Object usa **um só alarme**, no que vier primeiro entre o prazo do jogo e o fim da sala (1 h sem atividade de um jogador; os prazos do jogo não renovam esse TTL). Depois de uma pausa longa (hibernação) o relógio põe tudo em dia. Lógica em `worker/rooms.js` (`nextAlarm`, `decideAlarm`).

**Colocar no ar:** `npx wrangler deploy` — binding `AUCTION` e migration `v4` (`new_sqlite_classes = ["AuctionRoom"]`). Sem mudança de banco.

---

# Reentrada (voltar à sala)

`GET /api/v1/cups/{code}` e `GET /api/v1/auctions/{code}` → **200** `{ exists: true, phase }` ou **404** (`not-found`). Só diz se a sala existe; não expõe jogadores. Limite: 20 consultas/minuto por rede (429), para impedir varredura de códigos.

Cliente (`site/js/session.js`, `net.js`):
- **F5:** o token e a flag `ml_in_room` ficam em `sessionStorage` → a página volta sozinha para a sala.
- **Aba fechada / navegador reiniciado:** a "sala ativa" `{kind, code, name, token, ts}` fica em `localStorage` por **55 min** (renovada a cada atividade); a tela inicial mostra “Voltar à sala / Descartar” depois de confirmar com a API que a sala ainda existe.
- Tudo lido do storage é validado (formato estrito) e exibido como texto puro; registros inválidos, expirados ou de salas inexistentes são apagados em silêncio.
- Sair da sala, sala encerrada (TTL 1 h), sala cheia/campeonato já iniciado ou nome recusado também apagam o registro.
- Abrir a mesma sala em outra aba derruba a conexão antiga (código 4000), sem duplicar o jogador.

---

# Moderação de nomes

Nomes passam por `sanitizeTeamName` (alfabeto latino) e `moderateName` (palavrões/ódio, links, contatos, nomes reservados). Quando bloqueado:
- `POST /api/v1/daily/entries` → **422** `validation-error` com `errors:[{field:"team_name"}]`;
- WebSocket (campeonato e leilão) → `error` com `code: "name-blocked"` (a sala não é afetada; o registro de reentrada é apagado).
O detalhe do motivo (qual termo) não é devolvido, para não ensinar a burlar a lista. Ver `docs/OPERACAO.md`.

---

# Saúde

`GET /api/v1/health` → **200** `{ ok: true, db: true, time }` ou **503** `{ ok: false, db: false, time }` (D1 fora). Cache de 30 s no caso de sucesso, `no-store` na falha. Não expõe versão, segredos nem contagens.

---

# Retenção e privacidade

Um Cron Trigger diário (`[triggers] crons` em `wrangler.toml`) chama `scheduled()` → `runPurge()` (`worker/retention.js`): apaga entradas do ranking com mais de **90 dias**, zera `ip_hash` de semanas anteriores, apaga as tentativas (`weekly_starts`) de semanas que fecharam, apaga `metrics` com mais de 90 dias e as linhas antigas de `rate_limits` (a tabela não é mais usada: os limites de salas vão para o Rate Limiting binding), e registra `purge_done` com as contagens. Salas de campeonato e de leilão expiram sozinhas após 1 h sem atividade. A Política de Privacidade (`site/privacidade.html`) descreve exatamente isso; `test/privacy.test.js` mantém texto e código alinhados.

---

# Desfazer no draft (campeonato)

Nova mensagem do cliente: `{ "t": "undo" }`. Desfaz a última escolha (e as atualizações feitas depois dela); as ofertas voltam **iguais** às de antes. Permitida só na fase `draft` e **antes de o estilo ser fixado** (depois: erro `style-locked`; sem escolhas: `nothing-to-undo`). A visão do jogador (`you`) ganhou `canUndo: boolean`.

**Prazo do lance:** o servidor fecha o lote em `deadline + BID_GRACE_MS` (500 ms); `msLeft` mostra só até o `deadline`. Lance (`bid`/`pass`) depois disso responde `bad-phase` ("O prazo deste leilão acabou."), mesmo que o alarme tenha atrasado: antes de cada mensagem o servidor põe o relógio em dia.

**Leilão cancelado** (`phase: "cancelled"`): quando alguém clica em Sair (`quit`) ou fica offline por mais de 20 s (`AWAY_MS` em `worker/auction.js`), todos recebem `{ phase: "cancelled", code, you: { slot }, cancelled: { slot, name, why } }` (`why`: `"quit"` ou `"offline"`) e qualquer mensagem seguinte responde o erro `cancelled`. O cliente apaga a sala guardada e volta à home mostrando o aviso.
