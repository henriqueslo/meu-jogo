/* Cliente das salas multiplayer: campeonato e leilão (os dois compartilham tudo, menos as fases antes do torneio).
 * Espelho do estado do servidor: manda intenções
 * (start, refresh, pick, style, force, advance) e renderiza o que volta. Texto de outros jogadores
 * (nomes de time) é dado não confiável: sempre via esc().
 * A experiência segue a do jogo solo (estilo com contexto, campanha à vista, herói e jornada no resultado,
 * compartilhar, barra de ações fixa): as peças compartilhadas estão em parts.js. */
import { ROLES } from "./data.js";
import { esc, offersHTML, lineupById, draftSlotsHTML } from "./render.js";
import { connect, createRoom as createRoomOf, normalizeCode } from "./net.js";
import {
  styleChooserHTML, squadLineHTML, wireStyleChooser, STYLE_NAME, cupJourney, campaignPanelHTML, campaignStatusText, NEXT_AFTER,
  heroOutcome, journeyHTML, cupShare,
} from "./parts.js";
import { shareResult, prepareShare } from "./share.js";
import { ico } from "./icons.js";
import { matchCardHTML, spoilHTML, playLive, revelaCapas, reduzido } from "./suspense.js";
import { auctionHTML, auctionStyleHTML, auctionKey, boardHTML, checkBid } from "./auction.js";

const $ = (id) => document.getElementById(id);
const DEFAULT_STYLE = "tatico";
const STATUS = {
  champion: "Campeão", eliminated: "Eliminado no suíço", qualified: "Playoffs", active: "Em disputa",
  "out:Quartas": "Caiu nas quartas", "out:Semifinal": "Caiu na semifinal", "out:Final": "Vice-campeão",
};
const EVENT_TITLE = { qf: "Quartas de final · Bo3", sf: "Semifinal · Bo3", final: "Grande final · Bo5", seed: "Playoffs · chaveamento" };

/* Dois tipos de sala usam este cliente. Só mudam os textos, o link de convite e as fases antes do torneio
 * (draft, ou leilão + estilo); depois o torneio e o resultado são os mesmos. */
const KIND = {
  cups: { nome: "Campeonato", baixo: "campeonato", param: "campeonato" },
  auctions: { nome: "Leilão", baixo: "leilão", param: "leilao" },
};
let kind = "cups";
let conn = null, view = null, myCode = "", notice = "";
let pendingStyle = DEFAULT_STYLE;          // o que está marcado na tela (só vai ao servidor ao confirmar)
let onExit = () => {};

/* Suspense: a partida do jogador é transmitida aos poucos (site/js/suspense.js). `liveSeen` = quantas etapas já foram vistas nesta sessão
 * (quem entra ou volta com a sala em andamento não revê nada); `liveNow` vale só durante o desenho da tela; `liveRun` é a transmissão ativa.
 * ESPECTADOR: quem já foi eliminado (ou não joga a etapa) assiste ao vivo às partidas dos AMIGOS, com o resto coberto do mesmo jeito,
 * para não levar spoiler de quem ganhou. Só numa etapa sem nenhum humano o resultado aparece direto. */
