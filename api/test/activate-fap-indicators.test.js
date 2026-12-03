import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from '../src/data/seed.js';
import { activateFapIndicators } from '../src/activate-fap-indicators.js';
import { fapIndicators } from '../src/fap-indicators.js';
const actor = { id: 'qa-admin', name: 'Administrador de prueba', role: 'admin', active: true };

test('activation changes exactly two records with audit and new versions, preserving queued work and saved answers', () => {
  const state = createState(false);
  state.jobs = [{ id: 'queued', catalogVersions: structuredClone(state.catalogVersions) }];
  state.evaluations = [{ id: 'saved', results: [{ value: 1 }] }];
  const before = structuredClone(state);
  const result = activateFapIndicators(state, actor);
  assert.equal(result.changed, 2);
  assert.deepEqual(state.jobs, before.jobs); assert.deepEqual(state.evaluations, before.evaluations);
  assert.deepEqual(state.catalog.filter(v => !Object.hasOwn(fapIndicators, v.id)), before.catalog.filter(v => !Object.hasOwn(fapIndicators, v.id)));
  assert.deepEqual(state.catalogVersions.slice(0, before.catalogVersions.length), before.catalogVersions);
  assert.equal(state.catalogAudit.length, before.catalogAudit.length + 2);
  assert.ok(state.catalogAudit.slice(-2).every(row => row.authorId === actor.id && row.action === 'activar'));
  assert.equal(activateFapIndicators(state, actor).changed, 0);
});

test('missing dependencies, unsupported definitions and non-administrators leave both indicators unchanged', () => {
  for (const mutate of [s => { s.catalog.find(v => v.id === 'productos_solicitados').active = false; },
    s => { s.catalog.find(v => v.id === Object.keys(fapIndicators)[1]).phase = 1; }]) {
    const state = createState(false); mutate(state); const before = structuredClone(state);
    assert.throws(() => activateFapIndicators(state, actor)); assert.deepEqual(state, before);
  }
  assert.throws(() => activateFapIndicators(createState(false), { ...actor, role: 'supervisor' }), { code: 'FORBIDDEN' });
});
