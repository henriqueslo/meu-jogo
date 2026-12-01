/* Pacote "lance e reconexão" (celular, 375 px): o botão de lance nunca fica "morto", a faixa de reconexão some quando
 * a conexão volta e clicar no logo no meio do leilão não larga a partida sem avisar. */
import { test, expect } from "@playwright/test";
import { leilao } from "./mp.js";

test.use({ viewport: { width: 375, height: 812 } });

/* Entra no leilão pelo link de convite. `aoReceber(ws, msg, log)` responde ao que o cliente mandar (menos o hello). */
async function entrar(page, aoReceber = () => {}) {
  const log = { bids: [], conexoes: 0, ws: null };
  await page.route("**/api/v1/auctions/ABC234", (r) => r.fulfill({ json: { exists: true } }));
  await page.routeWebSocket("**/api/v1/auctions/ABC234/ws", (ws) => {
    log.conexoes++; log.ws = ws;
    ws.onMessage((m) => {
      const msg = JSON.parse(String(m));
      if (msg.t === "hello") {
        ws.send(JSON.stringify({ t: "welcome", v: 1, slot: 0, token: "a".repeat(32), code: "ABC234" }));
        ws.send(JSON.stringify({ t: "state", ...leilao() }));
      } else { log.bids.push(msg); aoReceber(ws, msg, log); }
    });
  });
  await page.goto("/?leilao=ABC234");
  await page.getByLabel(/Seu nome de time/).fill("Meu Time");
  await page.getByRole("button", { name: /^Entrar no/ }).click();
  await expect(page.locator("#auction-root")).toBeVisible();
  return log;
}

const botao = (page) => page.getByRole("button", { name: /Dar lance/ });
const lance = async (page, valor) => { await page.getByLabel(/Seu lance/).fill(valor); };

test("R1: se o servidor recusa o lance (erro), o aviso aparece e o botão volta a funcionar para tentar de novo", async ({ page }) => {
  let n = 0;
  const log = await entrar(page, (ws) => { if (++n === 1) ws.send(JSON.stringify({ t: "error", code: "bad-phase", detail: "Não há leilão aberto para dar lance." })); });
  await lance(page, "30");
  await expect(botao(page)).toBeEnabled();
  await botao(page).click();
  await expect(page.locator("#room-notice")).toContainText("Não há leilão");
  await expect(botao(page)).toBeEnabled();                                   // não ficou morto
  await botao(page).click();
  await expect.poll(() => log.bids.length).toBe(2);
  expect(log.bids.map((b) => b.amount)).toEqual([30, 30]);
});

test("R1: o botão fica desabilitado enquanto espera a resposta (sem clique duplo) e a tecla Enter também funciona depois do erro", async ({ page }) => {
  const log = await entrar(page);                                            // o servidor de mentira não responde ao lance
  await lance(page, "30");
  await botao(page).click();
  await expect(botao(page)).toBeDisabled();
  await page.getByLabel(/Seu lance/).press("Enter");
  await page.getByRole("button", { name: /Passar/ }).click();                 // mesmo socket, na ordem: quando o "passar" chega, um 2º lance indevido já teria chegado
  await expect.poll(() => log.bids.some((m) => m.t === "pass")).toBe(true);
  expect(log.bids.filter((m) => m.t === "bid").length).toBe(1);
});

test("R1 + R3: lance clicado na queda da conexão não se perde em silêncio: avisa, o botão segue ativo e, na volta, o lance sai", async ({ page }) => {
  const log = await entrar(page);
  await lance(page, "30");
  log.ws.close({ code: 1011, reason: "queda" });
  await expect(page.locator("#room-notice")).toContainText("Reconectando");
  await botao(page).click();                                                 // clicou com a conexão caída
  expect(log.bids.length).toBe(0);
  await expect(page.locator("#room-notice")).toContainText(/sem conexão|reconect/i);
  await expect.poll(() => log.conexoes, { timeout: 8000 }).toBeGreaterThan(1);           // reconectou
  await expect(page.locator("#room-notice")).toHaveText("");                              // R3: a faixa some
  await expect(botao(page)).toBeEnabled();
  await botao(page).click();
  await expect.poll(() => log.bids.length).toBe(1);
  expect(log.bids[0]).toEqual({ t: "bid", amount: 30 });
});

test("R3: depois de reconectar a faixa 'Reconectando…' some sozinha, sem precisar clicar em nada", async ({ page }) => {
  const log = await entrar(page);
  log.ws.close({ code: 1011, reason: "queda" });
  await expect(page.locator("#room-notice")).toContainText("Reconectando");
  await expect.poll(() => log.conexoes, { timeout: 8000 }).toBeGreaterThan(1);
  await expect(page.locator("#room-notice")).toHaveText("");
});

test("R4: clicar no logo no meio do leilão pergunta antes; 'cancelar' mantém a pessoa no leilão", async ({ page }) => {
  await entrar(page);
  let mensagem = "";
  page.once("dialog", (d) => { mensagem = d.message(); d.dismiss(); });
  await page.locator("#logo-home").click();
  expect(mensagem).toMatch(/leilão/i);
  expect(mensagem).toMatch(/20 segundos/);
  await expect(page.locator("#screen-cup")).toHaveClass(/active/);
  await expect(page.locator("#auction-root")).toBeVisible();
});

test("R4: confirmando, volta à home (a sala fica guardada para 'voltar à sala')", async ({ page }) => {
  await entrar(page);
  page.once("dialog", (d) => d.accept());
  await page.locator("#logo-home").click();
  await expect(page.locator("#screen-cup")).not.toHaveClass(/active/);
});

test("R4: fora do leilão aberto (lobby) o logo continua saindo sem perguntar", async ({ page }) => {
  await page.route("**/api/v1/auctions/ABC234", (r) => r.fulfill({ json: { exists: true } }));
  await page.routeWebSocket("**/api/v1/auctions/ABC234/ws", (ws) => {
    ws.onMessage((m) => {
      if (JSON.parse(String(m)).t !== "hello") return;
      ws.send(JSON.stringify({ t: "welcome", v: 1, slot: 0, token: "a".repeat(32), code: "ABC234" }));
      ws.send(JSON.stringify({ t: "state", ...leilao({ phase: "lobby" }) }));
    });
  });
  await page.goto("/?leilao=ABC234");
  await page.getByLabel(/Seu nome de time/).fill("Meu Time");
  await page.getByRole("button", { name: /^Entrar no/ }).click();
  await expect(page.locator("#screen-cup")).toHaveClass(/active/);
  let perguntou = false;
  page.on("dialog", (d) => { perguntou = true; d.dismiss(); });
  await page.locator("#logo-home").click();
  await expect(page.locator("#screen-cup")).not.toHaveClass(/active/);
  expect(perguntou).toBe(false);
});
