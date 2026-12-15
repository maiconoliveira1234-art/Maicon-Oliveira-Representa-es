import { readDraftLocally, saveDraftLocally } from '../lib/draftStorage';
import { clearStockDraft, legacyStockDraftKey, newerStockDraft, readStockDraft, readStockDraftFromStorage, saveStockDraft, type StockDraft } from '../lib/stockCountDraftStore';
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { 
  ArrowLeft, 
  Save, 
  Search, 
  Plus, 
  Minus,
  Package,
  Calendar,
  TrendingDown,
  ShoppingCart,
  Share2,
  X,
  FileText,
  Trash2,
  Home,
  MoreHorizontal,
  Eye,
  EyeOff,
  BarChart3,
  AlertTriangle
} from 'lucide-react';
import { ADIMAX_LOGO_URL, waitForReportImages } from '../lib/pdfBranding';
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas-pro';
import { Cliente, Produto, EstoqueCliente, HistVenda, PrecoFaixa } from '../types';
import { supabase } from '../lib/supabase';
import { cn, formatWeight, formatCurrency } from '../lib/utils';
import { classifySaleRecord } from '../lib/salesClassifier';
import { differenceInDays, parseISO, format } from 'date-fns';
import { motion, AnimatePresence } from 'motion/react';
import { FAMILY_PRIORITY_ORDER } from '../constants';
import { DIAGNOSTICS } from '../lib/diagnostics';
import { calcularPrecoComDesconto, getFaixaEfetiva, getValorUnitario } from '../lib/calculations';
import { hasPendingOpenOrderSync } from '../lib/openOrderSales';
import { readDraftCampaigns, withDraftCampaigns, localDraftIsNewer } from '../lib/orderDraftCampaigns';
import { maiorFaixa, tabelaDoAcordo, type Campanha } from '../lib/campaignEngine';
import { 
  ExportReportModal, 
  StockReportColumnId,
  StockReportFormat,
  DEFAULT_SELECTED_COLUMNS,
  STOCK_REPORT_COLUMNS
} from '../components/stock/ExportReportModal';

const DEBUG_STOCK = DIAGNOSTICS.DEBUG_STOCK; // Centralized flag for stock counting screen

interface ItemEstoqueData {
  produto_id: string;
  produto_nome: string;
  dias_ult_compra: number;
  qtd_ult_compra: number;
  qtd_ultimo_pedido: number;
  quantidade_atual: number;
  ultima_contagem_valor: number;
  media_qtd: number;
  media_ciclo: number;
  tendencia: number;
  peso: number;
  peso_unitario: number;
  estoque_ideal: number;
  raw_estoque_ideal: number;
  ativo: boolean;
  quant_embalagem: number;
  familia: string;
}

import { useDataManager } from '../lib/dataManager';
import { StockCountSkeleton } from '../components/ui/Skeleton';
import { outgoingStockLoans } from '../lib/outgoingStockLoans';
import { pesoTotalMapaVenda } from '../lib/orderWeight';

