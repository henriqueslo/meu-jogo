/* Camada de interface. Toda a regra do jogo vive em engine.js; aqui só há DOM.
 * REGRA DE OURO: todo texto dinâmico em HTML passa por esc(). */
import { ROLES } from "./data.js";
import {
  newSeed, Draft, actionsToLog, resolveSquad, styleAdvice,
  sanitizeTeamName, createTournament, DESAFIO_REGRAS, advance, tournamentMvp, summarize,
} from "./engine.js";
import {
  SITE_URL, squadStrength, strengthHTML, styleCardHTML, ADVICE,
  campaignStatusText, campaignPanelHTML, heroOutcome, journeyHTML,
} from "./parts.js";
import { shareResult, prepareShare } from "./share.js";
import { iniciarTema } from "./theme.js";
import { ico } from "./icons.js";
import { fetchDaily, fetchBoard, submitEntry, playedToday, markPlayed, boardHTML, topFiveHTML, diaMudou, minhaSituacao, comecarSemanal, contaDoToken } from "./daily.js";
import { botaoGoogle } from "./google-login.js";
import { esc, flagEmoji, slotHTML, draftSlotsHTML, papelNovo, offersHTML, lineupById } from "./render.js";
import { moderateName, NAME_BLOCKED_MESSAGE } from "./moderation.js";
import { openCup, openAuction, createCup, createAuction, closeCup, podeIrParaHome } from "./cup.js";
import { adoptActive, inRoomFlag, roomExists, resolveRoomKind, validCode, normalizeCode } from "./net.js";
import { loadActive, clearActive, kindLabel } from "./session.js";
import { soloShare, dailyShare, diaCurto } from "./share-text.js";
import { matchCardHTML, spoilHTML, playLive, revelaCapas, reduzido } from "./suspense.js";

const DEFAULT_STYLE = "tatico";           // já vem selecionado: o jogador só decide se quiser mudar
const $ = (id) => document.getElementById(id);
iniciarTema($("theme-toggle"));

/* ------------------------------- Estado ------------------------------- */
const state = {
  teamName: "", style: DEFAULT_STYLE, seed: 0,
  draft: null,        // Draft (engine): fonte única de ofertas, escolhas, atualizações e desfazer
  squad: {},          // role -> dados resolvidos pelo engine (derivado de draft.picks)
  mode: "free", daily: null,
  idToken: null,      // login do Google do desafio semanal: SÓ na memória desta página (nunca em cookie ou localStorage)
  tournament: null, shareData: null, shareText: "",
  journey: [],        // o que aconteceu com o jogador em cada etapa (painel de campanha e resultado)
};

function showScreen(id) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $(id).classList.add("active");
  window.scrollTo({ top: 0 });
}

/* ------------------------------- Draft ------------------------------- */
function syncDraft() {
  const antes = state.squad;
  state.squad = resolveSquad(state.draft.picks, { partial: true });
  $("slots").innerHTML = draftSlotsHTML(state.squad, papelNovo(antes, state.squad));
  const filled = Object.keys(state.squad).length;
  $("draft-progress").textContent = filled < 5 ? `Escolha ${filled + 1} de 5` : "LineUp completa!";
  $("btn-roll").style.display = filled < 5 ? "" : "none";
  $("btn-undo").hidden = !state.draft.canUndo;
}

function showOffers() {
  $("lineup-offers").innerHTML = offersHTML(state.draft.offers.map(lineupById), state.squad);
  const btn = $("btn-roll"), hint = $("refresh-hint"), n = state.draft.refreshesLeft;
  btn.disabled = n <= 0;
  btn.innerHTML = n <= 0 ? "Sem atualizações — escolha um jogador" : `${ico("dice")} Atualizar Lineups (${n} restante${n > 1 ? "s" : ""})`;
  hint.textContent = n <= 0 ? "Você usou as 3 atualizações do jogo. Escolha um dos jogadores acima pra seguir." : "As atualizações valem para o jogo inteiro, não para cada vaga.";
}

$("btn-roll").addEventListener("click", () => {
  if (state.draft.refreshesLeft <= 0) return;
  state.draft.refresh();
  showOffers();
});

/* Delegação: um único listener para todos os chips (sem handlers inline). */
$("lineup-offers").addEventListener("click", (e) => {
  const chip = e.target.closest(".player-chip");
  if (!chip || chip.disabled) return;
  // Só IDs vão para o Draft; o rating é resolvido pelo engine (nunca vem do DOM).
  try { state.draft.pick(chip.dataset.lineup, chip.dataset.nick); } catch { return; }
  syncDraft();
  if (state.draft.done) { $("lineup-offers").innerHTML = ""; goToTeamScreen(); } else showOffers();
});

/* Desfazer: o Draft reproduz tudo menos a última escolha — voltam as MESMAS ofertas de antes. */
function undoPick() {
  if (!state.draft.canUndo) return;
  state.draft.undo();
  showScreen("screen-draft");
  syncDraft(); showOffers();
}
$("btn-undo").addEventListener("click", undoPick);
$("btn-undo-team").addEventListener("click", undoPick);

/* ------------------------------ Início ------------------------------ */
const nameInput = $("team-name-input");

