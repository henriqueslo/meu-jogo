/* Desafio semanal com login do Google: uma participação por conta, sem cadastro.
 * O script do Google só carrega quando a pessoa pede o desafio (privacidade); o token só vive na memória da página. */
import { test, expect } from "@playwright/test";
import { GamePage } from "./pages/game.js";

test.use({ viewport: { width: 375, height: 812 } });
const cartao = (page) => page.getByRole("group", { name: /Desafio semanal/ });

test("o script do Google NÃO carrega na home nem no Modo rápido; só ao pedir o desafio, com o botão oficial no cartão", async ({ page }) => {
  let carregou = 0;
  const g = new GamePage(page);
  await g.stubOnlineApi({ google: { auto: false, carregou: () => carregou++ } });
  await g.open(); await g.typeName("Time Teste");
  await expect(cartao(page).getByRole("button", { name: /Jogar o desafio/ })).toBeEnabled();
  expect(carregou, "abrir a home não fala com o Google").toBe(0);
  await cartao(page).getByRole("button", { name: /Jogar o desafio/ }).click();
  const entrar = cartao(page).getByRole("button", { name: /Fazer login com o Google/ });
  await expect(entrar).toBeVisible();
  await expect(cartao(page)).toContainText(/não guardamos seu nome, foto nem e-mail/i);
  expect(carregou).toBe(1);
  await entrar.click();
  await expect(page.getByText(/Escolha 1 de 5/)).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }) + document.cookie)).not.toContain("tok:");      // o token não fica guardado
});

test("o envio ao ranking leva o login (id_token) e a conta só joga uma vez", async ({ page }) => {
  const g = new GamePage(page); let corpo = null;
  await g.stubOnlineApi();
  await page.route("**/api/v1/weekly/entries", (r) => { corpo = r.request().postDataJSON(); r.fulfill({ status: 201, json: { rank: 2, entry: {} } }); });
  await g.open(); await g.typeName("Time Teste");
  await page.getByRole("button", { name: /Jogar o desafio/ }).click();
  await g.draftAll();
  await page.getByRole("button", { name: /Disputar o Major/ }).click();
  await page.getByRole("button", { name: /Simular até o fim/ }).click();
  await page.getByRole("button", { name: /Enviar ao ranking/ }).click();
  await expect(page.locator("#daily-msg")).toContainText("Você está em #2 nesta semana");
  expect(corpo.id_token).toBe("tok:e2e"); expect(corpo.player_id).toBeUndefined();
  await page.getByRole("link", { name: /Minha LineUp/i }).click();
  await expect(cartao(page).getByRole("button", { name: /volta segunda/ })).toBeDisabled();
});

test("conta que já jogou nesta semana (em outro aparelho): avisa a posição e não abre o draft", async ({ page }) => {
  const g = new GamePage(page);
  await g.stubOnlineApi({ google: { me: { week: "2026-11-26", submitted: true, rank: 4 } } });
  await g.open(); await g.typeName("Time Teste");
  await page.getByRole("button", { name: /Jogar o desafio/ }).click();
  await expect(cartao(page).getByRole("status")).toContainText(/já jogou o desafio desta semana \(está em #4\)/);
  await expect(page.getByText(/Escolha 1 de 5/)).toBeHidden();
  await expect(cartao(page).getByRole("button", { name: /volta segunda/ })).toBeDisabled();
});

test("não há prêmio: nem botão de resgate nem promessa no cartão ou no ranking", async ({ page }) => {
  const g = new GamePage(page);
  await g.stubOnlineApi();
  await g.open();
  await expect(cartao(page)).toBeVisible();
  await expect(cartao(page)).not.toContainText(/prêmio|top 3/i);
  await expect(page.getByRole("button", { name: /Resgatar/ })).toHaveCount(0);
  await page.goto("/ranking.html");
  await expect(page.getByText(/Semana de/)).toBeVisible();
  await expect(page.locator("main")).not.toContainText(/prêmio|pódio/i);
});

test("sem o login configurado no servidor: avisa no cartão em vez de travar", async ({ page }) => {
  const g = new GamePage(page);
  await g.stubOnlineApi();
  await page.route("**/api/v1/weekly", (r) => r.fulfill({ json: { day: "2026-11-26", seed: 1, max_refreshes: 3, google_client_id: null } }));
  await g.open(); await g.typeName("Time Teste");
  await page.getByRole("button", { name: /Jogar o desafio/ }).click();
  await expect(cartao(page).getByRole("status")).toContainText(/login com Google do desafio ainda não está disponível/);
  await expect(page.getByText(/Escolha 1 de 5/)).toBeHidden();
});

test("login vencido no envio (401): pede o login de novo ali mesmo e reenvia", async ({ page }) => {
  const g = new GamePage(page); const tokens = [];
  await g.stubOnlineApi();
  await page.route("**/api/v1/weekly/entries", (r) => {
    tokens.push(r.request().postDataJSON().id_token);
    r.fulfill(tokens.length === 1 ? { status: 401, contentType: "application/problem+json", json: { type: "https://minhalineup.com/errors/login-required", detail: "login expirado" } } : { status: 201, json: { rank: 9, entry: {} } });
  });
  await g.open(); await g.typeName("Time Teste");
  await page.getByRole("button", { name: /Jogar o desafio/ }).click();
  await g.draftAll();
  await page.getByRole("button", { name: /Disputar o Major/ }).click();
  await page.getByRole("button", { name: /Simular até o fim/ }).click();
  await page.getByRole("button", { name: /Enviar ao ranking/ }).click();
  await expect(page.locator("#daily-msg")).toContainText("Você está em #9 nesta semana");
  expect(tokens).toHaveLength(2);
});
