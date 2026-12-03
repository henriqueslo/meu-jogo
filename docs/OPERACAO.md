# Operação — Minha LineUp

Guia de rotina para quem mantém o site. Rode os comandos no PowerShell, na pasta do projeto (use `npx.cmd`).

## Moderação de nomes

### Como funciona
- **Alfabeto:** só letras latinas (com acento), dígitos 0–9, espaço, `.` `_` `-`. Outros alfabetos são removidos (`sanitizeTeamName`, `site/js/engine.js`).
- **Filtro:** `site/js/moderation.js` bloqueia palavrões/ódio, links, contatos (9+ dígitos), nomes que se passam pela equipe (admin, oficial…) e nomes só de pontuação. Trata burlas comuns (acentos, letras repetidas, l33t, separadores `f.u.c.k`).
- **Onde vale:** Desafio semanal (HTTP 422) e campeonato (erro `name-blocked`). O **servidor sempre decide**; o navegador só dá o aviso antes. No **jogo livre** o nome nunca sai do dispositivo e não é filtrado.
- **Termos curtos/ambíguos** só valem como palavra inteira (evita bloquear “Assassinos”, “Enviado”, “Niger Delta”).

### Ajustar a lista
Edite as listas no topo de `site/js/moderation.js` (`WORDS`, `SUBSTRINGS`, `RESERVED`…), adicione um caso em `test/moderation.test.js`, rode `npm.cmd test`, abra PR e faça deploy. Nenhuma lista pega tudo: revise os nomes do ranking de vez em quando.

### Remover uma entrada ofensiva do ranking do dia
Salas de campeonato somem sozinhas em 1 h; só o ranking do dia fica gravado.

1. Listar as entradas recentes:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "SELECT day, player_id, team_name, created_at FROM daily_entries ORDER BY created_at DESC LIMIT 30"
```
2. Remover pelo `player_id` (copie o valor exato da linha ofensiva) e o dia:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "DELETE FROM daily_entries WHERE day = '2026-11-27' AND player_id = 'COLE-O-UUID-AQUI'"
```
3. Conferir:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "SELECT COUNT(*) AS n FROM daily_entries WHERE day = '2026-11-27'"
```
O jogador removido não consegue reenviar no mesmo dia (o `player_id` fica sem entrada, então ele *pode* tentar de novo com o mesmo nome — que o filtro agora bloqueia, ou com outro nome aceitável).

### Entradas antigas (anteriores ao filtro)
Liste os nomes e revise à mão; remova o que precisar pelo passo 2:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "SELECT day, player_id, team_name FROM daily_entries ORDER BY day DESC"
```

### Pedidos de remoção
A Política de Privacidade promete remoção de uma entrada pelo contato da página **Sobre**. Ao receber o pedido, peça o nome do time e o dia, localize pelo passo 1 e remova pelo passo 2.

---

## Monitoramento

### O que existe
| Camada | O que mostra | Onde ver |
|---|---|---|
| **Saúde** | `GET /api/v1/health` → `{"ok":true,"db":true}` (200) ou 503 se o D1 não responde | monitor de uptime externo |
| **Contadores diários** (tabela `metrics`, sem dados pessoais) | `cup_created`, `auction_created`, `daily_entry`, `daily_rejected`, `daily_duplicate`, `rate_limited`, `ws_forbidden_origin`, `server_error` | consultas D1 abaixo |
| **Logs estruturados** (JSON, `[observability]` ligado) | `player_joined`, `game_done`, `limiter_missing` / `limiter_error` (o limitador de salas não existe ou falhou: o jogo segue sem limite; confira os bindings `RATE_CREATE`, `RATE_INFO` e `RATE_WS`), `room_cancelled` (leilão cancelado por desistência; só o motivo, nunca o nome), `ws_rate_limited`, `ws_too_big`, `http_5xx`, `error`, `metrics_failed` | painel Cloudflare (Workers & Pages → meu-jogo → Observability/Logs) ou `wrangler tail` |

