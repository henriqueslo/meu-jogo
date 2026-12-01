/* Quantas chamadas /api/* (cada uma = 1 invocação do Worker, e algumas escrevem no D1) uma visita gera. */
const { createRequire } = require("node:module");
const req = createRequire(process.argv[2] + "/package.json");
const { chromium } = req("@playwright/test");
const BASE = "http://localhost:8799";
(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  const page = await ctx.newPage(); let calls = [];
  page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/")) calls.push(`${r.method()} ${u.pathname}${u.search ? "?…" : ""}`); });
  const resumo = (t) => { const c = {}; for (const x of calls) c[x] = (c[x] ?? 0) + 1; console.log(`${t}: ${calls.length} chamada(s) ${JSON.stringify(c)}`); calls = []; };
  await page.goto(BASE + "/"); await page.getByRole("button", { name: /^Jogar agora/ }).waitFor(); await page.waitForTimeout(800);
  resumo("1) abrir a home (visita nova)");
  await page.reload(); await page.getByRole("button", { name: /^Jogar agora/ }).waitFor(); await page.waitForTimeout(800);
  resumo("2) recarregar a home (cache do navegador)");
  await page.getByLabel(/Nome do seu time/).fill("Teste");
  await page.getByRole("button", { name: /^Jogar agora/ }).click();
  for (let i = 0; i < 5; i++) await page.locator("#lineup-offers button:not([disabled])").first().click();
  await page.getByRole("button", { name: /Disputar o Major/ }).click();
  await page.getByRole("button", { name: /Simular até o fim/ }).click();
  await page.waitForTimeout(500); resumo("3) jogar uma partida solo inteira");
  page.on("dialog", (d) => d.accept());
  for (let i = 0; i < 3; i++) { await page.locator("#logo-home").click(); await page.getByRole("button", { name: /^Jogar agora/ }).waitFor(); await page.waitForTimeout(500); }
  resumo("4) voltar à home pelo logo (3 vezes)");
  const p2 = await ctx.newPage(); const c2 = [];
  p2.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.startsWith("/api/")) c2.push(`${r.method()} ${u.pathname.replace(/[A-Z0-9]{6}/, ":code")}`); });
  await p2.goto(BASE + "/?leilao=ABC234"); await p2.waitForTimeout(1500);
  console.log(`5) abrir um link de convite: ${c2.length} chamada(s) ${JSON.stringify(c2)}`);
  await browser.close();
})();
