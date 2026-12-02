import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createState } from '../src/data/seed.js';
import { automaticIntegrationScopes, integrationScopes } from '../src/integration-auth.js';
import { createLiveWorker, pruneLiveState } from '../src/live-worker.js';
import { liveDefaults } from '../src/live-config.js';
import { liveChangesPage } from '../src/live-routes.js';
import { ingestLiveSnapshot, liveFlagsView, liveSnapshotSchema } from '../src/live-domain.js';
import { startEvaluationBatch } from '../src/evaluation-service.js';
import { AppError } from '../src/errors.js';

class MemoryStore {
  constructor(state) { this.state = state; this.queue = Promise.resolve(); }
  async read() { await this.queue; return structuredClone(this.state); }
  transaction(fn) {
    const run = this.queue.then(async () => { const draft = structuredClone(this.state), result = await fn(draft); this.state = draft; return structuredClone(result); });
    this.queue = run.catch(() => {}); return run;
  }
}
const path = '/pulsoAtom/api/integrations/v1';
const token = randomBytes(32).toString('base64url'), otherToken = randomBytes(32).toString('base64url');
const tokenHash = value => createHash('sha256').update(value).digest('hex');
const client = { id: 'live-portal', tokenHash: tokenHash(token), scopes: integrationScopes, countries: ['HN'] };
const userId = 'supervisor-test';
const snapshot = (externalId = 'chat-1', revision = 1) => ({ externalId, revision, country: 'HN', completed: false,
  startedAt: '2026-12-02T14:00:00Z', messages: [{ id: 'm1', actor: 'cliente', text: 'Necesito ayuda.', timestamp: '2026-12-02T14:00:00Z' }] });
const more = input => ({ ...input, revision: input.revision + 1,
  messages: [...input.messages, { id: `m${input.messages.length + 1}`, actor: 'humano', text: 'Estoy revisando su consulta.', timestamp: '2026-12-02T14:01:00Z' }] });
const results = (conversation, variables) => ({ model: 'test-live', results: variables.map((v, i) => ({ variableId: v.id, status: 'evaluado',
  value: i === 0 ? 1 : 0, reason: 'Resultado sintético.', evidence: i === 0 ? [{ messageId: conversation.messages[0].id, quote: conversation.messages[0].text }] : [] })) });
function fixture(options = {}) {
  const state = createState(false);
  state.catalog = state.catalog.filter(v => v.active && v.type === 'Flag' && v.method === 'IA').slice(0, 2);
  state.catalogVersions = state.catalogVersions.filter(v => state.catalog.some(c => c.id === v.itemId));
  state.users = [{ id: userId, active: true, role: 'supervisor', name: 'Supervisor sintético' }];
  const store = new MemoryStore(state), clients = options.clients || [client, { ...client, id: 'other-portal', tokenHash: tokenHash(otherToken) }];
  const config = { demo: false, origin: 'http://127.0.0.1:3000', basePath: '/pulsoAtom', timezone: 'America/Tegucigalpa',
    integrationClients: clients, live: { ...liveDefaults, enabled: true, debounceMs: 20, maxWaitMs: 50, ...options.live } };
  let calls = 0, now = Date.now();
  const evaluator = { configured: options.configured !== false, model: 'test-live', async evaluate(c, v) { calls++; return options.evaluate ? options.evaluate(c, v) : results(c, v); } };
  const worker = createLiveWorker(store, evaluator, config, { clock: () => now });
  const app = createApp(store, config, evaluator);
  const call = (method, route, body, { key = randomUUID(), actor = userId, credential = token } = {}) => {
    let req = request(app)[method](`${path}${route}`).set('Authorization', `Bearer ${credential}`);
    if (key) req = req.set('Idempotency-Key', key);
    if (actor) req = req.set('X-Pulso-User-Id', actor);
    return body === undefined ? req : req.send(body);
  };
  const ingest = async (body = snapshot(), options) => (await call('post', '/live/conversations', body, options).expect(202)).body.conversation;
  const flags = async id => (await call('get', `/live/conversations/${id}/flags`).expect(200)).body;
  const run = async (ms = 1000) => { now = Math.max(now, Date.now()) + ms; await worker.tick(); await worker.drain(); };
  return { store, config, evaluator, worker, app, call, ingest, flags, run, calls: () => calls,
    advance: ms => { now += ms; }, now: () => now };
}

