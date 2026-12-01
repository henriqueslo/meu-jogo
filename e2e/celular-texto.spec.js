/* Texto legível no celular real (320 a 414 px): nenhuma palavra partida no meio, rótulos de botão em no máximo 2 linhas,
 * títulos de cartão numa linha e nenhum pedaço de código vazando para a tela (ex.: "${ico(...)}"). */
import { test, expect } from "@playwright/test";
import { GamePage } from "./pages/game.js";
import { SEEDS } from "./seeds.js";
import { abrirSala, campeonato, leilao } from "./mp.js";

const LARGURAS = [320, 360, 390, 414];

/* Palavras (só letras e números, 4+ letras) que o navegador partiu em duas linhas: quebra no meio da palavra. */
async function palavrasPartidas(page) {
  return page.evaluate(() => {
    const achados = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const el = n.parentElement;
      if (!el || el.closest("script,style,noscript,[hidden],.share-box,pre,.phase-overlay") || !el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
      const re = /[\p{L}\p{N}]{4,}/gu; let m;
      while ((m = re.exec(n.textContent))) {
        const r = document.createRange(); r.setStart(n, m.index); r.setEnd(n, m.index + m[0].length);
        if (new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size > 1) achados.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}: "${m[0]}"`);
      }
    }
    return achados;
  });
}

/* Botões e títulos de cartão com linhas demais (conta as linhas do TEXTO, não a altura mínima do botão). */
async function linhasDemais(page) {
  return page.evaluate(() => {
    const linhas = (el) => {
      const tops = new Set(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { if (!n.textContent.trim()) continue; const r = document.createRange(); r.selectNodeContents(n); for (const q of r.getClientRects()) tops.add(Math.round(q.top)); }
      return tops.size;
    };
    const achados = [];
    for (const el of document.querySelectorAll("button, .mode-card h3")) {
      if (!el.getClientRects().length || el.closest("[hidden], .phase-overlay") || el.id === "theme-toggle" || el.matches(".player-chip")) continue;
      const max = el.matches("h3") ? 1 : 2, n = linhas(el);
      if (n > max) achados.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} "${el.textContent.trim().slice(0, 40)}": ${n} linhas`);
    }
    return achados;
  });
}

const vazamentoDeCodigo = (page) => page.evaluate(() => /\$\{|\bico\(|undefined|\[object /.test(document.body.innerText));

for (const w of LARGURAS) {
  test.describe(`celular ${w}px`, () => {
    test.use({ viewport: { width: w, height: 740 } });

    test("início (com Desafio e Multiplayer): sem palavra partida, rótulos curtos e sem código vazando", async ({ page }) => {
      const g = new GamePage(page); await g.stubOnlineApi({ board: [{ rank: 1, team_name: "Falcons BR", tier: 4, wins: 3, losses: 0, forca: 81 }] });
      await g.open(); await expect(page.getByRole("button", { name: /Criar campeonato/ })).toBeVisible();
      expect(await palavrasPartidas(page), "palavras partidas").toEqual([]);
      expect(await linhasDemais(page), "linhas demais").toEqual([]);
      expect(await vazamentoDeCodigo(page)).toBe(false);
    });

    test("jogo solo (draft, time, rodada, resultado): sem palavra partida, rótulos curtos e sem código vazando", async ({ page }) => {
      const g = new GamePage(page); await g.useSeed(SEEDS.campeao); await g.stubOnlineApi({ board: [] });
      await g.open(); await g.typeName("Meu Time"); await g.begin.click();
      const telas = [["draft", async () => {}], ["time", async () => g.draftAll()],
        ["rodada", async () => page.getByRole("button", { name: /Disputar o Major/ }).click()],
        ["resultado", async () => page.getByRole("button", { name: /Simular até o fim/ }).click()]];
      for (const [nome, ir] of telas) {
        await ir(); await page.waitForTimeout(150);
        expect(await palavrasPartidas(page), `${nome}: palavras partidas`).toEqual([]);
        expect(await linhasDemais(page), `${nome}: linhas demais`).toEqual([]);
        expect(await vazamentoDeCodigo(page), `${nome}: código vazando`).toBe(false);
      }
    });

    test("multiplayer (lobby do campeonato, lance do leilão, resultado do campeonato): texto sem quebra ruim", async ({ page }) => {
      for (const [kind, view] of [["cups", campeonato({ phase: "lobby" })], ["auctions", leilao({})], ["cups", campeonato({ phase: "done", status: "champion", wins: 3, losses: 0, script: ["V", "V", "V", "qf:V", "sf:V", "final:VF"] })]]) {
        const ctx = await page.context().browser().newContext({ viewport: { width: w, height: 740 }, reducedMotion: "reduce" });
        const p = await ctx.newPage(); await abrirSala(p, { kind, view }); await expect(p.locator("#cup-content")).not.toContainText("Conectando");
        expect(await palavrasPartidas(p), `${kind}: palavras partidas`).toEqual([]);
        expect(await linhasDemais(p), `${kind}: linhas demais`).toEqual([]);
        expect(await vazamentoDeCodigo(p), `${kind}: código vazando`).toBe(false);
        await ctx.close();
      }
    });
  });
}