let liveSeen = null, liveRun = null, liveNow = false;
const isMineOf = (v) => (m) => m.a.human === v.you.slot || m.b.human === v.you.slot;
const temHumano = (m) => m.a.human !== null || m.b.human !== null;
/* As partidas em destaque da etapa: a sua; se você não joga, as dos outros jogadores humanos. */
const featuredMatches = (v) => {
  const ms = v?.events?.at(-1)?.matches ?? [], meu = ms.filter(isMineOf(v));
  return meu.length ? meu : ms.filter(temHumano);
};
const souEspectador = (v) => !(v?.events?.at(-1)?.matches ?? []).some(isMineOf(v));
const liveWanted = (v) => !!v && (v.phase === "running" || v.phase === "done") && !reduzido() && liveSeen !== null && liveSeen < v.events.length && featuredMatches(v).length > 0;
function cancelLiveMP() { const r = liveRun; liveRun = null; if (r) { liveSeen = Math.max(liveSeen ?? 0, r.len); r.ctls.forEach((c) => c.skip()); } }
/* O cartão do ponto de vista de quem está em foco: o seu time ou, assistindo, o amigo (o "venceu/perdeu" do cartão é dele). */
const focoDe = (m, slot) => (m.a.human === slot || m.b.human === slot ? slot : (m.a.human ?? m.b.human));
const liveMatchMP = (m, slot) => ({
  a: { nome: (m.a.human !== null ? "★ " : "") + m.a.name, isUser: m.a.human === slot }, b: { nome: (m.b.human !== null ? "★ " : "") + m.b.name, isUser: m.b.human === slot },
  bo: m.bo, winsA: m.winsA, winsB: m.winsB, winner: m.winner, minha: m.a.human === focoDe(m, slot) ? "A" : "B",
  maps: m.maps.map(([map, a, b, ot]) => ({ map, a, b, ot: ot || 0 })),
});
/* O que o leitor de tela ouve no fim: o seu placar, ou o do amigo que você assistia. */
function anuncio(m, slot) {
  const ladoA = m.a.human === focoDe(m, slot), t = ladoA ? m.a : m.b;
  const p = ladoA ? [m.winsA, m.winsB] : [m.winsB, m.winsA], venceu = (m.winner === "A") === ladoA;
  return t.human === slot ? `${venceu ? "Vitória" : "Derrota"} ${p[0]} a ${p[1]}.` : `${t.name} ${venceu ? "venceu" : "perdeu"} ${p[0]} a ${p[1]}.`;
}

/* Leilão: o que a pessoa digita e o relógio do cliente (o servidor diz quanto falta; o resto é contagem local). */
let bidText = "", lastKey = null, lastIdx = null;
/* Sala de espera e draft do campeonato: quando só mudou o andamento dos OUTROS (alguém entrou, escolheu, ficou pronto),
 * troca apenas a lista de jogadores. Refazer a tela toda a cada pick alheio fazia tudo piscar. */
let lastQuiet = null;
const quietKey = (v) => !v ? null
  : v.phase === "lobby" ? `lobby|${v.players.length}|${v.you.host}`
  : v.phase === "draft" && v.kind !== "auction" ? `draft|${JSON.stringify(v.you)}|${v.players.some((p) => !p.ready)}` : null;
let bidPending = false;                                                     // lance enviado, esperando o servidor responder (o botão fica travado só até aí)
const URGENTE_MS = 5000;
let podeUrgir = false;                                                      // o alerta só vale enquanto se dá lance (não na revelação)
let ticker = null, deadlineAt = 0, totalMs = 0, timerKey = "";

export const createCup = () => createRoomOf("cups");
export const createAuction = () => createRoomOf("auctions");

function openRoom(k, { code, name, exit }) {
  if (conn) { conn.detach(); conn = null; }                                  // nunca duas conexões ao mesmo tempo (a antiga disputaria o token e derrubaria a nova)
  kind = k;
  cancelLiveMP(); liveSeen = null;
  myCode = normalizeCode(code); onExit = exit; view = null; notice = ""; pendingStyle = DEFAULT_STYLE;
  bidText = ""; lastKey = null; lastIdx = null; bidPending = false; lastQuiet = null;
  document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
  $("screen-cup").classList.add("active");
  render();
  startTicker();
  conn = connect({ kind: k, code: myCode, name, onState: (s) => { if (s.phase === "cancelled") return cancelado(s); if (liveSeen === null) liveSeen = s.events?.length ?? 0; view = s; render(); }, onNotice: (t) => { bidPending = false; notice = t; render(); }, onStatus: (t) => { if (t) bidPending = false; notice = t; render(); } });
}
export const openCup = (a) => openRoom("cups", a);
export const openAuction = (a) => openRoom("auctions", a);

