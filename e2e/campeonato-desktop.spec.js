/* Campeonato: sem o selo "seu time" (a cor do cartão já identifica), fase centrada em cima do card (desktop),
 * escalação dos participantes no draft e abaixo de "Sua campanha" (só desktop; no celular fica como era). */
import { test, expect } from "@playwright/test";
import { abrirSala, campeonato } from "./mp.js";

const DESK = { width: 1280, height: 900 }, CEL = { width: 375, height: 812 };
const escalados = (v) => {
  v.players[0].squad = { AWP: "Jog1", IGL: "Jog2" };
  v.players[1] = { ...v.players[1], picks: 3, ready: false, squad: { AWP: "s1mple", Entry: "b1t", Rifler: "electroNic" } };
  return v;
};

test("desktop, draft: a lista de jogadores mostra quem cada participante já escolheu", async ({ page }) => {
  await page.setViewportSize(DESK);
  await abrirSala(page, { view: escalados(campeonato({ phase: "draft", draftDone: false, picks: 2 })) });
  const lista = page.locator("#cup-players");
  await expect(lista.locator(".pl-lineup").nth(1)).toBeVisible();
  await expect(lista).toContainText("s1mple"); await expect(lista).toContainText("electroNic");
  await page.screenshot({ path: "test-results/desk-draft.png" });
});

test("celular, draft: continua só com nome e andamento", async ({ page }) => {
  await page.setViewportSize(CEL);
  await abrirSala(page, { view: escalados(campeonato({ phase: "draft", draftDone: false, picks: 2 })) });
  await expect(page.locator("#cup-players")).toContainText("elenco 3/5");
  await expect(page.locator(".pl-lineup").first()).toBeHidden();
});

test("desktop, rodada: fase centrada em cima do card, times escalados abaixo de 'Sua campanha', sem o selo 'seu time'", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(DESK);
  const v = campeonato({ script: ["V"] });
  v.players[0].squad = { AWP: "Jog1", IGL: "Jog2", Entry: "Jog3", Support: "Jog4", Rifler: "Jog5" };
  v.players[1].squad = { AWP: "s1mple", IGL: "Boombl4", Entry: "b1t", Support: "Perfecto", Rifler: "electroNic" };
  await abrirSala(page, { view: v });
  const card = page.locator(".card.mine").first(), titulo = page.locator(".cr-title .stage-label");
  await expect(card).toBeVisible();
  await expect(card.locator(".mine-tag")).toHaveCount(0);
  const [c, t] = [await card.boundingBox(), await titulo.boundingBox()];
  expect(t.y + t.height).toBeLessThanOrEqual(c.y + 1);
  const meioTitulo = await titulo.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); const b = r.getBoundingClientRect(); return b.x + b.width / 2; });
  expect(Math.abs(meioTitulo - (c.x + c.width / 2))).toBeLessThan(4);
  const times = page.locator(".cr-humanos");
  await expect(times).toBeVisible(); await expect(times).toContainText("Perfecto");
  const camp = await page.locator(".cr-camp .campaign").boundingBox();
  expect((await times.boundingBox()).y).toBeGreaterThan(camp.y + camp.height - 1);
  await page.screenshot({ path: "test-results/desk-rodada.png" });
});

test("celular, rodada: sem a lista de escalações", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(CEL);
  const v = campeonato({ script: ["V"] }); v.players[1].squad = { AWP: "s1mple" };
  await abrirSala(page, { view: v });
  await expect(page.locator(".card.mine").first()).toBeVisible();
  await expect(page.locator(".cr-humanos")).toBeHidden();
});
