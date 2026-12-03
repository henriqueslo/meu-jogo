import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES } from "../site/js/data.js";
import { createStreams, pickRandomLineups, verifyDraft } from "../site/js/engine.js";
import { handle, seedForWeek, weekOf, dayOf } from "../worker/handler.js";
import { FAKE, CLIENT_ID, tok, lojaComecada } from "./fake-login.js";

const env = { DAILY_SECRET: "test-secret-0123456789", GOOGLE_CLIENT_ID: CLIENT_ID };
const NOW = new Date("2026-08-10T15:00:00Z");
const DAY = weekOf(NOW);                                        // a semana (segunda-feira): 2026-08-10
const SEED = await seedForWeek(DAY, env);                      // a seed da semana é calculada com HMAC (assíncrono)

/* Joga um draft honesto como o cliente faria, usando `refreshPlan` atualizações por vaga (a soma não pode passar de 3). */
function honestDraft(seed, refreshPlan = [0, 1, 2, 0, 0]) {                  // 3 atualizações no jogo inteiro
  const { draftRand } = createStreams(seed);
  const taken = { roles: new Set(), nicks: new Set() };
  const draft = [];
  for (let i = 0; i < 5; i++) {
    let offers;
    for (let k = 0; k <= refreshPlan[i]; k++) offers = pickRandomLineups(draftRand, taken);
    let pick = null;
    for (const lu of offers) for (const p of lu.jogadores)
      if (!pick && !taken.roles.has(p.papel) && !taken.nicks.has(p.nick)) pick = { lineupId: lu.id, nick: p.nick, papel: p.papel };
    taken.roles.add(pick.papel); taken.nicks.add(pick.nick);
    draft.push({ refreshes: refreshPlan[i], lineupId: pick.lineupId, nick: pick.nick });
  }
  return draft;
}
const post = (body, store, headers = {}, raw) =>
  handle(new Request("http://x/api/v1/daily/entries", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "1.2.3.4", ...headers }, body: raw ?? JSON.stringify(body) }), env, store, NOW, FAKE);
const entry = (over = {}) => ({ id_token: tok(), team_name: "Falcons BR", style: "rush", draft: honestDraft(SEED), ...over });

test("verifyDraft aceita draft honesto e devolve picks por papel", () => {
  const picks = verifyDraft(SEED, honestDraft(SEED));
  assert.deepEqual(Object.keys(picks).sort(), [...ROLES].sort());
});

test("verifyDraft rejeita: escolha fora da oferta, refreshes>3, tamanho errado", () => {
  const seed = SEED, d = honestDraft(seed);
  assert.throws(() => verifyDraft(seed, d.slice(0, 4)));
  assert.throws(() => verifyDraft(seed, d.map((s, i) => (i === 0 ? { ...s, refreshes: 4 } : s))));
  assert.throws(() => verifyDraft(seed, d.map((s, i) => (i === 2 ? { ...s, lineupId: "x" } : s))));
  assert.throws(() => verifyDraft(seed, null));
});

test("GET /daily devolve a seed da semana (estável na semana, muda com o segredo)", async () => {
  const get = (e) => handle(new Request("http://x/api/v1/daily"), e, lojaComecada(), NOW).then((r) => r.json());
  const a = await get(env), b = await get(env), c = await get({ DAILY_SECRET: "outro-segredo-0123456789" });
  const d = await (await handle(new Request("http://x/api/v1/daily"), env, lojaComecada(), new Date("2026-08-16T23:00:00Z"))).json();
  assert.equal(d.seed, a.seed, "domingo ainda é a mesma semana"); assert.equal(a.week, DAY); assert.equal(a.google_client_id, CLIENT_ID);
  assert.equal(a.ends_at, "2026-08-17T03:00:00.000Z", "fecha domingo 23:59:59 de Brasília");
  assert.equal(a.seed, b.seed); assert.notEqual(a.seed, c.seed); assert.equal(a.day, DAY);
});

test("POST válido: 201, re-simulado no servidor, sem vazar player_id/ip nem a conta Google", async () => {
  const store = lojaComecada();
  const r = await post(entry(), store);
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.ok(j.rank >= 1 && j.entry.tier >= 1 && j.entry.team_name === "Falcons BR");
  assert.equal(j.entry.ip_hash, undefined); assert.equal(j.entry.player_id, undefined);
  assert.equal(store.rows[0].ip_hash.length, 64); assert.ok(!JSON.stringify(store.rows).includes("1.2.3.4"));
  assert.match(store.rows[0].player_id, /^[0-9a-f]{32}$/, "da conta só fica o código embaralhado");
  assert.ok(!JSON.stringify(store.rows).includes("@gmail.com"), "e-mail NÃO é guardado");
});

