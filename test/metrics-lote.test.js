/* Pacote "custo": os contadores do D1 são somados na memória e gravados em LOTE (F-04). Uma enxurrada de requisições
 * recusadas (422, 429, 409...) não pode virar uma escrita no D1 por requisição: isso queimaria a cota gratuita. */
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createMetricsBuffer, observe, FLUSH_MS } from "../worker/metrics.js";
import { memoryStore, dayOf } from "../worker/handler.js";
import { d1Store } from "../worker/d1store.js";

const NOW = new Date("2026-08-10T15:00:00Z"), DAY = dayOf(NOW);
beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => mock.timers.reset());

const req = (path = "/api/v1/daily/entries", method = "POST") => new Request("http://x" + path, { method, headers: { "cf-connecting-ip": "9.9.9.9" } });
const res = (status) => new Response(null, { status });

/* Store que conta quantas idas ao banco e quantas linhas foram pedidas. */
function spyStore() {
  const base = memoryStore(), batches = [];
  return { ...base, counts: base.counts, batches,
    async count(...a) { batches.push([[a[0], a[1], a[2] ?? 1]]); return base.count(...a); },
    async countMany(list) { batches.push(list.map((x) => [...x])); for (const [d, n, k] of list) await base.count(d, n, k); } };
}
const gasta = () => { mock.timers.tick(FLUSH_MS); return new Promise((r) => setImmediate(r)); };

test("o intervalo de gravação é de poucos segundos (as métricas continuam úteis) e menor que o limite do waitUntil (30 s)", () => {
  assert.ok(FLUSH_MS >= 5_000 && FLUSH_MS <= 25_000, String(FLUSH_MS));
});

test("F-04: 1000 respostas recusadas viram UMA gravação no D1 (um contador com n = 1000), e não mil", async () => {
  const store = spyStore(), buf = createMetricsBuffer(), prom = [];
  for (let i = 0; i < 1000; i++) prom.push(observe(req(), res(422), store, NOW, { buffer: buf }));
  assert.equal(store.batches.length, 0, "nada é gravado enquanto a janela está aberta");
  await gasta(); await Promise.all(prom);
  assert.equal(store.batches.length, 1, "uma ida ao banco");
  assert.deepEqual(store.batches[0], [[DAY, "daily_rejected", 1000]]);
  assert.equal(store.counts.get(`${DAY}|daily_rejected`), 1000);
});

test("vários tipos de evento na mesma janela: uma ida ao banco, uma linha por tipo", async () => {
  const store = spyStore(), buf = createMetricsBuffer(), prom = [];
  for (let i = 0; i < 7; i++) prom.push(observe(req(), res(422), store, NOW, { buffer: buf }));
  for (let i = 0; i < 3; i++) prom.push(observe(req("/api/v1/cups"), res(201), store, NOW, { buffer: buf }));
  for (let i = 0; i < 5; i++) prom.push(observe(req("/api/v1/cups/ABC234", "GET"), res(429), store, NOW, { buffer: buf }));
  await gasta(); await Promise.all(prom);
  assert.equal(store.batches.length, 1);
  assert.deepEqual(Object.fromEntries(store.batches[0].map(([, n, k]) => [n, k])), { daily_rejected: 7, cup_created: 3, rate_limited: 5 });
});

test("nenhum evento se perde: o 1º abre a janela e o último ainda entra na mesma gravação", async () => {
  const store = spyStore(), buf = createMetricsBuffer(), a = observe(req("/api/v1/cups"), res(201), store, NOW, { buffer: buf });
  mock.timers.tick(FLUSH_MS - 1);                                         // quase no fim da janela, chega mais um
  const b = observe(req("/api/v1/cups"), res(201), store, NOW, { buffer: buf });
  await gasta(); await Promise.all([a, b]);
  assert.equal(store.counts.get(`${DAY}|cup_created`), 2);
});

test("depois de gravar, a próxima janela recomeça do zero (sem contar duas vezes)", async () => {
  const store = spyStore(), buf = createMetricsBuffer();
  let p = observe(req(), res(422), store, NOW, { buffer: buf }); await gasta(); await p;
  p = observe(req(), res(422), store, NOW, { buffer: buf }); await gasta(); await p;
  assert.equal(store.batches.length, 2);
  assert.equal(store.counts.get(`${DAY}|daily_rejected`), 2);
});