/* Quem escolhe o nome é a pessoa: não há nome padrão. Só voltamos o último nome que ela mesma usou. */
const NAME_KEY = "ml_name";
function loadName() {
  try { const v = sanitizeTeamName(localStorage.getItem(NAME_KEY) || ""); return v.length >= 2 ? v : ""; } catch { return ""; }
}
function saveName(name) { try { localStorage.setItem(NAME_KEY, name); } catch { /* sem storage: só não lembra */ } }
nameInput.value = loadName();
nameInput.addEventListener("focus", () => nameInput.select());      // tocar no campo e digitar já troca a sugestão

/* Os botões nunca ficam "mortos": clicar sem nome explica e leva o foco ao campo. */
function showNameError(msg, field = nameInput, errId = "name-error") { $(errId).textContent = msg; field.focus(); }

function requireName({ online, field = nameInput, errId = "name-error" }) {
  const clean = sanitizeTeamName(field.value);
  if (clean.length < 2) { showNameError("Dê um nome ao seu time para começar (2 a 24 caracteres: letras, números, espaço . _ -).", field, errId); return null; }
  if (online && !moderateName(clean).ok) { showNameError(NAME_BLOCKED_MESSAGE + (field === nameInput ? " (O jogo livre aceita qualquer nome.)" : ""), field, errId); return null; }
  saveName(clean);
  return clean;
}

/* Só o que depende do estado: o Desafio semanal concluído nesta semana. */
function refreshStartControls() {
  const played = !!state.daily && playedToday(state.daily.day);
  $("btn-daily").disabled = played;
  $("btn-daily").textContent = played ? "Concluído · volta segunda" : "Jogar o desafio";
}

/* Mostra a home e atualiza o que muda com o tempo: o Desafio (já feito hoje?) e o Top 5 (alguém acabou de entrar?). */
/* Aviso no topo da home (ex.: leilão cancelado). Texto puro: nada vira HTML. */
function mostrarAviso(a) {
  const box = $("home-notice"); if (!box) return;
  const ok = a && typeof a.titulo === "string";
  box.hidden = !ok;
  if (ok) { box.querySelector("b").textContent = a.titulo; box.querySelector("span").textContent = a.detalhe ?? ""; }
}
function showHome(aviso) {
  showScreen("screen-start");
  mostrarAviso(aviso);
  refreshStartControls();
  refreshTop5();
}

function beginGame(mode = "free") {
  const name = requireName({ online: mode === "daily" });
  if (!name) return;
  $("name-error").textContent = "";
  state.teamName = name;
  state.mode = mode === "daily" && state.daily ? "daily" : "free";
  state.seed = state.mode === "daily" ? state.daily.seed : newSeed();
  state.draft = new Draft(state.seed);
  state.style = DEFAULT_STYLE;
  showScreen("screen-draft");
  syncDraft(); showOffers();
}

$("btn-begin").addEventListener("click", () => beginGame("free"));
$("btn-daily").addEventListener("click", () => jogarSemanal());
nameInput.addEventListener("input", () => { $("name-error").textContent = ""; });
nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") beginGame("free"); });

/* ------------------------- Time / estilo ------------------------- */
function selectStyle(style) {
  state.style = style;
  document.querySelectorAll(".style-opt").forEach((o) => {
    const on = o.dataset.style === style;
    o.classList.toggle("sel", on);
    o.setAttribute("aria-checked", on ? "true" : "false");
  });
}

/* Força do time, cartas de estilo e sugestão: site/js/parts.js (as mesmas telas do campeonato). */

function goToTeamScreen() {
  showScreen("screen-team");
  const st = squadStrength(state.squad), sugerido = styleAdvice(st.nivel);
  $("team-final").innerHTML = ROLES.map((r) => `<div class="slot filled">${slotHTML(r, state.squad[r])}</div>`).join("");
  $("team-strength").innerHTML = strengthHTML(st);
  document.querySelectorAll(".style-opt").forEach((o) => { o.innerHTML = styleCardHTML(o.dataset.style, o.dataset.style === sugerido); });
  $("style-advice").textContent = ADVICE[st.nivel];
  selectStyle(state.style);                       // o padrão (Tático) continua marcado; a sugestão é só uma etiqueta
}

document.querySelectorAll(".style-opt").forEach((opt) => {
  opt.addEventListener("click", () => selectStyle(opt.dataset.style));
  opt.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); opt.click(); } });
});

$("btn-start").addEventListener("click", () => {
  const squad = resolveSquad(state.draft.picks); // mesma validação que o servidor fará
  state.tournament = createTournament({ teamName: state.teamName, squad, style: state.style, seed: state.seed, regras: state.mode === "daily" ? DESAFIO_REGRAS : null });   // desafio = modo difícil (igual ao servidor)
  state.journey = [];
  showScreen("screen-sim");
  step();
});

/* Para quem já conhece o jogo: simula tudo que falta e vai direto ao resultado (a campanha continua registrada). */
$("btn-skip").addEventListener("click", () => {
  cancelLive();
  while (advanceTournament()) { /* avança até o fim */ }
  renderResults();
});


/* --------------------------- Simulação --------------------------- */
let matchId = 0;

/* ---- Campanha do jogador: o que aconteceu com ELE em cada etapa (alimenta o painel e o resultado) ---- */
const STAGE_NAME = { qf: "Quartas de final", sf: "Semifinal", final: "Grande final" };

