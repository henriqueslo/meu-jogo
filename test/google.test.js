/* Conferência do ID token do Google (worker/google.js) com chaves RSA de verdade geradas no teste:
 * só um token assinado pela chave publicada, para o NOSSO Client ID, do emissor do Google e dentro da validade é aceito. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyGoogleIdToken, TokenError, _resetJwksCache } from "../worker/google.js";

const CLIENT = "123-teste.apps.googleusercontent.com";
const NOW = Date.parse("2026-12-03T15:00:00Z"), S = Math.floor(NOW / 1000);
const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64json = (o) => b64url(Buffer.from(JSON.stringify(o)));

async function chave(kid) {
  const par = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", par.publicKey);
  return { kid, privateKey: par.privateKey, jwk: { kty: "RSA", n: jwk.n, e: jwk.e, kid, alg: "RS256", use: "sig" } };
}
const K1 = await chave("k1"), OUTRA = await chave("k1");                 // OUTRA: mesmo kid, chave diferente (falsificação)
async function assina(k, claims, header = { alg: "RS256", kid: k.kid, typ: "JWT" }) {
  const corpo = `${b64json(header)}.${b64json(claims)}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", k.privateKey, new TextEncoder().encode(corpo));
  return `${corpo}.${b64url(new Uint8Array(sig))}`;
}
const base = (o = {}) => ({ iss: "https://accounts.google.com", aud: CLIENT, sub: "109876543210", email: "a@gmail.com", email_verified: true, iat: S - 10, exp: S + 3600, ...o });
let buscas = 0;
const jwks = async () => { buscas++; return [K1.jwk]; };
const confere = (t, o = {}) => verifyGoogleIdToken(t, { clientId: CLIENT, now: NOW, fetchJwks: jwks, ...o });

test("token válido do Google: devolve as claims", async () => {
  _resetJwksCache();
  const c = await confere(await assina(K1, base()));
  assert.equal(c.sub, "109876543210"); assert.equal(c.email_verified, true);
  await confere(await assina(K1, base({ iss: "accounts.google.com" })));          // os dois emissores que o Google usa
});

test("recusa: assinatura de outra chave, Client ID de outro site, emissor estranho, expirado, do futuro, sem sub", async () => {
  _resetJwksCache();
  const casos = [
    [await assina(OUTRA, base()), /assinatura/],
    [await assina(K1, base({ aud: "outro.apps.googleusercontent.com" })), /outro site/],
    [await assina(K1, base({ iss: "https://evil.example" })), /emissor/],
    [await assina(K1, base({ exp: S - 120 })), /expirado/],
    [await assina(K1, base({ iat: S + 600 })), /futuro/],
    [await assina(K1, base({ sub: undefined })), /conta/],
    [await assina(K1, base({ sub: "a b" })), /conta/],
  ];
  for (const [t, motivo] of casos) await assert.rejects(confere(t), (e) => e instanceof TokenError && motivo.test(e.message));
});

test("recusa: algoritmo 'none'/HS256, kid desconhecido, token malformado ou ausente, Client ID não configurado", async () => {
  _resetJwksCache();
  const corpo = `${b64json({ alg: "none", kid: "k1" })}.${b64json(base())}`;
  await assert.rejects(confere(`${corpo}.`), TokenError);
  await assert.rejects(confere(await assina(K1, base(), { alg: "HS256", kid: "k1" })), /algoritmo/);
  await assert.rejects(confere(await assina({ ...K1, kid: "k9" }, base())), /chave desconhecida/);
  for (const t of [undefined, "", "a.b", "a.b.c.d", "!!!.###.$$$", "x".repeat(5000)]) await assert.rejects(confere(t), TokenError);
  await assert.rejects(confere(await assina(K1, base()), { clientId: "" }), /não configurado/);
});

test("chaves do Google em cache: não busca a cada envio; busca de novo quando aparece um kid novo (rotação)", async () => {
  _resetJwksCache(); buscas = 0;
  const t = await assina(K1, base());
  await confere(t); await confere(t); await confere(t);
  assert.equal(buscas, 1);
  await assert.rejects(confere(await assina({ ...K1, kid: "k2" }, base())), /chave desconhecida/);
  assert.equal(buscas, 2, "kid novo: tenta as chaves atualizadas");
  await confere(t, { now: NOW + 2 * 3_600_000, fetchJwks: jwks }).catch(() => {});  // depois de 1 h o cache vence
  assert.equal(buscas, 3);
});

test("Google fora do ar ao buscar as chaves: vira TokenError (401 para o jogador, nunca 500 com detalhe)", async () => {
  _resetJwksCache();
  const orig = globalThis.fetch;
  globalThis.fetch = async () => new Response("x", { status: 503 });
  try { await assert.rejects(verifyGoogleIdToken(await assina(K1, base()), { clientId: CLIENT, now: NOW }), TokenError); }
  finally { globalThis.fetch = orig; _resetJwksCache(); }
});

test("rede caída (fetch lança) ou resposta sem chaves: também TokenError", async () => {
  const orig = globalThis.fetch;
  for (const falso of [async () => { throw new TypeError("network"); }, async () => Response.json({ nada: 1 })]) {
    _resetJwksCache(); globalThis.fetch = falso;
    try { await assert.rejects(verifyGoogleIdToken(await assina(K1, base()), { clientId: CLIENT, now: NOW }), TokenError); }
    finally { globalThis.fetch = orig; }
  }
  _resetJwksCache(); globalThis.fetch = async () => Response.json({ keys: [K1.jwk] });
  try { assert.equal((await verifyGoogleIdToken(await assina(K1, base()), { clientId: CLIENT, now: NOW })).sub, "109876543210", "busca padrão das chaves"); }
  finally { globalThis.fetch = orig; _resetJwksCache(); }
});
