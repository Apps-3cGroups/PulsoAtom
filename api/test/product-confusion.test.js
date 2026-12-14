import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../src/data/seed.js';
import { dualizeEvaluation } from './fixtures/dual-state.js';
import { memoryJournal } from './fixtures/onelake-journal.js';
import { migrateProductConfusionCatalog } from '../src/product-confusion-catalog-migration.js';
import { PRODUCT_CONFUSION_FLAG as FLAG, pendingProductConfusionResult } from '../src/product-confusion-policy.js';
import { validProductExtraction, agreedProductPairs } from '../src/product-pairs.js';
import { enqueueProductConfusionAfterEvaluation, evaluateProductConfusion, startProductConfusionWorker } from '../src/product-confusion-review.js';
import { conversationView } from '../src/domain.js';
import { validateEvaluation, evaluationSchema } from '../src/evaluator.js';
import { lookupProductIdentity } from '../src/services/onelake-product-identity.js';
import { priceCountries } from '../src/price-policy.js';
import { ProductConfusionVerificationStore } from '../src/product-confusion-verification-store.js';
import { MysqlStore } from '../src/store.js';
import { enableNavigationSummaryCache } from '../src/navigation-cache.js';
import { clefFlashEvaluationSchema } from '../src/services/clefFlashSchema.js';
import { gemmaEvaluationSchema } from '../src/services/gemmaSchema.js';
import { ClefDecisionEvaluator } from '../src/clef-decision-evaluator.js';

const date = '2026-12-14T18:00:00.000Z';
const a = 'Producto Sintetico 5 mg', b = 'Producto Sintetico 10 mg';
const product = (name, unit = 'FA') => ({ unit, code: name === a ? '1001' : '1002', localCode: name === a ? '1' : '2',
  name, ingredient: 'Ingrediente sintético', concentration: name === a ? '5 mg' : '10 mg', presentation: 'Tableta', publicPresentation: 'Caja', active: '1' });