function recordJourney(ev) {
  if (!["swiss", "qf", "sf", "final"].includes(ev.type)) return;
  const mine = ev.results.find((r) => r.a.isUser || r.b.isUser);
  if (!mine) return;                                       // o jogador não jogou nesta etapa
  const youA = mine.a.isUser, res = mine.res;
  state.journey.push({
    phase: ev.type, stage: ev.type === "swiss" ? `Rodada ${ev.round}` : STAGE_NAME[ev.type],
    opponent: (youA ? mine.b : mine.a).nome, won: !!res.winner.isUser, bo: mine.bo,
    score: youA ? `${res.winsA}×${res.winsB}` : `${res.winsB}×${res.winsA}`,
    maps: res.maps.map((m) => (youA ? [m.map, m.a, m.b, m.ot] : [m.map, m.b, m.a, m.ot])),
  });
}

/* Avança uma etapa do torneio e registra a campanha do jogador. */
function advanceTournament() {
  const ev = advance(state.tournament);
  if (ev) recordJourney(ev);
  return ev;
}

/* O painel e as frases da campanha são os mesmos do campeonato (site/js/parts.js). */
function campaignHTML() {
  const t = state.tournament, you = t.teams.find((x) => x.isUser);
  const next = { qf: "quartas de final", sf: "semifinal", final: "grande final" }[t.phase];
  return campaignPanelHTML({
    record: `${you.wins}-${you.losses}`, journey: state.journey,
    status: campaignStatusText({ champion: t.champion === you, eliminated: t.eliminated.includes(you), outAt: you.outAt, qualified: t.qualified.includes(you), next, wins: you.wins, losses: you.losses }),
  });
}

/* A etapa: o jogo do jogador inteiro; os outros recolhidos (ou abertos, se ele nem jogou). */
function roundHTML(results, live = false) {
  const isMine = (r) => r.a.isUser || r.b.isUser;
  const mine = results.filter(isMine), others = results.filter((r) => !isMine(r));
  const row = ({ a, b, res }) => `<li><span class="${res.winner === a ? "w" : ""}">${esc(a.nome)}</span><b class="mono">${res.winsA}×${res.winsB}</b><span class="${res.winner === b ? "w" : ""}">${esc(b.nome)}</span></li>`;
  const label = mine.length ? `Ver os outros ${others.length} ${others.length === 1 ? "jogo" : "jogos"}` : `Jogos da etapa (${others.length})`;
  const outros = others.length ? `<details class="others"${mine.length ? "" : " open"}><summary>${label}</summary><ul>${others.map(row).join("")}</ul></details>` : "";
  return renderRoundHTML(mine, live) + (live && outros ? spoilHTML(outros, "Os outros jogos aparecem quando a sua partida terminar") : outros);
}

/* Partida no formato do suspense (site/js/suspense.js): vencedor "A"/"B" e mapas simples. */
const liveMatch = ({ a, b, res, bo }) => ({
  a: { nome: a.nome, isUser: a.isUser }, b: { nome: b.nome, isUser: b.isUser }, bo,
  winsA: res.winsA, winsB: res.winsB, winner: res.winner === a ? "A" : "B", minha: a.isUser ? "A" : "B",
  maps: res.maps.map((m) => ({ map: m.map, a: m.a, b: m.b, ot: m.ot || 0 })),
});

function renderRoundHTML(results, live = false) {
  const ordered = [...results].sort((x, y) => (x.a.isUser || x.b.isUser ? 0 : 1) - (y.a.isUser || y.b.isUser ? 0 : 1));
  return ordered.map((r, i) => {
    const { a, b, res } = r, mid = "match-" + ++matchId, mine = a.isUser || b.isUser;
    return matchCardHTML(liveMatch(r), { mine, mid, live: live && mine, delay: i * 70, details: matchDetailsHTML(a, b, res) });
  }).join("");
}
function matchDetailsHTML(a, b, res) {
  const all = [...res.matchStats.A.map((s) => ({ ...s, teamNome: a.nome })), ...res.matchStats.B.map((s) => ({ ...s, teamNome: b.nome }))]
    .sort((x, y) => y.impact - x.impact);
  return `<div style="font-size:12px; color:var(--dim); margin-bottom:6px;">Ranking de K/D da partida (estatísticas simuladas)</div>` +
    all.map((p, i) => `<div class="row" style="font-size:12px; padding:3px 0;">
      <span>${i + 1}. <span class="flag">${flagEmoji(p.pais)}</span><b>${esc(p.nick)}</b> <span style="color:var(--dim);">(${esc(p.teamNome)})</span></span>
      <span class="mono">${p.kills}/${p.deaths}</span></div>`).join("");
}

$("sim-content").addEventListener("click", (e) => {
  if (e.target.closest("[data-details]")) return; // cliques dentro do painel não fecham
  const card = e.target.closest("[data-toggle]");
  if (!card) return;
  const el = $(card.dataset.toggle + "-details");
  if (el) el.style.display = el.style.display === "none" ? "block" : "none";
});

const STAGES = {
  qf: ["Quartas de final · Bo3", "Semifinal →", "Playoffs", "Quartas de final", "Bo3 · quem perder está eliminado"],
  sf: ["Semifinal · Bo3", "Grande final →", "Playoffs", "Semifinal", "Bo3 · a um passo da decisão"],
  final: ["Grande Final · Bo5", "Ver resultado final →", "É a decisão", "Grande Final", "Bo5 · vale o título do Major"],
};


