import test from 'node:test';
import assert from 'node:assert/strict';
import { runAutomaticFapCheck, startFapAutomaticWorker } from '../src/fap-automatic-review.js';
import { sourceFingerprint } from '../src/evaluation-context.js';
import { presentFapPilot } from '../src/fap-shortage-pilot.js';
import { FapShortagePilotStore } from '../src/fap-shortage-pilot-store.js';
import { MysqlStore } from '../src/store.js';

const reportedAt = '2026-12-01T14:00:00.000Z';
const conversation = { id: '123', sourceDocumentId: '7', country: 'HN', agent: { id: '88' },
  messages: [{ id: '321', actor: 'humano', timestamp: reportedAt, text: 'Tirzepatida 5 mg está agotada.' }] };
const check = { id: 'queue', candidateId: 'candidate', conversationId: conversation.id,
  documentId: conversation.sourceDocumentId, sourceHash: sourceFingerprint(conversation), messageId: '321',
  reportedAt, productName: 'Tirzepatida 5 mg', type: 'agotado', agreed: true, evaluationIds: ['clef', 'gemma'] };
const report = { recordId: '9', product: 'Tirzepatída 5mg', branch: 'FA43', regionalProductCode: null,
  enteredAt: '2026-12-01 09:00:00-06' };
const mapping = { id: 'mapping-id', active: true, country: 'HN', atomAdvisorId: '7', faUsername: 'TEST.USER', version: 3 };

function fixture() {
  const writes = [];
  const calls = [];
  const reader = {
    async read(options) {
      assert.deepEqual(options, { fresh: true, conversationIds: ['123'] });
      return { conversations: [conversation] };
    },
    async readFapPilotEvents(ids, options) {
      assert.deepEqual(ids, ['7']);
      assert.deepEqual(options, { conversationIds: ['123'] });
      return [{ conversationId: '123', documentId: '7', messageId: '321', atomAdvisorId: '7', reportedAt }];
    },
  };
  const execute = (overrides = {}) => runAutomaticFapCheck({ check, reader, units: { HN: 'FA' }, now: new Date('2026-12-01T19:00:00Z'),
    advisorMappings: { async list() { return [mapping]; } }, repository: { async save(rows) { writes.push(...rows); } },
    async lookup(input) { calls.push(input); return { requestId: 'onelake-1', truncated: false, complete: true, from: reportedAt, through: input.input.checkedAt, matches: [report] }; }, ...overrides });
  return { execute, writes, calls };
}

test('la consulta inmediata usa quien escribió el mensaje y guarda el registro exacto y la referencia', async () => {
  const f = fixture();
  assert.equal(await f.execute(), false);
  assert.deepEqual(f.calls, [{ mapping, input: { productName: check.productName, unit: 'FA', reportedAt, checkedAt: '2026-12-01T19:00:00.000Z' } }]);
  const [row] = f.writes;
  assert.equal(row.status, 'registrado');
  assert.equal(row.enteredAt, '2026-12-01T15:00:00.000Z');
  assert.equal(row.requestId, 'onelake-1');
  assert.equal(row.report.branch, 'FA43');
  assert.equal(row.flagId, undefined);
  assert.equal(row.origin, 'automatic');
  await f.execute();
  assert.equal(f.writes[1].id, row.id);
});

test('consulta sin esperar 48 horas; las discrepancias y coincidencias aproximadas quedan pendientes', async () => {
  const f = fixture();
  const query = matches => async ({ input }) => ({ requestId: 'onelake-2', truncated: false, complete: true,
    from: reportedAt, through: input.checkedAt, matches });
  await f.execute({ check: { ...check, agreed: false } });
  await f.execute({ lookup: query([{ ...report, product: 'Tirzepatida 5 mg inyectable' }]) });
  await f.execute({ lookup: query([]) });
  assert.deepEqual(f.writes.map(row => row.status), ['pendiente', 'pendiente', 'omision_confirmada']);
  assert.equal(f.writes[0].reason, 'deteccion_sin_consenso');
  assert.equal(f.writes[1].reason, 'coincidencia_automatica_por_revisar');
  assert.equal(f.writes[2].flagId, 'asistente_no_registro_faltante_agotado');
  assert.equal(f.writes[2].deadline, null);
  assert.equal(f.writes[2].policyVersion, 2);
  assert.equal(presentFapPilot([f.writes[2]], []).flags.length, 1);
});

