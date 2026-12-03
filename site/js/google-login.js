/* Login com Google SÓ para o desafio semanal (Google Identity Services).
 * Privacidade: o script do Google só é carregado quando a pessoa pede para jogar o desafio semanal (ninguém mais fala com o Google);
 * o "ID token" que volta fica só na memória da página (nada de cookie ou localStorage) e vai junto com o envio ao ranking.
 * O servidor confere o token e guarda apenas um código embaralhado da conta (worker/google.js). */
export const GSI_SRC = "https://accounts.google.com/gsi/client";
let carregando = null;

function carregaScript() {
  if (globalThis.google?.accounts?.id) return Promise.resolve();
  carregando ??= new Promise((ok, falha) => {
    const s = document.createElement("script");
    s.src = GSI_SRC; s.async = true;
    s.onload = () => (globalThis.google?.accounts?.id ? ok() : falha(new Error("login do Google indisponível")));
    s.onerror = () => { carregando = null; falha(new Error("Não foi possível carregar o login do Google. Verifique a conexão.")); };
    document.head.appendChild(s);
  });
  return carregando;
}

/* Desenha o botão oficial "Fazer login com o Google" em `alvo` e resolve com o ID token quando a pessoa entra. */
export async function botaoGoogle(alvo, clientId, { tema = "outline" } = {}) {
  await carregaScript();
  return new Promise((resolve) => {
    const id = globalThis.google.accounts.id;
    id.initialize({ client_id: clientId, callback: (r) => resolve(r.credential), auto_select: false, cancel_on_tap_outside: true, use_fedcm_for_button: true });
    alvo.replaceChildren();
    id.renderButton(alvo, { type: "standard", theme: tema, size: "large", text: "signin_with", shape: "pill", locale: "pt-BR", width: Math.min(320, Math.max(200, alvo.clientWidth || 280)) });
  });
}

