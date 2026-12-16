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
assert.match(analyze, /observacaoComInativos\(parsed\.observacoes,nomesInativos\(items\)\)/);
assert.match(review, /observacoes:await observacaoDosInativos\(items,analysis\.observacoes\)/);
assert.match(review, /Retirar do pedido\./);

// Ação de retirada: só para produto inativo.
assert.match(review, /if\(action==="remove"\)/);
assert.match(review, /error:"not_inactive_item"/);

// Painel: sinaliza, oferece a retirada e não deixa confirmar produto inativo.
assert.match(panel, /Produto inativo no cadastro\. Não entra no pedido\./);
assert.match(panel, /Retirar do pedido/);
assert.match(panel, /action: 'remove'/);
assert.match(panel, /disabled=\{!selected \|\| inativo \|\| saving === key \|\| loading\}/);

console.log('Produto inativo no pedido do WhatsApp: verificações aprovadas.');