/* Manda a intenção ao servidor. Devolve false (e avisa na tela) se a conexão não está aberta: nada se perde em silêncio. */
const send = (obj) => {
  const ok = conn ? conn.send(obj) : false;
  notice = ok ? "" : "Sem conexão com a sala. Tentando reconectar…";
  const n = $("room-notice"); if (n) n.textContent = notice;
  return ok;
};
const leave = () => {
  const emLeilao = kind === "auctions" && view?.phase === "auction";                // sair no meio do leilão cancela para todos
  if (emLeilao && !window.confirm("Sair cancela o leilão para todos os jogadores. Sair mesmo?")) return;
  if (emLeilao) conn?.send({ t: "quit" });
  cancelLiveMP(); stopTicker(); conn && conn.leave(); conn = null; view = null; onExit();
};
/* O servidor cancelou o leilão porque alguém saiu ou ficou offline: some o rastro da sala e todos voltam à home com o aviso. */
function cancelado(s) {
  const eu = s.cancelled.slot === s.you.slot;
  const aviso = eu
    ? { titulo: "Você desistiu do Leilão", detalhe: s.cancelled.why === "offline" ? "Você ficou offline e a partida foi cancelada para todos." : "A partida foi cancelada para todos." }
    : { titulo: "Jogador desistiu do Leilão", detalhe: `${s.cancelled.name} saiu e a partida foi cancelada.` };
  cancelLiveMP(); stopTicker(); conn && conn.leave(); conn = null; view = null; onExit(aviso);
}
/* Sai da tela sem encerrar a sessão da sala (o logo leva à home; a sala continua guardada para "voltar"). */
export function closeCup() { cancelLiveMP(); stopTicker(); conn && conn.detach(); conn = null; view = null; }
/* Voltar ao início no meio do leilão aberto deixa a pessoa fora da disputa: sem ela por 20 s, o leilão é cancelado para todos. */
export function podeIrParaHome() {
  if (!conn || kind !== "auctions" || view?.phase !== "auction") return true;
  return window.confirm("Voltar ao início deixa você fora do leilão. Se não voltar em 20 segundos, ele é cancelado para todos. Voltar mesmo?");
}
const leaveBtn = () => `<button class="secondary" id="cup-leave" type="button">Sair do ${KIND[kind].baixo}</button>`;

/* Contagem regressiva do leilão: a cada estado o servidor diz quantos ms faltam; o relógio local só desenha. */
function startTicker() { stopTicker(); ticker = setInterval(tickTimer, 250); }
function stopTicker() { if (ticker) clearInterval(ticker); ticker = null; }
function setDeadline(v) {
  deadlineAt = performance.now() + v.msLeft; podeUrgir = v.step === "bidding";
  const k = `${v.idx}|${v.step}`;
  if (k !== timerKey) { timerKey = k; totalMs = v.msLeft; }              // o 1º valor de cada etapa é o tempo total dela
}
function tickTimer() {
  const el = $("auction-timer"); if (!el) return;
  const ms = Math.max(0, deadlineAt - performance.now());
  el.textContent = `${Math.ceil(ms / 1000)}s`;
  const urgente = podeUrgir && ms > 0 && ms <= URGENTE_MS;                  // últimos 5 s: vermelho e pulsando (só CSS)
  el.classList.toggle("urgent", urgente); document.querySelector(".timer-bar")?.classList.toggle("urgent", urgente);
  const fill = $("timer-fill"); if (fill && totalMs > 0) fill.style.width = `${Math.min(100, (ms / totalMs) * 100)}%`;
}

/* ------------------------------ Render ------------------------------ */
const CUP_VIEWS = { lobby: (v) => lobbyHTML(v), draft: (v) => draftHTML(v), running: (v) => runningHTML(v), done: (v) => doneHTML(v) };
const AUCTION_VIEWS = {
  lobby: (v) => lobbyHTML(v),
  auction: (v) => auctionHTML(v, bidText, leaveBtn()),
  style: (v) => auctionStyleHTML(v, pendingStyle, leaveBtn()),
  running: (v) => runningHTML(v), done: (v) => doneHTML(v),
};

