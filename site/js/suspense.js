/* Suspense das partidas: em vez de mostrar o resultado pronto, a partida do jogador é "transmitida ao vivo" — o mapa começa, o placar
 * sobe round a round (devagar na reta final) e só no fim aparece quem venceu. O resultado já existe (o motor é determinístico); isto é só a
 * ENCENAÇÃO, calculada por funções PURAS (roteiro) + uma casca fina que mexe no DOM. Respeita "reduzir movimento" (sem suspense, resultado na hora)
 * e dá para pular. Tudo o que revelaria o resultado (placar, mapas, campanha, outros jogos) fica coberto até o fim. */
import { hashSeed, mulberry32, shuffle } from "./engine.js";
import { esc } from "./render.js";

/* Tempo máximo da transmissão de uma série (ms): o suspense não pode virar novela. */
export const MAX_MS = { 1: 4500, 3: 9500, 5: 13500 };
const BASE_MS = { 1: 150, 3: 115, 5: 100 };             // intervalo base entre rounds; séries longas têm rounds mais rápidos

/* ------------------------------ roteiro (puro) ------------------------------ */
/* A história de UM mapa: quem ganhou cada round, de modo que o placar final seja o real. Sem prorrogação, o vencedor faz o último round
 * e ninguém chega a 13 antes; com prorrogação o mapa passa por 12-12 e o vencedor leva o último round. Determinística (mapa + placar). */
export function roundSequence(m) {
  const rand = mulberry32(hashSeed(`${m.map}|${m.a}|${m.b}`));
  const vencA = m.a > m.b, W = vencA ? "A" : "B", L = vencA ? "B" : "A";
  const wn = vencA ? m.a : m.b, ln = vencA ? m.b : m.a;
  const mistura = (nW, nL) => shuffle([...Array(nW).fill(W), ...Array(nL).fill(L)], rand);
  if (!m.ot) return [...mistura(wn - 1, ln), W];                                   // regulamentar: o último round é do vencedor
  const reg = shuffle([...Array(12).fill("A"), ...Array(12).fill("B")], rand);     // 12-12 em qualquer ordem
  return [...reg, ...mistura(wn - 12 - 1, ln - 12), W];                            // prorrogações
}

/* O roteiro da série: passos com o instante (ms desde o começo) em que cada coisa aparece. */
export function buildTimeline(match) {
  const bo = match.bo, base = BASE_MS[bo] ?? 120, passos = [];
  let t = 0, winsA = 0, winsB = 0;
  match.maps.forEach((m, i) => {
    passos.push({ at: t, kind: "mapStart", i, map: m.map, ot: m.ot });
    t += 800;                                                                       // o mapa carrega: tensão antes do primeiro round
    const rand = mulberry32(hashSeed(`ritmo|${m.map}|${m.a}|${m.b}`));
    let a = 0, b = 0;
    for (const w of roundSequence(m)) {
      const alto = Math.max(a, b), empatado = a === b && a >= 11;
      const tensao = empatado ? 3.2 : alto >= 12 ? 2.6 : alto >= 10 ? 1.8 : 1;       // quanto mais perto do fim, mais devagar
      t += Math.round(base * tensao * (0.85 + rand() * 0.3));
      if (w === "A") a++; else b++;
      passos.push({ at: t, kind: "round", i, a, b });
    }
    if (m.a > m.b) winsA++; else winsB++;
    t += 400; passos.push({ at: t, kind: "mapEnd", i, a: m.a, b: m.b, winsA, winsB });
    t += i === match.maps.length - 1 ? 800 : 1100;                                  // respiro entre os mapas
  });
  passos.push({ at: t, kind: "final" });
  const teto = MAX_MS[bo] ?? 13500, escala = t > teto ? teto / t : 1;               // séries compridas aceleram para caber no teto
  if (escala < 1) for (const p of passos) p.at = Math.round(p.at * escala);
  return { steps: passos, total: passos.at(-1).at };
}