/* Suspense: a partida do jogador é transmitida aos poucos; o que revelaria o resultado fica coberto até o fim. */
let liveToken = 0, liveCtl = null;
function cancelLive() { liveToken++; liveCtl?.skip(); liveCtl = null; }
const cobre = (html, txt) => spoilHTML(html, txt);

function startLive(cont, btn, results, aoFim) {
  const card = cont.querySelector("[data-live]");
  if (!card) return aoFim?.();
  const r = results.find((x) => x.a.isUser || x.b.isUser), meu = liveMatch(r), my = ++liveToken;
  btn.disabled = true;
  liveCtl = playLive(card, meu, { onDone: () => {
    if (my !== liveToken) return;
    liveCtl = null; btn.disabled = false; revelaCapas(cont);
    const [eu, ele] = r.a.isUser ? [r.res.winsA, r.res.winsB] : [r.res.winsB, r.res.winsA];
    const live = $("live-announce"); if (live) live.textContent = (r.res.winner.isUser ? "Vitória " : "Derrota ") + eu + " a " + ele + " contra " + (r.a.isUser ? r.b.nome : r.a.nome) + ".";
    aoFim?.();
  } });
}

function step() {
  cancelLive();
  const t = state.tournament, cont = $("sim-content"), btn = $("btn-next"), skip = $("btn-skip");
  const ev = advanceTournament();
  const live = !!ev && !reduzido() && ["swiss", "qf", "sf", "final"].includes(ev.type) && ev.results.some((x) => x.a.isUser || x.b.isUser);
  const camp = () => (live ? cobre(campaignHTML(), "Sua campanha atualiza quando a partida terminar") : campaignHTML());
  btn.hidden = false;
  btn.onclick = step;
  if (!ev) return renderResults();
  skip.hidden = ev.type === "final";                   // na final o botão principal já leva ao resultado

  if (ev.type === "swiss") {
    // Sem overlay no suíço (5 rodadas): o painel de campanha diz onde o jogador está.
    cont.innerHTML = `<div class="stage-label" data-fase="swiss">Primeira Fase (formato suíço) · Rodada ${ev.round}</div>
      ${camp()}${roundHTML(ev.results, live)}
      ${(p => live ? cobre(p, "") : p)(`<p style="color:var(--dim); font-size:13px;">Classificados até agora: ${t.qualified.length}/8 · Eliminados: ${t.eliminated.length}/8</p>`)}`;
    btn.textContent = t.active.length > 0 ? "Próxima rodada →" : "Ver seed dos playoffs →";
  } else if (ev.type === "seed") {
    cont.innerHTML = `<div class="stage-label" data-fase="seed">Playoffs · Chaveamento (Bo3 até a final Bo5)</div>${campaignHTML()}` +
      ev.seeds.map((x, i) => `<div class="bracket-match"><span>#${i + 1} seed</span><span class="${x.isUser ? "you" : ""}">${esc(x.nome)} (força ${x.forca})</span></div>`).join("");
    btn.textContent = "Começar quartas de final →";
    playPhase("Fim da Primeira Fase", "Playoffs definidos", "Os 8 classificados vão ao mata-mata");
  } else {
    const [label, next, k, title, sub] = STAGES[ev.type];
    cont.innerHTML = `<div class="stage-label" data-fase="${ev.type}">${label}</div>${camp()}${roundHTML(ev.results, live)}`;
    btn.textContent = next;
    if (ev.type === "final") btn.onclick = renderResults;
    playPhase(k, title, sub, ev.type === "final");     // só o mata-mata tem transição
  }
  if (live) startLive(cont, btn, ev.results);
  window.scrollTo({ top: 0 });                         // nova etapa começa no topo; a barra de ação continua à vista
}

/* --------------------- Transição de fase (overlay) --------------------- */
let phaseTimer = null;
function playPhase(kicker, title, sub, gold) {
  const ov = $("phase-overlay");
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  $("phase-kicker").textContent = kicker;
  const tEl = $("phase-title");
  tEl.textContent = title;
  tEl.classList.toggle("gold", !!gold);
  $("phase-sub").textContent = sub || "";
  clearTimeout(phaseTimer);
  ov.classList.remove("out");
  void ov.offsetWidth;
  ov.classList.add("show");
  const fechar = () => {
    clearTimeout(phaseTimer);
    ov.classList.add("out");
    setTimeout(() => ov.classList.remove("show", "out"), 300);
    ov.onclick = null;
  };
  ov.onclick = fechar;
  phaseTimer = setTimeout(fechar, 900);
}

/* ------------------------------ Resultado ------------------------------ */
/* Um texto por modo (site/js/share-text.js): o desafio semanal leva a semana e a posição no ranking (depois de enviar). */
function buildShareText(s) {
  const dados = { team: s.teamName, wins: s.wins, losses: s.losses, perfeito: s.perfeito, champion: s.isChampion, playoffs: s.wasInPlayoffs, url: SITE_URL, lineup: ROLES.map((r) => ({ papel: r, nick: state.squad[r].nick })) };
  return state.mode === "daily" && state.daily
    ? dailyShare({ ...dados, day: state.daily.day, rank: state.dailyRank?.rank ?? null, capped: !!state.dailyRank?.capped })
    : soloShare(dados);
}

