/* Suspense no campeonato: a etapa NOVA que chega pelo servidor é transmitida ao vivo; quem entra com a sala em andamento
 * não revê nada; a final só mostra o resultado depois da partida. */
import { test, expect } from "@playwright/test";
import { abrirSala, campeonato } from "./mp.js";

test.use({ viewport: { width: 375, height: 812 }, reducedMotion: "no-preference" });
const card = (page) => page.locator("#cup-content .card.mine");

test("entrar com a sala em andamento mostra o resultado direto, sem rever a transmissão", async ({ page }) => {
  await abrirSala(page, { view: campeonato({ script: ["V"] }) });
  await expect(card(page)).toBeVisible();
  await expect(card(page)).not.toHaveClass(/live/);
  await expect(page.getByRole("button", { name: /Próxima etapa/ })).toBeEnabled();
});

test("etapa nova: transmissão ao vivo com campanha e classificação cobertas; pular libera", async ({ page }) => {
  const sala = await abrirSala(page, { view: campeonato({ script: ["V"] }) });
  await expect(card(page)).toBeVisible();                    // o 1º estado já chegou: o que vier depois é etapa NOVA
  await sala.enviar(campeonato({ script: ["V", "V"], wins: 2 }));
  await expect(card(page)).toHaveClass(/live/);
  await expect(card(page).locator(".score").first()).toHaveText("0");
  await expect(page.locator("#cup-content .spoil-cover")).toHaveCount(3);
  await expect(page.getByRole("button", { name: /Próxima etapa/ })).toBeDisabled();
  await card(page).getByRole("button", { name: /Pular/ }).click();
  await expect(card(page)).not.toHaveClass(/live/);
  await expect(page.locator("#cup-content .spoil-cover")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Próxima etapa/ })).toBeEnabled();
});

test("final: o resultado do campeonato só aparece depois da partida ('Ver o resultado')", async ({ page }) => {
  const sala = await abrirSala(page, { view: campeonato({ script: ["V", "V", "V", "qf:V", "sf:V"], wins: 3 }) });
  await expect(card(page)).toBeVisible();                    // o 1º estado já chegou: o que vier depois é etapa NOVA
  await sala.enviar(campeonato({ phase: "done", script: ["V", "V", "V", "qf:V", "sf:V", "final:V"], status: "champion", wins: 3 }));
  await expect(card(page)).toHaveClass(/live/);
  await expect(page.locator(".result-hero")).toHaveCount(0);
  const ver = page.getByRole("button", { name: /Ver o resultado/ });
  await expect(ver).toBeDisabled();
  await card(page).getByRole("button", { name: /Pular/ }).click();
  await expect(ver).toBeEnabled();
  await ver.click();
  await expect(page.locator(".result-hero")).toBeVisible();
});

/* ---------------- espectador: quem já caiu continua vendo, sem spoiler ---------------- */
/* A etapa sem o jogador: o 1º jogo passa a ser do amigo (Rival FC, humano 1) contra um bot. */
const semMim = (v) => { const ev = v.events.at(-1); ev.matches[0] = { ...ev.matches[0], a: { name: "Rival FC", human: 1, forca: 88 } }; return v; };
const amigo = (page) => page.locator("#cup-content .card.amigo");

test("eliminado: assiste ao vivo ao jogo do amigo, com os outros jogos e a classificação cobertos", async ({ page }) => {
  const sala = await abrirSala(page, { view: campeonato({ script: ["D", "D", "D"], status: "eliminated", wins: 0, losses: 3 }) });
  await expect(page.locator("#cup-content .card").first()).toBeVisible();
  await sala.enviar(semMim(campeonato({ script: ["D", "D", "D", "V"], status: "eliminated", wins: 0, losses: 3 })));
  await expect(amigo(page)).toHaveClass(/live/);
  await expect(amigo(page).locator(".mine-tag")).toHaveText(/amigo/i);
  await expect(amigo(page).locator(".score").first()).toHaveText("0");
  await expect(page.getByRole("status").filter({ hasText: /acompanhe os amigos ao vivo/ })).toBeVisible();
  await expect(page.locator("#cup-content .spoil-cover")).toHaveCount(2);              // outros jogos + classificação
  await expect(page.getByRole("button", { name: /Próxima etapa/ })).toBeDisabled();
  await amigo(page).getByRole("button", { name: /Pular/ }).click();
  await expect(amigo(page)).not.toHaveClass(/live/);
  await expect(page.locator("#cup-content .spoil-cover")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Próxima etapa/ })).toBeEnabled();
});

test("eliminado: a final do amigo também é ao vivo, e o resultado só é liberado no fim", async ({ page }) => {
  const base = ["V", "D", "D", "D"];
  const sala = await abrirSala(page, { view: campeonato({ script: base, status: "eliminated", wins: 1, losses: 3 }) });
  await expect(page.locator("#cup-content .card").first()).toBeVisible();
  await sala.enviar(semMim(campeonato({ phase: "done", script: [...base, "qf:V", "sf:V", "final:V"], status: "eliminated", wins: 1, losses: 3,
    champion: { name: "Rival FC", human: 1, forca: 88 } })));
  await expect(amigo(page)).toHaveClass(/live/);
  await expect(page.locator(".result-hero")).toHaveCount(0);
  const ver = page.getByRole("button", { name: /Ver o resultado/ });
  await expect(ver).toBeDisabled();
  await amigo(page).getByRole("button", { name: /Pular/ }).click();
  await expect(ver).toBeEnabled();
  await ver.click();
  await expect(page.locator(".result-hero")).toBeVisible();
});

test("sem nenhum humano na etapa, o resultado aparece direto (nada a esconder)", async ({ page }) => {
  const sala = await abrirSala(page, { view: campeonato({ script: ["D", "D", "D"], status: "eliminated", wins: 0, losses: 3 }) });
  await expect(page.locator("#cup-content .card").first()).toBeVisible();
  const v = campeonato({ script: ["D", "D", "D", "V"], status: "eliminated", wins: 0, losses: 3 });
  v.events.at(-1).matches[0] = { ...v.events.at(-1).matches[0], a: { name: "Bot 77", human: null, forca: 80 } };
  await sala.enviar(v);
  await expect(page.locator("details.others summary")).toContainText(/Jogos da etapa/);
  await expect(page.locator("#cup-content .live")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Próxima etapa/ })).toBeEnabled();
});
