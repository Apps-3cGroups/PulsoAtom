import { recoverOne, idleForRecovery, runRecovery } from '../src/clef-recovery.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { AtomHistoryStore } from '../src/store.js';
import { BUSINESS_HOURS_POLICY_VERSION } from '../src/business-hours-policy.js';
import { createState } from '../src/data/seed.js';
import { ModelRegistry } from '../src/model-registry.js';
import { AppError } from '../src/errors.js';
import { automationConfiguration, saveAutomationConfiguration, runtimeConfiguration, fingerprint, countryCanRun } from '../src/automation-configuration.js';
import { runAutomationTick, startAutomationWorker, automationClock, cancelAutomationJob, refreshAutomationJob } from '../src/automation-scheduler.js';
import { startEvaluationBatch, resumeEvaluationBatch } from '../src/evaluation-service.js';
import { operationalEvaluation } from '../src/operational-evaluation.js';
import { selectAutomationCandidates, zonedDayBounds } from '../src/automation-source.js';
import { previousDate, activityOnDate } from '../src/daily-activity.js';
import { automationMonitor } from '../src/automation-routes.js';

const modelIds = ['clef-local', 'gemma-local'];
const gate = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(handler, provider = 'demo') {
  let state = createState(false);
  state.catalog = state.catalog.filter(v => v.active && v.type === 'Flag' && v.method === 'IA').slice(0, 2);
  state.catalogVersions = state.catalogVersions.filter(v => state.catalog.some(c => c.id === v.itemId));
  const date = new Date();
  const activityDate = previousDate(automationClock(date, 'America/Tegucigalpa').date);
  const countries = [{ code: 'HN', name: 'Honduras' }, { code: 'PA', name: 'Panamá' }, { code: 'CR', name: 'Costa Rica' }];
  state.countries = countries;
  state.conversations = countries.flatMap(country => Array.from({ length: 4 }, (_, i) => ({ id: `${country.code}-${i}`, country: country.code, date: activityDate,
    completed: i % 2 === 0, lastActivityAt: `${activityDate}T12:00:00Z`, sourceUpdatedAt: `${activityDate}T12:00:00Z`,
    messages: [{ id: `${country.code}-${i}-msg`, actor: 'cliente', text: 'Consulta sintética de prueba.', timestamp: `${activityDate}T12:00:00Z` }] })));
  const calls = [];
  const evaluator = (id, runtime) => ({ configured: true, withRuntime: runtime => evaluator(id, runtime), instructionsText: runtime?.promptText,
    async evaluate(conversation, variables) {
      const call = { id, conversationId: conversation.id, prompt: runtime?.promptText, itemPrompts: runtime?.itemPrompts, text: conversation.messages[0].text, variableIds: variables.map(v => v.id) }; calls.push(call);
      const response = handler && await handler(call, state);
      if (response) return response;
      return { model: registry.profiles.find(p => p.id === id).model, results: variables.map(v => ({ variableId: v.id, type: v.type, method: v.method, status: 'evaluado', value: 1, reason: 'Evidencia sintética.', evidence: [{ messageId: conversation.messages[0].id, quote: conversation.messages[0].text }] })) };
    } });
  const registry = new ModelRegistry(modelIds.map(id => ({ id, label: id, model: id, provider, enabled: true, evaluator: evaluator(id) })));
  state.settings.automation = { ...automationConfiguration(state.settings, countries, registry), enabled: true, time: '00:00', executionOrder: 'parallel',
    countries: countries.map(c => ({ ...c, enabled: c.code !== 'CR', paused: false, dailyLimit: c.code === 'HN' ? 2 : 1 })) };
  state.settings.dailyEnabled = true;
  let queue = Promise.resolve();
  const store = {
    async read() { await queue; return structuredClone(state); },
    async readWithConversations({ conversationIds } = {}) { const s = await this.read(); if (conversationIds) s.conversations = s.conversations.filter(c => conversationIds.includes(c.id)); return s; },
    async readCountryCatalog() { return countries; },
    async readAutomationSource({ date, timezone }) { const s = await this.read(); return { countries, conversations: s.conversations.filter(c => activityOnDate(c, date, timezone)), loads: countries.map(c => ({ country: c.code, loadedAt: new Date().toISOString() })) }; },
    async transaction(fn) { const run = queue.then(async () => { const draft = structuredClone(state); const result = await fn(draft); state = draft; return structuredClone(result); }); queue = run.catch(() => {}); return run; },
  };
  const tick = async (offset = 0) => { const execution = await runAutomationTick(store, registry, new Date(date.getTime() + offset)); if (execution) await execution.completion; return execution; };
  return { store, registry, calls, date, activityDate, countries, tick };
}

test('daily country quotas reserve unique conversations, share model membership, and leave all source data visible', async () => {
  const f = fixture(); await f.tick();
  const state = await f.store.read();
  assert.equal(state.conversations.length, 12);
  assert.equal(state.dailyAssignments.length, 3);
  assert.equal(state.dailyAssignments.filter(a => a.country === 'HN').length, 2);
  assert.equal(state.dailyAssignments.filter(a => a.country === 'PA').length, 1);
  assert.equal(state.evaluations.length, 6);
  for (const a of state.dailyAssignments) assert.equal(f.calls.filter(c => c.conversationId === a.conversationId).length, 2);
  await f.tick(61000); assert.equal(f.calls.length, 6);
  const report = automationMonitor(await f.store.read(), f.activityDate);
  assert.equal(report.countries.find(c => c.code === 'HN').outsideSample, 2);
  assert.equal(report.countries.find(c => c.code === 'CR').selected, 0);
});

async function queuedSingleConversation(f) {
  await f.store.transaction(s => { s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; }); });
  const state = await f.store.read(), configuration = state.settings.automation;
  return (await startEvaluationBatch(f.store, f.registry, { conversationIds: ['HN-0'], max: 1, pendingOnly: false,
    modelIds, executionOrder: 'conversation-first', runtimeConfiguration: runtimeConfiguration(configuration),
    automation: { activityDate: f.activityDate, runDate: automationClock(f.date, configuration.timezone).date,
      configurationVersion: state.settings.version, configuration: structuredClone(configuration) } })).job;
}

test('automatic admission uses scoped source and queue operations for explicit selections', async () => {
  const f = fixture(), observed = [];
  const { catalog, settings, metadata, conversations } = await f.store.read();
  f.store.readWithConversations = () => { throw new Error('Unexpected historical read'); };
  f.store.readAutomationBatchSource = async ids => {
    observed.push(ids);
    return { catalog, settings, metadata, evaluations: [], conversations: conversations.filter(c => ids.includes(c.id)) };
  };
  f.store.automationQueueTransaction = (fn, options) => {
    observed.push(options);
    return f.store.transaction(fn);
  };
  const job = await queuedSingleConversation(f);
  assert.deepEqual(observed, [['HN-0'], { revisionOf: undefined }]);
  assert.equal(job.status, 'queued');
  const state = await f.store.read();
  assert.equal(state.dailyAssignments[0].jobId, job.id);
  assert.deepEqual(state.tasks.map(task => task.profile.id), modelIds);
});

test('a future activation blocks detection and queued workers until the exact persisted instant', async () => {
  const f = fixture();
  const job = await queuedSingleConversation(f);
  const startsAt = new Date(f.date.getTime() + 60000).toISOString();
  await f.store.transaction(s => { s.settings.automation.startsAt = startsAt; });
  const source = f.store.readAutomationSource; let detections = 0;
  f.store.readAutomationSource = async options => { detections++; return source.call(f.store, options); };
  assert.equal(await f.tick(59999), null);
  assert.equal(await startAutomationWorker(f.store, f.registry, job.id, new Date(f.date.getTime() + 59999)), null);
  assert.equal(detections, 0); assert.equal(f.calls.length, 0);
  await f.tick(60000);
  const state = await f.store.read();
  assert.equal(detections, 1); assert.equal(f.calls.length, 2);
  assert.equal(state.jobs.find(j => j.id === job.id).status, 'completed');
  assert.equal(state.settings.automation.startsAt, startsAt);
  assert.equal(state.dailyAssignments.length, 1);
});