function render() {
  if (liveRun && view && view.events?.length === liveRun.len) return;          // não refaz a tela no meio da transmissão (o fim da partida refaz o que precisar)
  cancelLiveMP();
  liveNow = liveWanted(view);
  if (view && !liveNow && liveSeen !== null) liveSeen = Math.max(liveSeen, view.events?.length ?? 0);
  const c = $("cup-content");
  c.dataset.phase = view ? view.phase : "conectando";
  const leilaoAberto = view?.kind === "auction" && view.phase === "auction";
  if (leilaoAberto) {
    setDeadline(view);
    if (view.idx !== lastIdx) { lastIdx = view.idx; bidText = ""; }       // outro leilão: campo limpo
    const key = auctionKey(view);
    if (key === lastKey && $("auction-root")) {                            // só mudou o quadro: não mexe no que está sendo digitado
      $("auction-board").innerHTML = boardHTML(view);
      const n = $("room-notice"); if (n) n.textContent = notice;
      if ($("bid-box")) validateBid();                                    // um erro ou uma queda não deixa o botão de lance travado
      return;
    }
    lastKey = key; bidPending = false;                                     // a tela é refeita: o estado do servidor é a verdade
  } else lastKey = null;
  const qk = liveNow ? null : quietKey(view);
  if (qk && qk === lastQuiet && $("cup-players")) {                       // só o andamento dos outros mudou: troca a lista e mais nada
    $("cup-players").innerHTML = playersHTML(view, view.phase === "draft");
    const n = $("room-notice"); if (n) n.textContent = notice;
    return;
  }
  lastQuiet = qk;
  const head = `<div class="stage-label">${KIND[kind].nome} · sala <span class="mono">${esc(view?.code ?? myCode)}</span></div>
    <p id="room-notice" style="color:var(--danger); min-height:18px; margin:0 0 6px;">${esc(notice)}</p>`;
  let body = `<p style="color:var(--dim);">Conectando…</p>${leaveBtn()}`;
  if (view) body = liveNow ? runningHTML(view) : (view.kind === "auction" ? AUCTION_VIEWS : CUP_VIEWS)[view.phase](view);
  c.innerHTML = head + body;
  bind();
  if (liveNow) startLiveMP(c);
  if (leilaoAberto) { const input = $("bid-input"); if (input) { input.value = bidText; validateBid(); } tickTimer(); }
}

/* Transmite todas as partidas em destaque ao mesmo tempo; o resto só aparece quando a ÚLTIMA delas termina (ou é pulada). */
function startLiveMP(c) {
  const cards = [...c.querySelectorAll("[data-live]")], v = view, len = v.events.length, ms = featuredMatches(v);
  if (!cards.length) { liveSeen = len; return; }
  let faltam = cards.length;
  const run = { len, ctls: [] };
  const fim = () => {
    if (liveRun !== run || --faltam > 0) return;
    liveRun = null; liveSeen = len; revelaCapas(c);
    c.querySelectorAll("#cup-advance,#cup-result").forEach((b) => { b.disabled = false; });
    const an = $("live-announce"); if (an) an.textContent = ms.map((m) => anuncio(m, v.you.slot)).join(" ");
  };
  liveRun = run;
  cards.forEach((card, i) => run.ctls.push(playLive(card, liveMatchMP(ms[i], v.you.slot), { onDone: fim })));
}

/* Escalação de um participante (papel: nick), na ordem dos papéis. No celular fica escondida (CSS): lá a tela segue enxuta. */
const escalacaoHTML = (squad) => {
  const ps = ROLES.filter((r) => squad?.[r]);
  return ps.length ? `<div class="pl-lineup">${ps.map((r) => `<span><small>${r}</small> ${esc(squad[r])}</span>`).join("")}</div>` : "";
};
const playersHTML = (v, withProgress) => `<div class="card" style="padding:8px 12px;">${v.players.map((p, i) => `
  <div class="pl-item"><div class="row" style="font-size:13px; padding:2px 0;">
    <span>${i === v.you.slot ? "<b>" : ""}${esc(p.name)}${i === v.you.slot ? "</b> (você)" : ""}${p.host ? ' <span class="badge Underdog">dono</span>' : ""}</span>
    <span style="color:var(--dim);">${!p.connected ? ico("warning") + " offline" : withProgress ? (p.ready ? ico("check") + " pronto" : `elenco ${p.picks}/5`) : "conectado"}</span>
  </div>${withProgress ? escalacaoHTML(p.squad) : ""}</div>`).join("")}</div>`;

/* Rodadas, desktop: abaixo de "Sua campanha", os times dos participantes como foram escalados. */
function timesHumanosHTML(v) {
  const ps = (v.players ?? []).map((p, i) => ({ ...p, eu: i === v.you.slot })).filter((p) => p.squad && Object.keys(p.squad).length);
  if (!ps.length) return "";
  return `<div class="cr-humanos"><div class="stage-label">Times dos jogadores</div><div class="card" style="padding:8px 12px;">${ps.map((p) => `
    <div class="pl-item"><div class="row" style="font-size:13px; padding:2px 0;"><span>${p.eu ? `<b style="color:var(--t);">${esc(p.name)}</b> (você)` : esc(p.name)}</span></div>${escalacaoHTML(p.squad)}</div>`).join("")}</div></div>`;
}

