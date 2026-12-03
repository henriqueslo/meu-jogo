/* DESTINO: test/d1store-sqlite.test.js
 * d1store.js hoje só é testado por um D1 falso que confere o TEXTO do SQL (retention.test.js). Aqui o SQL roda de verdade,
 * num SQLite em memória (node:sqlite, o mesmo motor do D1) com o worker/schema.sql real, e o resultado é comparado
 * com o memoryStore usado nos outros testes: se os dois divergirem, o ranking de produção não é o que os testes dizem.
 * Pega: coluna renomeada no schema mas não no COLS, ORDER BY diferente do ORDER JS, rankOf com empates, purge errado,
 * UPSERT de métricas, índice único (day, player_id). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { d1Store } from "../worker/d1store.js";
import { memoryStore, ORDER, RANK_CAP } from "../worker/handler.js";
import { runPurge } from "../worker/retention.js";

const SCHEMA = readFileSync(new URL("../worker/schema.sql", import.meta.url), "utf8");

/* Adaptador mínimo com a forma do D1: prepare().bind().first()/run()/all() e batch(). */
function fakeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(SCHEMA);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    async first() { return sqlite.prepare(sql).get(...args) ?? null; },
    async all() { return { results: sqlite.prepare(sql).all(...args) }; },
    async run() { const r = sqlite.prepare(sql).run(...args); return { meta: { changes: Number(r.changes) } }; },
  });
  return {
    sqlite,
    prepare: (sql) => stmt(sql),
    batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; },
  };
}

let seq = 0;
const entry = (over = {}) => ({
  day: "2026-11-26", player_id: `p${++seq}`, team_name: `T${seq}`, style: "aim", forca: 80, wins: 2, losses: 1, tier: 2,
  champion: 0, perfeito: 0, squad_json: "{}", ip_hash: "h1", created_at: `2026-11-26T12:00:00.${String(seq).padStart(3, "0")}Z`,
  fase: 2, saldo: 0, mapas_perdidos: 0, ...over,
});

test("insert + hasEntry + countByIp: chave (dia, jogador) e contagem por rede, por dia", async () => {
  const db = fakeD1(), s = d1Store(db);
  const e = entry({ ip_hash: "A" });
  await s.insertEntry(e); await s.insertEntry(entry({ ip_hash: "A" })); await s.insertEntry(entry({ ip_hash: "B" })); await s.insertEntry(entry({ ip_hash: "A", day: "2026-11-25" }));
  assert.equal(await s.countByIp("2026-11-26", "A"), 2);
  assert.equal(await s.countByIp("2026-11-26", "ZZ"), 0);
  assert.equal(await s.hasEntry("2026-11-26", e.player_id), true);
  assert.equal(await s.hasEntry("2026-11-25", e.player_id), false, "o mesmo jogador pode jogar em outro dia");
  await assert.rejects(s.insertEntry(e), /UNIQUE|constraint/i, "duplicata é barrada pelo banco (corrida entre duas requisições)");
});

test("ranking: leaderboard e rankOf do SQL batem com a ordem do JS (tier, vitórias, MENOR força, quem enviou antes), inclusive com empates", async () => {
  const db = fakeD1(), s = d1Store(db), mem = memoryStore();
  const combos = [];
  for (const tier of [1, 2, 3, 4]) for (const wins of [0, 2, 3]) for (const forca of [70, 70, 90]) combos.push({ tier, wins, forca });
  // 36 linhas, muitas idênticas em tudo menos created_at; embaralhadas de forma determinística
  const rows = combos.flatMap((c) => [entry({ ...c, losses: 3 - c.wins }), entry({ ...c, losses: 3 - c.wins, created_at: `2026-11-26T11:00:00.${String(++seq).padStart(3, "0")}Z` })])
    .sort((a, b) => ((a.player_id.length * 7919 + a.player_id.charCodeAt(1) * 31) % 13) - ((b.player_id.length * 7919 + b.player_id.charCodeAt(1) * 31) % 13));
  for (const r of rows) { await s.insertEntry(r); await mem.insertEntry({ ...r }); }
  const sql = await s.leaderboard("2026-11-26", 100), js = await mem.leaderboard("2026-11-26", 100);
  assert.deepEqual(sql.map((r) => r.player_id), js.map((r) => r.player_id));
  for (const r of js.slice(0, 80)) assert.equal(await s.rankOf(r.day, r), js.indexOf(r) + 1, `rankOf de ${r.player_id}`);
  assert.deepEqual([...js].sort(ORDER).map((r) => r.player_id), js.map((r) => r.player_id));
});

