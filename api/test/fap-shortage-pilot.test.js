import test from 'node:test';
import { memoryJournal } from './fixtures/onelake-journal.js';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { tokenHash } from '../src/auth.js';
import { createState } from '../src/data/seed.js';
import { sourceFingerprint } from '../src/evaluation-context.js';
import { FapShortagePilotStore } from '../src/fap-shortage-pilot-store.js';
import { discoverFapPilot, fapPilotManifest, pilotFlags, presentFapPilot, runFapPilot } from '../src/fap-shortage-pilot.js';
import { findAdvisorFapByName, verifyAdvisorFapWindow } from '../src/services/advisor-fap-shortages.js';
import { fapProductNameScore } from '../src/services/fap-product-name.js';
import { mountFapConversationRoutes } from '../src/fap-conversation-routes.js';
import express from 'express';

const now = new Date('2026-12-01T20:00:00Z');
const reportedAt = '2026-11-28T19:10:38.000Z';
const deadline = '2026-11-30T19:10:38.000Z';
const mapping = { id: '30000000-0000-4000-8000-000000000001', version: 4, country: 'HN', active: true,
  atomAdvisorId: '7', faUsername: 'TEST.USER', faUserKey: null };
const observedKey = 'FA03 - TEST.USER';
const scope = { unit: 'FA', branch: 'FA03', regionalProductCode: '004',
  mappingVersion: mapping.version, reference: 'VALIDACIÓN-FA-PRUEBA' };
const coverage = { unit: scope.unit, branch: scope.branch, type: 'agotado',
  from: '2026-11-28T06:00:00Z', through: '2026-12-01T06:00:00Z', reference: 'CERTIFICADO-BI-PRUEBA' };
const event = { conversationId: '123', documentId: '7', messageId: '321', atomAdvisorId: '7', reportedAt };
const conversation = { id: event.conversationId, sourceDocumentId: event.documentId, country: 'HN',
  messages: [{ id: event.messageId, actor: 'humano', timestamp: reportedAt, text: 'El producto está agotado.' }] };
const hash = sourceFingerprint(conversation);
const candidate = { ...event, id: '1'.repeat(64), sourceHash: hash, type: 'agotado',
  mappingId: mapping.id, mappingVersion: mapping.version, evaluationIds: ['saved-evaluation'] };
const manifest = fapPilotManifest.parse({ advisorMappingIds: [mapping.id],
  cases: [{ candidateId: candidate.id, scopes: [scope] }], coverage: [coverage] });
const record = { recordId: '009', enteredAt: '2026-11-30 13:10:38-06', unit: scope.unit, branch: scope.branch,
  regionalProductCode: scope.regionalProductCode, product: 'Producto de prueba', reason: 'Prueba', action: null,
  username: mapping.faUsername, userKey: observedKey };
const env = { GATEWAY_BASE_URL: 'https://gateway.example.invalid', AGENT_SHARED_TOKEN: 'test-token-long-enough', GATEWAY_PORTAL_KEY: 'pulso' };

function gateway(rows, { truncated = false, requestId = 'request-id' } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/v1/tools')) return Response.json({ tools: [{ key: 'onelake', status: 'active' }] });
    calls.push(JSON.parse(options.body).body.query);
    return Response.json({ ok: true, tool_key: 'onelake', method: 'POST', path: '/query',
      request_uuid: requestId, upstream_status_code: 200,
      response: { columns: Object.keys(record), rows, row_count: rows.length, truncated } });
  };
  return { calls, verify: input => verifyAdvisorFapWindow({ ...input, env, fetchImpl }),
    findByName: input => findAdvisorFapByName({ ...input, env, fetchImpl }) };
}

function run(overrides = {}) {
  return runFapPilot({ manifest, candidates: [candidate], mappings: [mapping], adminId: 'admin-test',
    now, reportOnly: true, verify: gateway([]).verify, ...overrides });
}

