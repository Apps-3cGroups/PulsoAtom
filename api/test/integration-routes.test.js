import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createState } from '../src/data/seed.js';
import { AtomHistoryStore } from '../src/store.js';
import { integrationScopes, parseIntegrationClients } from '../src/integration-auth.js';
import { ModelRegistry } from '../src/model-registry.js';
import { AppError } from '../src/errors.js';

const prefix = '/pulsoAtom/api/integrations/v1';
const token = randomBytes(32).toString('base64url');
const secondToken = randomBytes(32).toString('base64url');
const hash = token => createHash('sha256').update(token).digest('hex');
const client = { id: 'call-center', tokenHash: hash(token), scopes: integrationScopes, countries: ['HN'] };
const userId = 'test-supervisor';

// Transaction ordering matches both the file store queue and MySQL app_lock.
class MemoryStore {
  constructor(state) { this.state = state; this.queue = Promise.resolve(); }
  async read() { await this.queue; return structuredClone(this.state); }
  transaction(fn) {
    const run = this.queue.then(async () => {
      const draft = structuredClone(this.state), result = await fn(draft);
      this.state = draft; return structuredClone(result);
    });
    this.queue = run.catch(() => {}); return run;
  }
}
function fixture(options = {}) {
  const state = createState(false);
  state.catalog = state.catalog.filter(v => v.active && v.type === 'Flag' && v.method === 'IA').slice(0, 2);
  state.catalogVersions = state.catalogVersions.filter(v => state.catalog.some(c => c.id === v.itemId));
  state.users = [{ id: userId, name: 'Supervisor de prueba', role: 'supervisor', active: true, ...options.user }];
  const source = { countries: [{ code: 'HN', name: 'Honduras' }, { code: 'GT', name: 'Guatemala' }], loadedAt: new Date().toISOString(),
    conversations: ['HN', 'HN', 'GT'].map((country, i) => ({ id: String(i + 1), sourceId: `atom-${i + 1}`, country,
      countryName: country, agent: { id: 'a1', name: 'Agente de prueba' }, client: { name: 'Cliente sintético' },
      startedAt: '2026-12-02T14:00:00Z', endedAt: '2026-12-02T14:05:00Z', date: '2026-12-02', completed: true,
      channel: 'test', topics: [], media: [], messages: [{ id: `m${i + 1}`, actor: 'cliente', text: 'Mensaje sintético de prueba.', timestamp: '2026-12-02T14:00:00Z' }] })) };
  const base = new MemoryStore(state);
  const store = new AtomHistoryStore(base, { async read() { return structuredClone(source); } });
  let calls = 0;
  const evaluator = { configured: true, model: 'test-model', async evaluate(conversation, variables) {
    calls++;
    if (options.evaluate) return options.evaluate(conversation, variables);
    return { model: 'test-model', results: variables.map((v, i) => ({ variableId: v.id, status: 'evaluado', value: i === 0 ? 1 : 0,
      reason: 'Resultado sintético.', evidence: i === 0 ? [{ messageId: conversation.messages[0].id, quote: conversation.messages[0].text }] : [] })) };
  } };
  const config = { demo: false, basePath: '/pulsoAtom', origin: 'http://127.0.0.1:3000', timezone: 'America/Tegucigalpa',
    integrationClients: options.clients ?? [structuredClone(client)], ...options.config };
  const registry = options.dual ? new ModelRegistry(['clef-local', 'gemma-local'].map(id => ({ id, label: id, provider: 'gateway', model: id, enabled: true,
    evaluator: { configured: true, async evaluate(c, v) { return { ...await evaluator.evaluate(c, v), model: id }; } },
  }))) : evaluator;
  if (options.dual) state.settings.aiPolicy = { mode: 'dual', primaryId: 'clef-local', secondaryId: 'gemma-local', version: 1 };
  const app = createApp(store, config, registry, options.identity || null);
  const call = (method, path, { body, key, actor, credential = token } = {}) => {
    let req = request(app)[method](`${prefix}${path}`).set('Authorization', `Bearer ${credential}`);
    if (key) req = req.set('Idempotency-Key', key);
    if (actor) req = req.set('X-Pulso-User-Id', actor);
    return body === undefined ? req : req.send(body);
  };
  const finish = async jobId => {
    for (let i = 0; i < 200; i++) {
      const job = (await base.read()).jobs.find(j => j.id === jobId);
      if (job && job.status !== 'running') return job;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('La evaluación de prueba no finalizó.');
  };
  const evaluate = async (id = '1', extra = {}) => {
    const response = await call('post', '/evaluations', { body: { conversationId: id, ...extra }, key: randomUUID() }).expect(202);
    const job = await finish(response.body.job.id);
    assert.equal(job.status, 'completed');
    return job;
  };
  return { app, call, base, source, store, finish, evaluate, calls: () => calls };
}

test('configuración cerrada por defecto, validación sin secretos y tokens únicos', async () => {
  assert.deepEqual(parseIntegrationClients(), []);
  for (const value of ['secret-do-not-print', [{ ...client, tokenHash: 'secret-do-not-print' }], [client, client], [{ ...client, scopes: ['admin'] }]]) {
    assert.throws(() => parseIntegrationClients(value), error => !error.message.includes('secret-do-not-print') && error.message.includes('inválido'));
  }
  const f = fixture({ clients: [] });
  assert.equal((await f.call('get', '/catalog').expect(503)).body.error.code, 'INTEGRATION_DISABLED');
});

test('Bearer independiente de cookies, scopes y país se aplican antes de exponer datos', async () => {
  const f = fixture();
  await request(f.app).get(`${prefix}/catalog`).expect(401);
  await f.call('get', '/catalog', { credential: randomBytes(32).toString('base64url') }).expect(401);
  const catalog = await f.call('get', '/catalog').expect(200);
  assert.equal(catalog.headers['cache-control'], 'no-store');
  assert.equal(catalog.body.items.length, 2);
  assert.doesNotMatch(JSON.stringify(catalog.body), /tokenHash|password|apiKey/);
  await request(f.app).get('/pulsoAtom/api/catalog').set('Authorization', `Bearer ${token}`).expect(401);
  await f.call('get', '/conversations/3/flags', { actor: userId }).expect(404);
  await f.call('post', '/evaluations', { body: { conversationId: '3' }, key: randomUUID() }).expect(404);
  await f.call('get', '/unknown').expect(404);
  const restricted = fixture({ clients: [{ ...client, scopes: ['catalog:read'] }] });
  await restricted.call('get', '/conversations/1/flags', { actor: userId }).expect(403);
  await restricted.call('post', '/evaluations', { body: { conversationId: '1' }, key: randomUUID() }).expect(403);
  await restricted.call('post', '/conversations/1/reviews', { body: {}, key: randomUUID(), actor: userId }).expect(403);
});

test('resuelve identificadores externos por país y rechaza resultados ambiguos', async () => {
  const f = fixture();
  const found = await f.call('get', '/conversations/resolve?externalId=atom-1&country=HN').expect(200);
  assert.deepEqual(found.body.conversation, { id: '1', externalId: 'atom-1', country: 'HN' });
  await f.call('get', '/conversations/resolve?externalId=atom-3&country=GT').expect(404);
  await f.call('get', '/conversations/resolve?externalId=missing&country=HN').expect(404);
  await f.call('get', '/conversations/resolve?externalId=atom-1').expect(422);
  f.source.conversations[1].sourceId = null;
  await f.call('get', '/conversations/resolve?externalId=null&country=HN').expect(404);
  f.source.conversations[1].sourceId = 'atom-1';
  assert.equal((await f.call('get', '/conversations/resolve?externalId=atom-1&country=HN').expect(409)).body.error.code, 'AMBIGUOUS_CONVERSATION');
});

test('lectura y revisiones exigen usuario activo de Pulso y revalidan la identidad de origen', async () => {
  const f = fixture();
  await f.call('get', '/conversations/1/flags').expect(401);
  await f.call('get', '/conversations/1/flags', { actor: 'missing' }).expect(403);
  await f.base.transaction(s => { s.users[0].active = false; });
  await f.call('get', '/conversations/1/flags', { actor: userId }).expect(403);
  const missingIdentity = fixture({ user: { externalId: 123, externalGrant: true } });
  await missingIdentity.call('get', '/conversations/1/flags', { actor: userId }).expect(503);
  for (const source of [null, { active: false }, { active: true, blocked: true }, { active: true, changeRequired: true }]) {
    const blocked = fixture({ user: { externalId: 123, externalGrant: true }, identity: { async byId() { return source; } } });
    await blocked.call('get', '/conversations/1/flags', { actor: userId }).expect(403);
  }
  const external = fixture({ user: { externalId: 123, externalGrant: true }, identity: { async byId() {
    return { active: true, name: 'Nombre de origen', sourceRoles: [] };
  } } });
  await external.call('get', '/conversations/1/flags', { actor: userId }).expect(200);
});

test('evaluación asíncrona por ID, consulta de resultado oficial y exposición humana registrada', async () => {
  const f = fixture({ dual: true });
  const pending = await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200);
  assert.equal(pending.body.status, 'not_evaluated');
  assert.equal(pending.body.counts.pending, 2);
  assert.ok(pending.body.flags.every(flag => flag.state === 'not_evaluated' && !flag.allowedActions.length));
  const job = await f.evaluate();
  const poll = await f.call('get', `/evaluations/${job.id}`).expect(200);
  assert.equal(poll.body.job.status, 'completed');
  assert.equal(poll.body.job.conversationId, '1');
  assert.doesNotMatch(JSON.stringify(poll.body), /tokenHash|requestHash|modelProfiles|idempotencyKey/);
  const result = await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200);
  assert.equal(result.body.status, 'ready');
  assert.equal(result.body.flags[0].evidence[0].messageId, 'm1');
  assert.deepEqual(result.body.flags[0].allowedActions, ['refutar']);
  assert.deepEqual(result.body.flags[1].allowedActions, ['levantar']);
  assert.equal(result.body.messages, undefined);
  assert.equal(result.body.conversation.client, undefined);
  await f.call('get', '/conversations/1/flags?modelProfileId=other', { actor: userId }).expect(422);
  const state = await f.base.read();
  assert.equal(state.exposures.length, 1);
  assert.equal(state.exposures[0].userId, userId);
  assert.equal(state.evaluations.length, 2);
  assert.equal(f.calls(), 2);
});

