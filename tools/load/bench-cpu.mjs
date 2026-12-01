/* Microbenchmarks de CPU do servidor (Node/V8). O workerd usa o mesmo V8; os números absolutos mudam com a máquina,
 * mas mostram o que é caro e o que não é. Uso: node bench-cpu.mjs <pasta do repo> */
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
const base = pathToFileURL(process.argv[2].replace(/\\/g, "/") + "/").href;
const E = await import(base + "site/js/engine.js");
const D = await import(base + "site/js/data.js");
const { Auction } = await import(base + "worker/auction.js");
const { Cup } = await import(base + "worker/cup.js");
const { LINEUPS } = D;
const lu = (id) => LINEUPS.find((l) => l.id === id);

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const stat = (xs) => `média ${(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(3)} · p50 ${pct(xs, .5).toFixed(3)} · p95 ${pct(xs, .95).toFixed(3)} · p99 ${pct(xs, .99).toFixed(3)} · máx ${Math.max(...xs).toFixed(3)} ms`;
const time = (n, fn) => { const out = []; for (let i = 0; i < n; i++) { const t = performance.now(); fn(i); out.push(performance.now() - t); } return out; };
const kb = (o) => (Buffer.byteLength(typeof o === "string" ? o : JSON.stringify(o)) / 1024).toFixed(1) + " KB";
console.log("Node", process.version, "\n");

/* ---------- 1) Desafio diário: o que o servidor faz em cada envio (POST /daily/entries) ---------- */
function draftLog(seed) {
  const d = new E.Draft(seed);
  while (!d.done) {
    let pick = null;
    for (const id of d.offers) for (const p of lu(id).jogadores) if (!pick && !(p.papel in d.picks) && !Object.values(d.picks).some((x) => x.nick === p.nick)) pick = { id, nick: p.nick };
    d.pick(pick.id, pick.nick);
  }
  return E.actionsToLog(d.actions);
}
const logs = Array.from({ length: 300 }, (_, i) => ({ seed: 1000 + i * 7919, log: draftLog(1000 + i * 7919) }));
const estilos = E.STYLES;
console.log("== Desafio diário (um envio)");
const tVerify = time(300, (i) => E.resolveSquad(E.verifyDraft(logs[i].seed, logs[i].log)));
console.log("verifyDraft + resolveSquad :", stat(tVerify));
const squads = logs.map((l) => E.resolveSquad(E.verifyDraft(l.seed, l.log)));
const tSim = time(300, (i) => { const t = E.createTournament({ teamName: "Time " + i, squad: squads[i], style: estilos[i % 3], seed: logs[i].seed }); E.playToEnd(t); E.summarize(t); });
console.log("simulação do campeonato    :", stat(tSim));
const tTot = time(300, (i) => { const sq = E.resolveSquad(E.verifyDraft(logs[i].seed, logs[i].log)); const t = E.createTournament({ teamName: "T", squad: sq, style: "tatico", seed: logs[i].seed }); E.playToEnd(t); E.summarize(t); });
console.log("TOTAL (validação + simulação):", stat(tTot));
console.log("payload do POST:", kb({ player_id: crypto.randomUUID(), team_name: "Time Exemplo", style: "tatico", draft: logs[0].log }));

