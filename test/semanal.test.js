/* Desafio semanal: situação da conta (/me) e o ranking por semana.
 * Promessa de privacidade: da conta Google só fica o código embaralhado; nada de nome, foto ou e-mail. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { handle, memoryStore, playerIdOf, previousWeek, weekOf, seedForWeek } from "../worker/handler.js";
import { createStreams, pickRandomLineups } from "../site/js/engine.js";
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
async function semanaPassada() {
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

test("/me: diz se a conta já jogou esta semana (e a posição), sem gravar nada; a semana passada não conta", async () => {
  await semanaPassada();
  const antes = await (await req("/api/v1/weekly/me", { id_token: tok("ouro") })).json();
  assert.deepEqual(antes, { week: SEMANA, started: false, submitted: false });
  const linhas = store.rows.length;
  await req("/api/v1/weekly/me", { id_token: "tok:nova:alguem@gmail.com" });
  assert.equal(store.rows.length, linhas, "/me não grava"); assert.equal(store.starts.size, 0);
  assert.ok(!JSON.stringify([...store.starts, ...store.rows]).includes("@gmail.com"), "e-mail nunca é guardado");
  await linha(SEMANA, "nova", 2);
  const depois = await (await req("/api/v1/weekly/me", { id_token: tok("nova") })).json();
  assert.deepEqual(depois, { week: SEMANA, started: true, submitted: true, rank: 1 });
});

/* ---- a trava: começou, vale (uma tentativa por conta, presa à conta que começou) ---- */
const draftHonesto = async () => {                                // sem atualizações: o primeiro jogador livre de cada oferta
  const { draftRand } = createStreams(await seedForWeek(SEMANA, env));
  const taken = { roles: new Set(), nicks: new Set() }, draft = [];
  for (let i = 0; i < 5; i++) {
    let pick = null;
    for (const lu of pickRandomLineups(draftRand, taken)) for (const p of lu.jogadores)
      if (!pick && !taken.roles.has(p.papel) && !taken.nicks.has(p.nick)) pick = { lineupId: lu.id, nick: p.nick, papel: p.papel };
    taken.roles.add(pick.papel); taken.nicks.add(pick.nick);
    draft.push({ refreshes: 0, lineupId: pick.lineupId, nick: pick.nick });
  }
  return draft;
};
const enviar = async (sub) => req("/api/v1/weekly/entries", { id_token: tok(sub), team_name: "Time " + sub, style: "rush", draft: await draftHonesto() }, { "cf-connecting-ip": "9.9.9.9" });

test("/start registra a tentativa; a mesma conta não recomeça (409 already-started), nem em outro aparelho", async () => {
  store = memoryStore();
  const r = await req("/api/v1/weekly/start", { id_token: tok("ana") });
  assert.equal(r.status, 201); assert.equal((await r.json()).week, SEMANA);
  assert.equal((await (await req("/api/v1/weekly/me", { id_token: tok("ana") })).json()).started, true);
  const de_novo = await req("/api/v1/weekly/start", { id_token: tok("ana") });
  assert.equal(de_novo.status, 409); assert.match((await de_novo.json()).type, /already-started$/);
  assert.equal((await req("/api/v1/weekly/start", { id_token: tok("bia") })).status, 201, "outra conta começa normalmente");
  assert.equal(store.starts.size, 2);
});

test("só envia quem começou: conta que não deu /start leva 409 not-started e nada entra no ranking", async () => {
  store = memoryStore();
  const r = await enviar("sem-start");
  assert.equal(r.status, 409); assert.match((await r.json()).type, /not-started$/);
  assert.equal(store.rows.length, 0);
});

test("trocar de conta no meio não vale: A começa, B tenta enviar (409); A envia (201) e depois não recomeça nem reenvia", async () => {
  store = memoryStore();
  await req("/api/v1/weekly/start", { id_token: tok("A") });
  assert.equal((await enviar("B")).status, 409);
  assert.equal((await enviar("A")).status, 201);
  assert.equal((await enviar("A")).status, 409);
  const r = await req("/api/v1/weekly/start", { id_token: tok("A") });
  assert.equal(r.status, 409); assert.match((await r.json()).type, /already-submitted$/);
  assert.deepEqual(await (await req("/api/v1/weekly/me", { id_token: tok("A") })).json(), { week: SEMANA, started: true, submitted: true, rank: 1 });
});