function lobbyHTML(v) {
  const leilao = v.kind === "auction", T = KIND[leilao ? "auctions" : "cups"];
  const link = `${location.origin}/?${T.param}=${encodeURIComponent(v.code)}`;
  const host = v.you.host, n = v.players.length;
  const regra = leilao
    ? `Convide de ${v.min_players} a ${v.max_players} jogadores. Cada um começa com 100 moedas e disputa cada craque num lance fechado: ninguém vê o lance dos outros. Em caso de empate, leva quem der o lance primeiro. Depois o campeonato é simulado, completado com times históricos até 16.`
    : `Convide de ${v.min_players} a ${v.max_players} jogadores. As vagas até 16 times são completadas com lineups históricas.`;
  return `<div class="card" style="text-align:center;">
      <div style="color:var(--dim); font-size:12px; text-transform:uppercase; letter-spacing:1.2px;">Código da sala</div>
      <div class="mono" style="font-size:34px; letter-spacing:6px; margin:6px 0;">${esc(v.code)}</div>
      <p style="color:var(--dim); font-size:13px;">${regra}</p>
      <button class="secondary" id="cup-copy" type="button" data-link="${esc(link)}">${ico("copy")} Copiar link</button>
    </div>
    <div class="stage-label">Jogadores (${n}/${v.max_players})</div><div id="cup-players">${playersHTML(v, false)}</div>
    ${host ? `<button class="primary" id="cup-start" type="button" ${n < v.min_players ? "disabled" : ""}>${ico("flag")} Iniciar ${T.baixo}</button>
      ${n < v.min_players ? `<p style="color:var(--dim); font-size:12px;">Precisa de pelo menos ${v.min_players} jogadores.</p>` : ""}`
      : `<p style="color:var(--dim); font-size:13px;">Aguardando o dono iniciar…</p>`}${leaveBtn()}`;
}

function draftHTML(v) {
  const y = v.you, filled = Object.keys(y.squad).length;
  const slots = draftSlotsHTML(y.squad);
  const waiting = v.players.some((p) => !p.ready);
  const force = y.canControl && waiting
    ? `<button class="secondary" id="cup-force" type="button">${ico("skip")} Completar automaticamente quem faltar</button>
       <p style="color:var(--dim); font-size:12px;">${y.host ? "Você é o dono." : "O dono está offline: você pode seguir sem ele."} Jogadores incompletos recebem elenco automático e estilo Tático.</p>` : "";
  const undo = y.canUndo ? `<button class="secondary" id="cup-undo" type="button" style="margin:8px 0 0;">${ico("undo")} Desfazer última escolha</button>` : "";
  const jogadores = `<div class="stage-label">Jogadores</div><div id="cup-players">${playersHTML(v, true)}</div>`;
  if (!y.draftDone) {
    const n = y.refreshesLeft;
    return `<div class="draft-layout"><aside class="draft-side"><div class="slots draft-slots">${slots}</div>${undo}${jogadores}</aside>
      <div class="draft-main"><div class="progress">Escolha ${filled + 1} de 5</div>
      <button class="rollbtn primary" id="cup-refresh" type="button" ${n <= 0 ? "disabled" : ""}>${n <= 0 ? "Sem atualizações — escolha um jogador" : `${ico("dice")} Atualizar Lineups (${n} restante${n > 1 ? "s" : ""})`}</button>
      <div id="cup-offers">${offersHTML(y.offers.map(lineupById).filter(Boolean), y.squad)}</div>${force}${leaveBtn()}</div></div>`;
  }
  if (!y.style) {
    return `<div class="draft-layout"><aside class="draft-side">${squadLineHTML(y.squad)}</aside>
      <div class="draft-main"><div id="cup-style">${styleChooserHTML(y.squad, pendingStyle)}</div>${undo}${jogadores}${force}</div></div>
      <div class="action-bar"><button class="primary" id="cup-confirm" type="button">Confirmar estilo →</button>${leaveBtn()}</div>`;
  }
  return `<div class="draft-layout"><aside class="draft-side">${squadLineHTML(y.squad)}${jogadores}</aside>
    <div class="draft-main"><p style="color:var(--dim);">Estilo <b>${esc(STYLE_NAME[y.style])}</b> escolhido. Aguardando os outros jogadores…</p>${force}${leaveBtn()}</div></div>`;
}