test('00:01 Honduras starts at 06:01 UTC, and a later global pause still applies', () => {
  const settings = { automation: { enabled: true, paused: false, startsAt: '2026-11-19T06:01:00.000Z',
    countries: [{ code: 'HN', enabled: true, paused: false }] } };
  assert.equal(countryCanRun(settings, 'HN', new Date('2026-11-19T06:00:59.999Z')), false);
  assert.equal(countryCanRun(settings, 'HN', new Date('2026-11-19T06:01:00.000Z')), true);
  settings.automation.paused = true;
  assert.equal(countryCanRun(settings, 'HN', new Date('2026-11-19T06:02:00.000Z')), false);
});

test('scheduling an active worker lets its request finish and prevents the next request', async () => {
  const hold = gate(), started = gate();
  const f = fixture(async () => { started.resolve(); await hold.promise; });
  await f.store.transaction(s => { s.settings.automation.executionOrder = 'model-first'; });
  const execution = await runAutomationTick(f.store, f.registry, f.date);
  await started.promise;
  await f.store.transaction(s => { s.settings.automation.startsAt = new Date(f.date.getTime() + 3600000).toISOString(); });
  hold.resolve(); await execution.completion;
  const state = await f.store.read();
  assert.equal(f.calls.length, 1); assert.equal(state.evaluations.length, 1);
  assert.equal(state.jobs[0].status, 'paused');
  assert.equal(state.tasks.filter(t => t.status === 'completed').length, 1);
});

test('cancelled historical work cannot run or resume and preserves completed evidence', async () => {
  const hold = gate(), started = gate();
  const f = fixture(async () => { started.resolve(); await hold.promise; });
  const job = await queuedSingleConversation(f);
  const execution = await startAutomationWorker(f.store, f.registry, job.id, f.date);
  await started.promise;
  await assert.rejects(f.store.transaction(s => cancelAutomationJob(s, s.jobs.find(j => j.id === job.id), { reason: 'Solicitud del administrador', author: 'admin' })), { code: 'EVALUATION_RUNNING' });
  await f.store.transaction(s => { s.settings.automation.paused = true; });
  hold.resolve(); await execution.completion;
  const before = await f.store.read();
  assert.equal(before.evaluations.length, 1);
  await f.store.transaction(s => {
    const j = s.jobs.find(j => j.id === job.id);
    cancelAutomationJob(s, j, { reason: 'No ejecutar pendientes anteriores', author: 'admin' }, f.date);
    s.settings.automation.paused = false;
    // Saving configuration or discovering a changed source cannot revive it.
    refreshAutomationJob(s, j);
    s.conversations[0].sourceUpdatedAt = f.date.toISOString();
    j.sourceRecheckIds = ['HN-0'];
  });
  await f.tick();
  await assert.rejects(resumeEvaluationBatch(f.store, f.registry, job.id), { code: 'AUTOMATION_CANCELLED' });
  assert.equal(await startAutomationWorker(f.store, f.registry, job.id, new Date(f.date.getTime() + 86400000)), null);
  const state = await f.store.read();
  assert.equal(f.calls.length, 1);
  assert.deepEqual(state.evaluations, before.evaluations);
  assert.deepEqual(state.attempts, before.attempts);
  assert.equal(state.jobs.find(j => j.id === job.id).status, 'cancelled');
  assert.equal(state.jobs.find(j => j.id === job.id).completed, 1);
  assert.equal(state.tasks.filter(t => t.status === 'deferred').length, 1);
  assert.equal(automationMonitor(state, f.activityDate).jobs[0].cancellationReason, 'No ejecutar pendientes anteriores');
});

test('cancelling an already complete run leaves its history unchanged', async () => {
  const f = fixture(); await f.tick();
  const before = await f.store.read();
  await f.store.transaction(s => cancelAutomationJob(s, s.jobs[0], { reason: 'Cancelación de pendientes', author: 'admin' }));
  assert.deepEqual(await f.store.read(), before);
});

test('the next day selects only the new activity day and never reopens cancelled backlog', async () => {
  const f = fixture(), job = await queuedSingleConversation(f);
  const today = automationClock(f.date, 'America/Tegucigalpa').date;
  const tomorrow = new Date(f.date.getTime() + 86400000);
  await f.store.transaction(s => {
    cancelAutomationJob(s, s.jobs.find(j => j.id === job.id), { reason: 'Omitir días anteriores', author: 'admin' });
    s.settings.automation.startsAt = tomorrow.toISOString();
    s.conversations.push({ ...s.conversations[0], id: 'HN-today', date: today, lastActivityAt: `${today}T12:00:00Z`, sourceUpdatedAt: `${today}T12:00:00Z` });
  });
  await f.tick(86400000 - 1); assert.equal(f.calls.length, 0);
  await f.tick(86400000);
  assert.deepEqual(f.calls.map(c => c.conversationId), ['HN-today', 'HN-today']);
  const state = await f.store.read();
  assert.equal(state.jobs.find(j => j.id === job.id).status, 'cancelled');
  assert.equal(state.dailyAssignments.filter(a => a.activityDate === today).length, 1);
});

test('late imports fill only remaining slots and lowering quota never releases existing assignments', async () => {
  const f = fixture();
  await f.store.transaction(s => { s.conversations = s.conversations.filter(c => c.id.endsWith('-0')); });
  await f.tick();
  await f.store.transaction(s => { const first = s.conversations[0]; s.conversations.push({ ...first, id: 'HN-late' }); });
  await f.tick(61000);
  assert.equal((await f.store.read()).dailyAssignments.length, 3);
  await f.store.transaction(s => { s.settings.automation.countries[0].dailyLimit = 1; s.settings.version++; });
  await f.tick(122000);
  assert.equal((await f.store.read()).dailyAssignments.filter(a => a.country === 'HN').length, 2);
  assert.equal(f.calls.length, 6);
});

test('two concurrent detections cannot double reserve quota or launch two workers', async () => {
  const f = fixture();
  const results = await Promise.all([runAutomationTick(f.store, f.registry, f.date), runAutomationTick(f.store, f.registry, f.date)]);
  await Promise.all(results.filter(Boolean).map(r => r.completion));
  assert.equal((await f.store.read()).dailyAssignments.length, 3);
  assert.equal(f.calls.length, 6);
});

test('parallel mode overlaps both models, with one in-flight request per model', async () => {
  const hold = gate(), started = gate(); let active = 0, peak = 0;
  const f = fixture(async () => { active++; peak = Math.max(peak, active); if (active === 2) started.resolve(); await hold.promise; active--; });
  const execution = await runAutomationTick(f.store, f.registry, f.date);
  await started.promise; assert.equal(peak, 2); hold.resolve(); await execution.completion;
  assert.equal(f.calls.length, 6);
});

test('completed counters are visible during a block without releasing the worker lease', async () => {
  const hold = gate(), started = gate(); let count = 0;
  const f = fixture(async () => { if (++count === 2) { started.resolve(); await hold.promise; } });
  await f.store.transaction(s => { s.settings.automation.executionOrder = 'model-first'; });
  const execution = await runAutomationTick(f.store, f.registry, f.date);
  await started.promise;
  const state = await f.store.read();
  assert.equal(state.jobs[0].completed, 1);
  assert.equal(state.jobs[0].status, 'running');
  assert.equal(state.jobs[0].workerToken, execution.job.workerToken);
  hold.resolve(); await execution.completion;
});

