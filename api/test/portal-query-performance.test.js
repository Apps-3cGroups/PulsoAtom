import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createState } from '../src/data/seed.js';
import { createApp } from '../src/app.js';
import { ModelRegistry } from '../src/model-registry.js';
import { AtomHistoryStore } from '../src/store.js';
import { AtomReader } from '../src/atom.js';
import { conversationView, filteredConversations, listQuerySchema } from '../src/domain.js';
import { newToken, tokenHash } from '../src/auth.js';
import { modelDashboard } from '../src/model-dashboard.js';
import { sourceFingerprint } from '../src/evaluation-context.js';
import { navigationSummaryProjection, decodeNavigationSummary } from '../src/navigation-projection.js';
import { jsonRemoveProjection } from './fixtures/navigation-projection.js';

test('detail reads one fresh source and its complete evaluations without joining a full-history read', async () => {
  const initial = createState(true), conversation = initial.conversations[0];
  const calls = [], checks = [{ conversationId: conversation.id, status: 'pendiente' }];
  const base = {
    read: async () => { throw new Error('Unscoped history is forbidden for detail'); },
    readNavigation: async ids => { calls.push(['evaluations', ids]); return structuredClone(initial); },
    fapShortagePilot: { readForConversations: async ids => { calls.push(['fap', ids]); return checks; } },
    advisorMappings: { list: async () => [] },
  };
  let text = 'Original';
  const reader = { read: async options => {
    calls.push(['source', options]);
    const value = structuredClone(conversation); value.messages[0].text = text;
    return { conversations: [value], countries: [], loadedAt: 'now' };
  } };
  const store = new AtomHistoryStore(base, reader);
  const first = await store.readConversation(conversation.id);
  assert.deepEqual(calls, [['evaluations', [conversation.id]], ['source', { conversationIds: [conversation.id] }], ['fap', [conversation.id]]]);
  assert.deepEqual(first.fapShortageReviews, checks);
  assert.deepEqual(first.evaluations, initial.evaluations);
  text = 'Changed at source';
  const next = await store.readConversation(conversation.id);
  assert.equal(next.conversations[0].messages[0].text, text);
  assert.equal(first.conversations[0].messages[0].text, 'Original');
});

function fixture() {
  const state = createState(true), token = newToken();
  state.users = [{ id: 'query-user', name: 'Query reviewer', role: 'admin', active: true }];
  state.sessions = [{ id: tokenHash(token), userId: 'query-user', expiresAt: new Date(Date.now() + 60000).toISOString() }];
  const calls = [], exposures = [];
  const store = {
    readAuthentication: async () => structuredClone(state),
    read: async () => { throw new Error('Unexpected full state read'); },
    readWithConversations: async () => { throw new Error('Unexpected full transcript read'); },
    readConversation: async id => {
      calls.push(['detail', id]);
      return { ...structuredClone(state), conversations: state.conversations.filter(c => c.id === id) };
    },
    readForNavigation: async (query, options) => { calls.push(['navigation', query, options]); return structuredClone(state); },
    recordExposures: async rows => { exposures.push(...rows); },
    readCatalog: async () => { calls.push(['catalog']); return structuredClone(state); },
    readSettings: async () => structuredClone(state.settings),
  };
  const app = createApp(store, { demo: true, basePath: '/pulsoAtom', origin: 'http://127.0.0.1:3000',
    timezone: 'America/Tegucigalpa', sessionHours: 8, secureCookie: false }, new ModelRegistry([]));
  const get = path => request(app).get(`/pulsoAtom/api${path}`).set('Cookie', `pulso_session=${token}`);
  return { state, calls, exposures, get };
}

test('detail HTTP response preserves evidence, flags and exposure audit through the scoped read', async () => {
  const f = fixture(), conversation = f.state.conversations[0];
  const expected = JSON.parse(JSON.stringify(conversationView(f.state, conversation, undefined, true)));
  const response = await f.get(`/conversations/${conversation.id}`).set('Accept-Encoding', 'gzip').expect(200);
  const { dailyMetrics, ...actual } = response.body.conversation;
  assert.deepEqual(actual, expected);
  assert.ok(dailyMetrics);
  assert.deepEqual(f.calls, [['detail', conversation.id]]);
  assert.ok(f.exposures.length);
  assert.equal(response.headers['content-encoding'], 'gzip');
  await f.get('/conversations/missing').expect(404);
});

test('history and text search retain filters, ordering, pagination and excerpts on the compact path', async () => {
  const f = fixture();
  for (const [path, textSearch] of [['conversations', false], ['search', true]]) {
    const q = { page: '2', pageSize: '3', q: f.state.conversations[0].agent.name };
    const parsed = listQuerySchema.parse(q);
    const expected = filteredConversations(structuredClone(f.state), parsed, textSearch);
    const response = await f.get(`/${path}?${new URLSearchParams(q)}`).expect(200);
    assert.equal(response.body.total, expected.length);
    assert.deepEqual(response.body.items, JSON.parse(JSON.stringify(expected.slice(3, 6))));
    assert.deepEqual(f.calls.at(-1)[2], { summaryOnly: true, textSearch });
  }
  await f.get('/catalog').expect(200);
  await f.get(`/catalog/${f.state.catalog[0].id}/history`).expect(200);
  await f.get('/models/local-configuration').expect(200);
});