/* ---------- 2) Leilão com 5 jogadores ---------- */
console.log("\n== Leilão (5 jogadores)");
const ALL = [true, true, true, true, true], T0 = 1_000_000;
const a = Auction.create("ABC234", 42); for (let i = 0; i < 5; i++) a.join("Time " + "ABCDE"[i]);
a.apply(0, { t: "start" }, { now: T0, connected: ALL });
let now = T0, lances = 0; const tApply = [], tViews = [], tViewAll = [], viewBytes = []; let guard = 0;
while (a.phase === "auction" && guard++ < 400) {
  const v0 = a.view(0, ALL, now);
  if (v0.step === "bidding") for (let s = 0; s < 5; s++) {
    const v = a.view(s, ALL, now);
    if (v.you.canBid) { const t = performance.now(); a.apply(s, Math.random() < .6 ? { t: "bid", amount: 1 + Math.floor(Math.random() * Math.min(12, v.you.maxBid)) } : { t: "pass" }, { now: now + s, connected: ALL }); tApply.push(performance.now() - t); lances++; }
  }
  const t1 = performance.now(); const vs = [0, 1, 2, 3, 4].map((s) => a.view(s, ALL, now)); tViewAll.push(performance.now() - t1);
  tViews.push(tViewAll.at(-1) / 5); viewBytes.push(Buffer.byteLength(JSON.stringify(vs[0])));
  now = a.nextDeadline() ?? now; a.tick(now, ALL);
}
console.log("leilões:", a.history.length, "· lances/passes:", lances);
console.log("apply(bid|pass)            :", stat(tApply));
console.log("view() de UM jogador       :", stat(tViews));
console.log("broadcast (5 views) por msg:", stat(tViewAll));
console.log("tamanho de 1 estado (leilão):", `mín ${(Math.min(...viewBytes) / 1024).toFixed(1)} · máx ${(Math.max(...viewBytes) / 1024).toFixed(1)} KB`);
const tJson = time(200, () => JSON.stringify(a.toJSON()));
console.log("toJSON+stringify (salvar)  :", stat(tJson), "·", kb(a.toJSON()));
const tFrom = time(100, () => Auction.fromJSON(JSON.parse(JSON.stringify(a.toJSON()))));
console.log("fromJSON (acordar a sala)  : fase", a.phase, "·", stat(tFrom));
const SUM = { style: "tatico" };
for (let s = 0; s < 5; s++) a.apply(s, { t: "style", style: ["rush", "tatico", "aim"][s % 3] }, { now, connected: ALL });
console.log("fase depois dos estilos    :", a.phase);
const tRun = [], tRunViews = []; let g2 = 0;
while (a.phase === "running" && g2++ < 40) { const t = performance.now(); a.apply(0, { t: "advance" }, { now, connected: ALL }); tRun.push(performance.now() - t); const t2 = performance.now(); const vs = [0, 1, 2, 3, 4].map((s) => a.view(s, ALL, now)); tRunViews.push(performance.now() - t2); SUM.bytes = Buffer.byteLength(JSON.stringify(vs[0])); }
console.log("advance (1 etapa do torneio):", stat(tRun));
console.log("5 views durante o torneio   :", stat(tRunViews));
console.log("estado final (done), 1 view :", (SUM.bytes / 1024).toFixed(1), "KB · fase", a.phase);
const tFromDone = time(50, () => Auction.fromJSON(JSON.parse(JSON.stringify(a.toJSON()))));
console.log("fromJSON na fase 'done' (acordar a sala depois do torneio):", stat(tFromDone));

/* ---------- 3) Campeonato com 8 jogadores ---------- */
console.log("\n== Campeonato (8 jogadores)");
const ALL8 = Array(8).fill(true);
const c = Cup.create("ABC234", 77); for (let i = 0; i < 8; i++) c.join("Time " + "ABCDEFGH"[i]);
c.apply(0, { t: "start" }, { connected: ALL8 });
const tDraftView = [], tDraftApply = [];
for (let s = 0; s < 8; s++) while (!c.players[s].draft.done) {
  const t0 = performance.now(); const v = c.view(s, ALL8); tDraftView.push(performance.now() - t0);
  let pick = null; for (const id of v.you.offers) for (const p of lu(id).jogadores) if (!pick && !(p.papel in v.you.squad) && !Object.values(v.you.squad).some((x) => x.nick === p.nick)) pick = { lineupId: id, nick: p.nick };
  const t1 = performance.now(); c.apply(s, { t: "pick", ...pick }, { connected: ALL8 }); tDraftApply.push(performance.now() - t1);
}
console.log("apply(pick)                :", stat(tDraftApply));
console.log("view() no draft            :", stat(tDraftView), "·", kb(c.view(0, ALL8)));
for (let s = 0; s < 8; s++) c.apply(s, { t: "style", style: "tatico" }, { connected: ALL8 });
const tAdv = [], tAdvViews = []; let g3 = 0, bytes3 = 0;
while (c.phase === "running" && g3++ < 40) { const t = performance.now(); c.apply(0, { t: "advance" }, { connected: ALL8 }); tAdv.push(performance.now() - t); const t2 = performance.now(); const vs = ALL8.map((_, s) => c.view(s, ALL8)); tAdvViews.push(performance.now() - t2); bytes3 = Buffer.byteLength(JSON.stringify(vs[0])); }
console.log("advance (1 etapa)          :", stat(tAdv));
console.log("8 views (broadcast)        :", stat(tAdvViews), "· 1 estado:", (bytes3 / 1024).toFixed(1), "KB");
const tFromCup = time(50, () => Cup.fromJSON(JSON.parse(JSON.stringify(c.toJSON()))));
console.log("fromJSON na fase 'done'    :", stat(tFromCup), "· toJSON:", kb(c.toJSON()));