test('a transient database read failure retries the same selection and preserves completed model results', async () => {
  const f = fixture();
  const read = f.store.readWithConversations.bind(f.store); let fail = true;
  f.store.readWithConversations = async options => {
    if (fail && options?.conversationIds?.length === 1) { fail = false; throw Object.assign(new Error('sensitive query'), { code: 'ER_LOCK_WAIT_TIMEOUT' }); }
    return read(options);
  };
  await f.tick();
  const before = await f.store.read();
  const task = before.tasks.find(t => t.status === 'retry_wait');
  assert.ok(task);
  assert.equal(task.error.code, 'DATABASE_TRANSIENT');
  assert.equal(task.error.databaseCode, 'ER_LOCK_WAIT_TIMEOUT');
  const completedIds = before.evaluations.map(e => e.id);
  await f.tick(31000);
  const after = await f.store.read();
  assert.equal(after.tasks.find(t => t.id === task.id).status, 'completed');
  assert.equal(after.jobs[0].status, 'completed');
  assert.ok(completedIds.every(id => after.evaluations.some(e => e.id === id)));
  assert.equal(after.dailyAssignments.length, before.dailyAssignments.length);
  assert.equal(f.calls.length, 6);
});

test('automatic format retries request only missing flags and retain valid model answers', async () => {
  let first = true;
  const f = fixture(call => {
    if (call.id === 'gemma-local' && first) {
      first = false;
      return { model: call.id, results: [{ variableId: call.variableIds[0], type: 'Flag', method: 'IA', status: 'evaluado', value: 0, evidence: [] }] };
    }
  });
  await f.store.transaction(s => { s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; }); });
  await f.tick();
  const before = await f.store.read();
  const task = before.tasks.find(t => t.profile.id === 'gemma-local');
  assert.equal(task.status, 'retry_wait');
  assert.equal(task.error.code, 'INVALID_AI_RESULT');
  const retained = task.profileStates['gemma-local'].results[0];
  await f.tick(31000);
  const after = await f.store.read();
  assert.equal(after.jobs[0].status, 'completed');
  const calls = f.calls.filter(c => c.id === 'gemma-local');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].variableIds.length, 1);
  assert.ok(!calls[1].variableIds.includes(retained.variableId));
  const current = after.tasks.find(t => t.id === task.id);
  assert.deepEqual(after.evaluations.find(e => e.id === current.evaluationId).results.find(r => r.variableId === retained.variableId), retained);
});

test('model-first barrier spans technical blocks and conversation-first preserves each model order', async () => {
  for (const mode of ['model-first', 'conversation-first']) {
    const f = fixture();
    await f.store.transaction(s => { s.settings.automation.executionOrder = mode; s.settings.automation.blockSize = 1; s.settings.automation.modelOrder = [...modelIds].reverse(); });
    for (let i = 0; i < 7; i++) await f.tick(i * 1000);
    if (mode === 'model-first') assert.deepEqual(f.calls.map(c => c.id), [...Array(3).fill('gemma-local'), ...Array(3).fill('clef-local')]);
    else for (let i = 0; i < 6; i += 2) { assert.equal(f.calls[i].id, 'gemma-local'); assert.equal(f.calls[i + 1].id, 'clef-local'); assert.equal(f.calls[i].conversationId, f.calls[i + 1].conversationId); }
  }
});

test('bounded durable retries retain successes and recover selected work after a date change', async () => {
  const f = fixture(async call => { if (call.id === 'gemma-local') throw new AppError(502, 'No disponible', 'AI_UNAVAILABLE'); });
  await f.tick();
  assert.equal(f.calls.filter(c => c.id === 'clef-local').length, 3);
  await f.tick(31000); await f.tick(152000); await f.tick(86400000);
  const s = await f.store.read();
  assert.equal(s.tasks.filter(t => t.status === 'failed').length, 3);
  assert.equal(f.calls.filter(c => c.id === 'clef-local').length, 3);
  assert.equal(s.dailyAssignments.length, 3);
  assert.equal(automationMonitor(s, f.activityDate).countries.find(c => c.code === 'HN').available, 4);
  const original = s.dailyAssignments.filter(a => a.activityDate === f.activityDate);
  assert.equal(original.length, 3);
  for (const a of original) {
    const job = s.jobs.find(j => j.id === a.jobId);
    assert.equal(s.tasks.find(t => t.jobId === job.id && t.conversationId === a.conversationId && t.profile.id === 'gemma-local').automaticAttempts, 3);
  }
});

test('country pause keeps pending work and resumes without repeating a successful model', async () => {
  const f = fixture(async call => { if (call.id === 'clef-local') await f.store.transaction(s => { s.settings.automation.countries.find(c => c.code === call.conversationId.slice(0, 2)).paused = true; }); });
  await f.store.transaction(s => { s.settings.automation.executionOrder = 'conversation-first'; });
  await f.tick();
  const first = f.calls.length;
  assert.ok(first > 0); assert.equal(f.calls.some(c => c.id === 'gemma-local'), false);
  await f.tick(1000); assert.equal(f.calls.length, first);
  await f.store.transaction(s => { for (const c of s.settings.automation.countries) c.paused = false; });
  await f.tick(2000);
  assert.ok(f.calls.some(c => c.id === 'gemma-local'));
});

test('queued prompts and catalog remain frozen after configuration edits; different model prompts retain consensus', async () => {
  const f = fixture();
  await f.store.transaction(s => { s.settings.automation.prompts.mode = 'per-model'; s.settings.automation.prompts.byModel = { 'clef-local': 'Prompt Clef original', 'gemma-local': 'Prompt Gemma original' }; });
  const state = await f.store.read(), configuration = state.settings.automation;
  const { job } = await startEvaluationBatch(f.store, f.registry, { conversationIds: ['HN-0'], max: 1, pendingOnly: false, includeOpen: true,
    modelIds, executionOrder: 'parallel', runtimeConfiguration: runtimeConfiguration(configuration),
    automation: { activityDate: f.activityDate, configurationVersion: state.settings.version, configuration } });
  await f.store.transaction(s => { const next = structuredClone(configuration); next.prompts.byModel['clef-local'] = 'Prompt nuevo'; saveAutomationConfiguration(s, { expectedVersion: s.settings.version, automation: next }, { id: 'admin', name: 'Admin' }, f.countries, f.registry); });
  const execution = await startAutomationWorker(f.store, f.registry, job.id, f.date); await execution.completion;
  assert.deepEqual(f.calls.map(c => c.prompt).sort(), ['Prompt Clef original', 'Prompt Gemma original']);
  const saved = await f.store.read();
  assert.equal(new Set(saved.evaluations.map(e => e.modelPromptHash)).size, 2);
  const anchor = saved.evaluations.find(e => e.id === saved.operationalRefs[0].evaluationId);
  const result = operationalEvaluation(saved, anchor);
  assert.ok(result.dual); assert.ok(result.results.some(r => r.comparison?.agreement === 'agree-positive'));
  saved.evaluations.find(e => e.profileId === 'gemma-local').modelPromptHash = 'otra-version';
  const incompatible = operationalEvaluation(saved, anchor);
  assert.ok(!incompatible.results.some(r => r.comparison?.agreement === 'agree-positive'));
});