Privacidade: o log e os contadores **nunca** guardam IP, token, `player_id`, nome de time ou corpo de requisição (`worker/log.js` remove esses campos mesmo que alguém passe sem querer). Abuso é registrado **uma vez por conexão**.

### Ligar (uma vez)
1. Aplicar o schema (cria a tabela `metrics`; seguro repetir) e publicar:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --file=worker/schema.sql
```
```bash
npx.cmd wrangler deploy
```
2. Testar a saúde: `curl.exe https://minhalineup.com/api/v1/health` → `{"ok":true,"db":true,...}`.
3. **Alerta de queda (recomendado):** crie um monitor gratuito em um serviço de uptime (por exemplo UptimeRobot): tipo HTTP(s), URL `https://minhalineup.com/api/v1/health`, intervalo de 5 min, alerta por e-mail, e (se disponível) palavra-chave `"ok":true`.
4. **Alertas do Cloudflare:** no painel, *Notifications* permite avisos por e-mail para o Worker/conta (confira as opções disponíveis no seu plano). Os logs ficam no painel por alguns dias.

### Rotina (2 minutos por semana)
Uso e saúde dos últimos 7 dias:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "SELECT day, name, n FROM metrics WHERE day >= date('now','-7 day') ORDER BY day DESC, name"
```
Como ler:
- `server_error` **> 0** → investigar (logs `http_5xx` / `error`).
- `rate_limited` ou `ws_forbidden_origin` subindo de repente → alguém testando/abusando; veja os logs.
- `daily_rejected` alto → muitos nomes bloqueados ou drafts inválidos (veja `docs/OPERACAO.md` → moderação).
- `cup_created` / `auction_created` vs `game_done` (nos logs) → quantas partidas são concluídas.

Logs ao vivo (erros e abuso):
```bash
npx.cmd wrangler tail --format pretty --status error
```
```bash
npx.cmd wrangler tail --format pretty --search ws_rate_limited
```

Limpeza (guarde 90 dias):
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "DELETE FROM metrics WHERE day < date('now','-90 day')"
```

---

## Fontes (auto-hospedadas)

Rajdhani (500/600/700) e JetBrains Mono (variável 500–700) ficam em `site/fonts/` (8 arquivos `woff2`, ~128 KB no total, só os subconjuntos `latin` e `latin-ext`), declaradas em `site/css/fonts.css`. Licença: SIL OFL 1.1 (`site/fonts/LICENSES.txt`, distribuída junto). O site **não faz nenhuma requisição a terceiros** para fontes: o IP do visitante não vai ao Google, e o CSP (`style-src`/`font-src`) não libera mais `fonts.googleapis.com` nem `fonts.gstatic.com`. `test/static.test.js` impede que alguém reintroduza CSS/JS/fonte externos sem perceber.

Trocar ou acrescentar uma fonte: coloque o `woff2` em `site/fonts/`, declare o `@font-face` em `site/css/fonts.css` (com `font-display: swap`), atualize `LICENSES.txt` com a licença da nova fonte e rode `npm.cmd test`.

---

## Privacidade e retenção

A Política de Privacidade (`site/privacidade.html`) descreve exatamente o que o site faz; `test/privacy.test.js` falha se o texto e o código divergirem (chaves do navegador, prazos, anúncios, fontes). **Mudou o que é coletado, guardado ou carregado? Atualize a política na mesma mudança.**

### Retenção automática
Um Cron Trigger diário (03:17 UTC, `wrangler.toml` → `[triggers]`) executa `worker/retention.js`:
- ranking do dia: apagado após **90 dias**; hash do IP: zerado a partir do dia seguinte;
- contadores agregados (`metrics`): 90 dias; limites de abuso: contador temporário de ~1 minuto na Cloudflare (a tabela `rate_limits` não é mais usada);
- salas de campeonato: somem sozinhas após 1 h sem atividade (alarme do Durable Object).

