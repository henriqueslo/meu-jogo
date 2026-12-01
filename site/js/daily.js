/* Cliente da API do Desafio do Dia. Tudo opcional: se a API não existir
 * (deploy só estático) ou falhar, o jogo livre continua igual. */
const API = "/api/v1/daily";
let memoryId = null;

/* `fresh`: ignora o cache do navegador (a API deixa a seed 60 s em cache; depois da meia-noite queremos a de hoje já). */
export async function fetchDaily({ fresh = false } = {}) {
  try {
    const r = await fetch(API, { headers: { accept: "application/json" }, ...(fresh ? { cache: "no-store" } : {}) });
    if (!r.ok) return null;
    const j = await r.json();
    if (!Number.isInteger(j.seed) || !/^\d{4}-\d{2}-\d{2}$/.test(j.day)) return null;
    return j;
  } catch { return null; }
}

/* O dia do desafio, no fuso de São Paulo (vira à meia-noite do Brasil, como no servidor). */
export function saoPauloDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
/* A página ficou aberta de um dia para o outro: o desafio que ela guardou já não é o de hoje. */
export const diaMudou = (daily, now = new Date()) => !!daily && daily.day !== saoPauloDay(now);

/* Identidade anônima: UUID aleatório do navegador. Não é conta e não carrega dado pessoal. */
export function playerId() {
  try {
    let id = localStorage.getItem("ml_player_id");
    if (!id) { id = crypto.randomUUID(); localStorage.setItem("ml_player_id", id); }
    return id;
  } catch { return (memoryId ??= crypto.randomUUID()); }
}

export function playedToday(day) { try { return localStorage.getItem("ml_played") === day; } catch { return false; } }
export function markPlayed(day) { try { localStorage.setItem("ml_played", day); } catch { /* sem storage: servidor ainda bloqueia (409) */ } }

/* Envia só as ESCOLHAS; o servidor re-simula e decide o resultado. */
export async function submitEntry({ teamName, style, draft }) {
  try {
    const r = await fetch(`${API}/entries`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ player_id: playerId(), team_name: teamName, style, draft }),
    });
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, rank: j.rank, capped: !!j.rank_capped, entry: j.entry }
      : { ok: false, status: r.status, detail: j.detail ?? "Erro ao enviar.", slug: String(j.type ?? "").split("/").pop() };   // slug: o motivo (ex.: invalid-draft)
  } catch { return { ok: false, status: 0, detail: "Sem conexão com o servidor." }; }
}

/* `fresh`: ignora o cache do navegador (a API deixa a resposta 30 s em cache; quem acabou de enviar quer se ver já). */
export async function fetchBoard(day, limit = 10, { fresh = false } = {}) {
  try {
    const r = await fetch(`${API}/leaderboard?day=${encodeURIComponent(day)}&limit=${limit}`, { headers: { accept: "application/json" }, ...(fresh ? { cache: "no-store" } : {}) });
    return r.ok ? (await r.json()).data : null;
  } catch { return null; }
}

import { ico } from "./icons.js";
/* A categoria do resultado, com ícone SVG (HTML pronto: só texto fixo). */
export const tierHTML = (t) => ({ 4: ico("gem") + " Perfeito", 3: ico("trophy") + " Campeão", 2: "Playoffs", 1: "Suíço" }[t] ?? "");

/* Itens compactos do Top 5 da home (uma linha cada). `esc`: nomes de outros jogadores são dado não confiável. */
export function topFiveHTML(rows, esc) {
  const vagas = Array.from({ length: Math.max(0, 5 - rows.length) }, (_, i) => `<li class="vago"><b class="mono">#${rows.length + i + 1}</b><span class="t5-name">Vaga aberta</span><small>jogue o desafio</small></li>`);   // sempre 5 linhas: a altura não muda quando o ranking enche (sem salto de layout)
  return rows.slice(0, 5).map((r) => `<li><b class="mono">#${r.rank}</b><span class="t5-name">${esc(r.team_name)}</span><small>${tierHTML(r.tier)} · ${r.wins}-${r.losses}</small></li>`).join("") + vagas.join("");
}

/* `esc` vem do ui.js: nomes de outros jogadores são dado não confiável. */
export function boardHTML(rows, esc) {
  if (!rows || !rows.length) return `<p style="color:var(--dim); font-size:13px;">Ainda ninguém no ranking de hoje.</p>`;
  return rows.map((r) => `<div class="card row" style="padding:8px 12px;">
    <span><b class="mono">#${r.rank}</b> ${esc(r.team_name)}
      <small style="color:var(--dim);"> · ${tierHTML(r.tier)} · ${r.wins}-${r.losses} · força ${r.forca}</small></span></div>`).join("");
}
