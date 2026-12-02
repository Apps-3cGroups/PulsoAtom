import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../src/data/seed.js';
import { registryFromEnv } from '../src/model-registry.js';
import { automationConfiguration } from '../src/automation-configuration.js';
import { createLiveWorker } from '../src/live-worker.js';
import { liveDefaults } from '../src/live-config.js';
import { ingestLiveSnapshot, liveFlagsView, liveSnapshotSchema } from '../src/live-domain.js';
import { resumeEvaluationBatch } from '../src/evaluation-service.js';

const client = { id: 'portal', countries: ['HN'], scopes: ['live:write'] };
const snapshot = revision => liveSnapshotSchema.parse({ externalId: 'chat', revision, country: 'HN', completed: false,
  startedAt: '2026-12-02T14:00:00Z', messages: [{ id: 'm1', actor: 'cliente', text: `Consulta ${revision}`, timestamp: '2026-12-02T14:00:00Z' }] });

function fixture({ disagree = false, failGemma = false, nativeClef = false } = {}) {
  const state = createState(false), calls = [];
  state.catalog = state.catalog.filter(v => v.active && v.type === 'Flag' && v.method === 'IA').slice(0, 1);
  state.catalogVersions = state.catalogVersions.filter(v => v.itemId === state.catalog[0].id);
  state.settings.localModelConfiguration = { version: 7, profiles: ['clef', 'gemma'].map(name => ({
    id: `${name}-local`, toolKey: name, model: `synthetic-${name}`, enabled: true, protocol: 'chat', responseFormat: 'json_schema',
  })) };
  state.settings.aiPolicy = { version: 5, mode: 'dual', primaryId: 'clef-local', secondaryId: 'gemma-local' };
  if (nativeClef) state.settings.localModelConfiguration.profiles[0].protocol = 'systemone';
  state.settings.automation = automationConfiguration(state.settings);
  state.settings.automation.modelOrder = ['gemma-local', 'clef-local'];
  state.settings.automation.prompts.mode = 'per-model';
  state.settings.automation.prompts.byModel = { 'gemma-local': 'Prompt Gemma guardado en portal.', 'clef-local': 'Prompt Clef guardado en portal.' };
  state.settings.automation.prompts.byItem = { [state.catalog[0].id]: { mode: 'shared', shared: 'Exigir evidencia explícita.' } };
  let queue = Promise.resolve();
  const store = {
    state, supportsAutomaticFap: true,
    wakeAutomaticFap() { throw new Error('Live chats must not enqueue Atom/OneLake work.'); },
    async read() { await queue; return structuredClone(store.state); },
    transaction(fn) {
      const next = queue.then(async () => { const draft = structuredClone(store.state); const value = await fn(draft); store.state = draft; return structuredClone(value); });
      queue = next.catch(() => {}); return next;
    },
  };
  const registry = registryFromEnv({ env: { GATEWAY_BASE_URL: 'https://gateway.test', AGENT_SHARED_TOKEN: 'synthetic-token',
    CLEF_EVALUATION_ENABLED: 'false', GEMMA_EVALUATION_ENABLED: 'false',
    OPENAI_API_KEY: 'unused-cloud-key', OPENAI_MODEL: 'unused-cloud-model', OPENAI_EVALUATION_ENABLED: 'true' },
    fetchImpl: async (url, options) => {
      assert.match(url, /^https:\/\/gateway\.test\/v1\/tools\/(gemma|clef)\/invoke$/);
      const envelope = JSON.parse(options.body), body = envelope.body;
      const tool = url.includes('/gemma/') ? 'gemma' : 'clef';
      calls.push({ tool, ...envelope });
      if (nativeClef && tool === 'clef') {
        let response;
        if (envelope.path === '/api/v1/models') response = { models: [{ key: 'synthetic/clef', type: 'decision',
          loaded_instances: [{ id: 'synthetic-clef', config: { context_length: 2000000 } }] }] };
        else {
          assert.equal(envelope.path, '/v1/systemone');
          const choice = envelope.caller.operation.endsWith('evidence') ? 'm1' : 'present';
          response = { model: 'synthetic-clef', answers: Object.fromEntries(Object.entries(body.questions).map(([id, q]) => [id,
            { type: 'choice', choice, confidence: 1, probabilities: Object.fromEntries(Object.keys(q.criteria).map(key => [key, key === choice ? 1 : 0])) }])) };
        }
        return { ok: true, status: 200, async json() { return { ok: true, tool_key: tool, request_uuid: `native-${calls.length}`,
          method: envelope.method, path: envelope.path, upstream_status_code: 200, response }; } };
      }
      if (failGemma && tool === 'gemma') return { ok: true, status: 200, async json() { return {
        ok: false, tool_key: tool, request_uuid: 'synthetic-error', method: 'POST', path: '/v1/chat/completions', upstream_status_code: 503,
        response: { error: { message: 'Synthetic unavailable' } },
      }; } };
      const ids = Object.keys(body.response_format.json_schema.schema.properties.results.properties);
      const value = disagree && tool === 'gemma' ? 0 : 1;
      return { ok: true, status: 200, async json() { return {
        ok: true, tool_key: tool, request_uuid: `synthetic-${tool}-${calls.length}`, method: 'POST', path: '/v1/chat/completions', upstream_status_code: 200,
        response: { model: body.model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ results: Object.fromEntries(ids.map(id => [id,
          { status: 'evaluado', value, reason: 'Evidencia sintética.', evidence_message_ids: value ? ['m1'] : [] }])) }) } }] },
      }; } };
    } });
  const config = { demo: false, integrationClients: [client], live: { ...liveDefaults, enabled: true, debounceMs: 1 } };
  let time = Date.now();
  const worker = createLiveWorker(store, registry, config, { clock: () => time });
  const ingest = (revision = 1, input = snapshot(revision)) => store.transaction(s => ingestLiveSnapshot(s, client, input, config.live, time));
  const run = async (elapsed = 1000) => { time += elapsed; await worker.tick(); await worker.drain(); };
  const view = () => liveFlagsView(store.state, store.state.liveConversations[0]);
  return { store, registry, calls, ingest, run, view, worker };
}

