import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationView, filteredConversations, recordReview, validateCatalog } from '../src/domain.js';
import { fapIndicators } from '../src/fap-indicators.js';
import { evaluateCodeVariable } from '../src/code-evaluator.js';
import { supportsAiVariable } from '../src/evaluator.js';
import { catalogAvailability } from '../src/catalog-presentation.js';
import { fixture } from './fixtures/fap-state.js';
import { enableNavigationSummaryCache } from '../src/navigation-cache.js';
import { FapShortagePilotStore } from '../src/fap-shortage-pilot-store.js';
import { comparisonRows } from '../src/comparisons.js';
import { AtomHistoryStore } from '../src/store.js';
import { AtomReader } from '../src/atom.js';
import { navigationSummaryProjection, decodeNavigationSummary } from '../src/navigation-projection.js';
import { jsonRemoveProjection } from './fixtures/navigation-projection.js';
import { presentFapPilot } from '../src/fap-shortage-pilot.js';

const ID = 'asistente_no_registro_faltante_agotado';

test('only the two implemented hybrid definitions can activate; neither is sent to AI', () => {
  for (const id of Object.keys(fapIndicators)) {
    const { variable } = fixture(id);
    assert.equal(catalogAvailability(variable).canActivate, true);
    assert.doesNotThrow(() => validateCatalog(variable));
    assert.equal(supportsAiVariable(variable), false);
    assert.equal(evaluateCodeVariable({ country: 'HN' }, variable).value, null);
    for (const patch of [{ phase: 1 }, { method: 'IA' }, { type: 'Métrica' }]) {
      assert.equal(catalogAvailability({ ...variable, ...patch }).canActivate, false);
      assert.throws(() => validateCatalog({ ...variable, ...patch }), { code: 'VARIABLE_NOT_READY' });
    }
    assert.equal(catalogAvailability({ ...variable, id: 'asistente_dijo_agotado_por_error' }).canActivate, false);
  }
});

test('verified omissions enter summary filters and checklist without rewriting either model or claiming dual detection', () => {
  for (const id of Object.keys(fapIndicators)) {
    const { state, result, view } = fixture(id);
    const saved = structuredClone(state.evaluations);
    assert.equal(result().result.value, 1);
    assert.equal(result().effective, true);
    assert.equal(result().dualDetected, false);
    assert.equal(result().result.comparison.codeOnly, true);
    assert.equal(view().evaluationStatus, 'evaluated');
    assert.equal(filteredConversations(state, { variable: id }).length, 1);
    assert.equal(filteredConversations(state, { variable: id, agreement: 'both' }).length, 0);
    assert.deepEqual(state.evaluations, saved);
  }
});

test('a complete registered case returns zero, with the external query reference', () => {
  const { row, result } = fixture();
  Object.assign(row, { status: 'registrado', recordId: 'record-1', enteredAt: '2026-11-28T12:00:00.000Z', report: { branch: 'FA01' } });
  assert.equal(result().result.value, 0);
  assert.deepEqual(result().result.verification.requestIds, ['query-test']);
  const [evidence] = result().result.verification.cases;
  assert.equal(evidence.status, 'registrado');
  assert.equal(evidence.recordId, 'record-1');
  assert.equal(evidence.branch, 'FA01');
  assert.equal(evidence.messageId, '321');
  assert.equal(evidence.quote, 'El producto de prueba está agotado.');
  assert.equal(result().kind, null);
});

test('conversation evidence never presents a stale registered record as confirmed', () => {
  const { row, result, state } = fixture();
  Object.assign(row, { status: 'registrado', recordId: 'stale-record', enteredAt: '2026-11-28T12:00:00.000Z', report: { branch: 'FA01' } });
  state.advisorMappings[0].version++;
  const [evidence] = result().result.verification.cases;
  assert.equal(evidence.status, 'pendiente');
  assert.equal(evidence.recordId, undefined);
  assert.match(evidence.reason, /cambió o está incompleto/);
});

test('generic historical decisions become pending everywhere without erasing the audit record', () => {
  for (const policyVersion of [1, 2]) for (const status of ['registrado', 'omision_confirmada']) {
    const { row, result, state } = fixture();
    Object.assign(row, { policyVersion, country: 'HN', status, origin: 'automatic', agreed: true,
      scope: { unit: 'FA', productLookup: 'el medicamento que solicita' },
      recordId: status === 'registrado' ? 'invalid-record' : undefined,
      report: { product: 'el medicamento que solicita', branch: 'FA01' }, enteredAt: '2026-11-28T12:00:00Z',
      query: { complete: true, from: row.reportedAt, through: row.checkedAt, matchCount: status === 'registrado' ? 1 : 0 } });
    const original = structuredClone(state.fapShortageReviews);
    const item = result();
    assert.equal(item.result.value, null);
    assert.equal(item.effective, false);
    assert.match(item.result.reason, /Falta identificar un único producto/);
    assert.equal(item.result.verification.cases[0].status, 'pendiente');
    assert.equal(item.result.verification.cases[0].recordId, undefined);
    assert.deepEqual(filteredConversations(state, { variable: ID }), []);
    const pilot = presentFapPilot(state.fapShortageReviews, state.catalog);
    assert.deepEqual(pilot.flags, []);
    assert.equal(pilot.cases[0].status, 'pendiente');
    assert.equal(pilot.cases[0].recordId, null);
    assert.equal(pilot.cases[0].requestId, 'query-test');
    assert.deepEqual(state.fapShortageReviews, original);
  }
});

