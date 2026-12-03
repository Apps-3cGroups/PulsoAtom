import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { DemoStore } from '../src/store.js';
import { createApp } from '../src/app.js';
import { fapIndicators } from '../src/fap-indicators.js';

test('FAP activation/inactivation is authorized, versioned, atomic, persistent and leaves historical evaluations intact', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'pulso-fap-catalog-'));
  const store = await new DemoStore(join(directory, 'state.json')).init();
  const config = { demo: true, origin: 'http://127.0.0.1:3000', sessionHours: 8, secureCookie: false, timezone: 'America/Tegucigalpa' };
  const app = createApp(store, config), admin = request.agent(app), supervisor = request.agent(app);
  const write = (agent, endpoint, body) => agent.post(`/pulsoAtom/api${endpoint}`).set('Origin', config.origin).send(body);
  try {
    await write(admin, '/auth/demo', { role: 'admin' }).expect(200);
    await write(supervisor, '/auth/demo', { role: 'supervisor' }).expect(200);
    const before = await store.read();
    const list = await admin.get('/pulsoAtom/api/catalog?q=asistente_no_registro_faltante').expect(200);
    assert.equal(list.body.items.length, 2);
    assert.ok(list.body.items.every(v => v.availability.canActivate && v.availability.integration === 'fap' && !v.active));
    const refs = list.body.items.map(({ id, version }) => ({ id, version }));
    await write(supervisor, '/catalog/batch-status', { items: refs, active: true }).expect(403);
    await write(admin, '/catalog/batch-status', { items: refs.map((r, i) => i ? { ...r, version: 999 } : r), active: true }).expect(409);
    assert.ok((await store.read()).catalog.filter(v => Object.hasOwn(fapIndicators, v.id)).every(v => !v.active));
    const activated = await write(admin, '/catalog/batch-status', { items: refs, active: true }).expect(200);
    assert.equal(activated.body.changed, 2);
    await write(admin, '/catalog/batch-status', { items: refs, active: true }).expect(409);
    const active = (await admin.get('/pulsoAtom/api/catalog?q=asistente_no_registro_faltante&active=true').expect(200)).body.items;
    assert.equal(active.length, 2);
    assert.ok(active.every(v => v.version === refs.find(r => r.id === v.id).version + 1));
    const reopened = await new DemoStore(store.filename).init();
    const persisted = await reopened.read(); await reopened.close();
    assert.ok(persisted.catalog.filter(v => Object.hasOwn(fapIndicators, v.id)).every(v => v.active));
    assert.deepEqual(persisted.evaluations, before.evaluations);
    assert.deepEqual(persisted.jobs, before.jobs);
    for (const ref of refs) {
      const history = await admin.get(`/pulsoAtom/api/catalog/${ref.id}/history`).expect(200);
      assert.equal(history.body.items[0].snapshot.active, true);
      assert.ok(history.body.items.some(v => v.version === ref.version && !v.snapshot.active));
    }
    await write(admin, '/catalog/batch-status', { items: active.map(({ id, version }) => ({ id, version })), active: false }).expect(200);
    const inactive = (await admin.get('/pulsoAtom/api/catalog?q=asistente_no_registro_faltante&active=false').expect(200)).body.items;
    assert.equal(inactive.length, 2);
  } finally { await store.close(); await rm(directory, { recursive: true, force: true }); }
});