test('recibe chats sin Atom, aísla IDs por cliente y rechaza ámbitos/países no autorizados', async () => {
  const f = fixture();
  const chat = await f.ingest();
  const other = await f.ingest(snapshot(), { credential: otherToken });
  assert.notEqual(chat.id, other.id);
  await f.call('get', `/live/conversations/${chat.id}/flags`, undefined, { credential: otherToken }).expect(404);
  await f.call('get', `/live/conversations/${chat.id}/flags`, undefined, { actor: null }).expect(401);
  const resolved = await f.call('get', '/live/conversations/resolve?externalId=chat-1').expect(200);
  assert.equal(resolved.body.conversation.id, chat.id);
  await f.call('post', '/live/conversations', { ...snapshot('forbidden'), country: 'GT' }).expect(403);
  const restricted = fixture({ clients: [{ ...client, scopes: ['flags:read'] }] });
  await restricted.call('post', '/live/conversations', snapshot()).expect(403);
  const disabled = fixture({ live: { enabled: false } });
  await disabled.call('post', '/live/conversations', snapshot()).expect(503);
});

test('credencial automática recibe mensajes, publica flags y permite reintentos sin habilitar acciones manuales', async () => {
  const f = fixture({ clients: [{ ...client, scopes: automaticIntegrationScopes }] });
  const chat = await f.ingest();
  const pending = await f.flags(chat.id);
  assert.ok(pending.flags.every(flag => flag.allowedActions.length === 0));
  await f.run();
  const evaluated = await f.flags(chat.id);
  assert.equal(evaluated.flags[0].effective, true);
  assert.equal(evaluated.flags[0].origin, 'system');
  assert.ok(evaluated.flags.every(flag => flag.allowedActions.length === 0));
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { variableId: evaluated.flags[0].variableId,
    expectedRevision: 1, expectedReviewId: null, action: 'refutar', comment: 'Acción fuera del alcance.' }).expect(403);
  await f.call('post', '/conversations/1/reviews', {}).expect(403);
  await f.call('post', `/live/conversations/${chat.id}/evaluations`, {}).expect(202);
  await f.run();
  const changes = await f.call('get', '/live/changes?after=0').expect(200);
  assert.ok(changes.body.events.some(event => event.type === 'flags.changed'));
  assert.equal((await f.store.read()).liveReviews.length, 0);
});

test('idempotencia concurrente, orden de revisiones, mensajes duplicados y cambios de país', async () => {
  const f = fixture(), key = randomUUID(), input = snapshot();
  const requests = await Promise.all([f.call('post', '/live/conversations', input, { key }), f.call('post', '/live/conversations', input, { key })]);
  assert.deepEqual(requests.map(r => r.status).sort(), [200, 202]);
  assert.equal((await f.store.read()).liveConversations.length, 1);
  assert.equal((await f.store.read()).liveChanges.length, 1);
  await f.call('post', '/live/conversations', input).expect(200);
  await f.call('post', '/live/conversations', more(input), { key }).expect(409);
  await f.call('post', '/live/conversations', { ...input, messages: [{ ...input.messages[0], text: 'Otra versión.' }] }).expect(409);
  await f.ingest(more(input));
  await f.call('post', '/live/conversations', input).expect(409);
  await f.call('post', '/live/conversations', { ...snapshot('duplicate'), messages: [input.messages[0], input.messages[0]] }).expect(422);
  await f.call('post', '/live/conversations', { ...snapshot('bad-date'), messages: [{ ...input.messages[0], timestamp: '2020-01-01T00:00:00Z' }] }).expect(422);
  await f.call('post', '/live/conversations', { ...snapshot('closed'), completed: true }).expect(422);
  await f.call('post', '/live/conversations', { ...snapshot('unknown-role'), messages: [{ ...input.messages[0], actor: 'administrator' }] }).expect(422);
  await f.call('post', '/live/conversations', snapshot('no-key'), { key: null }).expect(422);
});

