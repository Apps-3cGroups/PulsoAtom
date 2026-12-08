import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../src/data/seed.js';
import { dualizeEvaluation } from './fixtures/dual-state.js';
import { migrateSubstitutionCatalog } from '../src/substitution-catalog-migration.js';
import { substitutionIndicators, pendingSubstitutionResult } from '../src/substitution-policy.js';
import { enqueueSubstitutionsAfterEvaluation, evaluateSubstitutions, startSubstitutionWorker } from '../src/substitution-review.js';
import { conversationView, validateCatalog, recordReview } from '../src/domain.js';
import { priceCountries } from '../src/price-policy.js';
import { lookupSubstitutions, substitutionQuery } from '../src/services/onelake-substitutions.js';
import { supportsAiVariable } from '../src/evaluator.js';
import { supportsCodeVariable } from '../src/code-evaluator.js';
import { enableNavigationSummaryCache } from '../src/navigation-cache.js';
import { SubstitutionVerificationStore } from '../src/substitution-verification-store.js';
import { MysqlStore } from '../src/store.js';
import { memoryJournal } from './fixtures/onelake-journal.js';

const date = '2026-12-08T15:00:00.000Z';
const name = 'Producto Prueba 5 mg';
const offerId = 'asistente_ofrecio_sustituto', brandOfferId = 'asistente_ofrecio_sustituto_marca_propia';
const product = { unit: 'FA', code: '1100001', localCode: '1', name, active: '1', substituteCode: '2',
  substituteName: 'Alternativa Sintetica 5 mg 10 tabletas', substituted: 'si', substitutes: [
    { unit: 'FA', code: '1100002', localCode: '2', name: 'Alternativa Sintetica 5 mg 10 tabletas', active: '1', ownBrand: 'Marca Propia', presentation: 'Tabletas' },
  ] };
