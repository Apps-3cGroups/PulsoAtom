import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import request from 'supertest';
import { createState } from '../src/data/seed.js';
import { createApp } from '../src/app.js';
import { filteredConversations, listQuerySchema } from '../src/domain.js';
import { dualizeEvaluation } from './fixtures/dual-state.js';
import { generateConversationExport } from '../src/conversation-export.js';
import { writeConversationWorkbook, excelText, flagExportStatus } from '../src/conversation-export-workbook.js';
import { ConversationExportJobs } from '../src/conversation-export-jobs.js';
import { navigationSummaryProjection, decodeNavigationSummary } from '../src/navigation-projection.js';
import { jsonRemoveProjection } from './fixtures/navigation-projection.js';
import { fixture as fapFixture } from './fixtures/fap-state.js';

const config = { demo: true, basePath: '/customPulso', origin: 'https://portal.example.test', sessionHours: 8, secureCookie: false, timezone: 'America/Tegucigalpa' };
const prefix = '/customPulso/api';
function fixture() {
  const state = createState(true);
  for (const c of state.conversations.filter(c => c.evaluationId)) dualizeEvaluation(state, c);
  const store = { read: async () => structuredClone(state), transaction: async fn => fn(state) };
  return { state, store };
}
function incidentState(count = 1, customize = () => {}) {
  const state = createState(true), template = state.conversations.find(c => c.evaluationId), evaluation = state.evaluations.find(e => e.id === template.evaluationId);
  const positive = { ...structuredClone(state.catalog.find(v => v.id === 'cliente_cancelo_pedido')), id: 'test_reconocimiento', name: 'Reconocimiento',
    version: 1, mark: '+', polarity: 'positivo', flagTypeId: 'positive', flagTypeSnapshot: { id: 'positive', name: 'Positivo', behavior: 'positive' }, active: true };
  state.catalog.push(positive); state.catalogVersions.push({ id: `${positive.id}:1`, itemId: positive.id, version: 1, snapshot: positive });
  state.conversations = []; state.evaluations = []; state.reviews = []; state.verdicts = []; state.jobs = []; state.tasks = [];
  for (let i = 0; i < count; i++) {
    const c = { ...structuredClone(template), id: `case-${i}`, evaluationId: `eval-case-${i}` }; customize(c, i);
    const e = { ...structuredClone(evaluation), id: c.evaluationId, conversationId: c.id,
      catalogVersions: [...structuredClone(evaluation.catalogVersions), { id: positive.id, version: positive.version, active: true }],
      results: [...evaluation.results.map(r => ({ ...r, value: r.variableId === 'cliente_cancelo_pedido' ? 1 : 0 })),
        { variableId: positive.id, status: 'evaluado', value: 0, evidence: [] }] };
    state.conversations.push(c); state.evaluations.push(e); dualizeEvaluation(state, c, e);
  }
  return state;
}
async function generated(state, input = {}, options = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'pulso-export-test-')), file = path.join(folder, 'result.xlsx');
  try {
    const query = listQuerySchema.parse(input);
    const result = await generateConversationExport({ store: {}, readInitial: async () => structuredClone(state), query, search: false, config, userId: 'synthetic',
      stream: createWriteStream(file), signal: new AbortController().signal, onProgress() {}, ...options });
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file);
    assert.deepEqual(book.worksheets.map(s => s.name), ['Conversaciones']);
    return { book, result };
  } finally { await rm(folder, { recursive: true, force: true }); }
}
const ids = book => [...new Set(Array.from({ length: book.worksheets[0].rowCount - 1 }, (_, i) => book.worksheets[0].getCell(i + 2, 1).value))];
const value = (sheet, row, title) => sheet.getCell(row, sheet.getRow(1).values.indexOf(title)).value;
const selectedFlags = (state, input = {}, search = false) => filteredConversations(state, listQuerySchema.parse(input), search).filter(c => c.p1 + c.p2 + c.positive > 0);

test('Excel excludes a saved FAP omission based on a generic product and preserves the actual shortage flag', async () => {
  const { state, row } = fapFixture();
  Object.assign(row, { policyVersion: 2, country: 'HN', origin: 'automatic', agreed: true,
    scope: { unit: 'FA', productLookup: 'el medicamento que solicita' },
    query: { complete: true, from: row.reportedAt, through: row.checkedAt, matchCount: 0 } });
  const { book, result } = await generated(state);
  assert.equal(result.flags, 1);
  assert.equal(value(book.worksheets[0], 2, 'Código flag'), 'faltante_agotado');
});

