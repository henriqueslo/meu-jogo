import { test } from "node:test";
import assert from "node:assert/strict";
import { fetchBoard, topFiveHTML, fetchDaily, submitEntry, saoPauloDay, diaMudou, semanaDe, minhaSituacao, comecarSemanal, contaDoToken } from "../site/js/daily.js";

/* fetch de mentira: guarda o que o cliente pediu. */
function stubFetch(data = []) {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return { ok: true, json: async () => ({ data }) }; };
  return calls;
}

test("fetchBoard pede a semana e o limite pedidos", async () => {
  const calls = stubFetch();
  await fetchBoard("2026-11-27", 5);
  assert.match(calls[0].url, /\/api\/v1\/weekly\/leaderboard\?week=2026-11-27/); assert.match(calls[0].url, /limit=5/);
});

test("fetchBoard({ fresh: true }) ignora o cache do navegador (o servidor deixa a resposta 30 s em cache)", async () => {
  const calls = stubFetch();
  await fetchBoard("2026-11-27", 5, { fresh: true });
  assert.equal(calls[0].init.cache, "no-store");
  await fetchBoard("2026-11-27", 5);
  assert.equal(calls[1].init.cache, undefined);                // sem pedir, o cache normal vale
});

test("fetchBoard devolve null quando a API falha (a home e a página do ranking tratam)", async () => {
  globalThis.fetch = async () => { throw new Error("offline"); };
  assert.equal(await fetchBoard("2026-11-27", 5), null);
  globalThis.fetch = async () => ({ ok: false });
  assert.equal(await fetchBoard("2026-11-27", 5), null);
});

test("topFiveHTML: no máximo 5 linhas, uma por jogador, com o nome escapado", () => {
  const esc = (v) => String(v).replace(/</g, "&lt;");
  const rows = Array.from({ length: 8 }, (_, i) => ({ rank: i + 1, team_name: i === 0 ? "<b>x" : `T${i}`, tier: 3, wins: 3, losses: 0 }));
  const html = topFiveHTML(rows, esc);
  assert.equal((html.match(/<li>/g) || []).length, 5);
  assert.ok(html.includes("&lt;b>x") && !html.includes("<b>x"));
  assert.match(html, /#1/); assert.ok(!html.includes("#6"));
});

/* ---- pacote "Desafio seguro" (R11): a aba aberta antes da meia-noite descobre que o dia virou ---- */
test("saoPauloDay: o dia do desafio vira à meia-noite de São Paulo (03:00 UTC), igual ao servidor", () => {
  assert.equal(saoPauloDay(new Date("2026-08-10T02:59:59Z")), "2026-08-09");
  assert.equal(saoPauloDay(new Date("2026-08-10T03:00:00Z")), "2026-08-10");
  assert.equal(saoPauloDay(new Date("2026-12-31T23:59:59-03:00")), "2026-12-31");
  assert.equal(saoPauloDay(new Date("2027-01-01T00:00:00-03:00")), "2027-01-01");
});

test("diaMudou: só é verdade quando o dia do desafio guardado não é o de hoje (e sem desafio não há o que renovar)", () => {
  const agora = new Date("2026-08-10T15:00:00Z");
  assert.equal(diaMudou({ day: "2026-08-10" }, agora), false);
  assert.equal(diaMudou({ day: "2026-08-03" }, agora), true);
  assert.equal(diaMudou(null, agora), false);
  assert.equal(diaMudou(undefined, agora), false);
});

test("fetchDaily({ fresh: true }) ignora o cache do navegador (a API deixa a seed 60 s em cache)", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return { ok: true, json: async () => ({ day: "2026-08-10", seed: 5 }) }; };
  assert.deepEqual(await fetchDaily({ fresh: true }), { day: "2026-08-10", seed: 5 });
  assert.equal(calls[0].init.cache, "no-store");
  await fetchDaily();
  assert.equal(calls[1].init.cache, undefined);
});