function fixture(country = 'HN', offer = 0, text = 'Gracias por consultar.') {
  const state = createState(false); migrateSubstitutionCatalog(state, date);
  state.catalog = state.catalog.filter(v => Object.hasOwn(substitutionIndicators, v.id) || ['productos_solicitados', offerId, brandOfferId].includes(v.id));
  const c = { id: 'substitution-case', sourceDocumentId: 'doc', country, countryName: country,
    completed: true, startedAt: date, date: date.slice(0, 10), topics: [], media: [], client: { name: 'Cliente sintético' },
    agent: { id: 'a', name: 'Asesor sintético' }, evaluationId: 'substitution-eval',
    messages: [{ id: 'm0', actor: 'cliente', text: `Busco ${name}`, timestamp: date },
      { id: 'm1', actor: 'humano', text, timestamp: date }] };
  state.conversations = [c];
  state.evaluations = [{ id: c.evaluationId, createdAt: date, conversationId: c.id,
    catalogVersions: state.catalog.map(v => ({ id: v.id, version: v.version, active: v.active })),
    results: [...state.catalog.filter(v => Object.hasOwn(substitutionIndicators, v.id)).map(pendingSubstitutionResult),
      { variableId: 'productos_solicitados', method: 'IA', status: 'evaluado', value: [name], evidence: [{ messageId: 'm0', quote: c.messages[0].text }] },
      ...[offerId, brandOfferId].map(variableId => ({ variableId, method: 'IA', status: 'evaluado', value: offer,
        evidence: offer ? [{ messageId: 'm1', quote: text }] : [] }))] }];
  const pair = dualizeEvaluation(state, c);
  pair.profiles.forEach((p, i) => {
    Object.assign(p, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
    Object.assign(i ? pair.second : pair.first, { profileId: p.id, requestedProfileId: p.id, provider: p.provider, model: p.model });
  });
  const job = state.jobs.find(j => j.id === pair.jobId);
  Object.assign(job, { substitutionPolicyVersion: 1, catalogVersions: structuredClone(pair.first.catalogVersions) });
  const enqueue = () => { assert.equal(enqueueSubstitutionsAfterEvaluation(state, job, c), true); return state.substitutionAutomaticChecks[0]; };
  let check = enqueue(), calls = 0;
  const p = structuredClone(product); p.unit = priceCountries[country].unit; p.substitutes[0].unit = p.unit;
  const response = { products: [p], unit: p.unit, requestId: 'synthetic-onelake', checkedAt: date, truncated: false };
  const run = async (options = {}) => {
    const outcome = await evaluateSubstitutions({ check, conversation: c, now: () => new Date(date), lookup: async () => { calls++; return response; }, ...options });
    state.substitutionReviews = [outcome.result]; return outcome;
  };
  const view = () => conversationView(state, c, undefined, true);
  const values = () => Object.fromEntries(view().variables.filter(v => Object.hasOwn(substitutionIndicators, v.id)).map(v => [substitutionIndicators[v.id].field, v.result.value]));
  return { state, c, pair, job, response, run, view, values, requeue: () => { check = enqueue(); }, get check() { return check; }, calls: () => calls };
}

test('one substitution lookup is preserved in all four related flags with its declared target and original request', async () => {
  const f = fixture(), journal = memoryJournal();
  await f.run({ journal }); f.state.oneLakeQueries = journal.rows();
  assert.equal(journal.rows().length, 1);
  for (const v of f.view().variables.filter(v => Object.hasOwn(substitutionIndicators, v.id))) {
    const [query] = v.result.verification.consultations;
    assert.equal(query.messageId, 'm0');
    assert.equal(query.response.items[0].substituteCode, '2');
    assert.equal(query.response.items[0].substitutes[0].ownBrand, 'Marca Propia');
    assert.equal(query.requestId, 'synthetic-onelake');
  }
});

for (const country of Object.keys(priceCountries)) test(`${country}: declared substitute and private brand produce the four saved checks in the same country`, async () => {
  const f = fixture(country); await f.run();
  assert.deepEqual(f.values(), { applicable: 1, omitted: 1, ownBrandApplicable: 1, ownBrandOmitted: 1 });
  for (const v of f.view().variables.filter(v => Object.hasOwn(substitutionIndicators, v.id))) {
    assert.equal(v.automaticFlagVisible, true); assert.equal(v.dualDetected, false);
    assert.deepEqual(v.result.evidence, [{ messageId: 'm0', quote: f.c.messages[0].text }]);
    assert.equal(v.result.verification.unit, priceCountries[country].unit);
  }
  assert.equal(f.calls(), 1);
  const id = f.check.id; f.requeue(); assert.equal(f.check.id, id);
});
test('a positively offered declared substitute clears both omissions but retains applicability', async () => {
  const f = fixture('HN', 1, 'Le ofrezco Alternativa Sintetica 5 mg 10 tabletas.'); await f.run();
  assert.deepEqual(f.values(), { applicable: 1, omitted: 0, ownBrandApplicable: 1, ownBrandOmitted: 0 });
  assert.equal(f.view().variables.find(v => v.id === 'sustituto_aplicable_no_ofrecido').result.verification.cases[0].offerEvidence[0].messageId, 'm1');
});
test('an unrelated or negated offer never clears an omission as a verified declared offer', async () => {
  for (const text of ['Le ofrezco Otro Producto.', 'No tenemos Alternativa Sintetica 5 mg 10 tabletas.', 'Alternativa Sintetica 5 mg 10 tabletas estará disponible mañana.']) {
    const f = fixture('HN', 1, text); await f.run();
    assert.equal(f.values().omitted, null); assert.equal(f.values().applicable, 1);
  }
});
test('declared absence and an external brand preserve distinct meanings', async () => {
  const f = fixture(); Object.assign(f.response.products[0], { substituteCode: '0', substituteName: null, substituted: 'no', substitutes: [] }); await f.run();
  assert.deepEqual(f.values(), { applicable: 0, omitted: 0, ownBrandApplicable: 0, ownBrandOmitted: 0 });
  const other = fixture(); other.response.products[0].substitutes[0].ownBrand = 'Otros'; await other.run();
  assert.deepEqual(other.values(), { applicable: 1, omitted: 1, ownBrandApplicable: 0, ownBrandOmitted: 0 });
});
test('unknown brand never becomes a private brand because the product name contains a brand word', async () => {
  const f = fixture(); f.response.products[0].substitutes[0].ownBrand = null; await f.run();
  assert.deepEqual(f.values(), { applicable: 1, omitted: 1, ownBrandApplicable: null, ownBrandOmitted: null });
});
test('missing, ambiguous, contradictory or inactive catalog relations remain unevaluated', async () => {
  for (const mutate of [r => { r.products = []; }, r => { r.products.push({ ...product, code: 'other' }); },
    r => { r.truncated = true; }, r => { r.unit = 'WRONG'; }, r => { r.requestId = null; },
    r => { r.products[0].substituteCode = '0'; }, r => { r.products[0].substituteCode = '1'; },
    r => { r.products[0].substitutes = []; }, r => { r.products[0].substitutes[0].active = '0'; },
    r => { r.products[0].substitutes[0].unit = 'FE'; }, r => { r.products[0].substitutes[0].localCode = '999'; },
    r => { r.products[0].substitutes[0].name = 'Nombre contradictorio'; }]) {
    const f = fixture(); mutate(f.response); await f.run();
    assert.deepEqual(Object.values(f.values()), [null, null, null, null]);
  }
});
test('open, multimedia and unknown-author conversations cannot prove an omitted offer', async () => {
  for (const mutate of [f => { f.c.completed = false; }, f => { f.c.media = ['archivo']; },
    f => { f.c.messages[1].actor = 'desconocido'; }]) {
    const f = fixture(); mutate(f);
    const { result } = await f.run(); assert.equal(result.cases[0].decisions.applicable.value, 1);
    assert.equal(result.cases[0].decisions.omitted.value, null);
  }
});
test('model disagreement or missing offer variables never becomes an omission', async () => {
  for (const mutate of [f => { f.pair.second.results.find(r => r.variableId === offerId).value = 1; },
    f => { f.pair.second.results.find(r => r.variableId === offerId).status = 'no_evaluado'; },
    f => { f.job.catalogVersions.find(r => r.id === offerId).active = false; }]) {
    const f = fixture(); mutate(f); f.requeue(); await f.run();
    assert.equal(f.values().omitted, null); assert.equal(f.values().applicable, 1);
  }
});
test('private brand omission needs the own-brand votes too; partial mentions prevent false omissions', async () => {
  const f = fixture(); f.pair.second.results.find(r => r.variableId === brandOfferId).status = 'no_evaluado'; f.requeue(); await f.run();
  assert.equal(f.values().ownBrandOmitted, null);
  const mention = fixture('HN', 0, 'También está la Alternativa Sintetica.'); await mention.run();
  assert.equal(mention.values().omitted, null);
  const conflict = fixture(); conflict.pair.second.results.find(r => r.variableId === brandOfferId).value = 1; conflict.requeue(); await conflict.run();
  assert.equal(conflict.values().omitted, null);
});
test('client claims and offers before the request cannot verify an assistant offer', async () => {
  const f = fixture('HN', 1, 'Le ofrezco Alternativa Sintetica 5 mg 10 tabletas.');
  f.c.messages[1].actor = 'cliente'; assert.equal((await f.run()).result.cases[0].decisions.omitted.value, null);
  const earlier = fixture('HN', 1, 'Le ofrezco Alternativa Sintetica 5 mg 10 tabletas.');
  earlier.c.messages.reverse(); assert.equal((await earlier.run()).result.cases[0].decisions.omitted.value, null);
});
test('generic or ungrounded products skip the lookup; a partial product scope cannot produce an all-clear', async () => {
  const f = fixture(); for (const e of [f.pair.first, f.pair.second]) e.results.find(r => r.variableId === 'productos_solicitados').value = ['el medicamento'];
  f.requeue(); await f.run(); assert.equal(f.calls(), 0); assert.equal(f.values().applicable, null);
  const partial = fixture(); partial.pair.second.results.find(r => r.variableId === 'productos_solicitados').value.push('Otro'); partial.requeue();
  Object.assign(partial.response.products[0], { substituteCode: '0', substituteName: null, substituted: 'no', substitutes: [] });
  await partial.run(); assert.equal(partial.values().applicable, null);
});
test('stale source, evaluation, catalog or changed saved evidence cannot publish flags', async () => {
  for (const mutate of [f => { f.c.messages[1].text += ' cambio'; }, f => { f.state.substitutionReviews[0].jobId = 'other'; },
    f => { f.state.substitutionReviews[0].evaluationIds[1] = 'other'; }, f => { f.state.substitutionReviews[0].country = 'SV'; },
    f => { f.state.substitutionReviews[0].catalogVersions.forEach(v => v.version++); },
    f => { f.state.substitutionReviews[0].cases[0].requestEvidence[0].quote = 'inventada'; }]) {
    const f = fixture(); await f.run(); mutate(f); assert.deepEqual(Object.values(f.values()), [null, null, null, null]);
  }
});
test('human refutation keeps catalog evidence and new evidence invalidates navigation counts', async () => {
  const f = fixture(); const cache = new Map(); enableNavigationSummaryCache(f.state, cache); assert.equal(conversationView(f.state, f.c).p2, 0);
  await f.run(); enableNavigationSummaryCache(f.state, cache); assert.equal(conversationView(f.state, f.c).p2, 4);
  recordReview(f.state, f.c.id, { variableId: 'sustituto_aplicable_no_ofrecido', evaluationId: f.pair.first.id,
    expectedReviewId: null, expectedVerdictId: null, action: 'refutar', reason: 'falta_contexto', comment: 'Revisión sintética.' }, { id: 'supervisor', name: 'Sintético' });
  const v = f.view().variables.find(v => v.id === 'sustituto_aplicable_no_ofrecido'); assert.equal(v.kind, 'refuted');
  assert.equal(v.result.verification.cases[0].product.substituteCode, '2');
});
test('catalog activation is audited, one-time and preserves the calculated contracts and later deactivation', () => {
  const state = createState(false), before = structuredClone(state.catalogVersions);
  assert.equal(migrateSubstitutionCatalog(state, date), true); assert.equal(state.catalogAudit.length, 4);
  for (const v of state.catalog.filter(v => Object.hasOwn(substitutionIndicators, v.id))) {
    assert.equal(v.active, true); assert.equal(supportsAiVariable(v), false); assert.equal(supportsCodeVariable(v), true);
    assert.doesNotThrow(() => validateCatalog(v)); assert.throws(() => validateCatalog({ ...v, phase: 1 }), { code: 'VARIABLE_NOT_READY' });
    assert.deepEqual(state.catalogVersions.find(s => s.id === `${v.id}:1`), before.find(s => s.id === `${v.id}:1`)); v.active = false;
  }
  assert.equal(migrateSubstitutionCatalog(state), false);
  assert.ok(state.catalog.filter(v => Object.hasOwn(substitutionIndicators, v.id)).every(v => !v.active));
});
test('old, disabled, demo, comparison and incomplete jobs cannot enqueue substitution checks', () => {
  for (const mutate of [f => { delete f.job.substitutionPolicyVersion; }, f => { f.job.demo = true; },
    f => { f.job.purpose = 'comparison'; }, f => { f.job.catalogVersions.forEach(r => { r.active = false; }); },
    f => { f.state.evaluations.pop(); }]) {
    const f = fixture(); mutate(f); assert.equal(enqueueSubstitutionsAfterEvaluation(f.state, f.job, f.c), false);
  }
});
const env = { GATEWAY_BASE_URL: 'https://gateway.example.invalid', AGENT_SHARED_TOKEN: 'synthetic-token-not-a-secret', GATEWAY_PORTAL_KEY: 'portal-pulso' };
function connector(p = product, patch = {}) {
  const { substitutes, ...source } = p;
  const target = substitutes[0] || Object.fromEntries(Object.keys(product.substitutes[0]).map(k => [k, null]));
  const row = { ...source, ...Object.fromEntries(Object.entries(target).map(([k, v]) => [`target_${k}`, v])) };
  return async (url) => url.endsWith('/v1/tools') ? Response.json({ tools: [{ key: 'onelake', status: 'active' }] })
    : Response.json({ ok: true, tool_key: 'onelake', method: 'POST', path: '/query', request_uuid: 'synthetic-query', upstream_status_code: 200,
      response: { columns: Object.keys(row), rows: [row], row_count: 1, truncated: false, ...patch } });
}
test('OneLake uses a same-country local-code join and reads the declared target brand, not sales history', async () => {
  const query = substitutionQuery('SV', "Producto' OR 1=1 --");
  assert.match(query, /p.codigo_unidad_negocio = 'FE'/); assert.match(query, /s.codigo_producto = p.codigo_producto_sustituto/);
  assert.match(query, /s.codigo_unidad_negocio = p.codigo_unidad_negocio/); assert.match(query, /s.marca_propia/);
  assert.doesNotMatch(query, /OR 1=1 --|FROM sustitucion|precio_producto|catalogo_sucursales/);
  const response = await lookupSubstitutions({ country: 'HN', productName: name, env, fetchImpl: connector(), now: () => new Date(date) });
  assert.deepEqual(response.products, [product]); assert.equal(response.checkedAt, date);
  await assert.rejects(lookupSubstitutions({ country: 'SV', productName: name, env, fetchImpl: connector() }), { code: 'INVALID_SUBSTITUTION_RESPONSE' });
  await assert.rejects(lookupSubstitutions({ country: 'HN', productName: name, env, fetchImpl: connector(product, { columns: [] }) }), { code: 'INVALID_SUBSTITUTION_RESPONSE' });
});
test('the new queue is inserted with the evaluation transaction and completion is fenced by its lease', async () => {
  const statements = [], args = [];
  const connection = { async beginTransaction() {}, async query() { return [[]]; }, async execute(sql, values) { statements.push(sql); args.push(values); return [[]]; },
    async commit() { statements.push('commit'); }, async rollback() {}, release() {} };
  const store = Object.create(MysqlStore.prototype); store.pool = { async getConnection() { return connection; } };
  store.substitutionVerifications = new SubstitutionVerificationStore(store.pool);
  const f = fixture(); await store.transaction(state => { state.evaluations.push({ id: 'e', catalogVersions: [], results: [] }); state.substitutionAutomaticChecks = [f.check]; });
  assert.ok(statements.findIndex(s => s.startsWith('INSERT INTO evaluations')) < statements.findIndex(s => s.startsWith('INSERT IGNORE INTO substitution_verifications')));
  assert.equal(statements.at(-1), 'commit');
  await new SubstitutionVerificationStore(connection).finish({ id: 'check', token: 'lease' }, { cases: [] });
  assert.match(statements.at(-1), /lease_token = \? AND completed_at IS NULL/); assert.deepEqual(args.at(-1).slice(-2), ['check', 'lease']);
});
test('worker resumes persisted work and bounds technical retries without asserting absence', async () => {
  const f = fixture(); let pending = { ...f.check, token: 'lease', attempts: 3 }, finish;
  const done = new Promise(resolve => { finish = resolve; });
  const worker = startSubstitutionWorker({ readFapRecoveryContext: async () => f.state, substitutionVerifications: {
    claim: async () => { const value = pending; pending = null; return value; }, renew: async () => true,
    finish: async (check, result, retryAt) => finish({ result, retryAt }),
  } }, { lookup: async () => { throw new Error('synthetic'); }, now: () => new Date(date) });
  try { const { result, retryAt } = await done; assert.equal(retryAt, null); assert.equal(result.cases[0].decisions.applicable.value, null); }
  finally { await worker.stop(); }
});