test('descubre candidatos por autor del evento y deduplica los modelos y cohortes', async () => {
  const variables = { conversationId: event.conversationId, messageId: event.messageId, variableId: 'faltante_agotado', sourceHash: hash };
  const hits = [{ ...variables, evaluationId: 'gemma' }, { ...variables, evaluationId: 'clef' },
    { ...variables, evaluationId: 'old-clef', sourceHash: '2'.repeat(64) },
    { ...variables, evaluationId: 'chat-owner', messageId: '999' }];
  const reader = {
    async readFapPilotEvents(advisors, window) {
      assert.deepEqual(advisors, ['7']);
      if (window.conversationIds) return [];
      assert.equal(window.from.toISOString(), '2026-11-24T06:00:00.000Z');
      return [event];
    },
    async read({ conversationIds }) {
      assert.deepEqual(conversationIds, ['123']);
      return { conversations: [{ ...conversation, agent: { id: '88' } }] };
    },
  };
  const [found, duplicate] = await discoverFapPilot({ manifest, mappings: [mapping], reader,
    repository: { async readHits(ids) { assert.deepEqual(ids, ['123']); return hits; } }, now });
  assert.equal(duplicate, undefined);
  assert.equal(found.atomAdvisorId, '7');
  assert.deepEqual(found.evaluationIds, ['clef', 'gemma']);
});

test('descubrir desde el detalle lee solo la conversación y permite verificar un registro antes del cierre de la ventana', async () => {
  const checkedAt = new Date('2026-11-28T20:00:00Z');
  const reader = {
    async readFapPilotEvents(advisors, window) {
      assert.deepEqual(advisors, ['7']);
      assert.deepEqual(window, { conversationIds: [conversation.id] });
      return [event];
    },
    async read({ conversationIds }) {
      assert.deepEqual(conversationIds, [conversation.id]);
      return { conversations: [conversation] };
    },
  };
  const [item] = await discoverFapPilot({
    conversationId: conversation.id, mappings: [mapping], reader, now: checkedAt,
    repository: { async readHits() { return [{ ...event, sourceHash: hash, evaluationId: 'clef', variableId: 'faltante_agotado' }]; } },
  });
  assert.equal(item.messageId, event.messageId);
  assert.equal(item.faUsername, mapping.faUsername);
});

test('desde la conversación solo un administrador puede consultar y guardar el resultado del candidato vigente', async () => {
  const app = express();
  app.use(express.json());
  const now = Date.now();
  const start = new Date(now - 72 * 3600000).toISOString();
  const end = new Date(now - 24 * 3600000).toISOString();
  const current = { ...candidate, reportedAt: start, faUsername: mapping.faUsername };
  const writes = [];
  let consulted = 0;
  const store = {
    async readFapConversationCandidates(conversationId) {
      assert.equal(conversationId, '123');
      return { candidates: [current], mappings: [mapping] };
    },
    fapShortagePilot: { async save(rows) { writes.push(...rows); } },
  };
  mountFapConversationRoutes(app, '/api', { store, config: { demo: false },
    requireAdmin(req, res, next) {
      if (req.get('x-test-admin') !== 'admin') return res.sendStatus(403);
      req.user = { id: 'admin-test' }; next();
    },
    async lookup({ mapping: resolved, input }) {
      consulted++;
      assert.equal(resolved.faUsername, mapping.faUsername);
      assert.equal(input.reportedAt, start);
      assert.equal(input.regionalProductCode, '004');
      assert.ok(Date.parse(input.checkedAt) > Date.parse(start));
      return { complete: true, from: input.reportedAt, through: input.checkedAt, truncated: false, matches: [], requestId: 'req-fap' };
    },
  });
  app.use((error, _req, res, _next) => res.status(error.status || 422).json({ error: error.code }));
  const route = '/api/conversations/123/fap-shortages';
  const input = { candidateId: current.id, unit: 'FA', regionalProductCode: '004' };
  const authorized = req => req.set('x-test-admin', 'admin');
  await request(app).get(route).expect(403);
  await request(app).post(route).send(input).expect(403);
  const result = await authorized(request(app).get(route)).expect('Cache-Control', 'no-store').expect(200);
  assert.deepEqual(result.body.items, [{ id: current.id, type: 'agotado', messageId: '321', reportedAt: start, faUsername: mapping.faUsername, country: 'HN', unit: 'FA' }]);
  await authorized(request(app).post(route)).send({ ...input, reportedAt: end }).expect(422);
  await authorized(request(app).post(route)).send({ ...input, candidateId: '2'.repeat(64) }).expect(409);
  assert.equal(consulted, 0);
  await authorized(request(app).post(route)).send(input).expect(204);
  assert.equal(writes[0].status, 'omision_confirmada');
  assert.equal(writes[0].requestId, 'req-fap');
  await authorized(request(app).post(route)).send({ ...input, coverage: { from: start, through: end, reference: 'BI-123-CERTIFICADO' } }).expect(204);
  assert.equal(writes[1].flagId, pilotFlags.agotado);
  assert.equal(writes[1].adminId, 'admin-test');
  assert.equal(writes[0].id, writes[1].id);
});