test('one flat sheet exports only raised flags from filtered conversations in list order', async () => {
  const { state } = fixture(), query = { country: 'HN', dateBasis: 'activity', page: 3, pageSize: 1 };
  const expected = selectedFlags(state, query);
  const { book, result } = await generated(state, query);
  assert.ok(expected.length > 1); assert.deepEqual(ids(book), expected.map(c => c.id));
  assert.equal(result.conversations, expected.length); assert.ok(result.exposures.length);
  const sheet = book.getWorksheet('Conversaciones'), headers = sheet.getRow(1).values.slice(1);
  assert.equal(new Set(headers).size, headers.length, 'column names are unique for pivots and joins');
  assert.ok(!headers.includes('Flags críticos'), 'conversation aggregates must not inflate pivot sums');
  assert.equal(sheet.model.merges.length, 0); assert.equal(sheet.views[0].state, 'frozen');
  const groups = new Map(); let detected = 0;
  for (let row = 2; row <= sheet.rowCount; row++) {
    const id = value(sheet, row, 'ID conversación'), c = expected.find(c => c.id === id), flag = value(sheet, row, 'Código flag');
    assert.ok(c); assert.equal(value(sheet, row, 'Código país'), c.country);
    assert.equal(value(sheet, row, 'ID asesor asignado'), String(c.agent.id));
    assert.equal(value(sheet, row, 'Asesor asignado'), c.agent.name);
    assert.equal(value(sheet, row, 'Cliente'), c.client.name);
    assert.match(value(sheet, row, 'Enlace a Pulso').hyperlink, /^https:\/\/portal.example.test\/customPulso\/conversacion\//);
    const flags = groups.get(id) || []; flags.push(flag); groups.set(id, flags);
    assert.ok(flag); detected++; assert.equal(value(sheet, row, 'Flag vigente'), 'Sí');
    assert.ok(['Crítico', 'Menor', 'Positivo'].includes(value(sheet, row, 'Clasificación')));
  }
  for (const c of expected) {
    const marks = c.marks.filter(m => m.effective).map(m => m.id);
    assert.deepEqual(groups.get(c.id), marks);
  }
  assert.equal(result.flags, detected); assert.equal(result.rows, sheet.rowCount - 1);
  assert.equal(detected, expected.reduce((n, c) => n + c.p1 + c.p2 + c.positive, 0));
});
test('one detected cancellation exports one flag, omitting absent, pending, disputed and refuted results', async () => {
  const { state } = fixture(), c = state.conversations.find(c => c.evaluationId);
  state.conversations = [c]; state.reviews = []; state.verdicts = [];
  const pair = state.evaluations.filter(e => e.conversationId === c.id);
  assert.equal(pair.length, 2);
  for (const e of pair) for (const result of e.results) Object.assign(result, { status: 'evaluado', value: 0, evidence: [] });
  const set = (id, values) => pair.forEach((e, index) => {
    const result = e.results.find(r => r.variableId === id); assert.ok(result, id);
    Object.assign(result, { value: values[index], status: values[index] === null ? 'no_evaluado' : 'evaluado' });
  });
  set('cliente_cancelo_pedido', [1, 1]);
  set('asistente_no_respondio_ultimo_mensaje', [1, 0]);
  set('asistente_falto_al_respeto', [1, 1]);
  set('cliente_molesto', [null, null]);
  state.reviews.push({ id: 'refuted-test', conversationId: c.id, evaluationId: c.evaluationId, variableId: 'asistente_falto_al_respeto', action: 'refutar', createdAt: '2026-12-14T20:00:00Z' });
  const { book, result } = await generated(state);
  const flags = book.getWorksheet('Conversaciones');
  assert.equal(result.flags, 1); assert.equal(flags.rowCount, 2);
  assert.equal(value(flags, 2, 'Código flag'), 'cliente_cancelo_pedido');
  assert.equal(value(flags, 2, 'Estado del flag'), 'Detectado');
  assert.equal(value(flags, 2, 'Flag'), 'Canceló pedido');

  // A human finding remains reportable even when it was not detected automatically.
  set('asistente_no_respondio_ultimo_mensaje', [0, 0]);
  state.reviews.push({ id: 'human-test', conversationId: c.id, evaluationId: c.evaluationId, variableId: 'asistente_no_respondio_ultimo_mensaje', action: 'levantar',
    evidence: { messageId: c.messages[0].id, quote: 'Evidencia sintética de revisión humana' }, createdAt: '2026-12-14T20:00:00Z' });
  const lifted = await generated(state), liftedFlags = lifted.book.getWorksheet('Conversaciones');
  assert.equal(lifted.result.flags, 2);
  assert.equal(liftedFlags.rowCount, 3);
  assert.equal(value(liftedFlags, 2, 'ID conversación'), value(liftedFlags, 3, 'ID conversación'));
  assert.equal(value(liftedFlags, 2, 'Asesor asignado'), value(liftedFlags, 3, 'Asesor asignado'));
  const humanRow = Array.from({ length: 2 }, (_, i) => i + 2).find(row => value(liftedFlags, row, 'Código flag') === 'asistente_no_respondio_ultimo_mensaje');
  assert.equal(value(liftedFlags, humanRow, 'Estado del flag'), 'Levantado por revisión humana');
  assert.equal(value(liftedFlags, humanRow, 'Valor automático guardado'), 0);
  assert.match(value(liftedFlags, humanRow, 'Evidencia guardada'), /Evidencia sintética/);

  state.reviews = [];
  for (const e of pair) for (const r of e.results) Object.assign(r, { status: 'evaluado', value: 0 });
  await assert.rejects(generated(state), { code: 'EMPTY_EXPORT', message: 'No hay flags detectados y vigentes en las conversaciones filtradas.' });
});
test('evaluated filter includes raised positives and negative flags but excludes clean and unevaluated conversations', async () => {
  const state = incidentState(3), [mixed, positiveOnly, clean] = state.conversations;
  for (const e of state.evaluations) {
    for (const r of e.results) r.value = e.conversationId === mixed.id && r.variableId === 'cliente_cancelo_pedido' ? 1 : 0;
    if (e.conversationId !== clean.id) e.results.find(r => r.variableId === 'test_reconocimiento').value = 1;
  }
  state.conversations.push({ ...structuredClone(mixed), id: 'pending-case', evaluationId: null });
  const evaluated = filteredConversations(state, listQuerySchema.parse({ status: 'evaluated' }));
  assert.equal(evaluated.length, 3);
  assert.equal(evaluated.find(c => c.id === mixed.id).positive, 1);
  assert.equal(evaluated.find(c => c.id === positiveOnly.id).positive, 1);
  assert.equal(evaluated.find(c => c.id === clean.id).positive, 0);
  const { book, result } = await generated(state, { status: 'evaluated' });
  assert.deepEqual(ids(book).sort(), [mixed.id, positiveOnly.id].sort()); assert.equal(book.worksheets[0].rowCount, 4);
  const codes = [2, 3, 4].map(row => value(book.worksheets[0], row, 'Código flag'));
  assert.deepEqual(codes.sort(), ['cliente_cancelo_pedido', 'test_reconocimiento', 'test_reconocimiento']);
  assert.equal(result.conversations, 2); assert.equal(result.flags, 3);
  assert.deepEqual([...new Set(result.exposures.map(e => e.conversationId))].sort(), [mixed.id, positiveOnly.id].sort());
  assert.ok(!result.exposures.some(e => [clean.id, 'pending-case'].includes(e.conversationId)));
  await assert.rejects(generated(state, { status: 'pending' }), { code: 'EMPTY_EXPORT' });
  const positive = await generated(state, { status: 'evaluated', variable: 'test_reconocimiento', classification: 'positive', q: positiveOnly.id });
  assert.deepEqual(ids(positive.book), [positiveOnly.id]); assert.equal(positive.result.flags, 1);
  assert.equal(value(positive.book.worksheets[0], 2, 'Clasificación'), 'Positivo');
});
test('country, date basis, advisor, text, flags, classification and evaluation filters match the screen', async () => {
  const { state } = fixture(), c = state.conversations.find(c => c.evaluationId && c.country === 'HN');
  const flags = filteredConversations(state, listQuerySchema.parse({ country: 'HN' })).find(c => c.marks.some(m => m.effective));
  const variants = [{ country: 'HN', agent: c.agent.id }, { countries: 'HN,PA', status: 'pending' },
    { q: c.client.name }, { from: c.date, to: c.date, dateBasis: 'started' }, { from: c.date, to: c.date, dateBasis: 'activity' },
    { country: 'HN', variable: flags.marks.find(m => m.effective).id }, { classification: flags.marks.find(m => m.effective).classification }, { agreement: 'both' }];
  for (const input of variants) {
    const expected = selectedFlags(state, input);
    if (!expected.length) { await assert.rejects(generated(state, input), { code: 'EMPTY_EXPORT' }); continue; }
    assert.deepEqual(ids((await generated(state, input)).book), expected.map(c => c.id), JSON.stringify(input));
  }
  const searched = state.conversations.find(c => selectedFlags(state).some(row => row.id === c.id)); searched.client.name += ' palabra-exclusiva-del-mensaje';
  const { book } = await generated(state, { q: 'palabra-exclusiva-del-mensaje' }, { search: true });
  assert.deepEqual(ids(book), [searched.id]);
});
test('identifiers and dangerous-looking input remain text; dates and incident fields retain their meaning', async () => {
  const state = incidentState(1, c => { c.id = '001234567890123456789'; c.sourceId = '000111222333444555666'; c.client.name = '=HYPERLINK("https://invalid","test")';
    c.startedAt = '2026-12-14T01:00:00Z'; c.activityAt = c.startedAt; });
  const c = state.conversations[0];
  const { book } = await generated(state); const sheet = book.getWorksheet('Conversaciones');
  assert.equal(value(sheet, 2, 'ID conversación'), c.id); assert.equal(value(sheet, 2, 'ID externo Atom'), c.sourceId);
  assert.equal(value(sheet, 2, 'Cliente'), c.client.name); assert.equal(value(sheet, 2, 'Código flag'), 'cliente_cancelo_pedido');
  assert.equal(value(sheet, 2, 'Inicio UTC').toISOString(), c.startedAt.replace('Z', '.000Z'));
  assert.equal(value(sheet, 2, 'Inicio local').toISOString(), '2026-12-13T19:00:00.000Z');
  assert.match(excelText('x'.repeat(40000)), /Texto abreviado/); assert.ok(excelText('x'.repeat(40000)).length < 32767);
  assert.equal(excelText('valid\u0000text'), 'validtext');
});
test('refuted, human, pending, no-consensus and historical flags remain distinct from active detections', () => {
  for (const [patch, expected] of [[{ kind: 'refuted' }, 'Refutado'], [{ kind: 'human' }, 'Levantado por revisión humana'], [{ effective: true }, 'Detectado'],
    [{ historicalAutomaticFlagVisible: true }, 'Detección histórica'], [{ consensusSuppressed: true }, 'Sin coincidencia de modelos'], [{ result: { status: 'evaluado', value: 0 } }, 'No detectado'],
    [{ result: { status: 'no_evaluado', value: null } }, 'Pendiente']]) assert.equal(flagExportStatus({ result: {}, ...patch }), expected);
});
test('production-style summary projections hydrate details in bounded batches and reject changed source', async () => {
  const { state } = fixture(); state.conversations = state.conversations.filter(c => c.country === 'HN');
  const projection = structuredClone(state);
  for (const key of ['evaluations', 'tasks', 'jobs']) projection[key] = projection[key].map(row => decodeNavigationSummary(key, jsonRemoveProjection(row, navigationSummaryProjection(key))));
  const calls = [];
  const store = { readExportConversations: async ids => { calls.push(ids); return { ...structuredClone(state), conversations: state.conversations.filter(c => ids.includes(c.id)) }; } };
  const { book } = await generated(state, {}, { store, readInitial: async () => projection });
  assert.equal(ids(book).length, selectedFlags(state).length); assert.equal(calls.length, 1);
  const changedId = selectedFlags(state)[0].id;
  await assert.rejects(generated(state, {}, { store: { readExportConversations: async () => {
    const changed = structuredClone(state); changed.conversations.find(c => c.id === changedId).messages[0].text += ' Changed.'; return changed;
  } } }), { code: 'EXPORT_SOURCE_CHANGED' });
});
test('more than one batch is exported; exceeding the single-sheet limit fails instead of splitting or truncating', async () => {
  const state = incidentState(405), template = state.conversations[0];
  const calls = []; const store = { readExportConversations: async batch => { calls.push(batch.length); return { ...state, conversations: state.conversations.filter(c => batch.includes(c.id)) }; } };
  assert.equal((await generated(state, {}, { store })).result.conversations, 405); assert.deepEqual(calls, [200, 200, 5]);
  const folder = await mkdtemp(path.join(tmpdir(), 'pulso-row-limit-')), file = path.join(folder, 'rows.xlsx');
  try {
    const rows = Array.from({ length: 5 }, (_, i) => ({ ...template, id: `r${i}`, evaluated: true, displayDate: template.date,
      variables: [{ id: 'incident', name: 'Incidencia', effective: true, classification: 'critical', result: { status: 'evaluado', value: 1, evidence: [] } }] }));
    const metadata = { ...config, generatedAt: '2026-12-15T20:00:00Z', query: {}, flagTypes: [] };
    await writeConversationWorkbook({ stream: createWriteStream(file), conversations: rows, metadata, maxRows: 6 });
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file);
    assert.deepEqual(ids(book), rows.map(c => c.id)); assert.equal(book.worksheets.length, 1);
    await assert.rejects(writeConversationWorkbook({ stream: createWriteStream(path.join(folder, 'overflow.xlsx')), conversations: rows, metadata, maxRows: 5 }), { code: 'EXPORT_ROW_LIMIT', status: 422 });
  } finally { await rm(folder, { recursive: true, force: true }); }
});

