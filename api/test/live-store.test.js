import test from 'node:test';
import assert from 'node:assert/strict';
import { MysqlStore, AtomHistoryStore } from '../src/store.js';

function fixture() {
  const records = {
    evaluation_jobs: [{ id: 'live-job', status: 'running', live: { conversationId: 'live', leaseToken: 'lease' } },
      { id: 'night-job', status: 'completed', conversationIds: ['atom'] }],
    evaluation_tasks: [{ id: 'live-task', jobId: 'live-job', conversationId: 'live', status: 'running' },
      { id: 'night-task', jobId: 'night-job', conversationId: 'atom', status: 'completed' }],
    evaluation_attempts: [{ id: 'attempt', jobId: 'live-job' }, { id: 'night-attempt', jobId: 'night-job' }],
    evaluations: [{ id: 'result', jobId: 'live-job', conversationId: 'live' }, { id: 'night-result', jobId: 'night-job', conversationId: 'atom' }],
    operational_refs: [{ id: 'live', evaluationId: 'result' }, { id: 'atom', evaluationId: 'night-result' }],
    live_queue: [{ id: 'live', status: 'running', leaseToken: 'lease', leaseUntil: 1 }, { id: 'other', status: 'idle' }],
    live_conversations: [{ id: 'live', conversation: { messages: [{ text: 'Live transcript' }] } }, { id: 'other', conversation: { messages: [{ text: 'Other transcript' }] } }],
    live_receipts: [{ id: 'receipt', country: 'HN' }], live_changes: [{ id: '1', sequence: 1 }],
    portal_settings: [{ id: 'settings', payload: {} }, { id: 'metadata', payload: { liveSequence: 1 } }],
  };
  const statements = [], events = [];
  const connection = {
    async beginTransaction() { events.push('begin'); }, async commit() { events.push('commit'); },
    async rollback() { events.push('rollback'); }, release() { events.push('release'); },
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes('app_lock')) { events.push('lock'); return [[]]; }
      const table = /FROM (\w+)/.exec(sql)?.[1];
      assert.ok(!['evaluations', 'evaluation_tasks', 'evaluation_attempts', 'evaluation_exposures'].includes(table), 'Never scan historical result tables');
      return [table === 'portal_settings' ? structuredClone(records[table]) : (records[table] || []).map(payload => ({ payload: structuredClone(payload) }))];
    },
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.startsWith('SELECT')) {
        const table = /FROM (\w+)/.exec(sql)[1];
        const property = sql.includes('$.jobId') ? 'jobId' : sql.includes('$.conversationId') ? 'conversationId' : 'id';
        return [(records[table] || []).filter(row => params.includes(row[property])).map(payload => ({ payload: structuredClone(payload) }))];
      }
      if (sql.startsWith('INSERT')) {
        const table = /INTO (\w+)/.exec(sql)[1], row = JSON.parse(params[1]);
        const index = (records[table] ||= []).findIndex(r => r.id === params[0]);
        if (index < 0) records[table].push(row); else records[table][index] = row;
      } else {
        const table = /FROM (\w+)/.exec(sql)[1];
        records[table] = records[table].filter(r => r.id !== params[0]);
      }
      return [[]];
    },
  };
  const store = Object.create(MysqlStore.prototype);
  store.pool = { getConnection: async () => connection };
  return { store, records, statements, events };
}

test('live polling reads no transcripts, users or historical answers and Atom delegates without reading its source', async () => {
  const f = fixture();
  const atom = new AtomHistoryStore(f.store, { read() { throw new Error('No Atom reads for live chat'); } });
  await atom.liveStore({ mode: 'queue' }).read();
  await atom.liveStore({ mode: 'feed' }).read();
  assert.ok(!f.statements.some(({ sql }) => /live_conversations|evaluations|evaluation_tasks|evaluation_attempts|users/.test(sql)));
  assert.ok(f.statements.some(({ sql }) => sql.includes('live_queue')));
  assert.ok(f.statements.some(({ sql }) => sql.includes('live_changes')));
});

test('live scope preserves other chats, nightly results and historical event pages when publishing a new event', async () => {
  const f = fixture(), before = structuredClone(f.records);
  const scoped = f.store.liveStore({ conversationId: 'live' });
  const state = await scoped.read();
  assert.deepEqual(state.tasks.map(t => t.id), ['live-task']);
  assert.deepEqual(state.evaluations.map(e => e.id), ['result']);
  assert.deepEqual(state.attempts.map(a => a.id), ['attempt']);
  assert.deepEqual(state.liveConversations.map(c => c.id), ['live']);
  assert.equal(state.jobs.length, 2, 'Admission retains the global model reservation.');
  await scoped.transaction(s => { s.tasks[0].status = 'completed'; s.liveChanges.push({ id: '2', sequence: 2 }); });
  assert.deepEqual(f.records.evaluation_tasks[1], before.evaluation_tasks[1]);
  assert.deepEqual(f.records.evaluations, before.evaluations);
  assert.deepEqual(f.records.live_conversations, before.live_conversations);
  assert.deepEqual(f.records.live_changes.map(c => c.id), ['1', '2']);
  assert.deepEqual(f.events.slice(-4), ['begin', 'lock', 'commit', 'release']);
});

test('expired live reservation recovery loads only affected tasks and preserves the nightly job', async () => {
  const f = fixture(), before = structuredClone(f.records);
  await f.store.liveStore({ mode: 'claim', now: 100 }).transaction(s => {
    assert.deepEqual(s.liveConversations.map(c => c.id), ['live']);
    assert.deepEqual(s.tasks.map(t => t.id), ['live-task']);
    s.tasks[0].status = 'interrupted';
  });
  assert.deepEqual(f.records.evaluation_tasks[1], before.evaluation_tasks[1]);
  assert.deepEqual(f.records.evaluation_jobs, before.evaluation_jobs);
});
