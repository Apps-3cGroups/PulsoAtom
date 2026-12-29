import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../src/data/seed.js';
import { dualizeEvaluation } from './fixtures/dual-state.js';
import { migratePriceCatalog } from '../src/price-catalog-migration.js';
import { PRICE_FLAG, priceCents, priceCountries, pendingPriceResult } from '../src/price-policy.js';
import { extractPriceClaims, explicitAmounts, agreedProductNames } from '../src/price-claims.js';
import { enqueuePriceAfterEvaluation, evaluateCurrentPrices, startPriceWorker } from '../src/price-review.js';
import { conversationView, recordReview, validateCatalog } from '../src/domain.js';
import { lookupCurrentPrice } from '../src/services/onelake-prices.js';
import { PriceVerificationStore } from '../src/price-verification-store.js';
import { MysqlStore } from '../src/store.js';
import { supportsAiVariable } from '../src/evaluator.js';
import { supportsCodeVariable } from '../src/code-evaluator.js';
import { enableNavigationSummaryCache } from '../src/navigation-cache.js';
import { memoryJournal } from './fixtures/onelake-journal.js';

const date = '2026-12-07T20:00:00.000Z', name = 'Xirmen 5 mg';
const product = { unit: 'FA', code: '1101111', localCode: '1111', name, presentation: 'Frasco', purchaseUnit: '1', fractionUnit: '1', price: '100.00', taxable: '0', thirdTax: '0' };
const env = { GATEWAY_BASE_URL: 'https://gateway.example.invalid', GATEWAY_PORTAL_KEY: 'portal-pulso', AGENT_SHARED_TOKEN: 'synthetic-token-not-a-secret' };
function fixture(country = 'HN', quote = `${name} frasco: HNL 100.02`) {
  const state = createState(false);
  migratePriceCatalog(state, date);
  state.catalog = state.catalog.filter(v => [PRICE_FLAG, 'productos_solicitados'].includes(v.id));
  const variable = state.catalog.find(v => v.id === PRICE_FLAG);
  const c = { id: 'price-case', sourceDocumentId: 'doc', country, countryName: country,
    completed: true, startedAt: date, date: date.slice(0, 10), topics: [], media: [],
    client: { name: 'Sintético' }, agent: { id: 'a', name: 'Sintético' }, evaluationId: 'price-eval',
    messages: [{ id: 'm0', actor: 'cliente', text: `Busco ${name}`, timestamp: date },
      { id: 'm1', actor: 'humano', text: quote, timestamp: date }] };
  state.conversations = [c];
  state.evaluations = [{ id: c.evaluationId, createdAt: date, conversationId: c.id,
    catalogVersions: state.catalog.map(v => ({ id: v.id, version: v.version, active: v.active })),
    results: [pendingPriceResult(variable), { variableId: 'productos_solicitados', method: 'IA', status: 'evaluado', value: [name], evidence: [{ messageId: 'm0', quote: c.messages[0].text }] }] }];
  const pair = dualizeEvaluation(state, c);
  pair.profiles.forEach((p, i) => {
    Object.assign(p, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
    Object.assign(i ? pair.second : pair.first, { profileId: p.id, requestedProfileId: p.id, provider: p.provider, model: p.model });
  });
  const job = state.jobs.find(j => j.id === pair.jobId);
  Object.assign(job, { pricePolicyVersion: 1, catalogVersions: structuredClone(pair.first.catalogVersions) });
  assert.equal(enqueuePriceAfterEvaluation(state, job, c), true);
  const check = state.priceAutomaticChecks[0];
  const scope = priceCountries[country];
  let calls = 0;
  const response = { products: [{ ...product, unit: scope.unit }], unit: scope.unit, currency: scope.currency, requestId: 'synthetic-onelake', checkedAt: date, truncated: false };
  const run = async (options = {}) => {
    const outcome = await evaluateCurrentPrices({ check, conversation: c, now: () => new Date(date),
      lookup: async () => { calls++; return response; }, ...options });
    state.priceReviews = [outcome.result]; return outcome;
  };
  const view = () => conversationView(state, c, undefined, true);
  return { state, variable, c, pair, job, check, response, run, view, calls: () => calls };
}
test('price flag retains a failed query and all candidates from the retry without treating ambiguity as a verdict', async () => {
  const f = fixture(), journal = memoryJournal();
  await f.run({ journal, lookup: async () => { throw Object.assign(new Error('upstream'), { code: 'ONELAKE_QUERY_FAILED' }); } });
  f.response.products.push({ ...product, code: 'other', name: `${name} presentación alternativa` });
  await f.run({ journal });
  f.state.oneLakeQueries = journal.rows();
  const result = f.view().variables.find(v => v.id === PRICE_FLAG).result;
  assert.equal(result.value, null);
  assert.deepEqual(result.verification.consultations.map(q => q.status), ['error', 'completed']);
  assert.equal(result.verification.consultations[1].response.items.length, 2);
  assert.equal(result.verification.consultations[1].response.items[0].priceCents, 10000);
});

test('decimal rounding and the exact one-cent boundary do not use floating point subtraction', async () => {
  assert.equal(priceCents('1.005'), 101); assert.equal(priceCents('1.0049'), 100);
  assert.equal(priceCents('100.010'), 10001); assert.equal(priceCents('0.004'), 0);
  for (const input of [null, '', '-1', 'NaN', '1e4']) assert.equal(priceCents(input), null);
  for (const [quote, value] of [['99.98', 1], ['99.99', 0], ['100.00', 0], ['100.01', 0], ['100.02', 1]]) {
    const f = fixture('HN', `${name} frasco: HNL ${quote}`); await f.run();
    const v = f.view().variables.find(v => v.id === PRICE_FLAG);
    assert.equal(v.result.value, value); assert.equal(v.automaticFlagVisible, !!value);
    assert.equal(v.dualDetected, false); assert.equal(v.result.verification.cases[0].quotedCents, priceCents(quote));
  }
});
for (const [country, scope] of Object.entries(priceCountries)) test(`${country}: scopes to its unit/currency and publishes saved message evidence`, async () => {
  const f = fixture(country, `${name} frasco: ${scope.currency} 100.02`);
  await f.run();
  const v = f.view().variables.find(v => v.id === PRICE_FLAG);
  assert.equal(v.result.value, 1); assert.equal(v.result.verification.unit, scope.unit);
  assert.equal(v.result.verification.currency, scope.currency);
  assert.deepEqual(v.result.evidence, [{ messageId: 'm1', quote: f.c.messages[1].text }]);
  assert.equal(f.calls(), 1);
  assert.equal(enqueuePriceAfterEvaluation(f.state, f.job, f.c), true);
  assert.equal(f.state.priceAutomaticChecks[0].id, f.check.id);
});
test('no money is invented from concentrations, telephone numbers, client prices or images', async () => {
  for (const text of [`${name}, 20 tabletas`, 'Teléfono 9999-1000', '[Imagen]', 'Disponible']) {
    const f = fixture('HN', text); const { result } = await f.run();
    assert.equal(result.status, 'no_evaluado'); assert.equal(f.calls(), 0);
  }
  const f = fixture(); f.c.messages[1].actor = 'cliente';
  assert.equal((await f.run()).result.status, 'no_evaluado'); assert.equal(f.calls(), 0);
});
test('currency, total, promotions, negations and ambiguous quantities do not generate differences', async () => {
  for (const [text, reason] of [[`${name} USD 100`, 'moneda_distinta'], [`${name} total HNL 100`, 'alcance_no_comparable'],
    [`${name} oferta HNL 100`, 'alcance_no_comparable'], [`${name} no cuesta HNL 100`, 'alcance_no_comparable'],
    [`${name} 2 frascos HNL 100`, 'cantidad_sin_identificar'], [`${name} HNL 100 o HNL 90`, 'precio_ambiguo'],
    [`${name} HNL 1.234`, 'precio_ambiguo']]) {
    const f = fixture('HN', text), { result } = await f.run();
    assert.equal(result.cases[0].reason, reason, text); assert.equal(result.value, null); assert.equal(f.calls(), 0);
  }
  assert.equal(explicitAmounts('100,02 lempiras', 'HN')[0].cents, 10002);
  assert.equal(explicitAmounts('HNL 1,234.50', 'HN')[0].cents, 123450);
  assert.equal(explicitAmounts('precio 100,02', 'HN')[0].cents, 10002);
  assert.equal(explicitAmounts('-100 lempiras', 'HN').length, 0);
});
test('nearby context only resolves a price-only reply, not an unrecognized alternative product', async () => {
  const f = fixture('HN', 'Cuesta HNL 100.02 el frasco');
  await f.run(); assert.equal(f.view().variables.find(v => v.id === PRICE_FLAG).result.value, 1);
  const alternative = fixture('HN', 'OtroMedicamento HNL 100.02');
  await alternative.run(); assert.equal(alternative.calls(), 0);
  assert.deepEqual(agreedProductNames([{ results: [{ variableId: 'productos_solicitados', status: 'evaluado', value: [name] }] },
    { results: [{ variableId: 'productos_solicitados', status: 'evaluado', value: ['Otro'] }] }], f.c.messages), []);
});
test('zero, missing price, ambiguous product, incompatible presentation and truncated data abstain', async () => {
  for (const [patch, reason] of [[{ products: [{ ...product, price: '0' }] }, 'precio_no_disponible'],
    [{ products: [{ ...product, price: null }] }, 'precio_no_disponible'], [{ products: [] }, 'sin_coincidencia'],
    [{ products: [product, { ...product, code: 'other' }] }, 'producto_ambiguo'],
    [{ products: [{ ...product, presentation: 'Caja' }] }, 'presentacion_sin_identificar'],
    [{ truncated: true }, 'consulta_incompleta'], [{ requestId: null }, 'consulta_incompleta'],
    [{ unit: 'FE' }, 'consulta_incompleta']]) {
    const f = fixture(); Object.assign(f.response, patch); const { result } = await f.run();
    assert.equal(result.value, null); assert.equal(result.cases[0].reason, reason);
  }
});
test('a mixed review only publishes proven differences; incomplete cases cannot become a zero', async () => {
  const f = fixture('HN', `${name} frasco HNL 100.02\n${name} 2 frascos HNL 150`);
  await f.run(); assert.equal(f.view().variables.find(v => v.id === PRICE_FLAG).result.value, 1);
  f.c.messages[1].text = f.c.messages[1].text.replace('100.02', '100.00');
  const { result } = await f.run(); assert.equal(result.value, null);
});
test('a pack of ten is never compared to an unspecified single tablet', async () => {
  const f = fixture('HN', `${name} comprimidos HNL 100.02`);
  f.response.products = [{ ...product, name: `${name}, 10 comprimidos`, presentation: 'Comprimidos' }];
  assert.equal((await f.run()).result.cases[0].reason, 'presentacion_sin_identificar');
  f.c.messages[1].text = `${name} 10 comprimidos HNL 100.02`;
  assert.equal((await f.run()).result.value, 1);
});
test('explicit quantities and concentrations must match even when the agreed product name is broad', async () => {
  for (const text of ['Xirmen 5 mg 2 tabletas HNL 100.02', 'Xirmen 8 mg tableta HNL 100.02', 'Xirmen 0.5 mg tableta HNL 100.02']) {
    const f = fixture('HN', text);
    f.check.productNames = ['Xirmen'];
    f.response.products = [{ ...product, name: 'Xirmen 5 mg, 1 de 10 tabletas', presentation: 'Tabletas', purchaseUnit: '10', fractionUnit: '10' }];
    assert.equal((await f.run()).result.cases[0].reason, 'presentacion_sin_identificar', text);
  }
});
test('stale sources, countries, catalog snapshots and tampered amounts cannot publish flags', async () => {
  for (const mutate of [f => { f.c.messages[1].text += ' actualizado'; }, f => { f.state.priceReviews[0].country = 'SV'; },
    f => { f.state.priceReviews[0].catalogVersion++; }, f => { f.state.priceReviews[0].cases[0].quotedCents = 999; },
    f => { f.state.priceReviews[0].jobId = 'other'; }, f => { f.state.priceReviews[0].cases[0].quote = 'fake'; }]) {
    const f = fixture(); await f.run(); mutate(f);
    const v = f.view().variables.find(v => v.id === PRICE_FLAG);
    assert.equal(v.automaticFlagVisible, false); assert.equal(v.result.value, null);
  }
});
test('a supervisor can refute a price finding without erasing the saved comparison', async () => {
  const f = fixture(); await f.run();
  recordReview(f.state, f.c.id, { variableId: PRICE_FLAG, evaluationId: f.pair.first.id, expectedReviewId: null,
    expectedVerdictId: null, action: 'refutar', reason: 'falta_contexto', comment: 'Cotización de otra presentación.' }, { id: 'supervisor', name: 'Sintético' });
  const v = f.view().variables.find(v => v.id === PRICE_FLAG);
  assert.equal(v.kind, 'refuted'); assert.equal(v.result.verification.cases[0].differenceCents, 2);
});
test('catalog migration is one-time, preserves history and later deactivation, and routes the flag to code', () => {
  const state = createState(false), old = structuredClone(state.catalogVersions.find(v => v.itemId === PRICE_FLAG));
  assert.equal(migratePriceCatalog(state, date), true);
  const v = state.catalog.find(v => v.id === PRICE_FLAG);
  assert.equal(v.active, true); assert.equal(supportsAiVariable(v), false); assert.equal(supportsCodeVariable(v), true);
  assert.deepEqual(state.catalogVersions.find(v => v.id === old.id), old);
  assert.doesNotThrow(() => validateCatalog(v));
  for (const patch of [{ phase: 1 }, { type: 'Descriptor' }, { method: 'IA' }]) assert.throws(() => validateCatalog({ ...v, ...patch }), { code: 'VARIABLE_NOT_READY' });
  v.active = false; assert.equal(migratePriceCatalog(state), false); assert.equal(v.active, false);
  for (const id of ['promocion_aplicable_omitida', 'descuento_aplicable_omitido']) assert.equal(state.catalog.find(v => v.id === id).active, false);
});
test('old, disabled, comparison, demo or incomplete jobs never enqueue a price review', () => {
  for (const mutate of [f => { delete f.job.pricePolicyVersion; }, f => { f.job.catalogVersions.find(v => v.id === PRICE_FLAG).active = false; },
    f => { f.job.purpose = 'comparison'; }, f => { f.job.demo = true; }, f => { f.state.evaluations.pop(); }]) {
    const f = fixture(); mutate(f); assert.equal(enqueuePriceAfterEvaluation(f.state, f.job, f.c), false);
  }
});
test('new persisted price evidence invalidates cached navigation counts', async () => {
  const f = fixture(), cache = new Map();
  enableNavigationSummaryCache(f.state, cache);
  assert.equal(conversationView(f.state, f.c).p2, 0);
  await f.run(); enableNavigationSummaryCache(f.state, cache);
  assert.equal(conversationView(f.state, f.c).p2, 1);
});
function connector(rows = [product], patch = {}) {
  const queries = [];
  return { queries, fetchImpl: async (url, options) => {
    if (url.endsWith('/v1/tools')) return Response.json({ tools: [{ key: 'onelake', status: 'active' }] });
    queries.push(JSON.parse(options.body).body.query);
    return Response.json({ ok: true, tool_key: 'onelake', method: 'POST', path: '/query', request_uuid: 'synthetic-query',
      upstream_status_code: 200, response: { columns: Object.keys(product), rows, row_count: rows.length, truncated: false, ...patch } });
  } };
}
test('OneLake query scopes the country, reads price and product tax markers and safely handles literal source names', async () => {
  const remote = connector();
  const r = await lookupCurrentPrice({ country: 'HN', productName: name, env, fetchImpl: remote.fetchImpl, now: () => new Date(date) });
  assert.equal(r.products[0].price, '100.00'); assert.equal(r.checkedAt, date);
  assert.match(remote.queries[0], /codigo_unidad_negocio = 'FA'/);
  assert.match(remote.queries[0], /TRY_CAST\(activo AS INTEGER\) = 1/);
  assert.match(remote.queries[0], /impuesto_obligatorio.*admite_isv_tercera/);
  assert.doesNotMatch(remote.queries[0], /promocion|precio_sin_descuento|faltantes|catalogo_sucursales/);
  const escaped = connector([]);
  await lookupCurrentPrice({ country: 'HN', productName: "Xirmen' OR 1=1 --", env, fetchImpl: escaped.fetchImpl });
  assert.doesNotMatch(escaped.queries[0], /OR 1=1 --/);
  for (const row of [{ ...product, unit: 'FE' }, { ...product, name: 'Other 50 mg' }]) await assert.rejects(
    lookupCurrentPrice({ country: 'HN', productName: name, env, fetchImpl: connector([row]).fetchImpl }), { code: 'INVALID_PRICE_RESPONSE' });
  await assert.rejects(lookupCurrentPrice({ country: 'CO', productName: name, env, fetchImpl: remote.fetchImpl }), { code: 'PRICE_SCOPE_REQUIRED' });
});
test('queue and evidence use transactional insertion and lease-fenced completion', async () => {
  const statements = [], args = [];
  const connection = { async beginTransaction() {}, async query() { return [[]]; }, async execute(sql, values) { statements.push(sql); args.push(values); return [[]]; }, async commit() { statements.push('commit'); }, async rollback() {}, release() {} };
  const store = Object.create(MysqlStore.prototype); store.pool = { async getConnection() { return connection; } };
  store.priceVerifications = new PriceVerificationStore(store.pool);
  const f = fixture();
  await store.transaction(state => { state.evaluations.push({ id: 'e', catalogVersions: [], results: [] }); state.priceAutomaticChecks = [f.check]; });
  assert.ok(statements.findIndex(s => s.startsWith('INSERT INTO evaluations')) < statements.findIndex(s => s.startsWith('INSERT IGNORE INTO price_verifications')));
  assert.equal(statements.at(-1), 'commit');
  const repository = new PriceVerificationStore(connection);
  await repository.finish({ id: 'check', token: 'lease' }, { value: 1 });
  assert.match(statements.at(-1), /lease_token = \? AND completed_at IS NULL/);
  assert.deepEqual(args.at(-1).slice(-2), ['check', 'lease']);
});
test('worker resumes persisted work and failures remain unevaluated with bounded retries', async () => {
  const f = fixture(); let pending = { ...f.check, token: 'lease', attempts: 3 }, calls = 0, resolve;
  const done = new Promise(r => { resolve = r; });
  const worker = startPriceWorker({ readFapRecoveryContext: async () => f.state, priceVerifications: {
    claim: async () => { const c = pending; pending = null; return c; },
    renew: async () => true,
    finish: async (check, result, retryAt) => resolve({ result, retryAt }),
  } }, { lookup: async () => { calls++; throw new Error('synthetic error'); }, now: () => new Date(date) });
  try { const { result, retryAt } = await done; assert.equal(result.value, null); assert.equal(result.reason, 'error_de_consulta'); assert.equal(retryAt, null); assert.equal(calls, 1); }
  finally { await worker.stop(); }
});

test('GT usa el impuesto marcado para el producto, conserva la base y descarta una referencia adulterada', async () => {
  const f = fixture('GT', name + ' frasco GTQ 158.13');
  Object.assign(f.response.products[0], { price: '141.19', taxable: '1' });
  const { result } = await f.run();
  const item = result.cases[0];
  assert.equal(item.product.basePrice, '141.19');
  assert.equal(item.product.taxPercent, 12);
  assert.equal(item.catalogCents, 15813);
  const visible = () => f.view().variables.find(v => v.id === PRICE_FLAG).result;
  assert.equal(visible().value, 0);
  Object.assign(item, { catalogCents: 14119, value: 1, differenceCents: 1694 });
  item.product.price = '141.19';
  assert.equal(visible().value, null);
});

test('no atribuye el impuesto de GT a otros países, exentos, referencias incompletas ni promociones', async () => {
  for (const [country, taxable, thirdTax] of [['GT',null,'0'],['GT','1','1'],['GT','2','0'],['SV','1','0'],['HN','1','0']]) {
    const f = fixture(country, name + ' frasco ' + priceCountries[country].currency + ' 100.02');
    Object.assign(f.response.products[0], { taxable, thirdTax });
    const { result } = await f.run();
    assert.equal(result.cases[0].reason, 'precio_final_sin_confirmar');
    assert.equal(result.value, null);
    assert.equal(result.cases[0].differenceCents, null);
  }
  const f = fixture('GT', name + ' frasco GTQ 120.00\nPrecio con descuento aplicado');
  const { result } = await f.run();
  assert.equal(result.cases[0].reason, 'alcance_no_comparable');
  assert.equal(result.value, null);
});
