import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createState } from '../src/data/seed.js';
import { AdvisorMappingStore } from '../src/advisor-mapping-store.js';

const base = '/pulsoAtom/api';
const path = '/advisor-mappings';
const options = { demo: false, origin: 'http://127.0.0.1:3000', secureCookie: false, sessionHours: 8 };
const createBody = { country: 'HN', atomAdvisorId: null, faUsername: 'TEST.USER' };
const adminId = 'somos3c-person:1';

async function fixture() {
  let state = createState(false);
  const profiles = [
    { id: 1, username: 'admin@example.test', role: 'admin' },
    { id: 2, username: 'supervisor@example.test', role: 'supervisor' },
  ];
  for (const p of profiles) {
    state.users.push({ id: `somos3c-person:${p.id}`, externalId: p.id, role: p.role, active: true, externalGrant: true });
    Object.assign(p, { name: p.role, active: true, sourceRoles: [], passwordHash: createHash('sha512').update('sample-password').digest('hex') });
  }
  const directory = [
    { id: '7', name: 'Asesor sintético', active: true, countries: ['HN'] },
    { id: '8', name: 'Asesor inactivo', active: false, countries: ['HN'] },
  ];
  const items = new Map();
  const writes = [];
  const identifier = '30000000-0000-4000-8000-000000000001';
  const store = {
    read() { throw new Error('El catálogo no debe leer el historial'); },
    transaction() { throw new Error('El catálogo no debe escribir el historial'); },
    async readUserByEmail(email) { return state.users.find(user => user.email?.toLowerCase() === email.toLowerCase()); },
    async readAuthentication(hash) { return { sessions: state.sessions.filter(s => s.id === hash), users: state.users }; },
    async authenticationTransaction(fn) { const draft = structuredClone(state); const result = await fn(draft); state = draft; return result; },
    async readAtomAdvisors(id) { return id === undefined ? directory : directory.filter(item => item.id === id); },
    advisorMappings: {
      list: async () => [...items.values()],
      find: async id => items.get(id),
      async create(fields, author) {
        writes.push(author);
        const item = { ...fields, id: identifier, version: 1 };
        items.set(identifier, item);
        return item;
      },
      async update(fields, version, author) {
        writes.push(author);
        const item = { ...fields, version: version + 1 };
        items.set(item.id, item);
        return item;
      },
    },
  };
  const identity = {
    mode: 'person-email',
    lookup: async name => profiles.find(p => p.username === name),
    byId: async id => profiles.find(p => p.id === id),
  };
  const app = createApp(store, options, { configured: false }, identity);
  const admin = request.agent(app), supervisor = request.agent(app);
  for (const [agent, profile] of [[admin, profiles[0]], [supervisor, profiles[1]]]) {
    await agent.post(`${base}/auth/login`).send({ username: profile.username, password: 'sample-password' }).expect(200);
  }
  return { app, admin, supervisor, identifier, writes, store };
}

test('el catálogo requiere rol de administración para listar, buscar y escribir', async () => {
  const { app, supervisor, identifier } = await fixture();
  await request(app).get(base + path).expect(401);
  await supervisor.get(base + path).expect(403);
  await supervisor.get(`${base}${path}/atom-advisors`).expect(403);
  await supervisor.get(`${base}${path}/${identifier}/fap-shortages?date=2026-11-30`).expect(403);
  await supervisor.post(base + path).send(createBody).expect(403);
  await supervisor.patch(`${base}${path}/${identifier}`).send({ active: true, expectedVersion: 1 }).expect(403);
});

test('permite guardar un alias pendiente, vincular el ID de Atom y activar e inactivar el registro', async () => {
  const { admin, writes } = await fixture();
  const directory = (await admin.get(`${base}${path}/atom-advisors`).expect(200)).body.items;
  assert.deepEqual(directory[0], { id: '7', name: 'Asesor sintético', active: true, countries: ['HN'] });
  const { item: created } = (await admin.post(base + path).send(createBody).expect(201)).body;
  const itemPath = `${base}${path}/${created.id}`;
  assert.equal(created.active, false);
  assert.equal(created.atomAdvisorId, null);
  assert.equal((await admin.patch(itemPath).send({ active: true, expectedVersion: 1 }).expect(422)).body.error.code, 'ATOM_ADVISOR_REQUIRED');
  await admin.patch(itemPath).send({ ...createBody, atomAdvisorId: '999', expectedVersion: 1 }).expect(422);
  const linked = (await admin.patch(itemPath).send({ ...createBody, atomAdvisorId: '7', faUserKey: '0019', expectedVersion: 1 }).expect(200)).body.item;
  assert.equal(linked.atomAdvisorName, 'Asesor sintético');
  assert.equal(linked.faUserKey, '0019');
  assert.equal((await admin.patch(itemPath).send({ active: true, expectedVersion: 1 }).expect(409)).body.error.code, 'VERSION_CONFLICT');
  const activated = (await admin.patch(itemPath).send({ active: true, expectedVersion: 2 }).expect(200)).body.item;
  assert.equal(activated.active, true);
  const inactive = (await admin.patch(itemPath).send({ active: false, expectedVersion: 3 }).expect(200)).body.item;
  assert.equal(inactive.active, false);
  assert.deepEqual((await admin.get(base + path).expect(200)).body.items, [inactive]);
  assert.deepEqual(writes, [adminId, adminId, adminId, adminId]);
});

test('un cambio de identidad deja el vínculo inactivo y exige seleccionar un asesor activo en Atom', async () => {
  const { admin } = await fixture();
  const { item } = (await admin.post(base + path).send({ ...createBody, atomAdvisorId: '7' }).expect(201)).body;
  const itemPath = `${base}${path}/${item.id}`;
  await admin.patch(itemPath).send({ active: true, expectedVersion: 1 }).expect(200);
  const changed = (await admin.patch(itemPath).send({ ...createBody, atomAdvisorId: '8', expectedVersion: 2 }).expect(200)).body.item;
  assert.equal(changed.active, false);
  assert.equal(changed.atomAdvisorId, '8');
  assert.equal((await admin.patch(itemPath).send({ active: true, expectedVersion: 3 }).expect(422)).body.error.code, 'ATOM_ADVISOR_INACTIVE');
});

test('el almacenamiento limita las escrituras al catálogo y traduce colisiones sin exponer SQL', async () => {
  const item = { ...createBody, atomAdvisorId: '7', atomAdvisorName: 'Asesor sintético', faUserKey: '0019', active: false };
  let statements = [];
  const store = new AdvisorMappingStore({ async execute(sql, args) {
    statements.push({ sql, args });
    if (sql.startsWith('INSERT')) return [{ affectedRows: 1 }];
    if (sql.startsWith('UPDATE')) return [{ affectedRows: 0 }];
    return [[{ ...item, active: 0 }]];
  } });
  assert.deepEqual(await store.list(), [item]);
  const saved = await store.create(item, adminId);
  await assert.rejects(store.update(saved, 1, adminId), { code: 'VERSION_CONFLICT' });
  assert.ok(statements.every(({ sql }) => /advisor_mappings/.test(sql)));
  assert.match(statements[2].sql, /WHERE id = \? AND version = \?/);
  const collision = new AdvisorMappingStore({ async execute() { throw Object.assign(new Error('private SQL detail'), { code: 'ER_DUP_ENTRY' }); } });
  await assert.rejects(collision.create(item, adminId), error => error.code === 'ADVISOR_MAPPING_EXISTS' && !/private/.test(error.message));
});
