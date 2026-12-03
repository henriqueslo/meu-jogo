/* DESTINO: test/retention-boundary.test.js
 * retention.test.js testa UM instante (15:00Z). A promessa de privacidade (IP zerado no dia seguinte, 90 dias) depende do
 * relógio: fuso de São Paulo, meia-noite, ano bissexto e o HORÁRIO REAL do cron do wrangler.toml. Aqui o relógio é dado
 * explicitamente (nenhum Date.now, nenhum timer), então o resultado é igual em qualquer máquina/fuso (TZ do CI inclusive). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cutoffDay, runPurge, RETENTION_DAYS } from "../worker/retention.js";
import { dayOf, weekOf, previousWeek, secondsToNextWeek, secondsToNextDay, memoryStore } from "../worker/handler.js";

test("dayOf: o dia vira à meia-noite de São Paulo (03:00Z), não à do UTC nem à da máquina", () => {
  assert.equal(dayOf(new Date("2026-11-26T02:59:59.999Z")), "2026-11-25");
  assert.equal(dayOf(new Date("2026-11-26T03:00:00.000Z")), "2026-11-26");
  assert.equal(dayOf(new Date("2026-12-01T02:59:59Z")), "2026-11-30");
  assert.equal(dayOf(new Date("2027-01-01T02:59:59Z")), "2026-12-31", "virada de ano");
  assert.equal(dayOf(new Date("2028-03-01T02:59:59Z")), "2028-02-29", "ano bissexto");
  assert.equal(dayOf(new Date("2026-01-01T00:00:00Z")), "2025-12-31");
});

test("secondsToNextDay: 86400 logo na virada, 1 no último segundo, sempre entre 1 e 86400", () => {
  assert.equal(secondsToNextDay(new Date("2026-11-26T03:00:00Z")), 86_400);
  assert.equal(secondsToNextDay(new Date("2026-11-27T02:59:59Z")), 1);
  for (let h = 0; h < 48; h++) { const s = secondsToNextDay(new Date(Date.UTC(2026, 10, 26, h, 13, 7))); assert.ok(s >= 1 && s <= 86_400, `h=${h}: ${s}`); }
});

test("cutoffDay: atravessa mês, ano e 29/02 sem pular nem repetir dia", () => {
  assert.equal(cutoffDay(new Date("2026-11-26T15:00:00Z"), RETENTION_DAYS), "2026-08-28");
  assert.equal(cutoffDay(new Date("2026-01-15T15:00:00Z"), RETENTION_DAYS), "2025-10-17");
  assert.equal(cutoffDay(new Date("2028-05-29T15:00:00Z"), RETENTION_DAYS), "2028-02-29");
  assert.equal(cutoffDay(new Date("2028-03-01T15:00:00Z"), 1), "2028-02-29");
  const seen = new Set();
  for (let d = 0; d < 400; d++) seen.add(cutoffDay(new Date("2027-03-10T15:00:00Z"), d));
  assert.equal(seen.size, 400, "400 dias seguidos, 400 datas distintas");
});

/* Horário do cron lido do wrangler.toml: o teste acompanha a configuração se alguém mudar a hora. */
const cron = /crons\s*=\s*\["(\d+) (\d+) \* \* \*"\]/.exec(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8"));
const cronAt = (day) => new Date(`${day}T${String(cron[2]).padStart(2, "0")}:${String(cron[1]).padStart(2, "0")}:00Z`);
const row = (day, ip = "h".repeat(64)) => ({ day, player_id: "p" + day, team_name: "T", ip_hash: ip });

test("no horário REAL do cron de segunda, o hash de IP da semana que fechou já é zerado e o da semana nova fica", async () => {
  assert.ok(cron, "cron diário do wrangler.toml encontrado");
  const at = cronAt("2026-11-30");                                  // segunda-feira (UTC) em que o cron roda
  const semana = weekOf(at);
  assert.equal(semana, "2026-11-30", "o cron não pode rodar antes da meia-noite de São Paulo, senão não zera a semana que acabou");
  const s = memoryStore(); s.rows.push(row("2026-11-23"), row(semana));
  await runPurge(s, at);
  assert.equal(s.rows.find((r) => r.day === "2026-11-23").ip_hash, "");
  assert.equal(s.rows.find((r) => r.day === semana).ip_hash.length, 64);
});

test("o mesmo job rodando 1 s ANTES da virada da semana (domingo 23:59:59 em Brasília) ainda protege o limite da semana", async () => {
  const s = memoryStore(); s.rows.push(row("2026-11-23"));
  await runPurge(s, new Date("2026-11-30T02:59:59Z"));
  assert.equal(s.rows[0].ip_hash.length, 64);
});

test("weekOf: a semana é a segunda-feira, e vira segunda 00:00 de Brasília (03:00Z)", () => {
  assert.equal(weekOf(new Date("2026-11-30T02:59:59Z")), "2026-11-23", "domingo 23:59:59 ainda é a semana anterior");
  assert.equal(weekOf(new Date("2026-11-30T03:00:00Z")), "2026-11-30");
  assert.equal(weekOf(new Date("2026-12-06T23:00:00Z")), "2026-11-30", "domingo à noite");
  assert.equal(weekOf(new Date("2027-01-01T15:00:00Z")), "2026-12-28", "virada de ano");
  assert.equal(weekOf(new Date("2028-03-01T15:00:00Z")), "2028-02-28", "ano bissexto");
  assert.equal(previousWeek("2027-01-04"), "2026-12-28");
  assert.equal(secondsToNextWeek(new Date("2026-11-30T03:00:00Z")), 7 * 86_400);
  assert.equal(secondsToNextWeek(new Date("2026-12-07T02:59:59Z")), 1);
  for (let h = 0; h < 24 * 8; h += 5) { const s = secondsToNextWeek(new Date(Date.UTC(2026, 10, 26, h, 13, 7))); assert.ok(s >= 1 && s <= 7 * 86_400, `h=${h}: ${s}`); }
});

test("fronteira dos 90 dias: o dia exatamente no corte fica; um dia antes sai; no cron real isso vale todos os dias do ano", async () => {
  for (const hoje of ["2026-11-27", "2027-03-01", "2028-03-01", "2028-12-31"]) {
    const at = cronAt(hoje), corte = cutoffDay(at, RETENTION_DAYS), anterior = cutoffDay(at, RETENTION_DAYS + 1);
    const s = memoryStore(); s.rows.push(row(anterior), row(corte));
    const r = await runPurge(s, at);
    assert.equal(r.entries_deleted, 1, hoje); assert.deepEqual(s.rows.map((x) => x.day), [corte], hoje);
    const dias = (Date.parse(dayOf(at)) - Date.parse(corte)) / 86_400_000;
    assert.equal(dias, RETENTION_DAYS, "o dado mais antigo guardado tem exatamente 90 dias (promessa da política)");
  }
});

test("runPurge sem relógio explícito usa a hora atual e não lança", async () => {
  assert.deepEqual(Object.keys(await runPurge(memoryStore())).sort(), ["entries_deleted", "ip_hashes_cleared", "metrics_deleted", "rate_limits_deleted", "starts_deleted"]);
});