test('un flag manual aparece inmediatamente sin evaluación y sobrevive mensajes nuevos', async () => {
  const f = fixture({ configured: false }), input = snapshot(), chat = await f.ingest(input);
  const before = await f.flags(chat.id), variableId = before.flags[1].variableId;
  assert.equal(before.evaluation, null);
  assert.ok(before.flags[1].allowedActions.includes('levantar'));
  const body = { variableId, expectedRevision: 1, expectedReviewId: null, action: 'levantar', messageId: 'm1', comment: 'El mensaje demuestra el evento.' };
  const key = randomUUID();
  const responses = await Promise.all([f.call('post', `/live/conversations/${chat.id}/reviews`, body, { key }), f.call('post', `/live/conversations/${chat.id}/reviews`, body, { key })]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
  const flagged = await f.flags(chat.id);
  assert.equal(flagged.flags[1].effective, true);
  assert.equal(flagged.flags[1].origin, 'human');
  assert.equal(flagged.flags[1].evidence[0].quote, input.messages[0].text);
  await f.store.transaction(state => {
    state.liveConversations[0].conversation.messages = state.liveConversations[0].conversation.messages.map(m => ({
      timestamp: m.timestamp, text: m.text, actor: m.actor, id: m.id,
    }));
  });
  assert.equal((await f.flags(chat.id)).flags[1].effective, true, 'La persistencia JSON no invalida la evidencia por ordenar sus claves.');
  await f.ingest(more(input));
  assert.equal((await f.flags(chat.id)).flags[1].effective, true);
  const changed = more(more(input)); changed.messages[0].text = 'Se corrigió la evidencia.';
  await f.ingest(changed);
  const stale = (await f.flags(chat.id)).flags[1];
  assert.equal(stale.effective, false);
  assert.equal(stale.manualReview.applicable, false);
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { ...body, expectedRevision: 3,
    expectedReviewId: stale.expectedReviewId, action: 'deshacer' }).expect(201);
  assert.equal((await f.store.read()).liveReviews.length, 2);
  assert.equal(f.calls(), 0);
});

test('revisión manual valida versión, usuario, mensaje y autorización de la variable', async () => {
  const f = fixture(), chat = await f.ingest(), view = await f.flags(chat.id);
  const body = { variableId: view.flags[0].variableId, expectedRevision: 1, expectedReviewId: null,
    action: 'levantar', comment: 'Evidencia encontrada.', messageId: 'missing' };
  await f.call('post', `/live/conversations/${chat.id}/reviews`, body).expect(422);
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { ...body, messageId: 'm1', expectedRevision: 2 }).expect(409);
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { ...body, variableId: 'not-a-flag' }).expect(409);
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { ...body, action: 'refutar' }).expect(422);
  await f.store.transaction(s => { s.users[0].active = false; });
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { ...body, messageId: 'm1' }).expect(403);
});

test('agrupa ráfagas, evalúa la última revisión y publica cambios sin llamadas manuales de evaluación', async () => {
  const f = fixture(), input = snapshot(), chat = await f.ingest(input);
  await f.ingest(more(input));
  await f.run();
  const state = await f.store.read(), view = await f.flags(chat.id);
  assert.equal(f.calls(), 1);
  assert.equal(state.liveQueue[0].status, 'idle');
  assert.equal(view.analysis.evaluatedRevision, 2);
  assert.equal(view.evaluation.current, true);
  assert.equal(view.evaluation.provisional, true);
  assert.equal(view.flags[0].effective, true);
  assert.ok(state.liveChanges.some(e => e.type === 'flags.changed'));
  await f.ingest({ ...more(input), revision: 3 });
  await f.run();
  assert.equal(f.calls(), 1, 'Un cambio de número de revisión sin contenido nuevo no repite IA.');
});

test('mensajes continuos no posponen indefinidamente la primera evaluación', async () => {
  const f = fixture(), initial = f.now();
  let input = snapshot();
  for (let i = 0; i < 6; i++) {
    if (i) input = more(input);
    await f.store.transaction(state => ingestLiveSnapshot(state, client, liveSnapshotSchema.parse(input), f.config.live, initial + i * 10));
  }
  const state = await f.store.read();
  assert.equal(state.liveQueue[0].dueAt, initial + f.config.live.maxWaitMs);
  await f.run();
  assert.equal(f.calls(), 1);
  assert.equal((await f.store.read()).jobs[0].live.revision, 6);
});