/* O que a tela mostra quando o suspense é pulado (ou desligado): o resultado inteiro. */
export function estadoFinal(match) {
  return { winsA: match.winsA, winsB: match.winsB, vencedor: match.winsA > match.winsB ? "A" : "B", mapas: match.maps.map((m) => ({ ...m })) };
}

/* ------------------------------ marcação ------------------------------ */
const HINT = "▾ clique pra ver o K/D da partida";
const otTxt =(m) => (m.ot ? ` <span style="color:var(--t);">· ${m.ot > 1 ? m.ot + "x " : ""}PRORROGAÇÃO</span>` : "");

/* O cartão de uma partida. `m`: { a:{nome,isUser}, b:{...}, bo, winsA, winsB, winner:"A"|"B", maps:[{map,a,b,ot}] }.
 * `tag`: etiqueta do canto, só "amigo" quando você assiste ao jogo de outro jogador (o seu time já se destaca pela cor do cartão).
 * `live`: nasce coberto (placar 0×0, mapas escondidos) e é preenchido por playLive(). `details`: HTML do painel de K/D (só no solo). */
export function matchCardHTML(m, { mine = false, tag = "", mid, live = false, delay = 0, details = "" } = {}) {
  const lado = (s) => `${s.isUser ? "you" : ""}`;
  const cls = (side) => (live ? "" : m.winner === side ? " winner" : " loser");
  return `<div class="card${mine ? " mine" : tag ? " amigo" : ""}${live ? " live" : ""}" style="${details ? "cursor:pointer; " : ""}animation-delay:${delay}ms;"${details ? ` data-toggle="${mid}"` : ""}${live ? ' data-live="1"' : ""}>
    ${tag ? `<span class="mine-tag">${esc(tag)}</span>` : ""}
    <div class="row">
      <div class="${lado(m.a)}" style="font-weight:700;">${esc(m.a.nome)}</div>
      <div class="vs">Bo${m.bo}</div>
      <div class="${lado(m.b)}" style="font-weight:700; text-align:right;">${esc(m.b.nome)}</div>
    </div>
    <div class="row" style="margin-top:4px;">
      <div class="score${cls("A")}" data-side="a">${live ? 0 : m.winsA}</div><div class="vs">×</div><div class="score${cls("B")}" data-side="b">${live ? 0 : m.winsB}</div>
    </div>
    ${live ? '<div class="live-line" aria-hidden="true"><span class="ao-vivo"><i></i>ao vivo</span><span class="live-ticker mono" data-ticker></span></div>' : ""}
    ${m.maps.map((mp, i) => `<div class="maprow${live ? " pendente" : ""}" data-i="${i}"${live ? ' aria-hidden="true"' : ""}><span>${esc(mp.map)}${otTxt(mp)}</span><span>${mp.a} - ${mp.b}</span></div>`).join("")}
    ${live ? `<div class="live-foot" data-foot><button class="secondary live-skip" type="button" data-skip>Pular <svg class="ico" aria-hidden="true" focusable="false"><use href="/icons.svg#i-skip"/></svg></button></div>`
      : details ? `<div class="live-foot" data-foot>${HINT}</div>` : ""}
    ${details ? `<div id="${mid}-details" data-details style="display:none; margin-top:8px; border-top:1px solid var(--line); padding-top:8px;">${details}</div>` : ""}
  </div>`;
}

/* Bloco que só aparece quando o suspense termina: o conteúdo real fica oculto (visibility) e uma capa de mesmo tamanho avisa que está rolando. */
export function spoilHTML(inner, capa, { cls = "" } = {}) {
  return `<div class="spoil${cls ? " " + cls : ""}" data-spoil><div class="spoil-body" aria-hidden="true">${inner}</div><div class="spoil-cover" role="status">${esc(capa)}</div></div>`;
}

