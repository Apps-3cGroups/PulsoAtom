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

const config = { demo: true, basePath: '/customPulso', origin: 'https://portal.example.test', sessionHours: 8, secureCookie: false, timezone: 'America/Tegucigalpa' };
const prefix = '/customPulso/api';
function fixture() {
  const state = createState(true);
  for (const c of state.conversations.filter(c => c.evaluationId)) dualizeEvaluation(state, c);
  const store = { read: async () => structuredClone(state), transaction: async fn => fn(state) };
  return { state, store };
}
async function generated(state, input = {}, options = {}) {
  const folder = await mkdtemp(path.join(tmpdir(), 'pulso-export-test-')), file = path.join(folder, 'result.xlsx');
  try {
    const query = listQuerySchema.parse(input);
    const result = await generateConversationExport({ store: {}, readInitial: async () => structuredClone(state), query, search: false, config, userId: 'synthetic',
      stream: createWriteStream(file), signal: new AbortController().signal, onProgress() {}, ...options });
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file);
    return { book, result };
  } finally { await rm(folder, { recursive: true, force: true }); }
}
const ids = book => book.worksheets.filter(s => s.name.startsWith('Conversaciones')).flatMap(s => Array.from({ length: s.rowCount - 1 }, (_, i) => s.getCell(i + 2, 1).value));
const value = (sheet, row, title) => sheet.getCell(row, sheet.getRow(1).values.indexOf(title)).value;

test('the XLSX includes every filtered row in list order regardless of pagination, with summaries reconciled to the data', async () => {
  const { state } = fixture(), query = { country: 'HN', dateBasis: 'activity', page: 3, pageSize: 1 };
  const expected = filteredConversations(state, listQuerySchema.parse(query));
  const { book, result } = await generated(state, query);
  assert.ok(expected.length > 1); assert.deepEqual(ids(book), expected.map(c => c.id));
  assert.equal(result.conversations, expected.length); assert.ok(result.exposures.length);
  assert.deepEqual(book.worksheets.map(s => s.name), ['Resumen por asesor', 'Conversaciones', 'Flags', 'Criterios']);
  const summary = book.getWorksheet('Resumen por asesor');
  let total = 0; for (let row = 2; row <= summary.rowCount; row++) total += value(summary, row, 'Conversaciones');
  assert.equal(total, expected.length);
  assert.equal(book.getWorksheet('Conversaciones').views[0].state, 'frozen');
  const link = value(book.getWorksheet('Conversaciones'), 2, 'Enlace a Pulso'); assert.match(link.hyperlink, /^https:\/\/portal.example.test\/customPulso\/conversacion\//);
});
test('country, date basis, advisor, text, flags, classification and evaluation filters match the screen', async () => {
  const { state } = fixture(), c = state.conversations.find(c => c.evaluationId && c.country === 'HN');
  const flags = filteredConversations(state, listQuerySchema.parse({ country: 'HN' })).find(c => c.marks.some(m => m.effective));
  const variants = [{ country: 'HN', agent: c.agent.id }, { countries: 'HN,PA', status: 'pending' },
    { q: c.client.name }, { from: c.date, to: c.date, dateBasis: 'started' }, { from: c.date, to: c.date, dateBasis: 'activity' },
    { country: 'HN', variable: flags.marks.find(m => m.effective).id }, { classification: flags.marks.find(m => m.effective).classification }, { agreement: 'both' }];
  for (const input of variants) {
    const expected = filteredConversations(state, listQuerySchema.parse(input)); assert.ok(expected.length, JSON.stringify(input));
    assert.deepEqual(ids((await generated(state, input)).book), expected.map(c => c.id), JSON.stringify(input));
  }
  const searched = state.conversations[0]; searched.messages[0].text += ' palabra-exclusiva-del-mensaje';
  const { book } = await generated(state, { q: 'palabra-exclusiva-del-mensaje' }, { search: true });
  assert.deepEqual(ids(book), [searched.id]);
});
test('identifiers and dangerous-looking input remain text; dates, missing counts and original evidence retain their meaning', async () => {
  const { state } = fixture(), c = state.conversations.find(c => !c.evaluationId);
  state.conversations = [c]; c.id = '001234567890123456789'; c.sourceId = '000111222333444555666'; c.client.name = '=HYPERLINK("https://invalid","test")';
  c.startedAt = '2026-12-14T01:00:00Z'; c.activityAt = c.startedAt;
  const { book } = await generated(state); const sheet = book.getWorksheet('Conversaciones');
  assert.equal(value(sheet, 2, 'ID conversación'), c.id); assert.equal(value(sheet, 2, 'ID externo Atom'), c.sourceId);
  assert.equal(value(sheet, 2, 'Cliente'), c.client.name); assert.equal(value(sheet, 2, 'Flags críticos'), null);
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
  assert.equal(ids(book).length, state.conversations.length); assert.equal(calls.length, 1);
  await assert.rejects(generated(state, {}, { store: { readExportConversations: async () => {
    const changed = structuredClone(state); changed.conversations[0].messages[0].text += ' Changed.'; return changed;
  } } }), { code: 'EXPORT_SOURCE_CHANGED' });
});
test('more than one batch is exported and worksheet rollover never drops rows', async () => {
  const state = createState(false), template = createState(true).conversations.find(c => !c.evaluationId);
  state.conversations = Array.from({ length: 405 }, (_, i) => ({ ...structuredClone(template), id: `batch-${i}` }));
  const calls = []; const store = { readExportConversations: async batch => { calls.push(batch.length); return { ...state, conversations: state.conversations.filter(c => batch.includes(c.id)) }; } };
  assert.equal((await generated(state, {}, { store })).result.conversations, 405); assert.deepEqual(calls, [200, 200, 5]);
  const folder = await mkdtemp(path.join(tmpdir(), 'pulso-rollover-')), file = path.join(folder, 'rows.xlsx');
  try {
    const rows = Array.from({ length: 5 }, (_, i) => ({ ...template, id: `r${i}`, evaluated: false, p1: 0, p2: 0, variables: [], displayDate: template.date }));
    await writeConversationWorkbook({ stream: createWriteStream(file), conversations: rows, metadata: { ...config, generatedAt: '2026-12-14T20:00:00Z', query: {}, filters: {}, flagTypes: [] }, maxRows: 3 });
    const book = new ExcelJS.Workbook(); await book.xlsx.readFile(file); assert.deepEqual(ids(book), rows.map(c => c.id));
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
    assert.deepEqual(ids(book), filteredConversations(state, listQuerySchema.parse({ country: 'HN' })).map(c => c.id));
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
