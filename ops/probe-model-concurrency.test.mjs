import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareModels, probeIfIdle } from './probe-model-concurrency.mjs';
import { automationConfiguration } from '../api/src/automation-configuration.js';

function fixture({ change = false, fail = false, busy = false, lock = 1 } = {}) {
  let active = 0, peak = 0, calls = 0;
  const registry = { forState() { return registry; }, withRuntime() { return registry; },
    resolve(id) {
      return { model: id, provider: 'gateway', evaluator: { async evaluate(sample) {
        assert.equal(sample.id, 'pulso-gemma-full-contract-synthetic');
        const index = ++calls;
        peak = Math.max(peak, ++active);
        try {
          if (fail && index === 3) throw Error('failed');
          await new Promise(r => setTimeout(r, 10));
          return { model: id, results: [{ variableId: 'flag', status: 'evaluado', value: 1,
            evidence: [{ messageId: change && index === 4 ? 'different' : 'same' }] }] };
        } finally { active--; }
      } } };
    },
  };
  const statements = [];
  const settings = { automation: { ...automationConfiguration(), enabled: true,
    countries: [{code:'HN', enabled:true, dailyLimit:1}] }, automationRuntime: {
    activityDate:'2026-12-29', lastSuccessfulDetectionAt:'2026-12-30T23:59:20-06:00',
    availability:{ HN:1 }, loads:[{country:'HN'}] } };
  const variables = [{id:'flag', active:true, method:'IA', type:'Flag'}];
  const db = { async query({sql}) {
    assert.match(sql,/^SELECT/);
    statements.push(sql);
    if (sql.includes('GET_LOCK')) return [[{acquired:lock}]];
    if (sql.includes('RELEASE_LOCK')) { assert.equal(active,0); return [[]]; }
    if (sql.includes('IS_USED_LOCK')) return [[{}]];
    if (sql.includes('portal_settings')) return [[{payload:settings}]];
    if (sql.includes('evaluation_daily_assignments')) return [[{payload:{country:'HN',activityDate:'2026-12-29'}}]];
    if (sql.includes('catalog_items')) return [variables.map(payload=>({payload}))];
    if (sql.includes('evaluation_jobs') && busy) return [[{}]];
    return [[]];
  } };
  const now = () => Date.parse('2026-12-31T00:30:00-06:00');
  return { db, atom: {ingestionBusy: async () => false}, now, cutoff: now()+600000,
    settings, makeRegistry: () => registry, registry, variables, statements, counters: () => ({ active,peak,calls }) };
}

test('synthetic comparison measures both orders and flags evidence drift', async () => {
  const f = fixture({change:true});
  const report = await compareModels(f.registry, f.variables, async () => {}, () => 10000);
  assert.equal(report.state,'review');
  assert.deepEqual(report.models.map(m => m.differences),[0,1]);
  assert.deepEqual(f.counters(),{active:0,peak:2,calls:4});
  assert.doesNotMatch(JSON.stringify(report),/synthetic-client|different/);
});

test('busy queue, running recovery and morning cutoff do not call models', async () => {
  for (const f of [fixture({busy:true}),fixture({lock:0}),{...fixture(),cutoff:0}]) {
    assert.equal(await probeIfIdle(f),null);
    assert.equal(f.counters().calls,0);
  }
});

test('overnight guard holds lock through both models even on failure', async t => {
  const prev = process.env.ATOM_S3_DAILY_FROM;
  process.env.ATOM_S3_DAILY_FROM = '2026-12-29';
  t.after(() => { if (prev == null) delete process.env.ATOM_S3_DAILY_FROM; else process.env.ATOM_S3_DAILY_FROM=prev; });
  for (const fail of [false,true]) {
    const f = fixture({fail});
    if (fail) await assert.rejects(probeIfIdle(f), /PROBE_STOPPED/);
    else assert.equal((await probeIfIdle(f)).state,'compared');
    assert.match(f.statements.at(-1), /RELEASE_LOCK/);
    assert.equal(f.counters().calls,4);
  }
  const stale = fixture();
  stale.settings.automationRuntime.loads=[];
  assert.equal(await probeIfIdle(stale),null);
  assert.equal(stale.counters().calls,0);
});