test('localiza registros tanto al inicio como al límite exacto y respeta zona y código con ceros', async () => {
  for (const enteredAt of ['2026-11-28 19:10:38+00', record.enteredAt]) {
    const connector = gateway([{ ...record, enteredAt }]);
    const result = await run({ verify: connector.verify });
    assert.equal(result.registered, 1);
    assert.equal(result.cases[0].deadline, deadline);
    assert.equal(result.cases[0].recordId, '009');
    assert.equal(result.cases[0].requestId, 'request-id');
    assert.match(connector.calls[0], /WHERE LOWER\(TRIM\(CAST\(usuario_ingreso/);
    assert.match(connector.calls[0], /codigo_producto_regional AS VARCHAR\)\) = '004'/);
  }
});

test('busca descripciones por similitud en las 48 horas del usuario, incluyendo registros sin código', async () => {
  const similar = { ...record, product: 'Tirzepatída, 5mg solución', regionalProductCode: null };
  const alternatives = [
    { ...similar, recordId: '007', product: 'Semaglutida 5mg' },
    { ...similar, recordId: '008', enteredAt: '2026-11-30 13:10:38.001-06' },
    { ...similar, recordId: '010', enteredAt: '2026-11-30 13:10:38' },
    { ...similar, recordId: '011', branch: 'FA11', product: 'Tirzepatida 2.5 mg' },
  ];
  const connector = gateway([similar, ...alternatives]);
  const found = await connector.findByName({ mapping, input: { reportedAt, unit: 'FA', productName: 'tirzepatdia' } });
  assert.deepEqual(found.matches.map(row => row.recordId).sort(), ['009', '011']);
  assert.ok(found.matches.every(row => /^[a-f0-9]{64}$/.test(row.id)));
  assert.equal(found.matches.find(row => row.recordId === '009').regionalProductCode, null);
  assert.match(connector.calls[0], /WHERE LOWER\(TRIM\(CAST\(usuario_ingreso AS VARCHAR\)\)\) = LOWER\('TEST.USER'\)/);
  assert.match(connector.calls[0], /TIMESTAMPTZ '2026-11-28T19:10:38.000Z'.*'2026-11-30T19:10:38.000Z'/);
  assert.doesNotMatch(connector.calls[0], /tirzepatdia/i);
  assert.equal(fapProductNameScore('Pasinerva Plus', 'Pasinerva+ comprimidos'), 95);
  assert.equal(fapProductNameScore('Tirzepatida 5mg', 'Tirzepatida 50 mg'), 0);
  assert.equal(fapProductNameScore('Dexametasona', 'Dexametasona-A'), 95);
  assert.equal(fapProductNameScore('Tirzepatida 5 mg', 'Semaglutida 5mg'), 0);
});

test('la ruta inmediata exige seleccionar y volver a comprobar el registro y guarda la ausencia verificada', async () => {
  const app = express();
  const journal = memoryJournal();
  app.use(express.json());
  const current = { ...candidate, reportedAt: new Date(Date.now() - 72 * 3600000).toISOString() };
  const matchId = '3'.repeat(64);
  const matches = [{ ...record, enteredAt: current.reportedAt, product: 'Tirzepatida 5 mg', regionalProductCode: null, id: matchId }];
  let rows = matches, calls = 0;
  const writes = [];
  mountFapConversationRoutes(app, '/api', {
    config: { demo: false },
    store: { oneLakeQueries: journal, async readFapConversationCandidates() { return { candidates: [current], mappings: [mapping] }; },
      fapShortagePilot: { async save(result) { writes.push(...result); } } },
    requireAdmin(req, res, next) { req.user = { id: 'admin-test' }; next(); },
    async lookup({ mapping: resolved, input }) {
      calls++;
      assert.equal(resolved.faUsername, mapping.faUsername);
      assert.equal(input.reportedAt, current.reportedAt);
      assert.equal(input.productName, 'Tirzepatida');
      return { matches: rows, complete: true, from: input.reportedAt, through: input.checkedAt, truncated: false, requestId: 'req-name' };
    },
  });
  app.use((error, _req, res, _next) => res.status(error.status || 422).json({ error: error.code }));
  const path = '/api/conversations/123/fap-shortages';
  const input = { candidateId: current.id, unit: 'FA', productName: 'Tirzepatida' };
  const generic = { ...input, productName: 'el medicamento que solicita' };
  await request(app).get(`${path}/matches`).query(generic).expect(422);
  await request(app).post(path).send(generic).expect(422);
  assert.equal(calls, 0);
  assert.equal(writes.length, 0);
  assert.equal(journal.rows().length, 0);
  const preview = await request(app).get(`${path}/matches`).query(input).expect(200);
  assert.equal(preview.body.items[0].id, matchId);
  assert.equal(preview.body.items[0].product, 'Tirzepatida 5 mg');
  assert.equal(preview.body.items[0].userKey, undefined);
  await request(app).post(path).send(input).expect(409);
  await request(app).post(path).send({ ...input, matchId: '9'.repeat(64) }).expect(409);
  await request(app).post(path).send({ ...input, coverage: { reference: 'BI' } }).expect(422);
  assert.equal(writes.length, 0);
  await request(app).post(path).send({ ...input, matchId }).expect(204);
  assert.equal(writes[0].status, 'registrado');
  assert.equal(writes[0].recordId, '009');
  assert.equal(writes[0].scope.regionalProductCode, undefined);
  rows = [];
  await request(app).post(path).send(input).expect(204);
  assert.equal(writes[1].status, 'omision_confirmada');
  assert.equal(writes[1].flagId, pilotFlags.agotado);
  assert.equal(writes[1].id, writes[0].id);
  rows = [{ ...matches[0], regionalProductCode: '004' }];
  await request(app).post(path).send({ ...input, matchId }).expect(204);
  assert.equal(writes[2].id, writes[0].id);
  assert.equal(presentFapPilot([writes[2]], []).cases.length, 1);
  assert.equal(calls, 6);
  assert.equal(journal.rows().length, 6);
  assert.equal(journal.rows()[0].origin, 'manual_search');
  assert.equal(journal.rows()[0].response.items[0].recordId, '009');
  assert.ok(journal.rows().slice(1).every(row => row.origin === 'manual'));
});

test('confirma omisión con carga certificada y mantiene pendientes las consultas ambiguas o truncadas', async () => {
  const late = { ...record, enteredAt: '2026-11-30 19:10:39+00' };
  assert.equal((await run({ verify: gateway([late]).verify })).cases[0].flagId, pilotFlags.agotado);
  late.enteredAt = '2026-11-30 19:10:38.000001+00';
  assert.equal((await run({ verify: gateway([late]).verify })).cases[0].flagId, pilotFlags.agotado);
  assert.equal((await run()).cases[0].status, 'omision_confirmada');
  for (const [overrides, reason] of [
    [{ manifest: { ...manifest, coverage: [] } }, 'cobertura_de_bi_sin_confirmar'],
    [{ manifest: { ...manifest, coverage: [{ ...coverage, from: '2026-11-29T00:00:00Z' }] } }, 'cobertura_de_bi_sin_confirmar'],
    [{ manifest: { ...manifest, coverage: [{ ...coverage, type: 'no_manejado' }] } }, 'cobertura_de_bi_sin_confirmar'],
    [{ manifest: { ...manifest, cases: [] } }, 'producto_o_unidad_sin_verificar'],
    [{ mappings: [{ ...mapping, active: false }] }, 'vinculo_de_fa_sin_verificar'],
    [{ mappings: [{ ...mapping, version: 5 }] }, 'vinculo_de_fa_sin_verificar'],
    [{ verify: gateway([{ ...record, userKey: 'OTHER', username: 'OTHER' }]).verify }, 'error_de_consulta'],
    [{ verify: gateway([{ ...record, enteredAt: '2026-11-30 13:10:38' }]).verify }, 'hora_de_ingreso_sin_verificar'],
    [{ verify: gateway([], { truncated: true }).verify }, 'consulta_truncada'],
    [{ verify: async () => { throw new Error('bad gateway'); } }, 'error_de_consulta'],
    [{ now: new Date('2026-11-30T19:10:37Z') }, 'ventana_abierta'],
    [{ now: new Date('2026-11-30T23:00:00Z') }, 'cobertura_de_bi_sin_confirmar'],
    [{ now: new Date('2026-12-07T20:00:00Z') }, 'fuera_de_retencion'],
    [{ candidates: [{ ...candidate, evaluationIds: [] }] }, 'evaluacion_de_otra_version'],
  ]) {
    const result = await run(overrides);
    assert.equal(result.cases[0].reason, reason);
    assert.equal(result.cases[0].status, 'pendiente');
    assert.deepEqual(result.flags, { no_manejado: 0, agotado: 0 });
  }
});

test('el mismo alias puede registrar en cualquier sucursal de la unidad; una omisión exige cobertura de toda la unidad', async () => {
  const { branch: _branch, ...unitScope } = scope;
  const { branch: _coverageBranch, ...unitCoverage } = coverage;
  const allBranches = fapPilotManifest.parse({ ...manifest, cases: [
    { candidateId: candidate.id, scopes: [{ ...unitScope, faUserKey: observedKey }] },
  ] });
  assert.equal(Object.hasOwn(allBranches.cases[0].scopes[0], 'faUserKey'), false);
  const alternate = { ...record, branch: 'FA34', userKey: 'FA34 - TEST.USER' };
  const connector = gateway([alternate]);
  const registered = await run({ manifest: allBranches, mappings: [{ ...mapping, faUserKey: observedKey }], verify: connector.verify });
  assert.equal(registered.registered, 1);
  assert.equal(registered.cases[0].report.branch, 'FA34');
  assert.doesNotMatch(connector.calls[0], /codigo_sucursal AS VARCHAR\)\) =/);
  const pending = await run({ manifest: allBranches });
  assert.equal(pending.cases[0].reason, 'cobertura_de_bi_sin_confirmar');
  const omitted = await run({ manifest: { ...allBranches, coverage: [unitCoverage] } });
  assert.equal(omitted.cases[0].status, 'omision_confirmada');
  const several = await run({ manifest: allBranches, verify: gateway([record, alternate]).verify });
  assert.equal(several.cases[0].reason, 'varias_coincidencias');
});

