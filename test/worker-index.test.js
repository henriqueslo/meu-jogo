/* DESTINO: test/worker-index.test.js
 * worker/index.js (a cola entre rotas, D1, métricas e cron) não tem teste: cada peça é testada sozinha, mas ninguém prova que
 * estão ligadas. Pega: rota errada indo para os assets, métrica que atrasa/derruba a resposta, cron que não chama a retenção,
 * ordem das rotas (salas antes do /api/*). `cloudflare:workers` é resolvido por hook (room-do.js é reexportado pelo index). */
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers") return { url: "data:text/javascript,export class DurableObject {}", shortCircuit: true };
    return next(spec, ctx);
  },
});
const worker = (await import("../worker/index.js")).default;
const exported = await import("../worker/index.js");

const NOW = Date.parse("2026-11-26T15:00:00Z");
beforeEach(() => mock.timers.enable({ apis: ["Date"], now: NOW }));
afterEach(() => mock.timers.reset());

function fakeDb({ pingOk = true } = {}) {
  const calls = [];
  const stmt = (sql, args = []) => ({
    sql, args,
    bind: (...a) => stmt(sql, a),
    first: async () => { calls.push({ sql, args }); if (!pingOk) throw new Error("D1 fora"); return /SELECT 1 AS ok/.test(sql) ? { ok: 1 } : null; },
    run: async () => { calls.push({ sql, args }); return { meta: { changes: 0 } }; },
    all: async () => ({ results: [] }),
  });
  return { calls, prepare: (sql) => stmt(sql), batch: async (l) => { calls.push({ batch: l.length }); for (const x of l) calls.push({ sql: x.sql, args: x.args }); return l.map(() => ({ meta: { changes: 1 } })); } };
}
const ns = () => { const rooms = new Set(); return { rooms, idFromName: (n) => n, get: (id) => ({ fetch: async (url) => { if (typeof url === "string" && url.endsWith("/info")) return rooms.has(id) ? Response.json({ phase: "lobby" }) : new Response(null, { status: 404 }); if (typeof url === "string") { rooms.add(id); return new Response(null, { status: 201 }); } return new Response("ws", { status: 200 }); } }) }; };
const mkEnv = (over = {}) => ({
  DAILY_SECRET: "test-secret-0123456789", DB: fakeDb(), CUP: ns(), AUCTION: ns(), METRICS_FLUSH_MS: "0",   // sem a janela de 20 s nos testes
  ASSETS: { fetch: async (req) => new Response("asset:" + new URL(req.url).pathname, { status: 200 }) }, ...over,
});
const mkCtx = () => { const pend = []; return { pend, waitUntil: (p) => pend.push(p), settle: () => Promise.all(pend) }; };

test("exporta as duas classes de Durable Object que o wrangler.toml referencia", async () => {
  assert.equal(typeof exported.CupRoom, "function"); assert.equal(typeof exported.AuctionRoom, "function");
  const { readFileSync } = await import("node:fs");
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  for (const c of ["CupRoom", "AuctionRoom"]) assert.match(toml, new RegExp(`class_name\\s*=\\s*"${c}"`));
});

test("fora de /api/ vai para os assets e não toca no D1 nem nas métricas", async () => {
  const env = mkEnv(), ctx = mkCtx();
  for (const p of ["/", "/privacidade.html", "/js/ui.js", "/apix", "/api"]) {
    const r = await worker.fetch(new Request("https://minhalineup.com" + p), env, ctx);
    assert.equal(await r.text(), "asset:" + p, p);
  }
  assert.equal(env.DB.calls.length, 0); assert.equal(ctx.pend.length, 0);
});

test("/api/v1/health passa pelo handler do desafio com o D1 real injetado", async () => {
  const env = mkEnv(), ctx = mkCtx();
  const r = await worker.fetch(new Request("https://minhalineup.com/api/v1/health"), env, ctx);
  assert.equal(r.status, 200); assert.equal((await r.json()).ok, true);
  assert.ok(env.DB.calls.some((c) => /SELECT 1 AS ok/.test(c.sql)));
});

