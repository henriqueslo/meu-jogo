/* Carregamento real da home em Chromium com rede e CPU de celular simulados (CDP). Servidor local (HTTP/1.1, sem
 * rede de verdade): os números absolutos são PESSIMISTAS (a Cloudflare serve em HTTP/2+ e do edge perto do usuário);
 * o que vale é a COMPARAÇÃO entre as variantes e entre os cenários. Uso: node page-timing.cjs <pasta do repo> */
const { createRequire } = require("node:module");
const req = createRequire(process.argv[2] + "/package.json");
const { chromium } = req("@playwright/test");
const BASE = "http://localhost:8799";
const PERFIS = {
  "celular 4G lento (1,6 Mbps · 150 ms · CPU 4x)": { latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8, cpu: 4 },
  "celular 4G bom (9 Mbps · 60 ms · CPU 2x)": { latency: 60, down: 9e6 / 8, up: 4e6 / 8, cpu: 2 },
};
const MODULOS = ["engine", "cup", "parts", "data", "share", "moderation", "net", "render", "daily", "session", "theme", "auction"];
const med = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function uma(browser, perfil, { preload = false, quente = false }) {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  if (preload) await page.route(BASE + "/", async (route) => {
    const r = await route.fetch(); let html = await r.text();
    html = html.replace("</title>", "</title>\n" + MODULOS.map((m) => `<link rel="modulepreload" href="/js/${m}.js">`).join("\n"));
    await route.fulfill({ response: r, body: html });
  });
  if (!quente) await page.route("**/api/**", (r) => r.fulfill({ status: 404, json: {} }));   // (interceptar desliga o cache HTTP: na 2ª visita não se intercepta)          // isola a página (a API tem a própria medição)
  const cdp = await ctx.newCDPSession(page);
  await page.addInitScript(() => {
    window.__lcp = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
  });
  const carrega = async () => {
    await page.goto(BASE + "/", { waitUntil: "load" });
    await page.getByRole("button", { name: /^Jogar agora/ }).waitFor();
    await page.waitForTimeout(400);
    return page.evaluate(() => {
      const nav = performance.getEntriesByType("navigation")[0], paint = Object.fromEntries(performance.getEntriesByType("paint").map((p) => [p.name, p.startTime]));
      const res = performance.getEntriesByType("resource");
      const js = res.filter((r) => r.initiatorType === "script" || /\/js\//.test(r.name) || r.initiatorType === "other" && /\.js/.test(r.name));
      return {
        fcp: paint["first-contentful-paint"], lcp: window.__lcp, dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd,
        ultimoJs: Math.max(0, ...js.map((r) => r.responseEnd)), reqs: res.length + 1,
        bytes: res.reduce((s, r) => s + (r.transferSize || 0), 0) + nav.transferSize, daCache: res.filter((r) => r.transferSize === 0).length,
      };
    });
  };
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: perfil.latency, downloadThroughput: perfil.down, uploadThroughput: perfil.up });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: perfil.cpu });
  let m = await carrega();
  if (quente) m = await carrega();                                                     // 2ª visita, mesma sessão (cache do navegador)
  await ctx.close();
  return m;
}

(async () => {
  const browser = await chromium.launch();
  for (const [nome, perfil] of Object.entries(PERFIS)) {
    console.log(`\n=== ${nome}`);
    console.log("variante                         FCP    LCP   último JS   load   req   KB baixados  (mediana de 5)");
    for (const [rot, o] of [["atual · 1ª visita", {}], ["+ modulepreload · 1ª visita", { preload: true }], ["atual · 2ª visita (cache)", { quente: true }], ["(sem 2ª visita c/ preload)", null]]) {
      if (!o) continue; const rs = []; for (let i = 0; i < 5; i++) rs.push(await uma(browser, perfil, o));
      const f = (k) => Math.round(med(rs.map((r) => r[k])));
      console.log(`${rot.padEnd(30)} ${String(f("fcp")).padStart(5)} ${String(f("lcp")).padStart(6)} ${String(f("ultimoJs")).padStart(9)} ${String(f("load")).padStart(7)} ${String(f("reqs")).padStart(5)} ${String(Math.round(f("bytes") / 1024)).padStart(8)}      (da cache: ${f("daCache")})`);
    }
  }
  await browser.close();
})();