/* ------------------------- Resultado: a história do torneio ------------------------- */
/* O herói e a jornada vêm de site/js/parts.js (os mesmos do campeonato). */
function heroFor(s, you) {
  const lost = [...state.journey].reverse().find((j) => !j.won);            // último jogo perdido
  return heroOutcome({ perfeito: s.perfeito, champion: s.isChampion, cleanPlayoffs: s.cleanPlayoffs, outAt: you.outAt, wins: s.wins, losses: s.losses, lost });
}

/* Convites no pico de engajamento — só quando os modos online existem e o nome é aceito nele. */
function nextStepsHTML() {
  if (!state.daily || !moderateName(state.teamName).ok) return "";
  const daily = state.mode !== "daily" && !playedToday(state.daily.day);
  return `<section class="next-steps" role="region" aria-label="E agora?">
    <h3>E agora?</h3>
    <p>Chame amigos para um campeonato${daily ? " ou entre no desafio da semana, em que todos jogam o mesmo baralho" : ""}.</p>
    <div class="next-actions">
      <button class="secondary" id="btn-next-cup" type="button">${ico("trophy")} Criar campeonato</button>
      ${daily ? '<button class="secondary" id="btn-next-daily" type="button">' + ico("calendar") + ' Desafio semanal</button>' : ""}
    </div></section>`;
}

function renderResults() {
  cancelLive();
  showScreen("screen-results");
  const t = state.tournament, s = summarize(t), you = t.teams.find((x) => x.isUser);
  const hero = heroFor(s, you);
  let html = `<section class="result-hero ${hero.cls}"><h2>${hero.icon ? ico(hero.icon) : ""}${esc(hero.title)}</h2><p>${esc(hero.sub)}</p></section>`;
  html += '<div class="result-cols"><div class="result-col">' + journeyHTML(state.journey);
  html += `<div class="stage-label">Sua lineup · força ${you.forca}</div><div class="slots">` +
    ROLES.map((r) => `<div class="slot filled">${slotHTML(r, state.squad[r], false)}</div>`).join("") + `</div>`;
  html += '</div><div class="result-col">';
  html += nextStepsHTML();
  html += `<div class="stage-label">Campeão do Major</div><div class="card row"><b>${esc(t.champion.nome)}</b><span style="color:var(--dim);">força ${t.champion.forca}</span></div>`;

  const mvp = tournamentMvp(t);
  if (mvp) {
    const kd = mvp.deaths > 0 ? (mvp.kills / mvp.deaths).toFixed(2) : mvp.kills.toFixed(2);
    html += `<div class="stage-label">MVP do campeonato</div><div class="card row">
      <div><span class="flag">${flagEmoji(mvp.pais)}</span><b>${esc(mvp.nick)}</b> ${mvp.isUser ? '<span style="color:var(--t); font-size:12px;">(seu time)</span>' : ""}
        <div style="color:var(--dim); font-size:12px;">${esc(mvp.teamNome)} · ${esc(mvp.papel)}</div></div>
      <div class="mono" style="text-align:right;">${mvp.kills}/${mvp.deaths}<div style="color:var(--dim); font-size:12px;">K/D ${kd} · ${mvp.maps} mapas</div></div></div>`;
  }

  state.shareText = buildShareText(s);
  const d = new Date();
  state.shareData = {
    nome: you.nome,
    modo: [d.getDate(), d.getMonth() + 1, d.getFullYear()].map((n, i) => String(n).padStart(i < 2 ? 2 : 4, "0")).join("/"),
    wins: s.wins, losses: s.losses, perfeito: s.perfeito, isChampion: s.isChampion,
    resultadoCurto: s.perfeito ? "💎 MAJOR PERFEITO" : s.isChampion ? "🏆 CAMPEÃO DO MAJOR" : s.wasInPlayoffs ? "PLAYOFFS" : "ELIMINADO NO SUÍÇO",
    resultadoSub: s.perfeito ? "campeão sem perder um único mapa" : s.isChampion ? (s.cleanPlayoffs ? "invicto nos playoffs" : "") : s.wasInPlayoffs ? "eliminado antes da final" : "",
    lineup: ROLES.map((r) => ({ papel: r, nick: state.squad[r].nick })),
  };
  // textContent no lugar de "strip": exibe o texto fielmente, sem interpretar HTML.
  html += `<div class="stage-label">Texto para compartilhar</div><div class="share-box" id="share-box"></div>`;
  html += '</div></div>';
  $("results-content").innerHTML = html;
  $("share-box").textContent = state.shareText;

  // Ações na barra fixa: Compartilhar é a principal (no desafio, a principal é enviar ao ranking).
  const daily = state.mode === "daily";
  $("btn-share").className = daily ? "secondary" : "primary";
  prepareShare(state.shareData);                           // a imagem do card já fica pronta antes do toque
  $("btn-share").onclick = (e) => shareResult(e.currentTarget, state.shareData, state.shareText);
  $("btn-retry").hidden = daily;                           // no desafio cada um joga uma vez: nada de tentar de novo nem outro time
  $("btn-restart").innerHTML = daily ? "Voltar ao início" : ico("plus") + " Montar outro time";
  $("btn-submit-daily")?.remove();
  if (daily) dailySection();

  $("btn-next-cup")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    const r = await createAndOpenCup(state.teamName);
    if (!r.ok) { e.currentTarget.disabled = false; document.querySelector(".next-steps p").textContent = r.detail; }
  });
  $("btn-next-daily")?.addEventListener("click", () => { nameInput.value = state.teamName; showHome(); jogarSemanal(); });
}