test("empate exato (mesmo tier, vitórias, força e instante): rankOf devolve a MESMA posição para os dois (caracterização; o leaderboard os lista em sequência)", async () => {
  const db = fakeD1(), s = d1Store(db);
  const a = entry({ created_at: "2026-11-26T12:00:00.000Z" }), b = entry({ created_at: "2026-11-26T12:00:00.000Z" });
  await s.insertEntry(a); await s.insertEntry(b);
  assert.equal(await s.rankOf(a.day, a), 1); assert.equal(await s.rankOf(b.day, b), 1);
});

test("leaderboard: respeita o limite, o dia, e devolve [] num dia vazio; rankOf num dia vazio é 1", async () => {
  const db = fakeD1(), s = d1Store(db);
  for (let i = 0; i < 5; i++) await s.insertEntry(entry());
  assert.equal((await s.leaderboard("2026-11-26", 3)).length, 3);
  assert.deepEqual(await s.leaderboard("2030-01-01", 10), []);
  assert.equal(await s.rankOf("2030-01-01", entry({ day: "2030-01-01" })), 1);
});

test("count: UPSERT atômico soma por (dia, nome) e separa dias e nomes", async () => {
  const db = fakeD1(), s = d1Store(db);
  await Promise.all([s.count("2026-11-26", "cup_created"), s.count("2026-11-26", "cup_created"), s.count("2026-11-26", "daily_entry"), s.count("2026-11-27", "cup_created")]);
  const got = Object.fromEntries(db.sqlite.prepare("SELECT day||'|'||name AS k, n FROM metrics").all().map((r) => [r.k, r.n]));
  assert.deepEqual(got, { "2026-11-26|cup_created": 2, "2026-11-26|daily_entry": 1, "2026-11-27|cup_created": 1 });
});

test("purge de verdade: apaga ranking > 90 dias, zera ip_hash de semanas anteriores, apaga métricas e rate_limits antigos; resto intacto", async () => {
  const NOW = new Date("2026-11-26T15:00:00Z"), db = fakeD1(), s = d1Store(db);
  await s.insertEntry(entry({ day: "2026-08-27" })); await s.insertEntry(entry({ day: "2026-08-28", ip_hash: "velho" }));
  await s.insertEntry(entry({ day: "2026-11-16", ip_hash: "semana-passada" })); await s.insertEntry(entry({ day: "2026-11-23", ip_hash: "esta-semana" }));
  await s.count("2026-08-27", "x"); await s.count("2026-08-28", "x");
  const ins = db.sqlite.prepare("INSERT INTO rate_limits (key, n, created_at) VALUES (?, 1, ?)");
  ins.run("velha", "2026-11-26T12:59:59.000Z"); ins.run("nova", "2026-11-26T13:00:01.000Z");     // corte: agora - 2 h = 13:00:00Z
  await s.markStart("2026-11-16", "a", "2026-11-17T10:00:00Z"); await s.markStart("2026-11-23", "b", "2026-11-24T10:00:00Z");
  const r = await runPurge(s, NOW);
  assert.deepEqual(db.sqlite.prepare("SELECT week FROM weekly_starts").all().map((x) => x.week), ["2026-11-23"], "tentativa de semana fechada some");
  assert.deepEqual(r, { entries_deleted: 1, ip_hashes_cleared: 2, metrics_deleted: 1, rate_limits_deleted: 1, starts_deleted: 1 });
  const rows = db.sqlite.prepare("SELECT day, ip_hash FROM daily_entries ORDER BY day").all().map((x) => ({ ...x }));
  assert.deepEqual(rows, [{ day: "2026-08-28", ip_hash: "" }, { day: "2026-11-16", ip_hash: "" }, { day: "2026-11-23", ip_hash: "esta-semana" }]);
  assert.deepEqual(db.sqlite.prepare("SELECT key FROM rate_limits").all().map((x) => x.key), ["nova"]);
  assert.deepEqual(await runPurge(s, NOW), { entries_deleted: 0, ip_hashes_cleared: 0, metrics_deleted: 0, rate_limits_deleted: 0, starts_deleted: 0 }, "idempotente");
});

