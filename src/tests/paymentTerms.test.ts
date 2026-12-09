import assert from 'node:assert/strict';
import { ehAntecipado, getAvailableTerms, normalizarPrazo } from '../lib/paymentTerms';

for (const value of [0, -1, 700, 899.99, NaN, Infinity]) {
  assert.deepEqual(getAvailableTerms(value), [], `Pedido inválido: ${value}`);
}
assert.deepEqual(getAvailableTerms(900), [
  'Pix Antecipado', '01 Boleto (07)', '01 Boleto (14)', '02 Boletos (07-14)',
]);
assert(!getAvailableTerms(1050).includes('03 Boletos (07-14-21)'));
assert(!getAvailableTerms(1349.99).includes('03 Boletos (07-14-21)'));
assert(getAvailableTerms(1350).includes('03 Boletos (07-14-21)'));
assert(!getAvailableTerms(2499.99).includes('01 Boleto (42)'));
assert(getAvailableTerms(2500).includes('04 Boletos (21-28-35-42)'));
assert(!getAvailableTerms(2499.99).includes('04 Boletos (21-28-35-42)'));

// Every option respects both the minimum installment and the ordinary final term.
// Campaign terms are supplied separately to the WhatsApp agent, not made permanent.
for (const [value, lastDay] of [[900, 14], [1050, 21], [1400, 28], [1800, 35],
  [2500, 42], [3800, 49], [5000, 56], [8000, 63], [13000, 70],
  [17000, 77], [20000, 84], [25000, 91], [55000, 91]]) {
  for (const term of getAvailableTerms(value).filter(term => term !== 'Pix Antecipado')) {
    const [, count, days] = term.match(/^(\d+) Boletos? \((.+)\)$/)!;
    const sequence = days.split('-').map(Number);
    assert.equal(sequence.length, Number(count));
    assert(Math.floor(Math.round(value * 100) / Number(count)) >= 45000);
    assert(sequence.at(-1)! <= lastDay);
    assert(sequence.every((day, i) => i === 0 || day - sequence[i - 1] === 7));
  }
}
console.log('Regras de pagamento: mínimos, limites por faixa e intervalos validados.');

// Rascunhos antigos gravados como "À Vista" passam a ser Pix Antecipado (no Adimax Pro não há à vista).
assert.equal(normalizarPrazo('À Vista'), 'Pix Antecipado');
assert.equal(normalizarPrazo('02 Boletos (07-14)'), '02 Boletos (07-14)');
assert.equal(ehAntecipado('À Vista'), true);
assert.equal(ehAntecipado('Pix Antecipado'), true);
assert.equal(ehAntecipado('01 Boleto (07)'), false);
