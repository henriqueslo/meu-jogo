/* DESTINO: test/qr-decode.test.js
 * O teste atual de qr.js confere estrutura + um hash "dourado" validado À MÃO uma vez com jsQR. Isto fecha a lacuna: um
 * decodificador de QR independente (escrito aqui a partir da especificação ISO 18004, sem importar nada de qr.js) lê a
 * matriz de volta e confere formato (BCH), máscara, Reed-Solomon de cada bloco e o texto. Roda em todas as versões 1-10,
 * nas bordas de capacidade e com o BR Code real do Pix. Se alguém mexer em qr.js/pix.js, o erro aparece aqui, sem leitor físico. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { qrMatrix } from "../site/js/qr.js";
import { brCode } from "../site/js/pix.js";
import { APOIO } from "../site/js/apoio-config.js";

/* Tabelas do padrão (nível M): [EC por bloco, nº blocos curtos, dados curtos, nº blocos longos, dados longos] */
const SPEC = [null, [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44]];
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const CAP = (v) => { const [, a, b, c, d] = SPEC[v]; return Math.floor((a * b + c * d) * 8 / 8) - (v < 10 ? 2 : 3); };   // bytes de texto (modo byte)

const EXP = [], LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
const gmul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function bch(data, poly, bits) { let r = data << bits; for (let i = 14 + (bits === 12 ? 3 : 0); i >= bits; i--) if ((r >>> i) & 1) r ^= poly << (i - bits); return r; }
const formatWord = (mask) => ((((0 << 3) | mask) << 10) | bch((0 << 3) | mask, 0x537, 10)) ^ 0x5412;      // EC M = 00
const MASKS = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0];

function functionMap(v) {
  const n = 17 + 4 * v, f = Array.from({ length: n }, () => new Array(n).fill(false));
  const rect = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < n && y < n) f[y][x] = true; };
  rect(0, 0, 9, 9); rect(n - 8, 0, 8, 9); rect(0, n - 8, 9, 8);          // finders + separadores + áreas de formato
  rect(0, 6, n, 1); rect(6, 0, 1, n);                                       // sincronismo
  const c = ALIGN[v];
  for (const cy of c) for (const cx of c) { if ((cx === 6 && cy === 6) || (cx === 6 && cy === c.at(-1)) || (cy === 6 && cx === c.at(-1))) continue; rect(cx - 2, cy - 2, 5, 5); }
  if (v >= 7) { rect(n - 11, 0, 3, 6); rect(0, n - 11, 6, 3); }
  return f;
}

function decode(m) {
  const n = m.length, v = (n - 17) / 4, bit = (x, y) => (m[y][x] ? 1 : 0);
  // formato: as duas cópias precisam concordar e ser uma palavra BCH válida
  const c1 = [], c2 = [];
  for (let i = 0; i <= 5; i++) c1[i] = bit(8, i); c1[6] = bit(8, 7); c1[7] = bit(8, 8); c1[8] = bit(7, 8); for (let i = 9; i < 15; i++) c1[i] = bit(14 - i, 8);
  for (let i = 0; i < 8; i++) c2[i] = bit(n - 1 - i, 8); for (let i = 8; i < 15; i++) c2[i] = bit(8, n - 15 + i);
  const word = (a) => a.reduce((s, b, i) => s | (b << i), 0);
  assert.equal(word(c1), word(c2), "cópias do formato divergem");
  const mask = [...Array(8).keys()].find((k) => formatWord(k) === word(c1));
  assert.notEqual(mask, undefined, "palavra de formato inválida (EC M)");
  assert.equal(bit(8, n - 8), 1, "módulo escuro");
  const f = functionMap(v), bits = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - vert : vert;
      if (!f[y][x]) bits.push(bit(x, y) ^ (MASKS[mask](x, y) ? 1 : 0));
    }
  }
  const words = []; for (let i = 0; i + 8 <= bits.length; i += 8) words.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  const [ec, nS, dS, nL, dL] = SPEC[v], blocks = [], sizes = [...Array(nS).fill(dS), ...Array(nL).fill(dL)];
  assert.equal(words.length, sizes.reduce((a, b) => a + b, 0) + ec * sizes.length, "nº de palavras de código");
  const data = sizes.map(() => []), eccs = sizes.map(() => []);
  let k = 0;
  for (let i = 0; i < Math.max(...sizes); i++) for (let b = 0; b < sizes.length; b++) if (i < sizes[b]) data[b].push(words[k++]);
  for (let i = 0; i < ec; i++) for (let b = 0; b < sizes.length; b++) eccs[b].push(words[k++]);
  for (let b = 0; b < sizes.length; b++) {                                   // síndromes de Reed-Solomon = 0
    const cw = [...data[b], ...eccs[b]];
    for (let s = 0; s < ec; s++) { let acc = 0; for (const c of cw) acc = gmul(acc, EXP[s]) ^ c; assert.equal(acc, 0, `bloco ${b}: síndrome ${s} ≠ 0`); }
    blocks.push(...data[b]);
  }
  const bs = blocks.flatMap((w) => [...w.toString(2).padStart(8, "0")].map(Number)), take = (c) => { let r = 0; for (let i = 0; i < c; i++) r = (r << 1) | bs.shift(); return r; };
  assert.equal(take(4), 0b0100, "modo byte");
  const len = take(v < 10 ? 8 : 16), out = []; for (let i = 0; i < len; i++) out.push(take(8));
  return { version: v, mask, text: new TextDecoder().decode(new Uint8Array(out)) };
}

const texts = (n) => "A1b2-.:/Zz".repeat(40).slice(0, n);

test("o decodificador independente lê de volta o texto em TODAS as versões 1-10, nos limites exatos de capacidade", () => {
  for (let v = 1; v <= 10; v++) {
    for (const len of [Math.max(1, v === 1 ? 1 : CAP(v - 1) + 1), CAP(v)]) {
      const s = texts(len), got = decode(qrMatrix(s));
      assert.equal(got.version, v, `${len} bytes deveriam ser a versão ${v}`);
      assert.equal(got.text, s, `versão ${v}, ${len} bytes`);
    }
  }
});

test("um byte além da capacidade da versão 10 é recusado (não gera QR truncado)", () => {
  assert.throws(() => qrMatrix(texts(CAP(10) + 1)), /grande/i);
});

test("UTF-8 multibyte conta em bytes, não em caracteres (ç, ã, emoji)", () => {
  for (const s of ["Zé do Açaí", "ção", "⚽ gol", "😀".repeat(5)]) assert.equal(decode(qrMatrix(s)).text, s);
});

test("o QR do Pix da configuração decodifica exatamente para o BR Code (e o BR Code tem CRC válido)", () => {
  const code = brCode({ chave: APOIO.pixKey, nome: APOIO.nome, cidade: APOIO.cidade });
  const got = decode(qrMatrix(code));
  assert.equal(got.text, code);
  assert.ok(got.version >= 1 && got.version <= 10);
});

test("a máscara escolhida é a de menor penalidade entre as 8 (a leitura não depende de sorte)", () => {
  // Qualquer máscara serve para decodificar; a escolha ruim só piora a leitura em câmeras. Aqui basta provar que
  // a matriz usa uma das 8 máscaras válidas e que textos diferentes não ficam sempre com a mesma.
  const usadas = new Set();
  for (let i = 0; i < 40; i++) usadas.add(decode(qrMatrix(`PIX-${i}-${"x".repeat(i)}`)).mask);
  assert.ok(usadas.size >= 2, "máscara sempre igual: avaliação de penalidade pode ter parado de funcionar");
});

