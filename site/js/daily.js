/* Cliente da API do Desafio Semanal. Tudo opcional: se a API não existir
 * (deploy só estático) ou falhar, o jogo livre continua igual.
 * A semana vira na segunda 00:00 de Brasília. O login do Google (google-login.js) dá o "id_token" que vai nos POSTs;
 * ele nunca é guardado no navegador. Nomes internos ("daily", day) ficaram do tempo do desafio diário: "day" é a SEGUNDA da semana. */
const API = "/api/v1/weekly";

/* `fresh`: ignora o cache do navegador (a API deixa a seed 60 s em cache; depois da virada queremos a da semana nova já). */
export async function fetchDaily({ fresh = false } = {}) {
  try {
    const r = await fetch(API, { headers: { accept: "application/json" }, ...(fresh ? { cache: "no-store" } : {}) });
    if (!r.ok) return null;
    const j = await r.json();
    if (!Number.isInteger(j.seed) || !/^\d{4}-\d{2}-\d{2}$/.test(j.day)) return null;
    return j;
  } catch { return null; }
}

/* O dia no fuso de São Paulo. */
export function saoPauloDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
/* A semana do desafio (a data da segunda-feira), igual ao servidor. */
export function semanaDe(now = new Date()) {
  const meioDia = Date.parse(`${saoPauloDay(now)}T12:00:00Z`);
  return new Date(meioDia - ((new Date(meioDia).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}
/* A página ficou aberta de uma semana para a outra: o desafio que ela guardou já não é o desta semana. */
export const diaMudou = (daily, now = new Date()) => !!daily && daily.day !== semanaDe(now);

export function playedToday(week) { try { return localStorage.getItem("ml_played") === week; } catch { return false; } }
export function markPlayed(week) { try { localStorage.setItem("ml_played", week); } catch { /* sem storage: o servidor ainda bloqueia (409) */ } }

const postJson = async (path, body) => {
  try {
    const r = await fetch(`${API}/${path}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, status: r.status, ...j }
      : { ok: false, status: r.status, detail: j.detail ?? "Erro ao enviar.", slug: String(j.type ?? "").split("/").pop() };   // slug: o motivo (ex.: invalid-draft)
  } catch { return { ok: false, status: 0, detail: "Sem conexão com o servidor.", slug: "" }; }
};

/* Envia só as ESCOLHAS (com o login); o servidor re-simula e decide o resultado. */
export async function submitEntry({ teamName, style, draft, idToken }) {
  const r = await postJson("entries", { id_token: idToken, team_name: teamName, style, draft });
  return r.ok ? { ok: true, rank: r.rank, capped: !!r.rank_capped, entry: r.entry } : r;
}
/* A conta já começou / já jogou esta semana? (não grava nada) */
export const minhaSituacao = (idToken) => postJson("me", { id_token: idToken });
/* Começar o desafio: a tentativa da semana fica registrada nesta conta (começou, vale). */
export const comecarSemanal = (idToken) => postJson("start", { id_token: idToken });

/* O número da conta (sub) dentro do ID token, só para conferir na tela que o login de novo é da MESMA conta que começou.
 * Não confere assinatura (quem confere é o servidor); token que não é JWT devolve null. */
export function contaDoToken(token) {
  try {
    const p = String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(globalThis.atob(p + "=".repeat((4 - (p.length % 4)) % 4))).sub ?? null;
  } catch { return null; }
}

/* `fresh`: ignora o cache do navegador (a API deixa a resposta 30 s em cache; quem acabou de enviar quer se ver já). */
export async function fetchBoard(day, limit = 10, { fresh = false } = {}) {
  try {
    const r = await fetch(`${API}/leaderboard?week=${encodeURIComponent(day)}&limit=${limit}`, { headers: { accept: "application/json" }, ...(fresh ? { cache: "no-store" } : {}) });
    return r.ok ? (await r.json()).data : null;
  } catch { return null; }
}

import { ico } from "./icons.js";
/* A categoria do resultado, com ícone SVG (HTML pronto: só texto fixo). */
export const tierHTML = (t) => ({ 4: ico("gem") + " Perfeito", 3: ico("trophy") + " Campeão", 2: "Playoffs", 1: "Suíço" }[t] ?? "");
/* Até onde chegou (o 1º critério do ranking). Linha antiga sem fase cai na categoria. */
export const faseHTML = (r) => ({ 6: ico("gem") + " Perfeito", 5: ico("trophy") + " Campeão", 4: "Vice", 3: "Semifinal", 2: "Quartas", 1: "Suíço" }[r.fase] ?? tierHTML(r.tier));
const saldoTxt = (r) => (Number.isInteger(r.saldo) && r.fase ? ` · saldo ${r.saldo > 0 ? "+" : ""}${r.saldo}` : "");

/* Itens compactos do Top 5 da home (uma linha cada). `esc`: nomes de outros jogadores são dado não confiável. */
export function topFiveHTML(rows, esc) {
  const vagas = Array.from({ length: Math.max(0, 5 - rows.length) }, (_, i) => `<li class="vago"><b class="mono">#${rows.length + i + 1}</b><span class="t5-name">Vaga aberta</span><small>jogue o desafio</small></li>`);   // sempre 5 linhas: a altura não muda quando o ranking enche (sem salto de layout)
  return rows.slice(0, 5).map((r) => `<li><b class="mono">#${r.rank}</b><span class="t5-name">${esc(r.team_name)}</span><small>${faseHTML(r)} · ${r.wins}-${r.losses}</small></li>`).join("") + vagas.join("");
}

/* `esc` vem do ui.js: nomes de outros jogadores são dado não confiável. */
export { saldoTxt };
export function boardHTML(rows, esc) {
  if (!rows || !rows.length) return `<p style="color:var(--dim); font-size:13px;">Ainda ninguém no ranking desta semana.</p>`;
  return rows.map((r) => `<div class="card row" style="padding:8px 12px;">
    <span><b class="mono">#${r.rank}</b> ${esc(r.team_name)}
      <small style="color:var(--dim);"> · ${faseHTML(r)} · ${r.wins}-${r.losses}${saldoTxt(r)} · força ${r.forca}</small></span></div>`).join("");
}