test('no permite trasladar un chat entre países aunque la credencial tenga ambos', async () => {
  const f = fixture({ clients: [{ ...client, countries: ['HN', 'GT'] }] });
  await f.ingest();
  const response = await f.call('post', '/live/conversations', { ...snapshot(), revision: 2, country: 'GT' }).expect(409);
  assert.equal(response.body.error.code, 'COUNTRY_CONFLICT');
});

test('mensajes durante el análisis preservan el resultado provisional y generan el siguiente análisis', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let first = true;
  const f = fixture({ async evaluate(c, v) { if (first) { first = false; await gate; } return results(c, v); } });
  const input = snapshot(), chat = await f.ingest(input);
  f.advance(1000); await f.worker.tick();
  await f.ingest(more(input));
  release(); await f.worker.drain();
  const lagging = await f.flags(chat.id);
  assert.equal(lagging.analysis.status, 'pending');
  assert.equal(lagging.analysis.evaluatedRevision, 1);
  assert.equal(lagging.analysis.stale, true);
  assert.equal(lagging.flags[0].effective, true);
  assert.equal(lagging.flags[0].current, false);
  assert.equal(lagging.flags[0].provisional, true);
  assert.equal(lagging.flags[1].state, 'not_evaluated');
  await f.run();
  const current = await f.flags(chat.id);
  assert.equal(current.analysis.status, 'idle');
  assert.equal(current.analysis.evaluatedRevision, 2);
  assert.equal(current.analysis.stale, false);
  assert.equal(f.calls(), 2);
});

test('el cierre dispara evaluación final sin esperar agrupación y la IA no borra flags humanos', async () => {
  const f = fixture(), input = snapshot(), chat = await f.ingest(input);
  const flag = (await f.flags(chat.id)).flags[1];
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { variableId: flag.variableId, expectedRevision: 1,
    expectedReviewId: null, action: 'levantar', messageId: 'm1', comment: 'Flag humano independiente.' }).expect(201);
  await f.run();
  assert.equal((await f.flags(chat.id)).flags[1].effective, true);
  await f.ingest({ ...input, revision: 2, completed: true, closedAt: '2026-12-02T14:05:00Z' });
  await f.run(0);
  const closed = await f.flags(chat.id);
  assert.equal(closed.evaluation.provisional, false);
  assert.equal(closed.flags[1].effective, true);
  assert.equal(closed.flags[1].provisional, false);
});

test('refutación exige IA vigente, caduca al cambiar la conversación y conserva auditoría', async () => {
  const f = fixture(), input = snapshot(), chat = await f.ingest(input);
  await f.run();
  const flag = (await f.flags(chat.id)).flags[0];
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { variableId: flag.variableId,
    expectedRevision: 1, expectedReviewId: null, action: 'refutar', comment: 'La evidencia no corresponde.' }).expect(201);
  assert.equal((await f.flags(chat.id)).flags[0].state, 'refuted');
  await f.ingest(more(input));
  assert.equal((await f.flags(chat.id)).flags[0].manualReview.applicable, false);
  assert.equal((await f.store.read()).liveReviews.length, 1);
});

test('cambios paginados aíslan clientes, se reanudan por cursor y despiertan consultas pendientes', async () => {
  const f = fixture();
  const start = (await f.call('get', '/live/changes').expect(200)).body;
  assert.deepEqual(start, { events: [], nextCursor: 0, hasMore: false });
  await f.ingest(snapshot('other'), { credential: otherToken });
  await f.run();
  const chat = await f.ingest();
  await f.run();
  const first = (await f.call('get', '/live/changes?after=0&limit=1').expect(200)).body;
  assert.equal(first.events[0].conversationId, chat.id);
  assert.equal(first.hasMore, true);
  assert.doesNotMatch(JSON.stringify(first), /Necesito ayuda|quote|reason|authorName/);
  const next = (await f.call('get', `/live/changes?after=${first.nextCursor}`).expect(200)).body;
  assert.ok(next.events.every(e => e.conversationId === chat.id));
  assert.equal(next.hasMore, false);
  const pending = f.call('get', `/live/changes?after=${next.nextCursor}&wait=2`).expect(200).then(r => r.body);
  await f.ingest(more(snapshot()));
  assert.ok((await pending).events.some(e => e.type === 'conversation.updated'));
  const empty = await f.call('get', `/live/changes?after=${(await f.store.read()).metadata.liveSequence}&wait=1`).expect(200);
  assert.deepEqual(empty.body.events, []);
  await f.call('get', '/live/changes?after=999999').expect(409);
});

