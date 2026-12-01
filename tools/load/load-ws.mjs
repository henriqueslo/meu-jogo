/* Carga de WebSocket: R salas de leilão (5 jogadores cada, robôs) jogando ao mesmo tempo contra `wrangler dev --local`.
 * Mede: criação/entrada, latência lance→estado, mensagens e bytes por segundo, quedas.
 * Uso: node load-ws.mjs <salas> <segundos> */
import WebSocket from "ws";
const BASE = "localhost:8799", ORIGIN = "http://localhost:8799";
const SALAS = Number(process.argv[2] ?? 10), SEG = Number(process.argv[3] ?? 40), JOG = 5;
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
const pct = (xs, p) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

const S = { msgs: 0, bytes: 0, acks: [], erros: 0, fechadas: 0, abertas: 0, estados: 0, maxMsg: 0, fases: {}, lotes: 0, conexao: [] };

function robo(code, nome) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const ws = new WebSocket(`ws://${BASE}/api/v1/auctions/${code}/ws`, { headers: { Origin: ORIGIN } });
    const r = { ws, slot: null, view: null, pend: null, idxLance: -1 };
    ws.on("open", () => { S.abertas++; ws.send(JSON.stringify({ t: "hello", name: nome })); });
    ws.on("error", () => S.erros++);
    ws.on("close", () => S.fechadas++);
    ws.on("message", (raw) => {
      const txt = raw.toString(), m = JSON.parse(txt); S.msgs++; S.bytes += txt.length; S.maxMsg = Math.max(S.maxMsg, txt.length);
      if (m.t === "welcome") { r.slot = m.slot; S.conexao.push(performance.now() - t0); return resolve(r); }
      if (m.t === "error") { S.erros++; return; }
      if (m.t !== "state") return;
      S.estados++; r.view = m; S.fases[m.phase] = (S.fases[m.phase] ?? 0) + 1;
      if (r.pend && ((m.you?.submitted) || m.step !== "bidding")) { S.acks.push(performance.now() - r.pend); r.pend = null; }
      if (m.phase === "auction" && m.step === "bidding" && m.you.canBid && !m.you.submitted && r.idxLance !== m.idx) {
        r.idxLance = m.idx;
        setTimeout(() => {
          const v = r.view; if (!v || v.idx !== m.idx || v.step !== "bidding" || v.you.submitted) return;
          r.pend = performance.now();
          ws.send(JSON.stringify(Math.random() < 0.6 ? { t: "bid", amount: 1 + Math.floor(Math.random() * Math.max(1, Math.min(10, v.you.maxBid))) } : { t: "pass" }));
        }, 30 + Math.random() * 300);
      }
      if (m.phase === "style" && !m.you.style) ws.send(JSON.stringify({ t: "style", style: ["rush", "tatico", "aim"][r.slot % 3] }));
      if (m.phase === "running" && r.slot === 0 && !r.avanca) { r.avanca = setInterval(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: "advance" })); }, 250); }
      if (m.phase === "done" && r.avanca) { clearInterval(r.avanca); r.avanca = null; }
    });
  });
}

async function criaSala(i) {
  const res = await fetch(`http://${BASE}/api/v1/auctions`, { method: "POST", headers: { "cf-connecting-ip": ip() } });
  const { code } = await res.json();
  const robos = []; for (let j = 0; j < JOG; j++) robos.push(await robo(code, `R${i}J${j}`));
  return { code, robos };
}

console.log(`${SALAS} salas × ${JOG} jogadores = ${SALAS * JOG} WebSockets · ${SEG}s de jogo\n`);
const tIni = performance.now();
const salas = []; for (let i = 0; i < SALAS; i += 5) salas.push(...(await Promise.all(Array.from({ length: Math.min(5, SALAS - i) }, (_, k) => criaSala(i + k)))));
console.log(`criar ${SALAS} salas e entrar ${SALAS * JOG} jogadores: ${((performance.now() - tIni) / 1000).toFixed(1)} s · conexão→welcome p50 ${pct(S.conexao, .5).toFixed(0)} ms · p95 ${pct(S.conexao, .95).toFixed(0)} ms · p99 ${pct(S.conexao, .99).toFixed(0)} ms`);
for (const s of salas) s.robos[0].ws.send(JSON.stringify({ t: "start" }));
const j0 = performance.now(), m0 = S.msgs, b0 = S.bytes;
await espera(SEG * 1000);
const dt = (performance.now() - j0) / 1000;
const fases = {}; for (const s of salas) { const f = s.robos[1].view?.phase ?? "?"; fases[f] = (fases[f] ?? 0) + 1; }
const lotes = salas.map((s) => s.robos[1].view?.idx ?? 0);
console.log(`\nDurante ${dt.toFixed(0)} s de jogo:`);
console.log(`  mensagens recebidas : ${S.msgs - m0} (${((S.msgs - m0) / dt).toFixed(0)}/s) · ${(((S.bytes - b0) / dt) / 1024).toFixed(0)} KB/s no total · maior mensagem ${(S.maxMsg / 1024).toFixed(1)} KB`);
console.log(`  latência lance→estado (ack): n=${S.acks.length} · p50 ${pct(S.acks, .5).toFixed(0)} ms · p95 ${pct(S.acks, .95).toFixed(0)} ms · p99 ${pct(S.acks, .99).toFixed(0)} ms · máx ${Math.max(0, ...S.acks).toFixed(0)} ms`);
console.log(`  salas por fase: ${JSON.stringify(fases)} · leilão atual (mediana): ${pct(lotes, .5)}`);
console.log(`  erros ${S.erros} · conexões fechadas ${S.fechadas}/${S.abertas}`);
for (const s of salas) for (const r of s.robos) { try { r.ws.close(); } catch { /* ok */ } if (r.avanca) clearInterval(r.avanca); }
await espera(500); process.exit(0);
