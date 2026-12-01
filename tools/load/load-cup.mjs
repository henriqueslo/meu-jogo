/* Carga de campeonatos de 8 jogadores (as mensagens mais pesadas: ~12 KB por estado × 8 jogadores).
 * Uso: node load-cup.mjs <salas> <pasta do repo> */
import WebSocket from "ws";
import { pathToFileURL } from "node:url";
const BASE = "localhost:8799", ORIGIN = "http://localhost:8799", SALAS = Number(process.argv[2] ?? 20), JOG = 8;
const repo = pathToFileURL(process.argv[3].replace(/\\/g, "/") + "/").href;
const { LINEUPS } = await import(repo + "site/js/data.js");
const lu = (id) => LINEUPS.find((l) => l.id === id);
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
const pct = (xs, p) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const CODES = {};
const S = { msgs: 0, bytes: 0, maxMsg: 0, erros: 0, fechadas: 0, acks: [], feitos: 0, tAdv: [] };

function robo(code, nome) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://${BASE}/api/v1/cups/${code}/ws`, { headers: { Origin: ORIGIN } });
    const r = { ws, slot: null, view: null, pend: null, n: 0, estilo: false };
    ws.on("open", () => ws.send(JSON.stringify({ t: "hello", name: nome })));
    ws.on("error", () => S.erros++); ws.on("close", () => S.fechadas++);
    ws.on("message", (raw) => {
      const txt = raw.toString(), m = JSON.parse(txt); S.msgs++; S.bytes += txt.length; S.maxMsg = Math.max(S.maxMsg, txt.length);
      if (m.t === "welcome") { r.slot = m.slot; return resolve(r); }
      if (m.t === "error") { S.erros++; CODES[m.code] = (CODES[m.code] ?? 0) + 1; return; }
      if (m.t !== "state") return;
      r.view = m;
      if (r.pend) { S.acks.push(performance.now() - r.pend); r.pend = null; }
      const cheio = Object.keys(m.you?.squad ?? {}).length;
      if (m.phase === "draft" && !m.you.draftDone && cheio === r.n) {
        r.n = cheio + 1;
        let pick = null;
        for (const id of m.you.offers) for (const p of lu(id).jogadores) if (!pick && !(p.papel in m.you.squad) && !Object.values(m.you.squad).some((x) => x.nick === p.nick)) pick = { lineupId: id, nick: p.nick };
        r.pend = performance.now();
        if (pick) ws.send(JSON.stringify({ t: "pick", ...pick })); else { r.n = cheio; ws.send(JSON.stringify({ t: "refresh" })); }   // sem ninguém escalável nas 3 lineups: atualiza, como uma pessoa faria
      } else if (m.phase === "draft" && m.you.draftDone && !m.you.style && !r.estilo) { r.estilo = true; r.pend = performance.now(); ws.send(JSON.stringify({ t: "style", style: "tatico" })); }
      else if (m.phase === "running" && r.slot === 0 && !r.espera) { r.espera = true; setTimeout(() => { r.espera = false; if (r.ws.readyState === 1 && r.view.phase === "running") { r.pend = performance.now(); ws.send(JSON.stringify({ t: "advance" })); } }, 20); }
      else if (m.phase === "done" && !r.fim) { r.fim = true; S.feitos++; }
    });
  });
}
console.log(`${SALAS} campeonatos × ${JOG} jogadores = ${SALAS * JOG} WebSockets, todos jogando até o fim\n`);
const t0 = performance.now(), salas = [];
for (let i = 0; i < SALAS; i += 5) salas.push(...(await Promise.all(Array.from({ length: Math.min(5, SALAS - i) }, async (_, k) => {
  const { code } = await (await fetch(`http://${BASE}/api/v1/cups`, { method: "POST", headers: { "cf-connecting-ip": ip() } })).json();
  const robos = []; for (let j = 0; j < JOG; j++) robos.push(await robo(code, `C${i + k}J${j}`)); return { code, robos };
}))));
console.log(`salas criadas e jogadores dentro: ${((performance.now() - t0) / 1000).toFixed(1)} s`);
const j0 = performance.now(), m0 = S.msgs, b0 = S.bytes;
for (const s of salas) s.robos[0].ws.send(JSON.stringify({ t: "start" }));
while (S.feitos < SALAS * JOG && performance.now() - j0 < 90000) await espera(200);
const dt = (performance.now() - j0) / 1000;
console.log(`\njogadores que viram o resultado final: ${S.feitos}/${SALAS * JOG} em ${dt.toFixed(1)} s`);
console.log(`  mensagens recebidas: ${S.msgs - m0} (${((S.msgs - m0) / dt).toFixed(0)}/s) · ${(((S.bytes - b0) / dt) / 1024).toFixed(0)} KB/s · maior ${(S.maxMsg / 1024).toFixed(1)} KB · média ${((S.bytes - b0) / (S.msgs - m0) / 1024).toFixed(1)} KB`);
console.log(`  latência ação→estado: n=${S.acks.length} · p50 ${pct(S.acks, .5).toFixed(0)} ms · p95 ${pct(S.acks, .95).toFixed(0)} ms · p99 ${pct(S.acks, .99).toFixed(0)} ms · máx ${Math.max(0, ...S.acks).toFixed(0)} ms`);
console.log(`  erros ${S.erros} ${JSON.stringify(CODES)} · conexões fechadas ${S.fechadas}`);
for (const s of salas) for (const r of s.robos) try { r.ws.close(); } catch { /* ok */ }
await espera(500); process.exit(0);
