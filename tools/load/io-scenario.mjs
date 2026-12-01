/* Cenário curto e repetível para contar escritas: criar/consultar salas (HTTP) + 1 envio diário. WebSocket fica nos outros scripts. */
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
const repo = pathToFileURL(process.argv[2].replace(/\\/g, "/") + "/").href;
const E = await import(repo + "site/js/engine.js"), D = await import(repo + "site/js/data.js");
const BASE = "http://localhost:8799", lu = (id) => D.LINEUPS.find((l) => l.id === id);
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
const daily = await (await fetch(BASE + "/api/v1/daily")).json();
const d = new E.Draft(daily.seed);
while (!d.done) { let pick = null; for (const id of d.offers) for (const p of lu(id).jogadores) if (!pick && !(p.papel in d.picks) && !Object.values(d.picks).some((x) => x.nick === p.nick)) pick = { id, nick: p.nick }; d.pick(pick.id, pick.nick); }
const log = E.actionsToLog(d.actions);
const N = 20; let ok = 0;
const codes = [];
for (let i = 0; i < N; i++) { const r = await fetch(BASE + "/api/v1/auctions", { method: "POST", headers: { "cf-connecting-ip": ip() } }); if (r.status === 201) { ok++; codes.push((await r.json()).code); } }
for (const c of codes) { const r = await fetch(`${BASE}/api/v1/auctions/${c}`, { headers: { "cf-connecting-ip": ip() } }); if (r.status === 200) ok++; }
for (let i = 0; i < N; i++) { const r = await fetch(BASE + "/api/v1/daily/entries", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip() }, body: JSON.stringify({ player_id: randomUUID(), team_name: "Bot " + i, style: "tatico", draft: log }) }); if (r.status === 201) ok++; }
console.log(`HTTP: ${ok} de ${N * 3} respostas OK (${N} criar sala + ${N} info + ${N} envios diários)`);