/* Tentar de novo com ESTE time: mesmo elenco, nova simulação (nova seed). Volta à tela do time, onde dá para trocar o estilo. */
$("btn-retry").addEventListener("click", () => {
  if (state.mode === "daily") return;
  state.seed = newSeed();
  state.journey = []; state.tournament = null;
  goToTeamScreen();
});

$("btn-restart").addEventListener("click", () => {
  state.tournament = null; state.draft = null; state.style = DEFAULT_STYLE;
  showHome();
});

/* ------------------------ Desafio semanal (login com Google) ------------------------ */
/* Uma participação por conta Google por semana. O login só acontece aqui (os outros modos não pedem nada): o botão oficial do
 * Google aparece no cartão do desafio, e o token que volta fica só na memória (state.idToken). */
const msgSemanal = (txt) => { const m = $("weekly-msg"); m.textContent = txt; m.hidden = !txt; };
async function entrarComGoogle(alvo, aviso) {
  if (state.idToken) return state.idToken;
  if (!state.daily?.google_client_id) { aviso("O login com Google do desafio ainda não está disponível. Tente mais tarde."); return null; }
  alvo.hidden = false;
  try { state.idToken = await botaoGoogle(alvo.querySelector("[data-gsi]"), state.daily.google_client_id); }
  catch (e) { aviso(e.message); return null; }
  finally { alvo.hidden = true; }
  return state.idToken;
}
const loginHome = () => entrarComGoogle($("weekly-login"), msgSemanal);

/* "Jogar o desafio": nome válido → login → confere se a conta já começou/jogou nesta semana → registra a tentativa → joga.
 * Começou, vale: sair no meio não devolve a tentativa, e o resultado vai sozinho ao ranking no fim. */
