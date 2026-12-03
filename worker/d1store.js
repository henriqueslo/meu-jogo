import { RANK_CAP } from "./rank.js";
/* Persistência em Cloudflare D1. Só consultas parametrizadas (bind) — nunca concatenar SQL. */
const COLS = "day, player_id, team_name, style, forca, wins, losses, tier, champion, perfeito, squad_json, ip_hash, created_at, fase, saldo, mapas_perdidos";
const UPSERT = "INSERT INTO metrics (day, name, n) VALUES (?1, ?2, ?3) ON CONFLICT(day, name) DO UPDATE SET n = n + ?3";
/* Mesma ordem do ORDER em handler.js (critérios explicados lá). */
const ORDER_SQL = "ORDER BY fase DESC, wins DESC, losses ASC, mapas_perdidos ASC, saldo DESC, forca ASC, created_at ASC";
const extras = (e) => [e.fase ?? 0, e.saldo ?? 0, e.mapas_perdidos ?? 0];

export function d1Store(db) {
  return {
    async countByIp(day, ipHash) {
      const r = await db.prepare("SELECT COUNT(*) AS n FROM daily_entries WHERE day = ?1 AND ip_hash = ?2").bind(day, ipHash).first();
      return r?.n ?? 0;
    },
    async hasEntry(day, playerId) {
      return !!(await db.prepare("SELECT 1 AS x FROM daily_entries WHERE day = ?1 AND player_id = ?2").bind(day, playerId).first());
    },
    async insertEntry(e) {
      await db.prepare(`INSERT INTO daily_entries (${COLS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)`)
        .bind(e.day, e.player_id, e.team_name, e.style, e.forca, e.wins, e.losses, e.tier, e.champion, e.perfeito, e.squad_json, e.ip_hash, e.created_at, ...extras(e)).run();
    },
    /* Confere o limite por rede E grava numa só instrução (o SQLite executa uma instrução por vez): duas requisições
     * simultâneas não passam juntas do limite. "ok" | "limit" | "duplicate" (mesmo jogador no mesmo dia: chave primária). */
    async insertEntryLimited(e, max) {
      try {
        const r = await db.prepare(
          `INSERT INTO daily_entries (${COLS}) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?15,?16,?17
           WHERE (SELECT COUNT(*) FROM daily_entries WHERE day = ?1 AND ip_hash = ?12) < ?14`)
          .bind(e.day, e.player_id, e.team_name, e.style, e.forca, e.wins, e.losses, e.tier, e.champion, e.perfeito, e.squad_json, e.ip_hash, e.created_at, max, ...extras(e)).run();
        return (r?.meta?.changes ?? 0) > 0 ? "ok" : "limit";
      } catch (err) {
        if (/UNIQUE constraint failed/i.test(String(err?.message ?? err))) return "duplicate";
        throw err;
      }
    },
    /* Posição = quantos estão à frente + 1. Cada pedaço da conta é uma faixa do índice idx_daily_rank (o OR único antigo só
     * usava o início do índice e lia todo mundo do mesmo tier), e o LIMIT para de ler em `cap`: o custo por envio fica
     * limitado (≤ cap linhas lidas) em vez de crescer com o número de participantes do dia. Devolve no máximo cap + 1. */
    async rankOf(day, e, cap = RANK_CAP) {
      const r = await db.prepare(
        `SELECT COUNT(*) AS n FROM (
           SELECT 1 FROM daily_entries WHERE day = ?1 AND fase > ?2
           UNION ALL SELECT 1 FROM daily_entries WHERE day = ?1 AND fase = ?2 AND wins > ?3
           UNION ALL SELECT 1 FROM daily_entries WHERE day = ?1 AND fase = ?2 AND wins = ?3 AND losses < ?4
           UNION ALL SELECT 1 FROM daily_entries WHERE day = ?1 AND fase = ?2 AND wins = ?3 AND losses = ?4 AND mapas_perdidos < ?5
           UNION ALL SELECT 1 FROM daily_entries WHERE day = ?1 AND fase = ?2 AND wins = ?3 AND losses = ?4 AND mapas_perdidos = ?5 AND saldo > ?6
           UNION ALL SELECT 1 FROM daily_entries WHERE day = ?1 AND fase = ?2 AND wins = ?3 AND losses = ?4 AND mapas_perdidos = ?5 AND saldo = ?6 AND forca < ?7
           UNION ALL SELECT 1 FROM daily_entries WHERE day = ?1 AND fase = ?2 AND wins = ?3 AND losses = ?4 AND mapas_perdidos = ?5 AND saldo = ?6 AND forca = ?7 AND created_at < ?8
           LIMIT ?9)`)
        .bind(day, e.fase ?? 0, e.wins, e.losses, e.mapas_perdidos ?? 0, e.saldo ?? 0, e.forca, e.created_at, cap).first();
      return (r?.n ?? 0) + 1;
    },
    /* Tentativa da semana: registrada quando a conta começa o desafio (chave primária = uma por conta por semana). */
    async hasStart(week, playerId) {
      return !!(await db.prepare("SELECT 1 AS x FROM weekly_starts WHERE week = ?1 AND player_id = ?2").bind(week, playerId).first());
    },
    async markStart(week, playerId, at) {
      try {
        await db.prepare("INSERT INTO weekly_starts (week, player_id, started_at) VALUES (?1, ?2, ?3)").bind(week, playerId, at).run();
        return "ok";
      } catch (err) {
        if (/UNIQUE constraint failed/i.test(String(err?.message ?? err))) return "duplicate";
        throw err;
      }
    },
    async entryOf(day, playerId) {
      return (await db.prepare(`SELECT ${COLS} FROM daily_entries WHERE day = ?1 AND player_id = ?2`).bind(day, playerId).first()) ?? null;
    },
    /* Contador diário de métricas (UPSERT atômico) somando `n`. */
    async count(day, name, n = 1) {
      await db.prepare(UPSERT).bind(day, name, n).run();
    },
    /* Vários contadores numa ida só ao banco (uma linha escrita por contador, não por evento). */
    async countMany(lista) {
      if (!lista.length) return;
      await db.batch(lista.map(([day, name, n]) => db.prepare(UPSERT).bind(day, name, n)));
    },
    /* Retenção (ver retention.js): tudo parametrizado; devolve quantas linhas cada passo afetou. */
    async purge({ today, entriesBefore, metricsBefore, rateLimitsBefore }) {
      const [e, ip, m, r, st] = await db.batch([
        db.prepare("DELETE FROM daily_entries WHERE day < ?1").bind(entriesBefore),
        db.prepare("UPDATE daily_entries SET ip_hash = '' WHERE day < ?1 AND ip_hash <> ''").bind(today),
        db.prepare("DELETE FROM metrics WHERE day < ?1").bind(metricsBefore),
        db.prepare("DELETE FROM rate_limits WHERE created_at < ?1").bind(rateLimitsBefore),
        db.prepare("DELETE FROM weekly_starts WHERE week < ?1").bind(today),
      ]);
      const n = (x) => x?.meta?.changes ?? 0;
      return { entries_deleted: n(e), ip_hashes_cleared: n(ip), metrics_deleted: n(m), rate_limits_deleted: n(r), starts_deleted: n(st) };
    },
    async ping() { return (await db.prepare("SELECT 1 AS ok").first())?.ok === 1; },
    async leaderboard(day, limit) {
      const { results } = await db.prepare(`SELECT ${COLS} FROM daily_entries WHERE day = ?1 ${ORDER_SQL} LIMIT ?2`).bind(day, limit).all();
      return results ?? [];
    },
  };
}