test('un nombre sin confirmar queda pendiente, una versión anterior deja de aplicar y un error técnico permite reintento', async () => {
  const f = fixture();
  await f.execute({ check: { ...check, productName: null } });
  await f.execute({ check: { ...check, sourceHash: 'another-source' } });
  assert.equal(f.calls.length, 0);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].reason, 'nombre_del_faltante_sin_identificar');
  const retry = await f.execute({ async lookup() { throw Object.assign(new Error('no responde'), { code: 'ONELAKE_UNAVAILABLE' }); } });
  assert.equal(retry, true);
  assert.equal(f.writes[1].reason, 'error_de_consulta');
});

test('la fila de trabajo se inserta en la misma transacción que publica el resultado', async () => {
  const statements = [];
  const connection = {
    async beginTransaction() { statements.push('begin'); },
    async query(sql) { statements.push(sql); return [[]]; },
    async execute(sql) { statements.push(sql); return [[]]; },
    async commit() { statements.push('commit'); },
    async rollback() { statements.push('rollback'); },
    release() {},
  };
  const store = Object.create(MysqlStore.prototype);
  store.pool = { async getConnection() { return connection; } };
  store.fapShortagePilot = new FapShortagePilotStore(store.pool);
  await store.transaction(state => {
    state.evaluations.push({ id: 'evaluation', catalogVersions: [], results: [] });
    state.fapAutomaticChecks = [check];
  });
  assert.ok(statements.findIndex(sql => sql.startsWith('INSERT INTO evaluations')) <
    statements.findIndex(sql => sql.startsWith('INSERT IGNORE INTO fap_automatic_checks')));
  assert.equal(statements.at(-1), 'commit');
});

test('un trabajador retoma automáticamente las consultas que estaban guardadas antes de arrancar', async () => {
  const now = new Date();
  const source = structuredClone(conversation);
  source.messages[0].timestamp = now.toISOString();
  const pending = { ...check, token: 'lease', attempts: 1, reportedAt: now.toISOString(),
    sourceHash: sourceFingerprint(source), productName: null };
  const writes = [];
  let queued = pending;
  let complete;
  const finished = new Promise(resolve => { complete = resolve; });
  const worker = startFapAutomaticWorker({
    reader: { async read() { return { conversations: [source] }; }, async readFapPilotEvents() { return []; } },
    fapShortagePilot: {
      async claimAutomatic() { const next = queued; queued = null; return next; },
      async save(rows) { writes.push(...rows); },
      async finishAutomatic(entry, retryAt) { complete({ entry, retryAt }); },
    },
    advisorMappings: { async list() { return []; } },
  }, { HN: 'FA' });
  try {
    assert.deepEqual(await finished, { entry: pending, retryAt: null });
    assert.equal(writes[0].reason, 'vinculo_de_fa_sin_verificar');
  } finally { await worker.stop(); }
});

test('la falta de resultados con una abreviatura o variante ortográfica no prueba una omisión', async () => {
  for (const method of ['short_name', 'spelling']) {
    const f = fixture();
    const context = { messageId: '300', method };
    await f.execute({ check: { ...check, productContext: context },
      lookup: async ({ input }) => ({ requestId: 'id', complete: true, from: reportedAt, through: input.checkedAt, matches: [] }) });
    assert.equal(f.writes[0].status, 'pendiente');
    assert.equal(f.writes[0].reason, 'producto_contextual_por_revisar');
    assert.deepEqual(f.writes[0].productContext, context);
    assert.equal(f.writes[0].flagId, undefined);
    await f.execute({ check: { ...check, productContext: context } });
    assert.equal(f.writes[1].status, 'registrado');
  }
});