const JA_COMECOU = "Esta conta já usou a tentativa do desafio desta semana. O próximo abre segunda.";
async function jogarSemanal() {
  if (!requireName({ online: true })) return;
  $("name-error").textContent = "";
  await renovarDesafio();
  msgSemanal("");
  const token = await loginHome(); if (!token) return;
  const eu = await minhaSituacao(token);
  if (!eu.ok) { if (eu.status === 401) state.idToken = null; msgSemanal(`Não foi possível entrar: ${eu.detail}`); return; }
  if (eu.submitted) {
    markPlayed(state.daily.day); refreshStartControls();
    msgSemanal(`Esta conta já jogou o desafio desta semana${eu.rank ? ` (está em #${eu.rank})` : ""}. O próximo abre segunda.`);
    return;
  }
  if (eu.started) { markPlayed(state.daily.day); refreshStartControls(); msgSemanal(JA_COMECOU); return; }
  const r = await comecarSemanal(token);
  if (!r.ok) {
    if (r.status === 401) state.idToken = null;
    if (r.status === 409) { markPlayed(state.daily.day); refreshStartControls(); msgSemanal(r.slug === "already-started" ? JA_COMECOU : r.detail); }
    else msgSemanal(`Não foi possível começar: ${r.detail}`);
    return;
  }
  markPlayed(state.daily.day);                                   // começou: a home já mostra "volta segunda" mesmo se sair no meio
  state.contaSemanal = contaDoToken(token);
  beginGame("daily");
}

/* O Desafio, o Top 5 e o Multiplayer só aparecem se a API responder; sem backend o Modo rápido segue normal. */
async function initDaily() {
  state.daily = await fetchDaily();
  if (!state.daily) { for (const id of ["daily-card", "multi-block", "daily-board-start"]) $(id).hidden = true; return; }   // sem backend: só o Modo rápido
  refreshStartControls();
  refreshTop5();
}

/* A página pode ter ficado aberta de uma semana para a outra: o desafio guardado já não é o desta semana. Busca o atual (sem cache)
 * e atualiza o que depende dele. `force`: busca mesmo sem a virada (o servidor disse que o draft não confere).
 * Devolve true se o desafio mudou (semana ou seed). */
async function renovarDesafio({ force = false } = {}) {
  if (!state.daily || (!force && !diaMudou(state.daily))) return false;
  const d = await fetchDaily({ fresh: true });
  if (!d) return false;
  const mudou = d.day !== state.daily.day || d.seed !== state.daily.seed;
  state.daily = d;
  if (mudou) { top5At = 0; refreshStartControls(); refreshTop5(); }
  return mudou;
}

/* O Top 5 só aparece se houver gente (e ocupa pouco espaço). Recarrega a cada volta à home. */
/* A API deixa o ranking 30 s em cache: pedir de novo a cada volta à home só gasta cota. Só pede antes disso logo depois
 * de a pessoa enviar o desafio (aí quer se ver já). */
const TOP5_MS = 30_000;
let top5At = 0, top5Dirty = false;
async function refreshTop5() {
  if (!state.daily) return;
  if (!top5Dirty && Date.now() - top5At < TOP5_MS) return;
  const fresh = top5Dirty; top5Dirty = false; top5At = Date.now();
  const rows = await fetchBoard(state.daily.day, 5, { fresh });
  $("top5-list").removeAttribute("aria-busy");
  if (rows && rows.length) {
    $("top5-list").innerHTML = topFiveHTML(rows, esc);
    $("daily-board-start").hidden = false;
  } else $("daily-board-start").hidden = true;                      // ninguém no ranking (ou falhou): some, em vez de ficar com o esqueleto
}

function dailySection() {
  const box = document.createElement("div");
  box.innerHTML = `<div class="stage-label">Desafio semanal · semana de ${esc(diaCurto(state.daily.day))}</div>
    <p id="daily-msg" role="status" style="color:var(--dim); font-size:13px;">Enviando sua lineup ao ranking… O servidor refaz o draft e a simulação: o resultado vale para todos.</p>
    <div id="result-login" class="gsi-box" hidden><p>Seu login expirou. Entre de novo com a <strong>mesma conta Google</strong> que começou o desafio para enviar:</p><div data-gsi></div></div>
    <div id="daily-board"></div>`;
  $("results-content").appendChild(box);
  /* O envio é automático: terminou, vai para o ranking (o que foi, foi). O botão só aparece se o envio falhar (rede, login). */
  const btn = document.createElement("button");
  btn.className = "primary"; btn.id = "btn-submit-daily"; btn.type = "button"; btn.innerHTML = ico("flag") + " Tentar enviar de novo"; btn.hidden = true;
  $("result-actions").prepend(btn);
  const enviar = async () => {
    btn.disabled = true;
    const msg = $("daily-msg"), aviso = (t) => { msg.textContent = t; };
    /* O login de novo (se o de 1 h venceu) tem de ser da MESMA conta que começou; o servidor também confere (409 not-started). */
    const login = async () => {
      const t = await entrarComGoogle($("result-login"), aviso);
      if (t && state.contaSemanal && contaDoToken(t) && contaDoToken(t) !== state.contaSemanal) { state.idToken = null; aviso("Essa não é a conta Google que começou o desafio. Entre com a mesma conta."); return null; }
      return t;
    };
    const envia = async () => { const idToken = await login(); return idToken ? submitEntry({ teamName: state.teamName, style: state.style, draft: actionsToLog(state.draft.actions), idToken }) : { ok: false, status: -1, detail: msg.textContent, slug: "" }; };
    let r = await envia();
    if (r.status === 401) { state.idToken = null; r = await envia(); }              // o login do Google dura 1 h: se venceu, entra de novo e reenvia
    if (r.ok) {
      markPlayed(state.daily.day); top5Dirty = true;
      state.dailyRank = { rank: r.rank, capped: !!r.capped };                    // a posição entra no texto de compartilhar
      state.shareText = buildShareText(summarize(state.tournament)); $("share-box").textContent = state.shareText;
      msg.innerHTML = ico("check") + " " + (r.capped ? `Enviado! Você ficou além do #${r.rank - 1} nesta semana.` : `Enviado! Você está em #${r.rank} nesta semana.`);
      btn.remove();
    } else if (r.status === -1) {
      btn.hidden = false; btn.disabled = false;                                   // login recusado/trocado: a mensagem já está na tela
    } else if (r.slug === "invalid-draft" && await renovarDesafio({ force: true })) {
      msg.textContent = "O desafio foi renovado (a semana virou) e este draft não vale mais. Volte ao início e jogue o desafio desta semana.";
      btn.remove();
    } else {
      const jaFoi = r.status === 409 && r.slug !== "not-started";
      msg.textContent = jaFoi ? "Esta conta Google já participou do desafio desta semana." : `Não foi possível enviar: ${r.detail}`;
      if (jaFoi) { markPlayed(state.daily.day); top5Dirty = true; btn.remove(); }
      else { if (r.slug === "not-started") state.idToken = null; btn.hidden = false; btn.disabled = false; }
    }
    $("daily-board").innerHTML = boardHTML(await fetchBoard(state.daily.day, 10), esc);
  };
  btn.addEventListener("click", enviar);
  enviar();
}

initDaily();

/* ------------------------- Salas (campeonato) ------------------------- */
/* Cada tipo de sala tem o seu abridor, o seu parâmetro de convite (INVITES) e o seu tipo em net.js. */
const OPEN = { cups: openCup, auctions: openAuction };
const backToStart = showHome;
$("room-code-input").addEventListener("input", (e) => {
  e.target.value = normalizeCode(e.target.value).replace(/[^A-Z0-9]/g, "");
  $("join-error").textContent = "";
});

/* Cria a sala e entra nela. Usado pelo botão da tela inicial e pelo convite do fim do jogo. */
const CRIAR = { cups: createCup, auctions: createAuction };
async function createAndOpen(kind, name) {
  const r = await CRIAR[kind]();
  if (r.ok) OPEN[kind]({ code: r.code, name, exit: backToStart });
  return r;
}
const createAndOpenCup = (name) => createAndOpen("cups", name);

for (const [id, kind] of [["btn-cup-create", "cups"], ["btn-auction-create", "auctions"]]) {
  $(id).addEventListener("click", async () => {
    const name = requireName({ online: true });
    if (!name) return;
    const btn = $(id); btn.disabled = true;
    const r = await createAndOpen(kind, name);
    btn.disabled = false;
    if (!r.ok) $("name-error").textContent = r.detail;
  });
}

/* Entrar com um código só: o servidor diz que tipo de sala é. */
$("btn-join").addEventListener("click", async () => {
  const name = requireName({ online: true });
  if (!name) return;
  const err = $("join-error"), input = $("room-code-input"), code = normalizeCode(input.value);
  err.textContent = "";
  if (!validCode(code)) {
    err.textContent = "O código tem 6 letras e números (sem I, L, O, 0 e 1). Confira com quem convidou você.";
    input.focus();
    return;
  }
  const btn = $("btn-join"), label = btn.textContent;
  btn.disabled = true; btn.textContent = "Procurando…";
  const kind = await resolveRoomKind(code);
  btn.disabled = false; btn.textContent = label;
  if (OPEN[kind]) OPEN[kind]({ code, name, exit: backToStart });
  else if (kind === null) err.textContent = "Não encontramos essa sala. Confira o código ou peça um novo (as salas somem após 1 hora sem atividade).";
  else err.textContent = "Não deu para consultar agora. Verifique sua conexão e tente de novo.";
});

/* ------------------------------- Reentrada ------------------------------- */
/* Sala guardada de uma sessão anterior: F5 volta sozinho; aba fechada ou logo clicado mostra o botão "voltar". */
function resumeRoom(a) {
  adoptActive(a);
  OPEN[a.kind]({ code: a.code, name: a.name, exit: backToStart });
}

async function offerResume({ auto = false } = {}) {
  let store; try { store = localStorage; } catch { return; }
  const a = loadActive(store);
  if (!a) return;
  const exists = await roomExists(a.kind, a.code);
  if (exists === false) { clearActive(store); return; }               // sala já foi apagada no servidor
  if (auto && inRoomFlag() === `${a.kind}:${a.code}`) { resumeRoom(a); return; }   // recarregou a página dentro da sala
  $("resume-text").textContent = `Você tem um ${kindLabel(a.kind)} em andamento: sala ${a.code}, como “${a.name}”.`;
  $("resume-box").hidden = false;
  $("btn-resume").onclick = () => { $("resume-box").hidden = true; resumeRoom(a); };
  $("btn-resume-drop").onclick = () => { clearActive(store); $("resume-box").hidden = true; };
}

/* ------------------------- Convite por link ------------------------- */
/* ?campeonato=CÓDIGO e ?leilao=CÓDIGO levam direto à página do convite: só falta o nome.
 * (Antes caía na home, e o botão principal de lá começa uma partida solo.) Não depende da API do Desafio. */
const INVITES = {
  campeonato: { kind: "cups", nome: "campeonato", titulo: "Você foi convidado para um campeonato" },
  leilao: { kind: "auctions", nome: "leilão", titulo: "Você foi convidado para um leilão" },
};

function initInvite() {
  const qs = new URLSearchParams(location.search);
  const param = Object.keys(INVITES).find((p) => validCode(qs.get(p) ?? ""));
  if (!param) return false;
  const { kind, nome, titulo } = INVITES[param];
  const code = normalizeCode(qs.get(param));
  const open = OPEN[kind];

  let store; try { store = localStorage; } catch { store = null; }
  const a = store && loadActive(store);
  if (a && a.kind === kind && a.code === code) { resumeRoom(a); return true; }   // já estava nessa sala: volta sem pedir nome

  $("invite-title").textContent = titulo;
  $("invite-code").textContent = code;
  $("btn-invite-join").textContent = `Entrar no ${nome} →`;
  const field = $("invite-name-input");
  field.value = loadName();
  field.addEventListener("input", () => { $("invite-error").textContent = ""; });
  field.addEventListener("keydown", (e) => { if (e.key === "Enter") $("btn-invite-join").click(); });
  showScreen("screen-invite");

  const leave = () => history.replaceState(null, "", location.pathname);   // o link não volta a abrir o convite
  $("btn-invite-home").addEventListener("click", () => { leave(); backToStart(); });
  $("btn-invite-join").addEventListener("click", () => {
    const name = requireName({ online: true, field, errId: "invite-error" });
    if (!name) return;
    leave();
    open({ code, name, exit: backToStart });
  });

  roomExists(kind, code).then((exists) => {
    if (exists !== false) return;                                   // true ou "não deu para saber": deixa tentar
    $("invite-form").hidden = true;
    $("invite-gone").hidden = false;
  });
  return true;
}

/* ------------------------------- Logo = home ------------------------------- */
/* Num jogo solo em andamento pergunta antes (perderia o jogo). Numa sala só sai da tela: a sala continua
 * guardada e a home oferece "Voltar à sala". */
const SOLO_SCREENS = ["screen-draft", "screen-team", "screen-sim"];
function goHome() {
  const ativa = document.querySelector(".screen.active")?.id;
  const aviso = state.mode === "daily" ? "Voltar ao início? A tentativa do desafio desta semana já está registrada na sua conta e não poderá ser refeita." : "Voltar ao início? Você perde este jogo.";
  if (SOLO_SCREENS.includes(ativa) && !window.confirm(aviso)) return;
  if (!podeIrParaHome()) return;                                   // no meio do leilão pergunta antes (20 s fora cancelam para todos)
  closeCup();
  state.tournament = null; state.draft = null; state.style = DEFAULT_STYLE; state.journey = [];
  if (location.search) history.replaceState(null, "", location.pathname);
  backToStart();
  offerResume();
}
$("logo-home").addEventListener("click", (e) => { e.preventDefault(); goHome(); });

if (!initInvite()) offerResume({ auto: true });
