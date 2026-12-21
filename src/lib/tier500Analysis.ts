// Relatório "Tabela 500 kg": pedidos que não chegaram à tabela de 500 kg.
// A faixa segue a regra da tela de pedido: vale o maior entre o peso do pedido e o peso
// comprado nos 28 dias corridos anteriores (todas as linhas do histórico, como a tela de pedido).
// Acordo comercial com tabela de 500 kg ou maior, vigente no dia, conta como 500 kg atingido.
import {
  acordoDeTabela,
  campanhaDoCliente,
  campanhaVigenteEm,
  diasCorridos,
  ehFaixa,
  faixaPorPeso,
  ORDEM_FAIXAS,
  pesoJanela28,
  usoDoLimite,
  type CampanhaAcordo,
  type Faixa,
  type PriceProduct,
  type PriceSale,
  type VendaPedido,
} from '../../supabase/functions/whatsapp-suggest/priceTable.ts';

export type Tier500Sale = PriceSale & VendaPedido & { cliente_id: string | null };

export type Tier500Client = { id: string; cliente: string; cidade?: string | null };

export type Tier500Row = {
  clienteId: string;
  clienteNome: string;
  cidade: string;
  pedidos: number;
  abaixo: number;
  quase: number;
  /** Média do peso que contou para a faixa nos pedidos abaixo de 500 kg. */
  pesoMedioAbaixo: number;
  maiorAbaixo: number;
  /** Último dia (YYYY-MM-DD) em que o próximo pedido ainda sai na tabela de 500 kg pelo peso. */
  garantidoAte: string | null;
  /** Tabela de 500 kg ou maior liberada hoje por acordo. */
  garantidoPorAcordo: boolean;
};

export type Tier500Summary = {
  pedidos: number;
  abaixo: number;
  clientesAbaixo: number;
  quase: number;
  rows: Tier500Row[];
};

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
const NAO_VENDA = /bonifica|merchand|brinde|doa[cç]/i;
const IDX_500 = ORDEM_FAIXAS.indexOf('500kg');
const atinge500 = (f: Faixa | null | undefined) => ehFaixa(f) && ORDEM_FAIXAS.indexOf(f) >= IDX_500;
const num = (v: unknown) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const round1 = (v: number) => Math.round(v * 10) / 10;

