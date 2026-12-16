import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Loader2, LockKeyhole, RefreshCcw, Sparkles } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useNavigate } from 'react-router-dom';

type Candidate = {
  id: string; produto: string; score: number;
  historico_compras?: { ocorrencias: number; ultima_compra: string } | null;
  conflitos?: string[];
  /** False when the product is inactive in the catalog: it cannot be ordered and must be removed. */
  ativo?: boolean;
};
type Ambiguity = { atributos: Array<{ atributo: string; nome: string; opcoes: string[] }>; mensagem: string };
type Item = {
  descricao: string;
  quantidade: number;
  unidade: string;
  embalagem: string | null;
  candidatos?: Candidate[];
  produto_id?: string | null;
  sugestao_produto_id?: string | null;
  origem_sugestao?: string | null;
  resolvido?: boolean;
  /** What the customer's words were read as (brand, size, flavor...). */
  atributos_cliente?: Record<string, string[]>;
  ambiguidade?: Ambiguity | null;
  filtro_relaxado?: string[];
};
type Analysis = {
  id: string;
  mensagem_id: string;
  cliente_id: string | null;
  status: string;
  itens: Item[];
  mensagem: string;
  atualizado_em: string;
  observacoes?: string | null;
  aprovado_em?: string | null;
};
type Product = { id: string; produto: string; quant_embalagem: number; peso_embalagem: number; ativo?: boolean | null };
type AnalyzeResult = { already_processed?: boolean; status?: string; atualizado_em?: string; itens?: number };
type ApiResult = { ok?: boolean; error?: string; analises?: Analysis[]; acao?: string; resultado?: AnalyzeResult; termos_sugeridos?: number };

