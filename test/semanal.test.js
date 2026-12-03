/* Desafio semanal: situação da conta (/me) e o prêmio do TOP 3 (/prize).
 * Promessa de privacidade: só o e-mail de quem está no pódio E pediu o prêmio é guardado; de qualquer outra conta, nada. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, memoryStore, playerIdOf, previousWeek, weekOf, PODIUM } from "../worker/handler.js";
import { FAKE, CLIENT_ID, tok } from "./fake-login.js";

const env = { DAILY_SECRET: "segredo-de-teste-ALEATORIO-0123456789", GOOGLE_CLIENT_ID: CLIENT_ID };
const NOW = new Date("2026-12-03T15:00:00Z");                    // quinta; semana de 2026-11-30, a anterior é 2026-11-23
const SEMANA = weekOf(NOW), PASSADA = previousWeek(SEMANA);
const req = (path, body, headers = {}) => handle(new Request("http://x" + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), env, store, NOW, FAKE);
let store;
async function linha(week, sub, tier, created_at = `${week}T10:00:00.000Z`) {
  const e = { day: week, player_id: await playerIdOf(sub, env), team_name: "T-" + sub, style: "rush", forca: 70, wins: 3, losses: 0, tier, champion: 1, perfeito: 0, squad_json: "{}", ip_hash: "", created_at };
  await store.insertEntry(e); return e;
}
async function podio() {                                          // semana passada: ouro, prata, bronze e um quarto lugar
  store = memoryStore();
  await linha(PASSADA, "ouro", 4); await linha(PASSADA, "prata", 3); await linha(PASSADA, "bronze", 2); await linha(PASSADA, "quarto", 1);
}

test("o código do jogador vem da conta e do segredo: estável, diferente por conta, sem dar para voltar à conta", async () => {
  const a = await playerIdOf("123", env);
  assert.match(a, /^[0-9a-f]{32}$/); assert.equal(a, await playerIdOf("123", env));
  assert.notEqual(a, await playerIdOf("124", env));
  assert.notEqual(a, await playerIdOf("123", { DAILY_SECRET: "outro-segredo-ALEATORIO-0123456789" }));
  assert.ok(!a.includes("123"));
});

test("/me: diz se a conta já jogou esta semana (e a posição), sem gravar nada", async () => {
  await podio();
  const antes = await (await req("/api/v1/weekly/me", { id_token: tok("nova") })).json();
  assert.deepEqual(antes, { week: SEMANA, submitted: false });
  await linha(SEMANA, "nova", 2);
  const depois = await (await req("/api/v1/weekly/me", { id_token: tok("nova") })).json();
  assert.equal(depois.submitted, true); assert.equal(depois.rank, 1);
  assert.equal(store.prizes.length, 0);
});

test("/me: quem ficou no pódio da semana passada fica sabendo (para pedir o prêmio)", async () => {
  await podio();
  const r = await (await req("/api/v1/weekly/me", { id_token: tok("prata") })).json();
  assert.deepEqual(r.podium, { week: PASSADA, pos: 2, claimed: false });
  assert.equal((await (await req("/api/v1/weekly/me", { id_token: tok("quarto") })).json()).podium, undefined);
});

test("prêmio: o top 3 da semana passada registra o e-mail (verificado pelo Google); pedir de novo só atualiza", async () => {
  await podio();
  const r = await req("/api/v1/weekly/prize", { id_token: "tok:ouro:campeao@gmail.com" });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { week: PASSADA, pos: 1 });
  await req("/api/v1/weekly/prize", { id_token: "tok:ouro:novo@gmail.com" });
  assert.deepEqual(store.prizes.map((p) => [p.week, p.pos, p.email]), [[PASSADA, 1, "novo@gmail.com"]]);
  assert.equal((await (await req("/api/v1/weekly/me", { id_token: tok("ouro") })).json()).podium.claimed, true);
  assert.equal(PODIUM, 3);
});

test("prêmio: fora do top 3 (ou quem nem jogou) leva 404 e NADA é gravado", async () => {
  await podio();
  for (const conta of ["quarto", "nunca-jogou"]) {
    const r = await req("/api/v1/weekly/prize", { id_token: `tok:${conta}:x@gmail.com` });
    assert.equal(r.status, 404); assert.match((await r.json()).type, /not-on-podium$/);
  }
  assert.equal(store.prizes.length, 0);
});

test("prêmio: só vale a semana que FECHOU (o top 3 da semana corrente ainda não ganhou nada)", async () => {
  store = memoryStore();
  await linha(SEMANA, "lider", 4);
  assert.equal((await req("/api/v1/weekly/prize", { id_token: tok("lider") })).status, 404);
});

test("prêmio: e-mail não verificado pelo Google é recusado (422) e não é gravado", async () => {
  await podio();
  const naoVerificado = { async verifyIdToken() { return { sub: "bronze", email: "b@x.com", email_verified: false }; } };
  const r = await handle(new Request("http://x/api/v1/weekly/prize", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), env, store, NOW, naoVerificado);
  assert.equal(r.status, 422); assert.equal(store.prizes.length, 0);
});

test("/me e /prize: exigem login (401), POST (405), JSON (415) e o próprio site (403)", async () => {
  await podio();
  assert.equal((await req("/api/v1/weekly/me", {})).status, 401);
  assert.equal((await req("/api/v1/weekly/prize", { id_token: "lixo" })).status, 401);
  assert.equal((await handle(new Request("http://x/api/v1/weekly/prize"), env, store, NOW, FAKE)).status, 405);
  assert.equal((await handle(new Request("http://x/api/v1/weekly/me", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), env, store, NOW, FAKE)).status, 415);
  assert.equal((await req("/api/v1/weekly/me", { id_token: tok("ouro") }, { origin: "https://outro.example" })).status, 403);
  assert.equal((await req("/api/v1/weekly/prize", { id_token: tok("ouro") }, { origin: "https://outro.example" })).status, 403);
  assert.equal(store.prizes.length, 0);
});

test("ranking: ?week= de qualquer dia leva à semana dele; o nome antigo /daily continua respondendo", async () => {
  await podio();
  const get = (q) => handle(new Request("http://x/api/v1/weekly/leaderboard" + q), env, store, NOW).then((r) => r.json());
  const a = await get(`?week=${PASSADA}`), b = await get("?day=2026-11-28"), c = await handle(new Request(`http://x/api/v1/daily/leaderboard?day=${PASSADA}`), env, store, NOW).then((r) => r.json());
  assert.equal(a.week, PASSADA); assert.equal(b.week, PASSADA); assert.equal(c.week, PASSADA);
  assert.deepEqual(a.data.map((r) => r.team_name), ["T-ouro", "T-prata", "T-bronze", "T-quarto"]);
  assert.ok(!JSON.stringify(a).includes("player_id"), "o código do jogador não sai no ranking");
  assert.equal((await get("")).week, SEMANA);
});