test('a generic saved omission cannot override a new pending check or hide another valid omission', () => {
  const { row, state, result } = fixture();
  const valid = structuredClone(row);
  Object.assign(row, { policyVersion: 2, country: 'HN', origin: 'automatic', agreed: true,
    scope: { unit: 'FA', productLookup: 'el medicamento que solicita' },
    query: { complete: true, from: row.reportedAt, through: row.checkedAt, matchCount: 0 } });
  state.fapShortageReviews.push({ ...row, id: 'pending', status: 'pendiente', flagId: null,
    scope: { unit: 'FA', productLookup: null }, reason: 'nombre_del_faltante_sin_identificar' });
  assert.equal(result().result.value, null);
  assert.equal(result().effective, false);
  state.fapShortageReviews.push({ ...valid, id: 'valid-product', candidateId: 'other-product' });
  assert.equal(result().result.value, 1);
  assert.equal(result().effective, true);
  assert.deepEqual(result().result.verification.cases.map(c => c.status), ['pendiente', 'pendiente', 'omision_confirmada']);
});

test('open windows, missing coverage, truncated or unsuccessful queries never produce an omission or an invented zero', () => {
  for (const reason of ['ventana_abierta', 'nombre_sin_coincidencia', 'cobertura_de_bi_sin_confirmar', 'consulta_truncada', 'error_de_consulta', 'nombre_del_faltante_sin_identificar']) {
    const { row, result } = fixture();
    Object.assign(row, { status: 'pendiente', reason });
    assert.equal(result().result.status, 'no_evaluado');
    assert.equal(result().result.value, null);
    assert.equal(result().effective, false);
  }
  for (const change of [r => { delete r.coverage; }, r => { r.checkedAt = '2026-11-28T12:00:00.000Z'; },
    r => { r.requestId = ''; }, r => { r.scope.regionalProductCode = ''; }, r => { r.coverage.reference = ''; },
    r => { r.coverage.type = 'otro'; }, r => { r.coverage.unit = 'OTRA'; }, r => { r.coverage.branch = 'OTRA'; },
    r => { r.coverage.from = '2026-11-28T12:00:00.000Z'; }, r => { r.coverage.through = '2026-11-28T12:00:00.000Z'; },
    r => { r.coverage.through = '2026-12-02T12:00:00.000Z'; }, r => { r.origin = 'automatic'; }]) {
    const f = fixture(); change(f.row);
    assert.equal(f.result().result.value, null);
  }
});

test('source changes, a different model cohort, another country and stale author mappings remain pending', () => {
  for (const change of [f => { f.c.country = 'GT'; }, f => { f.c.messages[0].text += ' Actualización.'; },
    f => { f.row.sourceHash = 'old'; }, f => { f.row.documentId = 'different'; }, f => { f.row.evaluationIds = ['another']; },
    f => { f.state.advisorMappings[0].version++; }, f => { f.state.advisorMappings[0].active = false; },
    f => { f.state.advisorMappings[0].atomAdvisorId = '88'; }, f => { f.state.fapShortageReviews = []; }]) {
    const f = fixture(); change(f);
    assert.equal(f.result().result.status, 'no_evaluado');
    assert.equal(f.result().kind, null);
  }
});

test('an incomplete set of products cannot become a verified zero', () => {
  const { state, row, result } = fixture();
  Object.assign(row, { status: 'registrado', recordId: 'record-1', enteredAt: '2026-11-28T12:00:00.000Z', report: { branch: 'FA01' } });
  state.fapShortageReviews.push({ ...structuredClone(row), id: 'second-product', scope: { ...row.scope, regionalProductCode: '00999' },
    status: 'pendiente', reason: 'cobertura_de_bi_sin_confirmar' });
  assert.equal(result().result.value, null);
  assert.deepEqual(result().result.verification.cases.map(item => item.status), ['registrado', 'pendiente']);
});

test('catalog inactivation applies to future snapshots without erasing already enabled historical work', () => {
  const { state, variable, result, pair } = fixture();
  variable.active = false; variable.version++;
  assert.equal(result().result.value, 1);
  for (const e of [pair.first, pair.second]) e.catalogVersions.find(v => v.id === ID).active = false;
  assert.equal(result().effective, false);
  assert.notEqual(result().result.value, 1);
});

