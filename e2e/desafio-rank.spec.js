/* Pacote "custo": a posição no ranking tem teto (custa uma leitura de linha por participante à frente). Acima do teto a tela diz
 * "além do #100" em vez de um número exato. */
import { test, expect } from "@playwright/test";
import { GamePage } from "./pages/game.js";

test.use({ viewport: { width: 375, height: 812 } });

async function enviar(page, resposta) {
  const g = new GamePage(page);
  await g.stubOnlineApi({ board: [] });
  await page.route("**/api/v1/weekly/entries", (r) => r.fulfill({ status: 201, json: resposta }));
  await g.open();
  await g.typeName("Time Teste");
  await page.getByRole("button", { name: /Jogar o desafio/ }).click();
  await g.draftAll();
  await page.getByRole("button", { name: /Disputar o Major/ }).click();
  await page.getByRole("button", { name: /Simular até o fim/ }).click();
  await page.getByRole("button", { name: /Enviar ao ranking/ }).click();
}

test("posição dentro do teto: mostra o número exato", async ({ page }) => {
  await enviar(page, { rank: 6, entry: {} });
  await expect(page.locator("#daily-msg")).toContainText("Você está em #6 nesta semana");
});

test("posição acima do teto: diz 'além do #100' (sem inventar um número)", async ({ page }) => {
  await enviar(page, { rank: 101, rank_capped: true, entry: {} });
  await expect(page.locator("#daily-msg")).toContainText("Você ficou além do #100 nesta semana");
  await expect(page.locator("#daily-msg")).not.toContainText("#101");
});