Conferir que o job está rodando (aparece como `purge_done` nos logs, e o resultado fica visível nos dados):
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "SELECT COUNT(*) AS entradas, MIN(day) AS mais_antiga FROM daily_entries"
```
A `mais_antiga` nunca deve ter mais de ~90 dias.

### Pedido de titular (acesso / remoção) — prazo: 15 dias
1. Peça o **nome do time e o dia**. Localize:
```bash
npx.cmd wrangler d1 execute minhalineup --remote --command "SELECT day, player_id, team_name, created_at FROM daily_entries WHERE team_name = 'NOME EXATO' ORDER BY day DESC"
```
2. **Acesso:** devolva ao titular o que existe (nome do time, dia, elenco e resultado; não há outros dados).
3. **Remoção:** apague pelo `player_id` e pelo dia (como em “Remover uma entrada ofensiva”).
4. Salas ativas não têm registro persistente: somem em 1 hora.
5. Responda por e-mail confirmando a ação e anote a data (não guarde o conteúdo do pedido além do necessário).

Pendências para revisão jurídica: ver `docs/PRIVACIDADE-CHECKLIST.md`.

## Apoio (Pix)

A página `/apoie.html` monta o QR e o "copia e cola" no navegador a partir de `site/js/apoio-config.js` (`pixKey`, `nome`, `cidade`, `plataforma`). É um **Pix estático**: sem valor e sem identificador, vale para sempre e não precisa de API nem de conta em serviço de terceiros. Quem paga vê no app do banco o nome do titular da conta (o `nome` do arquivo só vai dentro do código).

- **Desligar:** deixe `pixKey` vazio. A página passa a dizer que o apoio não está disponível.
- **Trocar a chave:** use só chave **aleatória** (o repositório é público; nada de CPF, e-mail ou telefone). Depois rode `node --test`: `test/pix.test.js` falha em "o do PIX da configuração não mudou sem querer". Confira o QR novo com um leitor de QR (ou pague R$ 0,01 para si mesmo, se o banco permitir), e atualize `GOLDEN` com o hash que o teste mostrar.
- **Plataforma (Ko-fi etc.):** preencha `plataforma` com um endereço `https://`; qualquer outro valor é ignorado. Atualize a política de privacidade se passar a usar uma.
- **Fiscal:** o recebimento de doações tem regras de declaração (IR e ITCMD estadual). Confirme o enquadramento com um contador.

## Custo e cota (plano gratuito da Cloudflare)

Limites que importam (confira os valores atuais em developers.cloudflare.com): Worker 100 mil requisições/dia (os arquivos estáticos não contam; só `/api/*`); D1 100 mil linhas escritas/dia e 5 milhões lidas/dia (desde 01/09/2026 as consultas **falham** acima disso); Durable Object 100 mil requisições/dia, 100 mil linhas escritas/dia e 13 mil GB-s/dia. Onde o projeto gasta:

