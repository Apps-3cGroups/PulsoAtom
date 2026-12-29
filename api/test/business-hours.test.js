import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createState } from '../src/data/seed.js';
import { dualizeEvaluation } from './fixtures/dual-state.js';
import { memoryJournal } from './fixtures/onelake-journal.js';
import { createApp } from '../src/app.js';
import { newToken, tokenHash } from '../src/auth.js';
import { PRICE_FLAG, pendingPriceResult } from '../src/price-policy.js';
import { migratePriceCatalog } from '../src/price-catalog-migration.js';
import { migrateBusinessHoursCatalog } from '../src/business-hours-catalog-migration.js';
import { businessHoursCountries, BUSINESS_HOURS_SOURCE, branchHoursQuality } from '../src/business-hours-policy.js';
import { extractBusinessHoursClaims } from '../src/business-hours-claims.js';
import { BranchHoursService } from '../src/services/branch-hours.js';
import { enqueuePriceAfterEvaluation, evaluateCurrentPrices, startPriceWorker } from '../src/price-review.js';
import { conversationView, validateCatalog } from '../src/domain.js';

const date = '2026-12-08T19:00:00.000Z';
const sourceBranch = (country = 'HN', patch = {}) => ({ id: '223', country, countryId: businessHoursCountries[country].id,
  unit: businessHoursCountries[country].unit, code: `${businessHoursCountries[country].unit}21`, name: 'TGU - Las Minitas',
  rawOpening: '07:00:00', rawClosing: '22:00:00', opening: '07:00', closing: '22:00', active: true, administrative: false, ...patch });