test("submitEntry devolve o motivo do erro (slug do problem+json) para a tela decidir o que fazer", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 422, json: async () => ({ type: "https://minhalineup.com/errors/invalid-draft", detail: "Draft não confere com o desafio de hoje: x." }) });
  const r = await submitEntry({ teamName: "T", style: "rush", draft: [] });
  assert.equal(r.ok, false); assert.equal(r.status, 422); assert.equal(r.slug, "invalid-draft");
  globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => { throw new Error("html"); } });
  assert.equal((await submitEntry({ teamName: "T", style: "rush", draft: [] })).slug, "");
});

test("submitEntry avisa quando a posição passou do teto do ranking (capped) e mantém o rank", async () => {
  globalThis.fetch = async () => ({ ok: true, status: 201, json: async () => ({ rank: 101, rank_capped: true, entry: {} }) });
  const r = await submitEntry({ teamName: "T", style: "rush", draft: [] });
  assert.equal(r.ok, true); assert.equal(r.rank, 101); assert.equal(r.capped, true);
  globalThis.fetch = async () => ({ ok: true, status: 201, json: async () => ({ rank: 7, entry: {} }) });
  assert.equal((await submitEntry({ teamName: "T", style: "rush", draft: [] })).capped, false);
});

test("topFiveHTML: com menos de 5 no ranking completa com 'vaga aberta' (a lista tem sempre a mesma altura: sem salto de layout)", () => {
  const esc = (v) => String(v);
  const html = topFiveHTML([{ rank: 1, team_name: "A", tier: 3, wins: 3, losses: 0 }, { rank: 2, team_name: "B", tier: 2, wins: 3, losses: 1 }], esc);
  assert.equal((html.match(/<li/g) || []).length, 5);
  assert.equal((html.match(/class="vago"/g) || []).length, 3);
  assert.match(html, /#3<\/b><span class="t5-name">Vaga aberta/); assert.match(html, /#5/);
  assert.equal((topFiveHTML([], esc).match(/class="vago"/g) || []).length, 5);
}); 

test("semanaDe: a semana é a segunda-feira (igual ao servidor) e diaMudou compara semanas", () => {
  assert.equal(semanaDe(new Date("2026-11-30T02:59:59Z")), "2026-11-23", "domingo 23:59:59 em Brasília");
  assert.equal(semanaDe(new Date("2026-11-30T03:00:00Z")), "2026-11-30");
  assert.equal(semanaDe(new Date("2026-12-03T15:00:00Z")), "2026-11-30");
  assert.equal(diaMudou({ day: "2026-11-30" }, new Date("2026-12-06T23:00:00Z")), false, "a semana toda vale o mesmo desafio");
  assert.equal(diaMudou({ day: "2026-11-30" }, new Date("2026-12-07T03:00:00Z")), true);
});

test("submitEntry e minhaSituacao mandam o login (id_token) no corpo, nunca na URL", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ week: "2026-11-30", submitted: false, pos: 2 }) }; };
  await submitEntry({ teamName: "T", style: "rush", draft: [], idToken: "tok:a" });
  assert.deepEqual(await minhaSituacao("tok:a"), { ok: true, status: 200, week: "2026-11-30", submitted: false, pos: 2 });
  assert.deepEqual(calls.map((c) => c.url), ["/api/v1/weekly/entries", "/api/v1/weekly/me"]);
  for (const c of calls) { assert.equal(c.body.id_token, "tok:a"); assert.ok(!c.url.includes("tok")); }
  globalThis.fetch = async () => { throw new Error("offline"); };
  assert.deepEqual(await minhaSituacao("x"), { ok: false, status: 0, detail: "Sem conexão com o servidor.", slug: "" });
});

test("comecarSemanal manda o login no corpo para /start; contaDoToken lê a conta do JWT (e devolve null se não for JWT)", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true, status: 201, json: async () => ({ week: "2026-11-30" }) }; };
  assert.deepEqual(await comecarSemanal("tok:a"), { ok: true, status: 201, week: "2026-11-30" });
  assert.deepEqual(calls, [{ url: "/api/v1/weekly/start", body: { id_token: "tok:a" } }]);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  assert.equal(contaDoToken(`${b64({ alg: "RS256" })}.${b64({ sub: "1234567890", email: "x@y.z" })}.assinatura`), "1234567890");
  assert.equal(contaDoToken("tok:e2e"), null);
  assert.equal(contaDoToken(undefined), null);
});
