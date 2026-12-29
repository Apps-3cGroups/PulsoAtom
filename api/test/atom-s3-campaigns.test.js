import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { campaignDocuments } from '../src/atom-s3-campaigns.js';
import { deferUnstartedCampaigns } from '../src/automation-scheduler.js';
import { selectAutomationCandidates } from '../src/automation-source.js';
import { assignmentId, automationSourceVersion, reserveDailyAssignments } from '../src/automation-configuration.js';

const body = 'como parte de nuestro programa ahorro puntos, texto de prueba.';
const templates = new Set([createHash('sha256').update(body).digest('hex')]);
const sent = { direction: 'SALIENTE', sender: 'ATOM', actor: 'BOT', kind: 'text', source: 'atom-s3',
  content: 'Buen día Ana le contactamos de parte de Farmavalue. ' + body };
const human = { ...sent, sender: 'USER', actor: 'ASESOR', author: 'Laura', content: 'Buenos días Ana le saluda Laura ' + body };
const exclude = (...rows) => campaignDocuments(rows.map((r, i) => ({ doc: 1, total: rows.length, line: i + 1, ...r })), templates).has('1');

test('Reconoce solo campañas completas y conocidas, incluso enviadas por un asesor', () => {
  assert.ok(exclude(sent));
  assert.ok(exclude(human, human));
  assert.ok(!exclude({ ...human, author: 'otra persona' }));
  assert.ok(!exclude({ ...sent, total: 2 }));
  assert.ok(!exclude({ ...sent, line: 2 }));
  assert.ok(!campaignDocuments([{ ...sent, total: 1, line: 1, doc: 1 }]).size);
  for (const diff of [{ content: sent.content + ' ¿Me confirma su pedido?' }, { source: 'rpa' }, { kind: 'file' },
    { direction: 'ENTRANTE' }, { actor: 'CLIENTE' }, { sender: 'CLIENT' }, { content: null }, { sender: 'API' }]) {
    assert.ok(!exclude(sent, { ...sent, ...diff }));
    assert.ok(!exclude({ ...sent, ...diff }, sent));
  }
});

test('Solo libera cupos sin iniciar, conserva ambos registros y permite un documento nuevo', () => {
  const day = '2026-12-28';
  const automation = { activityDate: day, configurationVersion: 1 };
  const config = { enabled: true, countries: [{ code: 'CR', enabled: true, dailyLimit: 3 }], includeOpen: true };
  const chats = ['1', '2', '3'].map(id => ({ id, country: 'CR', date: day, sourceDocumentId: id, sourceDocumentHash: id }));
  const job = { id: 'job', automation, status: 'paused', conversationIds: chats.map(c => c.id),
    conversationCountries: { 1: 'CR', 2: 'CR', 3: 'CR' }, modelProfiles: [{ id: 'a' }, { id: 'b' }] };
  const state = { settings: { version: 1, automation: config }, jobs: [job], dailyAssignments: chats.map(c => ({
    conversationId: c.id, id: assignmentId(day, 'CR', c.id), jobId: job.id, jobIds: [job.id],
    country: 'CR', activityDate: day, sourceVersion: automationSourceVersion(c) })),
    tasks: chats.flatMap(c => job.modelProfiles.map(profile => ({ conversationId: c.id, id: c.id + profile.id,
      jobId: job.id, profile, status: 'pending', round: 1 }))) };
  state.tasks[2].status = 'completed';
  state.tasks[2].evaluationId = 'saved';
  state.tasks[4].automaticAttempts = 1;
  assert.throws(() => deferUnstartedCampaigns(state, job.id, chats), /mantenimiento/);
  state.settings.evaluationMaintenance = 'maintenance';
  assert.equal(deferUnstartedCampaigns(state, job.id, chats), 1);
  assert.equal(deferUnstartedCampaigns(state, job.id, chats), 0);
  assert.deepEqual(state.tasks.map(t => t.status), ['deferred', 'deferred', 'completed', 'pending', 'pending', 'pending']);
  assert.equal(state.tasks[2].evaluationId, 'saved');
  assert.equal(job.total, 4);
  assert.equal(job.caseCount, 2);
  const next = { ...chats[0], sourceDocumentId: 'new' };
  assert.deepEqual(selectAutomationCandidates([next, chats[1]], state.dailyAssignments, config, day), [next]);
  state.settings.evaluationMaintenance = null;
  reserveDailyAssignments(state, [next], { id: 'new', automation });
  assert.equal(state.dailyAssignments[0].jobId, 'new');
  assert.equal(state.dailyAssignments[0].exclusionHistory.length, 1);
});