test('reintentos concurrentes crean una sola evaluación; claves ajenas y trabajos del portal no se exponen', async () => {
  const f = fixture({ clients: [client, { ...client, id: 'other-portal', tokenHash: hash(secondToken) }] });
  const key = randomUUID(), body = { conversationId: '1' };
  const responses = await Promise.all([f.call('post', '/evaluations', { body, key }), f.call('post', '/evaluations', { body, key })]);
  assert.ok(responses.every(r => [200, 202].includes(r.status)), JSON.stringify(responses.map(r => r.body)));
  assert.equal(responses[0].body.job.id, responses[1].body.job.id);
  const id = responses[0].body.job.id;
  await f.finish(id);
  const replay = await f.call('post', '/evaluations', { body, key }).expect(200);
  assert.equal(replay.body.replayed, true);
  assert.equal(f.calls(), 1);
  await f.call('post', '/evaluations', { body: { conversationId: '2' }, key }).expect(409);
  await f.call('get', `/evaluations/${id}`, { credential: secondToken }).expect(404);
  const other = await f.call('post', '/evaluations', { body, key, credential: secondToken }).expect(202);
  await f.finish(other.body.job.id);
  assert.notEqual(other.body.job.id, id);
  await f.base.transaction(s => { s.jobs[0].integration = undefined; });
  await f.call('get', `/evaluations/${id}`).expect(404);
});

