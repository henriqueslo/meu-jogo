/* Página do ranking completo do Desafio semanal (o "Ver mais" da home). Só leitura: pede a semana, as 50 primeiras posições
 * e o pódio da semana que fechou (quem ganhou o prêmio). */
import { fetchDaily, fetchBoard, tierHTML } from "./daily.js";
import { esc } from "./render.js";
import { diaCurto } from "./share-text.js";

const $ = (id) => document.getElementById(id);
const FALHA = "Não foi possível carregar o ranking agora. Tente de novo em instantes.";

const linha = (r) => `<li><b class="mono">#${r.rank}</b><span class="rk-name">${esc(r.team_name)}</span>
  <small>${tierHTML(r.tier)} · ${r.wins}-${r.losses} · força ${r.forca}</small></li>`;
/* A segunda-feira da semana anterior a `week` (YYYY-MM-DD). */
const semanaAnterior = (week) => new Date(Date.parse(`${week}T12:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
/* Domingo da semana: até quando vale o ranking. */
const domingo = (week) => new Date(Date.parse(`${week}T12:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);

async function podio(week) {
  const rows = await fetchBoard(week, 3);
  if (!rows?.length) return;
  $("rk-podio-title").textContent = `Pódio da semana de ${diaCurto(week)} (prêmio)`;
  $("rk-podio-list").innerHTML = rows.map(linha).join("");
  $("rk-podio").hidden = false;
}

async function init() {
  const daily = await fetchDaily();
  if (!daily) { $("rk-day").textContent = ""; $("rk-msg").textContent = FALHA; return; }
  $("rk-day").textContent = `Semana de ${diaCurto(daily.day)} a ${diaCurto(domingo(daily.day))} · fecha domingo 23:59 · todos jogam o mesmo baralho`;
  podio(semanaAnterior(daily.day));
  const rows = await fetchBoard(daily.day, 50, { fresh: true });
  if (rows === null) { $("rk-msg").textContent = FALHA; return; }
  if (!rows.length) { $("rk-msg").textContent = "Ainda ninguém no ranking desta semana. Seja o primeiro!"; return; }
  $("rk-list").innerHTML = rows.map(linha).join("");
}
init();
