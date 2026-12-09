// Campanha exclusiva por cliente: tabela liberada sem peso mínimo até N pedidos.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  avaliarCampanhas, campanhaAtiva, campanhasDoCliente, campanhasParaHistorico, maiorFaixa, regraValida, tabelaDoAcordo,
  type Campanha, type RegraCampanha,
} from '../lib/campaignEngine';
import { pedidosDesde, tabelaDoCliente, descreverTabela } from '../../supabase/functions/whatsapp-suggest/priceTable.ts';
import { mensagemCampanha } from '../lib/campaignShare';
import type { Produto } from '../types';

const regraTabela = (faixa: RegraCampanha['faixa'] = '500kg'): RegraCampanha => ({
  id: 'tab', tipo: 'tabela', faixa, produto_ids: [], familia: '', minimo: 0, repetivel: false,
  bonus_produto_id: '', bonus_quantidade: 0, desconto_percentual: 0,
});
const acordo = (extra: Partial<Campanha> = {}): Campanha => ({
  id: 'acordo-1', titulo: 'Acordo Pet Feliz', descricao: '', status: 'ativa',
  inicio: '2026-12-01', fim: null, imagem_data: null, regras: [regraTabela()],
  cliente_id: 'cli-1', limite_pedidos: 6, ...extra,
});
const pedido = (faturamento: string, numero: string, vendas = 'VENDAS') =>
  ({ faturamento, numero_pedido_erp: numero, pedido_id: null, vendas });
const hoje = '2026-12-09';

test('conta pedidos de venda desde o início do acordo', () => {
  const vendas = [
    pedido('2026-11-28', 'P0'),                 // antes do início: não conta
    pedido('2026-12-01', 'P1'), pedido('2026-12-01', 'P1'), // mesmo pedido, duas linhas
    pedido('2026-12-03', 'P2'),
    pedido('2026-12-05', 'B1', 'BONIFICACAO'),  // só bonificação: não conta
    { faturamento: '2026-12-06', numero_pedido_erp: null, pedido_id: null, vendas: 'VENDAS' }, // sem número: conta pelo dia
    pedido('2026-12-20', 'P9'),                 // depois de hoje: não conta
  ];
  assert.equal(pedidosDesde(vendas, '2026-12-01', hoje), 3);
});

test('acordo libera a tabela para o cliente até o limite de pedidos', () => {
  const cinco = ['P1', 'P2', 'P3', 'P4', 'P5'].map((n, i) => pedido(`2026-12-0${i + 1}`, n));
  const a = tabelaDoAcordo([acordo()], 'cli-1', cinco, hoje);
  assert.equal(a?.faixa, '500kg');
  assert.equal(a?.usados, 5);
  assert.equal(a?.limite, 6);
  // Sexto pedido faturado: acordo encerrado, volta à regra do peso.
  const seis = [...cinco, pedido('2026-12-08', 'P6')];
  assert.equal(tabelaDoAcordo([acordo()], 'cli-1', seis, hoje), null);
  assert.equal(campanhasDoCliente([acordo()], 'cli-1', seis, hoje).length, 0);
});

test('acordo é só do cliente escolhido', () => {
  assert.equal(tabelaDoAcordo([acordo()], 'outro', [], hoje), null);
  assert.equal(campanhasDoCliente([acordo()], 'outro', [], hoje).length, 0);
  // Campanha geral vale para todos.
  assert.equal(campanhasDoCliente([acordo({ cliente_id: null, limite_pedidos: null, fim: '2026-12-31' })], 'outro', [], hoje).length, 1);
});

test('vigência: sem data de fim só com limite; fim e status continuam valendo', () => {
  assert.equal(tabelaDoAcordo([acordo({ limite_pedidos: null })], 'cli-1', [], hoje), null);
  assert.equal(tabelaDoAcordo([acordo({ fim: '2026-12-08' })], 'cli-1', [], hoje), null);
  assert.equal(tabelaDoAcordo([acordo({ status: 'pausada' })], 'cli-1', [], hoje), null);
  assert.equal(tabelaDoAcordo([acordo({ inicio: '2026-12-10' })], 'cli-1', [], hoje), null);
  assert.equal(tabelaDoAcordo([acordo({ limite_pedidos: null, fim: '2026-12-31' })], 'cli-1', [], hoje)?.limite, null);
  const agora = new Date(2026, 11, 9);
  assert.equal(campanhaAtiva(acordo(), agora), true);
  assert.equal(campanhaAtiva(acordo({ limite_pedidos: null }), agora), false);
});