function fixture({ country = 'HN', requested = a, responded = b, text = `Tenemos ${responded}.`, relation = 'respuesta', complete = true } = {}) {
  const state = createState(false); migrateProductConfusionCatalog(state, date);
  state.catalog = state.catalog.filter(v => v.id === FLAG); const variable = state.catalog[0];
  const c = { id: 'product-case', sourceDocumentId: 'doc', country, countryName: country, completed: true,
    startedAt: date, date: date.slice(0, 10), topics: [], media: [], client: { name: 'Sintético' }, agent: { id: 'a', name: 'Sintético' }, evaluationId: 'product-eval',
    messages: [{ id: 'm0', actor: 'cliente', text: `Necesito ${requested}.`, timestamp: date }, { id: 'm1', actor: 'humano', text, timestamp: date }] };
  const extraction = { product_pairs: [{ request_message_id: 'm0', response_message_id: 'm1', requested_product: requested, responded_product: responded, relation }], product_scope_complete: complete };
  state.conversations = [c];
  state.evaluations = [{ id: c.evaluationId, createdAt: date, conversationId: c.id,
    catalogVersions: state.catalog.map(v => ({ id: v.id, version: v.version, active: v.active })),
    results: [{ ...pendingProductConfusionResult(variable), productExtraction: extraction }] }];
  const pair = dualizeEvaluation(state, c);
  pair.profiles.forEach((p, i) => { Object.assign(p, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
    Object.assign(i ? pair.second : pair.first, { profileId: p.id, requestedProfileId: p.id, provider: p.provider, model: p.model }); });
  const job = state.jobs.find(j => j.id === pair.jobId);
  Object.assign(job, { productConfusionPolicyVersion: 1, catalogVersions: structuredClone(pair.first.catalogVersions) });
  assert.equal(enqueueProductConfusionAfterEvaluation(state, job, c), true);
  const check = state.productConfusionAutomaticChecks[0], unit = priceCountries[country]?.unit;
  const response = name => ({ products: [product(name, unit)], unit, checkedAt: date, requestId: `query-${name}`, truncated: false });
  const run = async (options = {}) => { const outcome = await evaluateProductConfusion({ check, conversation: c, now: () => new Date(date), lookup: async ({ productName }) => response(productName), ...options });
    state.productConfusionReviews = [outcome.result]; return outcome; };
  const view = () => conversationView(state, c, undefined, true).variables.find(v => v.id === FLAG);
  return { state, variable, c, pair, job, check, extraction, response, run, view };
}
for (const country of Object.keys(priceCountries)) test(`${country}: only catalog-verified confusion is visible with both messages and lookup references`, async () => {
  const f = fixture({ country }); assert.equal(f.view().automaticFlagVisible, false);
  const journal = memoryJournal(); await f.run({ journal }); f.state.oneLakeQueries = journal.rows();
  const v = f.view(); assert.equal(v.result.value, 1); assert.equal(v.automaticFlagVisible, true); assert.equal(v.dualDetected, false);
  assert.deepEqual(v.result.evidence.map(e => e.messageId), ['m0', 'm1']);
  assert.ok(v.result.verification.cases[0].differences.some(d => d.field === 'concentration'));
  assert.equal(v.result.verification.consultations.length, 2);
  assert.equal(v.result.verification.consultations[0].response.items[0].concentration, '5 mg');
  assert.equal(enqueueProductConfusionAfterEvaluation(f.state, f.job, f.c), true);
  assert.equal(f.state.productConfusionAutomaticChecks[0].id, f.check.id);
});
test('same SKU and explicit alternatives are not confusion; they do not certify therapeutic equivalence', async () => {
  for (const options of [{ responded: a }, { text: `Como alternativa tenemos ${b}.`, relation: 'alternativa' }]) {
    const f = fixture(options); await f.run(); assert.equal(f.view().result.value, 0); assert.equal(f.view().automaticFlagVisible, false);
  }
});
test('negation, questions, corrections, unclear relations and unannounced alternatives remain pending', async () => {
  for (const options of [{ text: `No tenemos ${b}.` }, { text: `Tenemos ${b}?` }, { text: `Disculpe, tenemos ${b}.` },
    { text: `Como alternativa tenemos ${b}.` }, { relation: 'incierto' }, { relation: 'alternativa' }]) {
    const f = fixture(options); await f.run(); assert.equal(f.view().result.value, null, JSON.stringify(options));
  }
});
test('a reply listing both products is not evidence that the original request was confused', async () => {
  const f = fixture({ text: `Tenemos ${a} y ${b}.` }); await f.run(); assert.equal(f.view().result.value, null);
});
test('a later customer message invalidates the old request-response pairing', async () => {
  const f = fixture(); f.c.messages.splice(1, 0, { id: 'clarification', actor: 'cliente', text: `Mejor ${b}.`, timestamp: date });
  await f.run(); assert.equal(f.view().result.value, null);
});
test('missing, ambiguous, truncated, inactive, foreign and inconsistent identities never accuse the assistant', async () => {
  for (const patch of [r => r.products = [], r => r.products.push({ ...r.products[0], code: 'extra' }), r => r.truncated = true,
    r => r.requestId = null, r => r.checkedAt = 'invalid', r => r.unit = 'FE', r => r.products[0].active = '0',
    r => r.products[0].unit = 'FE', r => r.products[0].code = '1001', r => r.products[0].localCode = '1']) {
    const f = fixture(); await f.run({ lookup: async ({ productName }) => { const r = f.response(productName); if (productName === b) patch(r); return r; } });
    assert.equal(f.view().result.value, null);
  }
});
test('a failed query remains in the flag alongside a successful retry', async () => {
  const f = fixture(), journal = memoryJournal();
  assert.equal((await f.run({ journal, lookup: async () => { throw new Error('synthetic'); } })).retry, true);
  assert.equal(f.view().result.value, null); await f.run({ journal }); f.state.oneLakeQueries = journal.rows();
  assert.equal(f.view().result.value, 1); assert.deepEqual(f.view().result.verification.consultations.map(q => q.status), ['error', 'error', 'completed', 'completed']);
});
test('global absence requires complete agreement and closed text-only coverage', async () => {
  const incomplete = fixture({ responded: a, complete: false }); await incomplete.run(); assert.equal(incomplete.view().result.value, null);
  for (const mutate of [f => f.c.completed = false, f => f.c.media = ['imagen']]) {
    const f = fixture({ responded: a }); mutate(f); await f.run(); assert.equal(f.view().result.value, null);
  }
  const positive = fixture({ complete: false }); await positive.run(); assert.equal(positive.view().result.value, 1);
});
test('disagreeing model extractions cannot supply a verified pair', () => {
  const f = fixture(); f.pair.second.results[0].productExtraction.product_pairs[0].relation = 'incierto';
  assert.deepEqual(agreedProductPairs([f.pair.first, f.pair.second], f.c, FLAG), { pairs: [], complete: false });
  assert.equal(enqueueProductConfusionAfterEvaluation(f.state, f.job, f.c), true); assert.deepEqual(f.state.productConfusionAutomaticChecks[0].pairs, []);
});
test('stale source, version, document, job or model pair cannot publish saved evidence', async () => {
  for (const mutate of [r => r.sourceHash = 'other', r => r.jobId = 'other', r => r.documentId = 'other', r => r.country = 'SV',
    r => r.catalogVersions[0].version++, r => r.evaluationIds.pop(), r => r.policyVersion++, r => r.pairs = []]) {
    const f = fixture(); await f.run(); mutate(f.state.productConfusionReviews[0]); assert.equal(f.view().result.value, null);
  }
});
test('new saved evidence invalidates navigation count cache', async () => {
  const f = fixture(), cache = new Map(); enableNavigationSummaryCache(f.state, cache); assert.equal(conversationView(f.state, f.c).p2, 0);
  await f.run(); enableNavigationSummaryCache(f.state, cache); assert.equal(conversationView(f.state, f.c).p2, 1);
});
test('catalog activation is audited once and respects later manual inactivation', () => {
  const f = fixture(); assert.ok(f.state.catalogAudit.some(a => a.itemId === FLAG));
  f.variable.active = false; assert.equal(migrateProductConfusionCatalog(f.state), false); assert.equal(f.variable.active, false);
});
test('old, demo, comparison, disabled and incomplete executions do not enqueue', () => {
  for (const mutate of [f => delete f.job.productConfusionPolicyVersion, f => f.job.demo = true, f => f.job.purpose = 'comparison',
    f => f.job.catalogVersions[0].active = false, f => f.state.evaluations.pop()]) {
    const f = fixture(); mutate(f); assert.equal(enqueueProductConfusionAfterEvaluation(f.state, f.job, f.c), false);
  }
});
test('extraction contract rejects invented names, IDs, reversed roles, duplicates and excess pairs', () => {
  const f = fixture(); assert.equal(validProductExtraction(f.extraction, f.c), true);
  for (const mutate of [e => e.product_pairs[0].requested_product = 'Inventado', e => e.product_pairs[0].response_message_id = 'missing',
    e => e.product_pairs[0].request_message_id = 'm1', e => e.product_pairs.push(e.product_pairs[0]), e => e.product_scope_complete = 'true',
    e => e.product_pairs = Array(21).fill(e.product_pairs[0])]) {
    const e = structuredClone(f.extraction); mutate(e); assert.equal(validProductExtraction(e, f.c), false);
  }
  const schema = evaluationSchema([f.variable]).properties.results.properties[FLAG]; assert.ok(schema.required.includes('product_pairs'));
  const raw = { results: { [FLAG]: { status: 'evaluado', value: 1, reason: 'Hipótesis del modelo.', evidence_message_ids: ['m1'], ...f.extraction } } };
  const v = validateEvaluation(raw, [f.variable], f.c, { partial: true }); assert.deepEqual(v.validationErrors, []);
  assert.equal(v.results[0].value, null); assert.equal(v.results[0].productExtraction.originalDecision.value, 1);
  raw.results[FLAG].product_pairs[0].response_message_id = 'invented';
  assert.ok(validateEvaluation(raw, [f.variable], f.c, { partial: true }).validationErrors[0].rules.includes('invalid_product_pairs'));
});
test('both structured model schemas require literal pairs bound to the actual message IDs', () => {
  const f = fixture();
  for (const schema of [clefFlashEvaluationSchema, gemmaEvaluationSchema]) {
    const branches = schema([f.variable], f.c).properties.results.properties[FLAG].anyOf;
    for (const branch of branches) {
      assert.ok(branch.required.includes('product_pairs')); assert.ok(branch.required.includes('product_scope_complete'));
      assert.deepEqual(branch.properties.product_pairs.items.properties.response_message_id.enum, ['m0', 'm1']);
      assert.equal(branch.properties.product_pairs.items.additionalProperties, false);
    }
  }
});
test('native decisions without extraction capability stay pending without inventing products', async () => {
  const f = fixture(), evaluator = new ClefDecisionEvaluator({ baseUrl: 'https://gateway.example.invalid', token: 'synthetic', portalKey: 'test', toolKey: 'clef', model: 'clef-synthetic',
    fetchImpl: async () => assert.fail('Unsupported extraction must not invoke a model') });
  const result = await evaluator.evaluate(f.c, [f.variable]);
  assert.deepEqual(result.validationErrors, []); assert.equal(result.results[0].value, null);
  assert.equal(result.results[0].unavailabilityCode, 'unsupported_product_extraction');
  assert.deepEqual(result.results[0].productExtraction.product_pairs, []);
});
const env = { GATEWAY_BASE_URL: 'https://gateway.example.invalid', GATEWAY_PORTAL_KEY: 'portal-pulso', AGENT_SHARED_TOKEN: 'synthetic-test-token' };
function connector(rows = [product(a)], patch = {}) {
  const requests = []; return { requests, fetchImpl: async (url, options) => {
    if (url.endsWith('/v1/tools')) return Response.json({ tools: [{ key: 'onelake', status: 'active' }] });
    requests.push(JSON.parse(options.body).body);
    return Response.json({ ok: true, tool_key: 'onelake', method: 'POST', path: '/query', request_uuid: 'synthetic-query', upstream_status_code: 200,
      response: { columns: Object.keys(product(a)), rows, row_count: rows.length, truncated: false, ...patch } });
  } };
}
test('OneLake reads bounded active same-country identities and rejects malformed responses', async () => {
  const remote = connector(); const result = await lookupProductIdentity({ country: 'HN', productName: a, env, fetchImpl: remote.fetchImpl });
  assert.equal(result.products[0].concentration, '5 mg'); assert.equal(remote.requests[0].max_rows, 30);
  assert.match(remote.requests[0].query, /codigo_unidad_negocio = 'FA'/); assert.match(remote.requests[0].query, /TRY_CAST\(activo AS INTEGER\) = 1/);
  assert.doesNotMatch(remote.requests[0].query, /precio|faltantes|sucursales|sustituto/);
  const escaped = connector([]); await lookupProductIdentity({ country: 'HN', productName: "Product' OR 1=1 --", env, fetchImpl: escaped.fetchImpl });
  assert.doesNotMatch(escaped.requests[0].query, /OR 1=1 --/);
  for (const [rows, patch] of [[[product(a, 'FE')], {}], [[{ ...product(a), active: '0' }], {}], [[product(a)], { row_count: 2 }], [[product(a)], { truncated: null }]]) {
    await assert.rejects(lookupProductIdentity({ country: 'HN', productName: a, env, fetchImpl: connector(rows, patch).fetchImpl }), { code: 'INVALID_PRODUCT_IDENTITY_RESPONSE' });
  }
});
test('queue insertion shares the evaluation transaction and completion is lease-fenced', async () => {
  const statements = []; const connection = { async beginTransaction() {}, async query() { return [[]]; }, async execute(sql) { statements.push(sql); return [[]]; }, async commit() { statements.push('commit'); }, async rollback() {}, release() {} };
  const store = Object.create(MysqlStore.prototype); store.pool = { async getConnection() { return connection; } };
  store.productConfusionVerifications = new ProductConfusionVerificationStore(store.pool);
  await store.transaction(state => { state.evaluations.push({ id: 'e', catalogVersions: [], results: [] }); state.productConfusionAutomaticChecks = [fixture().check]; });
  assert.ok(statements.findIndex(s => s.startsWith('INSERT INTO evaluations')) < statements.findIndex(s => s.startsWith('INSERT IGNORE INTO product_confusion_verifications')));
  assert.equal(statements.at(-1), 'commit'); await new ProductConfusionVerificationStore(connection).finish({ id: 'c', token: 'lease' }, {});
  assert.match(statements.at(-1), /lease_token = \? AND completed_at IS NULL/);
});
test('worker refuses stale work and bounds retries without converting failures into zero', async () => {
  for (const [stale, attempts] of [[true, 1], [false, 1], [false, 3]]) {
    const f = fixture(); let queued = { ...f.check, token: 'lease', attempts, ...(stale ? { sourceHash: 'old' } : {}) }, resolve, calls = 0;
    const done = new Promise(r => resolve = r);
    const worker = startProductConfusionWorker({ readFapRecoveryContext: async () => f.state, productConfusionVerifications: {
      claim: async () => { const c = queued; queued = null; return c; }, renew: async () => true, finish: async (c, result, retryAt) => resolve({ result, retryAt }),
    } }, { now: () => new Date(date), lookup: async () => { calls++; throw new Error('synthetic'); } });
    try { const { result, retryAt } = await done;
      if (stale) { assert.equal(result, null); assert.equal(calls, 0); }
      else { assert.equal(calls, 2); assert.equal(!!retryAt, attempts < 3); f.state.productConfusionReviews = [result]; assert.equal(f.view().result.value, null); }
    } finally { await worker.stop(); }
  }
});