test("/start: exige login (401), POST (405) e o próprio site (403)", async () => {
  store = memoryStore();
  assert.equal((await req("/api/v1/weekly/start", { id_token: "lixo" })).status, 401);
  assert.equal((await handle(new Request("http://x/api/v1/weekly/start"), env, store, NOW, FAKE)).status, 405);
  assert.equal((await req("/api/v1/weekly/start", { id_token: tok("x") }, { origin: "https://outro.example" })).status, 403);
  assert.equal(store.starts.size, 0);
});

test("não existe rota de prêmio", async () => {
  await semanaPassada();
  const r = await req("/api/v1/weekly/prize", { id_token: tok("ouro") });
  assert.equal(r.status, 404); assert.match((await r.json()).type, /not-found$/);
});

test("/me: exige login (401), POST (405), JSON (415) e o próprio site (403)", async () => {
  await semanaPassada();
  assert.equal((await req("/api/v1/weekly/me", {})).status, 401);
  assert.equal((await req("/api/v1/weekly/me", { id_token: "lixo" })).status, 401);
  assert.equal((await handle(new Request("http://x/api/v1/weekly/me"), env, store, NOW, FAKE)).status, 405);
  assert.equal((await handle(new Request("http://x/api/v1/weekly/me", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), env, store, NOW, FAKE)).status, 415);
  assert.equal((await req("/api/v1/weekly/me", { id_token: tok("ouro") }, { origin: "https://outro.example" })).status, 403);
});

test("ranking: ?week= de qualquer dia leva à semana dele; o nome antigo /daily continua respondendo", async () => {
  await semanaPassada();
  const get = (q) => handle(new Request("http://x/api/v1/weekly/leaderboard" + q), env, store, NOW).then((r) => r.json());
  const a = await get(`?week=${PASSADA}`), b = await get("?day=2026-11-28"), c = await handle(new Request(`http://x/api/v1/daily/leaderboard?day=${PASSADA}`), env, store, NOW).then((r) => r.json());
  assert.equal(a.week, PASSADA); assert.equal(b.week, PASSADA); assert.equal(c.week, PASSADA);
  assert.deepEqual(a.data.map((r) => r.team_name), ["T-ouro", "T-prata", "T-bronze", "T-quarto"]);
  assert.ok(!JSON.stringify(a).includes("player_id"), "o código do jogador não sai no ranking");
  assert.equal((await get("")).week, SEMANA);
});

test("o servidor simula o desafio no MODO DIFÍCIL e grava fase, saldo e mapas perdidos iguais aos do motor", async () => {
  const { resolveSquad, verifyDraft, createTournament, playToEnd, summarize, DESAFIO_REGRAS } = await import("../site/js/engine.js");
  store = memoryStore();
  await req("/api/v1/weekly/start", { id_token: tok("C") });
  assert.equal((await enviar("C")).status, 201);
  const seed = await seedForWeek(SEMANA, env), squad = resolveSquad(verifyDraft(seed, await draftHonesto()));
  const t = createTournament({ teamName: "Time C", squad, style: "rush", seed, regras: DESAFIO_REGRAS }); playToEnd(t); const s = summarize(t);
  const [linhaGravada] = store.rows;
  assert.deepEqual([linhaGravada.fase, linhaGravada.saldo, linhaGravada.mapas_perdidos, linhaGravada.wins, linhaGravada.losses], [s.fase, s.saldo, s.mapasPerdidos, s.wins, s.losses]);
  const lb = await (await handle(new Request("http://x/api/v1/weekly/leaderboard"), env, store, NOW)).json();
  assert.equal(lb.data[0].fase, s.fase); assert.equal(lb.data[0].saldo, s.saldo);
});
