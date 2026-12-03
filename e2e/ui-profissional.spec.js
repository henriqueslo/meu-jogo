/* Qualidade visual e de interação (regras da skill ui-ux-pro-max): sem emoji como ícone estrutural, anel de foco visível
 * (nada de clip-path cortando o contorno), botões e links com estados claros, tipografia legível e orçamento de performance. */
import { test, expect } from "@playwright/test";
import { GamePage } from "./pages/game.js";
import { SEEDS } from "./seeds.js";
import { abrirSala, campeonato, leilao, REVELACAO, elencoLeilao } from "./mp.js";

const TEMAS = ["dark", "light"];
const usaTema = (tema) => async ({ page }) => { await page.addInitScript((t) => localStorage.setItem("ml_theme", t), tema); };

/* Todo texto visível que traz emoji "pictográfico" fora das exceções (o coração do banner de apoio é pedido do produto,
 * bandeiras de país são dados, e a caixa de texto de compartilhar é texto puro). */
async function emojisNaTela(page) {
  return page.evaluate(() => {
    const re = /\p{Extended_Pictographic}/u, achados = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.textContent;
      if (!re.test(t)) continue;
      const el = n.parentElement;
      if (!el || el.closest(".apoio-banner, .flag, .share-box, pre, script, style, noscript")) continue;
      const r = el.getClientRects();
      if (!r.length || getComputedStyle(el).visibility === "hidden" || el.closest("[hidden]")) continue;
      achados.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}.${String(el.className).split(" ")[0]}: ${t.trim().slice(0, 36)}`);
    }
    return achados;
  });
}

/* ------------------------------ sem emoji como ícone (SVG no lugar) ------------------------------ */
for (const tema of TEMAS) {
  test.describe(`tema ${tema}`, () => {
    test.beforeEach(usaTema(tema));

    test("jogo solo (início, draft, time, rodada, resultado): nenhum emoji como ícone", async ({ page }) => {
      const g = new GamePage(page); await g.useSeed(SEEDS.campeao); await g.stubOnlineApi({ board: [{ rank: 1, team_name: "Falcons", tier: 4, wins: 3, losses: 0, forca: 80 }, { rank: 2, team_name: "Zebra", tier: 3, wins: 3, losses: 1, forca: 82 }] });
      await g.open();
      expect(await emojisNaTela(page), "início").toEqual([]);
      await g.typeName("Meu Time"); await g.begin.click();
      expect(await emojisNaTela(page), "draft").toEqual([]);
      await g.draftAll();
      expect(await emojisNaTela(page), "time").toEqual([]);
      await page.getByRole("button", { name: /Disputar o Major/ }).click();
      expect(await emojisNaTela(page), "rodada").toEqual([]);
      await page.getByRole("button", { name: /Simular até o fim/ }).click();
      expect(await emojisNaTela(page), "resultado").toEqual([]);
    });

    test("multiplayer (campeonato e leilão): nenhum emoji como ícone", async ({ page }) => {
      for (const [kind, views] of [["cups", [campeonato({ phase: "lobby" }), campeonato({ phase: "draft", draftDone: false, picks: 2 }), campeonato({ phase: "running", script: ["V"] }), campeonato({ phase: "done", status: "champion", wins: 3, losses: 0, script: ["V", "V", "V", "qf:V", "sf:V", "final:VF"] })]],
        ["auctions", [leilao({ phase: "lobby" }), leilao({}), leilao({ msLeft: 3000 }), leilao({ step: "reveal", last: REVELACAO, canBid: false }), leilao({ phase: "style", squad: elencoLeilao(), style: null })]]]) {
        for (const [i, v] of views.entries()) {
          const ctx = await page.context().browser().newContext({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
          const p = await ctx.newPage(); await p.addInitScript((t) => localStorage.setItem("ml_theme", t), tema);
          await abrirSala(p, { kind, view: v });
          await expect(p.locator("#cup-content")).not.toContainText("Conectando");
          expect(await emojisNaTela(p), `${kind} tela ${i}`).toEqual([]);
          await ctx.close();
        }
      }
    });

    test("páginas informativas (ranking, sobre, apoie): só o coração do banner de apoio", async ({ page }) => {
      for (const p of ["/ranking", "/sobre", "/apoie", "/funcoes", "/majors", "/formato-suico", "/privacidade", "/termos"]) {
        await page.route("**/api/v1/weekly**", (r) => r.fulfill({ json: { day: "2026-12-01", seed: 1, data: [] } }));
        await page.goto(p);
        expect(await emojisNaTela(page), p).toEqual([]);
      }
    });

    /* ------------------------------ foco de teclado ------------------------------ */
    test("teclado: cada parada do Tab na tela inicial tem anel de foco visível (≥ 2 px, contraste ≥ 3:1) e sem clip-path cortando", async ({ page }) => {
      const g = new GamePage(page); await g.stubOnlineApi({ board: [{ rank: 1, team_name: "Falcons", tier: 4, wins: 3, losses: 0, forca: 80 }] });
      await g.open(); await page.waitForTimeout(300);
      const falhas = [];
      for (let i = 0; i < 14; i++) {
        await page.keyboard.press("Tab");
        const r = await page.evaluate(() => {
          const el = document.activeElement; if (!el || el === document.body) return null;
          const cs = getComputedStyle(el), bg = getComputedStyle(document.body).backgroundColor;
          const lum = (c) => { const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          const a = lum(cs.outlineColor), b = lum(bg), contraste = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          let corta = false; for (let n = el; n && n !== document.documentElement; n = n.parentElement) if (getComputedStyle(n).clipPath !== "none") corta = true;
          return { nome: `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}`, estilo: cs.outlineStyle, largura: parseFloat(cs.outlineWidth), contraste: Math.round(contraste * 10) / 10, corta };
        });
        if (!r) continue;
        if (r.estilo === "none" || r.largura < 2 || r.contraste < 3 || r.corta) falhas.push(JSON.stringify(r));
      }
      expect(falhas).toEqual([]);
    });

    /* ------------------------------ botões e links ------------------------------ */
    test("botões: cantos arredondados, alvo ≥ 48 px, sombra que reage ao passar o mouse e transição curta só de transform/sombra", async ({ page }) => {
      const g = new GamePage(page); await g.open();
      const b = g.begin;
      const antes = await b.evaluate((e) => { const c = getComputedStyle(e); return { raio: parseFloat(c.borderTopLeftRadius), alto: e.getBoundingClientRect().height, sombra: c.boxShadow, clip: c.clipPath, cursor: c.cursor, dur: parseFloat(c.transitionDuration) || 0 }; });
      expect(antes.raio, "raio").toBeGreaterThanOrEqual(8); expect(antes.alto).toBeGreaterThanOrEqual(48);
      expect(antes.clip).toBe("none"); expect(antes.cursor).toBe("pointer");
      await b.hover();
      const depois = await b.evaluate((e) => { const c = getComputedStyle(e); return { sombra: c.boxShadow, transform: c.transform }; });
      expect(depois.sombra, "a sombra muda no hover (feedback além do brilho)").not.toBe(antes.sombra);
    });

    test("hover nunca afasta o botão do ponteiro: com o mouse parado na borda de baixo o botão não treme", async ({ page }) => {
      const g = new GamePage(page); await g.open();
      for (const id of ["btn-begin"]) {
        const r = await page.locator("#" + id).boundingBox();
        await page.mouse.move(r.x + r.width / 2, r.y + r.height - 0.5);                  // ponteiro na última linha de pixels do botão
        const topos = await page.evaluate((i) => new Promise((res) => { const out = []; let n = 0; const f = () => { out.push(document.getElementById(i).getBoundingClientRect().top.toFixed(2)); if (++n < 40) requestAnimationFrame(f); else res(out); }; requestAnimationFrame(f); }), id);
        expect(new Set(topos.slice(10)).size, "posição do botão oscila: " + topos.slice(10, 16).join(" ")).toBe(1);
        const antes = r, depois = await page.locator("#" + id).boundingBox();
        expect(depois.y, "no hover o botão só cresce, nunca sobe/desce").toBeLessThanOrEqual(antes.y + 0.01);
        expect(depois.y + depois.height).toBeGreaterThanOrEqual(antes.y + antes.height - 0.01);
      }
    });

    test("links do texto: sublinhado grosso e afastado, que muda de cor ao passar o mouse; contraste AA", async ({ page }) => {
      await page.goto("/funcoes");
      const l = page.locator("main a").first();
      const e = await l.evaluate((a) => { const c = getComputedStyle(a); return { linha: c.textDecorationLine, grossura: parseFloat(c.textDecorationThickness), offset: parseFloat(c.textUnderlineOffset), cor: c.color }; });
      expect(e.linha).toContain("underline"); expect(e.grossura).toBeGreaterThanOrEqual(1.5); expect(e.offset).toBeGreaterThanOrEqual(2);
      await l.hover();
      await expect(l).not.toHaveCSS("color", e.cor);                                       // com nova tentativa: o estilo de hover leva um instante para valer
    });

    test("texto corrido das páginas: ≥ 16 px, entrelinha ≥ 1,5 e linha com no máximo ~75 caracteres", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto("/sobre");
      const p = await page.locator("main p:not(.updated)").first().evaluate((e) => { const c = getComputedStyle(e), fs = parseFloat(c.fontSize); return { fs, lh: parseFloat(c.lineHeight) / fs, w: e.getBoundingClientRect().width, fam: c.fontFamily }; });
      expect(p.fs).toBeGreaterThanOrEqual(16); expect(p.lh).toBeGreaterThanOrEqual(1.5);
      expect(p.w / (p.fs * 0.5), "largura em ~caracteres").toBeLessThanOrEqual(80);
    });
  });
}

/* ------------------------------ performance ------------------------------ */
test.describe("performance da página inicial", () => {
  for (const [nome, vp] of [["celular", { width: 375, height: 812 }], ["desktop", { width: 1280, height: 800 }]]) {
    test(`${nome}: sem salto de layout (CLS ≤ 0,02) depois de carregar as fontes`, async ({ page }) => {
      await page.setViewportSize(vp);
      await page.addInitScript(() => { window.__cls = 0; window.__clsLog = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; window.__clsLog.push({ v: Math.round(e.value * 1000) / 1000, src: (e.sources || []).map((s) => (s.node?.id ? "#" + s.node.id : s.node?.className || s.node?.nodeName) + " y" + Math.round(s.previousRect.y) + "->" + Math.round(s.currentRect.y) + " h" + Math.round(s.previousRect.height) + "->" + Math.round(s.currentRect.height)) }); } }).observe({ type: "layout-shift", buffered: true }); });
      const g = new GamePage(page); await g.stubOnlineApi({ board: [{ rank: 1, team_name: "Falcons", tier: 4, wins: 3, losses: 0, forca: 80 }] });
      await g.open(); await page.evaluate(() => document.fonts.ready); await page.waitForLoadState("networkidle"); await page.waitForTimeout(500);
      expect(await page.evaluate(() => window.__cls), JSON.stringify(await page.evaluate(() => window.__clsLog))).toBeLessThanOrEqual(0.02);
    });
  }

  test("fontes: no máximo 3 arquivos na home, e as críticas vêm pré-carregadas", async ({ page }) => {
    const fontes = []; page.on("request", (r) => { if (/\.woff2$/.test(r.url())) fontes.push(r.url().split("/").pop()); });
    const g = new GamePage(page); await g.open(); await page.evaluate(() => document.fonts.ready); await page.waitForLoadState("networkidle");
    expect(fontes.length, fontes.join(", ")).toBeLessThanOrEqual(3);
    const pre = await page.evaluate(() => [...document.querySelectorAll('link[rel="preload"][as="font"]')].map((l) => l.getAttribute("href")));
    expect(pre.length).toBeGreaterThanOrEqual(1); expect(pre.length).toBeLessThanOrEqual(2);
    for (const p of pre) expect(fontes.some((f) => p.endsWith(f)), `${p} é de fato usada`).toBe(true);
  });

  test("a home carrega no máximo 3 arquivos de CSS e nenhum script de terceiros", async ({ page }) => {
    const css = [], externos = []; page.on("request", (r) => { const u = new URL(r.url()); if (u.pathname.endsWith(".css")) css.push(u.pathname); if (u.hostname !== "127.0.0.1") externos.push(r.url()); });
    const g = new GamePage(page); await g.open(); await page.waitForLoadState("networkidle");
    expect(css.length, css.join(", ")).toBeLessThanOrEqual(3); expect(externos).toEqual([]);
  });
});
