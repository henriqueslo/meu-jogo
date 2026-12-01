# Scripts de carga e medição

Servem para entender gargalos e custo **antes** de mexer no código. Rodam **só contra `wrangler dev --local`** na sua máquina (Worker + D1 em SQLite local + Durable Objects reais do workerd). **Nunca aponte para `minhalineup.com`**: seria carga em produção (e gastaria a cota gratuita).

Os números absolutos dependem da sua máquina e do próprio gerador de carga; o que vale é **comparar antes e depois** de uma mudança, e o custo *relativo* de cada operação.

## Preparar (uma vez)

```powershell
cd tools\load
npm.cmd ci
```

Na pasta do repositório, suba o servidor local (o `.dev.vars` com um segredo falso **não pode ser commitado**; apague-o depois):

```powershell
"DAILY_SECRET=segredo-local-de-teste-0123456789" | Out-File -Encoding ascii .dev.vars
npx.cmd wrangler d1 execute minhalineup --local --file=worker/schema.sql
npx.cmd wrangler dev --local --port 8799
```

## Scripts (todos recebem a pasta do repositório; de `tools/load` ela é `..\..`)

| Script | O que mede |
|---|---|
| `bench-cpu.mjs <repo>` | CPU por operação do servidor (V8, sem rede): simulação do Desafio, mensagens de sala, estado do leilão. |
| `load-http.mjs <repo> [segundos]` | Carga HTTP (autocannon) em `/daily`, `/leaderboard`, criação de sala e envio do Desafio. |
| `load-ws.mjs <salas> <segundos>` | Salas de leilão (5 robôs cada) ao mesmo tempo: latência lance→estado, mensagens e bytes por segundo, quedas. |
| `load-cup.mjs <salas> <repo>` | Campeonatos de 8 jogadores (as mensagens mais pesadas). |
| `io-scenario.mjs <repo>` | Cenário curto e repetível para contar escritas no D1 e no storage do Durable Object. |
| `page-weight.mjs <repo> [pagina.html]` | Peso da página e cascata de dependências (gzip e brotli). |
| `page-timing.cjs <repo>` | Carregamento da home num Chromium com rede e CPU de celular simulados. |
| `api-por-visita.cjs <repo>` | Quantas chamadas `/api/*` uma visita gera (cada uma é uma invocação do Worker). |

## Cotas do plano gratuito (para ler os resultados)

Workers: 100 mil requisições/dia. D1: 100 mil linhas escritas/dia. Durable Objects: 100 mil requisições/dia (mensagens de WebSocket entram numa razão de 20:1). Detalhes e a tabela de custo por ação em `docs/OPERACAO.md`.