test('changed source prepares both models on a new revision without consuming another daily slot', async () => {
  let changed = false;
  const f = fixture(async call => { if (!changed) { changed = true; await f.store.transaction(s => { s.conversations.find(c => c.id === call.conversationId).messages[0].text = 'Contenido actualizado.'; }); } });
  await f.store.transaction(s => { s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; }); });
  await f.tick(); await f.tick(1000);
  const state = await f.store.read();
  assert.equal(state.dailyAssignments.length, 1);
  assert.equal(state.dailyAssignments[0].jobIds.length, 2);
  const currentId = state.dailyAssignments[0].jobId;
  assert.equal(state.tasks.filter(t => t.jobId === currentId && t.status === 'completed').length, 2);
});

test('manual evaluations are independent of disabled countries and exhausted daily quota', async () => {
  const f = fixture(); await f.tick();
  const { completion } = await startEvaluationBatch(f.store, f.registry, { modelIds, conversationIds: ['CR-0'], max: 1, pendingOnly: false });
  await completion;
  assert.equal((await f.store.read()).dailyAssignments.length, 3);
  assert.equal(f.calls.filter(c => c.conversationId === 'CR-0').length, 2);
});

test('sampling is reproducible regardless of import order and timezone bounds handle daylight saving', () => {
  const config = { countries: [{ code: 'HN', enabled: true, paused: false, dailyLimit: 3 }], selection: 'random', includeOpen: true };
  const rows = Array.from({ length: 10 }, (_, i) => ({ id: String(i), country: 'HN' }));
  assert.deepEqual(selectAutomationCandidates(rows, [], config, '2026-11-15'), selectAutomationCandidates([...rows].reverse(), [], config, '2026-11-15'));
  const hn = zonedDayBounds('2026-11-15', 'America/Tegucigalpa');
  assert.equal(hn.start.toISOString(), '2026-11-15T06:00:00.000Z');
  const dst = zonedDayBounds('2026-03-08', 'America/New_York');
  assert.equal(dst.end - dst.start, 23 * 3600000);
});

test('version conflicts are atomic and invalid country limits are rejected', async () => {
  const f = fixture();
  const state = await f.store.read();
  await assert.rejects(f.store.transaction(s => saveAutomationConfiguration(s, { expectedVersion: 999, automation: s.settings.automation }, { id: 'x', name: 'X' }, f.countries)), { code: 'VERSION_CONFLICT' });
  await assert.rejects(f.store.transaction(s => { const next = structuredClone(s.settings.automation); next.countries[0].dailyLimit = 0; saveAutomationConfiguration(s, { expectedVersion: s.settings.version, automation: next }, { name: 'X' }, f.countries); }));
  assert.deepEqual((await f.store.read()).settings, state.settings);
});

test('per-item prompts resolve independently, survive JSON key reordering and stay frozen during retries', async () => {
  let fail = true;
  const f = fixture(call => { if (call.id === 'gemma-local' && fail) throw new AppError(502, 'Reintentar', 'AI_UNAVAILABLE'); });
  await f.store.transaction(s => {
    const [first, second] = s.catalog;
    s.settings.automation.prompts.byItem = {
      [first.id]: { mode: 'per-model', shared: '', byModel: { 'clef-local': 'Criterio Clef original', 'gemma-local': 'Criterio Gemma original' } },
      [second.id]: { mode: 'shared', shared: 'Criterio compartido original', byModel: { 'clef-local': '', 'gemma-local': '' } },
    };
  });
  const before = await f.store.read(), [first, second] = before.catalog;
  await f.tick();
  await f.store.transaction(s => {
    const next = structuredClone(s.settings.automation);
    next.prompts.byItem[first.id].byModel['gemma-local'] = 'Nueva instrucción';
    saveAutomationConfiguration(s, { expectedVersion: s.settings.version, automation: next }, { id: 'admin', name: 'Admin' }, f.countries);
  });
  fail = false; await f.tick(31000);
  assert.ok(f.calls.filter(c => c.id === 'gemma-local').every(c => c.itemPrompts[first.id] === 'Criterio Gemma original'));
  assert.ok(f.calls.every(c => c.itemPrompts[second.id] === 'Criterio compartido original'));
  const saved = await f.store.read();
  assert.equal(saved.evaluations.length, 6);
  assert.ok(saved.jobs.every(j => j.promptSnapshot.profiles['gemma-local'].itemPrompts[first.id] === 'Criterio Gemma original'));
  assert.equal(fingerprint({ a: { z: 1, x: 2 }, b: 3 }), fingerprint({ b: 3, a: { x: 2, z: 1 } }));
  const next = structuredClone(saved.settings.automation);
  next.prompts.byItem.unknown_item = { mode: 'shared', shared: 'Incorrecto' };
  await assert.rejects(f.store.transaction(s => saveAutomationConfiguration(s, { expectedVersion: s.settings.version, automation: next }, { name: 'Admin' }, f.countries)), { code: 'INVALID_PROMPT_ITEM' });
});

test('expired worker leases fence late responses and recovery retains a single saved result', async () => {
  const hold = gate(), started = gate(); let first = true;
  const f = fixture(async () => { if (first) { first = false; started.resolve(); await hold.promise; } });
  await f.store.transaction(s => { s.settings.automation.executionOrder = 'conversation-first'; });
  const old = await runAutomationTick(f.store, f.registry, f.date);
  await started.promise;
  await f.store.transaction(s => { s.jobs[0].updatedAt = new Date(Date.now() - 11 * 60000).toISOString(); });
  const replacement = await runAutomationTick(f.store, f.registry, f.date);
  await replacement.completion;
  hold.resolve(); await assert.rejects(old.completion, { code: 'WORKER_REPLACED' });
  const state = await f.store.read();
  assert.equal(state.evaluations.length, 6);
  assert.equal(new Set(state.evaluations.map(e => e.taskId)).size, 6);
  assert.equal(state.dailyAssignments.length, 3);
});

test('missing catalog snapshots leave an actionable failure instead of stranding a running job', async () => {
  const f = fixture();
  const s = await f.store.read(), configuration = s.settings.automation;
  const { job } = await startEvaluationBatch(f.store, f.registry, { conversationIds: ['HN-0'], max: 1, pendingOnly: false,
    modelIds, runtimeConfiguration: runtimeConfiguration(configuration), automation: { activityDate: f.activityDate, configurationVersion: s.settings.version, configuration } });
  await f.store.transaction(state => { state.catalogVersions = []; });
  const worker = await startAutomationWorker(f.store, f.registry, job.id, f.date);
  await assert.rejects(worker.completion, { code: 'MISSING_CATALOG_VERSION' });
  const after = await f.store.read();
  assert.equal(after.jobs[0].status, 'failed');
  assert.equal(after.tasks.every(t => t.error.code === 'MISSING_CATALOG_VERSION'), true);
  assert.equal(f.calls.length, 0);
});

test('a later document revision refreshes a completed selection without spending quota twice', async () => {
  const f = fixture(); await f.tick();
  const initial = await f.store.read(), assignment = initial.dailyAssignments[0];
  await f.store.transaction(s => {
    const c = s.conversations.find(c => c.id === assignment.conversationId);
    c.messages[0].text = 'Nueva información del cliente.'; c.sourceUpdatedAt = new Date().toISOString();
  });
  await f.tick(61000);
  const after = await f.store.read();
  assert.equal(after.dailyAssignments.length, 3);
  const current = after.dailyAssignments.find(a => a.id === assignment.id);
  assert.equal(current.jobIds.length, 2);
  assert.equal(after.evaluations.filter(e => e.jobId === current.jobId).length, 2);
});