test('com dois acordos vale a maior tabela; o acordo nunca piora a faixa do peso', () => {
  const dois = [acordo(), acordo({ id: 'acordo-2', regras: [regraTabela('1000kg')] })];
  assert.equal(tabelaDoAcordo(dois, 'cli-1', [], hoje)?.faixa, '1000kg');
  assert.equal(maiorFaixa('2000kg', '500kg'), '2000kg');
  assert.equal(maiorFaixa('200kg', '500kg'), '500kg');
  assert.equal(maiorFaixa('livre', null), 'livre');
});

test('regra de tabela não vira oportunidade a aprovar no pedido', () => {
  const produto = { id: 'a', produto: 'A', familia: 'X', ativo: true, quant_embalagem: 1, peso_embalagem: 15 } as Produto;
  assert.deepEqual(avaliarCampanhas([acordo({ fim: '2026-12-31' })], [{ produto_id: 'a', quantidade: 50 }], [produto], new Date(2026, 11, 9)), []);
  assert.equal(regraValida(regraTabela()), true);
  assert.equal(regraValida(regraTabela('livre')), false);
  assert.equal(regraValida({ ...regraTabela(), faixa: undefined }), false);
});

test('alerta do cliente mostra o acordo dele e esconde o de outros', () => {
  const vigente = acordo({ inicio: '2026-01-01' });
  assert.equal(campanhasParaHistorico([vigente], [], [], 'cli-1', []).length, 1);
  assert.equal(campanhasParaHistorico([vigente], [], [], 'outro', []).length, 0);
});

test('IA do WhatsApp usa a tabela do acordo quando melhora a do cliente', () => {
  const produtos = [{ id: 'mg', produto: 'MAGNUS 15KG', peso_embalagem: 15, quant_embalagem: 1, custo_total: 120, custo_und: 120, '500kg': 0.14 }];
  const a = tabelaDoAcordo([acordo()], 'cli-1', [pedido('2026-12-02', 'P1')], hoje);
  const vendas = [{ faturamento: '2026-12-02', produto_id: 'mg', produtos: null, qtd: 2 }];
  const t = tabelaDoCliente(vendas, produtos, hoje, a);
  assert.equal(t.tipo, 'acordo');
  assert.equal(t.faixa, '500kg');
  assert.match(descreverTabela(t), /^acordo \(faixa 500kg liberada por acordo comercial.*1 de 6 pedidos/);
  // Peso de 28 dias já garante 1000 kg: o acordo não rebaixa.
  const muito = [{ faturamento: '2026-12-02', produto_id: 'mg', produtos: null, qtd: 70 }];
  assert.equal(tabelaDoCliente(muito, produtos, hoje, a).faixa, '1000kg');
  assert.equal(tabelaDoCliente(muito, produtos, hoje, a).tipo, 'ativa');
});

test('mensagem de WhatsApp do acordo informa pedidos restantes', () => {
  const m = mensagemCampanha(acordo({ titulo: 'Condição especial' }), [], { faixa: 'livre', pedidosUsados: 2, agora: new Date('2026-12-09T15:00:00Z') });
  assert.match(m.texto, /Segue a condição especial que combinamos para a sua loja:/);
  assert.match(m.texto, /\*Como funciona:\* os seus próximos 4 pedidos saem na tabela 500 kg, sem peso mínimo\./);
  assert.doesNotMatch(m.texto, /Válida até/);
  assert.deepEqual(m.avisos, []);
  const ultimo = mensagemCampanha(acordo(), [], { faixa: 'livre', pedidosUsados: 5, agora: new Date('2026-12-09T15:00:00Z') });
  assert.match(ultimo.texto, /o seu próximo pedido sai na tabela 500 kg/);
  const esgotado = mensagemCampanha(acordo(), [], { faixa: 'livre', pedidosUsados: 6, agora: new Date('2026-12-09T15:00:00Z') });
  assert.ok(esgotado.avisos.includes('O cliente já fez todos os pedidos do acordo.'));
});
