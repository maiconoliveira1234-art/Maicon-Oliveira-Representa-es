// Produto inativo nos pedidos do WhatsApp.
//
// Este arquivo é a fonte única. As edge functions recebem uma cópia idêntica
// (supabase/functions/<nome>/inativos.ts) via `node scripts/sync-llm.mjs`.
// Não importa nada: roda igual no navegador, no Node (testes) e no Deno.

// Busca: roda duas vezes, com o catálogo inteiro e só com os produtos ativos.
// O inativo só é "identificado" quando atende ao pedido melhor que qualquer produto ativo
// (ex.: o cliente pede o sabor que hoje só existe inativo). Em empate fica o ativo, para que uma
// embalagem antiga inativa nunca passe na frente da atual só pelo histórico de compras.
// O inativo identificado nunca entra no pedido: o painel avisa e oferece retirar.

export type CandidatoBusca = { id: string; conflitos: string[]; peso: string; pontos_atributos: number };

export function escolherComInativos<R extends { candidatos: CandidatoBusca[] }>(
  completo: R,
  soAtivos: R,
  inativo: (id: string) => boolean,
): { resultado: R; inativoIdentificado: R['candidatos'][number] | null } {
  const topo = completo.candidatos[0];
  if (!topo || !inativo(topo.id) || topo.conflitos.length || topo.peso === 'diferente')
    return { resultado: soAtivos, inativoIdentificado: null };
  const ativo = soAtivos.candidatos[0];
  if (ativo && !ativo.conflitos.length && ativo.peso !== 'diferente' && ativo.pontos_atributos >= topo.pontos_atributos)
    return { resultado: soAtivos, inativoIdentificado: null };
  return { resultado: completo, inativoIdentificado: topo };
}

// Observação: uma linha objetiva com os produtos inativos do pedido. É cumulativa: um inativo
// identificado continua listado depois de retirado ou trocado, e a aprovação leva a linha ao rascunho.
// Também reconhece o formato antigo ("Produto inativo no cadastro: X. Retirar do pedido.").
const LINHA_INATIVOS = /\s*Produtos? inativos?(?: no cadastro:|, não incluídos? no pedido:).*$/s;

export function nomesDaLinha(obs: unknown): string[] {
  const m = String(obs || '').match(/Produtos? inativos?(?: no cadastro:|, não incluídos? no pedido:)\s*(.*?)\.(?: Retirar do pedido\.)?\s*$/s);
  return m ? m[1].split(/;\s*/).map(x => x.trim()).filter(Boolean) : [];
}

export function linhaInativos(nomes: string[]): string {
  if (!nomes.length) return '';
  return `${nomes.length > 1 ? 'Produtos inativos, não incluídos no pedido' : 'Produto inativo, não incluído no pedido'}: ${nomes.join('; ')}.`;
}

/** Observação sem a linha antiga, mais a linha com os inativos já listados e os novos. Máximo 2000 caracteres. */
export function observacaoComInativos(base: unknown, nomes: string[]): string {
  const limpa = String(base || '').replace(LINHA_INATIVOS, '').trim();
  const linha = linhaInativos([...new Set([...nomesDaLinha(base), ...nomes])]);
  if (!linha) return limpa.slice(0, 2000);
  return [limpa.slice(0, Math.max(0, 2000 - linha.length - 1)), linha].filter(Boolean).join(' ');
}

/** Observação do rascunho criado na aprovação. Sem inativo, o texto de sempre. */
export function observacaoDoRascunho(observacaoDaAnalise: unknown): string {
  const linha = linhaInativos(nomesDaLinha(observacaoDaAnalise));
  return linha ? `Pedido enviado pelo WhatsApp. ${linha}` : 'Pedido enviado pelo WhatsApp';
}