test("criar sala (201) vai pelas rotas de sala e a métrica é gravada em SEGUNDO PLANO via waitUntil, com a data de São Paulo", async () => {
  const env = mkEnv(), ctx = mkCtx();
  const r = await worker.fetch(new Request("https://minhalineup.com/api/v1/cups", { method: "POST", headers: { "cf-connecting-ip": "1.2.3.4" } }), env, ctx);
  assert.equal(r.status, 201); assert.equal(env.CUP.rooms.size, 1);
  assert.equal(ctx.pend.length, 1);
  await ctx.settle();
  const up = env.DB.calls.find((c) => /INSERT INTO metrics/.test(c.sql));
  assert.deepEqual(up.args, ["2026-11-26", "cup_created", 1]);
  assert.ok(!JSON.stringify(env.DB.calls).includes("1.2.3.4"), "IP nunca vai ao banco nas métricas");
});

test("D1 fora do ar na métrica NÃO derruba a resposta (a promessa em segundo plano nunca rejeita)", async () => {
  const db = fakeDb(); db.prepare = () => ({ bind: () => ({ run: async () => { throw new Error("D1 fora"); } }) }); db.batch = async () => { throw new Error("D1 fora"); };
  const env = mkEnv({ DB: db }), ctx = mkCtx(), origW = console.warn; console.warn = () => {};
  try {
    const r = await worker.fetch(new Request("https://minhalineup.com/api/v1/auctions", { method: "POST" }), env, ctx);
    assert.equal(r.status, 201);
    await assert.doesNotReject(ctx.settle());
  } finally { console.warn = origW; }
});

test("D1 fora do ar: /health devolve 503 sem cache (monitor externo enxerga a queda)", async () => {
  const env = mkEnv({ DB: fakeDb({ pingOk: false }) }), ctx = mkCtx();
  const r = await worker.fetch(new Request("https://minhalineup.com/api/v1/health"), env, ctx);
  assert.equal(r.status, 503); assert.equal(r.headers.get("cache-control"), "no-store");
  await ctx.settle();
});

test("rota de sala não passa pelo handler do desafio (e rota do desafio não cria sala)", async () => {
  const env = mkEnv(), ctx = mkCtx();
  const room = await worker.fetch(new Request("https://minhalineup.com/api/v1/cups/ZZZZZZ"), env, ctx);
  assert.equal(room.status, 404);
  assert.equal(env.DB.calls.filter((c) => /daily_entries/.test(c.sql ?? "")).length, 0);
  const daily = await worker.fetch(new Request("https://minhalineup.com/api/v1/daily"), env, ctx);
  assert.equal(daily.status, 200); assert.equal(env.CUP.rooms.size, 0);
});

test("scheduled (cron): roda a retenção com os prazos da política (batch de 4 passos) e espera terminar via waitUntil", async () => {
  const env = mkEnv(), ctx = mkCtx(), lines = [], orig = console.log;
  console.log = (l) => lines.push(JSON.parse(l));
  try { await worker.scheduled({}, env, ctx); await ctx.settle(); } finally { console.log = orig; }
  assert.deepEqual(env.DB.calls.filter((c) => c.batch).map((c) => c.batch), [4]);
  const binds = env.DB.calls.filter((c) => c.args).map((c) => c.args[0]);
  assert.ok(binds.includes("2026-08-28"), "corte de 90 dias a partir de 2026-11-26");
  assert.ok(binds.includes("2026-11-23"), "ip_hash zera só semanas anteriores à corrente");
  assert.ok(binds.includes("2026-11-26T13:00:00.000Z"), "rate_limits: 2 h");
  assert.equal(lines.find((l) => l.event === "purge_done")?.entries_deleted, 1);
});