test("o purge no SQLite e o do memoryStore dão as mesmas contagens para o mesmo cenário", async () => {
  const NOW = new Date("2026-11-26T15:00:00Z"), db = fakeD1(), a = d1Store(db), b = memoryStore();
  for (const day of ["2026-05-01", "2026-08-27", "2026-08-28", "2026-11-16", "2026-11-23"]) { const e = entry({ day }); await a.insertEntry(e); await b.insertEntry({ ...e }); }
  for (const day of ["2026-05-01", "2026-11-01"]) { await a.count(day, "n"); await b.count(day, "n"); }
  const ra = await runPurge(a, NOW), rb = await runPurge(b, NOW);
  assert.deepEqual(ra, rb);
});

test("ping: true com o banco de pé; o schema tem as colunas que o COLS do d1store espera", async () => {
  const db = fakeD1(), s = d1Store(db);
  assert.equal(await s.ping(), true);
  const cols = db.sqlite.prepare("PRAGMA table_info(daily_entries)").all().map((c) => c.name).sort();
  assert.deepEqual(cols, Object.keys(entry()).sort());
});

test("nome de time com aspas e SQL é gravado como dado (parametrizado), sem efeito colateral", async () => {
  const db = fakeD1(), s = d1Store(db);
  const e = entry({ team_name: "x'); DROP TABLE daily_entries;--" });
  await s.insertEntry(e);
  assert.equal((await s.leaderboard(e.day, 5))[0].team_name, e.team_name);
  assert.equal(await s.ping(), true);
});

/* ------------------------------ pacote "Desafio seguro": limite por rede e duplicata no próprio SQL (F-06) ------------------------------ */
test("insertEntryLimited: grava até o limite por rede e recusa o resto dentro do SQL (sem ler antes)", async () => {
  const db = fakeD1(), s = d1Store(db);
  const r = []; for (let i = 0; i < 7; i++) r.push(await s.insertEntryLimited(entry({ ip_hash: "A" }), 5));
  assert.deepEqual(r, ["ok", "ok", "ok", "ok", "ok", "limit", "limit"]);
  assert.equal(await s.countByIp("2026-11-26", "A"), 5);
  assert.equal(await s.insertEntryLimited(entry({ ip_hash: "B" }), 5), "ok", "outra rede não é afetada");
  assert.equal(await s.insertEntryLimited(entry({ ip_hash: "A", day: "2026-11-27" }), 5), "ok", "o limite é por dia");
});

test("insertEntryLimited: 20 envios ao mesmo tempo da mesma rede ainda param em 5", async () => {
  const db = fakeD1(), s = d1Store(db);
  const r = await Promise.all(Array.from({ length: 20 }, () => s.insertEntryLimited(entry({ ip_hash: "A" }), 5)));
  assert.equal(r.filter((x) => x === "ok").length, 5); assert.equal(r.filter((x) => x === "limit").length, 15);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM daily_entries").get().n, 5);
});

test("insertEntryLimited: o mesmo jogador no mesmo dia vira 'duplicate' (não lança) e não grava de novo", async () => {
  const db = fakeD1(), s = d1Store(db), e = entry();
  assert.equal(await s.insertEntryLimited(e, 5), "ok");
  assert.equal(await s.insertEntryLimited({ ...e, ip_hash: "outra" }, 5), "duplicate");
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM daily_entries").get().n, 1);
  assert.equal(await s.insertEntryLimited({ ...e, day: "2026-11-27" }, 5), "ok", "em outro dia pode");
});

test("insertEntryLimited: erro que não é duplicata (campo obrigatório vazio) continua lançando", async () => {
  const db = fakeD1(), s = d1Store(db);
  await assert.rejects(s.insertEntryLimited(entry({ team_name: null }), 5), /constraint|NOT NULL/i);
});

