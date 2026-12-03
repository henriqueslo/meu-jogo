/* Login do Google de mentira para os testes da API semanal: "tok:<conta>[:<email>]" vale como um ID token já conferido.
 * A conferência de verdade (assinatura RS256, aud, iss, exp) tem os próprios testes em test/google.test.js. */
import { TokenError } from "../worker/google.js";

export const CLIENT_ID = "123-teste.apps.googleusercontent.com";
export const FAKE = {
  async verifyIdToken(t, { clientId }) {
    if (!clientId) throw new TokenError("login com Google não configurado");
    if (typeof t !== "string" || !t.startsWith("tok:")) throw new TokenError("token inválido");
    const [, sub, email] = t.split(":");
    return { sub, email: email ?? `${sub}@gmail.com`, email_verified: true };
  },
};
export const tok = (sub = crypto.randomUUID()) => `tok:${sub}`;