/* ------------------------------ pacote "custo": cache de borda (Cache API) em GETs públicos ------------------------------ */
function fakeCaches() {
  const m = new Map(), calls = { match: 0, put: 0 };
  globalThis.caches = { default: {
    async match(req) { calls.match++; const r = m.get(new URL(req.url).toString()); return r ? r.clone() : undefined; },
    async put(req, res) { calls.put++; m.set(new URL(req.url).toString(), res); },
  } };
  return { m, calls };
}
const lbDb = () => { const db = fakeDb(); const base = db.prepare; db.prepare = (sql) => { const s = base(sql); return /FROM daily_entries/.test(sql) ? { ...s, bind: (...a) => ({ ...s.bind(...a), all: async () => { db.calls.push({ sql, args: a }); return { results: [] }; } }) } : s; }; return db; };
const get = (env, ctx, path, headers = {}) => worker.fetch(new Request("https://minhalineup.com" + path, { headers }), env, ctx);
const leituras = (env) => env.DB.calls.filter((c) => /FROM daily_entries/.test(c.sql ?? "")).length;
afterEach(() => { delete globalThis.caches; });

test("cache: o ranking é lido do D1 UMA vez; as visitas seguintes vêm do cache de borda (a mesma resposta)", async () => {
  const c = fakeCaches(), env = mkEnv({ DB: lbDb() }), ctx = mkCtx();
  const a = await get(env, ctx, "/api/v1/daily/leaderboard?day=2026-11-26&limit=10"); await ctx.settle();
  const b = await get(env, ctx, "/api/v1/daily/leaderboard?day=2026-11-26&limit=10"); await ctx.settle();
  const d = await get(env, ctx, "/api/v1/daily/leaderboard?day=2026-11-26&limit=10", { "cf-connecting-ip": "4.4.4.4", cookie: "x=1" }); await ctx.settle();
  assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal(d.status, 200);
  assert.equal(await b.text(), await d.text());
  assert.equal(leituras(env), 1, "só a 1ª visita foi ao banco");
  assert.equal(c.calls.put, 1);
});

test("cache: limit e day diferentes são entradas diferentes; /daily e /health também ficam em cache", async () => {
  const c = fakeCaches(), env = mkEnv({ DB: lbDb() }), ctx = mkCtx();
  await get(env, ctx, "/api/v1/daily/leaderboard?limit=5"); await get(env, ctx, "/api/v1/daily/leaderboard?limit=10"); await ctx.settle();
  assert.equal(leituras(env), 2);
  await get(env, ctx, "/api/v1/daily"); await get(env, ctx, "/api/v1/daily"); await get(env, ctx, "/api/v1/health"); await get(env, ctx, "/api/v1/health"); await ctx.settle();
  assert.equal(env.DB.calls.filter((x) => /SELECT 1 AS ok/.test(x.sql ?? "")).length, 1, "o /health foi ao banco uma vez só");
  assert.equal(c.calls.put, 4);
});

test("cache: o que NÃO pode ser guardado não é: erros, 503 do health, POST e rotas de sala", async () => {
  const c = fakeCaches(), env = mkEnv({ DB: fakeDb({ pingOk: false }) }), ctx = mkCtx();
  await get(env, ctx, "/api/v1/health"); await get(env, ctx, "/api/v1/nada"); await get(env, ctx, "/api/v1/cups/ZZZZZZ");
  await worker.fetch(new Request("https://minhalineup.com/api/v1/daily/entries", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), env, ctx);
  await ctx.settle();
  assert.equal(c.calls.put, 0);
});

test("cache: sem a Cache API (dev local sem ela, ou testes) tudo funciona igual, sem cache", async () => {
  delete globalThis.caches;
  const env = mkEnv({ DB: lbDb() }), ctx = mkCtx();
  await get(env, ctx, "/api/v1/daily/leaderboard"); await get(env, ctx, "/api/v1/daily/leaderboard"); await ctx.settle();
  assert.equal(leituras(env), 2);
});

test("cache: falha da Cache API nunca derruba a resposta", async () => {
  globalThis.caches = { default: { match: async () => { throw new Error("cache fora"); }, put: async () => { throw new Error("cache fora"); } } };
  const env = mkEnv({ DB: lbDb() }), ctx = mkCtx(), orig = console.warn; console.warn = () => {};
  try { const r = await get(env, ctx, "/api/v1/daily/leaderboard"); assert.equal(r.status, 200); await assert.doesNotReject(ctx.settle()); } finally { console.warn = orig; }
});
