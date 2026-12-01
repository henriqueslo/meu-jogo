/* Carga HTTP contra `wrangler dev --local` (Worker + D1 em SQLite local + Durable Objects reais do workerd).
 * Uso: node load-http.mjs <pasta do repo> [segundos] */
import autocannon from "autocannon";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
const repo = pathToFileURL(process.argv[2].replace(/\\/g, "/") + "/").href;
const E = await import(repo + "site/js/engine.js"), D = await import(repo + "site/js/data.js");
const BASE = "http://localhost:8799", SEG = Number(process.argv[3] ?? 12);
const lu = (id) => D.LINEUPS.find((l) => l.id === id);
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

const daily = await (await fetch(BASE + "/api/v1/daily")).json();
function draftLog(seed) {
  const d = new E.Draft(seed);
  while (!d.done) { let pick = null; for (const id of d.offers) for (const p of lu(id).jogadores) if (!pick && !(p.papel in d.picks) && !Object.values(d.picks).some((x) => x.nick === p.nick)) pick = { id, nick: p.nick }; d.pick(pick.id, pick.nick); }
  return E.actionsToLog(d.actions);
}
const log = draftLog(daily.seed);
console.log(`dia ${daily.day} · seed ${daily.seed} · duração ${SEG}s por cenário\n`);

const linhas = [];
async function roda(nome, opts) {
  const r = await autocannon({ url: BASE, duration: SEG, ...opts });
  const ok = r["2xx"], ruim = r.non2xx, st = Object.entries(r.statusCodeStats ?? {}).map(([k, v]) => `${k}:${v.count}`).join(" ");
  linhas.push({ nome, con: opts.connections, rps: Math.round(r.requests.average), p50: r.latency.p50, p97: r.latency.p97_5, p99: r.latency.p99, max: r.latency.max, ok, ruim, err: r.errors, st });
  console.log(`${nome.padEnd(46)} ${String(opts.connections).padStart(3)} conex · ${String(Math.round(r.requests.average)).padStart(5)} req/s · p50 ${String(r.latency.p50).padStart(4)} ms · p97,5 ${String(r.latency.p97_5).padStart(4)} · p99 ${String(r.latency.p99).padStart(4)} · máx ${String(r.latency.max).padStart(5)} · 2xx ${ok} · não-2xx ${ruim} · erros ${r.errors} [${st}]`);
}

await roda("GET /api/v1/daily (sem D1)", { connections: 50, path: "/api/v1/daily" });
await roda("GET /api/v1/health (1 SELECT no D1)", { connections: 50, path: "/api/v1/health" });
await roda("GET /api/v1/daily  (200 conexões)", { connections: 200, path: "/api/v1/daily" });

const body = (nome) => JSON.stringify({ player_id: randomUUID(), team_name: nome, style: "tatico", draft: log });
await roda("POST /daily/entries (validar+simular+4 D1)", {
  connections: 20,
  requests: [{ method: "POST", path: "/api/v1/daily/entries", setupRequest: (req) => ({ ...req, headers: { "content-type": "application/json", "cf-connecting-ip": ip() }, body: body("Bot " + Math.floor(Math.random() * 1e6)) }) }],
});
const total = await (await fetch(BASE + "/api/v1/daily/leaderboard?limit=50")).json();
console.log(`   (ranking já com linhas: top50 devolve ${total.data.length})`);
await roda("GET /daily/leaderboard?limit=10 (D1)", { connections: 50, path: "/api/v1/daily/leaderboard?limit=10" });
await roda("GET /daily/leaderboard?limit=50 (D1)", { connections: 50, path: "/api/v1/daily/leaderboard?limit=50" });

await roda("POST /api/v1/auctions (criar sala: DO + 2 D1)", {
  connections: 20,
  requests: [{ method: "POST", path: "/api/v1/auctions", setupRequest: (req) => ({ ...req, headers: { "cf-connecting-ip": ip() } }) }],
});
const sala = await (await fetch(BASE + "/api/v1/auctions", { method: "POST", headers: { "cf-connecting-ip": ip() } })).json();
await roda("GET /api/v1/auctions/:code (info: DO + 2 D1)", {
  connections: 20,
  requests: [{ method: "GET", path: `/api/v1/auctions/${sala.code}`, setupRequest: (req) => ({ ...req, headers: { "cf-connecting-ip": ip() } }) }],
});

/* O que os contadores do D1 registraram (cada resposta contada = 1 escrita) */
console.log("\nResumo:\n" + linhas.map((l) => `${l.nome.padEnd(48)} ${String(l.rps).padStart(5)} req/s  p99 ${String(l.p99).padStart(4)} ms  não-2xx ${l.ruim}`).join("\n"));
