/* Login do Google de mentira para o e2e: o script oficial (accounts.google.com/gsi/client) é trocado por um que desenha um botão
 * "Fazer login com o Google". Com `auto`, o "login" acontece sozinho (os testes que não são sobre o login seguem direto);
 * sem `auto`, o teste clica no botão como a pessoa faria. /weekly/me responde `me` (padrão: ainda não começou nesta semana)
 * e /weekly/start responde `start` (padrão: 201, a tentativa foi registrada). */
export const CLIENT_ID = "e2e.apps.googleusercontent.com";

export async function fakeGoogle(page, { auto = true, credential = "tok:e2e", me = { week: "2026-11-26", started: false, submitted: false }, start = { status: 201, json: { week: "2026-11-26", started_at: "2026-11-26T12:00:00Z" } }, carregou = () => {} } = {}) {
  await page.route("https://accounts.google.com/gsi/client", (r) => {
    carregou();
    r.fulfill({ contentType: "text/javascript", body: `
      window.google = { accounts: { id: {
        initialize(o) { this.o = o; },
        renderButton(el) {
          const b = document.createElement("button"); b.type = "button"; b.textContent = "Fazer login com o Google";
          b.onclick = () => this.o.callback({ credential: ${JSON.stringify(credential)} });
          el.appendChild(b);
          if (${auto}) setTimeout(() => b.click(), 0);
        },
      } } };` });
  });
  await page.route("**/api/v1/weekly/me", (r) => r.fulfill({ json: typeof me === "function" ? me(r.request()) : me }));
  await page.route("**/api/v1/weekly/start", (r) => r.fulfill(typeof start === "function" ? start(r.request()) : start));
}