test('FAP decisions cannot be replaced through the AI review endpoint', () => {
  const { state, c } = fixture();
  assert.throws(() => recordReview(state, c.id, { variableId: ID, evaluationId: 'evaluation', action: 'refutar' }, { id: 'user' }), { code: 'FAP_VERIFICATION_REQUIRED' });
});
test('FAP indicators are absent from the model comparison and blind validation variables', () => {
  const { state, pair } = fixture();
  const rows = comparisonRows(state, { jobId: pair.jobId, catalogVersions: pair.first.catalogVersions,
    modelProfiles: pair.profiles, cases: [{ ...pair.first, conversationId: pair.first.conversationId, country: 'HN' }] });
  assert.deepEqual(rows.map(row => row.variable.id), ['faltante_agotado']);
});

test('the navigation cache refreshes after a FAP decision or author mapping changes', () => {
  const { state, row, view } = fixture(), cache = new Map();
  const refresh = () => enableNavigationSummaryCache(state, cache);
  refresh(); assert.equal(conversationView(state, state.conversations[0]).p1, 2);
  row.status = 'pendiente'; row.reason = 'ventana_abierta';
  refresh(); assert.equal(conversationView(state, state.conversations[0]).p1, 1);
  row.status = 'omision_confirmada'; refresh(); assert.equal(conversationView(state, state.conversations[0]).p1, 2);
  state.advisorMappings[0].active = false; refresh(); assert.equal(conversationView(state, state.conversations[0]).p1, 1);
  assert.equal(view().variables.find(v => v.id === ID).result.value, null);
});

test('FAP bulk reads skip empty sets and query only the requested conversation IDs in bounded batches', async () => {
  const calls = [];
  const store = new FapShortagePilotStore({ async execute(sql, params) { calls.push({ sql, params }); return [[{ payload: { id: calls.length } }]]; } });
  assert.deepEqual(await store.readForConversations([]), []);
  const ids = Array.from({ length: 301 }, (_, i) => String(i));
  assert.equal((await store.readForConversations([...ids, ids[0]])).length, 2);
  assert.deepEqual(calls.map(c => c.params.length), [300, 1]);
  assert.ok(calls.every(c => c.sql.includes('WHERE conversation_id IN (')));
});

test('optimized Resumen preserves external decisions and refreshes them without loading whole transcripts', async () => {
  const { state, c, row } = fixture();
  c.sourceDocumentHash = 'document-hash';
  state.operationalRefs.push({ id: c.id, evaluationId: c.evaluationId });
  const reader = Object.create(AtomReader.prototype);
  reader.overviewCache = new Map();
  let fetches = 0;
  reader.fetch = async () => { fetches++; return { conversations: [structuredClone(c)] }; };
  reader.readOverview = async () => ({ conversations: [{ ...structuredClone(c), messages: [] }], countries: [] });
  const base = { async readNavigation(ids, { summaryOnly } = {}) {
    const snapshot = structuredClone(state);
    if (summaryOnly) for (const key of ['evaluations', 'jobs', 'tasks']) {
      snapshot[key] = snapshot[key].map(value => decodeNavigationSummary(key, jsonRemoveProjection(value, navigationSummaryProjection(key))));
    }
    return snapshot;
  } };
  const store = new AtomHistoryStore(base, reader);
  base.fapShortagePilot = { readForConversations: async () => structuredClone(state.fapShortageReviews) };
  base.advisorMappings = { list: async () => structuredClone(state.advisorMappings) };
  const read = async () => {
    const summary = await store.readForNavigation({}, { summaryOnly: true });
    return conversationView(summary, summary.conversations[0]);
  };
  assert.equal((await read()).p1, 2);
  assert.equal((await read()).p1, 2);
  assert.equal(fetches, 1);
  row.status = 'pendiente';
  assert.equal((await read()).p1, 1);
  row.status = 'omision_confirmada'; state.advisorMappings[0].version++;
  assert.equal((await read()).p1, 1);
});

test('FAP diferencia un bloqueo de un reintento real del par y mensaje vigentes', () => {
  const { row, state, result } = fixture();
  Object.assign(row, { status: 'pendiente', origin: 'automatic', reason: 'vinculo_de_fa_sin_verificar' });
  assert.equal(result().result.pendingCode, row.reason);
  assert.equal(result().result.verification.cases[0].pendingCode, row.reason);
  state.openFapChecks = [{ ...row, stage: 'reintento', evaluationIds: ['otro', row.evaluationIds[1]] }];
  assert.equal(result().result.pendingCode, row.reason);
  state.openFapChecks = [{ ...row, stage: 'reintento' }];
  assert.equal(result().result.pendingCode, 'reintento');
  assert.equal(result().result.value, null);
  state.openFapChecks = [];
  state.fapShortageReviews = [];
  assert.equal(result().result.pendingCode, 'sin_verificacion');
});