async function waitForJob(agent, id) {
  for (let i = 0; i < 200; i++) {
    const job = (await agent.get(`${prefix}/conversations/exports/${id}`).expect(200)).body.export;
    if (['ready', 'failed', 'cancelled'].includes(job.status)) return job;
    await new Promise(r => setTimeout(r, 10));
  }
  assert.fail('Export did not finish');
}
test('authenticated export routes enforce ownership, all-page parity, model permission and audit-before-download', async () => {
  const folder = await mkdtemp(path.join(tmpdir(), 'pulso-export-route-')), { state, store } = fixture();
  let failAudit = false; store.recordExposures = async rows => { if (failAudit) throw new Error('synthetic-audit-failure'); state.exposures.push(...rows); };
  const app = createApp(store, config, undefined, null, {}, { exportDirectory: path.join(folder, '.data', 'exports') });
  const admin = request.agent(app), supervisor = request.agent(app);
  try {
    await admin.post(`${prefix}/auth/demo`).send({ role: 'admin' }).expect(200); await supervisor.post(`${prefix}/auth/demo`).send({ role: 'supervisor' }).expect(200);
    await request(app).post(`${prefix}/conversations/exports`).send({ query: {} }).expect(401);
    await supervisor.post(`${prefix}/conversations/exports`).send({ query: { modelProfileId: 'secret-model' } }).expect(403);
    await supervisor.post(`${prefix}/conversations/exports`).send({ query: { from: '2026-12-15', to: '2026-12-14' } }).expect(422);
    const created = (await supervisor.post(`${prefix}/conversations/exports`).send({ query: { country: 'HN', page: 2, pageSize: 1 } }).expect(202)).body.export;
    const job = await waitForJob(supervisor, created.id); assert.equal(job.status, 'ready');
    assert.equal(state.exposures.length, 0, 'Preparing a file does not expose predictions');
    await admin.get(`${prefix}/conversations/exports/${job.id}`).expect(404);
    await admin.get(`${prefix}/conversations/exports/${job.id}/file`).expect(404);
    failAudit = true; await supervisor.get(`${prefix}/conversations/exports/${job.id}/file`).expect(500); failAudit = false;
    const response = await supervisor.get(`${prefix}/conversations/exports/${job.id}/file`).buffer(true).parse((res, callback) => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => callback(null, Buffer.concat(chunks))); res.on('error', callback);
    }).expect(200);
    assert.match(response.headers['cache-control'], /no-store/); assert.match(response.headers['content-type'], /spreadsheetml/); assert.ok(state.exposures.length);
    const book = new ExcelJS.Workbook(); await book.xlsx.load(response.body);
    assert.deepEqual(ids(book), selectedFlags(state, { country: 'HN' }).map(c => c.id));
    assert.equal(job.total, ids(book).length); assert.equal(job.flags, book.worksheets[0].rowCount - 1);
    await supervisor.delete(`${prefix}/conversations/exports/${job.id}`).send({}).expect(200);
    await supervisor.get(`${prefix}/conversations/exports/${job.id}/file`).expect(409);
  } finally { await app.locals.conversationExports.close(); await rm(folder, { recursive: true, force: true }); }
});
test('jobs serialize generation, protect temporary files and support cancellation, expiry and safe failures', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'pulso-jobs-test-')); let currentTime = Date.now(), release;
  const gate = new Promise(r => release = r), user = { id: 'one' }, other = { id: 'two' };
  const jobs = new ConversationExportJobs({ directory, now: () => currentTime, generate: async ({ userId, stream, signal }) => {
    if (userId === 'one') await gate;
    signal.throwIfAborted(); if (userId === 'error') throw new Error('PRIVATE_DATABASE_SECRET');
    stream.end('synthetic-file'); await new Promise(r => stream.on('close', r)); return { exposures: [] };
  } });
  try {
    const first = await jobs.create(user, { query: {} }); await assert.rejects(jobs.create(user, { query: {} }), { code: 'EXPORT_ALREADY_RUNNING' });
    const second = await jobs.create(other, { query: {} }); assert.equal(jobs.status(second.id, other).status, 'queued');
    await jobs.cancel(first.id, user); release(); await jobs.running;
    assert.equal(jobs.status(first.id, user).status, 'cancelled'); assert.equal(jobs.status(second.id, other).status, 'ready');
    assert.equal((await stat(jobs.get(second.id, other).path)).mode & 0o777, 0o600);
    const failed = await jobs.create({ id: 'error' }, { query: {} }); await jobs.running;
    assert.equal(jobs.status(failed.id, { id: 'error' }).status, 'failed'); assert.ok(!JSON.stringify(jobs.status(failed.id, { id: 'error' })).includes('PRIVATE'));
    currentTime += 31 * 60 * 1000; assert.throws(() => jobs.status(second.id, other), { code: 'EXPORT_NOT_FOUND' }); await jobs.cleanup(); assert.deepEqual(await readdir(directory), []);
  } finally { release(); await jobs.close(); await rm(directory, { recursive: true, force: true }); }
});

