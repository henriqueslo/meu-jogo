import { fakeGoogle } from "../google-fake.js";
/* Page Object do jogo: encapsula como se chega a cada tela, para os testes lerem como o usuário joga. */
export class GamePage {
  constructor(page) {
    this.page = page;
    this.nameInput = page.getByLabel(/Nome do seu time/);
    this.begin = page.getByRole("button", { name: /^Jogar agora/ });
    this.next = page.getByRole("button", { name: /→/ });                  // “Próxima rodada →”, “Semifinal →”…
    this.offers = page.locator("#lineup-offers button:not([disabled])");  // jogadores escolhíveis do draft
    this.undo = page.getByRole("button", { name: /Desfazer última escolha/ });
    this.share = page.getByRole("button", { name: /Compartilhar/ });
    this.playAgain = page.getByRole("button", { name: /Montar outro time/ });
    this.retry = page.getByRole("button", { name: /Tentar de novo com este time/ });
  }

  /* Simula o backend online (o Desafio, o Top 5 e o Multiplayer só aparecem se /api/v1/weekly responder). `board` = linhas do ranking. */
  async stubOnlineApi({ board = [], google = {} } = {}) {
    await fakeGoogle(this.page, google);                                 // login do Google de mentira (automático)
    await this.page.route("**/api/v1/weekly", (r) => r.fulfill({ json: { day: "2026-11-26", seed: 123456, max_refreshes: 3, google_client_id: "e2e.apps.googleusercontent.com" } }));
    await this.page.route("**/api/v1/weekly/leaderboard**", (r) => r.fulfill({ json: { day: "2026-11-26", data: board } }));
  }

  /* Fixa a seed do jogo livre (o jogo a sorteia com crypto.getRandomValues num Uint32Array de 1 posição):
   * com a seed fixa, o draft e o torneio são idênticos a cada execução. Ver e2e/seeds.js. */
  async useSeed(seed) {                      // seed única, ou uma LISTA: 1ª partida, 2ª partida (retry)…
    await this.page.addInitScript((seeds) => {
      const list = [].concat(seeds); let i = 0;
      const orig = crypto.getRandomValues.bind(crypto);
      crypto.getRandomValues = (a) => (a instanceof Uint32Array && a.length === 1 ? ((a[0] = list[Math.min(i++, list.length - 1)]), a) : orig(a));
    }, seed);
  }

  /* Do início até a primeira tela de rodada, com a seed dada. */
  async playWithSeed(seed) {
    await this.useSeed(seed);
    await this.open(); await this.startFreePlay(); await this.draftAll();
    await this.page.getByRole("button", { name: /Disputar o Major/ }).click();
  }

  async open() { await this.page.goto("/"); }

  async typeName(name = "Meu Time") { await this.nameInput.fill(name); }

  async startFreePlay(name) { await this.typeName(name); await this.begin.click(); }

  async draftAll() {
    for (let i = 0; i < 5; i++) await this.offers.first().click();
    await this.page.getByRole("heading", { name: /Sua LineUp está pronta/i }).waitFor();
  }

  async chooseStyle(label = /Tático/) {
    await this.page.getByRole("radio", { name: label }).click();
    await this.page.getByRole("button", { name: /Disputar o Major/ }).click();
  }

  /* Avança etapa por etapa até a tela de resultado, chamando `onStep` a cada tela nova. */
  async playToResults(onStep = async () => {}) {
    for (let i = 0; i < 15; i++) {
      await onStep(i);
      if (await this.page.locator("#screen-results.active").count()) return;
      await this.next.click();
    }
    await this.page.locator("#screen-results.active").waitFor();
  }
}

/* Mede a tela ativa. Roda dentro da página. */
export function measureActiveScreen() {
  const vis = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const label = (e) => (e.id ? "#" + e.id : (e.textContent || e.placeholder || e.tagName).trim().slice(0, 32));
  const scope = document.querySelector(".screen.active") ?? document.body;
  const targets = [...scope.querySelectorAll("button, input, [role=radio]")].filter(vis);
  const small = targets.map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.height < 44 || r.width < 44)
    .map(({ e, r }) => `${label(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  const tiny = [];
  for (const e of scope.querySelectorAll("*")) {
    if (!vis(e)) continue;
    const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
    const fs = parseFloat(getComputedStyle(e).fontSize);
    if (own && fs < 12) tiny.push(`${label(e)} ${fs}px`);
  }
  return { overflowX: document.documentElement.scrollWidth - window.innerWidth, small, tiny: [...new Set(tiny)] };
}