const formatDateTime = (value?: string | null) => (value ? new Date(value).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');

// Explains, in the panel, why there is nothing left to review.
function describeAnalysis(analysis: Analysis): { tone: 'ok' | 'warn' | 'info'; text: string } {
  if (analysis.status === 'aprovado')
    return { tone: 'ok', text: `Este pedido já foi aprovado${analysis.aprovado_em ? ` em ${formatDateTime(analysis.aprovado_em)}` : ''} e virou rascunho na tela Pedidos. Uma nova lista do cliente gera uma nova análise.` };
  if (analysis.status === 'nao_pedido')
    return { tone: 'warn', text: 'A análise não reconheceu itens de pedido nesta lista. Toque em Analisar conversa para tentar novamente.' };
  if (analysis.status === 'analisando')
    return { tone: 'info', text: 'A análise ainda está em andamento. Atualize em alguns segundos.' };
  if (analysis.status === 'erro')
    return { tone: 'warn', text: 'A análise anterior falhou. Toque em Analisar conversa para tentar novamente.' };
  return { tone: 'info', text: `Situação da análise: ${analysis.status}.` };
}

const getKey = (analysisId: string, index: number) => `${analysisId}:${index}`;

// Drops the pending choices of one analysis after its items shift (an item was removed).
function semEscolhas<T>(state: Record<string, T>, analysisId: string): Record<string, T> {
  return Object.fromEntries(Object.entries(state).filter(([k]) => !k.startsWith(`${analysisId}:`)));
}

export function OrderLearningPanel({ contatoId }: { contatoId: string }) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [analyses, setAnalyses] = useState<Analysis[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [productSearch, setProductSearch] = useState<Record<string, string>>({});
  const [expandedSearch, setExpandedSearch] = useState<Record<string, boolean>>({});
  const [scopes, setScopes] = useState<Record<string, 'global' | 'cliente'>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [acceptBoxRounding, setAcceptBoxRounding] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error: requestError } = await supabase.functions.invoke<ApiResult>('whatsapp-learning-review', {
        body: { action: 'list', contato_map_id: contatoId },
      });
      if (requestError) throw requestError;
      if (data?.error) throw new Error(data.error);
      setAnalyses(data?.analises || []);
      setAuthorized(true);
      // Catálogo inteiro, inativos incluídos: a situação de cada produto vem sempre do cadastro atual,
      // inclusive em propostas antigas ou quando o produto foi inativado depois da análise.
      const { data: catalog, error: catalogError } = await supabase.from('produtos')
        .select('id,produto,quant_embalagem,peso_embalagem,ativo').order('produto').limit(3000);
      if (catalogError) throw catalogError;
      setProducts((catalog || []) as Product[]);
    } catch (err: any) {
      setAuthorized(false);
      setError(err?.message || 'Não foi possível consultar análises. Entre com sua conta autorizada.');
    } finally {
      setLoading(false);
    }
  }, [contatoId]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  const signIn = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    setLoading(true);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(), password,
      });
      if (signInError) throw signInError;
      setPassword('');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível autenticar.');
      setLoading(false);
    }
  };

  const reanalyze = async () => {
    setSaving('reanalyze');
    setError('');
    setSuccess('');
    try {
      const { data, error: invokeError } = await supabase.functions.invoke<ApiResult>('whatsapp-learning-review', {
        body: { action: 'analyze', contato_map_id: contatoId },
      });
      if (invokeError) {
        const details = await invokeError.context?.json?.().catch(() => null);
        if (details?.error === 'no_order_list_found')
          throw new Error('Não foi possível localizar a lista de itens. Confira a mensagem mais recente do cliente.');
        if (details?.error === 'analysis_failed')
          throw new Error('O reconhecimento de pedidos está temporariamente indisponível. Tente Analisar conversa novamente.');
        throw new Error('Falha de comunicação com a análise de pedidos. Atualize a página e tente novamente.');
      }
      if (data?.error) throw new Error(data.error === 'no_order_list_found'
        ? 'Não foi possível localizar a lista de itens.'
        : 'Não foi possível reanalisar a conversa.');
      await load();
      const result = data?.resultado || {};
      if (result.already_processed && result.status === 'aprovado')
        setSuccess('A lista mais recente deste cliente já foi aprovada e virou rascunho na tela Pedidos. Não há pedido novo para revisar.');
      else if (result.already_processed && result.status === 'analisando')
        setSuccess('A análise desta lista ainda está em andamento. Atualize em alguns segundos.');
      else if (result.already_processed && result.status === 'revisar')
        setSuccess('Este pedido já está abaixo, aguardando sua revisão.');
      else if (result.status === 'nao_pedido')
        setError('A análise não reconheceu itens de pedido na lista mais recente. Confira se a mensagem do cliente tem uma quantidade por linha.');
      else setSuccess('Análise realizada. Confira todos os itens e alterações antes de aprovar.');
    } catch (err: any) {
      setError(err?.message || 'Falha ao reanalisar a conversa.');
    } finally {
      setSaving(null);
    }
  };

  const confirm = async (analysis: Analysis, item: Item, index: number) => {
    const key = getKey(analysis.id, index);
    const selected = choices[key] || item.produto_id || item.sugestao_produto_id || '';
    if (!selected) {
      setError('Selecione um produto do catálogo.');
      return;
    }
    setSaving(key);
    setError('');
    setSuccess('');
    try {
      const { data, error: invokeError } = await supabase.functions.invoke<ApiResult>('whatsapp-learning-review', {
        body: {
          action: 'confirm',
          analise_id: analysis.id,
          item_index: index,
          produto_id: selected,
          escopo: scopes[key] || 'global',
        },
      });
      if (invokeError) throw invokeError;
      if (data?.error) throw new Error(data.error);
      setSuccess(data?.termos_sugeridos
        ? 'Correspondência registrada. A IA também anotou palavras novas do cliente; quando se repetirem, aparecem em Regras da IA › Termos aprendidos para você aprovar.'
        : 'Correspondência registrada. O próximo pedido poderá reutilizar esta correção.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível salvar o aprendizado.');
    } finally {
      setSaving(null);
    }
  };

  const approve = async (analysis: Analysis) => {
    if (analysis.itens.some(item => produtoInativo(item.produto_id || item.sugestao_produto_id, item))) {
      setError('Há produto inativo no pedido. Retire-o antes de criar o rascunho.');
      return;
    }
    if (!analysis.cliente_id || analysis.itens.some(item => !item.resolvido || !item.produto_id)) {
      setError('Vincule o cliente e confirme todos os produtos antes de criar o rascunho.');
      return;
    }
    setSaving(analysis.id);
    setError('');
    try {
      const { data, error: invokeError } = await supabase.functions.invoke<ApiResult & { cliente_id?: string }>('whatsapp-learning-review', {
        body: { action: 'approve', analise_id: analysis.id, aceitar_arredondamento: Boolean(acceptBoxRounding[analysis.id]) },
      });
      if (invokeError) throw invokeError;
      if (data?.error) throw new Error(data.error === 'existing_draft_must_be_reviewed_first'
        ? 'Já existe um pedido em aberto para este cliente. Abra-o e confira antes de criar outro.'
        : data.error === 'inactive_or_missing_product' ? 'Há produto inativo no pedido. Retire-o antes de criar o rascunho.'
        : data.error === 'package_catalog_mismatch' ? 'Descrição e quantidade por caixa divergentes: corrija o cadastro do produto.'
        : data.error === 'box_rounding_confirmation_required' ? 'Complete a caixa somente após marcar a confirmação das unidades extras.'
        : data.error);
      setSuccess('Rascunho criado. Confira valores, campanhas e condições na tela Pedidos.');
      if (data?.cliente_id) navigate(`/pedido/novo/${data.cliente_id}`);
      else await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível criar o rascunho.');
    } finally {
      setSaving(null);
    }
  };

  // Retira do pedido um produto inativo. A lista de itens encolhe, então as escolhas pendentes da análise são descartadas.
  const removeItem = async (analysis: Analysis, index: number) => {
    const key = getKey(analysis.id, index);
    setSaving(key);
    setError('');
    setSuccess('');
    try {
      const { data, error: invokeError } = await supabase.functions.invoke<ApiResult>('whatsapp-learning-review', {
        body: { action: 'remove', analise_id: analysis.id, item_index: index },
      });
      if (invokeError) throw invokeError;
      if (data?.error) throw new Error(data.error === 'not_inactive_item'
        ? 'Só é possível retirar do pedido produtos inativos.'
        : 'Não foi possível retirar o item do pedido.');
      setChoices(s => semEscolhas(s, analysis.id));
      setProductSearch(s => semEscolhas(s, analysis.id));
      setExpandedSearch(s => semEscolhas(s, analysis.id));
      setScopes(s => semEscolhas(s, analysis.id));
      setSuccess('Produto inativo retirado do pedido.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível retirar o item do pedido.');
    } finally {
      setSaving(null);
    }
  };

  const candidateNames = useMemo(() => new Map(products.map(p => [p.id, p.produto])), [products]);
  const catalogById = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  // Inativo pelo cadastro atual (ou pela marcação feita na análise, se o catálogo não carregou).
  const produtoInativo = (id: string | null | undefined, item?: Item) => Boolean(id) && (
    catalogById.get(id!)?.ativo === false || (item?.candidatos || []).some(c => c.id === id && c.ativo === false));
  const packagingFor = (analysis: Analysis, item: Item, index: number) => {
    const key = getKey(analysis.id,index);
    const p = catalogById.get(choices[key] || item.produto_id || item.sugestao_produto_id || '');
    if (!p) return null;
    const perBox = Number(p.quant_embalagem);
    if (!Number.isInteger(perBox) || perBox < 1) return null;
    const nested = p.produto.match(/(\d+)\s*[xX×]\s*\(\s*(\d+)\s*[xX×]\s*\d+(?:[.,]\d+)?\s*(?:KG|G)\s*\)/i);
    const simple = p.produto.match(/(?:^|[^\d])(\d+)\s*[xX×]\s*\d+(?:[.,]\d+)?\s*(?:KG|G)\b/i);
    const inDescription = nested ? Number(nested[1])*Number(nested[2]) : simple ? Number(simple[1]) : null;
    const mismatch = inDescription!==null && inDescription!==perBox;
    const qty=Number(item.quantidade);
    const isBox=/^(cx|cxs|caixa|caixas|box|boxes)$/.test(String(item.unidade||'').toLowerCase().trim());
    const boxes=isBox||perBox===1?qty:Math.ceil(qty/perBox);
    const requested=isBox?qty*perBox:qty;
    return {boxes,perBox,requested,extra:boxes*perBox-requested,mismatch};
  };
  const normalizeSearch = (value: string) => value.normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const searchRank = (name: string, query: string) => {
    const words = normalizeSearch(query).split(' ').filter(Boolean);
    const candidate = normalizeSearch(name);
    if (!words.length) return -1;
    if (!words.every(word => candidate.includes(word))) return -1;
    let score = candidate.startsWith(words[0]) ? 40 : 0;
    if (candidate.includes(words.join(' '))) score += 50;
    for (const word of words) {
      if (candidate.split(' ').some(part => part.startsWith(word))) score += 12;
    }
    return score;
  };

  return (
    <section className="rounded-2xl border border-violet-200 bg-white p-4">
      <button type="button" onClick={() => setOpen(v => !v)}
        className="flex w-full items-center justify-between gap-2 text-left text-sm font-black text-neutral-900">
        <span className="inline-flex items-center gap-2"><Sparkles size={16} className="text-violet-700" /> Propostas de pedidos · reconhecimento de produtos</span>
        <ChevronDown size={17} className={open ? 'rotate-180' : ''} />
      </button>
      {!open ? null : (
        <div className="mt-4 space-y-4">
          {loading && <p className="flex items-center gap-2 text-sm text-neutral-500"><Loader2 size={15} className="animate-spin" /> Carregando análises...</p>}
          {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs font-semibold text-red-700">{error}</p>}
          {success && <p role="status" className="rounded-lg bg-green-50 p-3 text-xs font-semibold text-green-700">{success}</p>}
          {!authorized && !loading && (
            <form onSubmit={signIn} className="space-y-3 rounded-xl bg-neutral-50 p-3">
              <p className="flex items-center gap-2 text-xs text-neutral-700"><LockKeyhole size={14} /> Para ensinar produtos, entre com uma conta autorizada do CRM.</p>
              <input aria-label="E-mail" type="email" autoComplete="username" required value={email} onChange={e => setEmail(e.target.value)}
                placeholder="E-mail" className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
              <input aria-label="Senha" type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)}
                placeholder="Senha" className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm" />
              <button type="submit" className="rounded-lg bg-violet-700 px-4 py-2 text-xs font-black text-white">Entrar para revisar</button>
            </form>
          )}
          {authorized && (
            <>
              <div className="flex items-center justify-between gap-3">
                <button type="button" disabled={saving === 'reanalyze'} onClick={() => void reanalyze()} className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-bold text-violet-700 disabled:opacity-50">Analisar conversa</button>
                <button type="button" aria-label="Atualizar análises" onClick={() => void load()}
                  className="rounded-lg border border-neutral-200 p-2 text-neutral-600"><RefreshCcw size={15} /></button>
              </div>
              {analyses.filter(a => a.status === 'revisar').length === 0 && (() => {
                const latest = analyses[0];
                if (!latest) return (
                  <p className="rounded-lg bg-neutral-50 p-4 text-sm text-neutral-500">Nenhum pedido analisado nesta conversa ainda. Toque em Analisar conversa para ler a lista mais recente do cliente.</p>
                );
                const info = describeAnalysis(latest);
                const toneClass = info.tone === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : info.tone === 'warn' ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-neutral-200 bg-neutral-50 text-neutral-700';
                return (
                  <div className={`space-y-2 rounded-xl border p-3 ${toneClass}`}>
                    <p className="text-xs font-bold">Último pedido identificado · {formatDateTime(latest.atualizado_em)}</p>
                    <p className="text-xs font-semibold">{info.text}</p>
                    {latest.mensagem && <p className="whitespace-pre-wrap rounded-lg bg-white/70 p-2 text-xs text-neutral-700">{latest.mensagem}</p>}
                    {latest.status === 'aprovado' && latest.itens.length > 0 && (
                      <p className="text-xs">{latest.itens.length} itens · {latest.itens.reduce((sum, item) => sum + Number(item.quantidade || 0), 0)} embalagens</p>
                    )}
                  </div>
                );
              })()}
              {analyses.filter(a => a.status === 'revisar').map(analysis => (
                <div key={analysis.id} className="space-y-3 rounded-xl border border-neutral-200 p-3">
                  <p className="text-xs font-bold text-neutral-500">Pedido identificado · {new Date(analysis.atualizado_em).toLocaleString('pt-BR')}</p>
                  <div className="rounded-lg border border-violet-100 bg-violet-50 p-3">
                    <p className="text-xs font-black uppercase text-violet-700">Proposta recebida do WhatsApp</p>
                    <p className="mt-1 whitespace-pre-wrap text-xs text-neutral-700">{analysis.mensagem}</p>
                    <p className="mt-2 text-xs font-semibold text-neutral-700">
                      {analysis.itens.length} itens · {analysis.itens.reduce((sum, item) => sum + Number(item.quantidade || 0), 0)} embalagens solicitadas
                    </p>
                    {analysis.observacoes && <p className="mt-2 rounded-lg bg-amber-50 p-2 text-xs font-semibold text-amber-800">Observações da análise: {analysis.observacoes}</p>}
                  </div>
                  {(() => {
                    const total = analysis.itens.length;
                    const inativos = analysis.itens.filter((i, idx) => produtoInativo(choices[getKey(analysis.id, idx)] || i.produto_id || i.sugestao_produto_id, i)).length;
                    const done = analysis.itens.filter((i, idx) => i.resolvido && !produtoInativo(choices[getKey(analysis.id, idx)] || i.produto_id || i.sugestao_produto_id, i)).length;
                    const complete = total > 0 && done === total;
                    return total > 0 ? (
                      <p role="status" className={`rounded-lg px-3 py-2 text-xs font-black ${complete ? 'bg-green-100 text-green-800' : inativos ? 'bg-red-100 text-red-800' : 'bg-amber-100 text-amber-900'}`}>
                        {done} de {total} {total === 1 ? 'produto confirmado' : 'produtos confirmados'}
                        {complete ? ' · tudo pronto para aprovar'
                          : inativos ? ` · ${inativos === 1 ? '1 produto inativo para retirar' : `${inativos} produtos inativos para retirar`}`
                          : ` · ${total - done === 1 ? 'falta 1 para analisar' : `faltam ${total - done} para analisar`}`}
                      </p>
                    ) : null;
                  })()}
                  {analysis.itens.map((item, index) => {
                    const packaging = packagingFor(analysis,item,index);
                    const historicalCandidate = (item.candidatos || []).find(c=>c.id===item.sugestao_produto_id && c.historico_compras);
                    const historical = historicalCandidate?.historico_compras;
                    const key = getKey(analysis.id, index);
                    const selected = choices[key] || item.produto_id || item.sugestao_produto_id || '';
                    const inativo = produtoInativo(selected, item);
                    // Produto inativo nunca é opção de escolha.
                    const allOptions = new Map<string, string>();
                    (item.candidatos || []).filter(c => !produtoInativo(c.id, item)).forEach(c => allOptions.set(c.id, c.produto));
                    products.filter(p => p.ativo !== false).forEach(p => allOptions.set(p.id, p.produto));
                    const primeiraSugestaoAtiva = (item.candidatos || []).find(c => !produtoInativo(c.id, item));
                    const term = (productSearch[key] || '').trim();
                    const filteredOptions = term
                      ? [...allOptions.entries()]
                          .map(([id,name]) => ({id,name,rank:searchRank(name,term)}))
                          .filter(row => row.rank >= 0)
                          .sort((a,b) => b.rank-a.rank || a.name.localeCompare(b.name))
                          .slice(0, 30)
                      : [];
                    return (
                      <div key={key} className={`rounded-lg border-l-4 p-3 transition-colors ${item.resolvido ? 'border-green-500 bg-green-50' : 'border-amber-400 bg-amber-50/60'}`}>
                        <div className="mb-2 flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-bold text-neutral-900">{item.descricao}</p>
                            <p className="text-xs text-neutral-500">{item.quantidade} {item.unidade} · {item.embalagem || 'Embalagem não informada'}</p>
                            {packaging && <p className={`mt-1 text-xs font-bold ${packaging.mismatch || packaging.extra ? 'text-amber-700':'text-emerald-700'}`}>
                              {packaging.requested} unidades → {packaging.boxes} caixas de {packaging.perBox}
                              {packaging.extra>0 && ` · +${packaging.extra} unidades para fechar caixas`}
                              {packaging.mismatch && ' · Cadastro divergente: aprovação bloqueada'}
                            </p>}
                          </div>
                          {inativo ? (
                            <span className="flex items-center gap-1 rounded-full bg-red-600 px-2.5 py-1 text-xs font-black text-white"><AlertTriangle size={14} /> Produto inativo</span>
                          ) : item.resolvido ? (
                            <span className="flex items-center gap-1 rounded-full bg-green-600 px-2.5 py-1 text-xs font-black text-white"><CheckCircle2 size={14} /> Confirmado</span>
                          ) : item.origem_sugestao === 'aprendizado_confirmado' ? (
                            <span className="text-xs font-semibold text-violet-700">Aprendido anteriormente</span>
                          ) : item.origem_sugestao === 'historico_cliente' ? (
                            <span className="text-xs font-semibold text-blue-700">Sugestão pelo histórico</span>
                          ) : item.origem_sugestao === 'foto_cadastro' ? (
                            <span className="text-xs font-semibold text-blue-700">Identificado na foto</span>
                          ) : item.origem_sugestao === 'atributos' ? (
                            <span className="text-xs font-semibold text-blue-700">Marca, peso e atributos batem</span>
                          ) : (
                            <span className="text-xs font-semibold text-amber-700">Revisão necessária</span>
                          )}
                        </div>
                        <div className="rounded-xl border border-neutral-200 bg-white p-3">
                          <p className="text-[11px] font-bold uppercase tracking-wide text-neutral-500">
                            {item.resolvido ? 'Produto confirmado' : item.origem_sugestao === 'aprendizado_confirmado' ? 'Produto aprendido anteriormente' : item.origem_sugestao === 'historico_cliente' ? 'Produto sugerido pelo histórico de compras' : item.origem_sugestao === 'foto_cadastro' ? 'Produto identificado na foto' : item.origem_sugestao === 'atributos' ? 'Produto que atende a tudo o que o cliente pediu' : 'Sugestão inicial do catálogo'}
                          </p>
                          <p className="mt-1 text-sm font-bold text-neutral-800">
                            {selected ? (candidateNames.get(selected) || (item.candidatos || []).find(c => c.id === selected)?.produto || 'Produto selecionado') : (item.candidatos?.[0]?.produto || 'Nenhum produto sugerido')}
                          </p>
                          {historical && item.origem_sugestao === 'historico_cliente' && (
                            <p className="mt-1 text-xs font-semibold text-blue-700">
                              Comprado {historical.ocorrencias} {historical.ocorrencias===1?'vez':'vezes'} · última compra em {new Date(historical.ultima_compra + 'T12:00:00').toLocaleDateString('pt-BR')}. Confirme a apresentação e o sabor.
                            </p>
                          )}
                          {!item.resolvido && item.atributos_cliente && Object.keys(item.atributos_cliente).length > 0 && (
                            <p className="mt-2 text-[11px] text-neutral-500">
                              Entendido: {Object.entries(item.atributos_cliente)
                                .filter(([k]) => k !== 'palavras')
                                .map(([, v]) => v.join('/')).join(' · ') || '—'}
                            </p>
                          )}
                          {!item.resolvido && (item.filtro_relaxado || []).includes('peso') && (
                            <p className="mt-2 rounded-lg bg-amber-50 px-2 py-1.5 text-xs font-semibold text-amber-800">
                              Nenhum produto com o peso pedido. As opções abaixo têm outro peso.
                            </p>
                          )}
                          {!item.resolvido && item.ambiguidade && (
                            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-2">
                              <p className="text-xs font-bold text-amber-900">Dúvida: {item.ambiguidade.mensagem}</p>
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {(item.candidatos || []).filter(c => !(c.conflitos || []).length && !produtoInativo(c.id, item)).slice(0, 4).map(c => (
                                  <button key={c.id} type="button" onClick={() => setChoices(s => ({ ...s, [key]: c.id }))}
                                    className={`rounded-lg border px-2 py-1 text-left text-[11px] font-semibold ${selected === c.id ? 'border-violet-600 bg-violet-600 text-white' : 'border-amber-300 bg-white text-neutral-800'}`}>
                                    {c.produto}{c.historico_compras ? ' · já comprou' : ''}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                          {inativo && (
                            <div className="mt-2 rounded-lg border border-red-200 bg-red-50 p-2.5">
                              <p className="text-xs font-bold text-red-800">Produto inativo no cadastro. Não entra no pedido: retire o item ou troque em Alterar produto.</p>
                              <button type="button" disabled={saving === key} onClick={() => void removeItem(analysis, index)}
                                className="mt-2 inline-flex rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white disabled:opacity-50">
                                {saving === key ? 'Retirando...' : 'Retirar do pedido'}
                              </button>
                            </div>
                          )}
                          {!selected && primeiraSugestaoAtiva && (
                            <button type="button" onClick={() => setChoices(s => ({...s,[key]: primeiraSugestaoAtiva.id}))}
                              className="mt-2 mr-2 inline-flex rounded-lg bg-violet-700 px-2.5 py-1.5 text-xs font-bold text-white">
                              Usar sugestão
                            </button>
                          )}
                          <button type="button" onClick={() => {
                              setExpandedSearch(s => ({...s,[key]: !s[key]}));
                              setProductSearch(s => ({...s,[key]: ''}));
                            }}
                            className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-violet-200 px-2.5 py-1.5 text-xs font-bold text-violet-700">
                            {expandedSearch[key] ? 'Recolher busca' : 'Alterar produto'}
                            <ChevronDown size={14} className={expandedSearch[key] ? 'rotate-180' : ''} />
                          </button>
                          {expandedSearch[key] && (
                            <div className="mt-3">
                              <label htmlFor={key} className="mb-1 block text-xs font-semibold text-neutral-700">Pesquisar produto no catálogo</label>
                              <input id={key} type="search" autoComplete="off" autoFocus
                                value={productSearch[key] || ''}
                                onChange={e => setProductSearch(s => ({...s,[key]: e.target.value}))}
                                placeholder="Digite nome, linha ou peso..."
                                className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm"
                              />
                              {term ? (
                                <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-neutral-200">
                                  {filteredOptions.map(row => (
                                    <button key={row.id} type="button" onClick={() => {
                                      setChoices(s => ({...s,[key]:row.id}));
                                      setExpandedSearch(s => ({...s,[key]:false}));
                                      setProductSearch(s => ({...s,[key]:''}));
                                    }}
                                      className="block w-full border-b border-neutral-100 px-3 py-2.5 text-left text-xs text-neutral-800 last:border-0 hover:bg-violet-50">
                                      {row.name}
                                    </button>
                                  ))}
                                  {filteredOptions.length === 0 && (
                                    <p className="px-3 py-3 text-xs text-neutral-500">Nenhum produto correspondente.</p>
                                  )}
                                </div>
                              ) : <p className="mt-2 text-xs text-neutral-500">Comece a digitar para mostrar opções próximas da pesquisa.</p>}
                            </div>
                          )}
                        </div>
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                          <label className="flex items-center gap-2 text-xs text-neutral-600">
                            Aplicar a
                            <select value={scopes[key] || 'global'} onChange={e => setScopes(s => ({...s,[key]: e.target.value as 'global' | 'cliente'}))}
                              className="rounded-md border border-neutral-300 bg-white p-1.5 text-xs">
                              <option value="global">Todos os clientes</option>
                              {analysis.cliente_id && <option value="cliente">Apenas este cliente</option>}
                            </select>
                          </label>
                          <button type="button" onClick={() => void confirm(analysis, item, index)}
                            disabled={!selected || inativo || saving === key || loading}
                            className={`rounded-lg px-3 py-2 text-xs font-black disabled:opacity-40 ${item.resolvido ? 'border border-green-300 bg-white text-green-800' : 'bg-violet-700 text-white'}`}>
                            {saving === key ? 'Salvando...' : item.resolvido ? 'Corrigir associação' : 'Confirmar produto'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                  <div className="rounded-lg border-t border-neutral-200 pt-3">
                    {analysis.itens.some((item, index) => (packagingFor(analysis,item,index)?.extra || 0)>0) && (
                      <label className="mb-3 flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs font-semibold text-amber-900">
                        <input type="checkbox" checked={Boolean(acceptBoxRounding[analysis.id])}
                          onChange={e => setAcceptBoxRounding(old => ({...old,[analysis.id]:e.target.checked}))} />
                        Confirmo as unidades extras necessárias para completar as caixas. O cliente deverá concordar com a quantidade faturada.
                      </label>
                    )}
                    {!analysis.cliente_id && <p className="mb-2 text-xs font-semibold text-amber-700">Vincule esta conversa a um cliente do CRM para habilitar a criação do rascunho.</p>}
                    <button type="button" onClick={() => void approve(analysis)}
                      disabled={saving === analysis.id || !analysis.cliente_id || !analysis.itens.length || analysis.itens.some(item => !item.resolvido || !item.produto_id)}
                      className="w-full rounded-lg bg-green-700 px-3 py-3 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-40">
                      {saving === analysis.id ? 'Criando rascunho...' : 'Aprovar itens e abrir rascunho em Pedidos'}
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}