function somaDias(dia: string, n: number): string {
  const d = new Date(dia.slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function acordo500NoDia(campanhas: CampanhaAcordo[], clienteId: string, anteriores: Tier500Sale[], dia: string): boolean {
  return campanhas.some(c =>
    campanhaVigenteEm(c, dia) &&
    campanhaDoCliente(c, clienteId) &&
    !usoDoLimite(c, anteriores, dia).esgotado &&
    (c.regras || []).some(r => r?.tipo === 'tabela' && atinge500(r.faixa as Faixa)));
}

/** Último dia em que o peso dos 28 dias ainda soma 500 kg, ou null se hoje já não soma. */
export function garantido500Ate(sales: Tier500Sale[], products: PriceProduct[], hoje: string): string | null {
  if (pesoJanela28(sales, products, hoje) < 500) return null;
  const byId = new Map(products.map(p => [p.id, p]));
  const byName = new Map(products.map(p => [String(p.produto || '').toLowerCase(), p]));
  const pesoPorDia = new Map<string, number>();
  for (const s of sales) {
    const dia = String(s.faturamento || '').slice(0, 10);
    if (!ISO_DAY.test(dia)) continue;
    const dias = diasCorridos(dia, hoje);
    if (dias < 0 || dias > 28) continue;
    const p = (s.produto_id ? byId.get(s.produto_id) : undefined)
      || (s.produtos ? byName.get(String(s.produtos).toLowerCase()) : undefined);
    if (p) pesoPorDia.set(dia, (pesoPorDia.get(dia) || 0) + num(s.qtd) * num(p.peso_embalagem));
  }
  // Do dia mais recente para trás: o dia em que a soma chega a 500 kg é o que segura a tabela.
  let acumulado = 0;
  for (const dia of [...pesoPorDia.keys()].sort().reverse()) {
    acumulado += pesoPorDia.get(dia) || 0;
    if (acumulado >= 500) return somaDias(dia, 28);
  }
  return null;
}

export function analisarTabela500(params: {
  sales: Tier500Sale[];
  products: PriceProduct[];
  clientes: Tier500Client[];
  campanhas: CampanhaAcordo[];
  /** Período dos pedidos analisados, YYYY-MM-DD inclusive; vazio = todo o histórico. */
  inicio?: string | null;
  fim?: string | null;
  hoje: string;
}): Tier500Summary {
  const { sales, products, clientes, campanhas, hoje } = params;
  const inicio = params.inicio || '';
  const fim = params.fim || '9999-12-31';
  const byId = new Map(products.map(p => [p.id, p]));
  const byName = new Map(products.map(p => [String(p.produto || '').toLowerCase(), p]));
  const pesoLinha = (s: Tier500Sale) => {
    const p = (s.produto_id ? byId.get(s.produto_id) : undefined)
      || (s.produtos ? byName.get(String(s.produtos).toLowerCase()) : undefined);
    return p ? num(s.qtd) * num(p.peso_embalagem) : 0;
  };

  const porCliente = new Map<string, Tier500Sale[]>();
  for (const s of sales) {
    if (!s.cliente_id || !ISO_DAY.test(String(s.faturamento || ''))) continue;
    const list = porCliente.get(s.cliente_id) || [];
    list.push(s);
    porCliente.set(s.cliente_id, list);
  }

  const rows: Tier500Row[] = [];
  let totalPedidos = 0;
  let totalAbaixo = 0;
  let totalQuase = 0;

  for (const cliente of clientes) {
    const vendas = porCliente.get(cliente.id) || [];

    // Um pedido = número do ERP; sem número, o pedido do CRM; sem nenhum dos dois, o dia.
    const pedidos = new Map<string, { dia: string; kg: number }>();
    for (const s of vendas) {
      if (NAO_VENDA.test(String(s.vendas || ''))) continue;
      const dia = String(s.faturamento).slice(0, 10);
      if (dia < inicio || dia > fim) continue;
      const erp = String(s.numero_pedido_erp || '').trim();
      const crm = String(s.pedido_id || '').trim();
      const chave = erp ? 'erp:' + erp : crm ? 'crm:' + crm : 'dia:' + dia;
      const atual = pedidos.get(chave) || { dia, kg: 0 };
      atual.kg += pesoLinha(s);
      pedidos.set(chave, atual);
    }

    let nPedidos = 0;
    let abaixo = 0;
    let quase = 0;
    let somaAbaixo = 0;
    let maiorAbaixo = 0;
    for (const { dia, kg } of pedidos.values()) {
      nPedidos += 1;
      const anteriores = vendas.filter(s => String(s.faturamento).slice(0, 10) < dia);
      const base = Math.max(kg, pesoJanela28(anteriores, products, dia));
      if (atinge500(faixaPorPeso(base)) || acordo500NoDia(campanhas, cliente.id, anteriores, dia)) continue;
      abaixo += 1;
      somaAbaixo += base;
      maiorAbaixo = Math.max(maiorAbaixo, base);
      if (base >= 400) quase += 1;
    }

    const garantidoAte = garantido500Ate(vendas, products, hoje);
    const garantidoPorAcordo = atinge500(acordoDeTabela(campanhas, cliente.id, vendas, hoje)?.faixa);

    totalPedidos += nPedidos;
    totalAbaixo += abaixo;
    totalQuase += quase;
    if (abaixo === 0 && !garantidoAte && !garantidoPorAcordo) continue;

    rows.push({
      clienteId: cliente.id,
      clienteNome: cliente.cliente,
      cidade: cliente.cidade || '-',
      pedidos: nPedidos,
      abaixo,
      quase,
      pesoMedioAbaixo: abaixo > 0 ? round1(somaAbaixo / abaixo) : 0,
      maiorAbaixo: round1(maiorAbaixo),
      garantidoAte,
      garantidoPorAcordo,
    });
  }

  // Quem chegou perto (400 a 499 kg) primeiro, depois quem mais ficou abaixo.
  rows.sort((a, b) =>
    (b.quase > 0 ? 1 : 0) - (a.quase > 0 ? 1 : 0) ||
    b.maiorAbaixo * (b.quase > 0 ? 1 : 0) - a.maiorAbaixo * (a.quase > 0 ? 1 : 0) ||
    b.abaixo - a.abaixo ||
    a.clienteNome.localeCompare(b.clienteNome, 'pt-BR'));

  return {
    pedidos: totalPedidos,
    abaixo: totalAbaixo,
    clientesAbaixo: rows.filter(r => r.abaixo > 0).length,
    quase: totalQuase,
    rows,
  };
}
