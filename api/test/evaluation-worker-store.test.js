import test from 'node:test';
import assert from 'node:assert/strict';
import { MysqlStore, AtomHistoryStore } from '../src/store.js';
import { databaseError } from '../src/errors.js';

function fixture() {
  const records = {
    evaluation_jobs: [{ id: 'job', conversationIds: ['conversation'], status: 'running' }, { id: 'newer', conversationIds: ['conversation'] }],
    evaluation_tasks: [{ id: 'task', jobId: 'job', status: 'running', context: { promptHash: 'frozen' }, profileStates: { clef: { results: [{ value: 1 }] } } }, { id: 'other-task', jobId: 'other', status: 'completed' }],
    evaluation_attempts: [{ id: 'attempt', jobId: 'job', status: 'running' }, { id: 'other-attempt', jobId: 'other' }],
    evaluations: [{ id: 'result', jobId: 'job' }, { id: 'anchor', jobId: 'older' }, { id: 'unrelated', jobId: 'other' }],
    operational_refs: [{ id: 'conversation', evaluationId: 'anchor' }, { id: 'unrelated', evaluationId: 'unrelated' }],
  };
  const statements = [], events = [];
  const connection = {
    async beginTransaction() { events.push('begin'); }, async commit() { events.push('commit'); },
    async rollback() { events.push('rollback'); }, release() { events.push('release'); },
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('app_lock')) { events.push('lock'); return [[]]; }
      const table = /FROM (\w+)/.exec(sql)?.[1];
      assert.ok(!['evaluations', 'evaluation_tasks', 'evaluation_attempts', 'evaluation_exposures'].includes(table), 'No full-history worker reads');
      return [(records[table] || []).map(payload => ({ payload: structuredClone(payload) }))];
    },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT')) {
        const table = /FROM (\w+)/.exec(sql)[1];
        if (sql.includes('AS policy')) return [[{ policy: { automation: { enabled: true } } }]];
        if (sql.includes('AS cid')) return [records.evaluation_tasks.filter(r => r.jobId === params[1]).map(r => ({
          cid: r.conversationId, payload: r.conversationId === params[0] ? structuredClone(r)
            : { jobId: r.jobId, conversationId: r.conversationId, status: r.status, profile: r.profile, error: r.error },
        }))];
        if (sql.includes('JSON_CONTAINS')) return [records.evaluation_jobs.filter(j => j.createdAt > params[0] && j.conversationIds.includes(params[1])).map(payload => ({payload}))];
        if (sql.includes('conversation_key = ?')) return [records.evaluations.filter(r => r.conversationId === params[0]).map(payload => ({payload}))];
        if (sql.includes('AS taskId')) return [records.evaluation_attempts.filter(a => a.jobId === params[0]).map(({id, taskId}) => ({id, taskId}))];
        if (sql.includes('WHERE job_key = ?')) return [records.evaluation_tasks.filter(t => t.jobId === params[0]).map(payload => ({payload}))];
        const rows = (records[table] || []).filter(row => sql.includes('$.jobId') ? params.includes(row.jobId) : params.includes(row.id));
        if (sql.includes("'$.status'")) return [rows.filter(row => row.status === 'running').map(payload => ({ payload: structuredClone(payload) }))];
        return [rows.map(payload => ({ payload: structuredClone(payload) }))];
      }
      if (sql.startsWith('INSERT INTO evaluation_jobs ')) { records.evaluation_jobs[0] = JSON.parse(params[1]); return [[]]; }
      assert.match(sql, /^INSERT INTO evaluation_tasks /);
      records.evaluation_tasks[0] = JSON.parse(params[1]);
      return [[]];
    },
  };
  const store = Object.create(MysqlStore.prototype);
  store.pool = { getConnection: async () => connection };
  return { store, records, statements, events };
}

