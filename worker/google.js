/* Login com Google SÓ para o desafio semanal: garante uma participação por pessoa sem cadastro e sem guardar dados.
 *
 * Como funciona (sem sessão, sem cookie, sem banco de usuários):
 *   1. o navegador faz o login com o botão oficial do Google (Google Identity Services) e recebe um "ID token" (um JWT assinado pelo Google);
 *   2. o token vai junto com o envio ao ranking; aqui conferimos a assinatura com as chaves públicas do Google (RS256),
 *      o destinatário (aud = o nosso Client ID), o emissor e a validade;
 *   3. do token usamos só o `sub` (o número da conta), e mesmo assim só a forma embaralhada: playerIdOf() = HMAC(segredo, sub).
 *      Nome, foto e e-mail NÃO são guardados. A única exceção é o e-mail de quem ficou no TOP 3 e pediu o prêmio (handler.js).
 *
 * Nada aqui depende de Cloudflare: o fetch das chaves pode ser trocado (testes). */

export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const SKEW_S = 60;                                  // tolerância de relógio
const JWKS_TTL_MS = 3_600_000;                      // as chaves do Google giram devagar; 1 h de cache por instância basta

export class TokenError extends Error {}

const b64urlBytes = (s) => {
  const b = globalThis.atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

let jwksCache = { keys: null, until: 0 };
export const _resetJwksCache = () => { jwksCache = { keys: null, until: 0 }; };

async function defaultFetchJwks() {
  try {
    const r = await fetch(GOOGLE_JWKS_URL, { headers: { accept: "application/json" } });
    if (!r.ok) throw new Error(String(r.status));
    const { keys } = await r.json();
    if (!Array.isArray(keys)) throw new Error("sem chaves");
    return keys;
  } catch { throw new TokenError("chaves do Google indisponíveis"); }       // rede fora ou resposta estranha: 401, nunca 500
}

async function keyFor(kid, fetchJwks, nowMs) {
  if (!jwksCache.keys || nowMs > jwksCache.until || !jwksCache.keys.some((k) => k.kid === kid)) {
    jwksCache = { keys: await fetchJwks(), until: nowMs + JWKS_TTL_MS };       // chave nova (rotação): busca de novo
  }
  const jwk = jwksCache.keys.find((k) => k.kid === kid && k.kty === "RSA");
  if (!jwk) throw new TokenError("chave desconhecida");
  return crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

/* Confere o ID token e devolve as claims. Qualquer problema vira TokenError (o handler responde 401). */
/** @param {any} token @param {{ clientId?: string, now?: number, fetchJwks?: () => Promise<any[]> }} [opts] */
export async function verifyGoogleIdToken(token, { clientId, now = Date.now(), fetchJwks = defaultFetchJwks } = {}) {
  if (typeof clientId !== "string" || !clientId) throw new TokenError("login com Google não configurado");
  if (typeof token !== "string" || token.length > 4096) throw new TokenError("token ausente");
  const partes = token.split(".");
  if (partes.length !== 3) throw new TokenError("token malformado");
  let header, claims;
  try { header = b64urlJson(partes[0]); claims = b64urlJson(partes[1]); } catch { throw new TokenError("token malformado"); }
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new TokenError("algoritmo não aceito");
  const key = await keyFor(header.kid, fetchJwks, now);
  let ok = false;
  try { ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(partes[2]), new TextEncoder().encode(`${partes[0]}.${partes[1]}`)); } catch { ok = false; }
  if (!ok) throw new TokenError("assinatura inválida");
  const agora = Math.floor(now / 1000);
  if (!ISSUERS.has(claims.iss)) throw new TokenError("emissor inválido");
  if (claims.aud !== clientId) throw new TokenError("token de outro site");
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S < agora) throw new TokenError("login expirado");
  if (typeof claims.iat === "number" && claims.iat - SKEW_S > agora) throw new TokenError("token do futuro");
  if (typeof claims.sub !== "string" || !/^[\w-]{1,255}$/.test(claims.sub)) throw new TokenError("conta inválida");
  return claims;
}
