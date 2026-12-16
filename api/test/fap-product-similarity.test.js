import test from 'node:test';
import assert from 'node:assert/strict';
import { compareFapProducts, selectFapProductMatch, validFapSimilarityDecision } from '../src/services/fap-product-similarity.js';

test('normaliza escritura, decimales y abreviaturas sin cambiar la identidad del producto', () => {
  for (const [query, saved] of [
    ['Tirzepatída 5 mg', 'TIRZEPATIDA 5mg'], ['Pasinerva+', 'Pasinerva Plus'],
    ['Faptest 0.50 mg', 'Faptest ,5 miligramos'], ['Faptest 2,5mg', 'Faptest 2.50 mg'],
    ['Faptest 5mg 20 tabletas', 'Faptest 5 mg 20 tabs'],
    ['Faptest 5mg x20 tabletas', 'Faptest 5 mg 20 tabs'],
    ['Carvedi Denk 6.25mg', 'Carvedi-Denk 6,25 mg'], ['Vitamina B12', 'Vitamina B 12'],
  ]) {
    const result = compareFapProducts(query, saved);
    assert.equal(result.kind, 'equivalent', `${query} / ${saved}`);
    assert.equal(result.autoConfirmable, true);
    assert.equal(compareFapProducts(saved, query).kind, result.kind);
  }
});

test('concentración y presentación distintas no se confirman por parecido del nombre', () => {
  for (const [query, saved] of [
    ['Faptest 5mg', 'Faptest 50mg'], ['Faptest 2.5mg', 'Faptest 25mg'],
    ['Faptest 20mg', 'Faptest 5mg 20 tabletas'], ['Faptest tabletas', 'Faptest jarabe'],
    ['Faptest 5mg 20 tabs', 'Faptest 5mg 30 tabletas'], ['B12', 'B6'],
    ['Faptest 5mg/10ml', 'Faptest 5mg/20ml'],
  ]) {
    const result = compareFapProducts(query, saved);
    assert.equal(result.kind, 'conflict', `${query} / ${saved}`);
    assert.equal(result.score, 0);
  }
});

test('errores de escritura, abreviaturas y descripciones incompletas son candidatos, nunca omisiones ni registros automáticos', () => {
  for (const [query, saved] of [
    ['Faptesst 5mg', 'Faptest 5mg'], ['Tirzepatida', 'Tirzeaptida'], ['Carvedi', 'Carvedilol'],
    ['Clonazepam', 'Clobazepam'], ['Faptest', 'Faptest 5mg'], ['Faptest 5mg', 'Faptest'],
    ['Faptest 5mg', 'Faptest Plus 5mg'], ['Faptest XR', 'Faptest'],
    ['Faptest X', 'Faptest'],
    ['Faptest 5mg', 'Faptest 0.005 g'], ['Faptest 1,000mg', 'Faptest 1000mg'],
    ['Faptest 1/2mg', 'Faptest 0.5mg'], ['Faptest 5mg tabletas', 'Faptest 5mg comprimidos'],
    ['Faptest 5mg Otroproducto', 'Faptest Otroproducto 5mg'],
    ['Losartan 50mg HCTZ 12.5mg', 'Losartan 12.5mg HCTZ 50mg'],
    ['Faptest 5mg/10ml', 'Faptest 10ml/5mg'],
  ]) {
    const result = compareFapProducts(query, saved);
    assert.ok(result.score > 0, `${query} / ${saved}: ${JSON.stringify(result)}`);
    assert.equal(result.autoConfirmable, false, `${query} / ${saved}`);
  }
  assert.equal(compareFapProducts('Tirzepatida', 'Semaglutida').score, 0);
});

test('descripciones genéricas no se usan para resolver una identidad desconocida', () => {
  for (const name of [null, '', 'el medicamento que solicita', 'las tabletas de 20 mg', 'probiioticos', 'a'.repeat(161)]) {
    assert.equal(compareFapProducts('Faptest', name).kind, 'unidentified');
  }
});

test('varios registros del mismo producto prueban su presencia y se elige uno estable, sin confundir aproximaciones', () => {
  const rows = [
    { recordId: '3', product: 'Faptesst 5 mg', enteredAt: '2026-12-16T12:00:00Z' },
    { recordId: '2', product: 'Faptest 5mg', enteredAt: '2026-12-16T14:00:00Z' },
    { recordId: '1', product: 'FAPTEST 5 mg', enteredAt: '2026-12-16T13:00:00Z' },
    { recordId: '4', product: 'Faptest 50mg', enteredAt: '2026-12-16T11:00:00Z' },
  ];
  const result = selectFapProductMatch('Faptest 5 mg', rows);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.selected.recordId, '1');
  assert.equal(selectFapProductMatch('Faptest 5 mg', [...rows].reverse()).selected.recordId, '1');
  assert.equal(selectFapProductMatch('Faptest 5 mg', [rows[0]]).selected, null);
});

test('al leer una decisión se vuelve a comprobar el nombre, sin confiar en una puntuación guardada', () => {
  const row = { similarityVersion: 1, status: 'registrado', origin: 'automatic', scope: { productLookup: 'Faptest 5mg' },
    report: { product: 'Faptest 5 mg' }, matching: { method: 'equivalent_name', similarity: { score: 100 } } };
  assert.equal(validFapSimilarityDecision(row), true);
  assert.equal(validFapSimilarityDecision({ ...row, report: { product: 'Faptest 50mg' } }), false);
  assert.equal(validFapSimilarityDecision({ ...row, report: { product: 'Faptesst 5mg' } }), false);
  const manual = { ...row, origin: 'manual', report: { product: 'Faptesst 5mg' }, matching: { method: 'manual_selection' } };
  assert.equal(validFapSimilarityDecision(manual), true);
  assert.equal(validFapSimilarityDecision({ ...manual, origin: 'automatic' }), false);
  assert.equal(validFapSimilarityDecision({ ...row, similarityVersion: 999 }), false);
});
