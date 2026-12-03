-- Ranking do desafio semanal mais fino (dez/2026). Rodar UMA vez no banco que já existia:
--   npx wrangler d1 execute minhalineup --remote --file=worker/migrations/0002-ranking-semanal.sql
-- Rodar de novo falha no ALTER ("duplicate column"), sem estragar nada.
ALTER TABLE daily_entries ADD COLUMN fase INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_entries ADD COLUMN saldo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE daily_entries ADD COLUMN mapas_perdidos INTEGER NOT NULL DEFAULT 0;
-- Entradas antigas: a fase vem da categoria que já existia (quem foi aos playoffs fica como "quartas": a fase exata não foi guardada).
UPDATE daily_entries SET fase = CASE tier WHEN 4 THEN 6 WHEN 3 THEN 5 WHEN 2 THEN 2 ELSE 1 END WHERE fase = 0;
DROP INDEX IF EXISTS idx_daily_rank;
CREATE INDEX IF NOT EXISTS idx_daily_rank2 ON daily_entries (day, fase DESC, wins DESC, losses ASC, mapas_perdidos ASC, saldo DESC, forca ASC, created_at ASC);
