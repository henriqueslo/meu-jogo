/* Textos de compartilhar, UM POR MODO — funções puras (sem DOM, sem relógio), então dá para testar cada frase.
 *   - modo rápido: o time e a campanha de quem jogou sozinho;
 *   - desafio semanal: a semana, a posição no ranking e o convite para jogar o MESMO draft;
 *   - campeonato e leilão (salas): um resumo da SALA, com a posição de cada amigo, e não só o resultado individual.
 * Nomes de time vêm de outros jogadores: aqui entram só em texto puro (o compartilhamento não interpreta HTML).
 * O leilão nunca diz "campeonato" (é o torneio dele): os dois modos de sala têm vocabulário próprio. */

const nicks = (lineup) => lineup.map((p) => p.nick).join(", ");
const linhaSuico = (w, l) => `Primeira Fase: ${"🟩".repeat(w)}${"🟥".repeat(l)} (${w}-${l})`;
const rodape = (url, convite) => `\n\n🎮 ${convite}: ${url}`;

/* ------------------------------ modo rápido ------------------------------ */
export function soloShare({ team, wins, losses, perfeito, champion, playoffs, lineup, url }) {
  let abertura, desafio;
  if (perfeito) { abertura = `💎🏆 FIZ O MAJOR PERFEITO com o ${team}!`; desafio = "Campeão sem perder UM único mapa. Duvido você repetir essa. 😏"; }
  else if (champion) { abertura = `🏆 Fui CAMPEÃO DO MAJOR com o ${team}!`; desafio = "Olha onde eu cheguei — será que você consegue fazer melhor? 👀"; }
  else if (playoffs) { abertura = `🎯 Cheguei aos playoffs do Major com o ${team}.`; desafio = "Parei antes do título. Aposto que você não passa daí também. 😅"; }
  else { abertura = `❌ Meu ${team} caiu na Primeira Fase (${wins}-${losses}).`; desafio = "Monta um time melhor que o meu, então. Duvido. 🤨"; }
  return `${abertura}\n${desafio}\n\n${linhaSuico(wins, losses)}\nLineUp: ${nicks(lineup)}${rodape(url, "Monte o seu")}`;
}

/* ------------------------------ desafio semanal ------------------------------ */
/* "2026-12-01" → "01/12"; qualquer outra coisa volta como veio. */
export const diaCurto = (dia) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(dia)); return m ? `${m[2]}/${m[1]}` : String(dia); };

export function dailyShare({ team, wins, losses, perfeito, champion, playoffs, lineup, url, day, rank = null, capped = false }) {
  const topo = `📅 DESAFIO SEMANAL · semana de ${diaCurto(day)}`;
  const posicao = rank ? `\n📊 ${capped ? "Além do" : "Estou em"} #${capped ? rank - 1 : rank} no ranking da semana` : "";
  let abertura;
  if (perfeito) abertura = `💎🏆 ${team}: MAJOR PERFEITO no desafio da semana, sem perder um mapa!`;
  else if (champion) abertura = `🏆 ${team} foi CAMPEÃO no desafio da semana!`;
  else if (playoffs) abertura = `🎯 ${team} chegou aos playoffs no desafio da semana.`;
  else abertura = `❌ ${team} caiu na Primeira Fase (${wins}-${losses}) no desafio da semana.`;
  return `${topo}\n${abertura}${posicao}\n\n${linhaSuico(wins, losses)}\nLineUp: ${nicks(lineup)}\n\nTodo mundo recebe o MESMO draft a semana toda, e o top 3 ganha prêmio. Consegue me superar?${rodape(url, "Jogue o desafio")}`;
}

/* ------------------------------ salas: campeonato e leilão ------------------------------ */
const ORDEM = { champion: 0, "out:Final": 1, "out:Semifinal": 2, "out:Quartas": 3, qualified: 4, active: 4, eliminated: 5 };
const ETAPA = { champion: "campeão", "out:Final": "vice", "out:Semifinal": "semifinal", "out:Quartas": "quartas", qualified: "playoffs", active: "playoffs", eliminated: "caiu no suíço" };
const MEDALHA = ["🥇", "🥈", "🥉"];

/* Os jogadores humanos da sala, do melhor ao pior (etapa alcançada, depois saldo de vitórias, depois a ordem de entrada). */
export function classificarAmigos(humans) {
  return [...humans].sort((a, b) =>
    (ORDEM[a.status] ?? 6) - (ORDEM[b.status] ?? 6) || (b.wins - b.losses) - (a.wins - a.losses) || b.wins - a.wins || a.slot - b.slot)
    .map((h, i) => ({ ...h, pos: i + 1 }));
}

const jog = (n) => `${n} jogador${n === 1 ? "" : "es"}`;
const KIND_TXT = {
  cups: { titulo: (n) => `🏆 CAMPEONATO ENTRE AMIGOS · ${jog(n)}`, convite: "Cria a sua sala e tenta me bater", campeao: "Campeão" },
  auctions: { titulo: (n) => `💰 LEILÃO · ${jog(n)}`, convite: "Bora disputar o próximo leilão", campeao: "Campeão do torneio" },
};

export function roomShare({ kind = "cups", team, humans, meSlot, perfeito, champion, lineup, url, gasto = null, caro = null, campeaoNome = "" }) {
  const t = KIND_TXT[kind] ?? KIND_TXT.cups, ranking = classificarAmigos(humans), n = ranking.length;
  const eu = ranking.find((h) => h.slot === meSlot), pos = eu?.pos ?? n;
  let gancho;
  if (perfeito) gancho = "💎 Levei o título SEM perder um único mapa!";
  else if (champion) gancho = "👑 Fui o campeão da nossa sala!";
  else if (pos === 1) gancho = `👑 Fui o melhor da turma (${ETAPA[eu?.status] ?? "1º"}), mas o título escapou.`;
  else if (pos === n) gancho = "😅 Fiquei em último... a revanche vem aí.";
  else gancho = `Terminei em ${pos}º de ${n} entre os amigos.`;
  const linhas = ranking.map((h) => `${MEDALHA[h.pos - 1] ?? `${h.pos}º`} ${h.name}${h.slot === meSlot ? " (eu)" : ""} — ${ETAPA[h.status] ?? "—"} (${h.wins}-${h.losses})`);
  const dinheiro = gasto !== null ? `\n💸 Gastei ${gasto} de 100 moedas${caro ? ` · o mais caro: ${caro.nick} (${caro.price})` : ""}` : "";
  const vencedor = campeaoNome && !champion ? `\n${t.campeao}: ${campeaoNome}` : "";
  return `${t.titulo(n)}\n${gancho}\n\n${linhas.join("\n")}${vencedor}${dinheiro}\n\nLineUp (${team}): ${nicks(lineup)}${rodape(url, t.convite)}`;
}