test('sequential modes exhaust the first model attempts before allowing the second model', async () => {
  for (const mode of ['model-first', 'conversation-first']) {
    const f = fixture(call => { if (call.id === 'clef-local') throw new AppError(502, 'Modelo caído', 'AI_UNAVAILABLE'); });
    await f.store.transaction(s => { s.settings.automation.executionOrder = mode; });
    await f.tick(); await f.tick(1000); await f.tick(31000);
    assert.equal(f.calls.some(c => c.id === 'gemma-local'), false);
    await f.tick(152000); await f.tick(153000);
    assert.equal(f.calls.filter(c => c.id === 'gemma-local').length, 3);
    assert.equal((await f.store.read()).settings.automationRuntime.alerts.filter(a => a.type === 'retries_exhausted').length, 3);
  }
});

test('transition adopts selected legacy daily failures while retaining their successful model', async () => {
  let unavailable = true;
  const f = fixture(call => { if (call.id === 'gemma-local' && unavailable) throw new AppError(502, 'No disponible', 'AI_UNAVAILABLE'); });
  const config = (await f.store.read()).settings.automation;
  config.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; });
  await f.store.transaction(s => { delete s.settings.automation; });
  const initial = await startEvaluationBatch(f.store, f.registry, { conversationIds: ['HN-0'], modelIds, max: 1, pendingOnly: false });
  await initial.completion;
  await f.store.transaction(s => {
    const j = s.jobs.find(j => j.id === initial.job.id);
    j.dailyActivity = { date: f.activityDate, timezone: 'America/Tegucigalpa' }; j.conversationCountries = { 'HN-0': 'HN' };
    s.settings.automation = config;
  });
  unavailable = false; await f.tick();
  const state = await f.store.read();
  assert.equal(state.dailyAssignments.length, 1);
  assert.equal(state.jobs.length, 1);
  assert.equal(state.jobs[0].automation.legacy, true);
  assert.equal(state.jobs[0].status, 'completed');
  assert.equal(f.calls.filter(c => c.id === 'clef-local').length, 1);
});

test('explicit resume after changing a model connection creates a compatible pair without a new quota', async () => {
  let fail = true;
  const f = fixture(call => { if (call.id === 'gemma-local' && fail) throw new AppError(409, 'Configuración inválida', 'AI_CONFIGURATION'); });
  await f.store.transaction(s => { s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; }); });
  await f.tick();
  const before = await f.store.read(), jobId = before.dailyAssignments[0].jobId;
  // Simulate an administrative connection edit after the previous task stopped.
  f.registry.profiles.find(p => p.id === 'gemma-local').model = 'gemma-local-v2';
  fail = false;
  await resumeEvaluationBatch(f.store, f.registry, jobId);
  await f.tick(1000);
  const after = await f.store.read();
  assert.equal(after.dailyAssignments.length, 1);
  assert.equal(after.dailyAssignments[0].jobIds.length, 2);
  assert.equal(after.tasks.filter(t => t.jobId === after.dailyAssignments[0].jobId && t.status === 'completed').length, 2);
});

test('empty availability avoids empty jobs and deduplicates distinct no-load and no-eligible alerts', async () => {
  const f = fixture();
  await f.store.transaction(s => { s.conversations = []; s.settings.automation.missingLoadMinutes = 1; });
  f.store.readAutomationSource = async () => ({ countries: f.countries, conversations: [], loads: [{ country: 'HN' }] });
  await f.tick(2 * 60000); await f.tick(3 * 60000);
  const s = await f.store.read();
  assert.equal(s.jobs.length, 0);
  assert.equal(s.settings.automationRuntime.alerts.filter(a => a.type === 'no_eligible').length, 1);
  assert.equal(s.settings.automationRuntime.alerts.filter(a => a.type === 'missing_load').length, 1);
});

for (const [exhausted, blocks] of [[false, false], [true, false], [false, true]]) {
  test(`automatic retry dispatches checks with the saved Gemma answer (blocks=${blocks}, ${exhausted ? 'explicit resume' : 'scheduled'})`, async () => {
    const product = 'asistente_confundio_producto';
    let first = true;
    const f = fixture(call => {
      const missing = first && call.id === 'clef-local';
      if (missing) first = false;
      const validationErrors = missing ? [{ variableId: product, rules: ['unexpected_fields'] }] : [];
      return { model: call.id, validationErrors, results: call.variableIds.filter(id => !missing || id !== product).map(variableId =>
        variableId === product
          ? { variableId, type: 'Flag', method: 'IA + código', status: 'no_evaluado', value: null, evidence: [] }
          : { variableId, type: 'Flag', method: 'IA', status: 'evaluado', value: 1, evidence: [{ messageId: 'answer', quote: 'Está agotado.' }] }) };
    }, 'gateway');
    await f.store.transaction(s => {
      const seed = createState(false);
      if (blocks) s.settings.automation.executionOrder = 'block-first';
      if (exhausted) s.settings.automation.retries = 0;
      const ids = [product, 'asistente_dio_info_incorrecta', 'sustituto_aplicable', 'faltante_agotado', 'asistente_no_registro_faltante_agotado'];
      s.catalog = seed.catalog.filter(v => ids.includes(v.id)).map(v => ({ ...v, active: true }));
      s.catalogVersions = seed.catalogVersions.filter(v => ids.includes(v.itemId)).map(v => ({ ...v, active: true }));
      for (const c of s.conversations) {
        c.sourceDocumentId = '123';
        c.messages.push({ id: 'answer', actor: 'humano', text: 'Está agotado.', timestamp: c.lastActivityAt });
      }
      s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; });
    });
    const wakes = [], sync = [];
    const atom = new AtomHistoryStore({
      evaluationWorker: () => blocks ? scopedWorker(f) : ({ read: f.store.read, transaction: f.store.transaction }),
      fapShortagePilot: {}, priceVerifications: {}, substitutionVerifications: {}, productConfusionVerifications: {},
    }, { read: options => f.store.readWithConversations(options) });
    for (const kind of ['Fap', 'Price', 'Substitution', 'ProductConfusion']) {
      atom[`automatic${kind}Worker`] = { wake: () => wakes.push(kind) };
    }
    atom.customerSync = { enqueue: id => sync.push(id) };
    f.store.evaluationWorker = id => atom.evaluationWorker(id);
    await f.tick();
    const before = await f.store.read();
    assert.equal(before.tasks.find(t => t.profile.id === 'clef-local').status, exhausted ? 'partial' : 'retry_wait');
    const gemma = before.evaluations.find(e => e.profileId === 'gemma-local');
    if (blocks) assert.equal(gemma, undefined); else assert.ok(gemma);
    assert.deepEqual(wakes, []);
    sync.length = 0;
    if (exhausted) {
      assert.equal(before.jobs[0].status, 'partial');
      await resumeEvaluationBatch(f.store, f.registry, before.jobs[0].id);
    }
    await f.tick(31000);
    const after = await f.store.read();
    assert.equal(after.jobs[0].status, 'completed');
    assert.deepEqual(f.calls.at(blocks ? -2 : -1).variableIds, [product]);
    assert.equal(f.calls.length, 3);
    assert.equal(after.dailyAssignments.length, 1);
    assert.ok(after.evaluations.some(e => e.id === before.evaluations.find(row => row.partial).id && e.partial));
    if (blocks) {
      const clef = after.tasks.find(t => t.profile.id === 'clef-local');
      assert.deepEqual(after.evaluations.find(e => e.id === clef.evaluationId).attemptIds,
        after.attempts.filter(a => a.taskId === clef.id).map(a => a.id));
    } else assert.deepEqual(after.evaluations.filter(e => e.profileId === 'gemma-local'), [gemma]);
    assert.deepEqual(wakes.sort(), ['Fap', 'Price', 'ProductConfusion', 'Substitution']);
    assert.deepEqual(sync, blocks ? after.tasks.map(t => t.conversationId) : [gemma.conversationId]);
    assert.equal(after.priceAutomaticChecks[0].businessHoursPolicyVersion, BUSINESS_HOURS_POLICY_VERSION);
    for (const key of ['price', 'productConfusion', 'substitution', 'fap']) {
      const checks = after[`${key}AutomaticChecks`];
      assert.equal(checks.length, 1);
      assert.deepEqual(checks[0].evaluationIds.slice().sort(), after.tasks.map(t => t.evaluationId).sort());
    }
  });
}

