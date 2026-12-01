/* Suspense: a partida do jogador é "transmitida ao vivo". Enquanto rola, NADA revela o resultado (placar 0×0, mapas e campanha cobertos,
 * botão de avançar travado); dá para pular; com "reduzir movimento" o resultado vem na hora (coberto pelos outros testes). */
import { test, expect } from "@playwright/test";
import { GamePage } from "./pages/game.js";
import { SEEDS } from "./seeds.js";

test.use({ viewport: { width: 375, height: 812 }, reducedMotion: "no-preference" });

const card = (page) => page.locator("#sim-content .card.mine");

test("durante a partida: placar 0×0, mapas e campanha cobertos, 'ao vivo' e avançar travado", async ({ page }) => {
  const g = new GamePage(page); await g.playWithSeed(SEEDS.campeao);
  await expect(card(page)).toHaveClass(/live/);
  await expect(card(page).locator(".ao-vivo")).toBeVisible();
  await expect(card(page).locator(".score").first()).toHaveText("0");
  await expect(card(page).locator(".maprow").first()).toHaveCSS("visibility", "hidden");
  await expect(page.locator("#sim-content .spoil-cover").first()).toBeVisible();
  await expect(page.locator("#sim-content .spoil .spoil-body").first()).toHaveCSS("visibility", "hidden");
  await expect(g.next).toBeDisabled();
});

test("pular revela o resultado: cartão final, campanha visível e botão liberado", async ({ page }) => {
  const g = new GamePage(page); await g.playWithSeed(SEEDS.campeao);
  await card(page).getByRole("button", { name: /Pular/ }).click();
  await expect(card(page)).not.toHaveClass(/live/);
  await expect(card(page).locator(".ao-vivo")).toHaveCount(0);
  await expect(page.locator("#sim-content .spoil-cover")).toHaveCount(0);
  await expect(page.getByRole("region", { name: /Sua campanha/ })).toContainText("1-0");
  await expect(g.next).toBeEnabled();
  await expect(page.locator("#live-announce")).toContainText(/Vitória|Derrota/);
});

test("sem pular: a transmissão termina sozinha dentro do tempo e libera a próxima rodada", async ({ page }) => {
  const g = new GamePage(page); await g.playWithSeed(SEEDS.campeao);
  await expect(g.next).toBeEnabled({ timeout: 15000 });
  await expect(card(page)).not.toHaveClass(/live/);
});

test("avançar de etapa sempre recomeça o suspense (e o resultado antigo não vaza)", async ({ page }) => {
  const g = new GamePage(page); await g.playWithSeed(SEEDS.campeao);
  await card(page).getByRole("button", { name: /Pular/ }).click();
  await g.next.click();
  await expect(card(page)).toHaveClass(/live/);
  await expect(card(page).locator(".score").first()).toHaveText("0");
});

test("'Simular até o fim' durante a transmissão vai direto ao resultado", async ({ page }) => {
  const g = new GamePage(page); await g.playWithSeed(SEEDS.campeao);
  await page.getByRole("button", { name: /Simular até o fim/ }).click();
  await expect(page.locator(".result-hero")).toBeVisible();
});

test("não desloca a página: a altura do cartão não muda ao revelar (CLS)", async ({ page }) => {
  const g = new GamePage(page); await g.playWithSeed(SEEDS.campeao);
  const h0 = (await card(page).boundingBox()).height;
  await card(page).getByRole("button", { name: /Pular/ }).click();
  await expect(card(page)).not.toHaveClass(/live/);
  const h1 = (await card(page).boundingBox()).height;
  expect(Math.abs(h1 - h0)).toBeLessThanOrEqual(2);
});
