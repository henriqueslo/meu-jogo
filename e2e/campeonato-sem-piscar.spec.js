/* Draft do campeonato: quando OUTRO jogador escolhe, só a lista "Jogadores" muda; o resto da tela não é refeito (antes piscava tudo). */
import { test, expect } from "@playwright/test";
import { abrirSala, campeonato } from "./mp.js";

test.use({ viewport: { width: 375, height: 812 } });

const marcar = (page) => page.evaluate(() => { document.getElementById("cup-offers").dataset.marca = "1"; });
const marcaFicou = (page) => page.evaluate(() => document.getElementById("cup-offers")?.dataset.marca === "1");

test("pick de outro jogador: atualiza só o andamento dele; as ofertas continuam as mesmas na tela", async ({ page }) => {
  const v = campeonato({ phase: "draft", draftDone: false, picks: 2 });
  v.players[1] = { ...v.players[1], picks: 1, ready: false };
  const sala = await abrirSala(page, { view: v });
  await expect(page.locator("#cup-players")).toContainText("elenco 1/5");
  await marcar(page);
  sala.enviar({ ...v, players: [v.players[0], { ...v.players[1], picks: 2 }] });
  await expect(page.locator("#cup-players")).toContainText("elenco 2/5");
  expect(await marcaFicou(page), "a tela do draft foi refeita por causa do pick de outro jogador").toBe(true);
});

test("o MEU pick ainda refaz o draft (novas ofertas, próxima escolha)", async ({ page }) => {
  const v = campeonato({ phase: "draft", draftDone: false, picks: 2 });
  v.players[1] = { ...v.players[1], picks: 1, ready: false };
  const sala = await abrirSala(page, { view: v });
  await expect(page.getByText("Escolha 3 de 5")).toBeVisible();
  await marcar(page);
  sala.enviar(campeonato({ phase: "draft", draftDone: false, picks: 3 }));
  await expect(page.getByText("Escolha 4 de 5")).toBeVisible();
  expect(await marcaFicou(page)).toBe(false);
});

test("sala de espera: alguém fica offline e só a lista muda", async ({ page }) => {
  const v = campeonato({ phase: "lobby" });
  const sala = await abrirSala(page, { view: v });
  await expect(page.locator("#cup-players")).toContainText("conectado");
  await page.evaluate(() => { document.getElementById("cup-copy").dataset.marca = "1"; });
  sala.enviar({ ...v, players: [v.players[0], { ...v.players[1], connected: false }] });
  await expect(page.locator("#cup-players")).toContainText("offline");
  expect(await page.evaluate(() => document.getElementById("cup-copy").dataset.marca)).toBe("1");
});