test("resultado é determinístico: mesmo draft/estilo => mesmo resultado", async () => {
  const store = lojaComecada();
  const a = await (await post(entry(), store, { "cf-connecting-ip": "9.9.9.1" })).json();
  const b = await (await post(entry(), store, { "cf-connecting-ip": "9.9.9.2" })).json();
  assert.equal(a.entry.wins, b.entry.wins); assert.equal(a.entry.tier, b.entry.tier);
});

test("cliente não forja resultado nem rating (campos extras ignorados)", async () => {
  const r = await post(entry({ wins: 3, losses: 0, tier: 4, perfeito: true, forca: 1 }), lojaComecada());
  const j = await r.json();
  assert.equal(r.status, 201); assert.ok(j.entry.forca > 40);
});

test("422: draft forjado, nome inválido, estilo inválido", async () => {
  const s = lojaComecada(), d = entry().draft;
  for (const bad of [
    entry({ draft: d.map((x, i) => (i === 0 ? { ...x, lineupId: "fake" } : x)) }),
    entry({ team_name: "<>" }), entry({ style: "hack" }), entry({ draft: "x" }),
  ]) {
    const r = await post(bad, s);
    assert.equal(r.status, 422); assert.match(r.headers.get("content-type"), /problem\+json/);
    assert.ok((await r.json()).type.startsWith("https://"));
  }
  assert.equal(s.rows.length, 0);
});

test("401 sem login do Google (ou token inválido); 503 se o login não estiver configurado; nada é gravado", async () => {
  const s = lojaComecada();
  for (const id_token of [undefined, "", "x.y.z", 42]) {
    const r = await post(entry({ id_token }), s);
    assert.equal(r.status, 401); assert.match((await r.json()).type, /login-required$/);
  }
  const semId = await handle(new Request("http://x/api/v1/weekly/entries", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry()) }), { DAILY_SECRET: env.DAILY_SECRET }, s, NOW, FAKE);
  assert.equal(semId.status, 503);
  assert.equal(s.rows.length, 0);
});

test("409 ao repetir a MESMA conta Google na mesma semana (mesmo em outro dia ou outra rede)", async () => {
  const s = lojaComecada(), conta = tok();
  assert.equal((await post(entry({ id_token: conta }), s)).status, 201);
  assert.equal((await post(entry({ id_token: conta }), s, { "cf-connecting-ip": "5.5.5.5" })).status, 409);
  const sabado = await handle(new Request("http://x/api/v1/weekly/entries", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry({ id_token: conta })) }), env, s, new Date("2026-08-15T15:00:00Z"), FAKE);
  assert.equal(sabado.status, 409, "1 participação por SEMANA");
  const semanaQueVem = await handle(new Request("http://x/api/v1/weekly/entries", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(entry({ id_token: conta, draft: honestDraft(await seedForWeek("2026-08-17", env)) })) }), env, s, new Date("2026-08-17T15:00:00Z"), FAKE);
  assert.equal(semanaQueVem.status, 201, "na semana seguinte a conta joga de novo");
});


test("429 após 10 participações da mesma rede na semana", async () => {
  const s = lojaComecada();
  for (let i = 0; i < 10; i++) assert.equal((await post(entry(), s)).status, 201);
  const r = await post(entry(), s);
  assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "3600");
});

test("400/413/415: JSON inválido, corpo grande, content-type errado", async () => {
  const s = lojaComecada();
  assert.equal((await post(null, s, {}, "{nope")).status, 400);
  assert.equal((await post(null, s, {}, JSON.stringify({ a: "x".repeat(9000) }))).status, 413);
  assert.equal((await post(null, s, { "content-type": "text/plain" }, "{}")).status, 415);
});

