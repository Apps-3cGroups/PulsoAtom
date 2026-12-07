import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPriceCents } from '../src/services/priceEvidence.js';
import { canActivateCatalogDraft, activationReason } from '../src/services/catalogAvailability.js';
import { buildMessageFlags } from '../src/services/messageFlags.js';

test('all supported monetary displays carry currency and two decimal places, including tolerance and zero', () => {
  for (const currency of ['HNL', 'USD', 'GTQ', 'NIO', 'CRC', 'MXN', 'DOP']) {
    assert.match(formatPriceCents(10002, currency), new RegExp(currency));
    assert.match(formatPriceCents(10002, currency), /100[.,]02/);
    assert.match(formatPriceCents(1, currency), /0[.,]01/);
    assert.match(formatPriceCents(0, currency), /0[.,]00/);
  }
  for (const value of [null, undefined, NaN, -1, 1.2]) assert.equal(formatPriceCents(value, 'HNL'), 'No disponible');
  assert.equal(formatPriceCents(100, null), 'No disponible');
});
test('price catalog activation retains its implemented contract and its evidence links to the source message', () => {
  const item = { id: 'asistente_dio_info_incorrecta', phase: 2, type: 'Flag', method: 'IA + código',
    availability: { canActivate: true, integration: 'onelake-price', reason: 'Precio actual de OneLake.' } };
  assert.equal(canActivateCatalogDraft(item, item), true); assert.match(activationReason(item), /OneLake/);
  for (const patch of [{ phase: 1 }, { method: 'IA' }, { type: 'Métrica' }]) assert.equal(canActivateCatalogDraft(item, { ...item, ...patch }), false);
  const variable = { ...item, kind: 'normal', automaticFlagVisible: true, result: { integration: 'onelake-price', status: 'evaluado', value: 1,
    comparison: { codeOnly: true, cells: [] }, evidence: [{ messageId: 'm', quote: 'Precio sintético HNL 100.02' }] } };
  const index = buildMessageFlags({ messages: [{ id: 'm', text: 'Precio sintético HNL 100.02' }], variables: [variable] });
  assert.deepEqual(index.byMessage.get('m'), [variable]);
});
