/* Pacote "Desafio seguro": seed que não dá para prever (F-01), limite diário e duplicata atômicos (F-06),
 * Content-Type e Origin do POST (F-05). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStreams, pickRandomLineups } from "../site/js/engine.js";
import { handle, seedForWeek, weekOf, RANK_CAP } from "../worker/handler.js";
import { FAKE, CLIENT_ID, tok, lojaComecada } from "./fake-login.js";

const env = { DAILY_SECRET: "segredo-de-teste-ALEATORIO-0123456789", GOOGLE_CLIENT_ID: CLIENT_ID };
const NOW = new Date("2026-11-29T15:00:00Z"), DAY = weekOf(NOW);
const SEED = await seedForWeek(DAY, env);

function honestDraft(seed) {
  const { draftRand } = createStreams(seed);
  const taken = { roles: new Set(), nicks: new Set() }, draft = [];
  for (let i = 0; i < 5; i++) {
    const offers = pickRandomLineups(draftRand, taken); let pick = null;
    for (const lu of offers) for (const p of lu.jogadores) if (!pick && !taken.roles.has(p.papel) && !taken.nicks.has(p.nick)) pick = { lineupId: lu.id, nick: p.nick, papel: p.papel };
    taken.roles.add(pick.papel); taken.nicks.add(pick.nick); draft.push({ refreshes: 0, lineupId: pick.lineupId, nick: pick.nick });
  }
  return draft;
}
const corpo = (over = {}) => JSON.stringify({ id_token: tok(), team_name: "Falcons BR", style: "rush", draft: honestDraft(SEED), ...over });
const post = (store, { headers = {}, body = corpo(), url = "http://x/api/v1/daily/entries" } = {}) =>
  handle(new Request(url, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "1.2.3.4", ...headers }, body }), env, store, NOW, FAKE);

/* ------------------------------ F-01: a seed de um dia não revela a dos outros ------------------------------ */
/* O ataque que funcionava com o hash de 32 bits antigo: inverter passo a passo o hash da seed pública (ela é o hash de
 * "segredo|dia") para chegar ao estado depois de "segredo|" e seguir adiante com outro dia. */
const M = 3432918353;
const inv = (a) => { let x = a; for (let i = 0; i < 5; i++) x = Math.imul(x, 2 - Math.imul(a, x)); return x >>> 0; };
const MI = inv(M), ror13 = (h) => ((h >>> 13) | (h << 19)) >>> 0;
function preverComHashAntigo(seedPublica, diaConhecido, diaAlvo) {
  let h = seedPublica | 0;
  for (let i = diaConhecido.length - 1; i >= 0; i--) { h = ror13(h) | 0; h = Math.imul(h, MI); h = h ^ diaConhecido.charCodeAt(i); }
  for (let i = 0; i < diaAlvo.length; i++) { h = Math.imul(h ^ diaAlvo.charCodeAt(i), M); h = (h << 13) | (h >>> 19); }
  return h >>> 0;
}

test("F-01: conhecendo a seed de hoje NÃO dá para calcular a de outros dias (o ataque do hash invertível falha)", async () => {
  const hoje = await seedForWeek("2026-11-29", env);
  let acertos = 0;
  for (const d of ["2026-11-30", "2026-12-01", "2026-12-25", "2027-01-01", "2026-01-01", "2026-11-28", "2027-03-15"]) {
    if (preverComHashAntigo(hoje, "2026-11-29", d) === (await seedForWeek(d, env))) acertos++;
  }
  assert.equal(acertos, 0, "nenhuma previsão pode bater");
});

test("F-01: a seed continua estável no dia, muda de um dia para o outro, depende do segredo e é um inteiro de 32 bits", async () => {
  const a = await seedForWeek("2026-11-29", env);
  assert.equal(a, await seedForWeek("2026-11-29", env));
  assert.notEqual(a, await seedForWeek("2026-11-30", env));
  assert.notEqual(a, await seedForWeek("2026-11-29", { DAILY_SECRET: "outro-segredo-ALEATORIO-0123456789" }));
  assert.ok(Number.isInteger(a) && a >= 0 && a <= 0xffffffff);
});

test("F-01: seeds de 365 dias seguidos não repetem e se espalham (sem padrão óbvio entre dias vizinhos)", async () => {
  const dias = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10));
  const seeds = await Promise.all(dias.map((d) => seedForWeek(d, env)));
  assert.equal(new Set(seeds).size, 365);
  const diffs = seeds.slice(1).map((s, i) => (s - seeds[i] + 2 ** 32) % 2 ** 32);
  assert.ok(new Set(diffs).size > 360, "diferenças entre dias vizinhos não são constantes");
});

test("F-01: a seed do dia que o servidor anuncia é a mesma que ele usa para conferir o draft", async () => {
  const r = await handle(new Request("http://x/api/v1/daily"), env, lojaComecada(), NOW);
  assert.equal((await r.json()).seed, SEED);
  assert.equal((await post(lojaComecada())).status, 201);
});

test("F-01: segredo ausente ou curto continua falhando fechado (500), agora também na seed", async () => {
  await assert.rejects(seedForWeek(DAY, {}), /DAILY_SECRET/);
  await assert.rejects(seedForWeek(DAY, { DAILY_SECRET: "curto" }), /DAILY_SECRET/);
});