const rec = (t) => `${t.wins}-${t.losses}`;
function standingsHTML(v) {
  const order = (t) => ({ champion: 0, "out:Final": 1, "out:Semifinal": 2, "out:Quartas": 3, qualified: 4, active: 5, eliminated: 6 }[t.status] ?? 7);
  const rows = [...v.teams].sort((a, b) => order(a) - order(b) || (b.wins - b.losses) - (a.wins - a.losses) || b.forca - a.forca);
  return `<div class="card" style="padding:8px 12px;">${rows.map((t) => {
    const mine = t.human === v.you.slot, human = t.human !== null;
    return `<div class="row" style="font-size:13px; padding:2px 0; ${mine ? "color:var(--t);" : ""}">
      <span>${human ? "★ " : ""}${mine ? "<b>" : ""}${esc(t.name)}${mine ? "</b>" : ""}</span>
      <span style="color:var(--dim);">${rec(t)} · ${esc(STATUS[t.status] ?? "")}</span></div>`;
  }).join("")}</div>`;
}

/* Estado do jogador nos playoffs: "Quartas"/"Semifinal"/"Final" quando já caiu. */
const outAtOf = (status) => (status?.startsWith("out:") ? status.slice(4) : null);
const myTeam = (v) => v.teams?.find((t) => t.human === v.you.slot);

function campaignHTML(v) {
  const me = myTeam(v); if (!me) return "";
  return campaignPanelHTML({
    record: rec(me), journey: cupJourney(v.events, v.you.slot),
    status: campaignStatusText({
      champion: me.status === "champion", eliminated: me.status === "eliminated", outAt: outAtOf(me.status), qualified: me.status === "qualified",
      next: NEXT_AFTER[v.events.at(-1)?.type], wins: me.wins, losses: me.losses,
    }),
  });
}

/* A etapa: o seu jogo inteiro; os outros recolhidos (ou abertos, se você nem jogou).
 * Espectador, durante a transmissão: os jogos dos amigos em destaque, ao vivo; o resto coberto. */
function roundHTML(v, ev) {
  const espectador = liveNow && souEspectador(v);
  const mine = liveNow ? featuredMatches(v) : ev.matches.filter(isMineOf(v)), others = ev.matches.filter((m) => !mine.includes(m));
  const nm = (t) => `${t.human !== null ? "★ " : ""}${esc(t.name)}`;
  const card = (m) => matchCardHTML(liveMatchMP(m, v.you.slot), espectador ? { tag: "amigo", live: true } : { mine: true, live: liveNow });
  const row = (m) => `<li><span class="${m.winner === "A" ? "w" : ""}">${nm(m.a)}</span><b class="mono">${m.winsA}×${m.winsB}</b><span class="${m.winner === "B" ? "w" : ""}">${nm(m.b)}</span></li>`;
  const label = mine.length ? `Ver os outros ${others.length} ${others.length === 1 ? "jogo" : "jogos"}` : `Jogos da etapa (${others.length})`;
  const outros = others.length ? `<details class="others"${mine.length ? "" : " open"}><summary>${label}</summary><ul>${others.map(row).join("")}</ul></details>` : "";
  return mine.map(card).join("") + (liveNow && outros ? spoilHTML(outros, espectador ? "Os outros jogos aparecem quando a partida dos amigos terminar" : "Os outros jogos aparecem quando a sua partida terminar") : outros);
}

/* A etapa em três partes (título, campanha, jogos): a grade do desktop põe a campanha na lateral. */
function eventParts(v) {
  const ev = v.events.at(-1);
  if (!ev) return { title: "", camp: "", round: `<p style="color:var(--dim);">Tudo pronto. Clique em avançar para jogar a 1ª rodada.</p>` };
  const camp = () => (liveNow && !souEspectador(v) ? spoilHTML(campaignHTML(v), "Sua campanha atualiza quando a partida terminar") : campaignHTML(v));
  const title = `<div class="stage-label" data-fase="${ev.type}">${ev.type === "swiss" ? `Primeira Fase · rodada ${ev.round}` : EVENT_TITLE[ev.type]}</div>`;
  if (ev.type === "seed") {
    return { title, camp: campaignHTML(v), round: ev.seeds.map((t, i) => `<div class="bracket-match"><span>#${i + 1} seed</span><span class="${t.human === v.you.slot ? "you" : ""}">${t.human !== null ? "★ " : ""}${esc(t.name)} (força ${t.forca})</span></div>`).join("") };
  }
  return { title, camp: camp(), round: roundHTML(v, ev) };
}