- **D1, escritas:** o envio do Desafio semanal grava **1 linha** (a entrada, conferida e gravada numa instrução só). Os contadores (`cup_created`, `auction_created`, `daily_*`, `rate_limited`, `server_error`...) são **somados na memória e gravados em lote** a cada ~20 s por isolate (`FLUSH_MS` em `worker/metrics.js`): uma enxurrada de 1000 requisições recusadas vira **1** escrita com n = 1000, não 1000. Por isso os contadores são aproximados (um isolate que morre antes de gravar perde, no máximo, 20 s de contagem). Os limites de salas **não** gravam no D1 (Rate Limiting binding: 3 salas/min, 20 consultas/min e **30 conexões WebSocket/min** por rede, contagem aproximada por local). Conectar a uma sala não conta métrica (o log `player_joined` basta).
- **D1, leituras:** `/daily`, o ranking e o `/health` ficam no **cache de borda** da Cloudflare (Cache API) pelo tempo do próprio `Cache-Control` (60 s, 30 s e 30 s): o banco é lido uma vez por janela e por ponto de presença, e não uma vez por visita. A posição no ranking informada no envio é limitada a **#100** (`RANK_CAP` em `worker/rank.js`; o SQL usa o índice `idx_daily_rank` e para de ler no teto): o custo de leitura por envio nunca passa de ~100 linhas, mesmo com milhares de participantes no dia. Acima disso a resposta traz `rank_capped: true` e a tela diz "além do #100".
- **Durable Object:** 1 gravação por mensagem (o jogo e o fim da sala vão no mesmo registro) e o alarme só é regravado quando muda. Quem reconecta só renova o prazo em memória.
- **Worker:** o cache de borda **não** reduz a cota de requisições (o Worker roda a cada chamada de `/api/*`); reduz só as leituras do D1. Abrir a home faz 2 chamadas (`/daily`, com cache de até 60 s sem atravessar a meia-noite, e o ranking, com 30 s). Voltar à home não repete o pedido do ranking dentro de 30 s, a não ser logo depois de enviar o desafio.
- A tabela `rate_limits` ficou sem uso. Quando quiser, apague-a: `wrangler d1 execute minhalineup --remote --command "DROP TABLE IF EXISTS rate_limits"` (e tire o passo dela de `worker/retention.js`).

## Desafio semanal: login com Google e prêmio do top 3

**Configurar o login (uma vez).** No Google Cloud Console (APIs e serviços → Credenciais) crie um **ID do cliente OAuth** do tipo *Aplicativo da Web* e cadastre em **Origens JavaScript autorizadas**: `https://minhalineup.com` (e `http://localhost:8787` se quiser testar com `wrangler dev`). Não é preciso URI de redirecionamento nem segredo do cliente: o site só usa o botão de login e o servidor só confere o ID token. A tela de consentimento pede só os escopos básicos (`openid`, `email`, `profile`).
O Client ID **não é segredo** (vai para o navegador): fica em `wrangler.toml` → `[vars] GOOGLE_CLIENT_ID`. Sem ele, o desafio continua visível, mas o cartão avisa que o login não está disponível e a API responde 503 nos envios.

**Tabela nova (uma vez):** `npx wrangler d1 execute minhalineup --remote --file=worker/schema.sql` (só cria `premios`; o resto já existe, tudo é `IF NOT EXISTS`).

**Ver os ganhadores de uma semana** (depois que eles tocam em “Resgatar prêmio”; troque a data pela segunda-feira da semana):
```
npx wrangler d1 execute minhalineup --remote --command "SELECT week, pos, email, claimed_at FROM premios WHERE week = '2026-11-30' ORDER BY pos"
```
Os e-mails são apagados sozinhos depois de **60 dias** (`PRIZE_RETENTION_DAYS` em `worker/retention.js`). Para ver o pódio mesmo antes do resgate: `/ranking` mostra o “Pódio da semana passada”.

## Girar o segredo do Desafio (`DAILY_SECRET`)

A seed do Desafio de cada semana é um HMAC da semana com esse segredo, e o código de cada conta Google no ranking também depende dele. Girar o segredo (a cada alguns meses, ou se houver suspeita de vazamento) muda a seed da semana **atual** na hora (e quem já jogou nesta semana poderia jogar de novo: gire logo depois da virada de segunda): quem estava no meio de um draft vê "o desafio foi renovado" ao enviar e joga de novo. As entradas já gravadas no ranking não são afetadas. Também muda o hash de IP da semana e a chave do limitador de salas (o limite de 10 envios por rede na semana recomeça uma vez).

1. Gere um valor aleatório (32 bytes) e **não o cole em chat, issue ou commit**.
2. `npx wrangler secret put DAILY_SECRET` e cole o valor quando o programa pedir.
3. Confira `GET /api/v1/daily`: a `seed` muda. Faça isso de preferência fora do horário de pico.