test('validación de mutaciones, conversación abierta y modo demo sin ejecutar IA', async () => {
  const f = fixture();
  await f.call('post', '/evaluations', { body: { conversationId: '1' } }).expect(422);
  await f.call('post', '/evaluations', { body: { conversationId: '1', messages: [] }, key: randomUUID() }).expect(422);
  await f.call('post', '/evaluations', { body: { conversationId: '1', includeOpen: 'true' }, key: randomUUID() }).expect(422);
  f.source.conversations[0].completed = false;
  const open = await f.call('post', '/evaluations', { body: { conversationId: '1' }, key: randomUUID() }).expect(422);
  assert.equal(open.body.error.code, 'CONVERSATION_OPEN');
  await f.evaluate('1', { includeOpen: true });
  const flags = await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200);
  assert.equal(flags.body.evaluation.provisional, true);
  f.source.conversations[1].messages = [];
  await f.call('post', '/evaluations', { body: { conversationId: '2' }, key: randomUUID() }).expect(422);
  const demo = fixture({ config: { demo: true } });
  await demo.call('post', '/evaluations', { body: { conversationId: '1' }, key: randomUUID() }).expect(409);
  assert.equal(demo.calls(), 0);
});

test('motor ocupado informa Retry-After y los cambios durante IA invalidan el trabajo', async () => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const f = fixture({ async evaluate(c, variables) {
    await wait;
    return { results: variables.map(v => ({ variableId: v.id, status: 'evaluado', value: 0, evidence: [] })) };
  } });
  const first = await f.call('post', '/evaluations', { body: { conversationId: '1' }, key: randomUUID() }).expect(202);
  assert.equal(first.headers['retry-after'], '5');
  assert.equal(first.headers.location, `${prefix}/evaluations/${first.body.job.id}`);
  try {
    const busy = await f.call('post', '/evaluations', { body: { conversationId: '2' }, key: randomUUID() }).expect(409);
    assert.equal(busy.body.error.code, 'EVALUATION_RUNNING');
    assert.equal(busy.headers['retry-after'], '5');
    f.source.conversations[0].messages[0].text = 'Texto nuevo.';
  } finally { release(); }
  const job = await f.finish(first.body.job.id);
  assert.equal(job.status, 'failed');
  assert.equal(job.errors[0].code, 'SOURCE_CHANGED');
  assert.equal((await f.base.read()).evaluations.length, 0);
});

