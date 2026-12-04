import React, { useEffect, useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  ArrowLeft, 
  Search,
  Save,
  Target,
  CalendarDays,
  Loader2,
  CheckCircle2,
  ChevronDown,
  AlertCircle,
  Trash2,
  TrendingDown,
  TrendingUp,
  X
} from 'lucide-react';
import { Cliente, Produto, HistVenda } from '../types';
import { supabase } from '../lib/supabase';
import { cn, deduplicateSales, formatWeight } from '../lib/utils';
import { 
  startOfMonth, 
  endOfMonth, 
  isWithinInterval, 
  parseISO, 
  format, 
  getDate, 
  getDaysInMonth,
  differenceInDays,
  subMonths
} from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { classifySaleRecord } from '../lib/salesClassifier';
import { ActionButton, PageHeader } from '../components/ui/AppChrome';
import { useDataManager } from '../lib/dataManager';
import { getPurchaseCycle } from '../lib/purchaseCycle';
import { calculateOpenOrderGoalWeights, OpenOrderGoalRecord } from '../lib/openOrderGoals';

import { MOCK_CLIENTES, MOCK_PRODUTOS, MOCK_HISTORICO } from '../lib/mockData';

export function MetasPage() {
  const navigate = useNavigate();
  const {
    clientes: cachedClientes,
    produtos: cachedProdutos,
    metas: cachedMetas,
    hist_vendas: cachedHistorico
  } = useDataManager();
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [produtos, setProdutos] = useState<Produto[]>([]);
  const [historico, setHistorico] = useState<HistVenda[]>([]);
  const [openOrders, setOpenOrders] = useState<OpenOrderGoalRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<{ id: string, success: boolean } | null>(null);
  const [startDate, setStartDate] = useState<string>(() => {
    const saved = localStorage.getItem('metas_start_date');
    return saved || format(startOfMonth(new Date()), 'yyyy-MM-dd');
  });
  const [deadlineDate, setDeadlineDate] = useState<string>(() => {
    const saved = localStorage.getItem('metas_deadline_date');
    return saved || format(endOfMonth(new Date()), 'yyyy-MM-dd');
  });

  useEffect(() => {
    localStorage.setItem('metas_start_date', startDate);
  }, [startDate]);

  useEffect(() => {
    localStorage.setItem('metas_deadline_date', deadlineDate);
  }, [deadlineDate]);
  const [sortConfig, setSortConfig] = useState<{ key: string, direction: 'asc' | 'desc' } | null>({ key: 'cliente', direction: 'asc' });
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  // O resumo sempre abre recolhido: barra e cabeçalho bastam no dia a dia.
  const [summaryOpen, setSummaryOpen] = useState(false);

  const resetAgendaVisitsToPending = async () => {
    try {
      const { data: visitasData, error: visitasError } = await supabase
        .from('agenda_visitas')
        .select('id, status, clientes!inner(ativo)')
        .eq('clientes.ativo', true);

      if (visitasError) throw visitasError;

      const pendingVisitIds = (visitasData || [])
        .filter(visita => visita.id && visita.status !== 'pendente')
        .map(visita => visita.id);

      if (pendingVisitIds.length === 0) return;

      const updatedAt = new Date().toISOString();
      for (let i = 0; i < pendingVisitIds.length; i += 100) {
        const batch = pendingVisitIds.slice(i, i + 100);
        const { error } = await supabase
          .from('agenda_visitas')
          .update({ status: 'pendente', updated_at: updatedAt })
          .in('id', batch);

        if (error) throw error;
      }
    } catch (err) {
      console.error('Erro ao redefinir visitas para pendente ao alterar janela de metas:', err);
    }
  };

  const handleStartDateChange = (value: string) => {
    if (value === startDate) return;
    setStartDate(value);
    if (value) void resetAgendaVisitsToPending();
  };

  const handleDeadlineDateChange = (value: string) => {
    if (value === deadlineDate) return;
    setDeadlineDate(value);
    if (value) void resetAgendaVisitsToPending();
  };

  useEffect(() => {
    async function loadData() {
      try {
        setLoading(true);
        const applyLocalData = () => {
          const localClientes = (cachedClientes.length > 0 ? cachedClientes : MOCK_CLIENTES).map(c => ({
            ...c,
            meta: cachedMetas[c.id] || c.meta || 0
          }));

          setClientes(localClientes);
          setProdutos(cachedProdutos.length > 0 ? cachedProdutos : MOCK_PRODUTOS);
          setHistorico(cachedHistorico.length > 0 ? deduplicateSales(cachedHistorico) : MOCK_HISTORICO);
        };

        applyLocalData();

        if (navigator.onLine === false) return;
        
        // Load Clientes
        const { data: cData } = await supabase.from('clientes').select('*').order('cliente');
        
        // Load Metas
        const { data: mData } = await supabase.from('metas').select('cliente_id, meta');
        
        const metasMap: Record<string, number> = {};
        if (mData) {
          mData.forEach(m => metasMap[m.cliente_id] = m.meta);
        }

        const finalClientes = (cData && cData.length > 0 ? cData : MOCK_CLIENTES).map(c => ({
          ...c,
          meta: metasMap[c.id] || 0
        }));

        setClientes(finalClientes);

        // Load Produtos
        const { data: pData } = await supabase.from('produtos').select('*');
        setProdutos(pData && pData.length > 0 ? pData : MOCK_PRODUTOS);

        // Load Historico (last 12 months for better averages)
        const twelveMonthsAgo = subMonths(new Date(), 12);
        
        // Usar o historico local (sincronizado pelo DataManager) quando houver;
        // so buscar no banco se o aparelho ainda nao tiver copia.
        const twelveMonthsAgoDate = twelveMonthsAgo.toISOString().slice(0, 10);
        const hData = cachedHistorico.length > 0
          ? cachedHistorico.filter(h => !!h.faturamento && String(h.faturamento).slice(0, 10) >= twelveMonthsAgoDate)
          : (await supabase
              .from('hist_vendas')
              .select('*')
              .gte('faturamento', twelveMonthsAgo.toISOString())).data;

        if (hData) {
          const uniqueMap = new Map();
          hData.forEach((h: HistVenda) => {
            const key = `${h.faturamento}-${h.cliente_id}-${h.produto_id || h.produtos}-${h.qtd}-${h["r$_total"]}`;
            if (!uniqueMap.has(key)) {
              uniqueMap.set(key, h);
            }
          });
          setHistorico(Array.from(uniqueMap.values()) as HistVenda[]);
        } else {
          setHistorico(MOCK_HISTORICO);
        }
      } catch (err) {
        console.error('Erro ao carregar metas:', err);
        if (cachedClientes.length === 0 && cachedProdutos.length === 0 && cachedHistorico.length === 0) {
          setClientes(MOCK_CLIENTES);
          setProdutos(MOCK_PRODUTOS);
          setHistorico(MOCK_HISTORICO);
        }
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, [cachedClientes, cachedProdutos, cachedMetas, cachedHistorico]);

  useEffect(() => {
    if (navigator.onLine === false) return;
    let active = true;

    const loadOpenOrders = async () => {
      const { data, error } = await supabase
        .from('pedidos_em_aberto')
        .select('cliente_id, items');
      if (error) {
        console.error('Erro ao carregar pedidos em aberto nas metas:', error);
        return;
      }
      if (active) setOpenOrders((data || []) as OpenOrderGoalRecord[]);
    };

    void loadOpenOrders();
    const channel = supabase
      .channel('metas-pedidos-em-aberto')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pedidos_em_aberto' }, loadOpenOrders)
      .subscribe();

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, []);

  const handleUpdateMeta = async (clienteId: string, newMeta: number) => {
    try {
      setSavingId(clienteId);
      setSaveStatus(null);

      // Use upsert to save to 'metas' table
      const { error } = await supabase
        .from('metas')
        .upsert({ 
          cliente_id: clienteId, 
          meta: newMeta 
        }, { onConflict: 'cliente_id' });

      if (error) throw error;

      setClientes(prev => prev.map(c => c.id === clienteId ? { ...c, meta: newMeta } : c));
      setSaveStatus({ id: clienteId, success: true });
      
      setTimeout(() => setSaveStatus(null), 3000);
    } catch (err) {
      console.error('Erro ao atualizar meta:', err);
      setSaveStatus({ id: clienteId, success: false });
    } finally {
      setSavingId(null);
    }
  };

  const commitMeta = (clienteId: string, current: number, raw: string) => {
    const val = parseFloat(raw.replace(',', '.'));
    const next = raw.trim() === '' ? 0 : val;
    if (!isNaN(next) && next !== current) void handleUpdateMeta(clienteId, next);
  };

  const handleClearAllMetas = async () => {
    try {
      setLoading(true);
      const activeIds = stats.tableData.map(c => c.id);
      
      // Delete from 'metas' table to clear
      const { error } = await supabase
        .from('metas')
        .delete()
        .in('cliente_id', activeIds);

      if (error) throw error;

      setClientes(prev => prev.map(c => 
        activeIds.includes(c.id) ? { ...c, meta: 0 } : c
      ));
      setShowClearConfirm(false);
    } catch (err) {
      console.error('Erro ao zerar metas:', err);
    } finally {
      setLoading(false);
    }
  };

  const produtosMap = useMemo(() => {
    const map: Record<string, Produto> = {};
    produtos.forEach(p => map[p.id] = p);
    return map;
  }, [produtos]);

  const stats = useMemo(() => {
    const now = new Date();
    const start = parseISO(startDate);
    const end = parseISO(deadlineDate);
    const totalDays = Math.max(1, differenceInDays(end, start) + 1);
    const daysPassed = Math.max(1, differenceInDays(now, start) + 1);

    const currentMonthVendas = historico.filter(h => {
      const date = parseISO(h.faturamento);
      return isWithinInterval(date, { start, end });
    });

    const activeClientes = clientes.filter(c => c.ativo);
    const metaTotal = activeClientes.reduce((acc, c) => acc + (c.meta || 0), 0);
    
    let faturadoTotal = 0;
    const faturadoPorCliente: Record<string, number> = {};

    currentMonthVendas.forEach(v => {
      if (!classifySaleRecord(v).entraMetas) return;
      const prod = produtosMap[v.produto_id];
      if (!prod) return;
      const weight = v.qtd * (prod.peso_embalagem || 0);
      faturadoTotal += weight;
      faturadoPorCliente[v.cliente_id] = (faturadoPorCliente[v.cliente_id] || 0) + weight;
    });

    const todayKey = format(now, 'yyyy-MM-dd');
    const includesCurrentBusiness = todayKey >= startDate && todayKey <= deadlineDate;
    const openOrderWeights = includesCurrentBusiness
      ? calculateOpenOrderGoalWeights(openOrders, produtosMap)
      : { byClient: {} as Record<string, number>, total: 0 };
    const realizadoTotal = faturadoTotal + openOrderWeights.total;

    const percentualAtual = metaTotal > 0 ? (realizadoTotal / metaTotal) * 100 : 0;
    const esperadoPercent = totalDays > 0 ? Math.min(100, (daysPassed / totalDays) * 100) : 0;
    const diasDecorridos = Math.min(totalDays, daysPassed);
    // Dias restantes contando hoje; 0 depois do prazo final.
    const diasRestantes = Math.max(0, Math.min(totalDays, differenceInDays(end, now) + 1));
    const faltaMeta = Math.max(0, metaTotal - realizadoTotal);
    const ritmoNecessario = diasRestantes > 0 ? faltaMeta / diasRestantes : faltaMeta;
    const projetadoHoje = metaTotal * (esperadoPercent / 100);
    const gapTotal = realizadoTotal - projetadoHoje;

    // Table Data
    const tableData = activeClientes.map(c => {
      const clienteVendas = historico.filter(h => h.cliente_id === c.id);
      
      // Med 6: Average weight per month over last 6 completed months (excluding current month)
      const firstDayOfCurrentMonth = startOfMonth(now);
      const sixMonthsAgo = startOfMonth(subMonths(now, 6));
      
      const last6MonthsVendas = clienteVendas.filter(v => {
        const date = parseISO(v.faturamento);
        return date >= sixMonthsAgo && date < firstDayOfCurrentMonth && classifySaleRecord(v).entraMetas;
      });

      const weightTotal6Meses = last6MonthsVendas.reduce((acc, v) => {
        const prod = produtosMap[v.produto_id];
        return acc + (v.qtd * (prod?.peso_embalagem || 0));
      }, 0);
      const med6 = weightTotal6Meses / 6;
      
      const purchaseCycle = getPurchaseCycle(clienteVendas, now);
      const medDias = purchaseCycle.cycleDays;
      const diasUltPedido = purchaseCycle.elapsedDays;

      const faturadoMes = faturadoPorCliente[c.id] || 0;
      const abertoMes = openOrderWeights.byClient[c.id] || 0;
      const vendMes = faturadoMes + abertoMes;
      const gapCliente = purchaseCycle.gap;

      return {
        ...c,
        med6,
        medDias,
        ultPed: diasUltPedido,
        gap: gapCliente,
        vend: vendMes,
        faturado: faturadoMes,
        aberto: abertoMes
      };
    });

    return {
      metaTotal,
      realizadoTotal,
      faturadoTotal,
      abertoTotal: openOrderWeights.total,
      percentualAtual,
      projetadoHoje,
      gapTotal,
      esperadoPercent,
      totalDays,
      diasDecorridos,
      diasRestantes,
      faltaMeta,
      ritmoNecessario,
      tableData
    };
  }, [historico, clientes, produtosMap, openOrders, startDate, deadlineDate]);

  const handleSort = (key: string) => {
    setSortConfig(prev => {
      if (prev?.key === key) {
        return { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: 'desc' };
    });
  };

  const sortedAndFilteredData = useMemo(() => {
    const searchWords = searchTerm.toLowerCase().split(' ').filter(word => word.length > 0);
    
    let data = stats.tableData.filter(c => {
      if (searchWords.length === 0) return true;
      
      const targetString = `${c.cliente} ${c.cidade || ''}`.toLowerCase();
      return searchWords.every(word => targetString.includes(word));
    });

    if (sortConfig) {
      data = [...data].sort((a, b) => {
        const aValue = a[sortConfig.key as keyof typeof a];
        const bValue = b[sortConfig.key as keyof typeof b];

        if (aValue === undefined || bValue === undefined) return 0;
        
        if (typeof aValue === 'string' && typeof bValue === 'string') {
          return sortConfig.direction === 'asc' 
            ? aValue.localeCompare(bValue)
            : bValue.localeCompare(aValue);
        }

        if (typeof aValue === 'number' && typeof bValue === 'number') {
          return sortConfig.direction === 'asc' 
            ? aValue - bValue
            : bValue - aValue;
        }

        return 0;
      });
    }

    return data;
  }, [stats.tableData, searchTerm, sortConfig]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-orange-600"></div>
        <p className="text-neutral-500 font-medium">Carregando planilha de metas...</p>
      </div>
    );
  }

  return (
    <div data-mobile-density="compact" className="flex flex-col space-y-3 pb-4 md:h-[calc(100vh-100px)]">
      <PageHeader
        title="Gestão de Metas"
        subtitle={format(new Date(), 'MMMM yyyy', { locale: ptBR })}
        icon={<Target />}
        className="flex-row items-start justify-between gap-3 pb-3 [&>div:last-child]:self-start"
        actions={
          <ActionButton onClick={() => navigate(-1)} variant="secondary" size="sm" icon={<ArrowLeft />}>
            Voltar
          </ActionButton>
        }
      />

      {/* Executive Summary: cabeçalho + barra sempre visíveis; toque abre/fecha os detalhes */}
      <div className="w-full min-w-0 overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-sm">
        <button
          type="button"
          onClick={() => setSummaryOpen(open => !open)}
          aria-expanded={summaryOpen}
          aria-controls="metas-resumo-detalhes"
          className="block w-full p-3 text-left transition-colors hover:bg-neutral-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orange-500"
        >
          <GoalPace
            realizado={stats.realizadoTotal}
            pretendido={stats.projetadoHoje}
            meta={stats.metaTotal}
            percentualAtual={stats.percentualAtual}
            esperadoPercent={stats.esperadoPercent}
            gap={stats.gapTotal}
            open={summaryOpen}
          />
        </button>

        {summaryOpen && (
          <div
            id="metas-resumo-detalhes"
            className="grid min-w-0 grid-cols-1 gap-3 border-t border-neutral-100 p-3 lg:grid-cols-[minmax(0,1fr)_270px]"
          >
            <div className="grid min-w-0 grid-cols-[repeat(2,minmax(0,1fr))] gap-2 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
              <SummaryMetric label="Faturado" value={formatKg(stats.faturadoTotal)} />
              <SummaryMetric label="Em aberto" value={formatKg(stats.abertoTotal)} />
              <SummaryMetric label="Falta p/ meta" value={formatKg(stats.faltaMeta)} />
              <SummaryMetric
                label="Ritmo necessário"
                value={`${formatKg(stats.ritmoNecessario)}/dia`}
                hint={stats.diasRestantes > 0 ? `${stats.diasRestantes} ${stats.diasRestantes === 1 ? 'dia restante' : 'dias restantes'}` : 'prazo encerrado'}
              />
            </div>

            <div className="min-w-0 rounded-lg border border-neutral-200 bg-neutral-50 p-2 lg:w-[270px] lg:justify-self-end">
              <div className="mb-1.5 flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wide text-neutral-400">
                <CalendarDays size={13} />
                Janela
                <span className="ml-auto font-semibold normal-case tracking-normal text-neutral-500 tabular-nums">
                  Dia {stats.diasDecorridos} de {stats.totalDays}
                </span>
              </div>
              <div className="grid min-w-0 grid-cols-[repeat(2,minmax(0,1fr))] gap-1.5">
                <label className="block">
                  <span className="sr-only">Inicio</span>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => handleStartDateChange(e.target.value)}
                    className="h-8 w-full rounded-md border border-neutral-200 bg-white px-1.5 text-xs font-bold text-neutral-800 outline-none transition-colors hover:border-neutral-300 focus:border-orange-500"
                  />
                </label>
                <label className="block">
                  <span className="sr-only">Prazo Final</span>
                  <input
                    type="date"
                    value={deadlineDate}
                    onChange={(e) => handleDeadlineDateChange(e.target.value)}
                    className="h-8 w-full rounded-md border border-neutral-200 bg-white px-1.5 text-xs font-bold text-neutral-800 outline-none transition-colors hover:border-neutral-300 focus:border-orange-500"
                  />
                </label>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Search and Filters */}
      <div className="flex w-full flex-col gap-2 md:flex-row md:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={16} />
            <input
              type="text"
              placeholder="Buscar cliente ou cidade..."
              className="w-full pl-9 pr-9 py-1.5 bg-white border border-neutral-200 rounded-lg shadow-sm focus:ring-2 focus:ring-orange-500 outline-none text-sm"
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
          <button 
            onClick={() => setShowClearConfirm(true)}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-transparent text-red-400 transition-colors hover:border-red-100 hover:bg-red-50 hover:text-red-600"
            title="Zerar todas as metas"
          >
            <Trash2 size={14} />
          </button>
        </div>
        <div className="shrink-0 text-xs font-medium text-neutral-500 md:text-right">
          Exibindo {sortedAndFilteredData.length} clientes
        </div>
      </div>

      {/* Confirmation Modal */}
      {showClearConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 animate-in fade-in zoom-in duration-200">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-neutral-900">Confirmar Limpeza</h3>
              <button onClick={() => setShowClearConfirm(false)} className="p-1 hover:bg-neutral-100 rounded-full">
                <X size={20} />
              </button>
            </div>
            <p className="text-neutral-600 mb-6">
              Tem certeza que deseja zerar todas as metas dos clientes ativos? Esta ação não pode ser desfeita.
            </p>
            <div className="flex gap-3">
              <button 
                onClick={() => setShowClearConfirm(false)}
                className="flex-1 px-4 py-2 border border-neutral-200 rounded-lg font-bold text-neutral-600 hover:bg-neutral-50 transition-colors"
              >
                Cancelar
              </button>
              <button 
                onClick={handleClearAllMetas}
                className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-bold hover:bg-red-700 transition-colors"
              >
                Sim, Limpar Tudo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Spreadsheet Table */}
      <div className="mobile-card-table bg-white rounded-lg border border-neutral-200 shadow-sm overflow-hidden p-2 md:min-h-0 md:flex-1 md:overflow-y-auto md:p-0">
        <table className="w-full text-left border-separate border-spacing-0">
          <thead className="sticky top-0 z-20">
            <tr className="bg-neutral-50 text-[10px] font-bold uppercase text-neutral-500">
              <th 
                className="px-3 py-3 border-r border-b border-neutral-200 sticky left-0 bg-neutral-50 z-30 cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('cliente')}
              >
                Clientes
              </th>
              <th 
                className="w-14 px-1 py-3 border-r border-b border-neutral-200 text-right cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('med6')}
              >
                Med. 6
              </th>
              <th 
                className="w-14 px-1 py-3 border-r border-b border-neutral-200 text-center cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('medDias')}
              >
                Méd Dias
              </th>
              <th 
                className="w-14 px-1 py-3 border-r border-b border-neutral-200 text-center cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('ultPed')}
              >
                Últ Ped
              </th>
              <th 
                className="w-16 px-1 py-3 border-r border-b border-neutral-200 text-right cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('gap')}
              >
                PRÓX PED
              </th>
              <th 
                className="w-20 px-2 py-3 border-r border-b border-neutral-200 text-right cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('meta')}
              >
                Meta (KG)
              </th>
              <th 
                className="w-16 px-2 py-3 border-b border-neutral-200 text-right cursor-pointer hover:bg-neutral-100 transition-colors"
                onClick={() => handleSort('vend')}
              >
                Vend
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {sortedAndFilteredData.map((row) => (
              <tr key={row.id} className="hover:bg-neutral-50 transition-colors group">
                <td className="mobile-compact-row" colSpan={7}>
                  <div className="mobile-compact-line">
                    <button onClick={() => navigate(`/cliente/${row.id}`, { state: { fromMetas: true } })} className="mobile-compact-primary text-left">{row.cliente}</button>
                    <span
                      className="shrink-0 whitespace-nowrap text-xs tabular-nums text-neutral-500"
                      title={`Faturado: ${row.faturado.toFixed(1)} kg | Em aberto: ${row.aberto.toFixed(1)} kg`}
                    >
                      <span className={cn('font-black', goalTone(row.vend, row.meta).text)}>{formatKg(row.vend, false)}</span>
                      {' / '}
                      <input
                        key={`${row.id}-${row.meta}`}
                        type="number"
                        inputMode="decimal"
                        aria-label={`Meta de ${row.cliente} em kg`}
                        placeholder="—"
                        defaultValue={row.meta || ''}
                        onBlur={(e) => commitMeta(row.id, row.meta, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                        className="w-11 rounded border-b border-dashed border-neutral-300 bg-transparent px-0.5 text-right text-xs font-semibold tabular-nums text-neutral-700 outline-none placeholder:font-normal placeholder:text-neutral-400 focus:border-solid focus:border-orange-500 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                      />
                      {' kg'}
                      {(savingId === row.id || saveStatus?.id === row.id) && (
                        <span className="ml-1 inline-flex align-middle">
                          {savingId === row.id ? (
                            <Loader2 size={11} className="animate-spin text-orange-500" />
                          ) : saveStatus?.success ? (
                            <CheckCircle2 size={11} className="text-green-500" />
                          ) : (
                            <AlertCircle size={11} className="text-red-500" />
                          )}
                        </span>
                      )}
                    </span>
                  </div>
                  {row.meta > 0 && (
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-neutral-100" aria-hidden>
                      <div
                        className={cn('h-full rounded-full', goalTone(row.vend, row.meta).bar)}
                        style={{ width: `${Math.min(100, (row.vend / row.meta) * 100)}%` }}
                      />
                    </div>
                  )}
                  <div className="mobile-compact-line">
                    <span className="mobile-compact-secondary">
                      Últ. {row.ultPed}d · Ciclo {row.medDias || '—'}d · {formatKg(row.med6)}/mês
                    </span>
                    <NextOrderBadge gap={row.gap} />
                  </div>
                </td>
                <td data-label="Cliente" data-mobile-summary data-mobile-title className="px-3 py-3 border-r border-b border-neutral-100 font-bold text-neutral-800 text-[12px] sticky left-0 bg-white group-hover:bg-neutral-50 z-10 leading-tight">
                  <button 
                    onClick={() => navigate(`/cliente/${row.id}`, { state: { fromMetas: true } })}
                    className="text-left hover:text-orange-600 transition-colors"
                  >
                    {row.cliente}
                  </button>
                </td>
                <td data-label="Media 6 meses" className="px-1 py-3 border-r border-b border-neutral-100 text-right text-[12px] text-neutral-600 font-medium">
                  {row.med6.toFixed(1)}
                </td>
                <td data-label="Media de dias" className="px-1 py-3 border-r border-b border-neutral-100 text-center text-[12px] text-neutral-500">
                  {row.medDias}
                </td>
                <td data-label="Ultimo pedido" className="px-1 py-3 border-r border-b border-neutral-100 text-center text-[12px] text-neutral-500">
                  {row.ultPed}
                </td>
                <td data-label="Proximo pedido" data-mobile-summary className={cn(
                  "px-1 py-3 border-r border-b border-neutral-100 text-right text-[12px] font-bold",
                  row.gap <= 0 ? "text-green-600" : "text-red-500"
                )}>
                  {row.gap ?? '—'}
                </td>
                <td data-label="Meta (kg)" data-mobile-summary className="px-1 py-2 border-r border-b border-neutral-100">
                  <div className="relative flex items-center">
                    <input
                      type="number"
                      inputMode="decimal"
                      pattern="[0-9]*[.,]?[0-9]*"
                      defaultValue={row.meta}
                      onBlur={(e) => {
                        const val = parseFloat(e.target.value);
                        if (!isNaN(val) && val !== row.meta) {
                          handleUpdateMeta(row.id, val);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const val = parseFloat((e.target as HTMLInputElement).value);
                          if (!isNaN(val) && val !== row.meta) {
                            handleUpdateMeta(row.id, val);
                          }
                          (e.target as HTMLInputElement).blur();
                        }
                      }}
                      className="w-full bg-transparent text-right pr-5 py-1 font-bold text-neutral-700 outline-none focus:ring-1 focus:ring-orange-500 rounded px-1 text-[12px]"
                    />
                    <div className="absolute right-0.5">
                      {savingId === row.id ? (
                        <Loader2 size={10} className="animate-spin text-orange-500" />
                      ) : saveStatus?.id === row.id ? (
                        saveStatus.success ? (
                          <CheckCircle2 size={10} className="text-green-500" />
                        ) : (
                          <AlertCircle size={10} className="text-red-500" />
                        )
                      ) : (
                        <Save size={10} className="text-neutral-300 opacity-0 group-hover:opacity-100 transition-opacity" />
                      )}
                    </div>
                  </div>
                </td>
                <td
                  data-label="Realizado"
                  data-mobile-summary
                  title={`Faturado: ${row.faturado.toFixed(1)} kg | Em aberto: ${row.aberto.toFixed(1)} kg`}
                  className={cn(
                  "px-2 py-2 border-b border-neutral-100 text-right text-[12px] font-semibold",
                  )}
                >
                  <span className={cn(
                    "inline-flex min-w-[3.75rem] justify-end rounded-md px-2 py-1 ring-1 ring-inset",
                    row.vend === 0
                      ? "bg-red-50 text-red-700 ring-red-200"
                      : row.vend >= row.meta
                        ? "bg-emerald-50 text-emerald-700 ring-emerald-200"
                        : "bg-amber-50 text-amber-800 ring-amber-200"
                  )}>
                    {row.vend.toFixed(1)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

    </div>
  );
}

const kgFormatter = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });

/** Peso inteiro em pt-BR ("6.718 kg"): casas decimais só atrapalham a leitura no celular. */
function formatKg(value: number, withUnit = true) {
  const text = kgFormatter.format(Math.round(value || 0));
  return withUnit ? `${text} kg` : text;
}

function goalTone(vendido: number, meta: number) {
  if (meta > 0 && vendido >= meta) return { text: 'text-emerald-700', bar: 'bg-emerald-500' };
  if (vendido > 0) return { text: 'text-amber-700', bar: 'bg-amber-400' };
  return { text: 'text-neutral-400', bar: 'bg-neutral-300' };
}

/** gap do ciclo de compra: positivo = dias de atraso; negativo = dias até o próximo pedido; null = sem histórico. */
function NextOrderBadge({ gap }: { gap: number | null }) {
  const base = 'shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums';
  if (gap === null || gap === undefined) {
    return <span className={cn(base, 'bg-neutral-100 text-neutral-500')}>Sem ciclo</span>;
  }
  if (gap > 0) {
    return <span className={cn(base, 'bg-red-50 text-red-600 ring-1 ring-inset ring-red-100')}>Atrasado {gap}d</span>;
  }
  if (gap === 0) {
    return <span className={cn(base, 'bg-orange-50 text-orange-700 ring-1 ring-inset ring-orange-100')}>Pedir hoje</span>;
  }
  return <span className={cn(base, 'bg-neutral-100 text-neutral-600')}>Próx. em {Math.abs(gap)}d</span>;
}

/** Barra única: o preenchimento é o realizado e o traço vertical marca o pretendido para hoje.
 * Cada número aparece uma vez só: diferença no selo, pretendido na legenda da barra. */
function GoalPace({
  realizado,
  pretendido,
  meta,
  percentualAtual,
  esperadoPercent,
  gap,
  open
}: {
  realizado: number;
  pretendido: number;
  meta: number;
  percentualAtual: number;
  esperadoPercent: number;
  gap: number;
  open: boolean;
}) {
  const ahead = gap >= 0;
  const hasMeta = meta > 0;

  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium text-neutral-500">Realizado no período</p>
        <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-neutral-400">
          {open ? 'Menos' : 'Detalhes'}
          <ChevronDown size={14} className={cn('transition-transform duration-200', open && 'rotate-180')} />
        </span>
      </div>

      <div className="mt-0.5 flex items-center justify-between gap-3">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 leading-tight">
          <span className="text-3xl font-black tracking-tight tabular-nums text-neutral-900">{formatKg(realizado, false)}</span>
          <span className="text-sm font-semibold text-neutral-500 tabular-nums">
            {hasMeta ? `/ ${formatKg(meta)}` : 'kg'}
          </span>
        </p>
        {hasMeta && (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold tabular-nums ring-1 ring-inset',
              ahead ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : 'bg-red-50 text-red-700 ring-red-200'
            )}
            title={ahead ? 'À frente do pretendido para hoje' : 'Abaixo do pretendido para hoje'}
          >
            {ahead ? <TrendingUp size={14} /> : <TrendingDown size={14} />}
            {ahead ? '+' : '−'}{formatKg(Math.abs(gap))}
          </span>
        )}
      </div>

      {hasMeta ? (
        <>
          <div
            className="relative mt-3 h-3 rounded-full bg-neutral-100"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(percentualAtual)}
            aria-label="Realizado em relação à meta"
          >
            <div
              className={cn('absolute inset-y-0 left-0 rounded-full transition-all duration-500', ahead ? 'bg-emerald-500' : 'bg-orange-500')}
              style={{ width: `${Math.min(100, percentualAtual)}%` }}
            />
            <div
              className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-neutral-800"
              style={{ left: `${Math.min(100, esperadoPercent)}%` }}
              aria-hidden
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] tabular-nums">
            <span className={cn('font-bold', ahead ? 'text-emerald-700' : 'text-orange-700')}>
              {percentualAtual.toFixed(0)}% da meta
            </span>
            <span className="flex items-center gap-1 text-neutral-500">
              <span className="inline-block h-2.5 w-0.5 rounded-full bg-neutral-800" aria-hidden />
              Pretendido hoje: <span className="font-semibold text-neutral-700">{formatKg(pretendido)}</span>
            </span>
          </div>
        </>
      ) : (
        <p className="mt-2 text-xs text-neutral-500">Defina as metas dos clientes para acompanhar o ritmo.</p>
      )}
    </div>
  );
}

function SummaryMetric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-neutral-200 bg-white px-3 py-2">
      <p className="block max-w-full truncate text-[11px] font-medium leading-none text-neutral-500">{label}</p>
      <p className="mt-1.5 block max-w-full truncate whitespace-nowrap text-base font-bold leading-tight tabular-nums text-neutral-900">{value}</p>
      {hint && <p className="mt-0.5 truncate text-[10px] text-neutral-400 tabular-nums">{hint}</p>}
    </div>
  );
}
