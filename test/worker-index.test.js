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
  DAILY_SECRET: "test-secret-0123456789", DB: fakeDb(), CUP: ns(), AUCTION: ns(),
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
  assert.deepEqual(up.args, ["2026-11-26", "cup_created"]);
  assert.ok(!JSON.stringify(env.DB.calls).includes("1.2.3.4"), "IP nunca vai ao banco nas métricas");
});

test("D1 fora do ar na métrica NÃO derruba a resposta (a promessa em segundo plano nunca rejeita)", async () => {
  const db = fakeDb(); db.prepare = () => ({ bind: () => ({ run: async () => { throw new Error("D1 fora"); } }) });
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
  assert.ok(binds.includes("2026-11-26"), "ip_hash zera só dias anteriores a hoje");
  assert.ok(binds.includes("2026-11-26T13:00:00.000Z"), "rate_limits: 2 h");
  assert.equal(lines.find((l) => l.event === "purge_done")?.entries_deleted, 1);
});
