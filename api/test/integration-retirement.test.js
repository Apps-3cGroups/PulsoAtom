import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createState } from '../src/data/seed.js';
import { tokenHash } from '../src/auth.js';

test('retired integration credentials cannot authenticate; even portal admins cannot invoke the removed routes', async () => {
  const state = createState(false), session = 'S'.repeat(43), integration = 'I'.repeat(43);
  state.users.push({ id: 'admin', name: 'Test', email: 'test@example.invalid', role: 'admin', active: true });
  state.sessions.push({ id: tokenHash(session), userId: 'admin', expiresAt: new Date(Date.now() + 3600000).toISOString() });
  const store = { read: async () => state, transaction: async fn => fn(state) };
  const app = createApp(store, { demo: false, origin: 'https://pulso.example', timezone: 'America/Tegucigalpa',
    integrationClients: [{ id: 'retired', tokenHash: tokenHash(integration), scopes: ['live:write', 'flags:read'], countries: ['HN'] }],
    live: { enabled: true } });
  for (const [method, path] of [['get', '/catalog'], ['get', '/live/changes'], ['post', '/live/conversations'],
    ['get', '/live/conversations/resolve'], ['get', '/live/conversations/test/flags'],
    ['post', '/live/conversations/test/evaluations'], ['post', '/evaluations']]) {
    const call = () => method === 'post' ? request(app)[method](`/pulsoAtom/api/integrations/v1${path}`).send({})
      : request(app)[method](`/pulsoAtom/api/integrations/v1${path}`);
    await call().set('Authorization', `Bearer ${integration}`).expect(401);
    const result = await call().set('Cookie', `pulso_session=${session}`).expect(404);
    assert.equal(result.body.error.code, 'NOT_FOUND');
  }
  await request(app).get('/pulsoAtom/api/catalog').set('Cookie', `pulso_session=${session}`).expect(200);
  assert.equal(state.jobs.length, 0);
  assert.equal(state.evaluations.length, 0);
});
