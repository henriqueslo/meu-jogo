-- Cloudflare D1. Aplicar com: wrangler d1 execute minhalineup --file=worker/schema.sql
-- Não guarda IP (só hash com sal da semana). Do login com Google, só um código embaralhado (HMAC do número da conta).
-- Nenhum nome, foto ou e-mail é guardado.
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
  fase        INTEGER NOT NULL DEFAULT 0,  -- 6 perfeito · 5 campeão · 4 vice · 3 semifinal · 2 quartas · 1 suíço
  saldo       INTEGER NOT NULL DEFAULT 0,  -- rounds ganhos - perdidos no Major inteiro
  mapas_perdidos INTEGER NOT NULL DEFAULT 0, -- mapas perdidos nos playoffs
  PRIMARY KEY (day, player_id)
);
-- Banco que já existia antes destas 3 colunas: rodar UMA vez worker/migrations/0002-ranking-semanal.sql.
CREATE INDEX IF NOT EXISTS idx_daily_rank2 ON daily_entries (day, fase DESC, wins DESC, losses ASC, mapas_perdidos ASC, saldo DESC, forca ASC, created_at ASC);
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

-- Desafio semanal: a tentativa da conta é registrada quando ela COMEÇA o desafio (começou, vale; não dá para recomeçar).
-- Só a semana e o código embaralhado da conta; apagada quando a semana vira (worker/retention.js).
CREATE TABLE IF NOT EXISTS weekly_starts (
  week       TEXT NOT NULL,                -- segunda-feira da semana
  player_id  TEXT NOT NULL,                -- HMAC(segredo, conta Google), o mesmo de daily_entries
  started_at TEXT NOT NULL,
  PRIMARY KEY (week, player_id)
);