test('worker reads preserve frozen task data and newer anchors without loading unrelated history', async () => {
  const f = fixture();
  const worker = f.store.evaluationWorker('job');
  const state = await worker.read();
  assert.deepEqual(state.tasks.map(t => t.id), ['task']);
  assert.equal(state.tasks[0].context.promptHash, 'frozen');
  assert.equal(state.tasks[0].profileStates.clef.results[0].value, 1);
  assert.deepEqual(state.evaluations.map(e => e.id), ['result', 'anchor']);
  assert.deepEqual(state.jobs.map(j => j.id), ['job', 'newer'], 'Supersession checks retain newer jobs');
  assert.deepEqual(state.attempts.map(a => a.id), ['attempt']);
  const before = structuredClone(f.records);
  await worker.transaction(s => { s.tasks[0].status = 'completed'; });
  assert.deepEqual(f.records.evaluation_tasks[1], before.evaluation_tasks[1]);
  assert.deepEqual(f.records.evaluations, before.evaluations);
  assert.deepEqual(f.events.slice(-4), ['begin', 'lock', 'commit', 'release']);
  assert.equal(f.statements.filter(s => s.sql.startsWith('INSERT')).length, 1);
});

test('Atom worker hydrates only requested conversations and reuses the scoped store', async () => {
  const f = fixture(); let requested;
  f.store.read = () => { throw new Error('Unexpected full read'); };
  const store = new AtomHistoryStore(f.store, { async read(options) { requested = options; return { conversations: [{ id: 'conversation', messages: [] }], countries: [] }; } });
  const state = await store.evaluationWorker('job').readWithConversations({ fresh: true, conversationIds: ['conversation'] });
  assert.deepEqual(requested, { fresh: true, conversationIds: ['conversation'] });
  assert.equal(state.conversations[0].evaluationId, 'anchor');
  assert.equal(state.tasks.length, 1);
});

test('automatic recovery and revision preserve unrelated history', async () => {
  const f = fixture();
  f.records.evaluation_jobs.push({ id: 'revision', status: 'completed' });
  f.records.evaluation_tasks.push({ id: 'revision-task', jobId: 'revision', status: 'completed' });
  f.records.evaluation_attempts.push({ id: 'finished-attempt', jobId: 'job', status: 'completed' });
  const before = structuredClone(f.records);
  await f.store.automationQueueTransaction(state => {
    assert.deepEqual(state.tasks.map(t => t.id), ['task', 'revision-task']);
    assert.deepEqual(state.attempts.map(a => a.id), ['attempt']);
    assert.deepEqual(state.evaluations, []);
    state.tasks[0].status = 'interrupted';
  }, { revisionOf: 'revision' });
  assert.deepEqual(f.records.evaluation_tasks.slice(1), before.evaluation_tasks.slice(1));
  assert.deepEqual(f.records.evaluation_attempts, before.evaluation_attempts);
  assert.deepEqual(f.records.evaluations, before.evaluations);
  assert.deepEqual(f.events, ['begin', 'lock', 'commit', 'release']);
});

test('catalog initialization reads only its own tables and settings', async () => {
  const f = fixture();
  await f.store.catalogTransaction(state => {
    assert.deepEqual(state.evaluations, []);
    assert.deepEqual(state.jobs, []);
  });
  assert.deepEqual(f.statements.map(({ sql }) => sql.match(/FROM (\w+)/)?.[1]), [
    'app_lock', 'catalog_items', 'catalog_versions', 'catalog_audit', 'portal_settings',
  ]);
});