const idleTime = new Date('2026-12-23T18:00:00Z');
const clefProduct = 'asistente_confundio_producto';
async function recoveryFixture() {
  const f = fixture(call => {
    const missing = call.id === 'clef-local' && f.calls.length < 3;
    return { model: call.id, results: call.variableIds.filter(id => !missing || id !== clefProduct).map(variableId =>
      ({ variableId, type: 'Flag', method: variableId === clefProduct ? 'IA + código' : 'IA', status: 'no_evaluado', value: null, evidence: [] })) };
  }, 'gateway');
  await f.store.transaction(s => {
    const seed = createState(false);
    s.settings.automation.retries = 0;
    s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; });
    s.catalog.push({ ...seed.catalog.find(v => v.id === clefProduct), active: true });
    s.catalogVersions.push(...seed.catalogVersions.filter(v => v.itemId === clefProduct));
  });
  await f.tick();
  const row = await f.store.transaction(s => {
    const day = '2026-12-14';
    s.jobs[0].automation.activityDate = day;
    s.dailyAssignments[0].activityDate = day;
    Object.assign(s.settings.automationRuntime, { activityDate: '2026-12-22', availability: { HN: 0 }, lastSuccessfulDetectionAt: idleTime.toISOString() });
    const t = s.tasks.find(t => t.profile.id === 'clef-local'), g = s.tasks.find(t => t.profile.id === 'gemma-local');
    assert.equal(t.status, 'partial');
    assert.equal(g.status, 'completed');
    return { tid: t.id, gid: g.id, country: 'HN', cid: t.conversationId, job: t.jobId, oldId: t.evaluationId, gemmaId: g.evaluationId,
      sourceHash: t.context.sourceHash, sourceVersion: s.dailyAssignments[0].sourceVersion, day, profileHash: t.profile.configurationHash, round: t.round };
  });
  f.store.reader = { ingestionBusy: async () => false, read: options => f.store.readWithConversations(options) };
  f.store.readAutomationState = f.store.read;
  f.store.evaluationWorker = () => f.store;
  return { ...f, row, run: () => recoverOne(f.store, f.registry, row, refreshAutomationJob, () => idleTime) };
}

test('el retroactivo de servidor guarda únicamente el producto pendiente y conserva Gemma y el historial', async () => {
  const f = await recoveryFixture();
  const before = await f.store.read();
  await f.run();
  const after = await f.store.read();
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.at(-1).id, 'clef-local');
  assert.deepEqual(f.calls.at(-1).variableIds, [clefProduct]);
  assert.deepEqual(after.evaluations.slice(0, 2), before.evaluations);
  assert.deepEqual(after.tasks.find(t => t.id === f.row.gid), before.tasks.find(t => t.id === f.row.gid));
  assert.deepEqual(after.dailyAssignments, before.dailyAssignments);
  assert.equal(after.jobs[0].status, 'completed');
  assert.equal(after.clefRecoveryDone, f.row.tid);
  await assert.rejects(f.run(), /not_current/);
  assert.equal(f.calls.length, 3);
});

for (const [label, change] of [
  ['carga activa', f => { f.store.reader.ingestionBusy = async () => true; }],
  ['Gemma reemplazado', f => { f.row.gemmaId = 'otro'; }],
  ['otra ejecución diaria', f => f.store.transaction(s => { s.jobs.push({ status: 'queued' }); })],
  ['mensajes distintos', f => f.store.transaction(s => { s.conversations.forEach(c => { c.messages[0].text += ' cambio'; }); })],
  ['actividad posterior', f => f.store.transaction(s => s.dailyAssignments.push({ ...s.dailyAssignments[0], activityDate: '2026-12-22' }))],
]) test('el retroactivo se abstiene ante ' + label, async () => {
  const f = await recoveryFixture();
  await change(f);
  const before = await f.store.read();
  await assert.rejects(f.run());
  assert.equal(f.calls.length, 2);
  assert.deepEqual(await f.store.read(), before);
});

test('el retroactivo deja pasar reintentos, cupos sin reservar, detecciones vencidas y carga nocturna', async () => {
  const f = await recoveryFixture();
  const state = await f.store.read();
  assert.equal(idleForRecovery(state, idleTime), true);
  assert.equal(idleForRecovery(state, new Date(+idleTime+200000)), false);
  state.tasks[0].status = 'retry_wait';
  assert.equal(idleForRecovery(state, idleTime), false);
  state.tasks[0].status = 'partial';
  state.settings.automationRuntime.availability.HN = 1;
  assert.equal(idleForRecovery(state, idleTime), false);
  state.settings.automationRuntime.availability.HN = 0;
  const night = new Date('2026-12-23T23:45:00Z');
  state.settings.automationRuntime.lastSuccessfulDetectionAt = night.toISOString();
  assert.equal(idleForRecovery(state, night), false);
});

function enableS3(t) {
  const original = process.env.ATOM_S3_DAILY_FROM;
  process.env.ATOM_S3_DAILY_FROM = '2026-12-29';
  t.after(() => {
    if (original == null) delete process.env.ATOM_S3_DAILY_FROM;
    else process.env.ATOM_S3_DAILY_FROM = original;
  });
}

test('S3 da prioridad a la cola diaria, cruza medianoche y exige otra entrega después de las 06:40', async t => {
  const f = await recoveryFixture();
  enableS3(t);
  const state = await f.store.read();
  const runtime = state.settings.automationRuntime;
  const idle = date => idleForRecovery(state, new Date(date + '-06:00'));
  Object.assign(runtime, { activityDate: '2026-12-30', loads: [{ country: 'HN', empty: true }],
    lastSuccessfulDetectionAt: '2026-12-31T18:01:00-06:00' });
  assert.equal(idle('2026-12-31T18:02:00'), true);
  assert.equal(idle('2027-01-01T00:01:00'), false);
  runtime.lastSuccessfulDetectionAt = '2026-12-31T23:59:25-06:00';
  assert.equal(idle('2026-12-31T23:59:59'), true);
  assert.equal(idle('2027-01-01T00:00:00'), true);
  state.jobs.push({ id: 'daily', automation: {}, status: 'retry_wait' });
  assert.equal(idle('2027-01-01T01:03:00'), false);
  state.jobs.pop();
  assert.equal(idle('2027-01-01T01:03:05'), true);
  runtime.loads = [];
  assert.equal(idle('2027-01-01T05:30:00'), false);
  runtime.loads.push({ country: 'HN', empty: true });
  assert.equal(idle('2027-01-01T06:39:58'), true);
  assert.equal(idle('2027-01-01T06:40:00'), false);
  assert.equal(idle('2027-01-01T07:03:00'), false);
  runtime.activityDate = '2026-12-31';
  runtime.lastSuccessfulDetectionAt = '2027-01-01T07:02:00-06:00';
  assert.equal(idle('2027-01-01T07:02:59'), false);
  assert.equal(idle('2027-01-01T07:03:00'), false);
  runtime.lastSuccessfulDetectionAt = '2027-01-01T07:03:00-06:00';
  assert.equal(idle('2027-01-01T07:03:01'), true);
  runtime.alerts = [{id:'source-unavailable'}];
  assert.equal(idle('2027-01-01T07:03:02'), false);
});

