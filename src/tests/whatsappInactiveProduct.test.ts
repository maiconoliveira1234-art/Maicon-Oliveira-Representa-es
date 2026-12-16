import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Produto inativo no reconhecimento de pedidos do WhatsApp: reconhecido, sinalizado e retirável.
const analyze = readFileSync('supabase/functions/whatsapp-order-analyze/index.ts', 'utf8');
const review = readFileSync('supabase/functions/whatsapp-learning-review/index.ts', 'utf8');
const panel = readFileSync('src/components/whatsapp/OrderLearningPanel.tsx', 'utf8');

// A análise lê produtos inativos também (antes só lia ativos) e marca cada candidato com o status.
assert.match(analyze, /select\("id,produto,peso_embalagem,quant_embalagem,ativo"\)\.order\("id"\)/);
assert.doesNotMatch(analyze, /produtos"\)\.select\([^)]*\)\.eq\("ativo",true\)/);
assert.match(analyze, /comStatus\(/);

// Observação objetiva com os produtos inativos, recalculada quando os itens mudam.
assert.match(analyze, /observacoes:observacaoComInativos\(parsed\.observacoes,/);
assert.match(analyze, /open\.flatMap\(\(row:any\)=>nomesDaLinha\(row\.observacoes\)\)/);
assert.match(review, /observacoes:await observacaoDosInativos\(items,analysis\.observacoes\)/);
assert.match(review, /obs:observacaoDoRascunho\(analysis\.observacoes\)/);
// Cópias das funções iguais à fonte única.
const fonte = readFileSync('src/lib/whatsappInativos.ts', 'utf8');
for (const f of ['whatsapp-order-analyze', 'whatsapp-learning-review'])
  assert.equal(readFileSync(`supabase/functions/${f}/inativos.ts`, 'utf8'), fonte);

// Ação de retirada: só para produto inativo.
assert.match(review, /if\(action==="remove"\)/);
assert.match(review, /error:"not_inactive_item"/);

// Painel: sinaliza, oferece a retirada e não deixa confirmar produto inativo.
assert.match(panel, /Produto inativo no cadastro\. Não entra no pedido: retire o item ou troque em Alterar produto\./);
assert.match(panel, /Retirar do pedido/);
assert.match(panel, /action: 'remove'/);
assert.match(panel, /disabled=\{!selected \|\| inativo \|\| saving === key \|\| loading\}/);

// A situação vem do cadastro atual: o painel carrega o catálogo inteiro com o campo ativo.
assert.match(panel, /select\('id,produto,quant_embalagem,peso_embalagem,ativo'\)\.order\('produto'\)/);
assert.match(panel, /catalogById\.get\(id!\)\?\.ativo === false/);
// Produto inativo nunca é opção de escolha nem conta como confirmado; aprovação bloqueada.
assert.match(panel, /products\.filter\(p => p\.ativo !== false\)/);
assert.match(panel, /i\.resolvido && !produtoInativo\(/);
assert.match(panel, /Há produto inativo no pedido\. Retire-o antes de criar o rascunho\./);
// Ao listar, a observação ganha a linha de inativo conforme o cadastro atual (propostas antigas incluídas).
assert.match(review, /observacoes:a\.status==="revisar"&&Array\.isArray\(a\.itens\)\?observacaoComInativos\(/);

console.log('Produto inativo no pedido do WhatsApp: verificações aprovadas.');
