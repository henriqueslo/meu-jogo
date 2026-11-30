/* Pacote "Desafio seguro" (R11): a página ficou aberta de um dia para o outro (ou a seed foi renovada). A pessoa não pode
 * ficar presa num 422 sem explicação: a tela busca o desafio de hoje e diz o que aconteceu. */
import { test, expect } from "@playwright/test";
import { GamePage } from "./pages/game.js";
import { saoPauloDay } from "../site/js/daily.js";

test.use({ viewport: { width: 375, height: 812 } });

/* ONTEM/HOJE: dias fixos no passado (a página "velha" sempre tem o dia errado para o relógio do navegador).
 * ABERTA: o desafio de hoje de verdade (a página está em dia ao carregar); NOVA: o desafio depois da virada. */
const ONTEM = { day: "2026-11-26", seed: 123456, max_refreshes: 3 };
const HOJE = { day: "2026-11-27", seed: 999, max_refreshes: 3 };
const ABERTA = { day: saoPauloDay(), seed: 123456, max_refreshes: 3 };
const NOVA = { day: "2099-01-01", seed: 999, max_refreshes: 3 };
const INVALIDO = { status: 422, contentType: "application/problem+json", json: { type: "https://minhalineup.com/errors/invalid-draft", title: "Invalid draft", status: 422, detail: "Draft não confere com o desafio de hoje: escolha fora da oferta." } };

/* `dias`: o que /daily devolve em cada chamada (a última se repete). */
async function preparar(page, dias, entradas = []) {
  const chamadas = { daily: 0 };
  await page.route("**/api/v1/daily", (r) => r.fulfill({ json: dias[Math.min(chamadas.daily++, dias.length - 1)] }));
  await page.route("**/api/v1/daily/leaderboard**", (r) => r.fulfill({ json: { day: "x", data: [] } }));
  let n = 0;
  await page.route("**/api/v1/daily/entries", (r) => r.fulfill(entradas[Math.min(n++, entradas.length - 1)]));
  return chamadas;
}

async function jogarDesafioAteOResultado(page) {
  const g = new GamePage(page);
  await g.open();
  await g.typeName("Time Teste");
  await page.getByRole("button", { name: /Jogar o desafio/ }).click();
  await g.draftAll();
  await page.getByRole("button", { name: /Disputar o Major/ }).click();
  await page.getByRole("button", { name: /Simular até o fim/ }).click();
  return g;
}

test("o servidor recusa o draft antigo (o dia virou): a tela explica, tira o botão de enviar e libera o desafio novo", async ({ page }) => {
  const c = await preparar(page, [ABERTA, NOVA], [INVALIDO]);       // a página abriu em dia; depois o servidor passa a ter outro desafio
  await jogarDesafioAteOResultado(page);
  const antes = c.daily;
  await page.getByRole("button", { name: /Enviar ao ranking/ }).click();
  await expect(page.locator("#daily-msg")).toContainText(/desafio foi renovado/i);
  await expect(page.locator("#daily-msg")).toContainText(/volte ao início/i);
  await expect(page.getByRole("button", { name: /Enviar ao ranking/ })).toHaveCount(0);
  expect(c.daily, "buscou o desafio de hoje de novo").toBeGreaterThan(antes);
  await page.getByRole("link", { name: /Minha LineUp/i }).click();
  await expect(page.getByRole("button", { name: /Jogar o desafio/ })).toBeEnabled();      // o de hoje ainda não foi jogado
});

test("sem o dia ter virado, um draft realmente inválido mantém o aviso de erro e o botão para tentar de novo", async ({ page }) => {
  await preparar(page, [ABERTA], [INVALIDO]);                                  // /daily devolve sempre o mesmo desafio
  await jogarDesafioAteOResultado(page);
  await page.getByRole("button", { name: /Enviar ao ranking/ }).click();
  await expect(page.locator("#daily-msg")).toContainText(/Não foi possível enviar/);
  await expect(page.getByRole("button", { name: /Enviar ao ranking/ })).toBeEnabled();
});

test("com a página aberta desde ontem, começar o desafio já pega o de hoje (sem esperar o servidor recusar)", async ({ page }) => {
  const c = await preparar(page, [ONTEM, HOJE], [{ status: 201, json: { rank: 3, entry: {} } }]);
  await jogarDesafioAteOResultado(page);
  expect(c.daily, "uma busca ao abrir a página e outra ao começar o desafio").toBe(2);
  await expect(page.locator("#results-content")).toContainText("Desafio diário · 2026-11-27");
  await page.getByRole("button", { name: /Enviar ao ranking/ }).click();
  await expect(page.locator("#daily-msg")).toContainText(/Você está em #3/);
});

test("se a busca do desafio de hoje falha, o jogo segue com o que já tinha (sem travar)", async ({ page }) => {
  let n = 0;
  await page.route("**/api/v1/daily", (r) => (n++ === 0 ? r.fulfill({ json: ONTEM }) : r.fulfill({ status: 500, json: {} })));
  await page.route("**/api/v1/daily/leaderboard**", (r) => r.fulfill({ json: { day: "x", data: [] } }));
  await jogarDesafioAteOResultado(page);
  await expect(page.locator("#results-content")).toContainText("Desafio diário · 2026-11-26");
});