function runningHTML(v) {
  const ctrl = v.you.canControl, p = eventParts(v);
  return `<div class="cup-run"><div class="cr-title">${p.title}</div><div class="cr-camp">${p.camp}${timesHumanosHTML(v)}</div><div class="cr-round">${p.round}</div>
    <div class="cr-stand"><div class="stage-label">Classificação</div>${liveNow ? spoilHTML(standingsHTML(v), "A classificação atualiza no fim da partida") : standingsHTML(v)}</div></div>
    ${liveNow && souEspectador(v) ? `<p class="espectador-aviso" role="status">Você já está fora, mas segue na sala: acompanhe os amigos ao vivo. ${v.phase === "done" ? "O resultado final é liberado quando a partida terminar." : "Nada é revelado antes do fim."}</p>` : ""}
    ${ctrl ? (v.you.host ? "" : '<p style="color:var(--dim); font-size:12px;">O dono está offline: você pode avançar.</p>')
      : `<p style="color:var(--dim); font-size:13px;">O dono avança as etapas. Aguardando…</p>`}
    <div class="action-bar">${v.phase === "done" ? `<button class="primary" id="cup-result" type="button" disabled>Ver o resultado ${ico("arrow")}</button>`
      : ctrl ? `<button class="primary" id="cup-advance" type="button"${liveNow ? " disabled" : ""}>Próxima etapa ${ico("arrow")}</button>` : ""}${leaveBtn()}</div>`;
}

/* Tudo o que o resultado e o compartilhamento precisam sobre o jogador. */
function summaryOf(v) {
  const r = v.result, me = r.humans.find((h) => h.slot === v.you.slot);
  const journey = cupJourney(v.events, v.you.slot);
  const lost = [...journey].reverse().find((j) => !j.won);
  const playoffsRun = journey.filter((j) => j.phase !== "swiss");
  const cleanPlayoffs = playoffsRun.length > 0 && playoffsRun.every((j) => j.won && j.maps.every((m) => m[1] > m[2]));
  const champion = r.champion.human === v.you.slot;
  const playoffs = me.status !== "eliminated";
  const vice = outAtOf(me.status) === "Final";
  return { r, me, journey, lost, cleanPlayoffs, champion, playoffs, vice };
}

function shareOf(v) {
  const { r, me, cleanPlayoffs, champion, playoffs, vice } = summaryOf(v);
  /* Leilão: o que cada um pagou só o cliente sabe (v.you.squad); sem preços, o texto não inventa gasto. */
  const compras = ROLES.map((ro) => v.you.squad?.[ro]).filter((p) => p && typeof p.price === "number");
  const leilao = kind === "auctions" && compras.length > 0;
  const caro = leilao ? compras.reduce((m, p) => (p.price > (m?.price ?? 0) ? p : m), null) : null;
  return cupShare({
    team: me.name, wins: me.wins, losses: me.losses, perfeito: !!me.perfeito, champion, vice, playoffs, cleanPlayoffs,
    lineup: ROLES.map((ro) => ({ papel: ro, nick: me.squad[ro] })), players: r.humans.length, nome: KIND[kind].baixo,
    kind, humans: r.humans, meSlot: v.you.slot, campeaoNome: r.champion.name,
    gasto: leilao ? compras.reduce((s, p) => s + p.price, 0) : null, caro: caro && caro.price > 0 ? { nick: caro.nick, price: caro.price } : null,
  });
}

