import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buscarProdutos, prepararCatalogo } from '../lib/productMatch';
import { escolherComInativos, nomesDaLinha, observacaoComInativos, observacaoDoRascunho } from '../lib/whatsappInativos';

// Nomes reais do cadastro (peso_embalagem total, quant_embalagem, ativo).
const linhas: Array<[string, string, number, number, boolean]> = [
  ['carne10', 'FN FRESH M GATO CAST CARNE 10,1KG', 10.1, 1, true],
  ['carne5x1', 'FN FRESH M GATO CAST CARNE 5X1KG', 5, 5, true],
  ['carne7', 'FN FM GATO CAST CARNE 7KG', 7, 1, false],
  ['salmao10', 'FN FM GATO CAST SALMAO 10,1KG', 10.1, 1, false],
  ['salmao5x1', 'FN FM GATO CAST SALMAO 5X1KG', 5, 5, true],
  ['senior10', 'FN FRESH M GATO SENIOR FG 10,1KG', 10.1, 1, true],
];
const ativo = new Map(linhas.map(([id, , , , a]) => [id, a]));
const catalogo = prepararCatalogo(linhas.map(([id, produto, peso_embalagem, quant_embalagem]) => ({ id, produto, peso_embalagem, quant_embalagem })));
const soAtivos = catalogo.filter(p => ativo.get(p.id));
const analisar = (pedido: string, historico = new Map<string, { orders: number; last: string }>()) =>
  escolherComInativos(buscarProdutos(pedido, catalogo, { historico }), buscarProdutos(pedido, soAtivos, { historico }), id => ativo.get(id) === false);

// Caso Agrominas: salmão 10kg só existe inativo. É identificado (para avisar), nunca trocado por carne.
const salmao = analisar('Form Nat Fresh Gato Cast Salmão 10kg');
assert.equal(salmao.inativoIdentificado?.id, 'salmao10');
assert.notEqual(salmao.resultado.candidatos[0].id, 'carne10');

// Carne 10kg existe ativo: segue normal, sem inativo.
const carne = analisar('fn fm gato castrado carne 10kg');
assert.equal(carne.inativoIdentificado, null);
assert.equal(carne.resultado.candidatos[0].id, 'carne10');

// Embalagem antiga inativa (7kg) comprada antes não passa na frente da atual quando o cliente não diz o peso.
const semPeso = analisar('fn fresh gato castrado carne', new Map([['carne7', { orders: 9, last: '2025-12-13' }]]));
assert.equal(semPeso.inativoIdentificado, null);
assert.ok(semPeso.resultado.candidatos.every(c => ativo.get(c.id)));

// Salmão em caixa 5x1kg existe ativo: vai o ativo.
const salmaoCx = analisar('fn fm gato cast salmao 5x1kg');
assert.equal(salmaoCx.inativoIdentificado, null);
assert.equal(salmaoCx.resultado.candidatos[0].id, 'salmao5x1');

// Observação: linha objetiva, cumulativa, e levada ao rascunho na aprovação.
const salmaoNome = 'FN FM GATO CAST SALMAO 10,1KG';
const obs1 = observacaoComInativos('Mensagem 21/28/35/42 precisa ser esclarecida.', [salmaoNome]);
assert.equal(obs1, `Mensagem 21/28/35/42 precisa ser esclarecida. Produto inativo, não incluído no pedido: ${salmaoNome}.`);
// Depois de retirado (o item sai da lista), o nome continua na observação.
assert.equal(observacaoComInativos(obs1, []), obs1);
// Segundo inativo: plural, sem repetir o primeiro.
const obs2 = observacaoComInativos(obs1, [salmaoNome, 'FN FM GATO CAST CARNE 7KG']);
assert.match(obs2, /Produtos inativos, não incluídos no pedido: FN FM GATO CAST SALMAO 10,1KG; FN FM GATO CAST CARNE 7KG\.$/);
assert.deepEqual(nomesDaLinha(obs2), [salmaoNome, 'FN FM GATO CAST CARNE 7KG']);
// Formato antigo é lido e reescrito no novo.
assert.deepEqual(nomesDaLinha(`Algo. Produto inativo no cadastro: ${salmaoNome}. Retirar do pedido.`), [salmaoNome]);
// Rascunho: sem inativo, texto de sempre; com inativo, a linha vai junto.
assert.equal(observacaoDoRascunho('Sem dúvidas.'), 'Pedido enviado pelo WhatsApp');
assert.equal(observacaoDoRascunho(obs1), `Pedido enviado pelo WhatsApp. Produto inativo, não incluído no pedido: ${salmaoNome}.`);

// Na análise: aprendizado que contradiz o pedido não vence; inativo identificado vira a sugestão.
const analyze = readFileSync('supabase/functions/whatsapp-order-analyze/index.ts', 'utf8');
assert.match(analyze, /candidates\.some\(\(c:any\)=>c\.id===remembered\.produto_id && !c\.conflitos\?\.length\)/);
assert.match(analyze, /: inativoIdentificado \? inativoIdentificado\.id/);

console.log('Produto inativo identificado sem troca por outro sabor ou embalagem: verificações aprovadas.');