export function StockCountPage() {
  const { clienteId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { produtos, emprestimos = [], clientes = [], clientCache, loadClientDetails, saveStockCount, saveOpenOrder, deleteOpenOrder } = useDataManager();
  
  const loansByProduct = useMemo(() => outgoingStockLoans(emprestimos, clienteId), [emprestimos, clienteId]);

  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [estoqueMap, setEstoqueMap] = useState<Record<string, number>>({});
  const [pedidoMap, setPedidoMap] = useState<Record<string, number>>({});
  const [manualFaixa, setManualFaixa] = useState<PrecoFaixa | null>(null);
  const [campanhasAtivas, setCampanhasAtivas] = useState<Campanha[]>([]);
  useEffect(() => {
    let active = true;
    supabase.from('campanhas_comerciais').select('*').eq('status', 'ativa').then(({ data, error }) => {
      if (active && !error) setCampanhasAtivas((data || []) as Campanha[]);
    });
    return () => { active = false; };
  }, []);
  const [nonVendaItems, setNonVendaItems] = useState<Array<{ produto_id: string, quantidade: number, tipo_operacao: 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING' }>>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedFamily, setSelectedFamily] = useState('Todas');
  const [selectedWeight, setSelectedWeight] = useState('Todos');
  const [showInactive, setShowInactive] = useState(false);
  const [showAverages, setShowAverages] = useState(false);
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'contagem' | 'pedido'>('contagem');
  const [selectedProductHistory, setSelectedProductHistory] = useState<ItemEstoqueData | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [touchedItems, setTouchedItems] = useState<Set<string>>(new Set());
  const [manualInactive, setManualInactive] = useState<Set<string>>(new Set());
  const [savingActivity, setSavingActivity] = useState(false);
  const [countedGraceItems, setCountedGraceItems] = useState<Set<string>>(new Set());
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [selectedReportColumns, setSelectedReportColumns] = useState<StockReportColumnId[]>(DEFAULT_SELECTED_COLUMNS);
  const [selectedReportFormat, setSelectedReportFormat] = useState<StockReportFormat>('desktop');
  const isMobileReport = selectedReportFormat === 'mobile';
  const reportPageWidth = isMobileReport ? 420 : 800;
  const reportPageHeight = isMobileReport ? 800 : 1130;
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  const exportRef = useRef<HTMLDivElement>(null);
  const countedGraceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const draftRef = useRef<StockDraft|null>(null);
  // Última versão ainda não confirmada pela nuvem.
  const pendingDraft = useRef<StockDraft|null>(null);
  // true quando nem o IndexedDB nem o localStorage conseguiram gravar a última versão.
  const localSaveFailed = useRef(false);
  const draftTimer = useRef<ReturnType<typeof setTimeout>|null>(null);
  const sendingDraft = useRef(false);
  const [draftState,setDraftState]=useState<'restoring'|'pending'|'syncing'|'offline'|'synced'|'error'>('restoring');
  const markNotSent=()=>setDraftState(localSaveFailed.current?'error':'offline');
  const syncDraft = async (id:string) => {
    const saved=pendingDraft.current;
    if(sendingDraft.current || !saved) return;
    if(navigator.onLine===false){markNotSent();return;}
    sendingDraft.current=true;
    setDraftState('syncing');
    try {
      const {data,error}=await supabase.rpc('salvar_rascunho_contagem',{
        p_cliente_id:id,p_valores:saved.valores,p_tocados:saved.tocados,
        p_revisao:saved.revisao,p_finalizado:false
      });
      if(error)throw error;
      const row=Array.isArray(data)?data[0]:null;
      if(!row || Number(row.revisao)!==saved.revisao || row.finalizado)throw new Error('Versão remota diferente');
      if(pendingDraft.current?.revisao===saved.revisao){
        pendingDraft.current=null;
        setDraftState('synced');
      }else setDraftState('pending');
    } catch(error){
      console.error('[CONTAGEM] Falha ao sincronizar rascunho:',error);
      markNotSent();
      // Nova tentativa automática, sem exigir outra edição.
      if(draftTimer.current)clearTimeout(draftTimer.current);
      draftTimer.current=setTimeout(()=>{draftTimer.current=null;void syncDraft(id)},15000);
    } finally {
      sendingDraft.current=false;
      if(pendingDraft.current && pendingDraft.current.revisao!==saved.revisao)scheduleDraftSync(id);
    }
  };
  const scheduleDraftSync=(id:string)=>{
    if(draftTimer.current)clearTimeout(draftTimer.current);
    draftTimer.current=setTimeout(()=>{draftTimer.current=null;void syncDraft(id)},700);
  };
  const persistDraft=(id:string,valores:Record<string,number>,tocados:string[])=>{
    const revisao=Math.max(Date.now()*1000,(draftRef.current?.revisao||0)+1);
    const payload={valores,tocados,revisao};
    draftRef.current=payload;
    pendingDraft.current=payload;
    setDraftState(current=>current==='syncing'?current:'pending');
    void saveStockDraft(id,payload).then(ok=>{
      if(draftRef.current?.revisao!==revisao)return;
      localSaveFailed.current=!ok;
      if(!ok){
        console.error('[CONTAGEM] Rascunho não pôde ser gravado no aparelho; depende do envio à nuvem.');
        setDraftState(current=>current==='synced'?current:'error');
      }
    });
    scheduleDraftSync(id);
  };
  useEffect(()=>{
    if(!clienteId)return;
    const flush=()=>{if(draftTimer.current)clearTimeout(draftTimer.current);draftTimer.current=null;void syncDraft(clienteId)};
    const visibility=()=>{if(document.visibilityState==='hidden'||document.visibilityState==='visible')flush()};
    window.addEventListener('pagehide',flush);
    window.addEventListener('online',flush);
    document.addEventListener('visibilitychange',visibility);
    return ()=>{window.removeEventListener('pagehide',flush);window.removeEventListener('online',flush);document.removeEventListener('visibilitychange',visibility);flush()};
  },[clienteId]);
  
  // Derived state to avoid duplication, race conditions, or state-overwriting
  const cacheData = useMemo(() => {
    return clienteId ? clientCache[clienteId] : undefined;
  }, [clientCache, clienteId]);

  const historico = useMemo(() => {
    return cacheData?.historico || [];
  }, [cacheData]);

  const ultimaContagemMap = useMemo(() => {
    const uMap: Record<string, number> = {};
    if (cacheData?.estoque) {
      cacheData.estoque.forEach(e => {
        uMap[e.produto_id] = e.quantidade_atual;
      });
    }
    return uMap;
  }, [cacheData]);

  const produtosMap = useMemo(() => {
    const pMap: Record<string, Produto> = {};
    produtos.forEach(p => {
      pMap[p.id] = p;
    });
    return pMap;
  }, [produtos]);

  const familyPriorityMap = useMemo(() => {
    const map: Record<string, number> = {};
    FAMILY_PRIORITY_ORDER.forEach((family, index) => {
      map[family] = index;
    });
    return map;
  }, []);

  const [errorCount, setErrorCount] = useState(0);

  // Load essential client data and load clientCache from Supabase backend
  useEffect(() => {
    let active = true;
    
    async function loadData() {
      if (!clienteId) return;
      
      const loadStartTime = performance.now();
      if (DEBUG_STOCK) {
        console.log(`[DEBUG_STOCK] Início do carregamento da tela de contagem para o cliente ID: ${clienteId}`);
      }
      
      try {
        setLoading(true);
        if (DEBUG_STOCK) {
          console.log(`[DEBUG_STOCK] Etapa 1 - Solicitando dados de cache para o cliente ${clienteId} (Tentativa: ${errorCount + 1})`);
        }
        
        // This will retrieve the client details. If it's a retry (errorCount > 0), we force refresh.
        const cacheStartTime = performance.now();
        const cache = await loadClientDetails(clienteId, errorCount > 0, true);
        if (!active) return;

        if (DEBUG_STOCK) {
          console.log(`[DEBUG_STOCK] Etapa 1 concluída em ${(performance.now() - cacheStartTime).toFixed(2)}ms. Registros no cache -> Histórico: ${cache?.historico?.length || 0} itens, Estoque Anterior: ${cache?.estoque?.length || 0} itens.`);
        }
        
        // Validate if the cache object is completely missing
        if (!cache) {
          throw new Error("Os dados de cache de histórico e estoque estão indefinidos.");
        }

        if (DEBUG_STOCK) {
          console.log(`[DEBUG_STOCK] Etapa 2 - Buscando detalhes do cliente no banco de dados`);
        }

        // Fetch Cliente Details from table
        const clientQueryStartTime = performance.now();
        const knownClient = clientes.find(c => c.id === clienteId);
        const { data: clienteData, error: clientErr } = knownClient
          ? { data: knownClient, error: null }
          : await supabase.from('clientes').select('*').eq('id', clienteId).single();
        
        if (clientErr) {
          throw new Error(`Erro ao buscar detalhes do cliente: ${clientErr.message}`);
        }
        
        if (!active) return;
        
        if (clienteData) {
          setCliente(clienteData);
          if (DEBUG_STOCK) {
            console.log(`[DEBUG_STOCK] Etapa 2 concluída em ${(performance.now() - clientQueryStartTime).toFixed(2)}ms. Cliente carregado: ${clienteData.cliente}`);
          }
        }

        if (DEBUG_STOCK) {
          console.log(`[DEBUG_STOCK] Carregamento de dados concluído com sucesso em ${(performance.now() - loadStartTime).toFixed(2)}ms.`);
        }

        setLoading(false);
      } catch (err: any) {
        console.error(`[CONTAGEM] Erro detectado ao carregar dados do cliente:`, err.message || err);
        if (active) {
          if (errorCount < 3) {
            console.log(`[CONTAGEM] Tentando recarregar e forçar atualização em 2 segundos... (Tentativa ${errorCount + 1}/3)`);
            setTimeout(() => {
              if (active) {
                setErrorCount(prev => prev + 1);
              }
            }, 2000);
          } else {
            setLoading(false);
          }
        }
      }
    }

    loadData();

    return () => {
      active = false;
    };
  }, [clienteId, errorCount, loadClientDetails, clientes]);

  // Safe lazy state map initialization from cacheData + localStorage once cache becomes available
  const lastInitializedClientId = useRef<string | null>(null);

  useEffect(() => {
    if (!clienteId || !cacheData) return;
    
    // Only initialize once per client ID to prevent overwriting user edits on hot reloads/render cycles
    if (lastInitializedClientId.current === clienteId) return;
    
    console.log(`[CONTAGEM] Inicializando mapas de estado para o cliente: ${clienteId}`);

    let initialEstoque: Record<string, number> = {};
    let initialTouched = new Set<string>();

    // A local draft is authoritative. This keeps a cleared count empty when the
    // user leaves and returns, instead of reloading the previous stock count.
    let savedEstoque: string | null = null;
    try { savedEstoque = localStorage.getItem(legacyStockDraftKey(clienteId)); } catch { /* sem cópia antiga */ }
    if (savedEstoque !== null) {
      try {
        const parsed = JSON.parse(savedEstoque);
        initialEstoque = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        Object.keys(initialEstoque).forEach(key => {
          initialTouched.add(key);
        });
        console.log(`[CONTAGEM] Estoque restaurado do rascunho local para cliente: ${clienteId}`);
      } catch (e) {
        console.error('Erro ao fazer parse do estoque salvo no localStorage:', e);
        cacheData.estoque.forEach(e => {
          initialEstoque[e.produto_id] = e.quantidade_atual;
        });
      }
    } else {
      cacheData.estoque.forEach(e => {
        initialEstoque[e.produto_id] = e.quantidade_atual;
      });
    }
    let localRevision=0;
    const storedDraft=readStockDraftFromStorage(clienteId);
    if(storedDraft){
      initialEstoque=storedDraft.valores;initialTouched=new Set(storedDraft.tocados);localRevision=Number(storedDraft.revisao);
    }
    draftRef.current={valores:initialEstoque,tocados:[...initialTouched],revisao:localRevision};
    pendingDraft.current=null;
    setEstoqueMap(initialEstoque);
    setTouchedItems(initialTouched);
    setManualInactive(new Set(cacheData.estoque.filter(e => e.inativo_manualmente).map(e => e.produto_id)));

    setIsReady(false);

    // Initializing pedidoMap
    const pMap: Record<string, number> = {};
    const nonVenda: Array<{ produto_id: string, quantidade: number, tipo_operacao: 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING' }> = [];
    setManualFaixa(null);
    
    const savedPedido = localStorage.getItem(`pedido_${clienteId}`);
    if (savedPedido) {
      try {
        const parsed = JSON.parse(savedPedido);
        if (parsed && typeof parsed === 'object' && 'items' in parsed) {
          setManualFaixa((parsed.manualFaixa as PrecoFaixa) || null);
          if (Array.isArray(parsed.items)) {
            parsed.items.forEach((item: any) => {
              if (item && item.produto_id) {
                const type = item.tipo_operacao || 'VENDA';
                if (type === 'VENDA') {
                  pMap[item.produto_id] = item.quantidade || 0;
                } else {
                  nonVenda.push({
                    produto_id: item.produto_id,
                    quantidade: item.quantidade || 0,
                    tipo_operacao: type as 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING'
                  });
                }
              }
            });
          }
        }
      } catch (e) {
        console.error('Erro ao fazer parse do pedido do localStorage:', e);
      }
    }
    setPedidoMap(pMap);
    setNonVendaItems(nonVenda);

    Promise.resolve(supabase
      .from('pedidos_em_aberto')
      .select('items, prazo, obs, manual_faixa, started_at, updated_at')
      .eq('cliente_id', clienteId)
      .maybeSingle())
      .then(({ data, error }) => {
        if (lastInitializedClientId.current !== clienteId || error) return;
        const currentSaved = localStorage.getItem(`pedido_${clienteId}`);
        if (currentSaved) {
          try {
            const current = JSON.parse(currentSaved);
            // Also protect edits made while this request was in flight.
            if (currentSaved !== savedPedido || (data && localDraftIsNewer(current, data.updated_at))) return;
          } catch { /* Fall through to the server when the local draft is invalid. */ }
        }
        if (!data || !Array.isArray(data.items)) {
          if (!hasPendingOpenOrderSync(clienteId)) {
            localStorage.removeItem(`pedido_${clienteId}`);
            setPedidoMap({});
            setNonVendaItems([]);
            setManualFaixa(null);
          }
          return;
        }

        const dbPedidoMap: Record<string, number> = {};
        const dbNonVenda = new Map<string, { produto_id: string, quantidade: number, tipo_operacao: 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING' }>();

        data.items.forEach((item: any) => {
          if (!item?.produto_id) return;

          const type = item.tipo_operacao || 'VENDA';
          if (type === 'VENDA') {
            dbPedidoMap[item.produto_id] = item.quantidade || 0;
          } else {
            dbNonVenda.set(item.produto_id + '_' + type, {
              produto_id: item.produto_id,
              quantidade: item.quantidade || 0,
              tipo_operacao: type as 'BONIFICACAO_COMERCIAL' | 'MERCHANDISING'
            });
          }
        });

        setPedidoMap(dbPedidoMap);
        setNonVendaItems(Array.from(dbNonVenda.values()));
        setManualFaixa((data.manual_faixa as PrecoFaixa) || null);

        const mergedItems = data.items.filter((item: any) => item?.produto_id && Number(item.quantidade) > 0);

        saveDraftLocally(`pedido_${clienteId}`, JSON.stringify({
          prazo: data.prazo ?? '',
          obs: data.obs ?? '',
          manualFaixa: data.manual_faixa ?? null,
          startedAt: data.started_at ?? null,
          updatedAt: data.updated_at,
          items: mergedItems
        }));
      })
      .catch(error => console.warn('Erro ao carregar pedido na contagem:', error))
      .finally(async()=>{
        if(lastInitializedClientId.current!==clienteId)return;
        try{
          const {data:remote,error}=await supabase.from('estoque_contagem_rascunhos')
            .select('valores,tocados,revisao,finalizado').eq('cliente_id',clienteId).maybeSingle();
          if(error)throw error;
          // A cópia do IndexedDB pode ser mais nova que a do localStorage (cota cheia).
          const local=newerStockDraft(draftRef.current,await readStockDraft(clienteId));
          if(lastInitializedClientId.current!==clienteId)return;
          if(local && draftRef.current && local.revisao>draftRef.current.revisao){
            draftRef.current=local;
            setEstoqueMap(local.valores);setTouchedItems(new Set(local.tocados));
          }
          if(remote && !remote.finalizado && Number(remote.revisao)>Number(local?.revisao||0)){
            const valores=(remote.valores||{}) as Record<string,number>;
            const tocados=Array.isArray(remote.tocados)?remote.tocados as string[]:[];
            draftRef.current={valores,tocados,revisao:Number(remote.revisao)};
            setEstoqueMap(valores);setTouchedItems(new Set(tocados));
            void saveStockDraft(clienteId,draftRef.current);
            setDraftState('synced');
          }else if(remote?.finalizado && Number(remote.revisao)>=Number(local?.revisao||0)){
            void clearStockDraft(clienteId);
            draftRef.current={valores:initialEstoque,tocados:[],revisao:Number(remote.revisao)};
            setEstoqueMap(initialEstoque);setTouchedItems(new Set());
            setDraftState('synced');
          }else if(local && local.revisao>0 && (!remote || local.revisao>Number(remote.revisao))){
            pendingDraft.current=local;
            setDraftState('pending');scheduleDraftSync(clienteId);
          }else if(local && local.revisao>0){
            setDraftState('synced');
          }else if(initialTouched.size>0){
            // Upgrade preexisting browser-only work to a cloud-backed draft.
            persistDraft(clienteId,initialEstoque,[...initialTouched]);
          }else setDraftState('synced');
        }catch(error){
          console.warn('[CONTAGEM] Recuperação remota falhou, backup local preservado',error);
          const local=newerStockDraft(draftRef.current,await readStockDraft(clienteId).catch(()=>null));
          if(local && draftRef.current && local.revisao>draftRef.current.revisao){
            draftRef.current=local;
            setEstoqueMap(local.valores);setTouchedItems(new Set(local.tocados));
          }
          if(local && local.revisao>0){pendingDraft.current=local;scheduleDraftSync(clienteId);}
          setDraftState(local && local.revisao>0?'offline':'synced');
        }finally{if(lastInitializedClientId.current===clienteId)setIsReady(true)}
      });

    lastInitializedClientId.current = clienteId;
  }, [clienteId, cacheData]);

  const mediaCicloGlobal = useMemo(() => {
    if (historico.length === 0) return 40;
    const dates = Array.from(new Set(historico.map(h => parseISO(h.faturamento).getTime()))).sort((a, b) => (a as number) - (b as number));
    if (dates.length === 0) return 40;
    
    const oldestDate = dates[0] as number;
    const spanDias = Math.max(1, differenceInDays(new Date(), oldestDate));
    const numPurchases = dates.length;
    
    // Logic: (Today - First Purchase) / Number of Purchases
    return Math.round(spanDias / numPurchases);
  }, [historico]);

  const gridCols = useMemo(() => {
    if (viewMode === 'contagem') {
      return showAverages
        ? "grid-cols-[minmax(0,1fr)_42px_38px_38px_96px_38px_38px_38px]"
        : "grid-cols-[minmax(0,1fr)_42px_38px_38px_96px_38px]";
    }

    return showAverages
      ? "grid-cols-[minmax(0,1fr)_42px_38px_38px_42px_38px_38px_38px_96px]"
      : "grid-cols-[minmax(0,1fr)_42px_38px_38px_42px_38px_96px]";
  }, [viewMode, showAverages]);

  const orderWeightByDay = useMemo(() => {
    const map: Record<string, number> = {};
    historico.forEach(h => {
      const date = h.faturamento;
      const prod = produtosMap[h.produto_id];
      if (prod) {
        const weight = h.qtd * (prod.peso_embalagem || 0);
        map[date] = (map[date] || 0) + weight;
      }
    });
    return map;
  }, [historico, produtosMap]);

  const lastOrderDate = useMemo(() => {
    const validDates = historico
      .filter(sale => classifySaleRecord(sale).influenciaConsumo)
      .map(sale => sale.faturamento)
      .filter(date => Number.isFinite(parseISO(date).getTime()));

    if (validDates.length === 0) return null;
    return validDates.reduce((latest, date) =>
      parseISO(date).getTime() > parseISO(latest).getTime() ? date : latest
    );
  }, [historico]);

  const processedItems = useMemo(() => {
    const startTime = performance.now();
    const items: Record<string, HistVenda[]> = {};
    
    if (DEBUG_STOCK) {
      console.log(`[DEBUG_STOCK] Processando itens: Histórico de entrada = ${historico.length} registros`);
    }

    historico.forEach(h => {
      if (!classifySaleRecord(h).influenciaConsumo) return;
      if (!items[h.produto_id]) items[h.produto_id] = [];
      items[h.produto_id].push(h);
    });

    if (DEBUG_STOCK) {
      console.log(`[DEBUG_STOCK] Itens agrupados por produto_id = ${Object.keys(items).length}`);
    }

    const result: ItemEstoqueData[] = Object.entries(items)
      .map(([produtoId, vendas]) => {
        const sortedVendas = [...vendas].sort((a, b) => 
          parseISO(b.faturamento).getTime() - parseISO(a.faturamento).getTime()
        );
        
        const ultVenda = sortedVendas[0];
        const oldestVenda = sortedVendas[sortedVendas.length - 1];
        const diasUltCompra = differenceInDays(new Date(), parseISO(ultVenda.faturamento));
        
        // Calculate average qty
        const totalQtd = vendas.reduce((acc, v) => acc + v.qtd, 0);
        const mediaQtd = totalQtd / vendas.length;
        
        // Calculate average cycle: (Today - First Purchase) / Number of Purchases
        const spanDias = Math.max(1, differenceInDays(new Date(), parseISO(oldestVenda.faturamento)));
        const uniqueDates = [...new Set(vendas.map(v => parseISO(v.faturamento).getTime()))];
        const numPurchases = uniqueDates.length;
        
        // A single purchase is not enough to establish a recurrence. In that
        // case, preserve the historical 30-day minimum and let overdue items
        // reflect the actual time elapsed since their last purchase.
        let mediaCiclo = numPurchases === 1
          ? Math.max(30, diasUltCompra)
          : Math.round(spanDias / numPurchases);
        if (mediaCiclo === 0) mediaCiclo = Math.max(30, diasUltCompra);

        const produto = produtosMap[produtoId];
        const quantEmbalagem = produto?.quant_embalagem || 1;
        const consumoDiario = totalQtd / spanDias;
        
        // Ideal Stock Calculation: (Total Qty / Days since first purchase) * mediaCiclo
        // We use the full mediaCiclo for ideal stock to ensure we have enough for one full cycle
        const rawEstoqueIdeal = Math.ceil(consumoDiario * mediaCiclo * quantEmbalagem);
        const currentStock = estoqueMap[produtoId] || 0;
        const orderedStock = (pedidoMap[produtoId] || 0) * quantEmbalagem;
        const estoqueIdeal = Math.max(0, rawEstoqueIdeal - currentStock - orderedStock);

        // Tendencia (Column T in image) - Simplified logic: how many cycles passed
        const tendencia = mediaCiclo > 0 ? Math.floor(diasUltCompra / mediaCiclo) * -1 : 0;

        // Get quantity in units of that item's own last purchase by the client
        const lastPurchaseItems = sortedVendas.filter(v => v.faturamento === ultVenda.faturamento);
        const qtdUltCompraInfo = lastPurchaseItems.reduce((acc, v) => acc + v.qtd, 0) * quantEmbalagem;
        const qtdUltimoPedido = lastOrderDate
          ? vendas
              .filter(venda => venda.faturamento === lastOrderDate)
              .reduce((total, venda) => total + venda.qtd, 0) * quantEmbalagem
          : 0;
        const ultimaContagemValor = ultimaContagemMap[produtoId] || 0;
        const isProdutoAtivo = produto?.ativo !== false;
        const ativoParaContagem = !manualInactive.has(produtoId) && (isProdutoAtivo
          ? (diasUltCompra <= 365 || ultimaContagemValor > 0)
          : (ultimaContagemValor !== 0));

        return {
          produto_id: produtoId,
          produto_nome: ultVenda.produtos,
          dias_ult_compra: diasUltCompra,
          qtd_ult_compra: qtdUltCompraInfo,
          qtd_ultimo_pedido: qtdUltimoPedido,
          quantidade_atual: currentStock,
          ultima_contagem_valor: ultimaContagemValor,
          media_qtd: Math.round(mediaQtd * quantEmbalagem),
          media_ciclo: mediaCiclo,
          tendencia,
          peso: produto?.peso_embalagem || 0,
          peso_unitario: (produto?.peso_embalagem || 0) / (produto?.quant_embalagem || 1),
          estoque_ideal: estoqueIdeal,
          raw_estoque_ideal: rawEstoqueIdeal,
          ativo: ativoParaContagem,
          quant_embalagem: quantEmbalagem,
          familia: produto?.familia || 'Sem Família'
        };
      })
      .filter((item): item is ItemEstoqueData => item !== null);

    const filteredResult = result.filter(item => showInactive || item.ativo);

    if (DEBUG_STOCK) {
      console.log(`[DEBUG_STOCK] Processamento concluído em ${(performance.now() - startTime).toFixed(2)}ms. Total mapeado: ${result.length}, Total ativos/filtrados por showInactive: ${filteredResult.length}`);
      if (filteredResult.length === 0 && result.length > 0) {
        console.warn(`[DEBUG_STOCK] ALERTA: Todos os ${result.length} produtos mapeados foram filtrados porque estão marcados como inativos (dias_ult_compra > 365)! Habilite o filtro de "Inativos" ou verifique os limites de datas.`);
      }
    }

    // Sort: Family Priority and then Alphabetical
    return filteredResult
      .sort((a, b) => {
        const priorityA = familyPriorityMap[a.familia] ?? 999;
        const priorityB = familyPriorityMap[b.familia] ?? 999;
        
        if (priorityA !== priorityB) {
          return priorityA - priorityB;
        }
        
        return a.produto_nome.localeCompare(b.produto_nome);
      });
  }, [historico, estoqueMap, pedidoMap, ultimaContagemMap, produtosMap, showInactive, lastOrderDate, familyPriorityMap, manualInactive]);

  const diasDesdeUltimoPedidoGlobal = useMemo(() => {
    if (!lastOrderDate) return 0;
    return Math.max(0, differenceInDays(new Date(), parseISO(lastOrderDate)));
  }, [lastOrderDate]);

  const families = useMemo(() => {
    let list = processedItems;
    if (selectedWeight !== 'Todos') {
      const targetWeight = Number(selectedWeight);
      list = list.filter(item => Math.abs(item.peso_unitario - targetWeight) < 0.001);
    }
    const unique = Array.from(new Set(list.map(item => item.familia)));
    const sortedUnique = (unique as string[]).sort((a, b) => a.localeCompare(b));
    return ['Todas', 'Não Contados', ...sortedUnique];
  }, [processedItems, selectedWeight]);

  const weights = useMemo(() => {
    let list = processedItems;
    if (selectedFamily !== 'Todas' && selectedFamily !== 'Não Contados') {
      list = list.filter(item => item.familia === selectedFamily);
    }
    const unique = Array.from(new Set(list.map(item => Number(item.peso_unitario.toFixed(3))))) as number[];
    return ['Todos', ...unique.filter(w => w > 0).sort((a, b) => a - b)];
  }, [processedItems, selectedFamily]);

  // Handle cross-filter validation
  useEffect(() => {
    if (selectedFamily !== 'Todas' && selectedFamily !== 'Não Contados' && !families.includes(selectedFamily)) {
      setSelectedFamily('Todas');
    }
  }, [families, selectedFamily]);

  useEffect(() => {
    if (selectedWeight !== 'Todos' && !weights.includes(Number(Number(selectedWeight).toFixed(3)) as any)) {
      setSelectedWeight('Todos');
    }
  }, [weights, selectedWeight]);

  useEffect(() => {
    return () => {
      Object.values(countedGraceTimers.current).forEach(clearTimeout);
    };
  }, []);

  const updateQuantity = (produtoId: string, val: string | number) => {
    const num = typeof val === 'string' ? parseInt(val) : val;
    if (Number.isFinite(num) && num > 0) {
      setManualInactive(prev => {
        const next = new Set(prev);
        next.delete(produtoId);
        return next;
      });
    }
    const valores={...(draftRef.current?.valores||estoqueMap),[produtoId]:isNaN(num)?0:Math.max(0,num)};
    const tocados=new Set(draftRef.current?.tocados||[...touchedItems]);tocados.add(produtoId);
    if(clienteId)persistDraft(clienteId,valores,[...tocados]);
    setEstoqueMap(valores);setTouchedItems(tocados);

    if (selectedFamily === 'Não Contados') {
      if (countedGraceTimers.current[produtoId]) {
        clearTimeout(countedGraceTimers.current[produtoId]);
      }

      setCountedGraceItems(prev => new Set(prev).add(produtoId));
      countedGraceTimers.current[produtoId] = setTimeout(() => {
        setCountedGraceItems(prev => {
          const next = new Set(prev);
          next.delete(produtoId);
          return next;
        });
        delete countedGraceTimers.current[produtoId];
      }, 5000);
    }
  };

  const toggleProductActivity = async (produtoId: string) => {
    if (!clienteId || savingActivity) return;
    const inactive = !manualInactive.has(produtoId);
    const previous = manualInactive;
    setManualInactive(current => {
      const next = new Set(current);
      if (inactive) next.add(produtoId);
      else next.delete(produtoId);
      return next;
    });
    setSavingActivity(true);
    try {
      const previousCount = cacheData?.estoque.find(e => e.produto_id === produtoId);
      const result = await saveStockCount(clienteId, [{
        produto_id: produtoId,
        quantidade_atual: estoqueMap[produtoId] || 0,
        ultima_contagem: previousCount?.ultima_contagem,
        inativo_manualmente: inactive
      }]);
      if (result.error) throw new Error(result.error);
    } catch (error) {
      setManualInactive(previous);
      alert('Não foi possível salvar a alteração do item. Tente novamente.');
    } finally {
      setSavingActivity(false);
    }
  };

  const updatePedido = (produtoId: string, val: string | number) => {
    const num = typeof val === 'string' ? parseInt(val) : val;
    setPedidoMap(prev => ({
      ...prev,
      [produtoId]: isNaN(num) ? 0 : Math.max(0, num)
    }));
  };

  const totalPesoPedido = useMemo(() => {
    // Todo item do pedido conta, inclusive os que a lista filtrada nao mostra
    // (inativos, sem historico), para bater com a tela do pedido.
    return pesoTotalMapaVenda(pedidoMap, produtosMap);
  }, [pedidoMap, produtosMap]);

  const pesoRecompra28Dias = useMemo(() => {
    const today = new Date();
    return historico.reduce((total, sale) => {
      try {
        const daysSince = differenceInDays(today, parseISO(sale.faturamento));
        if (daysSince < 0 || daysSince > 28) return total;
        const produto = produtosMap[sale.produto_id]
          || produtos.find((item) => item.produto.toLocaleLowerCase('pt-BR') === sale.produtos?.toLocaleLowerCase('pt-BR'));
        return produto ? total + ((Number(sale.qtd) || 0) * (produto.peso_embalagem || 0)) : total;
      } catch {
        return total;
      }
    }, 0);
  }, [historico, produtosMap, produtos]);

  // Tabela liberada por acordo com o cliente (sem peso mínimo, até o limite de pedidos).
  const faixaAcordo = useMemo(
    () => tabelaDoAcordo(campanhasAtivas, clienteId, historico)?.faixa ?? null,
    [campanhasAtivas, clienteId, historico]
  );

  const totalValorPedido = useMemo(() => {
    const faixa = manualFaixa || maiorFaixa(getFaixaEfetiva(totalPesoPedido, pesoRecompra28Dias, null), faixaAcordo) as PrecoFaixa;
    return Object.entries(pedidoMap).reduce((total, [produtoId, quantity]) => {
      const produto = produtosMap[produtoId];
      const qty = Number(quantity) || 0;
      if (!produto || qty <= 0) return total;
      const unitPrice = calcularPrecoComDesconto(produto.custo_und, getValorUnitario(produto, faixa));
      return total + (unitPrice * qty * (produto.quant_embalagem || 1));
    }, 0);
  }, [pedidoMap, produtosMap, totalPesoPedido, pesoRecompra28Dias, manualFaixa, faixaAcordo]);

  const buildPedidoItemsList = () => {
    const itemsList: Array<{ produto_id: string, quantidade: number, tipo_operacao: string }> = [];

    Object.entries(pedidoMap).forEach(([prodId, qty]) => {
      const q = qty as number;
      if (q > 0) {
        itemsList.push({
          produto_id: prodId,
          quantidade: q,
          tipo_operacao: 'VENDA'
        });
      }
    });

    nonVendaItems.forEach(item => {
      if (item.quantidade > 0) {
        itemsList.push({
          produto_id: item.produto_id,
          quantidade: item.quantidade,
          tipo_operacao: item.tipo_operacao
        });
      }
    });

    return itemsList;
  };

  const savePedidoDraft = async (itemsList: Array<{ produto_id: string, quantidade: number, tipo_operacao: string }>) => {
    if (!clienteId) return;

    const saved = await readDraftLocally(`pedido_${clienteId}`);
    let dataToSave = { items: itemsList, prazo: '', obs: '', manualFaixa: null as string | null, startedAt: null as string | null, updatedAt: '' };

    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          itemsList = withDraftCampaigns(itemsList, readDraftCampaigns(parsed.items));
          dataToSave = { ...dataToSave, ...parsed, items: itemsList };
        }
      } catch (e) {
        console.error('Error parsing saved storage:', e);
      }
    }

    dataToSave.updatedAt = new Date().toISOString();
    saveDraftLocally(`pedido_${clienteId}`, JSON.stringify(dataToSave));

    if (itemsList.length === 0) {
      await deleteOpenOrder(clienteId);
      return;
    }

    await saveOpenOrder({
      cliente_id: clienteId,
      items: itemsList,
      prazo: dataToSave.prazo || null,
      obs: dataToSave.obs || null,
      manual_faixa: dataToSave.manualFaixa || null,
      desconto_extra: 0,
      started_at: dataToSave.startedAt || new Date().toISOString(),
      updated_at: new Date().toISOString()
    });
  };

  // Counts are written immediately in updateQuantity, not in a delayed render effect.

  useEffect(() => {
    if (isReady && clienteId) {
      const itemsList = buildPedidoItemsList();
      const hasSavedDraft = Boolean(localStorage.getItem(`pedido_${clienteId}`));

      if (itemsList.length > 0 || hasSavedDraft) {
        savePedidoDraft(itemsList);
      }
    }
  }, [pedidoMap, nonVendaItems, clienteId, isReady]);

  const handleClearAll = () => {
    setShowClearConfirm(true);
  };

  const confirmClearAll = () => {
    if(clienteId)persistDraft(clienteId,{},[]);
    setEstoqueMap({});setTouchedItems(new Set());setShowClearConfirm(false);
  };

  const handleSave = async () => {
    if (!clienteId) return;
    setSaving(true);

    try {
      await savePedidoDraft(buildPedidoItemsList());

      const touchedProductIds = new Set(touchedItems);
      const itemsToUpsert = Array.from(touchedProductIds).map(prodId => ({
        cliente_id: clienteId,
        produto_id: prodId,
        quantidade_atual: estoqueMap[prodId] || 0,
        ultima_contagem: format(new Date(), 'yyyy-MM-dd'),
        inativo_manualmente: manualInactive.has(prodId) && !(estoqueMap[prodId] > 0)
      }));

      if (itemsToUpsert.length === 0) {
        alert('Nenhuma contagem alterada para salvar.');
        setSaving(false);
        return;
      }

      // Use the offline-safe central save wrapper!
      const saveResult = await saveStockCount(clienteId, itemsToUpsert);

      if (saveResult.status !== 'synced') {
        const detail = saveResult.error ? `\n\nDetalhe: ${saveResult.error}` : '';
        alert(
          navigator.onLine === false
            ? 'Contagem salva neste dispositivo e aguardando conexão para sincronizar.'
            : `Não foi possível confirmar a contagem no Supabase. O rascunho foi preservado e a sincronização será tentada novamente.${detail}`
        );
        return;
      }

      // Finalize backup only after all official stock rows were confirmed.
      const revision=Math.max(Date.now()*1000,(draftRef.current?.revisao||0)+1);
      const finalized=await supabase.rpc('salvar_rascunho_contagem',{
        p_cliente_id:clienteId,p_valores:estoqueMap,p_tocados:[...touchedItems],
        p_revisao:revision,p_finalizado:true
      });
      const finalizedRow=Array.isArray(finalized.data)?finalized.data[0]:null;
      if(!finalized.error && finalizedRow?.finalizado === true && Number(finalizedRow.revisao)===revision){
        if(draftTimer.current)clearTimeout(draftTimer.current);
        draftTimer.current=null;
        draftRef.current={valores:estoqueMap,tocados:[],revisao:revision};
        pendingDraft.current=null;
        await clearStockDraft(clienteId);
      }else console.warn('[CONTAGEM] Backup remoto não finalizado; cópia local preservada.',finalized.error||finalizedRow);
      alert('Estoque atualizado com sucesso!');
      navigate(`/cliente/${clienteId}`);
    } catch (err) {
      console.error('Erro ao salvar estoque:', err);
      alert('Erro ao salvar estoque.');
    } finally {
      setSaving(false);
    }
  };

  const handleGoToPedido = () => {
    if (!clienteId) return;
    const itemsList = buildPedidoItemsList();

    // Opening the order is navigation, not an explicit delete action.
    // Preserve any existing order when this screen has no selected items.
    if (itemsList.length > 0) {
      // savePedidoDraft writes the local draft synchronously before awaiting
      // Supabase. Let offline synchronization continue without blocking navigation.
      void savePedidoDraft(itemsList).catch(error => {
        console.error('[CONTAGEM] Falha ao sincronizar rascunho ao abrir pedido:', error);
      });
    }

    navigate(`/pedido/novo/${clienteId}`);
  };
  const handleOpenExportModal = () => {
    setIsExportModalOpen(true);
  };

  const handleConfirmExportReport = async (chosenColumns: StockReportColumnId[], format: StockReportFormat) => {
    setSelectedReportColumns(chosenColumns);
    setSelectedReportFormat(format);
    setIsGeneratingPDF(true);

    // Give React a tick to update the hidden DOM with the chosen columns and format
    setTimeout(async () => {
      try {
        await executePDFExport(format);
        setIsExportModalOpen(false);
      } catch (err) {
        console.error('Erro ao exportar PDF:', err);
        alert('Erro ao exportar PDF.');
      } finally {
        setIsGeneratingPDF(false);
      }
    }, 150);
  };

  /** Versão do relatório para celular: um cartão por produto, com texto grande e uma coluna. */
  const renderMobileReportCards = (
    items: (typeof processedItems)[number][],
    activeCols: StockReportColumnId[]
  ) => (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      {items.map((item, idx) => {
        const currentStock = estoqueMap[item.produto_id] ?? 0;
        const isZeroStock = currentStock === 0;
        const ultEstoque = item.ultima_contagem_valor + item.qtd_ultimo_pedido;
        const venda = ultEstoque - currentStock;

        const fields: { key: string; label: string; value: number; color: string }[] = [];
        activeCols.forEach((colId) => {
          switch (colId) {
            case 'ult_contagem':
              fields.push({ key: colId, label: 'Últ. contagem', value: item.ultima_contagem_valor, color: '#525252' });
              break;
            case 'ult_pedido':
              fields.push({ key: colId, label: `Últ. pedido (${diasDesdeUltimoPedidoGlobal}d)`, value: item.qtd_ultimo_pedido, color: '#525252' });
              break;
            case 'ult_estoque':
              fields.push({ key: colId, label: 'Últ. estoque', value: ultEstoque, color: '#171717' });
              break;
            case 'contagem_atual':
              fields.push({ key: colId, label: 'Contagem atual', value: currentStock, color: '#171717' });
              break;
            case 'venda':
              fields.push({ key: colId, label: 'Venda', value: venda, color: venda !== 0 ? '#dc2626' : '#a3a3a3' });
              break;
            default:
              break;
          }
        });

        return (
          <div
            key={item.produto_id}
            style={{ padding: '10px 6px', borderBottom: '1px solid #f0f0f0', backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f9fafb' }}
          >
            {activeCols.includes('produto') && (
              <div style={{ fontSize: '16px', lineHeight: '20px', fontWeight: isZeroStock ? 900 : 700, color: isZeroStock ? '#dc2626' : '#171717', wordBreak: 'break-word' }}>
                {item.produto_nome}
              </div>
            )}
            {fields.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', marginTop: '5px' }}>
                {fields.map(field => (
                  <span key={field.key} style={{ fontSize: '13px', color: '#737373' }}>
                    {field.label}:{' '}
                    <strong style={{ fontSize: '15px', fontWeight: 900, color: field.color }}>{field.value}</strong>
                  </span>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const executePDFExport = async (format: StockReportFormat = 'desktop') => {
    if (!exportRef.current) return;
    const mobile = format === 'mobile';
    const captureWidth = mobile ? 420 : 800;
    const captureHeight = mobile ? 800 : 1130;

    try {
      if (document.fonts) {
        try {
          await document.fonts.ready;
        } catch (e) {
          // continue
        }
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await new Promise(resolve => setTimeout(resolve, 350));

      // Desktop: A4 em mm. Celular: página em px com proporção de tela de celular.
      const pdf = mobile
        ? new jsPDF({ orientation: 'portrait', unit: 'px', format: [captureWidth, captureHeight] })
        : new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

      const pages = exportRef.current?.querySelectorAll('.pdf-page');
      await waitForReportImages(exportRef.current);
      if (!pages || pages.length === 0) return;

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i] as HTMLElement;
        const canvas = await html2canvas(page, {
          scale: 2,
          useCORS: true,
          allowTaint: true,
          logging: false,
          backgroundColor: '#ffffff',
          windowWidth: captureWidth,
          windowHeight: captureHeight,
          scrollX: 0,
          scrollY: 0,
          x: 0,
          y: 0,
          width: captureWidth,
          height: captureHeight
        });

        const imgData = canvas.toDataURL('image/jpeg', 0.90);

        if (i > 0) pdf.addPage();

        if (mobile) {
          pdf.addImage(imgData, 'JPEG', 0, 0, captureWidth, Math.min((canvas.height * captureWidth) / canvas.width, captureHeight));
        } else {
          // A4 is 210mm x 297mm
          const imgWidth = 210;
          const imgHeight = (canvas.height * imgWidth) / canvas.width;
          pdf.addImage(imgData, 'JPEG', 0, 0, imgWidth, Math.min(imgHeight, 297));
        }
      }

      const pdfBlob = pdf.output('blob');
      const fileName = `contagem-${cliente?.cliente || 'cliente'}${mobile ? '-celular' : ''}-${new Date().toLocaleDateString().replace(/\//g, '-')}.pdf`;
      const file = new File([pdfBlob], fileName, { type: 'application/pdf' });

      // sharing logic
      const shareData = {
        files: [file],
        title: 'CONTAGEM ESTOQUE',
        text: `Contagem de estoque - ${cliente?.cliente}`
      };

      if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
        try {
          await navigator.share(shareData);
        } catch (shareErr) {
          if ((shareErr as Error).name !== 'AbortError') {
            pdf.save(fileName);
          }
        }
      } else {
        pdf.save(fileName);
      }
    } catch (err) {
      console.error('Erro ao exportar PDF:', err);
      throw err;
    }
  };

  const filteredItems = useMemo(() => {
    const startTime = performance.now();
    let result = processedItems;

    if (DEBUG_STOCK) {
      console.log(`[DEBUG_STOCK] Aplicando filtros na tela. Entrada = ${processedItems.length} itens`);
    }

    if (searchTerm.trim()) {
      const searchWords = searchTerm.toLowerCase().split(/\s+/).filter(Boolean);
      result = result.filter(item => {
        const productName = item.produto_nome.toLowerCase();
        return searchWords.every(word => productName.includes(word));
      });
      if (DEBUG_STOCK) {
        console.log(`[DEBUG_STOCK] Após filtro de busca ("${searchTerm}"): ${result.length} itens`);
      }
    }

    if (selectedFamily !== 'Todas') {
      if (selectedFamily === 'Não Contados') {
        result = result.filter(item =>
          estoqueMap[item.produto_id] === undefined ||
          estoqueMap[item.produto_id] === null ||
          countedGraceItems.has(item.produto_id)
        );
      } else {
        result = result.filter(item => item.familia === selectedFamily);
      }
      if (DEBUG_STOCK) {
        console.log(`[DEBUG_STOCK] Após filtro de família ("${selectedFamily}"): ${result.length} itens`);
      }
    }

    if (selectedWeight !== 'Todos') {
      const targetWeight = Number(selectedWeight);
      result = result.filter(item => Math.abs(item.peso_unitario - targetWeight) < 0.001);
      if (DEBUG_STOCK) {
        console.log(`[DEBUG_STOCK] Após filtro de peso ("${selectedWeight}"): ${result.length} itens`);
      }
    }

    if (DEBUG_STOCK) {
      console.log(`[DEBUG_STOCK] Filtros aplicados em ${(performance.now() - startTime).toFixed(2)}ms. Entregando ${result.length} itens para renderização.`);
    }

    console.log(`[CONTAGEM] Total de itens recebidos: ${processedItems.length} | Filtros aplicados - busca: "${searchTerm}", família: "${selectedFamily}", peso: "${selectedWeight}" | Total exibido na tela: ${result.length}`);

    return result;
  }, [processedItems, searchTerm, selectedFamily, selectedWeight, estoqueMap, countedGraceItems]);

  // Auto-enable inactive display if all loaded products are inactive
  useEffect(() => {
    if (isReady && processedItems.length > 0) {
      const hasActive = processedItems.some(item => item.ativo);
      if (!hasActive && !showInactive) {
        console.log("[CONTAGEM] Nenhum produto ativo encontrado. Ativando exibição de inativos automaticamente.");
        setShowInactive(true);
      }
    }
  }, [isReady, processedItems, showInactive]);

  // Audit logs for client verification as requested
  useEffect(() => {
    if (!clienteId || !cliente || !isReady) return;
    
    const clientName = cliente?.cliente || 'Carregando...';
    const totalProducts = produtos.length;
    const totalHist = historico.length;
    const totalEstoque = cacheData?.estoque?.length || 0;
    const baseListCount = processedItems.length;
    const activeFilterCount = processedItems.filter(item => item.ativo).length;
    const inactiveFilterCount = processedItems.length; // showInactive includes all base list items
    
    // Search filter count
    const searchWords = searchTerm.toLowerCase().split(/\s+/).filter(Boolean);
    const afterSearchCount = processedItems.filter(item => {
      if (!searchTerm.trim()) return true;
      const productName = item.produto_nome.toLowerCase();
      return searchWords.every(word => productName.includes(word));
    }).length;

    // Category filter count
    const afterCategoryCount = processedItems.filter(item => {
      if (selectedFamily === 'Todas') return true;
      if (selectedFamily === 'Não Contados') {
        return estoqueMap[item.produto_id] === undefined ||
          estoqueMap[item.produto_id] === null ||
          countedGraceItems.has(item.produto_id);
      }
      return item.familia === selectedFamily;
    }).length;

    // Weight filter count
    const afterWeightCount = processedItems.filter(item => {
      if (selectedWeight === 'Todos') return true;
      return Math.abs(item.peso_unitario - Number(selectedWeight)) < 0.001;
    }).length;

    const finalCount = filteredItems.length;

    console.log(`=== AUDITORIA DE CONTAGEM DE ESTOQUE ===`);
    console.log(`1. clienteId recebido pela tela: ${clienteId}`);
    console.log(`2. Nome do cliente carregado: ${clientName}`);
    console.log(`3. Quantidade de produtos carregados da tabela de produtos: ${totalProducts}`);
    console.log(`4. Quantidade de registros em hist_vendas: ${totalHist}`);
    console.log(`5. Quantidade de registros em estoque_cliente: ${totalEstoque}`);
    console.log(`6. Quantidade de produtos após montar a lista base: ${baseListCount}`);
    console.log(`7. Quantidade após aplicar filtro de ativos: ${activeFilterCount}`);
    console.log(`8. Quantidade após aplicar filtro de inativos: ${inactiveFilterCount}`);
    console.log(`9. Quantidade após aplicar filtro de busca: ${afterSearchCount}`);
    console.log(`10. Quantidade após aplicar filtro de categoria: ${afterCategoryCount}`);
    console.log(`11. Quantidade após aplicar filtro de peso: ${afterWeightCount}`);
    console.log(`12. Quantidade final entregue para renderização: ${finalCount}`);
    console.log(`13. Quantidade efetivamente renderizada no DOM: ${finalCount}`);
    console.log(`========================================`);
  }, [
    clienteId, 
    cliente, 
    produtos, 
    historico, 
    cacheData, 
    processedItems, 
    filteredItems, 
    searchTerm, 
    selectedFamily, 
    selectedWeight, 
    estoqueMap,
    isReady
  ]);

  if (loading || !isReady) return <StockCountSkeleton />;

  const isOverdueGlobal = diasDesdeUltimoPedidoGlobal > mediaCicloGlobal;

  return (
    <div className="min-h-screen pb-2 flex flex-col gap-3">
      <div
        role="status"
        aria-live="polite"
        className={cn(
          "flex items-center gap-2 self-start rounded-full border px-3 py-1 text-xs font-medium transition-colors",
          draftState==='synced' && "border-emerald-200 bg-emerald-50 text-emerald-800",
          (draftState==='pending' || draftState==='syncing' || draftState==='restoring') && "border-neutral-200 bg-white text-neutral-600",
          draftState==='offline' && "border-amber-200 bg-amber-50 text-amber-900",
          draftState==='error' && "border-red-200 bg-red-50 text-red-800"
        )}
      >
        <span className={cn(
          "h-1.5 w-1.5 shrink-0 rounded-full",
          draftState==='synced' && "bg-emerald-500",
          (draftState==='pending' || draftState==='syncing' || draftState==='restoring') && "bg-neutral-400 animate-pulse",
          draftState==='offline' && "bg-amber-500",
          draftState==='error' && "bg-red-500"
        )} />
        {draftState==='synced'
          ? 'Salvo na nuvem'
          : draftState==='pending' || draftState==='syncing'
            ? 'Salvando…'
            : draftState==='offline'
              ? 'Salvo neste aparelho · envia quando a internet voltar'
              : draftState==='error'
                ? 'Não foi possível salvar a contagem. Não feche esta tela.'
                : 'Carregando contagem…'}
      </div>
      {/* Spreadsheet Header */}
      <div className="bg-white rounded-xl border border-neutral-200 shadow-sm">
        <div className="w-full px-3 py-2 md:px-4 md:py-3">
          {/* Desktop/Tablet Header */}
          <div className="hidden md:grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_auto] gap-x-4 gap-y-3 mb-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2 min-w-0">
              <button onClick={() => navigate(-1)} aria-label="Voltar" className="flex h-9 w-9 items-center justify-center rounded-lg border border-neutral-200 text-neutral-700 hover:bg-neutral-50 transition-colors shrink-0">
                <ArrowLeft size={18} />
              </button>
              <h1 className="text-base font-semibold tracking-tight text-neutral-900 flex-1 basis-[calc(100%-2.75rem)] lg:basis-0 leading-tight truncate min-w-0">
                {cliente?.cliente}
              </h1>
              <div className="flex items-center divide-x divide-neutral-200 shrink-0 rounded-lg border border-neutral-200 bg-neutral-50 py-1.5">
                <div className="px-3 text-center">
                  <span className="text-[11px] font-medium text-neutral-500 block leading-none">Últ. pedido</span>
                  <span className={cn("mt-1 block text-sm font-semibold tabular-nums", isOverdueGlobal ? "text-red-600" : "text-neutral-900")}>
                    {diasDesdeUltimoPedidoGlobal}d
                  </span>
                </div>
                <div className="px-3 text-center">
                  <span className="text-[11px] font-medium text-neutral-500 block leading-none">Ciclo</span>
                  <span className="mt-1 block text-sm font-semibold tabular-nums text-neutral-900">
                    {mediaCicloGlobal}d
                  </span>
                </div>
                <div className="px-3 text-center">
                  <span className="text-[11px] font-medium text-neutral-500 block leading-none">Peso pedido</span>
                  <span className="mt-1 block text-sm font-semibold tabular-nums text-neutral-900 whitespace-nowrap">
                    {formatWeight(totalPesoPedido)}
                  </span>
                </div>
                <div className="px-3 text-center">
                  <span className="text-[11px] font-medium text-neutral-500 block leading-none">Valor pedido</span>
                  <span className="mt-1 block text-sm font-semibold tabular-nums text-neutral-900 whitespace-nowrap">
                    {formatCurrency(totalValorPedido)}
                  </span>
                </div>
              </div>
            </div>

            <div className="row-span-2 flex items-center justify-end gap-2 shrink-0">
              <button 
                id="stock-count-export-pdf-desktop-btn"
                onClick={handleOpenExportModal}
                className="w-10 h-10 flex items-center justify-center bg-white text-neutral-600 rounded-lg shadow-sm border border-neutral-300 hover:bg-neutral-50 transition-all active:scale-95"
                title="Exportar PDF"
              >
                <Share2 size={20} />
              </button>
              <button 
                onClick={handleSave}
                disabled={saving}
                className="w-10 h-10 flex items-center justify-center bg-white text-neutral-600 rounded-lg shadow-sm border border-neutral-300 hover:bg-neutral-50 disabled:opacity-50 transition-all active:scale-95"
                title={saving ? 'Salvando...' : 'Salvar Contagem'}
              >
                <Save size={20} />
              </button>
              <button 
                onClick={handleGoToPedido}
                className="h-10 px-3.5 flex items-center justify-center gap-2 bg-orange-600 text-white text-sm font-semibold rounded-lg shadow-sm border border-orange-600 hover:bg-orange-700 transition-all active:scale-95"
                title="Ir para Pedido"
              >
                <ShoppingCart size={18} />
                Pedido
              </button>
              <button 
                onClick={() => navigate(`/cliente/${clienteId}`)}
                className="w-10 h-10 flex items-center justify-center bg-white text-neutral-600 rounded-lg shadow-sm border border-neutral-300 hover:bg-neutral-50 transition-all active:scale-95"
                title="Ficha do cliente"
              >
                <Home size={20} />
              </button>
            </div>

            <div className="relative min-w-0">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
              <input 
                type="text" 
                placeholder="Buscar produto..."
                className="w-full pl-9 pr-8 bg-white rounded-lg outline-none text-sm text-neutral-900 border border-neutral-300 shadow-sm focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 transition-all h-10"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 p-0.5 transition-colors"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {/* Mobile Header */}
          <div className="flex md:hidden flex-col gap-2 mb-2">
            <div className="flex items-center gap-1">
              <button onClick={() => navigate(-1)} aria-label="Voltar" className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-700 hover:bg-neutral-100 transition-colors shrink-0">
                <ArrowLeft size={18} />
              </button>
              <h1 className="text-sm font-semibold text-neutral-900 flex-1 leading-tight line-clamp-1">
                {cliente?.cliente}
              </h1>
              <button 
                id="stock-count-export-pdf-mobile-btn"
                onClick={handleOpenExportModal}
                className="w-8 h-8 flex items-center justify-center bg-white text-neutral-700 rounded-lg border border-neutral-300 hover:bg-neutral-50 transition-all active:scale-95 shrink-0"
                title="Exportar PDF"
              >
                <Share2 size={17} />
              </button>
              <button 
                onClick={handleSave}
                disabled={saving}
                className="w-8 h-8 flex items-center justify-center bg-white text-neutral-600 rounded-lg border border-neutral-300 hover:bg-neutral-50 disabled:opacity-50 transition-all active:scale-95 shrink-0"
                title={saving ? 'Salvando...' : 'Salvar Contagem'}
              >
                <Save size={17} />
              </button>
              <button 
                onClick={handleGoToPedido}
                className="w-8 h-8 flex items-center justify-center bg-orange-600 text-white rounded-lg border border-orange-600 hover:bg-orange-700 transition-all active:scale-95 shrink-0"
                title="Ir para Pedido"
              >
                <ShoppingCart size={17} />
              </button>
              <button 
                onClick={() => navigate(`/cliente/${clienteId}`)}
                className="w-8 h-8 flex items-center justify-center bg-white text-neutral-600 rounded-lg border border-neutral-300 hover:bg-neutral-50 transition-all active:scale-95 shrink-0"
                title="Ficha do cliente"
              >
                <Home size={17} />
              </button>
            </div>

            <div className="grid grid-cols-4 bg-neutral-50 py-1.5 rounded-lg border border-neutral-200 text-center divide-x divide-neutral-200">
              <div>
                <p className="text-[10px] font-medium text-neutral-500 leading-none">Últ. pedido</p>
                <p className={cn("mt-1 text-xs font-semibold tabular-nums leading-tight", isOverdueGlobal ? "text-red-600" : "text-neutral-900")}>
                  {diasDesdeUltimoPedidoGlobal}d
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-neutral-500 leading-none">Ciclo médio</p>
                <p className="mt-1 text-xs font-semibold tabular-nums text-neutral-900 leading-tight">
                  {mediaCicloGlobal}d
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-neutral-500 leading-none">Peso pedido</p>
                <p className="mt-1 text-xs font-semibold tabular-nums text-neutral-900 leading-tight">
                  {formatWeight(totalPesoPedido)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium text-neutral-500 leading-none">Valor pedido</p>
                <p className="mt-1 text-xs font-semibold tabular-nums text-neutral-900 leading-tight whitespace-nowrap">
                  {formatCurrency(totalValorPedido)}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-1 md:space-y-0">
            <div className="relative md:hidden">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400" size={15} />
              <input 
                type="text" 
                placeholder="Buscar produto..."
                className="w-full pl-8 pr-7 bg-white rounded-lg outline-none text-base sm:text-sm text-neutral-900 border border-neutral-300 focus:border-orange-500 focus:ring-2 focus:ring-orange-500/20 transition-all h-9"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 p-0.5 transition-colors"
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <div className="flex flex-nowrap items-center justify-start md:justify-end gap-0.5 md:gap-1.5 w-full min-w-0 pb-0.5">
              <div className="flex bg-neutral-100 p-0.5 rounded-lg border border-neutral-200 shrink-0 h-8 md:h-9">
                <button
                  onClick={() => setViewMode('contagem')}
                  className={cn(
                    "px-2 md:px-4 rounded-md text-[11px] md:text-xs font-semibold transition-all cursor-pointer whitespace-nowrap text-center",
                    viewMode === 'contagem' ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500 hover:text-neutral-800"
                  )}
                >
                  Contagem
                </button>
                <button
                  onClick={() => setViewMode('pedido')}
                  className={cn(
                    "px-2 md:px-4 rounded-md text-[11px] md:text-xs font-semibold transition-all cursor-pointer whitespace-nowrap text-center",
                    viewMode === 'pedido' ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500 hover:text-neutral-800"
                  )}
                >
                  Pedido
                </button>
              </div>

              <div className="relative shrink-0">
                <button
                  onClick={() => setIsActionsMenuOpen(open => !open)}
                  className={cn(
                    "flex h-8 md:h-9 items-center gap-1 rounded-lg border px-2 md:px-3 text-[11px] md:text-xs font-semibold transition-colors",
                    isActionsMenuOpen || showInactive || showAverages
                      ? "border-neutral-900 bg-neutral-900 text-white"
                      : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"
                  )}
                  aria-expanded={isActionsMenuOpen}
                  aria-haspopup="menu"
                >
                  <MoreHorizontal size={14} />
                  Ações
                </button>

                {isActionsMenuOpen && (
                  <div className="absolute right-0 top-9 z-[130] w-56 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-xl" role="menu">
                    <button
                      onClick={() => {
                        setIsActionsMenuOpen(false);
                        handleClearAll();
                      }}
                      className="flex h-11 w-full items-center gap-3 px-3 text-left text-sm font-bold text-red-600 hover:bg-red-50"
                      role="menuitem"
                    >
                      <Trash2 size={17} />
                      Limpar contagem
                    </button>
                    <button
                      onClick={() => {
                        setShowInactive(value => !value);
                        setIsActionsMenuOpen(false);
                      }}
                      className="flex h-11 w-full items-center gap-3 px-3 text-left text-sm font-bold text-neutral-800 hover:bg-neutral-50"
                      role="menuitem"
                    >
                      {showInactive ? <EyeOff size={17} /> : <Eye size={17} />}
                      {showInactive ? 'Ocultar inativos' : 'Exibir inativos'}
                    </button>
                    <button
                      onClick={() => {
                        setShowAverages(value => !value);
                        setIsActionsMenuOpen(false);
                      }}
                      className="flex h-11 w-full items-center gap-3 px-3 text-left text-sm font-bold text-neutral-800 hover:bg-neutral-50"
                      role="menuitem"
                    >
                      <BarChart3 size={17} />
                      {showAverages ? 'Ocultar média' : 'Média'}
                    </button>
                  </div>
                )}
              </div>

              <div className="relative shrink-0">
                <select
                  value={selectedWeight}
                  onChange={(e) => setSelectedWeight(e.target.value)}
                  className="w-[58px] sm:w-[70px] md:w-auto pl-1.5 md:pl-2 pr-4 md:pr-5 h-8 md:h-9 bg-white rounded-lg outline-none text-[11px] md:text-xs font-semibold text-neutral-700 appearance-none border border-neutral-300 cursor-pointer md:max-w-[100px] truncate"
                >
                  {weights.map(w => (
                    <option key={w} value={w}>
                      {w === 'Todos' ? 'Emb: TD' : formatWeight(Number(w))}
                    </option>
                  ))}
                </select>
                <div className="absolute right-1 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                  <TrendingDown size={11} />
                </div>
              </div>

              <div className="relative min-w-0 flex-1 md:flex-none">
                <select
                  value={selectedFamily}
                  onChange={(e) => setSelectedFamily(e.target.value)}
                  className="w-full md:w-auto pl-1.5 md:pl-2 pr-4 md:pr-5 h-8 md:h-9 bg-white rounded-lg outline-none text-[11px] md:text-xs font-semibold text-neutral-700 appearance-none border border-neutral-300 cursor-pointer md:max-w-[135px] truncate"
                >
                  {families.map(f => (
                    <option key={f} value={f}>{f === 'Todas' ? 'Fam: Todas' : f}</option>
                  ))}
                </select>
                <div className="absolute right-1 top-1/2 -translate-y-1/2 pointer-events-none text-neutral-400">
                  <Package size={11} />
                </div>
              </div>
          </div>
        </div>
      </div>
      </div>
      <div className="w-full px-1 mt-1 flex-1 flex flex-col min-h-0">
        {filteredItems.length === 0 ? (
          <div className="w-full bg-white rounded-lg shadow-sm border border-neutral-200 p-8 md:p-12 text-center flex flex-col items-center justify-center space-y-4">
            <div className="w-16 h-16 bg-orange-50 rounded-full flex items-center justify-center text-orange-600">
              <Package size={32} />
            </div>
            <div className="max-w-md space-y-2">
              <h3 className="text-base font-black text-neutral-800">
                {processedItems.length === 0 
                  ? "Sem Histórico de Compras" 
                  : !showInactive && processedItems.some(item => !item.ativo)
                    ? "Nenhum Produto Ativo Encontrado"
                    : "Nenhum Item Encontrado"}
              </h3>
              <p className="text-xs text-neutral-500 leading-relaxed">
                {processedItems.length === 0 
                  ? "Este cliente não possui histórico de compras recente ou faturamento qualificado para contagem de estoque." 
                  : !showInactive && processedItems.some(item => !item.ativo)
                    ? "Nenhum produto ativo foi encontrado para este cliente dentro do ciclo de 365 dias. Existem produtos inativos disponíveis."
                    : "Nenhum produto atendeu aos critérios de busca ou filtros selecionados."}
              </p>
            </div>
            
            <div className="flex flex-wrap gap-2 justify-center pt-2">
              {processedItems.length > 0 && !showInactive && processedItems.some(item => !item.ativo) && (
                <button
                  onClick={() => setShowInactive(true)}
                  className="px-4 py-2 bg-orange-600 text-white rounded-lg text-xs font-black shadow-sm hover:bg-orange-700 active:scale-95 transition-all cursor-pointer"
                >
                  Exibir Produtos Inativos
                </button>
              )}
              {(searchTerm || selectedFamily !== 'Todas' || selectedWeight !== 'Todos') && (
                <button
                  onClick={() => {
                    setSearchTerm('');
                    setSelectedFamily('Todas');
                    setSelectedWeight('Todos');
                  }}
                  className="px-4 py-2 bg-neutral-100 text-neutral-700 rounded-lg text-xs font-black border border-neutral-200 hover:bg-neutral-200 active:scale-95 transition-all cursor-pointer"
                >
                  Limpar Filtros
                </button>
              )}
              <button
                onClick={() => navigate('/clientes')}
                className="px-4 py-2 bg-neutral-800 text-white rounded-lg text-xs font-black hover:bg-neutral-700 active:scale-95 transition-all cursor-pointer"
              >
                Voltar aos Clientes
              </button>
            </div>
          </div>
        ) : (
          <>
            {/* Spreadsheet Table Container */}
            <div className="flex bg-white rounded-xl shadow-sm border border-neutral-200 flex-col overflow-hidden max-h-[80vh] min-h-[300px] w-full">
          <div className="overflow-y-auto overflow-x-hidden flex-1 w-full">
            <div className="w-full">
              <div 
                className={cn(
                  "grid bg-neutral-50 border-b border-neutral-200 text-[10px] md:text-[11px] font-semibold text-neutral-500 uppercase tracking-wide sticky top-0 z-10",
                  gridCols
                )}
              >
                {viewMode === 'contagem' && (
                  <>
                    <div className="px-1.5 border-r border-neutral-200 flex items-center h-9">Produto</div>
                    <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Ult.<br/>Cont.</div>
                    <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Ult.<br/>Ped.</div>
                    <div className="p-0.5 border-r border-neutral-300 text-center flex items-center justify-center h-9">Qtd</div>
                    <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9">Est.</div>
                    <div className="p-0.5 border-r border-neutral-300 text-center flex items-center justify-center h-9 leading-none">Ideal</div>
                    {showAverages && (
                      <>
                        <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Méd.<br/>Qtd</div>
                        <div className="p-0.5 text-center flex items-center justify-center h-9 leading-none">Méd.<br/>Dias</div>
                      </>
                    )}
                  </>
                )}

                {viewMode === 'pedido' && (
                  <>
                    <div className="px-1.5 border-r border-neutral-200 flex items-center h-9">Produto</div>
                    <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Ult.<br/>Cont.</div>
                    <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Ult.<br/>Ped.</div>
                    <div className="p-0.5 border-r border-neutral-300 text-center flex items-center justify-center h-9">Qtd</div>
                    <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Est.</div>
                    <div className="p-0.5 border-r border-neutral-300 text-center flex items-center justify-center h-9 leading-none">Ideal</div>
                    {showAverages && (
                      <>
                        <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Méd.<br/>Qtd</div>
                        <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center h-9 leading-none">Méd.<br/>Dias</div>
                      </>
                    )}
                    <div className="p-0.5 text-center flex items-center justify-center h-9">Pedido</div>
                  </>
                )}
              </div>

              <div className="divide-y divide-neutral-100 relative z-0">
              {filteredItems.map((item) => {
                const isTouched = touchedItems.has(item.produto_id);
                const isBelowIdeal = item.estoque_ideal > 0;
                const isZeroStock = item.quantidade_atual === 0;
                const isLastOrder = item.dias_ult_compra === diasDesdeUltimoPedidoGlobal;

                const rowStyle = isTouched 
                  ? (isZeroStock ? "text-red-600 font-black" : isBelowIdeal ? "font-black text-neutral-900" : "text-neutral-900 font-bold")
                  : "text-neutral-800 font-normal";

                return (
                  <div 
                    key={item.produto_id} 
                    className={cn(
                       "grid items-stretch text-[12px] md:text-[13px] transition-colors cursor-pointer even:bg-neutral-50",
                      gridCols,
                      rowStyle,
                      "hover:bg-orange-50/30"
                    )}
                    onClick={() => setSelectedProductHistory(item)}
                  >
                    {viewMode === 'contagem' && (
                      <>
                        <div className="px-1.5 py-1 border-r border-neutral-100 flex items-center min-h-10 leading-tight min-w-0">
                          <div className="min-w-0">
                          <span className="block font-medium text-[12px] md:text-[13px] whitespace-normal break-words line-clamp-2 md:line-clamp-none">{item.produto_nome}</span>
                          {loansByProduct.has(item.produto_id) && <button type="button"
                            onClick={event => { event.stopPropagation(); setSelectedProductHistory(item); }}
                            aria-label={`${loansByProduct.get(item.produto_id)!.quantidade.toLocaleString('pt-BR')} unidades emprestadas para outros clientes. Ver detalhes`}
                            className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-200">
                            <AlertTriangle size={12} className="shrink-0" />
                            {loansByProduct.get(item.produto_id)!.quantidade.toLocaleString('pt-BR')}
                          </button>}
                          </div>
                        </div>
                        <div className="p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] opacity-70">
                          {item.ultima_contagem_valor}
                        </div>
                        <div className={cn(
                          "p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px]",
                          item.dias_ult_compra > 180 
                            ? "text-red-600 font-black bg-red-50/50" 
                            : isLastOrder
                              ? "font-semibold text-neutral-950"
                              : "text-neutral-400 font-normal opacity-70"
                        )}>
                          {item.dias_ult_compra}
                        </div>
                        <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] opacity-70">
                          {item.qtd_ult_compra}
                        </div>
                        <div className={cn(
                          "p-0.5 border-r border-neutral-100 flex items-center justify-center gap-0.5 min-h-10",
                          isBelowIdeal ? "bg-red-50/30" : ""
                        )} onClick={(e) => e.stopPropagation()}>
                          <button 
                            onClick={() => updateQuantity(item.produto_id, (estoqueMap[item.produto_id] || 0) - 1)}
                            className="w-7 h-7 flex items-center justify-center bg-white border border-neutral-300 rounded-md text-neutral-600 hover:bg-neutral-50 active:scale-90 transition-transform cursor-pointer shrink-0"
                          >
                            <Minus size={12} />
                          </button>
                          <input 
                            type="number" 
                            inputMode="numeric"
                            pattern="[0-9]*"
                            className={cn(
                              "w-8 md:w-9 h-7 border rounded-md text-center font-semibold tabular-nums outline-none focus:ring-1 focus:ring-orange-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none text-[11px] md:text-[12px]",
                              isBelowIdeal ? "bg-red-50 border-red-200 text-red-700" : "bg-white border-neutral-300 text-neutral-900"
                            )}
                            value={estoqueMap[item.produto_id] ?? ''}
                            onChange={(e) => updateQuantity(item.produto_id, e.target.value)}
                          />
                          <button 
                            onClick={() => updateQuantity(item.produto_id, (estoqueMap[item.produto_id] || 0) + 1)}
                            className="w-7 h-7 flex items-center justify-center bg-neutral-200 border border-neutral-300 rounded-md text-neutral-800 hover:bg-neutral-300 active:scale-90 transition-transform cursor-pointer shrink-0"
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                        <div className={cn(
                          "p-0.5 border-r border-neutral-200 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px]",
                          isBelowIdeal ? "text-red-600 font-black bg-red-50/30" : "font-bold"
                        )}>
                          {item.estoque_ideal}
                        </div>
                        {showAverages && (
                          <>
                            <div className="p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] text-neutral-500">
                              {item.media_qtd}
                            </div>
                            <div className="p-0.5 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] text-neutral-500">
                              {item.media_ciclo}
                            </div>
                          </>
                        )}
                      </>
                    )}

                    {viewMode === 'pedido' && (
                      <>
                        <div className="px-1.5 py-1 border-r border-neutral-100 flex items-center min-h-10 leading-tight min-w-0">
                          <div className="min-w-0">
                          <span className="block font-medium text-[12px] md:text-[13px] whitespace-normal break-words line-clamp-2 md:line-clamp-none">{item.produto_nome}</span>
                          {loansByProduct.has(item.produto_id) && <button type="button"
                            onClick={event => { event.stopPropagation(); setSelectedProductHistory(item); }}
                            aria-label={`${loansByProduct.get(item.produto_id)!.quantidade.toLocaleString('pt-BR')} unidades emprestadas para outros clientes. Ver detalhes`}
                            className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-200">
                            <AlertTriangle size={12} className="shrink-0" />
                            {loansByProduct.get(item.produto_id)!.quantidade.toLocaleString('pt-BR')}
                          </button>}
                          </div>
                        </div>
                        <div className="p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] opacity-70">
                          {item.ultima_contagem_valor}
                        </div>
                        <div className={cn(
                          "p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px]",
                          item.dias_ult_compra > 180 
                            ? "text-red-600 font-black bg-red-50/50" 
                            : isLastOrder
                              ? "font-semibold text-neutral-950"
                              : "text-neutral-400 font-normal opacity-70"
                        )}>
                          {item.dias_ult_compra}
                        </div>
                        <div className="p-0.5 border-r border-neutral-200 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] opacity-70">
                          {item.qtd_ult_compra}
                        </div>
                        <div className="p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] font-bold text-orange-700 bg-orange-50/40">
                          {estoqueMap[item.produto_id] ?? 0}
                        </div>
                        <div className={cn(
                          "p-0.5 border-r border-neutral-200 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px]",
                          isBelowIdeal ? "text-red-600 font-black bg-red-50/30" : "font-bold"
                        )}>
                          {item.estoque_ideal}
                        </div>
                        {showAverages && (
                          <>
                            <div className="p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] text-neutral-500">
                              {item.media_qtd}
                            </div>
                            <div className="p-0.5 border-r border-neutral-100 text-center flex items-center justify-center min-h-10 text-[11px] md:text-[12px] text-neutral-500">
                              {item.media_ciclo}
                            </div>
                          </>
                        )}
                        <div className="p-0.5 flex items-center justify-center gap-0.5 min-h-10" onClick={(e) => e.stopPropagation()}>
                          <button 
                            onClick={() => updatePedido(item.produto_id, (pedidoMap[item.produto_id] || 0) - 1)}
                            className="w-7 h-7 flex items-center justify-center bg-white border border-green-200 rounded text-green-600 hover:bg-green-50 active:scale-90 transition-transform cursor-pointer shrink-0"
                          >
                            <Minus size={12} />
                          </button>
                          <input 
                            type="number" 
                            inputMode="numeric"
                            pattern="[0-9]*"
                            className="w-8 md:w-9 bg-green-50 border border-green-100 rounded py-0.5 text-center font-black text-green-700 outline-none focus:ring-1 focus:ring-green-500 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none text-[11px] md:text-[12px]"
                            value={pedidoMap[item.produto_id] || ''}
                            onChange={(e) => updatePedido(item.produto_id, e.target.value)}
                          />
                          <button 
                            onClick={() => updatePedido(item.produto_id, (pedidoMap[item.produto_id] || 0) + 1)}
                            className="w-7 h-7 flex items-center justify-center bg-green-600 border border-green-700 rounded text-white hover:bg-green-700 active:scale-90 transition-transform cursor-pointer shrink-0"
                          >
                            <Plus size={12} />
                          </button>
                        </div>
                      </>
                    )}

                  </div>
                );
              })}
            </div>
          </div>
        </div>
        </div>
      </>
    )}
  </div>


      <AnimatePresence>
        {showClearConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm"
          >
            <motion.div
              initial={{ y: 16, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 16, opacity: 0 }}
              className="w-full max-w-sm rounded-lg bg-white p-5 shadow-2xl border border-neutral-200"
            >
              <h3 className="text-base font-black text-neutral-900">Zerar contagem</h3>
              <p className="mt-2 text-sm font-medium text-neutral-600">Tem certeza que deseja zerar toda a contagem? Os itens lançados no pedido serão preservados.</p>
              <div className="mt-5 flex gap-3">
                <button
                  onClick={() => setShowClearConfirm(false)}
                  className="flex-1 rounded-xl border border-neutral-200 bg-white px-4 py-2.5 text-sm font-black text-neutral-700 transition-colors hover:bg-neutral-50"
                >
                  Cancelar
                </button>
                <button
                  onClick={confirmClearAll}
                  className="flex-1 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-black text-white transition-colors hover:bg-red-700"
                >
                  Limpar contagem
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* History Modal */}
      <AnimatePresence>
        {selectedProductHistory && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="bg-white rounded-lg shadow-xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[80vh]"
            >
              <div className="p-4 border-b border-neutral-100 flex items-center justify-between bg-neutral-50">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-lg bg-orange-100 flex items-center justify-center text-orange-600">
                    <FileText size={20} />
                  </div>
                  <div>
                    <h3 className="font-black text-neutral-800 leading-tight">Histórico de Compra</h3>
                    <p className="text-xs font-bold text-neutral-500 uppercase">{selectedProductHistory.produto_nome}</p>
                  </div>
                </div>
                <button 
                  onClick={() => setSelectedProductHistory(null)}
                  className="p-2 hover:bg-neutral-200 rounded-full transition-colors text-neutral-400"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="flex-1 overflow-auto p-4">
                {loansByProduct.has(selectedProductHistory.produto_id) && (() => {
                  const outside = loansByProduct.get(selectedProductHistory.produto_id)!;
                  return <section className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950" aria-label="Estoque emprestado">
                    <h4 className="flex items-center gap-2 text-sm font-bold"><AlertTriangle size={18} />
                      {outside.quantidade.toLocaleString('pt-BR')} un. emprestadas para outros clientes
                    </h4>
                    <p className="mt-2 text-sm">Ao preencher Est., informe o estoque físico mais as unidades emprestadas. Exemplo: 1 na loja + 1 emprestada = 2 na contagem.</p>
                    <p className="mt-1 text-xs">A quantidade fora não é somada automaticamente. Se já a incluiu na contagem, não some novamente.</p>
                    <ul className="mt-3 space-y-1 text-sm">
                      {outside.emprestimos.map(loan => <li key={loan.id} className="flex justify-between gap-3 rounded bg-white/70 p-2">
                        <span>{clientes.find(c => c.id === loan.cliente_destino_id)?.cliente || loan.cliente_destino_nome || 'Cliente de destino'}</span>
                        <strong className="shrink-0">{Number(loan.quantidade).toLocaleString('pt-BR')} un.</strong>
                      </li>)}
                    </ul>
                  </section>;
                })()}
                <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
                  <div>
                    <p className="text-sm font-bold text-neutral-800">Item ativo na contagem</p>
                  </div>
                  <button type="button" role="switch" aria-checked={!manualInactive.has(selectedProductHistory.produto_id)}
                    aria-label="Item ativo na contagem" disabled={savingActivity}
                    onClick={() => toggleProductActivity(selectedProductHistory.produto_id)}
                    className={cn('relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-50',
                      manualInactive.has(selectedProductHistory.produto_id) ? 'bg-neutral-400' : 'bg-orange-600')}>
                    <span className={cn('absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-transform',
                      manualInactive.has(selectedProductHistory.produto_id) ? 'left-1' : 'left-6')} />
                  </button>
                </div>
                <table className="w-full min-w-[550px] md:min-w-0 text-left border-collapse">
                  <thead>
                    <tr className="text-[10px] font-black text-neutral-400 uppercase tracking-wider border-b border-neutral-100">
                      <th className="pb-2 px-2">Data</th>
                      <th className="pb-2 px-2 text-center">Qtd</th>
                      <th className="pb-2 px-2 text-center">Peso Total</th>
                      <th className="pb-2 px-2 text-right">Valor Pago</th>
                      <th className="pb-2 px-2 text-center">Pedido</th>
                      <th className="pb-2 px-2 text-center">xDt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-50">
                    {(() => {
                      const productVendas = historico
                        .filter(h => h.produto_id === selectedProductHistory.produto_id)
                        .sort((a, b) => new Date(b.faturamento).getTime() - new Date(a.faturamento).getTime());

                      return productVendas.map((venda) => {
                        const unitPrice = (venda["r$_total"] / venda.qtd) / selectedProductHistory.quant_embalagem;
                        const totalOrderWeight = orderWeightByDay[venda.faturamento] || 0;

                        return (
                          <tr key={venda.id} className="text-xs hover:bg-neutral-50 transition-colors">
                            <td className="py-3 px-2 font-bold text-neutral-700">
                              {format(parseISO(venda.faturamento), 'dd/MM/yyyy')}
                            </td>
                            <td className="py-3 px-2 text-center font-medium text-neutral-600">
                              {venda.qtd * selectedProductHistory.quant_embalagem} un
                            </td>
                            <td className="py-3 px-2 text-center text-neutral-500">
                              {formatWeight(venda.qtd * selectedProductHistory.peso)}
                            </td>
                            <td className="py-3 px-2 text-right font-bold text-neutral-800">
                              {formatCurrency(unitPrice)}
                            </td>
                            <td className="py-3 px-2 text-center">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-orange-100 text-orange-600">
                                {formatWeight(totalOrderWeight)}
                              </span>
                            </td>
                            <td className="py-3 px-2 text-center">
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-neutral-100 text-neutral-600">
                                {venda.xdt || 0}
                              </span>
                            </td>
                          </tr>
                        );
                      });
                    })()}
                  </tbody>
                </table>
              </div>

              <div className="p-4 bg-neutral-50 border-t border-neutral-100 flex justify-end">
                <button 
                  onClick={() => setSelectedProductHistory(null)}
                  className="px-6 py-2 bg-neutral-800 text-white rounded-lg font-black text-xs uppercase tracking-widest hover:bg-neutral-700 transition-colors"
                >
                  Fechar
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Hidden Export View - Professional A4 Format */}
<div 
  ref={exportRef}
  style={{ 
    position: 'fixed', 
    left: '-9999px', 
    top: '0px',
    width: `${reportPageWidth}px`,
    color: '#171717',
    backgroundColor: '#ffffff',
    zIndex: -999,
    pointerEvents: 'none' 
  }}
>
  {(() => {
    // Balanced pagination (celular: cartões maiores, menos itens por página)
    const p1Limit = isMobileReport ? 5 : 22;
    const pInterLimit = isMobileReport ? 8 : 26;

    const chunks: (typeof processedItems)[] = [];
    const total = processedItems.length;

    if (total <= p1Limit) {
      chunks.push(processedItems);
    } else if (total <= p1Limit + pInterLimit) {
      // Balanced 2-page distribution
      let p1Count = Math.ceil(total * 0.52);
      if (p1Count > p1Limit) p1Count = p1Limit;
      chunks.push(processedItems.slice(0, p1Count));
      chunks.push(processedItems.slice(p1Count));
    } else {
      let remaining = [...processedItems];
      const firstChunk = remaining.slice(0, p1Limit);
      chunks.push(firstChunk);
      remaining = remaining.slice(p1Limit);

      while (remaining.length > 0) {
        if (remaining.length <= pInterLimit) {
          chunks.push(remaining);
          remaining = [];
        } else if (remaining.length <= pInterLimit * 2) {
          const midCount = Math.ceil(remaining.length / 2);
          chunks.push(remaining.slice(0, midCount));
          chunks.push(remaining.slice(midCount));
          remaining = [];
        } else {
          chunks.push(remaining.slice(0, pInterLimit));
          remaining = remaining.slice(pInterLimit);
        }
      }
    }

    if (chunks.length === 0) {
      chunks.push([]);
    }

    return chunks.map((chunk, pageIdx) => (
      <div 
        key={pageIdx}
        className="pdf-page"
        style={{
          width: `${reportPageWidth}px`,
          minHeight: `${reportPageHeight}px`,
          height: `${reportPageHeight}px`,
          boxSizing: 'border-box',
          overflow: 'hidden',
          padding: isMobileReport ? '20px 18px' : '36px 40px',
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
            <h1 style={{ margin: 0, fontSize: '22px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '-0.02em', color: '#171717' }}>Contagem de Estoque</h1>
            <div style={{ marginTop: '4px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>Data: {new Date().toLocaleDateString('pt-BR')}</span>
              <span style={{ fontSize: '11px', color: '#d4d4d4' }}>•</span>
              <span style={{ fontSize: '11px', fontWeight: 600, color: '#525252' }}>Últ. Pedido: {diasDesdeUltimoPedidoGlobal} dias</span>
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
          <div style={{ display: 'grid', gridTemplateColumns: isMobileReport ? '1fr' : '1fr 1fr', gap: isMobileReport ? '10px' : '16px', marginBottom: '18px' }}>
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

        {/* Table */}
        <div style={{ flex: 1, minHeight: 0 }}>
          {(() => {
            const activeReportColumns = STOCK_REPORT_COLUMNS
              .map(col => col.id)
              .filter(colId => selectedReportColumns.includes(colId));

            if (isMobileReport) return renderMobileReportCards(chunk, activeReportColumns);

            return (
              <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                <thead>
                  <tr style={{ backgroundColor: '#171717', color: '#ffffff' }}>
                    {activeReportColumns.map((colId, cIdx) => {
                      const isFirst = cIdx === 0;
                      const isLast = cIdx === activeReportColumns.length - 1;

                      switch (colId) {
                        case 'produto':
                          return (
                            <th key="col-produto" style={{ padding: '9px 12px', textAlign: 'left', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', borderTopLeftRadius: isFirst ? '6px' : undefined, color: '#ffffff' }}>
                              Produto
                            </th>
                          );
                        case 'ult_contagem':
                          return (
                            <th key="col-ult_contagem" style={{ padding: '9px 8px', textAlign: 'center', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#ffffff' }}>
                              Ult. Contagem
                            </th>
                          );
                        case 'ult_pedido':
                          return (
                            <th key="col-ult_pedido" style={{ padding: '9px 8px', textAlign: 'center', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#ffffff' }}>
                              Ult. Pedido ({diasDesdeUltimoPedidoGlobal}d)
                            </th>
                          );
                        case 'ult_estoque':
                          return (
                            <th key="col-ult_estoque" style={{ padding: '9px 8px', textAlign: 'center', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', borderRight: '1px solid #404040', color: '#ffffff' }}>
                              Ult. Estoque
                            </th>
                          );
                        case 'contagem_atual':
                          return (
                            <th key="col-contagem_atual" style={{ padding: '9px 8px', textAlign: 'center', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', color: '#ffffff' }}>
                              Contagem Atual
                            </th>
                          );
                        case 'venda':
                          return (
                            <th key="col-venda" style={{ padding: '9px 8px', textAlign: 'center', fontSize: '9px', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.08em', borderTopRightRadius: isLast ? '6px' : undefined, color: '#ffffff' }}>
                              Venda
                            </th>
                          );
                        default:
                          return null;
                      }
                    })}
                  </tr>
                </thead>
                <tbody>
                  {chunk.map((item, idx) => {
                    const currentStock = estoqueMap[item.produto_id] ?? 0;
                    const isZeroStock = currentStock === 0;
                    const ultEstoque = item.ultima_contagem_valor + item.qtd_ultimo_pedido;
                    const venda = ultEstoque - currentStock;

                    return (
                      <tr key={item.produto_id} style={{ backgroundColor: idx % 2 === 0 ? '#ffffff' : '#f9fafb', borderBottom: '1px solid #f0f0f0' }}>
                        {activeReportColumns.map((colId) => {
                          switch (colId) {
                            case 'produto':
                              return (
                                <td 
                                  key="cell-produto"
                                  style={{ padding: '7px 12px', fontSize: '11px', fontWeight: isZeroStock ? 900 : 700, lineHeight: '14px', color: isZeroStock ? '#dc2626' : '#171717', wordBreak: 'break-word' }}
                                >
                                  {item.produto_nome}
                                </td>
                              );
                            case 'ult_contagem':
                              return (
                                <td key="cell-ult_contagem" style={{ padding: '7px 8px', fontSize: '11px', textAlign: 'center', fontWeight: 500, color: '#525252' }}>
                                  {item.ultima_contagem_valor}
                                </td>
                              );
                            case 'ult_pedido':
                              return (
                                <td key="cell-ult_pedido" style={{ padding: '7px 8px', fontSize: '11px', textAlign: 'center', fontWeight: 500, color: '#525252' }}>
                                  {item.qtd_ultimo_pedido}
                                </td>
                              );
                            case 'ult_estoque':
                              return (
                                <td key="cell-ult_estoque" style={{ padding: '7px 8px', fontSize: '11px', textAlign: 'center', fontWeight: 700, borderRight: '1px solid #e5e5e5', color: '#171717' }}>
                                  {ultEstoque}
                                </td>
                              );
                            case 'contagem_atual':
                              return (
                                <td 
                                  key="cell-contagem_atual"
                                  style={{ 
                                    padding: '7px 8px', 
                                    fontSize: '11px', 
                                    textAlign: 'center', 
                                    fontWeight: 900,
                                    backgroundColor: isZeroStock ? 'rgba(254, 226, 226, 0.5)' : 'rgba(255, 247, 237, 0.4)', 
                                    color: isZeroStock ? '#dc2626' : '#171717'
                                  }}
                                >
                                  {currentStock}
                                </td>
                              );
                            case 'venda':
                              return (
                                <td 
                                  key="cell-venda"
                                  style={{ padding: '7px 8px', fontSize: '11px', textAlign: 'center', fontWeight: 900, color: venda > 0 ? '#dc2626' : (venda < 0 ? '#dc2626' : '#a3a3a3') }}
                                >
                                  {venda}
                                </td>
                              );
                            default:
                              return null;
                          }
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            );
          })()}
        </div>

        {/* Footer */}
        <div style={{ marginTop: 'auto', paddingTop: '10px', borderTop: '1px solid #f0f0f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '9px', fontWeight: 700, color: '#737373' }}>
          <p style={{ margin: 0, letterSpacing: '0.08em', textTransform: 'uppercase' }}>MAICON OLIVEIRA REPRESENTAÇÕES</p>
          <p style={{ margin: 0, fontStyle: 'italic' }}>Documento sem validade fiscal</p>
          <p style={{ margin: 0 }}>Página {pageIdx + 1} de {chunks.length}</p>
        </div>
      </div>
    ));
  })()}
</div>

      {/* Modal de Configuração e Compartilhamento de Relatório */}
      <ExportReportModal
        isOpen={isExportModalOpen}
        onClose={() => {
          if (!isGeneratingPDF) {
            setIsExportModalOpen(false);
          }
        }}
        onConfirm={handleConfirmExportReport}
        isGenerating={isGeneratingPDF}
      />
    </div>
  );
}
