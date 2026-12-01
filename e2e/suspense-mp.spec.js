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