test('levantamiento, refutación y reversión conservan auditoría, evidencia y control de versiones', async () => {
  const f = fixture({ dual: true });
  await f.evaluate();
  const snapshot = async () => (await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200)).body;
  const view = await snapshot(), flag = view.flags[1];
  const input = { variableId: flag.variableId, evaluationId: view.evaluation.id, expectedReviewId: null, expectedVerdictId: null,
    action: 'levantar', reason: 'omision_del_modelo', comment: 'Existe evidencia en este mensaje.', messageId: 'm1' };
  await f.call('post', '/conversations/1/reviews', { body: { ...input, messageId: 'm2' }, actor: userId, key: randomUUID() }).expect(422);
  const key = randomUUID();
  const responses = await Promise.all([f.call('post', '/conversations/1/reviews', { body: input, actor: userId, key }),
    f.call('post', '/conversations/1/reviews', { body: input, actor: userId, key })]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  assert.equal(responses[0].body.review.id, responses[1].body.review.id);
  await f.call('post', '/conversations/1/reviews', { body: { ...input, comment: 'Comentario distinto.' }, actor: userId, key }).expect(409);
  await f.call('post', '/conversations/1/reviews', { body: input, actor: userId, key: randomUUID() }).expect(409);
  const changed = (await snapshot()).flags[1];
  assert.equal(changed.origin, 'human');
  assert.equal(changed.state, 'present');
  assert.equal(changed.evidence[0].messageId, 'm1');
  assert.deepEqual(changed.allowedActions, ['deshacer']);
  await f.call('post', '/conversations/1/reviews', { body: { ...input, action: 'deshacer', expectedReviewId: changed.expectedReviewId,
    expectedVerdictId: changed.expectedVerdictId }, actor: userId, key: randomUUID() }).expect(201);
  const reverted = (await snapshot()).flags[1];
  assert.equal(reverted.state, 'absent');
  assert.ok(reverted.expectedReviewId);
  assert.ok(reverted.expectedVerdictId);
  await f.call('post', '/conversations/1/reviews', { body: { ...input, variableId: view.flags[0].variableId,
    action: 'refutar', reason: 'falso_positivo' }, actor: userId, key: randomUUID() }).expect(201);
  const state = await f.base.read();
  assert.equal(state.reviews.length, 3);
  assert.equal(state.verdicts.length, 3);
  assert.ok(state.reviews.every(r => r.authorId === userId && r.integration.clientId === client.id));
  assert.ok(state.verdicts.every(v => v.integration.clientId === client.id));
  assert.equal((await snapshot()).flags[0].state, 'refuted');
});