test('dos trabajadores respetan capacidad global y no duplican una conversación', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ live: { maxConcurrent: 2 }, async evaluate(c, v) { await gate; return results(c, v); } });
  await f.ingest(snapshot('one')); await f.ingest(snapshot('two')); await f.ingest(snapshot('three'));
  f.advance(1000);
  const second = createLiveWorker(f.store, f.evaluator, f.config, { clock: f.now });
  await Promise.all([f.worker.tick(), second.tick()]);
  const active = await f.store.read();
  assert.equal(active.liveQueue.filter(q => q.status === 'running').length, 2);
  release(); await Promise.all([f.worker.drain(), second.drain()]);
  await f.run();
  assert.equal(f.calls(), 3);
  assert.equal((await f.store.read()).evaluations.length, 3);
});

test('los mensajes se conservan y esperan mientras el lote histórico usa los modelos', async () => {
  const f = fixture();
  await f.store.transaction(s => { s.jobs.push({ id: 'historical-active', status: 'running', purpose: 'operational',
    conversationIds: ['atom-history'], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }); });
  const chat = await f.ingest();
  await f.run();
  assert.equal((await f.flags(chat.id)).analysis.status, 'pending');
  assert.equal(f.calls(), 0);
  await f.store.transaction(s => { s.jobs[0].status = 'completed'; });
  await f.run();
  assert.equal((await f.flags(chat.id)).analysis.status, 'idle');
  assert.equal(f.calls(), 1);
});

test('la admisión del lote histórico respeta una evaluación en vivo ya iniciada', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ async evaluate(c, v) { if (c.id.startsWith('live-')) await gate; return results(c, v); } });
  const chat = await f.ingest();
  f.advance(1000); await f.worker.tick();
  for (let i = 0; i < 100 && !f.calls(); i++) await new Promise(resolve => setTimeout(resolve, 1));
  assert.equal(f.calls(), 1);
  const historicStore = { read: () => f.store.read(), transaction: fn => f.store.transaction(fn), async readWithConversations() {
    const state = await f.store.read(); state.conversations = [{ ...state.liveConversations[0].conversation, id: 'historic', completed: true }]; return state;
  } };
  try {
    await assert.rejects(startEvaluationBatch(historicStore, f.evaluator, { conversationIds: ['historic'], pendingOnly: false, max: 1 }), { code: 'EVALUATION_RUNNING' });
  } finally { release(); await f.worker.drain(); }
  assert.equal((await f.flags(chat.id)).evaluation.current, true);
});

test('cola persistida recupera reservas vencidas y un trabajador anterior no puede publicar', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let blocked = true;
  const f = fixture({ async evaluate(c, v) { if (blocked) { blocked = false; await gate; } return results(c, v); } });
  const chat = await f.ingest(); f.advance(1000); await f.worker.tick();
  // Wait until the first provider call is in flight, then simulate a dead worker.
  for (let i = 0; i < 100 && f.calls() === 0; i++) await new Promise(resolve => setTimeout(resolve, 1));
  await f.store.transaction(s => { s.liveQueue[0].leaseUntil = 1; });
  const restarted = createLiveWorker(f.store, f.evaluator, f.config, { clock: f.now });
  await restarted.tick(); await restarted.drain();
  release(); await f.worker.drain();
  const state = await f.store.read();
  assert.equal(state.evaluations.length, 1, 'El dueño anterior no publica después de perder la reserva.');
  assert.equal((await f.flags(chat.id)).analysis.status, 'idle');
  assert.ok(state.liveChanges.some(e => e.type === 'analysis.interrupted'));
});