test("insertEntryLimited: o memoryStore dos testes se comporta igual ao SQL (limite, duplicata, outro dia)", async () => {
  const db = fakeD1(), sql = d1Store(db), mem = memoryStore();
  const e1 = entry({ ip_hash: "A" });
  const lote = [e1, { ...e1, ip_hash: "Z" }, ...Array.from({ length: 6 }, () => entry({ ip_hash: "A" })), entry({ ip_hash: "A", day: "2026-11-27" }), entry({ ip_hash: "B" })];
  for (const e of lote) assert.equal(await mem.insertEntryLimited({ ...e }, 5), await sql.insertEntryLimited({ ...e }, 5), e.player_id);
});

/* ------------------------------ pacote "custo": rankOf barato (índice + teto) ------------------------------ */
test("rankOf: bate com o memoryStore para qualquer posição até o teto, inclusive com empates", async () => {
  const db = fakeD1(), sql = d1Store(db), mem = memoryStore();
  const rows = [];
  for (const tier of [1, 2, 3]) for (const wins of [0, 1, 3]) for (const forca of [60, 60, 80]) for (let k = 0; k < 2; k++) rows.push(entry({ tier, wins, forca, losses: 3 - wins }));
  for (const r of rows) { await sql.insertEntry(r); await mem.insertEntry(r); }          // o memoryStore acha a linha pela identidade: o mesmo objeto nos dois
  for (const r of rows) assert.equal(await sql.rankOf("2026-11-26", r), await mem.rankOf("2026-11-26", r), r.player_id);
});

test("rankOf: nunca passa do teto (RANK_CAP + 1)", async () => {
  const db = fakeD1(), sql = d1Store(db), mem = memoryStore();
  for (let i = 0; i < RANK_CAP + 40; i++) { const e = entry({ tier: 3, wins: 3, forca: 50 + (i % 30) }); await sql.insertEntry(e); await mem.insertEntry(e); }
  const ultimo = entry({ tier: 1, wins: 0, forca: 99 });
  await sql.insertEntry(ultimo); await mem.insertEntry(ultimo);
  assert.equal(await sql.rankOf("2026-11-26", ultimo), RANK_CAP + 1);
  assert.equal(await mem.rankOf("2026-11-26", ultimo), RANK_CAP + 1);
  const primeiro = entry({ tier: 4, wins: 3, forca: 40 });
  await sql.insertEntry(primeiro); assert.equal(await sql.rankOf("2026-11-26", primeiro), 1);
});

test("rankOf: cada parte da contagem usa o índice idx_daily_rank2 (sem varrer o dia inteiro)", () => {
  const db = fakeD1(), eq = "fase = 2 AND wins = 3 AND losses = 1 AND mapas_perdidos = 2 AND saldo = 5";
  for (const cond of ["fase > 2", "fase = 2 AND wins > 3", "fase = 2 AND wins = 3 AND losses < 1", "fase = 2 AND wins = 3 AND losses = 1 AND mapas_perdidos < 2",
    "fase = 2 AND wins = 3 AND losses = 1 AND mapas_perdidos = 2 AND saldo > 5", eq + " AND forca < 70", eq + " AND forca = 70 AND created_at < '2026'"]) {
    const plano = db.sqlite.prepare("EXPLAIN QUERY PLAN SELECT 1 FROM daily_entries WHERE day = '2026-11-26' AND " + cond).all().map((r) => r.detail).join(" | ");
    assert.match(plano, /idx_daily_rank2/, cond + " -> " + plano);
  }
});

test("semanal: entryOf acha a participação da conta, igual no SQLite e no memoryStore", async () => {
  const db = fakeD1(), a = d1Store(db), b = memoryStore();
  const e = entry({ day: "2026-11-30", player_id: "conta1" });
  await a.insertEntry(e); await b.insertEntry({ ...e });
  for (const s of [a, b]) {
    assert.equal((await s.entryOf("2026-11-30", "conta1")).team_name, e.team_name);
    assert.equal(await s.entryOf("2026-11-30", "outra"), null);
    assert.equal(await s.entryOf("2026-11-23", "conta1"), null);
  }
});