test('transient database failures expose a safe retry code without SQL or credentials', () => {
  for (const code of ['ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', 'ETIMEDOUT', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST']) {
    const error = databaseError(Object.assign(new Error('secret SQL password'), { code, sql: 'sensitive' }));
    assert.equal(error.code, 'DATABASE_TRANSIENT');
    assert.equal(error.details.databaseCode, code);
    assert.doesNotMatch(JSON.stringify(error) + error.message, /secret|password|sensitive/);
  }
  const error = new Error('Programming error');
  assert.equal(databaseError(error), error);
});

test('daily task reads only its pair, preserves other conversations and keeps newer jobs', async () => {
  const f = fixture(), r = f.records;
  r.evaluation_jobs[0].createdAt = '2026-12-28';
  r.evaluation_jobs[1].createdAt = '2026-12-29';
  r.evaluation_tasks[0].conversationId = 'conversation';
  r.evaluation_tasks.push({ id: 'peer', conversationId: 'conversation', jobId: 'job', status: 'completed' },
    { id: 'another', conversationId: 'different', jobId: 'job', status: 'pending', profileStates: { retained: true } });
  r.evaluations[0].conversationId = r.evaluations[1].conversationId = 'conversation';
  r.evaluation_attempts[0].taskId = 'task';
  const atom = new AtomHistoryStore(f.store, { read: async options => ({ options }) });
  const worker = atom.evaluationWorker('job');
  const task = r.evaluation_tasks[0];
  const attempt = worker.forTask(task, 'attempt', ['attempt']);
  assert.deepEqual((await attempt.readWithConversations()).options, { fresh: true, conversationIds: ['conversation'] });
  assert.equal(f.statements.length, 0);
  const other = structuredClone(r.evaluation_tasks.at(-1));
  await worker.forTask(task, 'claim', []).transaction(s => {
    assert.equal(s.runPolicy.automation.enabled, true);
    assert.deepEqual(s.attempts, []);
  });
  await attempt.transaction(s => {
    assert.deepEqual(s.tasks.map(t => t.id), ['task', 'peer']);
    assert.deepEqual(s.attempts.map(t => t.id), ['attempt']);
    assert.equal(s.taskProgress[0].status, 'pending');
    assert.equal(s.taskProgress[0].profileStates, undefined);
    assert.equal(s.evaluations.length, 0);
    s.tasks[0].status = 'completed';
  });
  assert.ok(f.statements.some(s => s.sql.includes('FROM evaluation_attempts WHERE id IN (?)')));
  assert.deepEqual(r.evaluation_tasks.at(-1), other);
  await worker.forTask(task, 'publish', ['attempt']).transaction(s => {
    assert.deepEqual(s.evaluations.map(e => e.id), ['result', 'anchor']);
    assert.deepEqual(s.jobs.map(j => j.id), ['job', 'newer']);
    assert.deepEqual(s.operationalRefs.map(r => r.id), ['conversation']);
    assert.equal(s.tasks[0].status, 'completed');
  });
  assert.equal(f.statements.filter(s => s.sql.startsWith('INSERT')).length, 1);
  assert.equal(atom.evaluationWorker('job', {cid:'conversation'}).forTask, undefined);
});

test('heartbeat only refreshes the current owner without fetching answers', async () => {
  const f = fixture();
  f.records.evaluation_jobs[0].workerToken = 'owner';
  const worker = f.store.evaluationWorker('job');
  await worker.heartbeat('old', 'stale');
  assert.equal(f.records.evaluation_jobs[0].updatedAt, undefined);
  await worker.heartbeat('owner', 'recent');
  assert.equal(f.records.evaluation_jobs[0].updatedAt, 'recent');
  assert.ok(f.statements.every(s => /app_lock|evaluation_jobs/.test(s.sql)));
});

test('block admission and release skip answers, and only attempt keys are read outside the write lock', async () => {
  const f = fixture();
  f.records.evaluation_attempts[0].taskId = 'task';
  const worker = f.store.evaluationWorker('job');
  await worker.blockTransaction(state => {
    assert.deepEqual(state.tasks.map(t => t.id), ['task']);
    assert.equal(state.jobs[0].status, 'running');
  });
  assert.ok(f.statements.every(s => !/FROM (evaluations|evaluation_attempts|operational_refs)\b/.test(s.sql)));
  const context = await worker.readBlockContext();
  assert.deepEqual(context.attempts, [{id: 'attempt', taskId: 'task'}]);
  assert.equal(context.evaluations.length, 0);
  assert.equal(context.tasks.length, 0);
});

test('missing or unrelated attempts abort publication and roll back without any writes', async () => {
  const f = fixture();
  const task = f.records.evaluation_tasks[0];
  for (const id of ['absent', 'other-attempt']) {
    await assert.rejects(f.store.evaluationWorker('job').forTask(task, 'publish', [id])
      .transaction(() => assert.fail('must not publish')), /Unexpected evaluation attempt history/);
    assert.deepEqual(f.events.slice(-2), ['rollback', 'release']);
  }
  assert.ok(!f.statements.some(s => s.sql.startsWith('INSERT')));
});
