/* Retenção de dados (job diário via Cron Trigger). A Política de Privacidade promete estes prazos;
 * test/privacy.test.js confere que o texto e estas constantes não divergem.
 *
 *   - ranking semanal (daily_entries): apagado após RETENTION_DAYS dias;
 *   - hash do IP (ip_hash): só serve para limitar abuso NA MESMA SEMANA; é zerado quando a semana vira;
 *   - e-mail do pódio (premios): só do top 3 que pediu o prêmio; apagado após PRIZE_RETENTION_DAYS dias;
 *   - contadores (metrics): agregados e sem dados pessoais; apagados após METRICS_RETENTION_DAYS dias;
 *   - rate_limits: janelas de 1 h; apagadas após 2 h;
 *   - salas (campeonato e leilão): somem sozinhas após 1 h sem atividade (alarm do Durable Object). */
import { dayOf, weekOf } from "./handler.js";
import { log } from "./log.js";

export const RETENTION_DAYS = 90;
export const METRICS_RETENTION_DAYS = 90;
export const RATE_LIMIT_RETENTION_HOURS = 2;
export const PRIZE_RETENTION_DAYS = 60;

const DAY_MS = 86_400_000;
/* Dia (YYYY-MM-DD, fuso de São Paulo) de `days` dias antes de `now`. */
export const cutoffDay = (now, days) => dayOf(new Date(now.getTime() - days * DAY_MS));

export async function runPurge(store, now = new Date()) {
  const res = await store.purge({
    today: weekOf(now),                                                    // ip_hash de semanas que já fecharam é zerado
    entriesBefore: cutoffDay(now, RETENTION_DAYS),
    metricsBefore: cutoffDay(now, METRICS_RETENTION_DAYS),
    prizesBefore: cutoffDay(now, PRIZE_RETENTION_DAYS),
    rateLimitsBefore: new Date(now.getTime() - RATE_LIMIT_RETENTION_HOURS * 3_600_000).toISOString(),
  });
  log("purge_done", res);
  return res;
}