/* ------------------------------ ranking do desafio difícil (dez/2026) ------------------------------ */
test("ranking novo: SQL e JS concordam em TODOS os critérios (fase, campanha, mapas perdidos, saldo, força, horário)", async () => {
  const db = fakeD1(), s = d1Store(db), mem = memoryStore();
  const rows = [];
  for (const [fase, wins, losses] of [[6, 3, 0], [5, 3, 1], [5, 3, 0], [4, 3, 2], [2, 3, 0], [1, 2, 3], [1, 0, 3]])
    for (const mapas_perdidos of [0, 2]) for (const saldo of [-4, 12]) for (const forca of [80, 80, 88]) rows.push(entry({ fase, wins, losses, mapas_perdidos, saldo, forca }));
  rows.sort((a, b) => (a.player_id.charCodeAt(1) * 37 + a.player_id.length) % 11 - (b.player_id.charCodeAt(1) * 37 + b.player_id.length) % 11);
  for (const r of rows) { await s.insertEntry(r); await mem.insertEntry(r); }
  const sql = await s.leaderboard("2026-11-26", 200), js = await mem.leaderboard("2026-11-26", 200);
  assert.deepEqual(sql.map((r) => r.player_id), js.map((r) => r.player_id));
  for (const r of js.slice(0, 100)) assert.equal(await s.rankOf(r.day, r), await mem.rankOf(r.day, r), r.player_id);
  const topo = js[0];
  assert.deepEqual([topo.fase, topo.wins, topo.losses, topo.mapas_perdidos, topo.saldo, topo.forca], [6, 3, 0, 0, 12, 80], "perfeito, sem mapa perdido, maior saldo e lineup mais fraca");
  const campeoes = js.filter((r) => r.fase === 5);
  assert.ok(campeoes.findIndex((r) => r.losses === 1) > campeoes.findLastIndex((r) => r.losses === 0), "campeão 3-0 antes do campeão 3-1");
  const suico = js.filter((r) => r.fase === 1);
  assert.ok(suico.findIndex((r) => r.wins === 0) > suico.findLastIndex((r) => r.wins === 2), "eliminado 2-3 antes do 0-3");
});

test("migração 0002: banco antigo ganha as colunas, a fase sai da categoria antiga e o índice novo substitui o velho", () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE daily_entries (day TEXT NOT NULL, player_id TEXT NOT NULL, team_name TEXT NOT NULL, style TEXT NOT NULL, forca INTEGER NOT NULL,
    wins INTEGER NOT NULL, losses INTEGER NOT NULL, tier INTEGER NOT NULL, champion INTEGER NOT NULL, perfeito INTEGER NOT NULL, squad_json TEXT NOT NULL,
    ip_hash TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (day, player_id));
    CREATE INDEX idx_daily_rank ON daily_entries (day, tier DESC, wins DESC, forca ASC, created_at ASC);`);
  const ins = sqlite.prepare("INSERT INTO daily_entries VALUES ('2026-11-30', ?, 'T', 'rush', 80, 3, 0, ?, 0, 0, '{}', '', '2026-12-01')");
  for (const [p, tier] of [["a", 4], ["b", 3], ["c", 2], ["d", 1]]) ins.run(p, tier);
  sqlite.exec(readFileSync(new URL("../worker/migrations/0002-ranking-semanal.sql", import.meta.url), "utf8"));
  assert.deepEqual(sqlite.prepare("SELECT player_id, fase, saldo, mapas_perdidos FROM daily_entries ORDER BY player_id").all().map((r) => ({ ...r })),
    [{ player_id: "a", fase: 6, saldo: 0, mapas_perdidos: 0 }, { player_id: "b", fase: 5, saldo: 0, mapas_perdidos: 0 }, { player_id: "c", fase: 2, saldo: 0, mapas_perdidos: 0 }, { player_id: "d", fase: 1, saldo: 0, mapas_perdidos: 0 }]);
  const idx = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'daily_entries'").all().map((r) => r.name);
  assert.ok(idx.includes("idx_daily_rank2") && !idx.includes("idx_daily_rank"), idx.join(","));
  sqlite.exec(SCHEMA);                                                                   // depois da migração, o schema.sql roda sem erro
});