test('solo administración puede consultar y exportar contactos, sin aumentar las filas', async () => {
  const { store, state } = fixture();
  const rows = selectedFlags(state);
  const id = rows[0].id;
  const contact = { identity: { value: '0101199012345', messageId: '5' }, mobile: { value: '+50498887654' }, email: { value: 'ana@example.org' } };
  store.customerData = { read: async conversations => new Map(conversations.filter(c => c.id === id).map(c => [id, contact])) };
  const app = createApp(store, config);
  try {
    for (const role of ['admin','supervisor']) {
      const agent = request.agent(app);
      await agent.post(prefix + '/auth/demo').send({ role }).expect(200);
      const result = await agent.get(prefix + '/conversations/' + id).expect(200);
      assert.deepEqual(result.body.conversation.customerData, role === 'admin' ? {status: 'processed', ...contact} : undefined);
      const list = await agent.get(prefix + '/conversations').expect(200);
      assert.equal(list.body.items.some(c => c.customerData),false);
      const created = await agent.post(prefix + '/conversations/exports').send({ query: {} }).expect(202);
      const job = await waitForJob(agent, created.body.export.id);
      assert.equal(job.status, 'ready');
      const response = await agent.get(prefix + '/conversations/exports/' + job.id + '/file').buffer(true).parse((res, cb) => {
        const data = []; res.on('data', d => data.push(d)); res.on('end', () => cb(null, Buffer.concat(data)));
      }).expect(200);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(response.body);
      const sheet = book.worksheets[0];
      assert.deepEqual(ids(book), rows.map(c => c.id));
      assert.equal(sheet.getRow(1).values.includes('Número de identidad'), role === 'admin');
      if (role === 'admin') for (let n=2; n<=sheet.rowCount; n++) {
        const match = value(sheet, n, 'ID conversación') === id;
        assert.equal(value(sheet, n, 'Número de identidad'), match ? contact.identity.value : null);
        assert.equal(value(sheet, n, 'Celular'), match ? contact.mobile.value : null);
        assert.equal(value(sheet, n, 'Correo electrónico'), match ? contact.email.value : null);
      }
    }
  } finally { await app.locals.conversationExports.close(); }
});

test('Excel distingue la última respuesta humana de la asignación oficial', async () => {
  const state = incidentState(1, c => {
    c.agent = { id: '4', name: 'Ana', origin: 'last_response' };
    c.channel = 'Chat';
  });
  const { book } = await generated(state, { agent: '4' });
  const sheet = book.worksheets[0];
  assert.equal(value(sheet, 2, 'Asesor asignado'), null);
  assert.equal(value(sheet, 2, 'ID asesor asignado'), null);
  assert.equal(value(sheet, 2, 'Asesor de atención'), 'Ana');
  assert.equal(value(sheet, 2, 'ID asesor de atención'), '4');
  assert.equal(value(sheet, 2, 'Origen del asesor'), 'Última respuesta humana');
  assert.equal(value(sheet, 2, 'Canal'), 'Chat');
});
