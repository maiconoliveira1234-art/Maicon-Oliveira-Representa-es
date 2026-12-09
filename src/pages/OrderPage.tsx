import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ADIMAX_LOGO_URL, waitForReportImages } from '../lib/pdfBranding';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas-pro';
import { 
  ArrowLeft, 
  ShoppingCart, 
  History, 
  Package, 
  Target, 
  TrendingUp, 
  TrendingDown, 
  Calendar,
  Plus,
  Minus,
  Save,
  Trash2,
  Search,
  ChevronDown,
  Share2,
  X,
  FileText,
  Eye,
  Home,
  AlertTriangle,
  Coins,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
  CircleDashed
} from 'lucide-react';
import { Cliente, Produto, ItemPedido, PrecoFaixa } from '../types';
import { supabase } from '../lib/supabase';
import { avaliarLimiteCredito, type SaldoCredito } from '../lib/creditAlert';
import { getFromLocal } from '../lib/offline';
import { 
  getFaixaPreco, 
  getFaixaEfetiva,
  getValorUnitario, 
  calcularPrecoComDesconto,
  deveManterFaixaAnterior 
} from '../lib/calculations';
import { cn, formatCurrency, formatWeight } from '../lib/utils';
import { motion, AnimatePresence } from 'motion/react';
import { ehAntecipado, getAvailableTerms, normalizarPrazo, MINIMUM_ORDER_VALUE, MINIMUM_INSTALLMENT_VALUE, PAGAMENTO_ANTECIPADO } from '../lib/paymentTerms';
import { parseISO, differenceInDays, startOfWeek, addWeeks, addDays, format } from 'date-fns';
import { ptBR } from 'date-fns/locale';

import { MOCK_CLIENTES, MOCK_PRODUTOS, MOCK_HISTORICO } from '../lib/mockData';

import { useDataManager } from '../lib/dataManager';
import { StockCountSkeleton } from '../components/ui/Skeleton';
import { logDiagnostic } from '../lib/diagnostics';
import { formatFlexRate, getFlexRateForDate } from '../lib/flexRules';
import { avaliarCampanhas, campanhasDoCliente, maiorFaixa, tabelaDoAcordo, type Campanha } from '../lib/campaignEngine';
import { calcularPrecoDeCampanha } from '../lib/campaignPricing';
import { readDraftCampaigns, withDraftCampaigns } from '../lib/orderDraftCampaigns';
import { registrarPreco } from '../lib/orderDraftPricing';
import { createDebouncedDraftSave } from '../lib/debouncedDraftSave';
import { orderQuoteItems } from '../lib/quoteItemOrder';
import { saveDraftLocally, readDraftLocally, clearLocalDraft } from '../lib/draftStorage';
import { paginateQuoteItems } from '../lib/quotePagination';
import { pesoTotalItensVenda } from '../lib/orderWeight';
import { getAppScroller, scrollAppTo } from '../lib/appScroll';

type EntidadeCredito = {
  id: string;
  razao_social: string;
  data_snapshot: string;
  titulos_conferidos: boolean;
};

// Rodapé compacto: as unidades aparecem nos títulos, não nos valores.
const formatNumeroRodape = (value: number) =>
  new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

