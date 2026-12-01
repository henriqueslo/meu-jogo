/* Peso e cascata (waterfall) da home: o que o navegador baixa, em quantos "níveis" de dependência, e quanto pesa
 * comprimido (gzip e brotli, que é o que a Cloudflare serve). Uso: node page-weight.mjs <pasta do repo> [pagina.html] */
import { readFileSync, existsSync } from "node:fs";
import { join, posix } from "node:path";
import { gzipSync, brotliCompressSync, constants } from "node:zlib";
const root = join(process.argv[2], "site"), pagina = process.argv[3] ?? "index.html";
const kb = (n) => (n / 1024).toFixed(1).padStart(6) + " KB";
const sizes = (buf) => ({ raw: buf.length, gz: gzipSync(buf, { level: 9 }).length, br: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }).length });
const vistos = new Map();                                   // url -> { nivel, tipo, ...tamanhos }
const abs = (de, ref) => (ref.startsWith("/") ? ref : posix.join(posix.dirname(de), ref));

function add(url, nivel, tipo) {
  if (vistos.has(url)) { const v = vistos.get(url); if (nivel < v.nivel) v.nivel = nivel; return; }
  const f = join(root, url.replace(/^\//, ""));
  if (!existsSync(f)) { vistos.set(url, { nivel, tipo, raw: 0, gz: 0, br: 0, falta: true }); return; }
  const buf = readFileSync(f); vistos.set(url, { nivel, tipo, ...sizes(buf) });
  const txt = buf.toString("utf8");
  if (url.endsWith(".js")) for (const m of txt.matchAll(/(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\(["']([^"']+)["']\)/g)) add(abs(url, m[1] ?? m[2]), nivel + 1, "js");
  if (url.endsWith(".css")) for (const m of txt.matchAll(/url\(["']?([^"')]+)["']?\)/g)) if (!m[1].startsWith("data:")) add(abs(url, m[1]), nivel + 1, "font/img");
}
const html = readFileSync(join(root, pagina), "utf8");
add("/" + pagina, 0, "html");
for (const m of html.matchAll(/<(?:script|link)[^>]+(?:src|href)=["'](\/[^"']+)["']/g)) if (!/^\/(majors|funcoes|sobre|privacidade|termos|ranking|apoie|formato)/.test(m[1])) add(m[1], 1, m[0].startsWith("<script") ? "js" : "css");

const lista = [...vistos.entries()].sort((a, b) => a[1].nivel - b[1].nivel || b[1].br - a[1].br);
console.log(`Página: ${pagina}\n`);
console.log("nível  tipo      bruto      gzip     brotli   arquivo");
for (const [u, v] of lista) console.log(`  ${v.nivel}    ${v.tipo.padEnd(8)} ${kb(v.raw)} ${kb(v.gz)} ${kb(v.br)}   ${u}${v.falta ? "  (NÃO ENCONTRADO)" : ""}`);
const tot = (f) => lista.reduce((s, [, v]) => s + v[f], 0);
const por = (t) => lista.filter(([, v]) => v.tipo === t);
console.log(`\nTotal: ${lista.length} requisições · bruto ${kb(tot("raw"))} · gzip ${kb(tot("gz"))} · brotli ${kb(tot("br"))}`);
for (const t of ["html", "css", "js", "font/img"]) { const l = por(t); if (l.length) console.log(`  ${t.padEnd(8)}: ${String(l.length).padStart(2)} arquivos · brotli ${kb(l.reduce((s, [, v]) => s + v.br, 0))}`); }
const prof = Math.max(...lista.map(([, v]) => v.nivel));
console.log(`Profundidade da cascata: ${prof + 1} níveis (cada nível = pelo menos 1 ida e volta de rede antes do próximo começar)`);
const cadeia = (n) => lista.filter(([, v]) => v.nivel === n).map(([u]) => u.split("/").pop()).join(", ");
for (let n = 0; n <= prof; n++) console.log(`  nível ${n}: ${cadeia(n)}`);