function fixture(quote = 'FA21: atendemos de 7 am a 9 pm', country = 'HN') {
  const state = createState(false); migratePriceCatalog(state, date); migrateBusinessHoursCatalog(state, date);
  state.catalog = state.catalog.filter(v => [PRICE_FLAG, 'productos_solicitados'].includes(v.id));
  const variable = state.catalog.find(v => v.id === PRICE_FLAG);
  const c = { id: 'hours-test', sourceDocumentId: 'doc', country, countryName: country, completed: true,
    startedAt: date, date: date.slice(0, 10), topics: [], media: [], client: { name: 'Sintético' },
    agent: { id: 'a', name: 'Sintético' }, evaluationId: 'hours-eval',
    messages: [{ id: 'm0', actor: 'cliente', text: '¿Cuál es el horario de Las Minitas?', timestamp: date },
      { id: 'm1', actor: 'humano', text: quote, timestamp: date }] };
  state.conversations = [c];
  state.evaluations = [{ id: c.evaluationId, createdAt: date, conversationId: c.id,
    catalogVersions: state.catalog.map(v => ({ id: v.id, version: v.version, active: v.active })),
    results: [pendingPriceResult(variable), { variableId: 'productos_solicitados', method: 'IA', status: 'evaluado',
      value: ['Xirmen 5 mg'], evidence: [] }] }];
  const pair = dualizeEvaluation(state, c);
  pair.profiles.forEach((p, i) => {
    Object.assign(p, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
    Object.assign(i ? pair.second : pair.first, { profileId: p.id, requestedProfileId: p.id, provider: p.provider, model: p.model });
  });
  const job = state.jobs.find(j => j.id === pair.jobId);
  Object.assign(job, { pricePolicyVersion: 1, businessHoursPolicyVersion: 1, catalogVersions: structuredClone(pair.first.catalogVersions) });
  assert.equal(enqueuePriceAfterEvaluation(state, job, c), true);
  const check = state.priceAutomaticChecks[0], journal = memoryJournal();
  const response = { source: BUSINESS_HOURS_SOURCE, reference: 'current_general', country, countryId: businessHoursCountries[country].id,
    unit: businessHoursCountries[country].unit, requestId: 'hours-query-test', checkedAt: date, truncated: false, branches: [sourceBranch(country)] };
  let calls = 0;
  const run = async (options = {}) => {
    const outcome = await evaluateCurrentPrices({ check, conversation: c, journal, now: () => new Date(date),
      lookup: async () => ({ products: [{ name: 'Xirmen 5 mg', unit: 'FA', code: '111', presentation: 'Frasco', purchaseUnit: '1', fractionUnit: '1', price: '100.00', taxable: '0', thirdTax: '0' }],
        unit: 'FA', currency: 'HNL', truncated: false, requestId: 'price-query-test', checkedAt: date }),
      hoursLookup: async () => { calls++; return response; }, ...options });
    state.priceReviews = [outcome.result]; state.oneLakeQueries = journal.rows(); return outcome;
  };
  const view = () => conversationView(state, c, undefined, true).variables.find(v => v.id === PRICE_FLAG);
  return { state, variable, c, pair, job, check, response, run, view, calls: () => calls, journal };
}

for (const country of Object.keys(businessHoursCountries)) test(`${country}: hours flow runs after dual evaluation and retains source/message/query evidence in the existing flag`, async () => {
  const f = fixture(`${businessHoursCountries[country].unit}21: atendemos de 7 a.m. a 9 p.m.`, country);
  await f.run(); const v = f.view();
  assert.equal(v.automaticFlagVisible, true); assert.equal(v.result.value, 1); assert.equal(f.calls(), 1);
  assert.equal(v.result.verification.businessHours.cases[0].branch.unit, businessHoursCountries[country].unit);
  assert.equal(v.result.verification.businessHours.cases[0].closing, '21:00');
  assert.equal(v.result.verification.consultations[0].integration, 'branch-hours');
  assert.equal(v.result.verification.consultations[0].response.items[0].rawClosing, '22:00:00');
  assert.equal(v.result.evidence[0].messageId, 'm1');
});
test('matched, mismatched, opening-only and closing-only assertions use exact minutes', async () => {
  for (const [quote, value] of [['Atendemos de 7 am a 10 pm', 0], ['Atendemos de 07:00 a 22:00', 0],
    ['Abrimos a las 8 am', 1], ['Cerramos a las 10 pm', 0], ['El cierre es a las 21:59', 1]]) {
    const f = fixture(quote); await f.run(); assert.equal(f.view().result.value, value, quote);
  }
});
test('ambiguous, special-day, conditional, negative and overnight source hours cannot become discrepancies', async () => {
  for (const quote of ['Atendemos de 7 a 9', 'Hoy atendemos de 7 am a 9 pm', 'El domingo atendemos de 7 am a 9 pm',
    'No cerramos a las 9 pm', 'Creo que cerramos a las 9 pm', 'El horario es de 7 am a 9 pm todos los días',
    '¿Cerramos a las 9 pm?', 'Abierto 24 horas', 'Cerramos a las 9 pm si hay demanda',
    'Cerramos a las 9 pm o las 10 pm', 'Cerramos a las 9 pm excepto en temporada alta']) {
    const f = fixture(quote); await f.run(); assert.equal(f.view().result.value, null, quote); assert.equal(f.calls(), 0, quote);
  }
  for (const [rawOpening, rawClosing] of [['08:00:00','08:00:00'], ['07:00:00','09:00:00'], ['08:00:00','05:00:00'],
    ['19:00:00','22:00:00'], ['00:00:00','00:00:00'], [null,null], ['invalid','22:00:00']]) {
    const f = fixture(); Object.assign(f.response.branches[0], { rawOpening, rawClosing }); await f.run();
    assert.equal(f.view().result.value, null); assert.equal(f.view().result.verification.businessHours.cases[0].branch.rawClosing, rawClosing);
  }
});
test('source scope, inactive/admin/service records, truncated queries and missing references fail closed', async () => {
  for (const patch of [{ country: 'SV' }, { countryId: 5 }, { unit: 'FE' }, { truncated: true }, { requestId: null },
    { source: 'other' }, { reference: 'historical' }, { checkedAt: 'invalid' }, { branches: [] }]) {
    const f = fixture(); Object.assign(f.response, patch); await f.run(); assert.equal(f.view().result.value, null, JSON.stringify(patch));
  }
  for (const patch of [{ active: false }, { administrative: true }, { administrative: null }, { name: 'Bodega Las Minitas' },
    { name: 'Contac Center' }, { code: 'Informatica' }, { country: 'SV' }, { countryId: 5 }]) {
    const f = fixture(); Object.assign(f.response.branches[0], patch); await f.run(); assert.equal(f.view().result.value, null, JSON.stringify(patch));
  }
});
test('unknown, multiple, foreign-country and recently changed branches cannot borrow a previous branch', async () => {
  for (const quote of ['FE21 atendemos de 7 am a 9 pm', 'FA99 atendemos de 7 am a 9 pm',
    'FA21 y FA22: atendemos de 7 am a 9 pm', 'La sucursal de Las Lomas atiende de 7 am a 9 pm']) {
    const f = fixture(quote); await f.run(); assert.equal(f.view().result.value, null, quote);
  }
  const f = fixture('Atendemos de 7 am a 9 pm');
  f.response.branches.push(sourceBranch('HN', { id: '224', code: 'FA22', name: 'Las Minitas' }));
  await f.run(); assert.equal(f.view().result.value, null);
});
test('client claims, product amounts and telephone numbers do not trigger lookups', async () => {
  const f = fixture('Producto HNL 100.00. Teléfono 9999-1000'); await f.run(); assert.equal(f.calls(), 0);
  f.c.messages[1].actor = 'cliente'; f.c.messages[1].text = 'Atendemos de 7 am a 9 pm';
  assert.deepEqual(extractBusinessHoursClaims(f.c), []);
});
test('special-day context and newer unresolved locations cannot inherit a general schedule', async () => {
  const f=fixture('Atendemos de 7 am a 9 pm'); f.c.messages[0].text='¿Cuál es el horario de Las Minitas el domingo?';
  assert.equal(extractBusinessHoursClaims(f.c)[0].reason,'alcance_especial');
  const other=fixture(); other.c.messages.splice(1,0,{id:'new-question',actor:'cliente',text:'¿Y en Las Lomas?',timestamp:date});
  other.c.messages[2].text='Atendemos de 7 am a 9 pm';
  await other.run(); assert.equal(other.state.priceReviews[0].businessHours.cases[0].reason,'sin_sucursal');
});
test('worker dispatches a persisted hours check after the two local models and retains lease fencing', async () => {
  const f=fixture(), check={...f.check,token:'lease',attempts:1}; let queued=true, finish;
  const completed=new Promise(resolve=>{finish=resolve;});
  const store={oneLakeQueries:f.journal,readFapRecoveryContext:async()=>f.state,priceVerifications:{
    claim:async()=>queued ? (queued=false,check) : null, renew:async()=>true,
    finish:async (claimed,result,retry)=>finish({claimed,result,retry}) }};
  const worker=startPriceWorker(store,{hoursLookup:async()=>f.response,now:()=>new Date(date)});
  try {const saved=await completed; assert.equal(saved.claimed.token,'lease'); assert.equal(saved.result.businessHours.value,1); assert.equal(saved.retry,null);}
  finally {await worker.stop();}
});
test('price/hour decisions combine without converting pending checks into compliance', async () => {
  for (const [price, hours, value] of [['100.00', '10 pm', 0], ['100.02','10 pm',1], ['100.00','9 pm',1],
    ['100.00','9',null], ['100.02','9',1]]) {
    const f = fixture(`Xirmen 5 mg frasco HNL ${price}\nAtendemos de 7 am a ${hours}`);
    f.check.productNames = ['Xirmen 5 mg']; await f.run(); assert.equal(f.view().result.value, value, `${price} ${hours}`);
  }
});
test('historical price evidence remains historical; disabled catalog items are not reactivated', async () => {
  const state = createState(false); migratePriceCatalog(state, date);
  const item = state.catalog.find(v => v.id === PRICE_FLAG), version = item.version;
  item.active = false;
  assert.equal(migrateBusinessHoursCatalog(state, date), true);
  assert.equal(item.active, false); assert.equal(item.version, version + 1);
  assert.equal(state.catalogVersions.find(v => v.id === `${PRICE_FLAG}:${version}`).snapshot.businessHoursPolicyVersion, undefined);
  assert.doesNotThrow(() => validateCatalog(item));
  assert.equal(migrateBusinessHoursCatalog(state), false);
});
test('current source, model pair, catalog version and original quoted time must agree before publishing', async () => {
  for (const mutate of [f => { f.c.messages[1].text += ' actualizado'; }, f => { f.state.priceReviews[0].catalogVersion++; },
    f => { f.state.priceReviews[0].evaluationIds = ['other','pair']; }, f => { f.state.priceReviews[0].businessHours.source='other'; },
    f => { f.state.priceReviews[0].businessHours.cases[0].closing='10:00'; },
    f => { f.state.priceReviews[0].businessHours.consultation.branches[0].rawClosing='21:00:00'; },
    f => { f.state.priceReviews[0].country = 'SV'; }]) {
    const f = fixture(); await f.run(); mutate(f); assert.equal(f.view().automaticFlagVisible, false);
  }
});
test('a failed query is retained and retries create a new attempt, without falsely marking the conversation', async () => {
  const f = fixture();
  assert.equal((await f.run({ hoursLookup: async () => { throw Object.assign(new Error('secret upstream text'), { code:'HOURS_QUERY_FAILED' }); } })).retry, true);
  assert.equal(f.view().result.value, null);
  await f.run();
  const history = f.view().result.verification.consultations;
  assert.deepEqual(history.map(q=>q.status), ['error','completed']);
  assert.ok(!JSON.stringify(history).includes('secret upstream'));
});
test('SQL lookup restricts both source country and unit, projects safe fields and bounds results', async () => {
  let captured;
  const service = new BranchHoursService(null, { pool: { execute: async (...args) => {
    captured=args; return [[{ ...sourceBranch(), active:1, administrative:0, GeminiKey:'DO NOT EXPOSE', correoSucursal:'private' }]];
  } }, now:()=>new Date(date) });
  const result = await service.lookup({ country:'HN', branchCode:'FA21' });
  assert.deepEqual(captured[1], [4,'FA']);
  assert.match(captured[0].sql, /LIMIT 201/); assert.match(captured[0].sql, /s.isActivo = 1/);
  assert.doesNotMatch(captured[0].sql, /GeminiKey|correoSucursal|SELECT\s+\*/);
  assert.equal(result.branches[0].comparable, true); assert.ok(!JSON.stringify(result).includes('DO NOT EXPOSE'));
  assert.equal(result.checkedAt,date); assert.ok(result.requestId);
  assert.deepEqual((await service.lookup({ country:'HN', query:"x' OR 1=1" })).branches, []);
});
test('authenticated API validates filters, supports supervisors, and exposes no write endpoint', async () => {
  const state=createState(false), token=newToken(); let calls=0;
  state.users=[{id:'u',name:'Supervisor',role:'supervisor',active:true}];
  state.sessions=[{id:tokenHash(token),userId:'u',expiresAt:new Date(Date.now()+60000).toISOString()}];
  const store={read:async()=>state};
  const service={lookup:async input=>{calls++;return {country:input.country,branches:[sourceBranch()],requestId:'test'};}};
  const app=createApp(store,{demo:false,basePath:'/pulsoAtom',origin:'http://localhost',sessionHours:8},undefined,null,{}, {businessHours:service});
  const path='/pulsoAtom/api/reference/branch-hours', cookie=`pulso_session=${token}`;
  await request(app).get(path).query({country:'HN'}).expect(401);
  for(const query of [{},{country:'BR'},{country:'HN',branchCode:'FE01'},{country:'HN',sql:'SELECT secret'},{country:'HN',query:'x'}]) {
    await request(app).get(path).set('Cookie',cookie).query(query).expect(422);
  }
  const response=await request(app).get(path).set('Cookie',cookie).query({country:'HN',branchCode:'fa21'}).expect(200);
  assert.equal(response.headers['cache-control'],'no-store'); assert.equal(calls,1);
  await request(app).post(path).set('Cookie',cookie).send({}).expect(404);
});
