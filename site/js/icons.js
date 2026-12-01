/* Ícones SVG do jogo (site/icons.svg): vetoriais, na cor do texto e ocultos de leitores de tela (o texto do botão já diz o que ele faz).
 * Nunca emoji como ícone: a fonte de emoji muda de aparelho para aparelho e não obedece ao tema. */
export const ico = (nome, extra = "") => `<svg class="ico${extra ? " " + extra : ""}" aria-hidden="true" focusable="false"><use href="/icons.svg#i-${nome}"/></svg>`;