test("leaderboard ordenado (tier, vitórias, menor força); limit máx 50", async () => {
  const s = lojaComecada();
  for (let i = 0; i < 4; i++) {
    await post(entry({ team_name: "T" + i, style: ["rush", "tatico", "aim", "rush"][i], draft: honestDraft(SEED, [i % 4, 0, 0, 0, 0]) }), s, { "cf-connecting-ip": "8.8.8." + i });
  }
  const r = await (await handle(new Request("http://x/api/v1/daily/leaderboard?limit=999"), env, s, NOW)).json();
  assert.equal(r.day, DAY); assert.ok(r.data.length <= 50);
  for (let i = 1; i < r.data.length; i++) {
    const p = r.data[i - 1], c = r.data[i];
    assert.ok(p.tier > c.tier || (p.tier === c.tier && (p.wins > c.wins || (p.wins === c.wins && p.forca <= c.forca))));
  }
  assert.equal(r.data[0].rank, 1);
});

test("sem DAILY_SECRET (ou curto) o desafio fica indisponível: falha fechada", async () => {
  for (const bad of [{}, { DAILY_SECRET: "curto" }]) {
    const r = await handle(new Request("http://x/api/v1/daily"), bad, lojaComecada(), NOW);
    assert.equal(r.status, 500);
    assert.ok(!(await r.text()).includes("DAILY_SECRET"));
  }
});

test("404/405 em problem+json; erro interno não vaza detalhe", async () => {
  const s = lojaComecada();
  assert.equal((await handle(new Request("http://x/api/v1/nada"), env, s, NOW)).status, 404);
  assert.equal((await handle(new Request("http://x/api/v1/daily/entries"), env, s, NOW)).status, 405);
  const boom = { ...s, hasEntry: async () => { throw new Error("segredo-interno"); } };
  const r = await post(entry(), boom);
  assert.equal(r.status, 500); assert.ok(!(await r.text()).includes("segredo-interno"));
});

/* ---- cache: o navegador reaproveita /daily por até 60 s, mas nunca atravessa a virada da semana (segunda 00:00 do Brasil) ---- */
const getDaily = (now) => handle(new Request("http://x/api/v1/daily"), env, lojaComecada(), now);
test("GET /daily: cache curto (60 s) para não gastar uma invocação do Worker a cada visita", async () => {
  const r = await getDaily(NOW);
  assert.equal(r.headers.get("cache-control"), "public, max-age=60");
  assert.equal((await r.json()).day, DAY);
});

test("GET /daily: perto da virada o cache acaba junto com a semana (a seed nunca fica velha)", async () => {
  const antes = (seg) => new Date(Date.parse("2026-08-17T03:00:00Z") - seg * 1000);       // segunda 17/08 00:00 em São Paulo (UTC-3) menos `seg`
  assert.equal((await getDaily(new Date("2026-08-11T02:59:50Z"))).headers.get("cache-control"), "public, max-age=60", "virada de DIA no meio da semana não corta o cache");
  assert.equal((await getDaily(antes(30))).headers.get("cache-control"), "public, max-age=30");
  assert.equal((await getDaily(antes(1))).headers.get("cache-control"), "public, max-age=1");
  assert.equal((await getDaily(antes(90))).headers.get("cache-control"), "public, max-age=60");
  const r = await getDaily(antes(30));
  assert.equal((await r.json()).day, "2026-08-10", "ainda é a semana de 10/08 aos 30 s da virada");
  assert.equal(dayOf(antes(-1)), "2026-08-17"); assert.equal(weekOf(antes(-1)), "2026-08-17");
});

test("erros e envios continuam sem cache; o ranking continua com 30 s", async () => {
  const lb = await handle(new Request("http://x/api/v1/daily/leaderboard"), env, lojaComecada(), NOW);
  assert.equal(lb.headers.get("cache-control"), "public, max-age=30");
  const bad = await handle(new Request("http://x/api/v1/nada"), env, lojaComecada(), NOW);
  assert.equal(bad.headers.get("cache-control"), "no-store");
  const sub = await post(entry(), lojaComecada());
  assert.equal(sub.headers.get("cache-control"), "no-store");
});

test("POST do desafio: mais de 3 atualizações NO TOTAL é recusado (422), mesmo com no máximo 3 por vaga", async () => {
  const s = lojaComecada();
  const demais = honestDraft(SEED, [2, 2, 0, 0, 0]);                                  // 4 no total
  assert.equal((await post(entry({ draft: demais }), s)).status, 422);
  assert.equal(s.rows.length, 0);
  const ok = honestDraft(SEED, [3, 0, 0, 0, 0]);                                      // 3 numa vaga só
  assert.equal((await post(entry({ draft: ok }), s)).status, 201);
});