test('live reuses both saved Gateway profiles, configured order and per-model/item prompts without cloud calls', async () => {
  const f = fixture();
  assert.equal(f.registry.configured, false, 'Saved profiles are intentionally unavailable in environment defaults.');
  await f.ingest(); await f.run();
  assert.deepEqual(f.calls.map(c => c.tool), ['gemma', 'clef']);
  for (const call of f.calls) {
    assert.equal(call.path, '/v1/chat/completions');
    assert.match(call.body.messages[0].content, call.tool === 'gemma' ? /Prompt Gemma guardado/ : /Prompt Clef guardado/);
    assert.match(call.body.messages.at(-1).content, /Exigir evidencia explícita/);
    assert.equal(call.body.reasoning, undefined);
  }
  const result = f.view();
  assert.equal(result.analysis.status, 'idle');
  assert.equal(result.evaluation.current, true, 'Configured prompt hashes must not cause perpetual reevaluation.');
  assert.equal(result.flags[0].effective, true);
  assert.equal(result.flags[0].comparison.agreement, 'agree-positive');
  assert.equal(result.evaluation.models.length, 2);
  assert.equal(f.store.state.evaluations.length, 2);
  assert.equal(f.store.state.dailyAssignments.length, 0);
  assert.equal(f.store.state.fapAutomaticChecks, undefined);
  await assert.rejects(resumeEvaluationBatch(f.store, f.registry, f.store.state.jobs[0].id), { code: 'LIVE_RETRY_REQUIRED' });
});

test('one positive model cannot raise an automatic live flag when models disagree or the other fails', async () => {
  for (const options of [{ disagree: true }, { failGemma: true }]) {
    const f = fixture(options);
    await f.ingest(); await f.run();
    const view = f.view();
    assert.equal(view.flags[0].effective, false);
    assert.equal(view.flags[0].state, 'not_evaluated');
    assert.equal(view.evaluation.incomplete, true);
    assert.equal(view.flags[0].comparison.agreement, options.disagree ? 'disagree' : 'incomplete');
  }
});

test('a repeated transcript cannot clear a pending retry when only one of the two local models succeeded', async () => {
  const f = fixture({ failGemma: true });
  await f.ingest(); await f.run();
  assert.equal(f.view().analysis.status, 'pending');
  await f.ingest(2, { ...snapshot(1), revision: 2 });
  assert.equal(f.view().analysis.status, 'pending');
  assert.equal(f.view().flags[0].effective, false);
  await f.run();
  assert.equal(f.store.state.jobs.length, 2);
});

test('saved prompt changes invalidate live results and unchanged transcript can be reevaluated with the new configuration', async () => {
  const f = fixture(); await f.ingest(); await f.run();
  await f.store.transaction(s => { s.settings.automation.prompts.byModel['gemma-local'] = 'Prompt Gemma actualizado.'; });
  assert.equal(f.view().evaluation.current, false);
  const same = { ...snapshot(1), revision: 2 };
  await f.ingest(2, same); await f.run();
  assert.equal(f.calls.length, 4);
  assert.match(f.calls[2].body.messages[0].content, /Prompt Gemma actualizado/);
  assert.equal(f.view().evaluation.current, true);
  assert.equal(f.view().analysis.evaluatedRevision, 2);
  await f.ingest(3, { ...same, revision: 3 }); await f.run();
  assert.equal(f.calls.length, 4, 'Revision-only changes reuse identical content and configuration.');
});

test('disabling either local model blocks dual live analysis and enabling it resumes without restarting the worker', async () => {
  const f = fixture();
  await f.store.transaction(s => { s.settings.localModelConfiguration.profiles[1].enabled = false; });
  await f.ingest(); await f.run();
  assert.equal(f.view().analysis.status, 'blocked');
  assert.equal(f.calls.length, 0);
  await f.store.transaction(s => { s.settings.localModelConfiguration.profiles[1].enabled = true; });
  await f.run(61000);
  assert.equal(f.view().analysis.status, 'idle');
  assert.equal(f.calls.length, 2);
});

test('live supports the existing Clef SystemOne adapter with independent evidence and native provenance', async () => {
  const f = fixture({ nativeClef: true });
  await f.ingest(); await f.run();
  assert.deepEqual(f.calls.map(c => c.path), ['/v1/chat/completions', '/api/v1/models', '/v1/systemone', '/v1/systemone']);
  assert.equal(f.view().analysis.status, 'idle');
  assert.equal(f.view().flags[0].effective, true);
  assert.equal(f.view().flags[0].comparison.agreement, 'agree-positive');
  const native = f.store.state.evaluations.find(e => e.profileId === 'clef-local');
  assert.equal(native.protocol, 'systemone');
  assert.match(native.instructionsHash, /^[a-f0-9]{64}$/);
  assert.equal(native.results[0].reasonSource, 'adapter_template');
  assert.deepEqual(native.results[0].evidence.map(e => e.messageId), ['m1']);
  assert.doesNotMatch(JSON.stringify(f.calls.filter(c => c.tool === 'clef')), /Evidencia sintética/);
});