test('una cobertura certificada para no manejados solo activa el flag de ese tipo', async () => {
  const other = { ...candidate, type: 'no_manejado' };
  const result = await run({ candidates: [other], manifest: { ...manifest, coverage: [{ ...coverage, type: other.type }] } });
  assert.equal(result.cases[0].flagId, pilotFlags.no_manejado);
  assert.deepEqual(result.flags, { no_manejado: 1, agotado: 0 });
});

test('rechaza candidatos obsoletos y deja pendiente un registro reutilizado entre dos casos', async () => {
  await assert.rejects(run({ candidates: [] }), { code: 'FAP_PILOT_SOURCE_CHANGED' });
  const other = { ...candidate, id: '2'.repeat(64), messageId: '456', type: 'no_manejado' };
  const result = await run({ candidates: [candidate, other], verify: gateway([record]).verify,
    manifest: { ...manifest, cases: [...manifest.cases, { candidateId: other.id, scopes: [scope] }] } });
  assert.deepEqual(result.pending, { registro_coincide_con_varios_casos: 2 });
});

test('publica con ID estable por producto y el detalle de Pulso muestra un solo flag por tipo y versión vigente', async () => {
  const saved = new Map();
  const repository = { async save(rows) { for (const row of rows) saved.set(row.id, row); } };
  const expanded = { ...manifest, cases: [{ candidateId: candidate.id, scopes: [scope, { ...scope, regionalProductCode: '005' }] }] };
  await run({ manifest: expanded, reportOnly: false, repository });
  await run({ manifest: expanded, reportOnly: false, repository });
  assert.equal(saved.size, 2);
  const state = createState(false);
  const token = 'X'.repeat(43);
  state.users.push({ id: 'supervisor', name: 'Supervisor', role: 'supervisor', active: true });
  state.sessions.push({ id: tokenHash(token), userId: 'supervisor', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  state.conversations.push(conversation);
  const store = { async read() { return state; }, fapShortagePilot: { async readForConversation(id, sourceHash) {
    assert.equal(id, conversation.id);
    assert.equal(sourceHash, hash);
    const rows = [...saved.values()];
    return [...rows, { ...rows[0], id: 'stale-doc', documentId: '42' }];
  } } };
  const app = createApp(store, { demo: false, origin: 'http://localhost', sessionHours: 8 });
  const response = await request(app).get(`/pulsoAtom/api/conversations/${conversation.id}`).set('Cookie', `pulso_session=${token}`).expect(200);
  const pilot = response.body.conversation.fapShortagePilot;
  assert.deepEqual(pilot.flags, [{ id: pilotFlags.agotado, name: 'No registró el producto agotado' }]);
  assert.equal(pilot.cases.length, 2);
  assert.equal(pilot.cases[0].messageId, '321');
  assert.equal(pilot.cases[0].requestId, 'request-id');
  assert.equal(presentFapPilot([...saved.values()], state.catalog).flags.length, 1);
  assert.ok(!JSON.stringify(pilot).includes(mapping.faUsername));
  assert.equal(state.catalog.find(row => row.id === pilotFlags.agotado).active, false);
  assert.deepEqual(state.evaluations, []);
});

test('la escritura revierte la corrida si el vínculo cambia después de consultar OneLake', async () => {
  const result = await run();
  const operations = [];
  const connection = {
    async beginTransaction() { operations.push('begin'); },
    async execute(statement) {
      assert.match(statement, /FOR SHARE/);
      return [[{ ...mapping, version: mapping.version + 1 }]];
    },
    async commit() { operations.push('commit'); },
    async rollback() { operations.push('rollback'); },
    release() { operations.push('release'); },
  };
  const repository = new FapShortagePilotStore({ async getConnection() { return connection; } });
  await assert.rejects(repository.save(result.cases), { code: 'FAP_PILOT_MAPPING_CHANGED' });
  assert.deepEqual(operations, ['begin', 'rollback', 'release']);
});
