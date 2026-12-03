-- Cloudflare D1. Aplicar com: wrangler d1 execute minhalineup --file=worker/schema.sql
-- Não guarda IP (só hash com sal da semana). Do login com Google, só um código embaralhado (HMAC do número da conta).
-- Único dado pessoal: o e-mail de quem ficou no TOP 3 e pediu o prêmio (tabela premios, apagada após PRIZE_RETENTION_DAYS).
CREATE TABLE IF NOT EXISTS daily_entries (
  day         TEXT    NOT NULL,            -- a SEMANA: data da segunda-feira, YYYY-MM-DD (America/Sao_Paulo)
  player_id   TEXT    NOT NULL,            -- HMAC(segredo, conta Google) em hex; entradas antigas: UUID do navegador
  team_name   TEXT    NOT NULL,
  style       TEXT    NOT NULL,
  forca       INTEGER NOT NULL,
  wins        INTEGER NOT NULL,
  losses      INTEGER NOT NULL,
  tier        INTEGER NOT NULL,            -- 4 perfeito · 3 campeão · 2 playoffs · 1 suíço
  champion    INTEGER NOT NULL,
  perfeito    INTEGER NOT NULL,
  squad_json  TEXT    NOT NULL,
  ip_hash     TEXT    NOT NULL,
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (day, player_id)
);
CREATE INDEX IF NOT EXISTS idx_daily_rank ON daily_entries (day, tier DESC, wins DESC, forca ASC, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_daily_ip   ON daily_entries (day, ip_hash);

-- Fase 2: contador de rate limit (salas criadas por hora e rede). Linhas > 2 h são apagadas a cada uso.
CREATE TABLE IF NOT EXISTS rate_limits (
  key        TEXT    PRIMARY KEY,
  n          INTEGER NOT NULL,
  created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_created ON rate_limits (created_at);

-- Fase "monitoramento": contadores diários (sem dados pessoais). Ver docs/OPERACAO.md.
CREATE TABLE IF NOT EXISTS metrics (
  day  TEXT    NOT NULL,
  name TEXT    NOT NULL,
  n    INTEGER NOT NULL,
  PRIMARY KEY (day, name)
);

-- Desafio semanal: contato do TOP 3 que pediu o prêmio. Só quem está no pódio entra aqui; ninguém mais tem e-mail guardado.
CREATE TABLE IF NOT EXISTS premios (
  week       TEXT    NOT NULL,             -- segunda-feira da semana premiada
  pos        INTEGER NOT NULL,             -- 1, 2 ou 3
  player_id  TEXT    NOT NULL,
  email      TEXT    NOT NULL,             -- verificado pelo Google
  claimed_at TEXT    NOT NULL,
  PRIMARY KEY (week, player_id)
);
