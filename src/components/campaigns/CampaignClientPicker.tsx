import React, { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { Cliente } from '../../types';
import { matchesQuery } from '../../lib/whatsappUi';

const inputClass = 'w-full rounded-xl border border-neutral-200 bg-white p-2.5 text-sm outline-none focus:border-orange-500';

/** Escolha do cliente de uma campanha exclusiva; vazio = todos os clientes. */
export function CampaignClientPicker({ clientes, value, onChange }: {
  clientes: Cliente[];
  value: string | null | undefined;
  onChange: (clienteId: string | null) => void;
}) {
  const [busca, setBusca] = useState('');
  const selecionado = value ? clientes.find(c => c.id === value) : undefined;
  const sugestoes = useMemo(() => {
    if (!busca.trim()) return [];
    return clientes
      .filter(c => matchesQuery(busca, c.cliente, c.contato, c.cidade))
      .sort((a, b) => Number(b.ativo) - Number(a.ativo) || a.cliente.localeCompare(b.cliente, 'pt-BR'))
      .slice(0, 6);
  }, [clientes, busca]);

  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-orange-200 bg-orange-50 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-neutral-900">{selecionado?.cliente || 'Cliente não encontrado'}</p>
          {selecionado?.cidade && <p className="truncate text-xs font-normal text-neutral-500">{selecionado.cidade}</p>}
        </div>
        <button type="button" onClick={() => onChange(null)} aria-label="Valer para todos os clientes"
          className="-mr-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-neutral-500 hover:bg-orange-100"><X size={18} /></button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <div className="relative">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" aria-hidden="true" />
        <input className={inputClass + ' pl-9'} value={busca} onChange={e => setBusca(e.target.value)}
          placeholder="Todos os clientes" aria-label="Buscar cliente da campanha" />
      </div>
      {sugestoes.length > 0 && (
        <ul className="overflow-hidden rounded-xl border border-neutral-200 bg-white">
          {sugestoes.map(c => (
            <li key={c.id}>
              <button type="button" onClick={() => { onChange(c.id); setBusca(''); }}
                className="flex min-h-11 w-full flex-col items-start justify-center border-b border-neutral-100 px-3 py-2 text-left last:border-b-0 hover:bg-orange-50">
                <span className="text-sm font-bold text-neutral-900">{c.cliente}</span>
                {c.cidade && <span className="text-xs font-normal text-neutral-500">{c.cidade}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