test('el retroactivo abandona el intento si aparece trabajo diario antes de publicar', async () => {
  const f = await recoveryFixture();
  const before = await f.store.read();
  f.store.reader.read = async options => {
    await f.store.transaction(s => s.jobs.push({ id: 'daily', status: 'queued' }));
    return f.store.readWithConversations(options);
  };
  await assert.rejects(f.run());
  const after = await f.store.read();
  assert.equal(f.calls.length, 3);
  for (const key of ['tasks', 'attempts', 'evaluations', 'operationalRefs']) assert.deepEqual(after[key], before[key]);
  assert.equal(after.clefRecoveryDone, undefined);
});

test('el retroactivo revierte la publicación si el producto continúa incompleto', async () => {
  const f = await recoveryFixture();
  const before = await f.store.read();
  f.calls.length = 0;
  await assert.rejects(f.run(), /incomplete/);
  assert.deepEqual(await f.store.read(), before);
});

async function outageFixture(failing = modelIds) {
  const f = fixture(call => {
    if (f.calls.length <= 2 && failing.includes(call.id)) throw new AppError(503, 'Gateway HTTP 500', 'AI_TRANSIENT');
  }, 'gateway');
  await f.store.transaction(s => {
    const seed = createState(false);
    const code = seed.catalog.find(v => v.active && v.method === 'Código');
    s.catalog.push(code);
    s.catalogVersions.push(...seed.catalogVersions.filter(v => v.itemId === code.id));
    s.settings.automation.retries = 0;
    s.settings.automation.countries.forEach(c => { c.enabled = c.code === 'HN'; c.dailyLimit = 1; });
  });
  await f.tick();
  const now = new Date('2026-12-28T19:00:00Z');
  const rows = await f.store.transaction(s => {
    const day = '2026-12-24';
    s.jobs[0].automation.activityDate = s.dailyAssignments[0].activityDate = day;
    Object.assign(s.settings.automationRuntime, { activityDate: '2026-12-27', availability: { HN: 0 }, lastSuccessfulDetectionAt: now.toISOString() });
    return s.tasks.filter(t => failing.includes(t.profile.id)).map(t => {
      assert.equal(t.status, 'partial');
      return { incident: 'gateway-20261228', model: t.profile.id, tid: t.id, country: 'HN', day, job: t.jobId,
        cid: t.conversationId, peerId: s.tasks.find(v => v.id !== t.id).id, error: t.error.code,
        oldId: t.evaluationId, sourceVersion: s.dailyAssignments[0].sourceVersion, sourceHash: t.context.sourceHash,
        profileHash: t.profile.configurationHash, round: t.round };
    });
  });
  f.store.reader = { ingestionBusy: async () => false, read: options => f.store.readWithConversations(options) };
  f.store.readAutomationState = f.store.read;
  f.store.evaluationWorker = () => f.store;
  return { ...f, rows, recover: row => recoverOne(f.store, f.registry, row, refreshAutomationJob, () => now) };
}

test('S3 retoma la tarea de madrugada al finalizar la cola y conserva el otro modelo', async t => {
  const f = await outageFixture(['clef-local']);
  enableS3(t);
  const now = new Date('2026-12-30T00:38:00-06:00');
  await f.store.transaction(s => {
    Object.assign(s.settings.automationRuntime, {
      activityDate: '2026-12-28', loads: [{ country: 'HN', empty: true }],
      lastSuccessfulDetectionAt: '2026-12-29T23:59:35-06:00',
    });
    s.jobs.push({ id: 'diario', status: 'running' });
  });
  const before = await f.store.read();
  const run = () => recoverOne(f.store, f.registry, f.rows[0], refreshAutomationJob, () => now);
  await assert.rejects(run());
  assert.equal(f.calls.length, 2);
  await f.store.transaction(s => s.jobs.pop());
  await run();
  const done = await f.store.read();
  assert.equal(done.clefRecoveryDone, f.rows[0].tid);
  assert.deepEqual(done.evaluations.slice(0, 2), before.evaluations);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.at(-1).id, 'clef-local');
});

test('Gateway recupera ambos resultados en turnos distintos y conserva sus parciales originales', async () => {
  const f = await outageFixture();
  const initial = await f.store.read();
  await f.recover(f.rows[0]);
  const first = await f.store.read();
  assert.equal(first.jobs[0].status, 'partial');
  assert.equal(first.clefRecoveryState, 'gateway_wait');
  assert.deepEqual(first.tasks[1], initial.tasks[1]);
  await assert.rejects(f.recover(f.rows[0]), /not_current/);
  await f.recover(f.rows[1]);
  const done = await f.store.read();
  assert.equal(done.jobs[0].status, 'completed');
  assert.deepEqual(done.evaluations.slice(0, 2), initial.evaluations);
  assert.deepEqual(done.dailyAssignments, initial.dailyAssignments);
  assert.deepEqual(done.tasks[0], first.tasks[0]);
  assert.equal(f.calls.length, 4);
  assert.equal(done.tasks.every(t => t.status === 'completed'), true);
});

for (const id of modelIds) test('Gateway conserva el modelo completo cuando solo falló ' + id, async () => {
  const f = await outageFixture([id]);
  const before = await f.store.read();
  await f.recover(f.rows[0]);
  const after = await f.store.read();
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.at(-1).id, id);
  assert.deepEqual(after.tasks.find(t => t.profile.id !== id), before.tasks.find(t => t.profile.id !== id));
  assert.equal(after.jobs[0].status, 'completed');
});

test('Gateway no consume cupo diario ni llama al modelo para selecciones fuera del alcance', async () => {
  const f = await outageFixture();
  const row = f.rows[0];
  for (const change of [{ incident: 'otro' }, { model: 'otro' }, { peerId: row.tid }, { oldId: 'otro' }, { error: 'otro' }]) {
    await assert.rejects(f.recover({ ...row, ...change }), /not_current/);
  }
  await f.store.transaction(s => s.jobs.push({ id: 'diario', status: 'retry_wait' }));
  await assert.rejects(f.recover(row));
  assert.equal(f.calls.length, 2);
});

for (const reason of ['carga', 'corte']) test('Gateway posterga sin agotar intentos por ' + reason, async t => {
  const f = await outageFixture();
  enableS3(t);
  let clock = new Date('2026-12-30T06:39:55-06:00');
  await f.store.transaction(s => Object.assign(s.settings.automationRuntime, {
    activityDate: '2026-12-28', loads: [{ country: 'HN', empty: true }],
    lastSuccessfulDetectionAt: '2026-12-29T23:59:35-06:00',
  }));
  const before = await f.store.read();
  const [row] = f.rows;
  const writes = [];
  let released = false;
  f.store.base = { pool: { getConnection: async () => ({
    query: async sql => {
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('RELEASE_LOCK')) return [[]];
      assert.match(sql, /gateway_wait/);
      return [[{ task_id: row.tid, selection: JSON.stringify(row), attempts: 2, state: 'gateway_wait' }]];
    },
    execute: async (sql, args) => { writes.push(args); },
    release: () => { released = true; },
  }) } };
  f.store.reader.ingestionBusy = async () => reason === 'carga';
  f.store.reader.read = options => {
    clock = new Date('2026-12-30T06:40:00-06:00');
    return f.store.readWithConversations(options);
  };
  await runRecovery(f.store, f.registry, refreshAutomationJob, () => clock);
  assert.deepEqual(await f.store.read(), before);
  assert.equal(released, true);
  assert.deepEqual(writes, [['gateway_wait', 'deferred', 0, 0, row.tid, 'gateway_wait']]);
  assert.equal(f.calls.length, reason === 'carga' ? 2 : 3);
});