test('fallos transitorios reintentan con límite; modelos deshabilitados permiten flags manuales', async () => {
  let failures = 1;
  const f = fixture({ async evaluate(c, v) { if (failures-- > 0) throw new AppError(503, 'Proveedor ocupado.', 'AI_UNAVAILABLE'); return results(c, v); } });
  const chat = await f.ingest(); await f.run();
  // The evaluator engine also has one retry for its block; either path must settle.
  if ((await f.flags(chat.id)).analysis.status !== 'idle') await f.run(20000);
  assert.equal((await f.flags(chat.id)).analysis.status, 'idle');
  const blocked = fixture({ configured: false });
  const waiting = await blocked.ingest(); await blocked.run();
  assert.equal((await blocked.flags(waiting.id)).analysis.status, 'blocked');
  assert.equal(blocked.calls(), 0);
  const fatal = fixture({ async evaluate() { throw new AppError(422, 'No evaluable.', 'AI_REFUSAL'); } });
  const failed = await fatal.ingest(); await fatal.run();
  assert.equal((await fatal.flags(failed.id)).analysis.status, 'failed');
  const count = fatal.calls(); await fatal.run(120000);
  assert.equal(fatal.calls(), count);
  await fatal.call('post', `/live/conversations/${failed.id}/evaluations`, {}).expect(202);
  await fatal.run(); assert.equal(fatal.calls(), count + 1);
});

test('los reintentos automáticos se detienen después de tres trabajos y mensajes nuevos reactivan la cola', async () => {
  let unavailable = true;
  const f = fixture({ async evaluate(c, v) {
    if (unavailable) throw new AppError(503, 'Proveedor ocupado.', 'AI_UNAVAILABLE');
    return results(c, v);
  } });
  const input = snapshot(), chat = await f.ingest(input);
  await f.run(); await f.run(20000); await f.run(40000);
  assert.equal((await f.flags(chat.id)).analysis.status, 'failed');
  assert.equal((await f.store.read()).jobs.length, 3);
  const calls = f.calls(); await f.run(120000);
  assert.equal(f.calls(), calls);
  unavailable = false;
  await f.ingest(more(input)); await f.run();
  assert.equal((await f.flags(chat.id)).analysis.status, 'idle');
  assert.equal((await f.flags(chat.id)).analysis.evaluatedRevision, 2);
});

test('retención purga transcripciones cerradas y recibos, conserva auditoría y detecta cursor vencido', async () => {
  const f = fixture(), input = { ...snapshot(), completed: true, closedAt: '2026-12-02T14:05:00Z' }, chat = await f.ingest(input);
  const flag = (await f.flags(chat.id)).flags[1];
  await f.call('post', `/live/conversations/${chat.id}/reviews`, { variableId: flag.variableId, expectedRevision: 1,
    expectedReviewId: null, action: 'levantar', messageId: 'm1', comment: 'Registro para conservar auditoría.' }).expect(201);
  await f.run();
  await f.store.transaction(s => pruneLiveState(s, f.config.live, Date.now() + 8 * 86400000));
  const state = await f.store.read();
  assert.equal(state.liveConversations[0].conversation.messages.length, 0);
  assert.equal(state.liveReceipts.length, 0);
  assert.equal(state.liveReviews.length, 1);
  assert.ok(state.evaluations.length);
  await f.call('get', `/live/conversations/${chat.id}/flags`).expect(410);
  assert.throws(() => liveChangesPage(state, client, { after: 0, limit: 100 }), error => error.code === 'CURSOR_EXPIRED');
  const head = liveChangesPage(state, client, {});
  assert.ok(head.nextCursor >= state.metadata.livePrunedThrough);
});

test('el registro persistido basta para retomar una cola pendiente después de reiniciar', async () => {
  const f = fixture(), chat = await f.ingest();
  const restored = new MemoryStore(JSON.parse(JSON.stringify(await f.store.read())));
  const restarted = createLiveWorker(restored, f.evaluator, f.config, { clock: () => Date.now() + 1000 });
  await restarted.tick(); await restarted.drain();
  const state = await restored.read();
  assert.equal(liveFlagsView(state, state.liveConversations[0]).analysis.status, 'idle');
  assert.equal(state.evaluations[0].conversationId, chat.id);
});
