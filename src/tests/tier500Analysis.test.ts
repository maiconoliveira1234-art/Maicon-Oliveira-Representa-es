// Relatório "Tabela 500 kg": mesma regra de faixa da tela de pedido.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analisarTabela500, garantido500Ate, type Tier500Sale } from '../lib/tier500Analysis';
import type { CampanhaAcordo, PriceProduct } from '../../supabase/functions/whatsapp-suggest/priceTable.ts';

const products: PriceProduct[] = [
  { id: 'p15', produto: 'Racao 15kg', peso_embalagem: 15 },
  { id: 'p10', produto: 'Racao 10kg', peso_embalagem: 10 },
];
const venda = (cliente_id: string, faturamento: string, produto_id: string, qtd: number, extra: Partial<Tier500Sale> = {}): Tier500Sale => ({
  cliente_id, faturamento, produto_id, produtos: null, qtd, vendas: 'VENDAS', numero_pedido_erp: null, pedido_id: null, ...extra,
});
const clientes = [{ id: 'a', cliente: 'Pet A', cidade: 'Joinville' }, { id: 'b', cliente: 'Pet B', cidade: 'Araquari' }];

test('pedido abaixo de 500 kg, perto da faixa, aparece primeiro', () => {
  const sales = [
    venda('a', '2026-03-10', 'p15', 30), // 450 kg
    venda('b', '2026-03-10', 'p10', 20), // 200 kg
  ];
  const r = analisarTabela500({ sales, products, clientes, campanhas: [], hoje: '2026-12-21' });
  assert.equal(r.pedidos, 2);
  assert.equal(r.abaixo, 2);
  assert.equal(r.quase, 1);
  assert.equal(r.clientesAbaixo, 2);
  assert.equal(r.rows[0].clienteId, 'a');
  assert.equal(r.rows[0].maiorAbaixo, 450);
});

test('compras dos 28 dias anteriores levam o pedido à tabela de 500 kg', () => {
  const sales = [
    venda('a', '2026-03-01', 'p15', 20), // 300 kg
    venda('a', '2026-03-20', 'p15', 20), // 300 kg, mas 28 dias somam 300 antes: ainda abaixo
    venda('a', '2026-03-25', 'p10', 10), // 100 kg, 28 dias anteriores = 600 kg: atinge
    venda('a', '2026-05-30', 'p10', 10), // 100 kg, janela vazia: abaixo
  ];
  const r = analisarTabela500({ sales, products, clientes, campanhas: [], hoje: '2026-12-21' });
  assert.equal(r.pedidos, 4);
  assert.equal(r.abaixo, 3);
});

test('bonificação não vira pedido e período filtra os pedidos', () => {
  const sales = [
    venda('a', '2026-01-05', 'p10', 10, { vendas: 'BONIFICACAO OU DOAÇÃO' }),
    venda('a', '2026-01-05', 'p15', 10),
    venda('a', '2026-02-05', 'p15', 10),
  ];
  const r = analisarTabela500({ sales, products, clientes, campanhas: [], inicio: '2026-02-01', fim: '2026-02-28', hoje: '2026-12-21' });
  assert.equal(r.pedidos, 1);
  assert.equal(r.abaixo, 1);
});

test('números diferentes do ERP no mesmo dia são pedidos separados', () => {
  const sales = [
    venda('a', '2026-04-02', 'p15', 20, { numero_pedido_erp: '1' }),
    venda('a', '2026-04-02', 'p15', 20, { numero_pedido_erp: '2' }),
  ];
  const r = analisarTabela500({ sales, products, clientes, campanhas: [], hoje: '2026-12-21' });
  assert.equal(r.pedidos, 2);
  assert.equal(r.abaixo, 2);
});

test('acordo de tabela 500 kg vigente conta como atingido', () => {
  const campanhas: CampanhaAcordo[] = [{
    id: 'c1', status: 'ativa', inicio: '2026-06-01', fim: '2026-06-30', cliente_id: 'a', limite_pedidos: null,
    regras: [{ tipo: 'tabela', faixa: '500kg' }],
  }];
  const sales = [venda('a', '2026-06-10', 'p10', 10), venda('a', '2026-07-10', 'p10', 10)];
  const r = analisarTabela500({ sales, products, clientes, campanhas, hoje: '2026-12-21' });
  assert.equal(r.pedidos, 2);
  assert.equal(r.abaixo, 1);
});

test('garantido até: dia em que a compra que segura os 500 kg sai da janela', () => {
  const sales = [
    venda('a', '2026-12-01', 'p15', 20), // 300 kg
    venda('a', '2026-12-10', 'p15', 20), // 300 kg
  ];
  // Hoje 600 kg; do mais recente para trás, 500 kg só com a compra de 01/12, que vale até 29/12.
  assert.equal(garantido500Ate(sales, products, '2026-12-21'), '2026-12-29');
  assert.equal(garantido500Ate(sales, products, '2026-12-30'), null);
  const r = analisarTabela500({ sales, products, clientes, campanhas: [], hoje: '2026-12-21' });
  assert.equal(r.rows.find(x => x.clienteId === 'a')?.garantidoAte, '2026-12-29');
});