test('S3 espera el depósito y evalúa la muestra una sola vez con ambos modelos. El país vacío queda sin alerta', async t => {
  enableS3(t);
  const f = fixture();
  let polls = 0;
  f.store.readAutomationSource = async ({date}) => {
    polls++;
    assert.equal(date, '2026-12-28');
    return { countries: f.countries, loads: [{country:'HN'}, {country:'PA',empty:true}],
      conversations: (await f.store.read()).conversations.filter(c=>c.country==='HN') };
  };
  const tick = async time => {
    const run = await runAutomationTick(f.store, f.registry, new Date('2026-12-29T'+time+':00-06:00'));
    await run?.completion;
  };
  await tick('01:00');
  assert.equal(polls,0);
  await tick('07:03');
  await tick('07:05');
  const state = await f.store.read();
  assert.equal(state.dailyAssignments.length,2);
  assert.equal(f.calls.length,4);
  for(const row of state.dailyAssignments) assert.deepEqual(f.calls.filter(c=>c.conversationId===row.conversationId).map(c=>c.id).sort(),modelIds);
  assert.ok(!state.settings.automationRuntime.alerts?.some(a=>a.country==='PA'));
});

test('block-first runs one request at a time per shared host and finishes each pair of phases before advancing', async () => {
  let active = 0, peak = 0;
  const f = fixture(async () => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
  });
  await f.store.transaction(s => {
    const automation = { ...s.settings.automation, executionOrder: 'block-first', blockSize: 2,
      concurrency: { 'clef-local': 3, 'gemma-local': 3 } };
    saveAutomationConfiguration(s, { expectedVersion: s.settings.version || 1, automation }, { id: 'test', name: 'Test' });
  });
  await f.tick();
  const [c, g] = modelIds;
  assert.deepEqual(f.calls.map(t => t.id), [c, c, g, g]);
  assert.deepEqual(f.calls.slice(0, 2).map(t => t.conversationId), f.calls.slice(2).map(t => t.conversationId));
  await f.tick(61000);
  assert.equal(peak, 1);
  assert.deepEqual(f.calls.map(t => t.id), [c, c, g, g, c, g]);
  assert.equal((await f.store.read()).jobs[0].status, 'completed');
});

test('block-first respects a pause mid-block and only fills missing tasks on resume', async () => {
  const f = fixture(async () => {
    if (f.calls.length === 1) await f.store.transaction(s => { s.settings.automation.paused = true; });
  });
  await f.store.transaction(s => Object.assign(s.settings.automation, { executionOrder: 'block-first', blockSize: 2 }));
  await f.tick();
  assert.equal(f.calls.length, 1);
  await f.store.transaction(s => { s.settings.automation.paused = false; });
  await f.tick(2000);
  await f.tick(4000);
  const [c, g] = modelIds;
  assert.deepEqual(f.calls.map(t => t.id), [c, c, g, g, c, g]);
  assert.equal(new Set(f.calls.map(t => t.id + t.conversationId)).size, 6);
});

test('block-first skips a blocked second phase while the first model awaits a retry', async () => {
  const f = fixture(async () => { if (f.calls.length === 1) throw new AppError(502, 'Pendiente', 'AI_UNAVAILABLE'); });
  await f.store.transaction(s => Object.assign(s.settings.automation, { executionOrder: 'block-first', blockSize: 1 }));
  await f.tick();
  await f.tick(2000);
  const [c, g] = modelIds;
  assert.deepEqual(f.calls.map(t => t.id), [c, c, g]);
  assert.notEqual(f.calls[0].conversationId, f.calls[2].conversationId);
  await f.tick(61000);
  await f.tick(62000);
  assert.equal((await f.store.read()).jobs[0].status, 'completed');
  assert.equal(f.calls.length, 7);
});

test('daily scoped blocks preserve both responses, attempts and evidence', async () => {
  const mode = 'block-first', concurrency = 1, expected = 1;
  const active = new Map(), peak = new Map();
  let simultaneous = 0, max = 0;
  const f = fixture(async ({id}) => {
    active.set(id, (active.get(id) || 0) + 1);
    peak.set(id, Math.max(peak.get(id) || 0, active.get(id)));
    max = Math.max(max, ++simultaneous);
    await new Promise(resolve => setTimeout(resolve, id === 'clef-local' ? 18 : 10));
    simultaneous--;
    active.set(id, active.get(id) - 1);
  }, 'gateway');
  await f.store.transaction(s => {
    s.settings.automation.executionOrder = mode;
    s.settings.automation.concurrency = Object.fromEntries(modelIds.map(id => [id, concurrency]));
  });
  const worker = scopedWorker(f);
  const atom = new AtomHistoryStore({ evaluationWorker: () => worker }, { read: options => f.store.readWithConversations(options) });
  f.store.evaluationWorker = id => atom.evaluationWorker(id);
  await f.tick();
  const state = await f.store.read();
  assert.equal(max, expected);
  assert.deepEqual(modelIds.map(id => peak.get(id)), [concurrency, concurrency]);
  assert.equal(state.jobs[0].status, 'completed');
  assert.equal(state.jobs[0].completed, 6);
  assert.equal(state.operationalRefs.length, 3);
  assert.equal(state.attempts.length, 6);
  for (const e of state.evaluations) assert.deepEqual(e.attemptIds, state.attempts.filter(a => a.taskId === e.taskId).map(a => a.id));
  assert.equal(new Set(state.attempts.map(a => a.taskId)).size, 6);
  for (const ref of state.operationalRefs) {
    const result = operationalEvaluation(state, state.evaluations.find(e => e.id === ref.evaluationId));
    assert.equal(result.conversationId, ref.id);
    assert.equal(result.results.length, 2);
    for (const flag of result.results) {
      assert.equal(flag.comparison.agreement, 'agree-positive');
      for (const cell of flag.comparison.cells) assert.equal(cell.result.evidence[0].messageId, ref.id + '-msg');
    }
  }
});

function scopedWorker(f) {
  // Mirror the SQL boundary. Only the selected conversation is writable.
  return {
    read: f.store.read, transaction: f.store.transaction, blockTransaction: f.store.transaction,
    readBlockContext: async () => {
      const { settings, catalogVersions, attempts } = await f.store.read();
      return { settings, catalogVersions, attempts: attempts.map(({id, taskId}) => ({id, taskId})) };
    },
    forTask: (task, phase, attemptIds) => ({
      transaction: fn => f.store.transaction(async state => {
        const publish = phase === 'publish';
        const pair = t => t.conversationId === task.conversationId;
        const scoped = { ...state, tasks: state.tasks.filter(pair),
          taskProgress: state.tasks.filter(t => !pair(t)).map(({jobId, conversationId, profile, status, error}) =>
            ({ jobId, conversationId, profile, status, error })),
          attempts: state.attempts.filter(t => attemptIds.includes(t.id)),
          evaluations: publish ? state.evaluations.filter(pair) : [],
          operationalRefs: publish ? state.operationalRefs.filter(r => r.id === task.conversationId) : [] };
        const result = await fn(scoped);
        for (const key of ['priceAutomaticChecks','fapAutomaticChecks','substitutionAutomaticChecks','productConfusionAutomaticChecks']) {
        if (scoped[key]) state[key] = scoped[key];
      }
      for (const key of ['evaluations', 'attempts', 'operationalRefs']) {
          for (const row of scoped[key]) if (!state[key].includes(row)) state[key].push(row);
        }
        return result;
      }),
    }),
  };
}