test('evidencia desactualizada o falta de evaluación impiden revisiones humanas', async () => {
  const f = fixture();
  await f.evaluate();
  const view = (await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200)).body;
  const body = { variableId: view.flags[0].variableId, evaluationId: view.evaluation.id,
    expectedReviewId: null, expectedVerdictId: null, action: 'refutar', reason: 'falso_positivo', comment: 'No corresponde esta marca.' };
  await f.call('post', '/conversations/2/reviews', { body, actor: userId, key: randomUUID() }).expect(409);
  f.source.conversations[0].messages[0].text = 'La conversación cambió.';
  const stale = (await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200)).body;
  assert.equal(stale.status, 'stale');
  assert.ok(stale.flags.every(v => !v.allowedActions.length));
  const rejected = await f.call('post', '/conversations/1/reviews', { body, actor: userId, key: randomUUID() }).expect(409);
  assert.equal(rejected.body.error.code, 'SOURCE_CHANGED');
});

test('el resultado oficial incluye dictámenes humanos de comparaciones y permite revertirlos', async () => {
  const f = fixture();
  await f.evaluate();
  await f.base.transaction(s => {
    const evaluation = s.evaluations[0], variable = s.catalog[1];
    s.verdicts.push({ id: 'comparison-verdict', conversationId: '1', sourceHash: evaluation.sourceHash,
      variableId: variable.id, catalogVersion: variable.version, outcome: 'present', mode: 'blind',
      reason: 'validacion_humana', comment: 'Evento confirmado al revisar.', evidence: { messageId: 'm1', quote: 'Evidencia humana.' },
      authorId: userId, authorName: 'Supervisor de prueba', createdAt: new Date().toISOString() });
  });
  const view = (await f.call('get', '/conversations/1/flags', { actor: userId }).expect(200)).body;
  const flag = view.flags[1];
  assert.equal(flag.state, 'present');
  assert.equal(flag.origin, 'human');
  assert.equal(flag.review.reason, 'validacion_humana');
  assert.equal(flag.review.evaluationId, null);
  assert.equal(flag.expectedVerdictId, 'comparison-verdict');
  await f.call('post', '/conversations/1/reviews', { actor: userId, key: randomUUID(), body: {
    variableId: flag.variableId, evaluationId: view.evaluation.id, expectedReviewId: flag.expectedReviewId,
    expectedVerdictId: flag.expectedVerdictId, action: 'deshacer', reason: 'otro', comment: 'Revertir el dictamen anterior.',
  } }).expect(201);
});

test('fallos de evaluación e interrupciones se consultan sin revelar otros trabajos', async () => {
  const f = fixture({ async evaluate() { throw new AppError(422, 'Contenido no evaluable.', 'AI_REFUSAL'); } });
  const response = await f.call('post', '/evaluations', { body: { conversationId: '1' }, key: randomUUID() }).expect(202);
  await f.finish(response.body.job.id);
  const failure = await f.call('get', `/evaluations/${response.body.job.id}`).expect(200);
  assert.equal(failure.body.job.status, 'failed');
  assert.equal(failure.body.job.errors[0].code, 'AI_REFUSAL');
  await f.base.transaction(s => {
    const job = s.jobs[0]; job.status = 'running'; job.updatedAt = new Date(Date.now() - 11 * 60_000).toISOString();
  });
  const interrupted = await f.call('get', `/evaluations/${response.body.job.id}`).expect(200);
  assert.equal(interrupted.body.job.status, 'interrupted');
});