/* ------------------------------ casca de DOM ------------------------------ */
export const reduzido = () => !!(globalThis.matchMedia && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches);

function pintaFinal(card, match) {
  const e = estadoFinal(match);
  card.classList.remove("live");
  card.querySelector('[data-side="a"]').textContent = e.winsA; card.querySelector('[data-side="b"]').textContent = e.winsB;
  card.querySelector('[data-side="a"]').className = "score " + (e.vencedor === "A" ? "winner" : "loser");
  card.querySelector('[data-side="b"]').className = "score " + (e.vencedor === "B" ? "winner" : "loser");
  card.querySelectorAll(".maprow").forEach((r) => { r.classList.remove("pendente"); r.removeAttribute("aria-hidden"); });
  const tk = card.querySelector("[data-ticker]"); if (tk) tk.textContent = "Fim de jogo"; card.querySelector(".ao-vivo")?.remove();
  const foot = card.querySelector("[data-foot]");
  if (foot) foot.textContent = card.querySelector("[data-details]") ? HINT : "";
}

/* Transmite a partida no cartão. Devolve { skip(), terminou }. `agora`/`agenda` podem ser trocados (testes). */
export function playLive(card, match, { onDone = () => {}, agora = () => performance.now(), agenda = setTimeout, cancela = clearTimeout } = {}) {
  const { steps } = buildTimeline(match), ticker = card.querySelector("[data-ticker]");
  const placar = { a: card.querySelector('[data-side="a"]'), b: card.querySelector('[data-side="b"]') };
  const ctl = { terminou: false, skip() { acaba(true); } };
  const t0 = agora(); let i = 0, timer = null;
  const aplica = (p) => {
    if (p.kind === "mapStart" && ticker) ticker.textContent = `${p.map}${p.ot ? " · prorrogação" : ""} · 0 - 0`;
    else if (p.kind === "round" && ticker) { ticker.textContent = `${match.maps[p.i].map} · ${p.a} - ${p.b}`; ticker.classList.remove("tick"); void ticker.offsetWidth; ticker.classList.add("tick"); }
    else if (p.kind === "mapEnd") {
      const r = card.querySelector(`.maprow[data-i="${p.i}"]`); r?.classList.remove("pendente"); r?.removeAttribute("aria-hidden"); r?.classList.add("revela");
      placar.a.textContent = p.winsA; placar.b.textContent = p.winsB; for (const s of [placar.a, placar.b]) { s.classList.remove("pop"); void s.offsetWidth; s.classList.add("pop"); }
      if (ticker) ticker.textContent = `${match.maps[p.i].map} · fim · ${p.a} - ${p.b}`;
    }
  };
  function acaba(pulado) {
    if (ctl.terminou) return;
    ctl.terminou = true; cancela(timer);
    pintaFinal(card, match);
    card.classList.add(match.winner === (match.minha ?? "A") ? "venceu" : "perdeu");
    onDone({ pulado });
  }
  const tick = () => {
    const dt = agora() - t0;
    while (i < steps.length && steps[i].at <= dt) { const p = steps[i++]; if (p.kind === "final") return acaba(false); aplica(p); }
    if (!ctl.terminou) timer = agenda(tick, Math.max(16, steps[i].at - dt));
  };
  card.querySelector("[data-skip]")?.addEventListener("click", (e) => { e.stopPropagation(); ctl.skip(); });
  timer = agenda(tick, 0);
  return ctl;
}

/* Revela (com um pequeno escalonamento) tudo o que estava coberto. */
export function revelaCapas(raiz, { passo = 90 } = {}) {
  raiz.querySelectorAll("[data-spoil]:not(.revelado)").forEach((el, k) => {
    el.style.setProperty("--atraso", `${k * passo}ms`);
    el.classList.add("revelado"); el.querySelector(".spoil-body")?.removeAttribute("aria-hidden"); el.querySelector(".spoil-cover")?.remove();
  });
}