test("a data é a do momento do evento: uma janela que atravessa a meia-noite de São Paulo grava cada dia no seu dia", async () => {
  const store = spyStore(), buf = createMetricsBuffer();
  const antes = new Date("2026-08-11T02:59:59Z"), depois = new Date("2026-08-11T03:00:01Z");
  const a = observe(req(), res(422), store, antes, { buffer: buf }), b = observe(req(), res(422), store, depois, { buffer: buf });
  await gasta(); await Promise.all([a, b]);
  assert.equal(store.counts.get("2026-08-10|daily_rejected"), 1); assert.equal(store.counts.get("2026-08-11|daily_rejected"), 1);
});

test("flushMs: 0 grava na hora seguinte (usado nos testes e em dev)", async () => {
  const store = spyStore(), buf = createMetricsBuffer();
  const p = observe(req(), res(422), store, NOW, { buffer: buf, flushMs: 0 });
  mock.timers.tick(0); await p;
  assert.equal(store.counts.get(`${DAY}|daily_rejected`), 1);
});

test("5xx continua registrando a linha de log NA HORA (o alerta não espera a janela) e sem IP", async () => {
  const lines = [], orig = console.error; console.error = (l) => lines.push(JSON.parse(l));
  try {
    const store = spyStore(), buf = createMetricsBuffer();
    const p = observe(req("/api/v1/cups"), res(500), store, NOW, { buffer: buf });
    assert.equal(lines.length, 1); assert.equal(lines[0].event, "http_5xx"); assert.ok(!JSON.stringify(lines).includes("9.9.9.9"));
    await gasta(); await p;
    assert.equal(store.counts.get(`${DAY}|server_error`), 1);
  } finally { console.error = orig; }
});

test("D1 fora do ar na hora de gravar: loga metrics_failed, não lança e não tenta de novo para sempre", async () => {
  const lines = [], orig = console.warn; console.warn = (l) => lines.push(JSON.parse(l));
  try {
    let tentativas = 0;
    const store = { countMany: async () => { tentativas++; throw new Error("d1 fora: segredo-xyz"); } };
    const buf = createMetricsBuffer();
    const p = observe(req(), res(422), store, NOW, { buffer: buf });
    await gasta(); await assert.doesNotReject(p);
    assert.equal(tentativas, 1);
    assert.ok(lines.some((l) => l.event === "metrics_failed"));
    const q = observe(req(), res(422), spyStore(), NOW, { buffer: buf });          // o buffer não ficou com lixo preso
    await gasta(); await q;
    assert.equal(tentativas, 1, "a falha antiga não é regravada");
  } finally { console.warn = orig; }
});

test("respostas que não contam (200, 404...) não abrem janela nem tocam no banco", async () => {
  const store = spyStore(), buf = createMetricsBuffer();
  await observe(req("/api/v1/daily", "GET"), res(200), store, NOW, { buffer: buf });
  await observe(req("/api/v1/nada", "GET"), res(404), store, NOW, { buffer: buf });
  mock.timers.tick(FLUSH_MS * 2);
  assert.equal(store.batches.length, 0);
});

/* ------------------------------ o D1 de verdade: uma ida só, várias linhas ------------------------------ */
test("d1Store.countMany: UM db.batch com um UPSERT somando n por linha (nunca n=1 repetido)", async () => {
  const chamadas = [];
  const stmt = (sql, args = []) => ({ sql, args, bind: (...a) => stmt(sql, a) });
  const db = { prepare: (sql) => stmt(sql), batch: async (l) => { chamadas.push(l.map((s) => ({ sql: s.sql, args: s.args }))); return l.map(() => ({ meta: { changes: 1 } })); } };
  await d1Store(db).countMany([[DAY, "daily_rejected", 1000], [DAY, "rate_limited", 40]]);
  assert.equal(chamadas.length, 1); assert.equal(chamadas[0].length, 2);
  assert.match(chamadas[0][0].sql, /ON CONFLICT\(day, name\) DO UPDATE SET n = n \+ \?3/);
  assert.deepEqual(chamadas[0][0].args, [DAY, "daily_rejected", 1000]); assert.deepEqual(chamadas[0][1].args, [DAY, "rate_limited", 40]);
});

test("d1Store.countMany com lista vazia não vai ao banco", async () => {
  let foi = false;
  await d1Store({ prepare: () => ({ bind: () => ({}) }), batch: async () => { foi = true; return []; } }).countMany([]);
  assert.equal(foi, false);
});
