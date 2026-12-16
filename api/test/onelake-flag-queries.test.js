import test from 'node:test';
import assert from 'node:assert/strict';
import { queryForFlag, flagQueryEvidence, OneLakeFlagQueryStore } from '../src/onelake-flag-queries.js';
import { sourceFingerprint } from '../src/evaluation-context.js';
import { memoryJournal } from './fixtures/onelake-journal.js';

const conversation = { id: 'c', sourceDocumentId: 'd', country: 'HN', messages: [{ id: 'm', actor: 'humano', text: 'Producto agotado.' }] };
const check = { conversationId: 'c', documentId: 'd', sourceHash: sourceFingerprint(conversation), evaluationIds: ['e1', 'e2'], messageId: 'm', type: 'agotado' };
const scope = { country: 'HN', unit: 'FA', productName: 'Producto de prueba', faUsername: 'USER.TEST' };
const variable = { id: 'asistente_no_registro_faltante_agotado' };
const evaluation = { sourceHash: check.sourceHash, modelReviews: [{ evaluationId: 'e1' }, { evaluationId: 'e2' }] };

test('each lookup starts a durable attempt before the connector; failure, retry and candidate evidence remain separate', async () => {
  const journal = memoryJournal();
  await assert.rejects(queryForFlag({ journal, check, scope, integration: 'fap', lookup: async () => {
    assert.equal(journal.rows()[0].status, 'in_progress');
    throw Object.assign(new Error('secret-token upstream detail'), { code: 'AI_UNAVAILABLE', requestId: 'failed-reference' });
  } }));
  const answer = { requestId: 'successful-reference', complete: true, truncated: false, scannedCount: 4,
    similarityVersion: 1, unidentifiedCount: 0,
    rejected: [{ product: 'Faptest 50mg', recordId: 'other', token: 'secret-token',
      similarity: { kind: 'conflict', reason: 'concentracion_o_presentacion_distinta', token: 'secret-token' } }],
    matches: [{ product: 'Producto de prueba', recordId: 'r', branch: 'FA01', enteredAt: '2026-12-08 16:00:00+00', token: 'secret-token',
      similarity: { version: 1, kind: 'similar', score: 90, reason: 'escritura_parecida_requiere_revision', token: 'secret-token' } }] };
  assert.equal(await queryForFlag({ journal, check, scope, integration: 'fap', lookup: async () => answer }), answer);
  const rows = journal.rows();
  assert.equal(rows.length, 2); assert.notEqual(rows[0].id, rows[1].id);
  assert.deepEqual(rows.map(row => row.status), ['error', 'completed']);
  assert.equal(rows[1].response.items[0].enteredAt, '2026-12-08T16:00:00.000Z');
  assert.equal(rows[1].response.scannedCount, 4);
  assert.equal(rows[1].response.count, 1);
  assert.equal(rows[1].response.items[0].similarity.score, 90);
  assert.equal(rows[1].response.rejected[0].similarity.kind, 'conflict');
  assert.ok(!JSON.stringify(rows).includes('secret-token'));
  assert.equal(flagQueryEvidence(rows, { variable, conversation, evaluation }).length, 2);
});

test('failure to journal prevents an unrecorded remote lookup', async () => {
  let called = false;
  await assert.rejects(queryForFlag({ journal: { async start() { throw new Error('database unavailable'); } },
    check, scope, integration: 'fap', lookup: async () => { called = true; } }));
  assert.equal(called, false);
});

test('history cannot leak from another conversation, document, evaluation, country or flag', async () => {
  const journal = memoryJournal();
  await queryForFlag({ journal, check, scope, integration: 'fap', lookup: async () => ({ requestId: 'q', matches: [], complete: true, truncated: false }) });
  const [row] = journal.rows();
  for (const patch of [{ conversationId: 'other' }, { documentId: 'other' }, { sourceHash: 'old' },
    { evaluationIds: ['old'] }, { scope: { ...scope, country: 'SV' } }, { flagIds: ['other'] }]) {
    assert.deepEqual(flagQueryEvidence([{ ...row, ...patch }], { variable, conversation, evaluation }), []);
  }
  assert.deepEqual(flagQueryEvidence([row], { variable, conversation: { ...conversation, messages: [] }, evaluation }), []);
});

test('journal reads are scoped to one source and append new attempts instead of replacing an earlier query', async () => {
  const calls = [];
  const store = new OneLakeFlagQueryStore({ async execute(sql, params) { calls.push({ sql, params }); return [[]]; } });
  const row = { ...check, id: 'query', startedAt: '2026-12-08T16:00:00Z' };
  await store.start(row); await store.finish(row); await store.readForConversation('c', check.sourceHash);
  assert.match(calls[0].sql, /INSERT INTO onelake_flag_queries/);
  assert.match(calls[1].sql, /WHERE id = \?/);
  assert.match(calls[2].sql, /WHERE conversation_id = \? AND source_hash = \?/);
  assert.deepEqual(calls[2].params, ['c', check.sourceHash]);
});
