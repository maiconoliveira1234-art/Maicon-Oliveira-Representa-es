import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronRight, Search, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { cn } from '../lib/utils';
import { analisarTabela500 } from '../lib/tier500Analysis';
import { hojeSaoPaulo, type CampanhaAcordo } from '../../supabase/functions/whatsapp-suggest/priceTable.ts';
import type { Cliente, HistVenda, Produto } from '../types';

type Filtro = 'todos' | 'quase' | 'garantido';

const kg = (v: number) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 }).format(v) + ' kg';
const diaMes = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <div className="bg-white rounded-xl border border-neutral-200 p-4 shadow-sm">
      <span className="text-[11px] font-black text-neutral-400 uppercase tracking-wider">{label}</span>
      <div className={cn('text-2xl font-black mt-2', tone || 'text-neutral-900')}>{value}</div>
    </div>
  );
}

export function Tier500Tab({ sales, produtos, clientes, inicio, fim }: {
  sales: HistVenda[];
  produtos: Produto[];
  clientes: Cliente[];
  inicio: string | null;
  fim: string | null;
}) {
  const navigate = useNavigate();
  const [campanhas, setCampanhas] = useState<CampanhaAcordo[]>([]);
  const [filtro, setFiltro] = useState<Filtro>('todos');
  const [busca, setBusca] = useState('');

  useEffect(() => {
    if (navigator.onLine === false) return;
    supabase.from('campanhas_comerciais').select('*').eq('status', 'ativa').then(({ data, error }) => {
      if (!error && data) setCampanhas(data as CampanhaAcordo[]);
    });
  }, []);

  const resumo = useMemo(() => analisarTabela500({
    sales,
    products: produtos,
    clientes,
    campanhas,
    inicio,
    fim,
    hoje: hojeSaoPaulo(),
  }), [sales, produtos, clientes, campanhas, inicio, fim]);

  const garantidos = resumo.rows.filter(r => r.garantidoAte || r.garantidoPorAcordo).length;
  const comQuase = resumo.rows.filter(r => r.quase > 0).length;

  const lista = useMemo(() => {
    const termos = busca.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return resumo.rows.filter(r => {
      if (filtro === 'todos' && r.abaixo === 0) return false;
      if (filtro === 'quase' && r.quase === 0) return false;
      if (filtro === 'garantido' && !r.garantidoAte && !r.garantidoPorAcordo) return false;
      const alvo = `${r.clienteNome} ${r.cidade}`.toLowerCase();
      return termos.every(t => alvo.includes(t));
    });
  }, [resumo.rows, filtro, busca]);

  const pct = resumo.pedidos > 0 ? Math.round((resumo.abaixo / resumo.pedidos) * 100) : 0;
  const filtros: { id: Filtro; label: string; count: number }[] = [
    { id: 'todos', label: 'Todos', count: resumo.clientesAbaixo },
    { id: 'quase', label: '400 a 499 kg', count: comQuase },
    { id: 'garantido', label: 'Garantido', count: garantidos },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Stat
          label="Pedidos abaixo de 500 kg"
          value={<>{resumo.abaixo}<span className="text-xs font-bold text-neutral-400 ml-1.5">({pct}%)</span></>}
        />
        <Stat label="Clientes" value={resumo.clientesAbaixo} />
        <Stat label="Entre 400 e 499 kg" value={resumo.quase} tone="text-amber-600" />
      </div>

      <div className="bg-white rounded-xl border border-neutral-200 p-4 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" size={15} />
            <input
              type="text"
              placeholder="Buscar cliente ou cidade..."
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              className="w-full pl-9 pr-8 py-2 bg-neutral-50 border border-neutral-200 rounded-lg text-xs font-bold text-neutral-800 placeholder-neutral-400 outline-none focus:ring-2 focus:ring-orange-500"
            />
            {busca && (
              <button
                type="button"
                onClick={() => setBusca('')}
                aria-label="Limpar busca"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div className="inline-flex max-w-full overflow-x-auto rounded-lg border border-neutral-200 bg-neutral-100 p-1">
            {filtros.map(f => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFiltro(f.id)}
                className={cn(
                  'whitespace-nowrap px-3 py-1.5 rounded-md text-xs font-black transition-all',
                  filtro === f.id ? 'bg-white text-orange-600 shadow-sm' : 'text-neutral-600 hover:text-neutral-900'
                )}
              >
                {f.label} ({f.count})
              </button>
            ))}
          </div>
        </div>

        {lista.length === 0 ? (
          <p className="py-8 text-center text-neutral-400 font-bold text-xs">Nenhum cliente encontrado.</p>
        ) : (
          <ul className="divide-y divide-neutral-100">
            {lista.map(r => (
              <li key={r.clienteId}>
                <button
                  type="button"
                  onClick={() => navigate(`/cliente/${r.clienteId}`)}
                  className={cn(
                    'w-full flex items-center gap-3 py-3 px-2 text-left rounded-lg transition-colors hover:bg-neutral-50',
                    r.quase > 0 && 'bg-amber-50/60 hover:bg-amber-50'
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-bold text-neutral-900">{r.clienteNome}</span>
                      {r.abaixo > 0 && (
                        <span className={cn('shrink-0 text-sm font-black', r.quase > 0 ? 'text-amber-600' : 'text-neutral-700')}>
                          {kg(r.maiorAbaixo)}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-semibold text-neutral-500">
                      <span>{r.cidade}</span>
                      {r.abaixo > 0 && <span>{r.abaixo} de {r.pedidos} abaixo</span>}
                      {r.abaixo > 0 && <span>média {kg(r.pesoMedioAbaixo)}</span>}
                      {r.garantidoPorAcordo ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-black text-emerald-800">Acordo</span>
                      ) : r.garantidoAte ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 font-black text-emerald-800">500 kg até {diaMes(r.garantidoAte)}</span>
                      ) : null}
                    </div>
                  </div>
                  <ChevronRight size={16} className="shrink-0 text-neutral-300" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