export function OrderPage() {
  const { clienteId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { produtos: allProducts, clientCache, loadClientDetails, clientes, saveOpenOrder, deleteOpenOrder } = useDataManager();
  
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [produtos, setProdutos] = useState<Produto[]>([]);
  const [itens, setItens] = useState<Partial<ItemPedido>[]>([]);
  const [campanhasAtivas, setCampanhasAtivas] = useState<Campanha[]>([]);
  const [regrasAprovadas, setRegrasAprovadas] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    supabase.from('campanhas_comerciais').select('*').eq('status', 'ativa').then(({ data, error }) => {
      if (active && !error) setCampanhasAtivas((data || []) as Campanha[]);
      if (error) console.warn('Campanhas indisponíveis:', error.message);
    });
    return () => { active = false; };
  }, []);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [showProductSelector, setShowProductSelector] = useState(false);
  const [showFlexCard, setShowFlexCard] = useState(false);
  const [showCampaigns, setShowCampaigns] = useState(false);
  const [selectedCampaignRuleId, setSelectedCampaignRuleId] = useState<string | null>(null);
  const [showOrderDetails, setShowOrderDetails] = useState(false);
  const [productSelectorType, setProductSelectorType] = useState<'VENDA' | 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING'>('VENDA');
  const [selectedPrazo, setSelectedPrazo] = useState('');
  const [entidadesCredito, setEntidadesCredito] = useState<EntidadeCredito[]>([]);
  const [entidadeCreditoId, setEntidadeCreditoId] = useState('');
  const [creditoCadastroStatus, setCreditoCadastroStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [creditoSaldoStatus, setCreditoSaldoStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [saldoCredito, setSaldoCredito] = useState<SaldoCredito | null>(null);
  const [creditoRefreshKey, setCreditoRefreshKey] = useState(0);

  const [selectedFamily, setSelectedFamily] = useState('Todas');
  const [selectedWeight, setSelectedWeight] = useState('Todos');
  const [showOnlyPositivados, setShowOnlyPositivados] = useState(false);
  const [positivadosIds, setPositivadosIds] = useState<Set<string>>(new Set());
  const [pesoConquistado, setPesoConquistado] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [observacoes, setObservacoes] = useState('');
  const [consultaFaixa, setConsultaFaixa] = useState<PrecoFaixa>('livre');
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const suppressDraftPersistence = React.useRef(false);

  const historicoCliente = useMemo(() => {
    return clienteId ? clientCache[clienteId]?.historico || [] : [];
  }, [clientCache, clienteId]);

  const lastPurchaseByProduct = useMemo(() => {
    const map = new Map<string, { quantidade: number; dias: number }>();

    historicoCliente.forEach(item => {
      if (!item.produto_id || map.has(item.produto_id)) return;

      try {
        const lastDate = parseISO(item.faturamento);
        map.set(item.produto_id, {
          quantidade: item.qtd * (allProducts.find(prod => prod.id === item.produto_id)?.quant_embalagem || 1),
          dias: Math.max(0, differenceInDays(new Date(), lastDate))
        });
      } catch (error) {
        map.set(item.produto_id, { quantidade: item.qtd, dias: 0 });
      }
    });

    return map;
  }, [historicoCliente, allProducts]);
  const itemsEndRef = React.useRef<HTMLDivElement>(null);
  const orderDetailsRef = React.useRef<HTMLDivElement>(null);
  const orderFooterRef = React.useRef<HTMLDivElement>(null);
  // Atalho de rolagem: segue o sentido em que a pessoa esta rolando.
  const [scrollDir, setScrollDir] = useState<'down' | 'up'>('down');
  useEffect(() => {
    const scroller = getAppScroller();
    let lastY = scroller.scrollTop;
    const onScroll = () => {
      const y = scroller.scrollTop;
      const atBottom = scroller.clientHeight + y >= scroller.scrollHeight - 80;
      if (y < 80) setScrollDir('down');
      else if (atBottom) setScrollDir('up');
      else if (Math.abs(y - lastY) > 8) setScrollDir(y > lastY ? 'down' : 'up');
      lastY = y;
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, []);

  // A barra de totais fica presa no rodapé pelo CSS (position: fixed); a rolagem
  // acontece no #app-scroll do Layout (ver lib/appScroll.ts).

  const families = useMemo(() => {
    const activeProducts = produtos.filter(p => p.ativo !== false);
    const uniqueFamilies = Array.from(new Set(activeProducts.map(p => p.familia).filter(Boolean)));
    return ['Todas', ...uniqueFamilies.sort()];
  }, [produtos]);

  const weights = useMemo(() => {
    let list = produtos.filter(p => p.ativo !== false);
    if (selectedFamily !== 'Todas') {
      list = list.filter(p => p.familia === selectedFamily);
    }
    const unique = Array.from(new Set(list.map(p => {
      const pesoUnitario = (p.peso_embalagem || 0) / (p.quant_embalagem || 1);
      return Number(pesoUnitario.toFixed(3));
    }))) as number[];
    return ['Todos', ...unique.filter(w => w > 0).sort((a, b) => a - b)];
  }, [produtos, selectedFamily]);

  useEffect(() => {
    if (selectedWeight !== 'Todos' && !weights.includes(Number(selectedWeight))) {
      setSelectedWeight('Todos');
    }
  }, [weights, selectedWeight]);

  const filteredAndSortedProducts = useMemo(() => {
    const searchWords = searchTerm.toLowerCase().split(/\s+/).filter(Boolean);
    
    return produtos
      .filter(p => {
        const productName = p.produto?.toLowerCase() || '';
        const productFamily = p.familia?.toLowerCase() || '';
        const targetString = `${productName} ${productFamily}`;
        
        const matchesSearch = searchWords.length === 0 || searchWords.every(word => targetString.includes(word));
        const matchesFamily = selectedFamily === 'Todas' || p.familia === selectedFamily;
        
        const pesoUnitario = (p.peso_embalagem || 0) / (p.quant_embalagem || 1);
        const matchesWeight = selectedWeight === 'Todos' || Math.abs(pesoUnitario - Number(selectedWeight)) < 0.001;

        const matchesPositivados = !showOnlyPositivados || positivadosIds.has(p.id);
        const isActive = p.ativo !== false; // Only show active products
        return matchesSearch && matchesFamily && matchesWeight && matchesPositivados && isActive;
      })
      .sort((a, b) => {
        // First sort by family
        const familyCompare = (a.familia || '').localeCompare(b.familia || '');
        if (familyCompare !== 0) return familyCompare;
        // Then sort by product name
        return (a.produto || '').localeCompare(b.produto || '');
      });
  }, [produtos, searchTerm, selectedFamily, selectedWeight, showOnlyPositivados, positivadosIds]);

  useEffect(() => {
    async function loadData() {
      if (!clienteId) return;
      
      const loadStartTime = performance.now();
      logDiagnostic('DEBUG_ORDER', `Iniciando carregamento de dados do pedido para cliente ID: ${clienteId}`);
      
      try {
        setLoading(true);
        
        // Ensure initial data is loaded in context
        const cacheStartTime = performance.now();
        const cache = await loadClientDetails(clienteId);
        logDiagnostic('DEBUG_ORDER', `Dados de cache carregados em ${(performance.now() - cacheStartTime).toFixed(2)}ms. Histórico: ${cache?.historico?.length || 0} registros`);
 
        // Load Cliente
        const clientStartTime = performance.now();
        const clienteData = (clientes || []).find(c => c.id === clienteId);
        
        if (!clienteData) {
          setCliente(MOCK_CLIENTES.find(c => c.id === clienteId) || null);
        } else {
          setCliente(clienteData);
          logDiagnostic('DEBUG_ORDER', `Cliente carregado do DataManager em ${(performance.now() - clientStartTime).toFixed(2)}ms: ${clienteData.cliente}`);
        }

        // Use products from context
        const produtosData = allProducts.length > 0 ? allProducts : MOCK_PRODUTOS;
        setProdutos(produtosData);

        const today = new Date();
        let totalPesoConquistado = 0;

        if (cache && cache.historico.length > 0) {
          const ids = new Set<string>();
          cache.historico.forEach(h => {
            // Positivados
            if (h.produto_id) ids.add(h.produto_id);
            else if (h.produtos) {
              const matched = produtosData?.find(p => p.produto.toLowerCase() === h.produtos.toLowerCase());
              if (matched) ids.add(matched.id);
            }

            // Conquered Weight (last 28 days)
            try {
              const saleDate = parseISO(h.faturamento);
              const daysSince = differenceInDays(today, saleDate);
              if (daysSince >= 0 && daysSince <= 28) {
                const prod = produtosData?.find(p => p.id === h.produto_id || p.produto.toLowerCase() === h.produtos?.toLowerCase());
                if (prod) {
                  totalPesoConquistado += (h.qtd * prod.peso_embalagem);
                }
              }
            } catch (e) {
              console.error('Erro ao processar data de faturamento:', h.faturamento);
            }
          });
          setPositivadosIds(ids);
          setPesoConquistado(totalPesoConquistado);
        } else {
          // Fallback to mock data if no history in cache and no error (could be first time)
          const mockIds = new Set();
          let mockPeso = 0;
          MOCK_HISTORICO
            .filter(h => h.cliente_id === clienteId)
            .forEach(h => {
              mockIds.add(h.produto_id);
              try {
                const saleDate = parseISO(h.faturamento);
                const daysSince = differenceInDays(today, saleDate);
                if (daysSince >= 0 && daysSince <= 28) {
                  const prod = MOCK_PRODUTOS.find(p => p.id === h.produto_id);
                  if (prod) {
                    mockPeso += (h.qtd * prod.peso_embalagem);
                  }
                }
              } catch (e) {}
            });
          setPositivadosIds(mockIds as Set<string>);
          setPesoConquistado(mockPeso);
        }
      } catch (err) {
        console.error('Erro ao carregar dados:', err);
        setCliente(MOCK_CLIENTES.find(c => c.id === clienteId) || null);
        setProdutos(MOCK_PRODUTOS);
      } finally {
        setLoading(false);
        logDiagnostic('DEBUG_ORDER', `Finalizado carregamento de dados do pedido em ${(performance.now() - loadStartTime).toFixed(2)}ms`);
      }
    }
    loadData();
  }, [clienteId, allProducts, loadClientDetails, clientCache?.[clienteId || '']]);

  const pesoTotal = useMemo(() => {
    return pesoTotalItensVenda(itens, new Map(produtos.map(p => [p.id, p])));
  }, [itens, produtos]);

  // Campanhas gerais e as exclusivas deste cliente, enquanto houver pedidos no limite do acordo.
  const campanhasCliente = useMemo(
    () => campanhasDoCliente(campanhasAtivas, clienteId, historicoCliente),
    [campanhasAtivas, clienteId, historicoCliente]
  );
  const acordoTabela = useMemo(
    () => tabelaDoAcordo(campanhasCliente, clienteId, historicoCliente),
    [campanhasCliente, clienteId, historicoCliente]
  );
  const faixaPorPeso = getFaixaEfetiva(pesoTotal, pesoConquistado, null);
  // O acordo libera a tabela sem peso mínimo, mas nunca piora a faixa que o peso já garante.
  const currentFaixa = maiorFaixa(faixaPorPeso, acordoTabela?.faixa) as PrecoFaixa;
  const acordoAplicado = !!acordoTabela && currentFaixa !== faixaPorPeso;

  const oportunidadesCampanha = useMemo(
    () => avaliarCampanhas(campanhasCliente, itens, produtos), [campanhasCliente, itens, produtos]
  );
  const campanhasAtingidas = useMemo(() => new Set(oportunidadesCampanha.filter(o => o.elegivel).map(o => o.campanha.id)).size, [oportunidadesCampanha]);
  const beneficiosAprovados = useMemo(
    () => oportunidadesCampanha.filter(o => o.elegivel && regrasAprovadas.includes(o.regra.id)),
    [oportunidadesCampanha, regrasAprovadas]
  );
  const computedItens = useMemo(() => {
    // 1. Separate normal sale items to compute unit values
    const vendaItems = itens.filter(i => !i.tipo_operacao || i.tipo_operacao === 'VENDA');
    const nonVendaItems = itens.filter(i => i.tipo_operacao && i.tipo_operacao !== 'VENDA');

    // 2. Computed values for venda items
    const processedVenda = vendaItems.map(item => {
      const produto = produtos.find(p => p.id === item.produto_id);
      if (!produto) return item;
      const discount = getValorUnitario(produto, currentFaixa) || 0;
      const unitario = calcularPrecoComDesconto(produto.custo_und, discount);
      const valorCampanha = calcularPrecoDeCampanha(produto, unitario, beneficiosAprovados);
      const unitarioFinal = valorCampanha.valorUnitario;
      const valorTotalItem = valorCampanha.regraId
        ? valorCampanha.valorEmbalagem * (item.quantidade || 0)
        : unitarioFinal * (item.quantidade || 0) * (produto.quant_embalagem || 1);
      return {
        ...item,
        valor_unitario: unitarioFinal,
        valor_total: valorTotalItem,
        peso_total: (item.quantidade || 0) * produto.peso_embalagem
      };
    });

    // 3. Computed values for bonificacao / merchandising items
    const processedNonVenda = nonVendaItems.map(item => {
      const produto = produtos.find(p => p.id === item.produto_id);
      if (!produto) return item;
      
      const matchingVenda = processedVenda.find(v => v.produto_id === item.produto_id);
      let unitario = 0;
      
      if (matchingVenda) {
        unitario = matchingVenda.valor_unitario || 0;
      } else {
        unitario = produto.custo_und; // full price / cadastrado
      }
      
      const valorTotalItem = unitario * (item.quantidade || 0) * (produto.quant_embalagem || 1);
      
      return {
        ...item,
        valor_unitario: unitario,
        valor_total: valorTotalItem,
        peso_total: item.tipo_operacao === 'BONIFICACAO_COMERCIAL' ? 0 : (item.quantidade || 0) * produto.peso_embalagem
      };
    });

    const bonificacoesCampanha = beneficiosAprovados
      .filter(o => o.regra.tipo === 'bonificacao' && o.bonusProdutoId && o.bonusQuantidade > 0)
      .map(o => {
        const produto = produtos.find(p => p.id === o.bonusProdutoId)!;
        return {
          id: 'campanha-' + o.regra.id, produto_id: produto.id, quantidade: o.bonusQuantidade,
          peso_total: 0,
          valor_unitario: 0, valor_total: 0,
          tipo_operacao: 'BONIFICACAO_COMERCIAL' as const,
          campanha_regra_id: o.regra.id, campanha_nome: o.campanha.titulo,
        };
      });
    return [...processedVenda, ...processedNonVenda, ...bonificacoesCampanha];
  }, [itens, produtos, currentFaixa, beneficiosAprovados]);

  // Produtos bonificados em campanhas continuam tendo preco normal quando
  // adicionados como VENDA. Somente a linha extra de bonificacao fica zerada.
  const vendasSemPreco = useMemo(() => computedItens.filter(item =>
    (!item.tipo_operacao || item.tipo_operacao === 'VENDA') &&
    Number(item.quantidade) > 0 &&
    (!Number.isFinite(Number(item.valor_unitario)) || Number(item.valor_unitario) <= 0 ||
     !Number.isFinite(Number(item.valor_total)) || Number(item.valor_total) <= 0)
  ), [computedItens]);

  const valorVendasSubtotal = useMemo(() => {
    return computedItens
      .filter(item => !item.tipo_operacao || item.tipo_operacao === 'VENDA')
      .reduce((acc, item) => acc + (item.valor_total || 0), 0);
  }, [computedItens]);

  const verbaGeradaEstimada = useMemo(() => {
    return valorVendasSubtotal * getFlexRateForDate(new Date());
  }, [valorVendasSubtotal]);
  const flexRateAtual = getFlexRateForDate(new Date());

  const totalBonificacoes = useMemo(() => {
    return computedItens
      .filter(item => item.tipo_operacao === 'BONIFICACAO_COMERCIAL' && !('campanha_regra_id' in item))
      .reduce((acc, item) => acc + (item.valor_total || 0), 0);
  }, [computedItens]);

  const totalMerchandising = useMemo(() => {
    return computedItens
      .filter(item => item.tipo_operacao === 'MERCHANDISING')
      .reduce((acc, item) => acc + (item.valor_total || 0), 0);
  }, [computedItens]);

  const valorFinalCliente = useMemo(() => {
    return valorVendasSubtotal;
  }, [valorVendasSubtotal]);

  const prefilledApplied = React.useRef(false);
  const initialLoadDone = React.useRef(false);

  // Reset load state when client changes
  useEffect(() => {
    initialLoadDone.current = false;
    setIsReady(false);
    prefilledApplied.current = false;
    setConsultaFaixa('livre');
    setStartedAt(null);
    setRegrasAprovadas([]);
  }, [clienteId]);

  // Load saved items when client or products change
  useEffect(() => {
    let active = true;
    const loadSavedOrder = async () => {
      if (!loading && produtos.length > 0 && clienteId && !initialLoadDone.current) {
        let savedData: any = null;
        let dbData: any = null;
        
        // 1. Try Supabase first if online
        if (navigator.onLine !== false) {
          try {
            const { data, error } = await supabase
              .from('pedidos_em_aberto')
              .select('*')
              .eq('cliente_id', clienteId)
              .maybeSingle();
            if (!error && data) {
              dbData = {
                items: data.items,
                prazo: data.prazo,
                obs: data.obs,
                startedAt: data.started_at,
                updatedAt: data.updated_at
              };
            }
          } catch (dbErr) {
            console.error('Error fetching open order from DB:', dbErr);
          }
        }

        // 2. Consultar exclusoes intencionais antes de recuperar copias locais.
        // Se houver uma exclusao pendente, a copia antiga nunca deve aparecer.
        let deletedAt = 0;
        let deletionPending = false;
        try {
          const rawQueue = localStorage.getItem('offline_db_pending_queue');
          const queue = rawQueue ? JSON.parse(rawQueue) : [];
          deletionPending = Array.isArray(queue) && queue.some((item: any) =>
            item.action === 'delete_open_order' && item.payload?.explicit === true &&
            item.payload?.cliente_id === clienteId);
        } catch { /* preservar dados se o armazenamento estiver indisponivel */ }
        if (navigator.onLine !== false) {
          try {
            const { data, error } = await supabase.from('pedidos_em_aberto_excluidos')
              .select('deleted_at').eq('cliente_id', clienteId).maybeSingle();
            if (!error && data?.deleted_at) deletedAt = Date.parse(data.deleted_at) || 0;
          } catch (error) {
            console.warn('Nao foi possivel consultar exclusao de pedido:', error);
          }
        }

        // 3. Load from localStorage
        let localData: any = null;
        const saved = await readDraftLocally(`pedido_${clienteId}`);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            const started = Date.parse(parsed.startedAt || '') || 0;
            if (!deletionPending && (!deletedAt || started > deletedAt)) {
              localData = parsed;
            } else if (deletedAt && started <= deletedAt) {
              clearLocalDraft(`pedido_${clienteId}`);
            }
          } catch (e) {
            console.error('Error parsing localStorage:', e);
          }
        }

        // 3. Resolve best data without destroying local work
        if (dbData && !localData) {
          savedData = dbData;
        } else if (!dbData && localData) {
          // Nunca recriar o pedido apenas por carregar uma copia local.
          // Edicoes reais posteriores sao gravadas pelo autosave.
          savedData = localData;
        } else if (dbData && localData) {
          const localTime = localData.updatedAt ? new Date(localData.updatedAt).getTime() : (localData.startedAt ? new Date(localData.startedAt).getTime() : 0);
          const serverTime = dbData.updatedAt ? new Date(dbData.updatedAt).getTime() : (dbData.startedAt ? new Date(dbData.startedAt).getTime() : 0);
          savedData = localTime > serverTime ? localData : dbData;
        }

        if (!active) return;

        if (savedData) {
          try {
            let loadedItemsList: Array<{ produto_id: string, quantidade: number, tipo_operacao?: 'VENDA' | 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING' }> = [];
            
            // Handle both old format (Record<string, number>) and new format ({ items, prazo, obs })
            if (savedData && typeof savedData === 'object' && 'items' in savedData) {
              if (Array.isArray(savedData.items)) {
                loadedItemsList = savedData.items;
              } else {
                loadedItemsList = Object.entries(savedData.items || {}).map(([pId, qty]) => ({
                  produto_id: pId,
                  quantidade: qty as number,
                  tipo_operacao: 'VENDA'
                }));
              }
              if (savedData.prazo) setSelectedPrazo(normalizarPrazo(savedData.prazo));
              if (savedData.obs) setObservacoes(savedData.obs);
              if (savedData.startedAt) {
                setStartedAt(savedData.startedAt);
              }
            } else if (savedData && typeof savedData === 'object') {
              loadedItemsList = Object.entries(savedData).map(([pId, qty]) => ({
                produto_id: pId,
                quantidade: qty as number,
                tipo_operacao: 'VENDA'
              }));
            }

            setRegrasAprovadas(readDraftCampaigns(loadedItemsList));
            const newItens: Partial<ItemPedido>[] = [];
            
            // Calculate initial weight to get correct initial price range
            let tempPesoTotal = 0;
            loadedItemsList.forEach(item => {
              const produto = produtos.find(p => p.id === item.produto_id);
              if (produto && (item.quantidade || 0) > 0) {
                tempPesoTotal += (item.quantidade || 0) * produto.peso_embalagem;
              }
            });

            const tempFaixa = getFaixaPreco(Math.max(tempPesoTotal, pesoConquistado));

            loadedItemsList.forEach(item => {
              const produto = produtos.find(p => p.id === item.produto_id);
              if (!produto) return;

              const extraQtd = item.quantidade || 0;
              if (extraQtd > 0) {
                const discount = getValorUnitario(produto, tempFaixa) || 0;
                const unitario = calcularPrecoComDesconto(produto.custo_und, discount);
                const valorTotalItem = unitario * extraQtd * (produto.quant_embalagem || 1);

                newItens.push({
                  produto_id: item.produto_id,
                  quantidade: extraQtd,
                  peso_total: extraQtd * produto.peso_embalagem,
                  valor_unitario: unitario,
                  valor_total: valorTotalItem,
                  tipo_operacao: item.tipo_operacao || 'VENDA'
                });
              }
            });
            setItens(newItens);
          } catch (e) {
            console.error('Error parsing saved order:', e);
            setItens([]);
            setStartedAt(null);
          }
        } else {
          setItens([]);
          setStartedAt(null);
        }
        setIsReady(true);
        initialLoadDone.current = true;
      }
    };

    loadSavedOrder();
    return () => {
      active = false;
    };
  }, [loading, produtos, clienteId, pesoConquistado]);

  // Listen for realtime deletion or purge of open order for this client
  useEffect(() => {
    if (!clienteId) return;
    // Não apagar o rascunho por eventos DELETE de outros dispositivos.
    // Exclusão local somente após confirmação explícita e persistida.
    const handlePurged = (e: any) => {
      if (e.detail?.clienteId === clienteId) {
        clearLocalDraft(`pedido_${clienteId}`);
        // Keep the handler idempotent. deleteOpenOrder dispatches this event;
        // replacing an already-empty array would retrigger the persistence
        // effect and start another delete, creating a render/request loop.
        setItens(currentItems => currentItems.length === 0 ? currentItems : []);
        setStartedAt(currentStartedAt => currentStartedAt === null ? currentStartedAt : null);
      }
    };
    window.addEventListener('openOrderPurged', handlePurged);

    return () => {
      window.removeEventListener('openOrderPurged', handlePurged);
    };
  }, [clienteId]);

  // Manage start date of the draft order
  useEffect(() => {
    if (isReady && itens.length > 0 && !startedAt) {
      setStartedAt(new Date().toISOString());
    } else if (isReady && itens.length === 0 && startedAt) {
      setStartedAt(null);
    }
  }, [itens, startedAt, isReady]);

  const draftSaver = useMemo(() => createDebouncedDraftSave(saveOpenOrder), [saveOpenOrder, clienteId]);
  useEffect(() => () => {
    if (suppressDraftPersistence.current) draftSaver.cancel();
    else draftSaver.flush();
  }, [draftSaver]);

  // Com a espera maior antes de gravar, garantir o envio imediato quando o app
  // vai para segundo plano ou a pagina e fechada (iPad/celular).
  useEffect(() => {
    const flushPending = () => {
      if (!suppressDraftPersistence.current) draftSaver.flush();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') flushPending();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flushPending);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', flushPending);
    };
  }, [draftSaver]);

  // Persist items to localStorage and database (Supabase)
  useEffect(() => {
    if (isReady && clienteId && !suppressDraftPersistence.current) {
      if (itens.length === 0) {
        // Nunca excluir pedidos na montagem da página ou ao relogar.
        // Limpar e finalizar são as únicas ações que solicitam exclusão.
        draftSaver.cancel();
        return;
      }

      // Preço e desconto de cada venda ficam gravados só no banco, para o
      // lançamento no ERP seguir exatamente o pedido. Não aparecem na tela/PDF.
      const precoVenda = new Map(computedItens
        .filter(item => !item.tipo_operacao || item.tipo_operacao === 'VENDA')
        .map(item => [item.produto_id, item.valor_unitario] as const));
      const rawItemList = withDraftCampaigns(itens.map(item => {
        const tipo = item.tipo_operacao || 'VENDA';
        const base = { produto_id: item.produto_id, quantidade: item.quantidade, tipo_operacao: tipo };
        if (tipo !== 'VENDA') return base;
        const produto = produtos.find(p => p.id === item.produto_id);
        return { ...base, ...registrarPreco(produto, precoVenda.get(item.produto_id)) };
      }), regrasAprovadas);
      
      const nowIso = new Date().toISOString();
      const payload = {
        cliente_id: clienteId,
        items: rawItemList,
        prazo: selectedPrazo || null,
        obs: observacoes || null,
        manual_faixa: null,
        desconto_extra: 0,
        started_at: startedAt || nowIso,
        updated_at: nowIso
      };
      
      // Update localStorage instantly for snappiness & data safety
      saveDraftLocally(`pedido_${clienteId}`, JSON.stringify({
        items: rawItemList,
        prazo: selectedPrazo,
        obs: observacoes,
        manualFaixa: null,
        startedAt: startedAt || nowIso,
        updatedAt: nowIso
      }));

      draftSaver.schedule(payload);
    }
  }, [itens, computedItens, produtos, clienteId, isReady, selectedPrazo, observacoes, startedAt, regrasAprovadas, draftSaver, deleteOpenOrder]);

  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const receiptRef = React.useRef<HTMLDivElement>(null);

  const handleClearOrder = async () => {
    suppressDraftPersistence.current = true;
    draftSaver.cancel();
    const result = clienteId ? await deleteOpenOrder(clienteId) : { status: 'synced' as const };
    if (result.status !== 'synced' && result.status !== 'queued') {
      suppressDraftPersistence.current = false;
      return;
    }
    // Em caso de falha de rede, a exclusao continua na fila; nao recriar
    // o rascunho enquanto a intencao de limpar estiver pendente.
    setItens([]);
    setRegrasAprovadas([]);
    setConsultaFaixa('livre');
    setStartedAt(null);
    setSelectedPrazo('');
    setObservacoes('');
    setShowClearConfirm(false);
    suppressDraftPersistence.current = false;
  };

  const valorTotal = useMemo(() => {
    return valorFinalCliente;
  }, [valorFinalCliente]);


  // A mesma carteira comercial pode possuir mais de uma razão social financeira.
  // Nesse caso a escolha é explícita: nunca somar limites de CNPJs distintos.
  useEffect(() => {
    let active = true;
    setCreditoCadastroStatus('loading');
    setEntidadesCredito([]);
    setEntidadeCreditoId('');
    setSaldoCredito(null);
    if (!clienteId) return;
    void (async () => {
      try {
        const { data, error } = await supabase.from('entidades_financeiras')
          .select('id, razao_social, data_snapshot, titulos_conferidos')
          .eq('cliente_comercial_id', clienteId)
          .order('razao_social');
        if (!active) return;
        if (error) throw error;
        const lista = (data || []) as EntidadeCredito[];
        setEntidadesCredito(lista);
        setEntidadeCreditoId(anterior => lista.some(e => e.id === anterior) ? anterior : lista.length === 1 ? lista[0].id : '');
        setCreditoCadastroStatus('ready');
      } catch (error) {
        if (!active) return;
        console.warn('Falha ao consultar entidades financeiras:', error);
        setCreditoCadastroStatus('error');
      }
    })();
    return () => { active = false; };
  }, [clienteId, creditoRefreshKey]);

  useEffect(() => {
    let active = true;
    setSaldoCredito(null);
    setCreditoSaldoStatus('loading');
    if (!entidadeCreditoId) return;
    void (async () => {
      try {
        const { data, error } = await supabase.rpc('saldo_credito_projetado', {
          p_entidade: entidadeCreditoId,
          p_data: format(new Date(), 'yyyy-MM-dd')
        });
        if (!active) return;
        if (error) throw error;
        const resultado = Array.isArray(data) ? data[0] : data;
        if (!resultado) throw new Error('Nenhum saldo de crédito retornado.');
        setSaldoCredito({
          limite: Number(resultado.limite),
          disponivel_oficial: Number(resultado.disponivel_oficial),
          disponivel_estimado: Number(resultado.disponivel_estimado),
          reservas_total: Number(resultado.reservas_total)
        });
        setCreditoSaldoStatus('ready');
      } catch (error) {
        if (!active) return;
        console.warn('Falha ao consultar crédito projetado:', error);
        setCreditoSaldoStatus('error');
      }
    })();
    return () => { active = false; };
  }, [entidadeCreditoId, creditoRefreshKey]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') setCreditoRefreshKey(n => n + 1);
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  const avaliacaoCredito = useMemo(
    () => saldoCredito ? avaliarLimiteCredito(valorTotal, saldoCredito, selectedPrazo) : null,
    [valorTotal, saldoCredito, selectedPrazo]
  );
  const avisoCreditoPendente = creditoCadastroStatus === 'error'
    || creditoCadastroStatus === 'ready' && (
      entidadesCredito.length === 0 || !entidadeCreditoId || creditoSaldoStatus === 'error'
    );

  const availableTerms = useMemo(() => {
    return getAvailableTerms(valorTotal);
  }, [valorTotal]);

  // Reset selected term if it's no longer available
  useEffect(() => {
    if (selectedPrazo && !availableTerms.includes(selectedPrazo)) {
      setSelectedPrazo('');
    }
  }, [availableTerms, selectedPrazo]);

  const addItem = (produto: Produto, tipoOps: 'VENDA' | 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING' = 'VENDA') => {
    setItens(prev => {
      const existing = prev.find(i => i.produto_id === produto.id && (i.tipo_operacao || 'VENDA') === tipoOps);
      const discount = getValorUnitario(produto, currentFaixa) || 0;
      const unitario = calcularPrecoComDesconto(produto.custo_und, discount);

      if (existing) {
        return prev.map(item => {
          if (item.produto_id === produto.id && (item.tipo_operacao || 'VENDA') === tipoOps) {
            const nextQty = (item.quantidade || 0) + 1;
            return {
              ...item,
              quantidade: nextQty,
              peso_total: nextQty * produto.peso_embalagem,
              valor_unitario: unitario,
              valor_total: unitario * nextQty * (produto.quant_embalagem || 1)
            };
          }
          return item;
        });
      }

      return [...prev, {
        produto_id: produto.id,
        quantidade: 1,
        peso_total: produto.peso_embalagem,
        valor_unitario: unitario,
        valor_total: unitario * (produto.quant_embalagem || 1),
        tipo_operacao: tipoOps
      }];
    });

    setShowProductSelector(false);
  };

  const updateItem = (produtoId: string, qtd: number, tipoOps: 'VENDA' | 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING' = 'VENDA') => {
    setItens(prev => {
      if (qtd <= 0) {
        return prev.filter(i => !(i.produto_id === produtoId && (i.tipo_operacao || 'VENDA') === tipoOps));
      }

      return prev.map(item => {
        if (item.produto_id === produtoId && (item.tipo_operacao || 'VENDA') === tipoOps) {
          const produto = produtos.find(p => p.id === produtoId)!;
          const pesoItem = qtd * produto.peso_embalagem;
          const discount = getValorUnitario(produto, currentFaixa) || 0;
          const unitario = calcularPrecoComDesconto(produto.custo_und, discount);
          const valorTotalItem = unitario * qtd * (produto.quant_embalagem || 1);
          
          return {
            ...item,
            quantidade: qtd,
            peso_total: pesoItem,
            valor_unitario: unitario,
            valor_total: valorTotalItem
          };
        }
        return item;
      });
    });
  };

  const updateItemType = (produtoId: string, currentType: string, newType: 'VENDA' | 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING') => {
    setItens(prev => {
      const existingNewTypeIdx = prev.findIndex(i => i.produto_id === produtoId && (i.tipo_operacao || 'VENDA') === newType);
      const targetItemIdx = prev.findIndex(i => i.produto_id === produtoId && (i.tipo_operacao || 'VENDA') === currentType);
      
      if (targetItemIdx === -1) return prev;
      
      const targetItem = prev[targetItemIdx];
      
      if (existingNewTypeIdx !== -1 && existingNewTypeIdx !== targetItemIdx) {
        const existingNewType = prev[existingNewTypeIdx];
        const mergedQty = (existingNewType.quantidade || 0) + (targetItem.quantidade || 0);
        
        const nextList = prev.filter((_, idx) => idx !== targetItemIdx);
        return nextList.map(item => {
          if (item.produto_id === produtoId && (item.tipo_operacao || 'VENDA') === newType) {
            const produto = produtos.find(p => p.id === produtoId)!;
            const pesoItem = mergedQty * produto.peso_embalagem;
            const discount = getValorUnitario(produto, currentFaixa) || 0;
            const unitario = calcularPrecoComDesconto(produto.custo_und, discount);
            const valorTotalItem = unitario * mergedQty * (produto.quant_embalagem || 1);
            return {
              ...item,
              quantidade: mergedQty,
              peso_total: pesoItem,
              valor_unitario: unitario,
              valor_total: valorTotalItem
            };
          }
          return item;
        });
      } else {
        return prev.map((item, idx) => {
          if (idx === targetItemIdx) {
            return {
              ...item,
              tipo_operacao: newType
            };
          }
          return item;
        });
      }
    });
  };

  // Recalculate all items when faixa changes
  useEffect(() => {
    setItens(prev => prev.map(item => {
      const produto = produtos.find(p => p.id === item.produto_id);
      if (!produto) return item;
      const discount = getValorUnitario(produto, currentFaixa) || 0;
      const unitario = calcularPrecoComDesconto(produto.custo_und, discount);
      const valorTotalItem = unitario * (item.quantidade || 0) * (produto.quant_embalagem || 1);
      
      return {
        ...item,
        valor_unitario: unitario,
        valor_total: valorTotalItem
      };
    }));
  }, [currentFaixa, produtos]);

  // Scroll to bottom when items are added
  useEffect(() => {
    if (itens.length > 0) {
      // Use a small timeout to allow the DOM to update with the new item
      const timer = setTimeout(() => {
        if (itemsEndRef.current) {
          // Scroll the element into view, aiming for the center to avoid fixed footer overlap
          itemsEndRef.current.scrollIntoView({ 
            behavior: 'smooth', 
            block: 'center' 
          });
        }
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [itens.length]);

  const installmentDetails = useMemo(() => {
    if (!selectedPrazo || ehAntecipado(selectedPrazo)) {
      return {
        numBoletos: 1,
        valorBoleto: valorTotal,
        dataVencimento: null
      };
    }

    // Parse "02 Boletos (14-21)" or "01 Boleto (07)"
    const match = selectedPrazo.match(/(\d+)\s+Boleto[s]?\s+\((\d+)/);
    if (!match) return { numBoletos: 1, valorBoleto: valorTotal, dataVencimento: null };

    const numBoletos = parseInt(match[1], 10);
    const firstDays = parseInt(match[2], 10);
    const valorBoleto = valorTotal / numBoletos;

    // Calculation: Saturday of the following week + firstDays
    const today = new Date();
    const startOfThisWeek = startOfWeek(today, { weekStartsOn: 0 }); // Sunday
    const startOfNextWeek = addWeeks(startOfThisWeek, 1); // Next Sunday
    const followingSaturday = addDays(startOfNextWeek, 6); // Next Saturday
    const dataVencimento = addDays(followingSaturday, firstDays);

    return {
      numBoletos,
      valorBoleto,
      dataVencimento
    };
  }, [selectedPrazo, valorTotal]);

  const handleSave = async (shouldClear: boolean = true) => {
    if (!clienteId) return;

    if (itens.length === 0) {
      alert('Por favor, adicione pelo menos um produto ao pedido.');
      return;
    }

    if (vendasSemPreco.length > 0) {
      const nomes = vendasSemPreco.map(item =>
        produtos.find(p => p.id === item.produto_id)?.produto || 'Produto sem cadastro'
      ).join(', ');
      alert(`Existem itens de VENDA com preco zerado (${nomes}). Confira o cadastro do produto antes de gerar o orcamento. Somente bonificacoes podem ter preco zero.`);
      return;
    }

    if (!Number.isFinite(valorTotal) || valorTotal < MINIMUM_ORDER_VALUE) {
      alert(`O pedido mínimo é ${formatCurrency(MINIMUM_ORDER_VALUE)}. Complete o valor do pedido para continuar.`);
      return;
    }

    if (!selectedPrazo || !getAvailableTerms(valorTotal).includes(selectedPrazo)) {
      alert('Por favor, selecione uma condição de pagamento.');
      return;
    }

    // O orçamento pode ser compartilhado mesmo com crédito insuficiente,
    // mas somente após aviso explícito. Buscar saldo atualizado antes de gerar.
    if (!ehAntecipado(selectedPrazo)) {
      if (!entidadeCreditoId || creditoCadastroStatus !== 'ready') {
        if (!window.confirm('ATENÇÃO: não foi possível verificar o limite de crédito deste cliente. Deseja gerar o orçamento mesmo sem conferência financeira?')) return;
      } else {
        try {
          const { data, error: consultaError } = await supabase.rpc('saldo_credito_projetado', {
            p_entidade: entidadeCreditoId,
            p_data: format(new Date(), 'yyyy-MM-dd')
          });
          if (consultaError) throw consultaError;
          const atualizado = Array.isArray(data) ? data[0] : data;
          if (!atualizado) throw new Error('Saldo financeiro não retornado');
          const resultado = avaliarLimiteCredito(valorTotal, {
            limite: Number(atualizado.limite),
            disponivel_oficial: Number(atualizado.disponivel_oficial),
            disponivel_estimado: Number(atualizado.disponivel_estimado),
            reservas_total: Number(atualizado.reservas_total)
          }, selectedPrazo);
          if (resultado.situacao === 'insuficiente' &&
            !window.confirm(`CRÉDITO INSUFICIENTE! O pedido ultrapassa o saldo projetado em ${formatCurrency(resultado.excesso)}. Há risco de devolução pelo financeiro. Deseja gerar o orçamento mesmo assim?`)) return;
        } catch (error) {
          console.warn('Falha ao conferir crédito antes do orçamento:', error);
          if (!window.confirm('Não foi possível atualizar o crédito no Supabase. Não considere o pedido aprovado financeiramente. Deseja gerar o orçamento mesmo assim?')) return;
        }
      }
    }

    try {
      setIsGeneratingImage(true);
      
      // 1. Generate PDF
      if (receiptRef.current) {
        // Wait for fonts and styles to be fully rendered in the DOM
        if (document.fonts) {
          try {
            await document.fonts.ready;
          } catch (e) {
            // continue
          }
        }
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        await new Promise(resolve => setTimeout(resolve, 350));
        
        const pdf = new jsPDF({
          orientation: 'portrait',
          unit: 'mm',
          format: 'a4'
        });

        const pages = receiptRef.current?.querySelectorAll('.pdf-page');
        await waitForReportImages(receiptRef.current);
        if (!pages || pages.length === 0) return;

        for (let i = 0; i < pages.length; i++) {
          const page = pages[i] as HTMLElement;
          const canvas = await html2canvas(page, {
            scale: 2,
            useCORS: true,
            allowTaint: true,
            logging: false,
            backgroundColor: '#ffffff',
            windowWidth: 800,
            windowHeight: 1130,
            scrollX: 0,
            scrollY: 0,
            x: 0,
            y: 0,
            width: 800,
            height: 1130
          });
          
          const imgData = canvas.toDataURL('image/jpeg', 0.90);
          
          if (i > 0) pdf.addPage();
          
          // A4 is 210mm x 297mm
          const imgWidth = 210;
          const imgHeight = (canvas.height * imgWidth) / canvas.width;
          
          pdf.addImage(imgData, 'JPEG', 0, 0, imgWidth, Math.min(imgHeight, 297));
        }

        const pdfBlob = pdf.output('blob');
        const safeClientName = (cliente?.cliente || 'CLIENTE').replace(/[^a-zA-Z0-9]/g, '_');
        const fileName = `ORCAMENTO_${safeClientName}.pdf`;
        const file = new File([pdfBlob], fileName, { type: 'application/pdf' });

        // sharing logic
        const shareData = {
          files: [file],
          title: 'ORCAMENTO',
          text: `ORCAMENTO - ${cliente?.cliente}`,
        };

        if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
          try {
            await navigator.share(shareData);
          } catch (shareErr) {
            console.error('Error sharing:', shareErr);
            // Fallback to download if share fails or is cancelled
            if ((shareErr as Error).name !== 'AbortError') {
              pdf.save(fileName);
            }
          }
        } else {
          // Fallback for browsers that don't support file sharing
          pdf.save(fileName);
          if (navigator.share) {
            alert('PDF gerado e baixado! Seu navegador não suportou o compartilhamento direto de arquivos (comum em alguns modelos ou versões antigas). Você pode enviar o arquivo baixado manualmente.');
          }
        }
      }

      if (shouldClear) {
        if (clienteId) {
          suppressDraftPersistence.current = true;
          draftSaver.cancel();
          const removal = await deleteOpenOrder(clienteId);
          if (removal.error && removal.status === 'queued') {
            console.warn('Exclusao de rascunho aguardando sincronizacao:', removal.error);
          }
        }
        alert('Orçamento gerado com sucesso!');
        navigate(`/cliente/${clienteId}`);
      } else {
        alert('Orçamento compartilhado com sucesso!');
      }
    } catch (err) {
      console.error('Erro ao finalizar pedido:', err);
      alert('Erro ao finalizar pedido. Tente novamente.');
    } finally {
      setIsGeneratingImage(false);
    }
  };

  if (loading) return <StockCountSkeleton />;

  return (
    <div className="space-y-6 pb-44 md:pb-48">
      <header className="flex justify-between items-center gap-3 mb-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <p className="text-xs font-medium text-orange-600">Novo pedido</p>
            <h2 className="truncate text-xl font-semibold tracking-tight text-neutral-900">{cliente?.cliente}</h2>
            <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 text-xs text-neutral-500">
              {startedAt && (
                <>
                  <span className="flex items-center gap-1 tabular-nums">
                    Iniciado em: {(() => {
                      try {
                        const d = new Date(startedAt);
                        if (isNaN(d.getTime())) return '';
                        const day = String(d.getDate()).padStart(2, '0');
                        const month = String(d.getMonth() + 1).padStart(2, '0');
                        const year = d.getFullYear();
                        const hours = String(d.getHours()).padStart(2, '0');
                        const minutes = String(d.getMinutes()).padStart(2, '0');
                        return `${day}/${month}/${year} às ${hours}:${minutes}`;
                      } catch (e) {
                        return '';
                      }
                    })()}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button 
            onClick={() => navigate(`/cliente/${clienteId}`)}
            className="flex h-10 items-center gap-2 px-3.5 bg-white text-neutral-700 rounded-lg font-semibold text-sm border border-neutral-300 shadow-sm hover:bg-neutral-50 transition-all active:scale-[0.98]"
          >
            <Home size={17} className="text-neutral-500" />
            <span className="hidden sm:inline">Ficha</span>
          </button>
          <button 
            onClick={() => navigate(`/estoque/${clienteId}`)}
            className="flex h-10 items-center gap-2 px-3.5 bg-white text-neutral-700 rounded-lg font-semibold text-sm border border-neutral-300 shadow-sm hover:bg-neutral-50 transition-all active:scale-[0.98]"
          >
            <Package size={17} className="text-neutral-500" />
            <span className="hidden sm:inline">Contagem</span>
          </button>
          <button onClick={() => navigate(-1)} aria-label="Voltar" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 shadow-sm hover:bg-neutral-50 transition-colors">
            <ArrowLeft size={20} />
          </button>
        </div>
      </header>


<div 
  ref={receiptRef}
  style={{ 
    position: 'fixed', 
    left: '-9999px', 
    top: '0px', 
    width: '800px', 
    color: '#171717', 
    backgroundColor: '#ffffff',
    zIndex: -999,
    pointerEvents: 'none' 
  }}
>
  {(() => {
    // Sort items alphabetically by product name
    const sortedItens = orderQuoteItems(computedItens, produtos);

    const orderDateStr = (() => {
      try {
        const d = startedAt ? new Date(startedAt) : new Date();
        return d.toLocaleDateString('pt-BR');
      } catch (e) {
        return new Date().toLocaleDateString('pt-BR');
      }
    })();

    const orderTimeStr = (() => {
      try {
        const d = startedAt ? new Date(startedAt) : new Date();
        return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      } catch (e) {
        return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      }
    })();

    const chunks = paginateQuoteItems(sortedItens, observacoes);

    return chunks.map((chunk, pageIdx) => (
      <div 
        key={pageIdx}
        className="pdf-page"
        style={{ 
          width: '800px', 
          minHeight: '1130px', 
          height: '1130px', 
          boxSizing: 'border-box', 
          overflow: 'hidden',
          padding: '36px 40px',
          fontFamily: 'Arial, sans-serif', 
          backgroundColor: '#ffffff', 
          color: '#171717',
          display: 'flex',
          flexDirection: 'column',
          position: 'relative'
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #262626', paddingBottom: '14px', marginBottom: '18px' }}>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <h1 style={{ margin: 0, fontSize: '22px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '-0.02em', color: '#171717' }}>Resumo do Orçamento</h1>
            <div style={{ marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>Data: {orderDateStr}</span>
              <span style={{ fontSize: '11px', color: '#d4d4d4' }}>•</span>
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>Hora: {orderTimeStr}</span>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
            <div style={{ height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'flex-end' }}>
              <img 
                src={ADIMAX_LOGO_URL}
                alt="ADIMAX" 
                style={{ height: '32px', width: 'auto', maxHeight: '32px', maxWidth: '140px', objectFit: 'contain', display: 'block' }}
                crossOrigin="anonymous"
                referrerPolicy="no-referrer"
              />
            </div>
            <span style={{ fontSize: '7px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#8c8c8c', marginTop: '2px' }}>Parceiro Oficial</span>
          </div>
        </div>

        {/* Client Info (Only on first page) */}
        {pageIdx === 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '18px' }}>
            <div style={{ padding: '12px 14px', borderRadius: '10px', border: '1px solid #e5e5e5', backgroundColor: '#fcfcfc', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div>
                <span style={{ display: 'block', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#8c8c8c', marginBottom: '3px' }}>Cliente</span>
                <p style={{ margin: 0, fontSize: '13px', fontWeight: 900, lineHeight: '1.3', wordBreak: 'break-word', color: '#171717' }}>{cliente?.cliente || '-'}</p>
              </div>
              {cliente?.cidade && (
                <p style={{ margin: '4px 0 0 0', fontSize: '11px', fontWeight: 600, color: '#525252' }}>{cliente.cidade}</p>
              )}
            </div>
            <div style={{ padding: '12px 14px', borderRadius: '10px', border: '1px solid #e5e5e5', backgroundColor: '#fcfcfc', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
              <div>
                <span style={{ display: 'block', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#8c8c8c', marginBottom: '3px' }}>Vendedor</span>
                <p style={{ margin: 0, fontSize: '13px', fontWeight: 900, lineHeight: '1.3', color: '#171717' }}>MAICON OLIVEIRA</p>
              </div>
              <p style={{ margin: '4px 0 0 0', fontSize: '11px', fontWeight: 600, color: '#525252' }}>Representante Comercial</p>
            </div>
          </div>
        )}

        {/* Items Table */}
        <div style={{ minHeight: 0 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
            <thead>
              <tr style={{ backgroundColor: '#171717', color: '#ffffff' }}>
                <th style={{ width: '46%', padding: '9px 12px', textAlign: 'left', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', borderTopLeftRadius: '6px', color: '#ffffff' }}>Produto</th>
                <th style={{ width: '12%', padding: '9px 8px', textAlign: 'center', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#ffffff' }}>Qtd</th>
                <th style={{ width: '13%', padding: '9px 8px', textAlign: 'right', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#ffffff' }}>Peso</th>
                <th style={{ width: '14%', padding: '9px 8px', textAlign: 'right', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#ffffff' }}>Unitário</th>
                <th style={{ width: '15%', padding: '9px 12px', textAlign: 'right', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', borderTopRightRadius: '6px', color: '#ffffff' }}>Subtotal</th>
              </tr>
            </thead>
            <tbody>
              {chunk.map((item, idx) => {
                const produto = produtos.find(p => p.id === item.produto_id)!;
                const beginsBonus = item.tipo_operacao === 'BONIFICACAO_COMERCIAL' && (idx === 0 || chunk[idx - 1].tipo_operacao !== 'BONIFICACAO_COMERCIAL');
                return (
                  <React.Fragment key={idx}>
                  {beginsBonus && <tr><td colSpan={5} style={{ padding: '36px 12px 8px', borderBottom: '2px solid #e5e5e5', color: '#525252', fontSize: '12px', fontWeight: 900 }}>Bonificações</td></tr>}
                  <tr style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f9fafb', borderBottom: '1px solid #f0f0f0' }}>
                    <td style={{ padding: '7px 12px', fontSize: '11px', fontWeight: 700, lineHeight: '14px', color: '#171717', wordBreak: 'break-word' }}>
                      <div>{produto?.produto}</div>
                      {item.tipo_operacao === 'MERCHANDISING' && (
                        <span style={{ display: 'inline-block', fontSize: '8px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.05em', marginTop: '2px', padding: '1px 5px', borderRadius: '3px', color: '#c2410c', backgroundColor: '#ffedd5' }}>
                          Merchandising
                        </span>
                      )}
                    </td>
                    <td style={{ padding: '7px 8px', textAlign: 'center', fontSize: '11px', fontWeight: 900, color: '#333333' }}>
                      {item.quantidade} {produto?.quant_embalagem > 1 ? 'CX' : 'UN'}
                    </td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', fontSize: '11px', fontWeight: 500, color: '#525252' }}>
                      {formatWeight(item.peso_total || 0)}
                    </td>
                    <td style={{ padding: '7px 8px', textAlign: 'right', fontSize: '11px', fontWeight: 500, color: '#525252' }}>
                      {formatCurrency(item.tipo_operacao === 'BONIFICACAO_COMERCIAL' ? 0 : item.valor_unitario || 0)}
                    </td>
                    <td style={{ padding: '7px 12px', textAlign: 'right', fontSize: '11px', fontWeight: 900, color: '#171717' }}>
                      {formatCurrency(item.tipo_operacao === 'BONIFICACAO_COMERCIAL' ? 0 : item.valor_total || 0)}
                    </td>
                  </tr>
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Summary Section (Only on last page) */}
        {pageIdx === chunks.length - 1 && (
          <div style={{ marginTop: 'auto', paddingTop: '12px', borderTop: '2px solid #e5e5e5' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', alignItems: 'stretch' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ padding: '10px 12px', border: '1px solid #e5e5e5', borderRadius: '10px', backgroundColor: '#fcfcfc' }}>
                  <p style={{ margin: '0 0 6px 0', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#8c8c8c' }}>Condições de Pagamento</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>Condição:</span>
                      <span style={{ fontSize: '11px', fontWeight: 900, color: '#171717' }}>{selectedPrazo || PAGAMENTO_ANTECIPADO}</span>
                    </div>
                    {selectedPrazo && !ehAntecipado(selectedPrazo) && (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>Valor por Boleto:</span>
                          <span style={{ fontSize: '11px', fontWeight: 700, color: '#171717' }}>{formatCurrency(installmentDetails.valorBoleto)}</span>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>1º Vencimento (Estimado):</span>
                          <span style={{ fontSize: '11px', fontWeight: 700, color: '#171717' }}>
                            {installmentDetails.dataVencimento ? format(installmentDetails.dataVencimento, 'dd/MM/yyyy', { locale: ptBR }) : '-'}
                          </span>
                        </div>
                      </>
                    )}
                  </div>
                </div>
                
                {observacoes && (
                  <div style={{ padding: '10px 12px', border: '1px solid #fed7aa', borderRadius: '10px', backgroundColor: '#fffbeb' }}>
                    <p style={{ margin: '0 0 4px 0', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#b45309' }}>Observações Importantes</p>
                    <p style={{ margin: 0, fontSize: '11px', fontWeight: 700, lineHeight: '1.4', whiteSpace: 'pre-wrap', textTransform: 'uppercase', wordBreak: 'break-word', color: '#171717' }}>{observacoes}</p>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '10px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {pesoConquistado > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 12px', borderRadius: '8px', border: '1px solid #e5e5e5', backgroundColor: '#fafafa', opacity: 0.75 }}>
                      <span style={{ fontSize: '8px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#8c8c8c' }}>Peso Acumulado (28 dias)</span>
                      <span style={{ fontSize: '11px', fontWeight: 700, color: '#171717' }}>{formatWeight(pesoConquistado)}</span>
                    </div>
                  )}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', borderRadius: '10px', border: '1px solid #e5e5e5', backgroundColor: '#fafafa' }}>
                    <span style={{ fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#8c8c8c' }}>Peso do Pedido</span>
                    <span style={{ fontSize: '15px', fontWeight: 900, color: '#171717' }}>{formatWeight(pesoTotal)}</span>
                  </div>
                </div>
                
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', borderRadius: '10px', backgroundColor: '#171717', boxShadow: '0 1px 3px rgba(0,0,0,0.1)' }}>
                  <span style={{ fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#a3a3a3' }}>Valor Total do Orçamento</span>
                  <span style={{ fontSize: '20px', fontWeight: 900, color: '#ffffff' }}>{formatCurrency(valorTotal)}</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <div style={{ marginTop: pageIdx === chunks.length - 1 ? '12px' : 'auto', paddingTop: '10px', borderTop: '1px solid #f0f0f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '9px', fontWeight: 700, color: '#737373' }}>
          <p style={{ margin: 0, letterSpacing: '0.08em', textTransform: 'uppercase' }}>MAICON OLIVEIRA REPRESENTAÇÕES</p>
          <p style={{ margin: 0, fontStyle: 'italic' }}>Documento sem validade fiscal</p>
          <p style={{ margin: 0 }}>Página {pageIdx + 1} de {chunks.length}</p>
        </div>
      </div>
    ));
  })()}
</div>

      {/* Order Details */}
      {false && (
      <div ref={orderDetailsRef} className="bg-white p-4 rounded-lg border border-neutral-200 shadow-sm space-y-4 scroll-mt-4">
        <div className="flex items-center justify-between gap-3 border-b border-neutral-100 pb-3">
          <div className="flex items-center gap-2">
            <FileText className="text-orange-600" size={18} />
            <div>
              <h3 className="font-black text-neutral-900 leading-tight">Dados do pedido</h3>
              <p className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider">Pagamento e observações</p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-[10px] font-black text-neutral-500 uppercase tracking-wider">Observações</label>
            <textarea 
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              placeholder="Digite aqui observações importantes..."
              className="w-full p-3 bg-neutral-50 border border-neutral-200 rounded-lg text-sm font-medium text-neutral-800 outline-none focus:ring-2 focus:ring-orange-500 transition-all resize-none h-24"
            />
          </div>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-[10px] font-black text-neutral-500 uppercase tracking-wider">Pagamento</label>
              <p className="text-xs text-neutral-500">Pedido mínimo: {formatCurrency(MINIMUM_ORDER_VALUE)} · Boleto mínimo: {formatCurrency(MINIMUM_INSTALLMENT_VALUE)}</p>
              {valorTotal < MINIMUM_ORDER_VALUE && <p role="status" className="text-xs font-bold text-orange-700">Faltam {formatCurrency(MINIMUM_ORDER_VALUE - valorTotal)} para atingir o pedido mínimo.</p>}
              <div className="relative">
                <select
                  value={selectedPrazo}
                  onChange={(e) => setSelectedPrazo(e.target.value)}
                  className="w-full pl-3 pr-10 py-3 bg-neutral-50 border border-neutral-200 rounded-lg font-bold text-neutral-800 outline-none focus:ring-2 focus:ring-orange-500 appearance-none transition-all text-sm"
                >
                  <option value="" disabled>Selecione...</option>
                  {availableTerms.map((prazo) => (
                    <option key={prazo} value={prazo}>
                      {prazo}
                    </option>
                  ))}
                </select>
                <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                  <ChevronDown size={16} />
                </div>
              </div>
            </div>

            {selectedPrazo && !ehAntecipado(selectedPrazo) && (
              <motion.div 
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                className="grid grid-cols-2 gap-3 p-3 bg-orange-50 border border-orange-100 rounded-lg"
              >
                <div>
                  <p className="text-[10px] font-black text-orange-600 uppercase tracking-wider">Valor Boleto</p>
                  <p className="text-sm font-black text-neutral-900">{formatCurrency(installmentDetails.valorBoleto)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-black text-orange-600 uppercase tracking-wider">1º Venc. Est.</p>
                  <p className="text-sm font-black text-neutral-900">
                    {installmentDetails.dataVencimento ? format(installmentDetails.dataVencimento, 'dd/MM/yyyy', { locale: ptBR }) : '-'}
                  </p>
                </div>
              </motion.div>
            )}
          </div>
        </div>
      </div>

      )}

      {/* Items List */}
      {vendasSemPreco.length > 0 && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs font-bold text-red-800">
          Atenção: há produtos de VENDA com preço zerado. Confira o cadastro antes de gerar o orçamento.
          Apenas as unidades de bonificação de campanha devem ficar zeradas.
        </div>
      )}
      <div className="space-y-3">
        <div className="flex items-baseline justify-between px-1 pt-2">
          <h3 className="text-base font-semibold text-neutral-900">Itens do orçamento</h3>
          <span className="text-xs font-medium text-neutral-500">{itens.filter(item => !item.tipo_operacao || item.tipo_operacao === 'VENDA').length} item(ns)</span>
        </div>

        {itens.filter(item => !item.tipo_operacao || item.tipo_operacao === 'VENDA').length === 0 ? (
          <div className="bg-white px-6 py-10 rounded-xl border border-dashed border-neutral-300 text-center text-sm text-neutral-500">
            Nenhum produto no orçamento ainda. Use "Adicionar produto" para começar.
          </div>
        ) : (
          <div className="space-y-3">
            {computedItens
              .filter(item => !item.tipo_operacao || item.tipo_operacao === 'VENDA')
              .map((item, index) => {
                const produto = produtos.find(p => p.id === item.produto_id);
                if (!produto) return null;
                
                const opType = item.tipo_operacao || 'VENDA';

                return (
                  <div key={`${item.produto_id}_${opType}`} className="bg-white p-4 rounded-xl border border-neutral-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3 transition-all">
                    <div className="flex-1">
                      <h4 className="font-semibold text-neutral-900">{produto.produto}</h4>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1 text-xs text-neutral-500 tabular-nums">
                        <span>{(produto.peso_embalagem / (produto.quant_embalagem || 1)).toFixed(2)}kg / un</span>
                        <span className="text-neutral-300">|</span>
                        <span>Total: {formatWeight(item.peso_total || 0)}</span>
                        <span className="text-neutral-300">|</span>
                        <span>{formatCurrency(item.valor_unitario || 0)} / un</span>
                      </div>
                      <p className="text-neutral-900 text-base font-semibold tabular-nums mt-1.5">{formatCurrency(item.valor_total || 0)}</p>
                    </div>
                    <div className="flex items-center gap-2 self-end md:self-auto">
                      <button 
                        onClick={() => updateItem(item.produto_id!, 0, opType)}
                        className="w-9 h-9 flex items-center justify-center rounded-lg text-neutral-400 hover:bg-red-50 hover:text-red-600 transition-colors"
                        title="Remover item"
                      >
                        <Trash2 size={16} />
                      </button>
                      <div className="flex items-center gap-3 bg-neutral-50 p-1 rounded-lg border border-neutral-100">
                        <button 
                          onClick={() => updateItem(item.produto_id!, (item.quantidade || 0) - 1, opType)}
                          className="w-8 h-8 flex items-center justify-center bg-white rounded-lg shadow-sm text-neutral-600"
                        >
                          <Minus size={16} />
                        </button>
                        <input 
                          type="number" 
                          inputMode="numeric"
                          pattern="[0-9]*"
                          className="w-10 text-center font-bold text-neutral-900 bg-transparent outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          value={item.quantidade || ''}
                          onChange={(e) => updateItem(item.produto_id!, parseInt(e.target.value) || 0, opType)}
                        />
                        <button 
                          onClick={() => updateItem(item.produto_id!, (item.quantidade || 0) + 1, opType)}
                          className="w-8 h-8 flex items-center justify-center bg-orange-600 rounded-lg shadow-sm text-white"
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
          </div>
        )}

        {showCampaigns && (
          <section className="space-y-2 rounded-lg border border-orange-200 bg-orange-50 p-3" aria-label="Oportunidades de campanha">
            <h4 className="text-sm font-black text-orange-900">Campanhas disponíveis</h4>
            {oportunidadesCampanha.length === 0 && <p className="text-xs text-orange-800">Nenhuma campanha ativa no momento.</p>}
            {oportunidadesCampanha.map(o => (
              <button
                key={o.regra.id}
                type="button"
                onClick={() => setSelectedCampaignRuleId(o.regra.id)}
                className={cn(
                  "w-full rounded-lg border p-3 text-left transition-colors flex items-center justify-between gap-3",
                  o.elegivel && regrasAprovadas.includes(o.regra.id)
                    ? "border-green-400 bg-green-50 hover:border-green-500"
                    : "border-orange-100 bg-white hover:border-orange-400"
                )}
              >
                {o.elegivel && (regrasAprovadas.includes(o.regra.id)
                  ? <CheckCircle2 size={26} className="shrink-0 text-green-600" aria-hidden="true" />
                  : <CircleDashed size={26} className="shrink-0 text-amber-500" aria-hidden="true" />)}
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-neutral-900">{o.campanha.titulo}</p>
                  <p className="text-xs text-neutral-600">{o.regra.tipo === 'bonificacao' ? 'Bonificação' : 'Preço promocional em reais'} · {o.quantidade}/{o.regra.minimo} {o.regra.unidade === 'kg' ? 'kg' : o.regra.unidade === 'unidades' ? 'unidades' : 'embalagens'}</p>
                  <p className={cn("text-xs font-bold", o.elegivel ? "text-green-700" : "text-orange-700")}>{o.elegivel ? 'Condição atingida' : `Faltam ${o.falta} para atingir a condição`}</p>
                  {o.elegivel && (regrasAprovadas.includes(o.regra.id)
                    ? <p className="text-xs font-black text-green-700">✓ Benefício concedido no pedido</p>
                    : <p className="text-xs font-black text-amber-700">Benefício ainda não concedido — toque para aplicar</p>)}
                </div>
                <ChevronDown size={17} className="-rotate-90 shrink-0 text-orange-600" />
              </button>
            ))}
          </section>
        )}
        {selectedCampaignRuleId && (() => {
          const oportunidade = oportunidadesCampanha.find(o => o.regra.id === selectedCampaignRuleId);
          if (!oportunidade) return null;
          const { regra, campanha } = oportunidade;
          const participantes = produtos.filter(p => (regra.produto_ids || []).includes(p.id) || (!!regra.familia && p.familia === regra.familia));
          const bonificado = produtos.find(p => p.id === oportunidade.bonusProdutoId);
          const aprovada = regrasAprovadas.includes(regra.id);
          return createPortal(
            <div className="fixed inset-0 z-[150] flex items-center justify-center bg-black/70 p-3" role="presentation" onClick={() => setSelectedCampaignRuleId(null)}>
              <div role="dialog" aria-modal="true" aria-label={campanha.titulo} className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[90dvh] overflow-y-auto p-4 space-y-4" onClick={e => e.stopPropagation()}>
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[10px] font-black uppercase tracking-wide text-orange-600">Detalhes da campanha</p>
                    <h3 className="text-lg font-black text-neutral-900">{campanha.titulo}</h3>
                    <p className="text-xs text-neutral-500">Válida de {campanha.inicio.split('-').reverse().join('/')}{campanha.fim ? ` até ${campanha.fim.split('-').reverse().join('/')}` : ''}</p>
                  </div>
                  <button type="button" aria-label="Fechar campanha" onClick={() => setSelectedCampaignRuleId(null)} className="rounded-lg p-2 bg-neutral-100"><X size={20}/></button>
                </div>
                {campanha.descricao && regra.tipo === 'bonificacao' && <p className="text-sm text-neutral-700">{campanha.descricao}</p>}
                <div className="rounded-lg bg-orange-50 border border-orange-200 p-3 space-y-2">
                  <p className="text-xs font-black uppercase text-orange-800">Condição comercial</p>
                  <p className="font-bold text-neutral-900">Compre {regra.minimo} {regra.unidade === 'kg' ? 'kg' : regra.unidade === 'unidades' ? 'unidades' : 'embalagens'} dos produtos participantes</p>
                  {regra.tipo === 'bonificacao' ? (
                    <p className="text-sm">Ganhe <strong>{regra.bonus_quantidade} × {bonificado?.produto || 'Produto bonificado não encontrado'}</strong>{regra.repetivel ? ' a cada meta atingida' : ''}.</p>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-sm font-bold text-orange-900">Valores promocionais por embalagem (R$)</p>
                      {participantes.map(p => {
                        const precoTabelaUnitario = calcularPrecoComDesconto(p.custo_und, getValorUnitario(p, currentFaixa) || 0);
                        const qtdEmbalagem = Number(p.quant_embalagem) > 0 ? Number(p.quant_embalagem) : 1;
                        const precoTabela = precoTabelaUnitario * qtdEmbalagem;
                        const precoOferta = calcularPrecoDeCampanha(p, precoTabelaUnitario, [{ ...oportunidade, elegivel: true }]).valorEmbalagem;
                        return <div key={p.id} className="bg-white border border-orange-100 rounded-lg p-2 text-xs">
                          <p className="font-bold">{p.produto}</p>
                          <p>Tabela: {formatCurrency(precoTabela)} · Campanha: <strong>{formatCurrency(precoOferta)}</strong></p>
                          <p className="text-green-700 font-bold">Economia: {formatCurrency(Math.max(0, precoTabela - precoOferta))} por embalagem</p>
                        </div>;
                      })}
                    </div>
                  )}
                </div>
                <div>
                  <p className="text-xs font-black uppercase text-neutral-600 mb-2">Produtos participantes ({participantes.length})</p>
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {participantes.map(p => <div key={p.id} className="text-sm rounded-md bg-neutral-50 border border-neutral-100 px-3 py-2">{p.produto}</div>)}
                    {participantes.length === 0 && <p className="text-sm text-red-700">Nenhum produto correspondente encontrado no catálogo.</p>}
                  </div>
                </div>
                <div className="rounded-lg border border-neutral-200 p-3 space-y-1">
                  <p className="text-xs font-black uppercase text-neutral-500">Progresso neste pedido</p>
                  <p className="font-bold">{oportunidade.quantidade} de {regra.minimo} {regra.unidade === 'kg' ? 'kg' : regra.unidade === 'unidades' ? 'unidades' : 'embalagens'}</p>
                  <p className={cn("text-sm font-bold", oportunidade.elegivel ? "text-green-700" : "text-orange-700")}>{oportunidade.elegivel ? (regra.tipo === 'bonificacao' ? `${oportunidade.bonusQuantidade} unidade(s) de bonificação disponível(is)` : 'Desconto disponível') : `Faltam ${oportunidade.falta} para atingir a condição`}</p>
                </div>
                {oportunidade.elegivel && (
                  <div role="status" className={cn(
                    "flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-black",
                    aprovada ? "bg-green-50 text-green-800 border border-green-300" : "bg-amber-50 text-amber-800 border border-amber-300"
                  )}>
                    {aprovada ? <CheckCircle2 size={20} className="text-green-600" /> : <CircleDashed size={20} className="text-amber-500" />}
                    {aprovada ? 'Benefício concedido neste pedido' : 'Benefício ainda não concedido'}
                  </div>
                )}
                <button
                  type="button"
                  disabled={!oportunidade.elegivel}
                  onClick={() => setRegrasAprovadas(prev => prev.includes(regra.id) ? prev.filter(id => id !== regra.id) : [...prev, regra.id])}
                  className="w-full rounded-lg bg-orange-600 text-white px-4 py-3 font-bold disabled:opacity-40"
                >{aprovada ? 'Retirar benefício do pedido' : 'Aplicar benefício ao pedido'}</button>
              </div>
            </div>, document.body
          );
        })()}
        <button 
          onClick={() => {
            setProductSelectorType('VENDA');
            setConsultaFaixa(currentFaixa);
            setShowProductSelector(true);
          }}
          className="w-full h-12 bg-white rounded-xl border border-orange-300 text-orange-700 font-semibold flex items-center justify-center gap-2 shadow-sm hover:bg-orange-50 transition-all active:scale-[0.99] mt-4"
        >
          <Plus size={20} /> Adicionar produto
        </button>

        <AnimatePresence>
          {showOrderDetails && (
            <motion.div
              ref={orderDetailsRef}
              initial={{ opacity: 0, y: -8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="bg-white p-4 rounded-lg border border-neutral-200 shadow-sm space-y-4 scroll-mt-4"
            >
              <div className="flex items-center justify-between gap-3 border-b border-neutral-100 pb-3">
                <div className="flex items-center gap-2">
                  <FileText className="text-orange-600" size={18} />
                  <div>
                    <h3 className="font-black text-neutral-900 leading-tight">Dados do pedido</h3>
                    <p className="text-[11px] font-bold text-neutral-400 uppercase tracking-wider">Pagamento e observações</p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black text-neutral-500 uppercase tracking-wider">Observações</label>
                  <textarea
                    value={observacoes}
                    onChange={(e) => setObservacoes(e.target.value)}
                    placeholder="Digite aqui observações importantes..."
                    className="w-full p-3 bg-neutral-50 border border-neutral-200 rounded-lg text-sm font-medium text-neutral-800 outline-none focus:ring-2 focus:ring-orange-500 transition-all resize-none h-24"
                  />
                </div>

                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black text-neutral-500 uppercase tracking-wider">Pagamento</label>
                    <p className="text-xs text-neutral-500">Pedido mínimo: {formatCurrency(MINIMUM_ORDER_VALUE)} · Boleto mínimo: {formatCurrency(MINIMUM_INSTALLMENT_VALUE)}</p>
                    {valorTotal < MINIMUM_ORDER_VALUE && <p role="status" className="text-xs font-bold text-orange-700">Faltam {formatCurrency(MINIMUM_ORDER_VALUE - valorTotal)} para atingir o pedido mínimo.</p>}
                    <div className="relative">
                      <select
                        value={selectedPrazo}
                        onChange={(e) => setSelectedPrazo(e.target.value)}
                        className="w-full pl-3 pr-10 py-3 bg-neutral-50 border border-neutral-200 rounded-lg font-bold text-neutral-800 outline-none focus:ring-2 focus:ring-orange-500 appearance-none transition-all text-sm"
                      >
                        <option value="" disabled>Selecione...</option>
                        {availableTerms.map((prazo) => (
                          <option key={prazo} value={prazo}>
                            {prazo}
                          </option>
                        ))}
                      </select>
                      <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                        <ChevronDown size={16} />
                      </div>
                    </div>
                  </div>

                  {selectedPrazo && !ehAntecipado(selectedPrazo) && (
                    <motion.div
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="grid grid-cols-2 gap-3 p-3 bg-orange-50 border border-orange-100 rounded-lg"
                    >
                      <div>
                        <p className="text-[10px] font-black text-orange-600 uppercase tracking-wider">Valor Boleto</p>
                        <p className="text-sm font-black text-neutral-900">{formatCurrency(installmentDetails.valorBoleto)}</p>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] font-black text-orange-600 uppercase tracking-wider">1º Venc. Est.</p>
                        <p className="text-sm font-black text-neutral-900">
                          {installmentDetails.dataVencimento ? format(installmentDetails.dataVencimento, 'dd/MM/yyyy', { locale: ptBR }) : '-'}
                        </p>
                      </div>
                    </motion.div>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Verba Flex Card Section */}
        {showFlexCard && (
          <div className="bg-neutral-50 p-4 rounded-lg border border-neutral-200 shadow-xs space-y-3 mt-4">
            <div className="flex justify-between items-center pb-2 border-b border-neutral-200">
              <div className="flex items-center gap-2">
                <Coins size={18} className="text-orange-600" />
                <span className="text-xs font-black uppercase text-neutral-800 tracking-wider">Verba Flex Comercial</span>
              </div>
              <span className="text-[10px] bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full font-bold">Painel de Controle</span>
            </div>
            
            <div className="grid grid-cols-2 gap-3 text-xs font-bold text-neutral-600">
              <div className="p-2.5 bg-white border border-neutral-200/50 rounded-lg">
                <p className="text-[10px] text-neutral-400 uppercase tracking-widest font-black">Saldo Acumulado</p>
                <p className="text-sm font-extrabold text-neutral-900 mt-0.5">{formatCurrency(cliente?.flex_saldo || 0)}</p>
              </div>
              <div className="p-2.5 bg-white border border-neutral-200/50 rounded-lg">
                <p className="text-[10px] text-neutral-400 uppercase tracking-widest font-black">Gerado no Faturamento</p>
                <p className="text-sm font-extrabold text-green-600 mt-0.5">+{formatCurrency(verbaGeradaEstimada)} ({formatFlexRate(flexRateAtual)})</p>
              </div>
            </div>

            {/* Discount consumption from orders removed from Flex rules */}

            {/* Inserir Item Bonificado inside this Card */}
            <div className="pt-2 border-t border-neutral-200 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-black uppercase text-neutral-500 tracking-wider flex items-center gap-1">
                  <Coins size={12} className="text-orange-500" />
                  Itens Bonificados (Flex e Campanhas)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setProductSelectorType('BONIFICACAO_COMERCIAL');
                    setConsultaFaixa(currentFaixa);
                    setShowProductSelector(true);
                  }}
                  className="px-2.5 py-1 bg-orange-600 text-white rounded-lg text-xs font-bold hover:bg-orange-700 transition-all flex items-center gap-1 shadow-sm active:scale-95"
                >
                  <Plus size={12} />
                  <span>Inserir Item Bonificado</span>
                </button>
              </div>

              {computedItens.filter(item => (item.tipo_operacao || 'VENDA') === 'BONIFICACAO_COMERCIAL').length === 0 ? (
                <p className="text-[11px] text-neutral-400 italic bg-white p-3 rounded-lg border border-neutral-100/50 text-center">
                  Nenhum item bonificado adicionado ainda.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {computedItens
                    .filter(item => (item.tipo_operacao || 'VENDA') === 'BONIFICACAO_COMERCIAL')
                    .map(item => {
                      const produto = produtos.find(p => p.id === item.produto_id);
                      if (!produto) return null;
                      return (
                        <div key={item.produto_id + ('campanha_regra_id' in item ? String(item.campanha_regra_id) : '')} className="flex items-center justify-between p-2.5 bg-white border border-neutral-200/50 rounded-lg">
                          <div className="flex-1 min-w-0 pr-2">
                            <p className="text-[11px] font-bold text-neutral-800 truncate">{produto.produto}</p>
                            <p className="text-[10px] text-neutral-400 font-medium">
                              {item.quantidade} x R$ {(item.valor_unitario || 0).toFixed(2)} | Peso: {formatWeight(item.peso_total || 0)}
                               {'campanha_regra_id' in item && <span className="ml-2 font-bold text-green-700">Campanha — sem Flex</span>}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={'campanha_regra_id' in item}
                              onClick={() => updateItem(item.produto_id!, (item.quantidade || 0) - 1, 'BONIFICACAO_COMERCIAL')}
                              className="w-5 h-5 flex items-center justify-center bg-neutral-100 rounded text-neutral-600 hover:bg-neutral-200"
                            >
                              <Minus size={11} />
                            </button>
                            <span className="text-xs font-black min-w-[14px] text-center">{item.quantidade}</span>
                            <button
                              type="button"
                              disabled={'campanha_regra_id' in item}
                              onClick={() => updateItem(item.produto_id!, (item.quantidade || 0) + 1, 'BONIFICACAO_COMERCIAL')}
                              className="w-5 h-5 flex items-center justify-center bg-orange-600 rounded text-white hover:bg-orange-700"
                            >
                              <Plus size={11} />
                            </button>
                            <button
                              type="button"
                              disabled={'campanha_regra_id' in item}
                              onClick={() => updateItem(item.produto_id!, 0, 'BONIFICACAO_COMERCIAL')}
                              className="w-5 h-5 flex items-center justify-center bg-red-50 text-red-650 rounded hover:bg-red-100 ml-1"
                              title="Remover bonificação"
                            >
                              <Trash2 size={11} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>

            {/* Consumption summaries */}
            <div className="space-y-1.5 text-[11px] font-bold text-neutral-500 border-t border-dashed border-neutral-200 pt-2.5">
              <div className="flex justify-between">
                <span>Total Consumido por Bonificações:</span>
                <span className="text-orange-600 font-extrabold">{formatCurrency(totalBonificacoes)}</span>
              </div>
              <div className="flex justify-between">
                <span>Total Consumido por Merchandising:</span>
                <span className="text-purple-600 font-extrabold">{formatCurrency(totalMerchandising)}</span>
              </div>
              <div className="flex justify-between border-t border-neutral-100 pt-1 text-xs font-extrabold text-neutral-900">
                <span>Projeção de Saldo Pós-Faturamento:</span>
                <span className={cn(
                  (cliente?.flex_saldo || 0) + verbaGeradaEstimada - totalBonificacoes - totalMerchandising >= 0 
                    ? "text-emerald-600" 
                    : "text-rose-600 animate-pulse"
                )}>
                  {formatCurrency(Number(((cliente?.flex_saldo || 0) + verbaGeradaEstimada - totalBonificacoes - totalMerchandising).toFixed(2)))}
                </span>
              </div>
            </div>

          </div>
        )}

        <div ref={itemsEndRef} className="h-20" />
      </div>

      {/* Bottom Section (Fixed) */}
      {createPortal(<div
        ref={orderFooterRef}
        className="fixed bottom-0 left-0 md:left-[calc(5rem+env(safe-area-inset-left,0px))] min-[90rem]:left-[calc(15rem+env(safe-area-inset-left,0px))] right-0 z-50 bg-white/95 backdrop-blur-md border-t border-neutral-200 shadow-[0_-4px_12px_rgba(16,24,40,0.06)] p-2 pb-[calc(8px+env(safe-area-inset-bottom))] md:p-3 md:pb-[calc(12px+env(safe-area-inset-bottom))]"
      >
        {itens.length > 15 && (
          <button
            type="button"
            aria-label={scrollDir === 'down' ? 'Ir para o fim do pedido' : 'Voltar ao topo do pedido'}
            onClick={() => scrollAppTo({
              top: scrollDir === 'down' ? getAppScroller().scrollHeight : 0,
              behavior: 'smooth'
            })}
            className="absolute right-3 bottom-full mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-neutral-900 text-white shadow-lg ring-1 ring-black/10 active:scale-95 transition-transform"
          >
            {scrollDir === 'down' ? <ArrowDown size={22} /> : <ArrowUp size={22} />}
          </button>
        )}
        <div className="max-w-4xl mx-auto space-y-2">
          {creditoCadastroStatus === 'ready' && entidadesCredito.length > 1 && (
            <label className="flex items-center gap-2 rounded-lg border border-neutral-200 bg-neutral-50 px-2 py-1.5">
              <span className="shrink-0 text-[10px] font-bold uppercase text-neutral-600">Faturamento</span>
              <select
                aria-label="Razão social para verificação de crédito"
                value={entidadeCreditoId}
                onChange={e => setEntidadeCreditoId(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-neutral-200 bg-white px-2 text-xs font-semibold text-neutral-800"
              >
                <option value="">Selecione a razão social</option>
                {entidadesCredito.map(entidade => (
                  <option key={entidade.id} value={entidade.id}>{entidade.razao_social}</option>
                ))}
              </select>
            </label>
          )}
          {avaliacaoCredito?.situacao === 'insuficiente' && (
            <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-900">
              <span className="flex min-w-0 items-center gap-1"><AlertTriangle size={14} className="shrink-0" /> Crédito insuficiente</span>
              <span className="shrink-0 tabular-nums">Excedente: {formatCurrency(avaliacaoCredito.excesso)}</span>
            </div>
          )}
          {avisoCreditoPendente && (
            <div role="status" className="rounded-md border border-amber-200 bg-amber-50 px-3 py-1 text-[11px] font-semibold text-amber-900">
              {creditoCadastroStatus === 'error' || creditoSaldoStatus === 'error'
                ? 'Limite indisponível: confira a conexão antes de enviar.'
                : entidadesCredito.length > 1 && !entidadeCreditoId
                  ? 'Selecione o cadastro de faturamento para conferir o limite.'
                  : 'Cliente sem limite financeiro cadastrado.'}
            </div>
          )}
          <div className={cn(
            "grid grid-cols-5 items-center gap-0 rounded-xl px-1.5 py-2.5 text-white transition-colors sm:px-2",
            avaliacaoCredito?.situacao === 'insuficiente' ? "bg-red-700" : "bg-neutral-900"
          )}>
            <div className="min-w-0 px-0.5 text-center">
              <p className="text-[10px] font-medium leading-tight text-white/60 sm:text-[11px]">Peso<span className="hidden sm:inline"> (kg)</span></p>
              <p className="mt-0.5 truncate text-xs font-semibold tabular-nums leading-tight min-[375px]:text-[13px] sm:text-base">{formatNumeroRodape(pesoTotal)}</p>
            </div>
            <div className="min-w-0 border-l border-white/20 px-0.5 text-center">
              {acordoAplicado && acordoTabela ? (
                <p className="truncate text-[10px] font-semibold leading-tight text-amber-300 sm:text-[11px]" title={acordoTabela.titulo}>
                  Acordo{acordoTabela.limite ? ` ${Math.min(acordoTabela.usados + 1, acordoTabela.limite)}/${acordoTabela.limite}` : ''}
                </p>
              ) : (
                <p className="text-[10px] font-medium leading-tight text-white/60 sm:text-[11px]">Faixa<span className="hidden sm:inline"> (kg)</span></p>
              )}
              <p className="mt-0.5 truncate text-xs font-semibold tabular-nums leading-tight min-[375px]:text-[13px] sm:text-base">{currentFaixa.replace(/\s*kg$/i, '')}</p>
            </div>
            <div className="min-w-0 border-l border-white/20 px-0.5 text-center">
              <p className="text-[10px] font-medium leading-tight text-white/60 sm:text-[11px]">Recompra<span className="hidden sm:inline"> (kg)</span></p>
              <p className="mt-0.5 truncate text-xs font-semibold tabular-nums leading-tight min-[375px]:text-[13px] sm:text-base">{pesoConquistado > 0 ? formatNumeroRodape(pesoConquistado) : '—'}</p>
            </div>
            <div className="min-w-0 border-l border-white/20 px-0.5 text-center" title="Crédito disponível projetado para o cadastro financeiro selecionado">
              <p className="text-[10px] font-medium leading-tight text-white/60 sm:text-[11px]">Limite<span className="hidden sm:inline"> (R$)</span></p>
              <p className="mt-0.5 truncate text-xs font-semibold tabular-nums leading-tight min-[375px]:text-[13px] sm:text-base">
                {creditoCadastroStatus === 'loading' || (entidadeCreditoId && creditoSaldoStatus === 'loading')
                  ? '…'
                  : avaliacaoCredito ? formatNumeroRodape(avaliacaoCredito.disponivelProjetado) : '—'}
              </p>
            </div>
            <div className="min-w-0 border-l border-white/20 px-0.5 text-center">
              <p className="text-[10px] font-medium leading-tight text-white/60 sm:text-[11px]">Total<span className="hidden sm:inline"> (R$)</span></p>
              <p className="mt-0.5 truncate text-xs font-semibold tabular-nums leading-tight text-orange-300 min-[375px]:text-[13px] sm:text-base">{formatNumeroRodape(valorTotal)}</p>
            </div>
          </div>

          <div className="flex gap-2">
            {showClearConfirm ? (
              <div className="flex-1 bg-white p-1 rounded-lg border-2 border-red-200 shadow-lg flex gap-2 items-center">
                <p className="text-[10px] font-bold text-neutral-800 flex-1 px-1">Limpar?</p>
                <button 
                  onClick={() => setShowClearConfirm(false)}
                  className="px-3 py-2 bg-neutral-100 text-neutral-600 rounded-lg font-bold text-[10px]"
                >
                  Não
                </button>
                <button 
                  onClick={handleClearOrder}
                  className="px-3 py-2 bg-red-600 text-white rounded-lg font-bold text-[10px]"
                >
                  Sim
                </button>
              </div>
            ) : (
              <>
                <button 
                  onClick={() => {
                    setShowOrderDetails((current) => {
                      const next = !current;
                      if (!current) {
                        window.setTimeout(() => {
                          orderDetailsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 80);
                      }
                      return next;
                    });
                  }}
                  className={cn(
                    "flex-1 h-10 rounded-lg font-semibold flex items-center justify-center gap-1.5 transition-all text-xs",
                    showOrderDetails
                      ? "bg-neutral-900 text-white"
                      : "bg-white border border-neutral-300 text-neutral-700 shadow-sm hover:bg-neutral-50"
                  )}
                >
                  <FileText size={15} /> Dados
                </button>
                <button 
                  onClick={() => setShowFlexCard(!showFlexCard)}
                  className={cn(
                    "px-3 h-10 rounded-lg font-semibold flex items-center justify-center gap-1.5 transition-all text-xs",
                    showFlexCard 
                      ? "bg-neutral-900 text-white" 
                      : "bg-white border border-neutral-300 text-neutral-700 shadow-sm hover:bg-neutral-50"
                  )}
                  title="Verba Flex"
                >
                  <Coins size={15} className={showFlexCard ? "animate-pulse" : ""} />
                  <span>FX</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowCampaigns(current => !current)}
                  aria-expanded={showCampaigns}
                  aria-label={`Campanhas: ${campanhasAtingidas} atingidas de ${new Set(oportunidadesCampanha.map(o => o.campanha.id)).size} disponíveis`}
                  className={cn(
                    "px-3 h-10 rounded-lg font-semibold flex items-center justify-center gap-1.5 transition-all text-xs",
                    showCampaigns
                      ? "bg-neutral-900 text-white"
                      : campanhasAtingidas > 0
                        ? "bg-emerald-50 border border-emerald-300 text-emerald-800 shadow-sm hover:bg-emerald-100"
                        : "bg-white border border-neutral-300 text-neutral-700 shadow-sm hover:bg-neutral-50"
                  )}
                  title="Campanhas disponíveis"
                >
                  <span>Campanhas</span>
                  {campanhasAtingidas > 0 && <span aria-label={`${campanhasAtingidas} campanhas atingidas`} className="rounded-full bg-emerald-600 text-white px-1.5 py-0.5 text-[11px] font-semibold min-w-5 text-center">{campanhasAtingidas}</span>}
                </button>
                <button 
                  onClick={() => setShowClearConfirm(true)}
                  className="flex-1 h-10 bg-transparent text-neutral-600 rounded-lg font-semibold flex items-center justify-center gap-1.5 hover:bg-red-50 hover:text-red-700 transition-all text-xs"
                >
                  <Trash2 size={15} /> Limpar
                </button>
                <button 
                  onClick={() => setShowPreview(true)}
                  className="flex-1 h-10 bg-orange-600 border border-orange-600 text-white rounded-lg font-semibold flex items-center justify-center gap-1.5 shadow-sm hover:bg-orange-700 transition-all text-xs"
                >
                  <Eye size={15} /> Ver<span className="hidden sm:inline"> orçamento</span>
                </button>
              </>
            )}

          </div>
        </div>
      </div>, document.body)}

      {/* PDF Preview Modal */}
      <AnimatePresence>
        {showPreview && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 z-[100] flex items-center justify-center p-4 backdrop-blur-sm"
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-neutral-100 w-full max-w-4xl h-[90vh] rounded-lg overflow-hidden flex flex-col shadow-2xl"
            >
              <div className="bg-white p-4 border-b border-neutral-200 flex justify-between items-center">
                <div className="flex items-center gap-3">
                  <div className="p-2 bg-orange-100 text-orange-600 rounded-lg">
                    <FileText size={20} />
                  </div>
                  <div>
                    <h3 className="font-bold text-neutral-900">Visualização do Orçamento</h3>
                    <p className="text-[10px] text-neutral-500 font-bold uppercase tracking-wider">Confira os dados antes de compartilhar</p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button 
                    onClick={() => handleSave(false)}
                    disabled={isGeneratingImage}
                    className="px-4 py-2 bg-orange-600 text-white rounded-lg font-bold text-sm flex items-center gap-2 hover:bg-orange-700 transition-all disabled:opacity-50"
                  >
                    {isGeneratingImage ? (
                      <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    ) : (
                      <Share2 size={18} />
                    )}
                    <span>{isGeneratingImage ? 'Gerando...' : 'Compartilhar'}</span>
                  </button>
                  <button 
                    onClick={() => setShowPreview(false)} 
                    className="p-2 text-neutral-400 hover:bg-neutral-100 rounded-full transition-colors"
                  >
                    <X size={24} />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 md:p-8 space-y-8 bg-neutral-200/50">
                <div className="max-w-[800px] mx-auto shadow-2xl">
                  {(() => {
                    const sortedItens = orderQuoteItems(computedItens, produtos);

                    const orderDateStr = (() => {
                      try {
                        const d = startedAt ? new Date(startedAt) : new Date();
                        return d.toLocaleDateString('pt-BR');
                      } catch (e) {
                        return new Date().toLocaleDateString('pt-BR');
                      }
                    })();

                    const orderTimeStr = (() => {
                      try {
                        const d = startedAt ? new Date(startedAt) : new Date();
                        return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
                      } catch (e) {
                        return new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
                      }
                    })();

                    const chunks = paginateQuoteItems(sortedItens, observacoes);

                    return chunks.map((chunk, pageIdx) => (
                      <div 
                        key={pageIdx}
                        className="w-full aspect-[1/1.414] bg-white p-[5%] flex flex-col font-sans text-[#171717] mb-8 last:mb-0 rounded-sm"
                        style={{ fontFamily: 'Arial, sans-serif' }}
                      >
                        {/* Header */}
                        <div className="flex justify-between items-start border-b-2 border-[#262626] pb-4 mb-6">
                          <div className="flex flex-col">
                            <h1 className="text-2xl font-black uppercase tracking-tighter text-[#171717]">Resumo do Orçamento</h1>
                            <div className="mt-1 space-y-0.5">
                              <p className="text-[10px] font-bold text-[#737373]">Data: {orderDateStr}</p>
                              <p className="text-[10px] font-bold text-[#737373]">Hora: {orderTimeStr}</p>
                            </div>
                          </div>
                          <div className="flex flex-col items-end">
                            <img 
                              src={ADIMAX_LOGO_URL}
                              alt="ADIMAX" 
                              className="h-8 w-auto mb-1"
                              crossOrigin="anonymous"
                              referrerPolicy="no-referrer"
                            />
                            <span className="text-[6px] font-black text-[#a3a3a3] uppercase tracking-widest">Parceiro Oficial</span>
                          </div>
                        </div>

                        {/* Client Info */}
                        {pageIdx === 0 && (
                          <div className="grid grid-cols-2 gap-4 mb-6">
                            <div className="p-3 bg-[#fafafa] rounded-lg border border-[#f5f5f5]">
                              <p className="text-[10px] font-black text-[#a3a3a3] uppercase tracking-widest mb-0.5">Cliente</p>
                              <p className="text-sm font-black text-[#171717] leading-tight">{cliente?.cliente}</p>
                              <p className="text-[10px] font-bold text-[#737373] mt-0.5">{cliente?.cidade}</p>
                            </div>
                            <div className="p-3 bg-[#fafafa] rounded-lg border border-[#f5f5f5]">
                              <p className="text-[10px] font-black text-[#a3a3a3] uppercase tracking-widest mb-0.5">Vendedor</p>
                              <p className="text-sm font-black text-[#171717] leading-tight">MAICON OLIVEIRA</p>
                              <p className="text-[10px] font-bold text-[#737373] mt-0.5">Representante Comercial</p>
                            </div>
                          </div>
                        )}

                        {/* Items Table */}
                        <div>
                          <table className="w-full border-collapse">
                            <thead>
                              <tr className="bg-[#171717] text-[#ffffff]">
                                <th className="py-2 px-3 text-left text-[10px] font-black uppercase tracking-widest rounded-tl-md">Produto</th>
                                <th className="py-2 px-3 text-center text-[10px] font-black uppercase tracking-widest">Qtd</th>
                                <th className="py-2 px-3 text-center text-[10px] font-black uppercase tracking-widest">Peso</th>
                                <th className="py-2 px-3 text-right text-[10px] font-black uppercase tracking-widest">Unitário</th>
                                <th className="py-2 px-3 text-right text-[10px] font-black uppercase tracking-widest rounded-tr-md">Subtotal</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#f5f5f5]">
                              {chunk.map((item, idx) => {
                                const produto = produtos.find(p => p.id === item.produto_id)!;
                                const beginsBonus = item.tipo_operacao === 'BONIFICACAO_COMERCIAL' && (idx === 0 || chunk[idx - 1].tipo_operacao !== 'BONIFICACAO_COMERCIAL');
                                return (
                                  <React.Fragment key={idx}>
                                  {beginsBonus && <tr><td colSpan={5} className="pt-9 pb-2 px-3 border-b-2 border-[#e5e5e5] text-[#525252] text-xs font-black">Bonificações</td></tr>}
                                  <tr className={cn("text-[10px]", idx % 2 === 0 ? "bg-[#ffffff]" : "bg-[#fafafa]")}>
                                    <td className="py-2 px-3 font-bold text-[#262626] leading-tight max-w-[200px] break-words">
                                      <div>{produto?.produto}</div>
                                      {item.tipo_operacao === 'MERCHANDISING' && (
                                        <div className="text-[10px] font-black tracking-widest text-[#ea580c] uppercase mt-0.5">
                                          • Merchandising
                                        </div>
                                      )}
                                    </td>
                                    <td className="py-2 px-3 text-center font-black text-[#525252]">
                                      {item.quantidade} {produto.quant_embalagem > 1 ? 'CX' : 'UN'}
                                    </td>
                                    <td className="py-2 px-3 text-center font-bold text-[#737373]">
                                      {formatWeight(item.peso_total || 0)}
                                    </td>
                                    <td className="py-2 px-3 text-right font-bold text-[#737373]">
                                      {formatCurrency(item.tipo_operacao === 'BONIFICACAO_COMERCIAL' ? 0 : item.valor_unitario || 0)}
                                    </td>
                                    <td className="py-2 px-3 text-right font-black text-[#171717]">
                                      {formatCurrency(item.tipo_operacao === 'BONIFICACAO_COMERCIAL' ? 0 : item.valor_total || 0)}
                                    </td>
                                  </tr>
                                  </React.Fragment>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>

                        {/* Summary Section */}
                        {pageIdx === chunks.length - 1 && (
                          <div className="mt-auto pt-6 border-t-2 border-[#f5f5f5]">
                            <div className="grid grid-cols-2 gap-8 items-stretch">
                              <div className="flex flex-col gap-3">
                                <div className="p-3 border border-[#e5e5e5] rounded-lg">
                                  <p className="text-[10px] font-black text-[#a3a3a3] uppercase tracking-widest mb-1.5">Condições de Pagamento</p>
                                  <div className="space-y-1">
                                    <div className="flex justify-between">
                                      <span className="text-[10px] font-bold text-[#525252]">Condição:</span>
                                      <span className="text-[10px] font-black text-[#171717]">{selectedPrazo}</span>
                                    </div>
                                    {selectedPrazo && !ehAntecipado(selectedPrazo) && (
                                      <>
                                        <div className="flex justify-between">
                                          <span className="text-[10px] font-bold text-[#525252]">Valor por Boleto:</span>
                                          <span className="text-[10px] font-black text-[#171717]">{formatCurrency(installmentDetails.valorBoleto)}</span>
                                        </div>
                                        <div className="flex justify-between">
                                          <span className="text-[10px] font-bold text-[#525252]">1º Vencimento (Estimado):</span>
                                          <span className="text-[10px] font-black text-[#171717]">
                                            {installmentDetails.dataVencimento ? format(installmentDetails.dataVencimento, 'dd/MM/yyyy', { locale: ptBR }) : '-'}
                                          </span>
                                        </div>
                                      </>
                                    )}
                                  </div>
                                </div>
                                
                                {observacoes && (
                                  <div className="p-4 border-2 rounded-lg" style={{ borderColor: '#ffedd5', backgroundColor: 'rgba(255, 247, 237, 0.3)' }}>
                                    <p className="text-[10px] font-black uppercase tracking-widest mb-1.5" style={{ color: '#ea580c' }}>Observações Importantes</p>
                                    <p className="text-[11px] font-black text-[#171717] leading-relaxed whitespace-pre-wrap uppercase">{observacoes}</p>
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-col justify-between">
                                <div className="space-y-3">
                                  {pesoConquistado > 0 && (
                                    <div className="flex justify-between items-center px-3 py-2 bg-[#fafafa] rounded-lg border border-[#f5f5f5] opacity-60">
                                      <span className="text-[7px] font-black text-[#a3a3a3] uppercase tracking-widest">Peso Acumulado (28 dias)</span>
                                      <span className="text-xs font-bold text-[#171717]">{formatWeight(pesoConquistado)}</span>
                                    </div>
                                  )}
                                  <div className="flex justify-between items-center p-3 bg-[#fafafa] rounded-lg border border-[#f5f5f5]">
                                    <span className="text-[10px] font-black text-[#a3a3a3] uppercase tracking-widest">Peso do Pedido</span>
                                    <span className="text-sm font-black text-[#171717]">{formatWeight(pesoTotal)}</span>
                                  </div>
                                </div>
                                <div className="flex justify-between items-center p-4 bg-[#171717] rounded-lg shadow-lg">
                                  <span className="text-[10px] font-black text-[#a3a3a3] uppercase tracking-widest">Total</span>
                                  <span className="text-xl font-black text-[#ffffff]">{formatCurrency(valorTotal)}</span>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Footer */}
                        <div className={cn("text-center", pageIdx === chunks.length - 1 ? "mt-3" : "mt-auto")}>
                          <p className="text-[10px] font-black text-[#d4d4d4] uppercase tracking-[0.2em]">MAICON OLIVEIRA REPRESENTAÇÕES</p>
                          <p className="text-[10px] font-bold text-[#a3a3a3] mt-1 italic uppercase tracking-wider">Este documento é um orçamento e não possui validade fiscal.</p>
                          <p className="text-[10px] font-bold text-[#a3a3a3] mt-2">Página {pageIdx + 1} de {chunks.length}</p>
                        </div>
                      </div>
                    ));
                  })()}
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Product Selector Modal */}
      <AnimatePresence>
        {showProductSelector && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/50 z-[100] flex items-end md:items-center justify-center p-4"
          >
            <motion.div 
              initial={{ y: 100 }}
              animate={{ y: 0 }}
              exit={{ y: 100 }}
              className="bg-white w-full max-w-lg rounded-t-lg md:rounded-lg p-6 max-h-[80vh] overflow-hidden flex flex-col"
            >
              <div className="flex justify-between items-center mb-4">
                <h3 className="text-xl font-bold">
                  {productSelectorType === 'BONIFICACAO_COMERCIAL' ? 'Selecionar Produto Bonificado (Flex)' : 'Selecionar Produto'}
                </h3>
                <button onClick={() => setShowProductSelector(false)} className="p-2 text-neutral-400">
                  <X size={24} />
                </button>
              </div>
              
              <div className="flex flex-col gap-3 mb-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={18} />
                    <input 
                      type="text" 
                      placeholder="Filtrar produtos..."
                      className="w-full pl-10 pr-10 py-3 bg-neutral-100 rounded-lg outline-none focus:ring-2 focus:ring-orange-500"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                    />
                    {searchTerm && (
                      <button
                        onClick={() => setSearchTerm('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 p-1 transition-colors"
                      >
                        <X size={18} />
                      </button>
                    )}
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer bg-neutral-100 px-4 py-3 rounded-lg border border-neutral-200">
                    <input 
                      type="checkbox" 
                      checked={showOnlyPositivados}
                      onChange={(e) => setShowOnlyPositivados(e.target.checked)}
                      className="w-4 h-4 rounded border-neutral-300 text-orange-600 focus:ring-orange-500"
                    />
                    <span className="text-xs font-bold text-neutral-700">Positivados</span>
                  </label>
                </div>
                
                <div className="flex gap-3">
                  <div className="relative flex-1">
                    <select
                      value={selectedFamily}
                      onChange={(e) => setSelectedFamily(e.target.value)}
                      className="w-full pl-4 pr-10 py-3 bg-neutral-100 rounded-lg font-bold text-neutral-700 outline-none focus:ring-2 focus:ring-orange-500 appearance-none transition-all text-xs"
                    >
                      {families.map((family) => (
                        <option key={family} value={family}>
                          {family}
                        </option>
                      ))}
                    </select>
                    <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                      <ChevronDown size={16} />
                    </div>
                  </div>

                  {/* Packaging / Embalagem Selector */}
                  <div className="relative flex-1">
                    <div className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                      <TrendingDown size={16} />
                    </div>
                    <select
                      value={selectedWeight}
                      onChange={(e) => setSelectedWeight(e.target.value)}
                      className="w-full pl-9 pr-8 py-3 bg-neutral-100 rounded-lg font-bold text-neutral-700 outline-none focus:ring-2 focus:ring-orange-500 appearance-none transition-all text-xs"
                    >
                      {weights.map(w => (
                        <option key={w} value={w}>
                          {w === 'Todos' ? 'Emb: Todos' : formatWeight(Number(w))}
                        </option>
                      ))}
                    </select>
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                      <ChevronDown size={16} />
                    </div>
                  </div>

                  <div className="relative flex-1">
                    <div className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                      <TrendingUp size={16} />
                    </div>
                    <select
                      value={consultaFaixa}
                      onChange={(e) => setConsultaFaixa(e.target.value as PrecoFaixa)}
                      className="w-full pl-9 pr-8 py-3 bg-orange-50 rounded-lg font-black text-orange-700 outline-none focus:ring-2 focus:ring-orange-500 appearance-none transition-all border border-orange-100 text-xs"
                    >
                      <option value="livre">Consulta: Livre</option>
                      <option value="200kg">Consulta: 200kg</option>
                      <option value="500kg">Consulta: 500kg</option>
                      <option value="1000kg">Consulta: 1000kg</option>
                      <option value="2000kg">Consulta: 2000kg</option>
                      <option value="4000kg">Consulta: 4000kg</option>
                    </select>
                    <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-orange-400">
                      <ChevronDown size={16} />
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto space-y-2 pr-2">
                {filteredAndSortedProducts.map(produto => {
                  const lastPurchase = lastPurchaseByProduct.get(produto.id);

                  return (
                    <button
                      key={produto.id}
                      onClick={() => addItem(produto, productSelectorType)}
                      className="w-full text-left p-4 rounded-lg border border-neutral-100 hover:bg-orange-50 hover:border-orange-200 transition-all flex justify-between items-center gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 mb-1 flex-wrap">
                          <span className="px-2 py-0.5 bg-neutral-100 text-neutral-500 text-[10px] font-bold rounded uppercase">
                            {produto.familia}
                          </span>
                          {lastPurchase && (
                            <span className="px-2 py-0.5 bg-blue-50 text-blue-700 text-[10px] font-black rounded-full">
                              Últ. compra: {lastPurchase.quantidade}
                            </span>
                          )}
                        </div>
                        <p className="font-bold text-neutral-900 break-words">{produto.produto}</p>
                        <p className="text-xs text-neutral-500">
                          {(produto.peso_embalagem / (produto.quant_embalagem || 1)).toFixed(2)}kg / un
                          {lastPurchase ? ` • há ${lastPurchase.dias} dias` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-bold text-orange-600">
                          {formatCurrency(calcularPrecoComDesconto(produto.custo_und, getValorUnitario(produto, consultaFaixa)))}
                        </p>
                        {produto.sugestao > 0 && (
                          <p className="text-[10px] text-neutral-400 font-bold uppercase">{formatCurrency(produto.sugestao)}</p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
