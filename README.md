# Minha LineUp

Jogo de navegador: monte uma lineup de CS com jogadores históricos, escolha o estilo e dispute um Major (suíço + playoffs). Tem Desafio semanal com ranking (login com Google, uma tentativa por pessoa, prêmio para o top 3), campeonato e leilão multiplayer.

## Como o projeto é organizado

- `site/` — site estático em JavaScript puro (módulos ES, sem build). Cabeçalhos e CSP em `site/_headers`.
- `site/js/engine.js` — regras do jogo (puras e determinísticas; o servidor reaproveita o mesmo código).
- `worker/` — Cloudflare Worker: API do Desafio (D1) e salas multiplayer (Durable Objects `CupRoom` e `AuctionRoom`). Configuração em `wrangler.toml`.
- `test/` — testes unitários (`node:test`). `e2e/` — testes de navegador (Playwright, celular 375 px primeiro).
- `tools/load/` — scripts de carga e medição (só contra `wrangler dev --local`).
- `docs/` — [API](docs/API.md), [Multiplayer](docs/MULTIPLAYER.md), [Operação](docs/OPERACAO.md), [Privacidade (checklist)](docs/PRIVACIDADE-CHECKLIST.md), [UX](docs/UX-AUDIT.md), [Segurança](docs/SECURITY-AUDIT.md).

## Desenvolvimento

Precisa de Node **22.15 ou mais novo** (os testes dos Durable Objects usam `module.registerHooks`).

```
npm ci
npm run check        # ESLint + tipos (tsc, sem build) + testes unitários com cobertura mínima em worker/
npm test             # só os testes unitários
npm run test:e2e     # testes de navegador (Playwright); PW_CHANNEL=msedge usa o Edge instalado
npm run lint         # ESLint (eslint.config.js)
npm run typecheck    # TypeScript em modo checkJs nos módulos puros (tsconfig.json); não gera arquivos
```

Regras de trabalho: teste primeiro (vermelho), depois a mudança; telas conferidas em 375 e 1280 px; mudança no multiplayer também vai a duas abas contra `npx wrangler dev --local`. Deploy é manual (`npx wrangler deploy`) e só leva o que está no `main` local.