/* ------------------------------ F-06: limite por rede e duplicata valem mesmo com requisições simultâneas ------------------------------ */
/* Store com a latência do D1 nas LEITURAS: duas requisições simultâneas leem o mesmo estado antes de qualquer uma gravar. */
function lentoStore(ms = 5) {
  const base = lojaComecada(), espera = () => new Promise((r) => setTimeout(r, ms));
  return { ...base, rows: base.rows,
    async countByIp(...a) { const n = await base.countByIp(...a); await espera(); return n; },
    async hasEntry(...a) { const n = await base.hasEntry(...a); await espera(); return n; },
  };
}

test("F-06: 30 envios simultâneos da mesma rede: só 10 entram, o resto leva 429", async () => {
  const store = lentoStore();
  const rs = await Promise.all(Array.from({ length: 30 }, () => post(store)));
  const status = rs.map((r) => r.status);
  assert.equal(status.filter((s) => s === 201).length, 10, JSON.stringify(status));
  assert.equal(status.filter((s) => s === 429).length, 20);
  assert.equal(store.rows.length, 10);
  assert.equal(rs.find((r) => r.status === 429).headers.get("retry-after"), "3600");
});

test("F-06: redes diferentes não disputam o mesmo limite", async () => {
  const store = lentoStore();
  const rs = await Promise.all(Array.from({ length: 24 }, (_, i) => post(store, { headers: { "cf-connecting-ip": `7.7.7.${i % 2}` } })));
  assert.equal(rs.filter((r) => r.status === 201).length, 20, "10 de cada rede");
});

test("F-06b: dois envios simultâneos do MESMO jogador: um entra (201) e o outro vira 409, nunca 500", async () => {
  const store = lentoStore();
  const mesmo = tok();
  const rs = await Promise.all([post(store, { body: corpo({ id_token: mesmo }) }), post(store, { body: corpo({ id_token: mesmo }) })]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
  assert.equal(store.rows.length, 1);
  const dup = rs.find((r) => r.status === 409);
  assert.match(dup.headers.get("content-type"), /problem\+json/);
  assert.equal(dup.headers.get("cache-control"), "no-store");
});

test("F-06b: um erro de verdade do banco (não duplicata) continua sendo 500 sem vazar detalhe", async () => {
  const store = lojaComecada();
  store.insertEntryLimited = async () => { throw new Error("disco cheio: segredo-interno"); };
  const r = await post(store);
  assert.equal(r.status, 500); assert.ok(!(await r.text()).includes("segredo-interno"));
});

/* ------------------------------ F-05: Content-Type exato e Origin do mesmo site ------------------------------ */
test("F-05: só application/json de verdade passa; 'text/plain; x=application/json' e parentes dão 415", async () => {
  for (const ct of ["text/plain; x=application/json", "application/x-www-form-urlencoded; a=application/json", "multipart/form-data; boundary=application/json", "text/html;application/json", "application/jsonx"]) {
    const store = lojaComecada();
    const r = await post(store, { headers: { "content-type": ct } });
    assert.equal(r.status, 415, ct); assert.equal(store.rows.length, 0, ct);
  }
});

test("F-05: application/json com charset e caixa diferente continua valendo", async () => {
  for (const ct of ["application/json", "application/json; charset=utf-8", "Application/JSON", "application/json;charset=UTF-8"]) {
    assert.equal((await post(lojaComecada(), { headers: { "content-type": ct } })).status, 201, ct);
  }
});

test("F-05: Origin de outro site é recusado (403, problem+json) e nada é gravado; mesmo site e sem Origin passam", async () => {
  const store = lojaComecada();
  const ruim = await post(store, { headers: { origin: "https://evil.example" } });
  assert.equal(ruim.status, 403); assert.match(ruim.headers.get("content-type"), /problem\+json/); assert.equal(store.rows.length, 0);
  assert.equal((await post(store, { headers: { origin: "null" } })).status, 403, "Origin 'null' (iframe sandbox, arquivo local) também não vale");
  assert.equal((await post(store, { headers: { origin: "http://x" } })).status, 201, "mesmo host da requisição");
  assert.equal((await post(store)).status, 201, "clientes sem Origin (curl, apps) continuam funcionando");
  assert.equal(store.rows.length, 2);
});

test("F-05: a checagem de Origin vale só para o POST do Desafio; ler seed e ranking continua livre", async () => {
  const get = (path) => handle(new Request("http://x" + path, { headers: { origin: "https://outro.example" } }), env, lojaComecada(), NOW);
  assert.equal((await get("/api/v1/daily")).status, 200);
  assert.equal((await get("/api/v1/daily/leaderboard")).status, 200);
});

/* ------------------------------ pacote "custo": posição no ranking com teto ------------------------------ */
test("resposta do envio: posição exata até o teto; acima dele, rank = teto + 1 e rank_capped = true", async () => {
  const store = lojaComecada();
  for (let i = 0; i < RANK_CAP + 20; i++) await store.insertEntry({ day: DAY, player_id: "p" + i, team_name: "T" + i, style: "rush", forca: 1, wins: 3, losses: 0, tier: 4, fase: 6, champion: 1, perfeito: 1, squad_json: "{}", ip_hash: "h" + i, created_at: "2026-11-29T10:00:00.000Z" });
  const j = await (await post(store, { headers: { "cf-connecting-ip": "6.6.6.6" } })).json();
  assert.equal(j.rank, RANK_CAP + 1); assert.equal(j.rank_capped, true);
});

test("resposta do envio: dentro do teto não traz rank_capped", async () => {
  const j = await (await post(lojaComecada())).json();
  assert.equal(j.rank, 1); assert.equal(j.rank_capped, undefined);
});
