/* Teto da posição informada no envio do Desafio. Contar quantos estão à frente custa uma leitura de linha por participante à
 * frente (o D1 não tem contagem por posição), então o custo é limitado: além do teto a resposta diz só "além do #N". O ranking
 * mostra o Top 50 de qualquer forma. Com o teto, o gasto de leitura por envio nunca passa de RANK_CAP linhas. */
export const RANK_CAP = 100;