test('search retrieves matching messages only and keeps literal matching, accents, first excerpt and author', async () => {
  const reader = Object.create(AtomReader.prototype), calls = [];
  reader.tables = { events: 'events', agents: 'agents' };
  reader.pool = {
    query: async () => [[{ Nombre: 'Previous advisor' }]],
    execute: async (sql, values) => {
      calls.push({ sql, values });
      return [[
        { IdDocumento: 10, IdEvento: 1, Texto: 'CAMIÓN al 50%', TipoOrigen: 'text', DeOrigen: 'Previous advisor' },
        { IdDocumento: 10, IdEvento: 2, Texto: 'Segundo camión al 50%', TipoOrigen: 'text', RolEmisor: 'CLIENTE' },
        { IdDocumento: 11, IdEvento: 3, Texto: 'CAMIÓN al 50 por ciento', TipoOrigen: 'text', RolEmisor: 'CLIENTE' },
      ]];
    },
  };
  const conversations = [10, 11].map(id => ({ id: String(id), sourceDocumentId: String(id), client: { name: 'Client' }, agent: { name: 'Current advisor' } }));
  const matches = await reader.readSearchMatches(conversations, 'camion al 50%');
  assert.deepEqual([...matches], [['10', { id: '1', text: 'CAMIÓN al 50%', actor: 'humano' }]]);
  assert.deepEqual(calls[0].values, ['10', '11', 'camion al 50%']);
  assert.match(calls[0].sql, /LOCATE/);
  assert.match(calls[0].sql, /ORDER BY FechaHoraUtc, NumeroFila/);
  assert.equal((await reader.readSearchMatches([], 'anything')).size, 0);
  assert.equal(calls.length, 1);
});

test('search excerpts from unevaluated conversations survive metadata-only navigation', () => {
  const state = createState(true), c = state.conversations[0];
  state.conversations = [c]; c.messages = [];
  state.searchMatches = new Map([[c.id, { id: 'message-match', text: 'Medicamento único', actor: 'cliente' }]]);
  const rows = filteredConversations(state, listQuerySchema.parse({ q: 'medicamento unico' }), true);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].excerpt, { messageId: 'message-match', text: 'Medicamento único', actor: 'cliente' });
});

test('dashboard scoping uses job dates and retains identical metrics, global countries and model choices', async () => {
  const state = createState(false);
  const profiles = ['clef', 'gemma'].map(id => ({ id, model: id, provider: 'gateway', label: id, configurationHash: id }));
  const variable = { id: 'flag', name: 'Flag', version: 1, active: true, type: 'Flag', method: 'IA' };
  state.catalogVersions = [{ itemId: 'flag', version: 1, snapshot: variable }];
  const refs = [{ id: 'flag', version: 1, active: true }];
  for (const [id, date, country] of [['old', '2026-11-01', 'HN'], ['current', '2026-12-02', 'PA']]) {
    const c = { id, country, messages: [{ id: `${id}-message`, actor: 'cliente', text: 'Message' }] };
    state.conversations.push(c);
    state.jobs.push({ id, purpose: 'operational', createdAt: `${date}T15:00:00Z`, modelProfiles: profiles, catalogVersions: refs });
    profiles.forEach((profile, i) => {
      const evaluationId = `${id}-${i}`, context = { sourceHash: sourceFingerprint(c), catalogHash: 'catalog', promptHash: 'prompt', rulesVersion: 'rules' };
      state.tasks.push({ id: evaluationId, jobId: id, conversationId: id, profile, context, status: 'completed', evaluationId });
      state.evaluations.push({ id: evaluationId, taskId: evaluationId, jobId: id, conversationId: id,
        purpose: 'operational', profileId: profile.id, provider: profile.provider, model: profile.model, modelConfiguration: profile,
        catalogVersions: refs, ...context, durationMs: 1000 + i * 1000,
        promptSnapshot: { text: 'Large frozen instructions' },
        results: [{ variableId: 'flag', status: 'evaluado', value: i, codeRule: true,
          aiResult: { status: 'evaluado', value: 1 - i } }] });
    });
  }
  const queries = [];
  const base = {
    readSchedulerState: async () => structuredClone(state),
    readJobConversationIds: async ids => { queries.push(ids); return state.tasks.filter(t => ids.includes(t.jobId)).map(t => t.conversationId); },
    readNavigation: async (ids, options) => {
      assert.deepEqual(options, { dashboardOnly: true });
      const scoped = structuredClone(state);
      for (const key of ['evaluations', 'tasks']) scoped[key] = scoped[key].filter(row => ids.includes(row.conversationId))
        .map(row => decodeNavigationSummary(key, jsonRemoveProjection(row, navigationSummaryProjection(key, { preserveAiResult: true }))));
      return scoped;
    },
  };
  const reader = { timezone: 'America/Tegucigalpa',
    readOverviewCountries: async () => ['HN', 'PA'],
    readOverview: async (query, options) => {
      assert.ok(options.conversationIds.every(id => id === 'current'));
      return { conversations: state.conversations.filter(c => options.conversationIds.includes(c.id)).map(c => ({ ...c, messages: [] })), countries: [], loadedAt: 'now' };
    },
    hydrateOverview: async (rows, ids) => rows.map(c => ids.has(c.id) ? structuredClone(state.conversations.find(row => row.id === c.id)) : c),
  };
  const query = { from: '2026-12-02', to: '2026-12-02' };
  const scoped = await new AtomHistoryStore(base, reader).readModelDashboard(query);
  assert.deepEqual(queries, [['current']]);
  const registry = { list: () => profiles };
  const { generatedAt: a, ...expected } = modelDashboard(state, registry, query);
  const { generatedAt: b, ...actual } = modelDashboard(scoped, registry, query);
  assert.equal(expected.cohort.conversations, 1);
  assert.equal(actual.metrics[0].detected, 1);
  assert.equal(scoped.evaluations[0].promptSnapshot, undefined);
  assert.equal(scoped.conversations.length, 1);
  assert.deepEqual(actual.countries, ['HN', 'PA']);
  assert.deepEqual(actual, expected);
});