function doneHTML(v) {
  prepareShare(shareOf(v).data);                          // a imagem do card já fica pronta antes do toque em Compartilhar
  const { r, me, journey, lost, cleanPlayoffs, champion } = summaryOf(v);
  const hero = heroOutcome({ perfeito: !!me.perfeito, champion, cleanPlayoffs, outAt: outAtOf(me.status), wins: me.wins, losses: me.losses, lost });
  const mvp = r.mvp ? `<div class="stage-label">MVP do campeonato</div><div class="card row"><b>${esc(r.mvp.nick)}</b><span class="mono">${r.mvp.kills}/${r.mvp.deaths} · ${esc(r.mvp.team)}</span></div>` : "";
  return `<div class="cup-done"><section class="result-hero ${hero.cls}"><h2>${hero.icon ? ico(hero.icon) : ""}${esc(hero.title)}</h2><p>${esc(hero.sub)}</p></section>
    <div class="cd-journey">${journeyHTML(journey)}</div>
    <div class="cd-champion"><div class="stage-label">Campeão</div><div class="card row"><b>${esc(r.champion.name)}</b><span style="color:var(--dim);">força ${r.champion.forca}</span></div></div>
    <div class="cd-humans"><div class="stage-label">Jogadores humanos</div>
    ${r.humans.map((h) => `<div class="card" style="padding:8px 12px;"><div class="row"><b>${esc(h.name)}${h.slot === v.you.slot ? " (você)" : ""}</b><span style="color:var(--dim); font-size:12px;">${h.wins}-${h.losses} · ${esc(STATUS[h.status] ?? "")}</span></div>
      <div style="color:var(--dim); font-size:12px;">${ROLES.map((ro) => `${ro}: ${esc(h.squad[ro])}`).join(" · ")}</div></div>`).join("")}</div>
    <div class="cd-mvp">${mvp}</div><div class="cd-stand"><div class="stage-label">Classificação final</div>${standingsHTML(v)}</div></div>
    <div class="action-bar"><button class="primary" id="cup-share" type="button">${ico("share")} Compartilhar</button>${leaveBtn()}</div>`;
}

function bind() {
  $("cup-leave")?.addEventListener("click", leave);
  $("cup-start")?.addEventListener("click", () => send({ t: "start" }));
  $("cup-undo")?.addEventListener("click", () => send({ t: "undo" }));
  $("cup-refresh")?.addEventListener("click", () => send({ t: "refresh" }));
  $("cup-force")?.addEventListener("click", () => send({ t: "force" }));
  $("cup-advance")?.addEventListener("click", (e) => { const b = e.currentTarget; b.disabled = true; if (!send({ t: "advance" })) b.disabled = false; });
  $("cup-result")?.addEventListener("click", () => render());
  $("cup-share")?.addEventListener("click", (e) => { const s = shareOf(view); shareResult(e.currentTarget, s.data, s.text); });
  $("cup-offers")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".player-chip");
    if (chip && !chip.disabled) send({ t: "pick", lineupId: chip.dataset.lineup, nick: chip.dataset.nick });
  });
  const estilos = $("cup-style");
  if (estilos) wireStyleChooser(estilos, (s) => { pendingStyle = s; });
  $("cup-confirm")?.addEventListener("click", (e) => { const b = e.currentTarget; b.disabled = true; if (!send({ t: "style", style: pendingStyle })) b.disabled = false; });
  $("cup-copy")?.addEventListener("click", async (e) => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(b.dataset.link); b.textContent = "Link copiado!"; } catch { b.textContent = b.dataset.link; }
  });
  bindAuction();
}

/* ------------------------------ Leilão: lance ------------------------------ */
function validateBid() {
  const box = $("bid-box"); if (!box) return;
  const r = checkBid($("bid-input").value, Number(box.dataset.max));
  const btn = $("bid-send");
  btn.disabled = !r.ok || bidPending; btn.textContent = r.ok ? `Dar lance de ${r.amount}` : "Dar lance";
  $("bid-msg").textContent = r.msg;
}

function bindAuction() {
  const box = $("bid-box"); if (!box) return;
  const input = $("bid-input"), max = Number(box.dataset.max);
  const set = (txt) => { input.value = txt; bidText = txt; validateBid(); };
  input.addEventListener("input", () => { bidText = input.value; validateBid(); });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") $("bid-send").click(); });
  box.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => set(String(Math.min(max, (parseInt(input.value, 10) || 0) + Number(b.dataset.add))))));
  box.querySelector("[data-bid-max]").addEventListener("click", () => set(String(max)));
  $("bid-send").addEventListener("click", () => {
    const r = checkBid(input.value, max); if (!r.ok || bidPending) return;
    if (send({ t: "bid", amount: r.amount })) { bidPending = true; validateBid(); }   // sem conexão: avisa e o botão continua ativo
  });
  $("bid-pass").addEventListener("click", () => send({ t: "pass" }));
}

