import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createState } from '../src/data/seed.js';
import { hashPassword, tokenHash } from '../src/auth.js';

const origin = 'http://127.0.0.1:3000';
const root = '/pulsoAtom/api';
const password = 'clave-sintetica-segura';
const write = (client, method, path, body) => client[method](root + path).set('Origin', origin).send(body);
const tokenFrom = result => new URLSearchParams(new URL(result.body.setup.url).hash.slice(1)).get('token');
async function fixture({ external = false, sent = true } = {}) {
  let state = createState(false), calls = 0;
  const adminUser = { id: 'admin', name: 'Admin', email: 'admin@example.test', role: 'admin', active: true, passwordHash: hashPassword(password) };
  state.users.push(adminUser);
  const person = { id: 42, username: 'somos@example.test', name: 'Somos QA', active: true, blocked: false, changeRequired: false, sourceRoles: [], passwordHash: createHash('sha512').update(password).digest('hex') };
  if (external) state.users.push({ id: 'somos3c-person:42', externalId: 42, externalGrant: true, name: person.name, email: 'somos3c-person-42@pulso.local', role: 'admin', active: true });
  let broken = false;
  const identity = { mode: 'person-email', async lookup(email) { calls++; if (broken) throw new Error('Somos no disponible'); return [person.username, 'alias@example.test'].includes(email.toLowerCase()) ? person : null; },
    async byId(id) { calls++; if (broken) throw new Error('Somos no disponible'); return id === 42 ? person : null; } };
  // Serialize writes, as the production authentication transaction does.
  let queue = Promise.resolve();
  const store = { async read() { return structuredClone(state); }, async readUsers() { return structuredClone(state.users); },
    async readUserByEmail(email) { return structuredClone(state.users.find(user => user.email.toLowerCase() === email.toLowerCase())); },
    async transaction(fn) { const run = queue.then(async () => { const draft = structuredClone(state); const result = await fn(draft); state = draft; return result; }); queue = run.catch(() => {}); return run; } };
  const messages = [];
  const mail = { async sendMail(message) { messages.push(message); return { success: sent }; } };
  const app = createApp(store, { demo: false, origin, basePath: '/pulsoAtom', sessionHours: 8, timezone: 'America/Tegucigalpa' }, { configured: false }, identity, { mail });
  const admin = request.agent(app);
  await write(admin, 'post', '/auth/login', { email: adminUser.email, password }).expect(200);
  return { app, admin, store, person, messages, breakSomos() { broken = true; }, get calls() { return calls; }, get state() { return state; } };
}

test('crear, activar e ingresar con una cuenta propia; correo normalizado y token de un solo uso', async () => {
  const f = await fixture();
  const result = await write(f.admin, 'post', '/access/users', { name: 'Usuario QA', email: ' NUEVO@example.test ', role: 'supervisor' }).expect(201);
  assert.equal(result.body.user.pendingActivation, true);
  assert.equal(result.body.user.provider, 'local');
  assert.equal(result.body.setup.delivery, 'sent');
  const token = tokenFrom(result);
  assert.equal(new URL(result.body.setup.url).pathname, '/pulsoAtom/activar-clave');
  assert.equal(f.messages[0].to, 'nuevo@example.test');
  assert.ok(f.messages[0].text.includes(result.body.setup.url));
  assert.ok(!JSON.stringify(f.state).includes(token));
  assert.equal(f.state.users.at(-1).passwordSetup.tokenHash, tokenHash(token));
  const client = request.agent(f.app);
  await write(client, 'post', '/auth/login', { email: 'nuevo@example.test', password }).expect(401);
  await write(client, 'post', '/auth/password/complete', { token, password }).expect(200);
  await write(client, 'post', '/auth/password/complete', { token, password }).expect(400);
  const before = f.calls;
  f.breakSomos();
  await write(client, 'post', '/auth/login', { email: 'NUEVO@example.test', password }).expect(200);
  assert.equal((await client.get(root + '/auth/me').expect(200)).body.user.role, 'supervisor');
  assert.equal(f.calls, before, 'no consulta Somos para una cuenta propia');
  await client.get(root + '/access/users').expect(403);
  assert.equal(f.state.users.at(-1).passwordSetup, undefined);
  assert.ok(f.state.users.at(-1).accessHistory.some(event => event.action === 'password_set'));
});

test('el mismo formulario mantiene el acceso Somos y sus bloqueos sin aceptar una contraseña local', async () => {
  const f = await fixture({ external: true });
  const client = request.agent(f.app);
  await write(client, 'post', '/auth/login', { email: 'somos@example.test', password }).expect(200);
  const id = (await client.get(root + '/auth/me').expect(200)).body.user.id;
  assert.equal(id, 'somos3c-person:42');
  assert.equal(f.state.users.find(user => user.id === id).passwordHash, undefined);
  await write(f.admin, 'post', '/access/users', { name: 'Duplicado', email: 'alias@example.test', role: 'supervisor' }).expect(409);
  f.person.blocked = true;
  await write(client, 'post', '/auth/login', { email: 'somos@example.test', password }).expect(403);
  await client.get(root + '/auth/me').expect(401);
});

test('alta automática concede Somos cuando existe y rechaza identidades inactivas', async () => {
  const f = await fixture();
  f.person.active = false;
  await write(f.admin, 'post', '/access/users', { name: 'QA', email: 'somos@example.test', role: 'supervisor' }).expect(403);
  f.person.active = true;
  const result = await write(f.admin, 'post', '/access/users', { name: 'QA', email: 'somos@example.test', role: 'supervisor' }).expect(201);
  assert.equal(result.body.user.provider, 'somos');
  assert.equal(result.body.setup, undefined);
  assert.equal(f.messages.length, 0);
  await write(request.agent(f.app), 'post', '/auth/login', { email: 'somos@example.test', password }).expect(200);
});

test('un nombre verificado permanece en Accesos y sesión tras ingresar con Somos, sin cambiar identidad ni permisos', async () => {
  const f = await fixture({ external: true });
  const id = 'somos3c-person:42';
  await f.store.transaction(state => {
    const user = state.users.find(user => user.id === id);
    user.role = 'supervisor';
    user.displayNameOverride = 'Nombre verificado';
    user.accessHistory = [{ action: 'display_name_corrected', actorId: 'admin' }];
  });
  const client = request.agent(f.app);
  for (let attempt = 0; attempt < 2; attempt++) {
    f.person.name = `Nombre de origen ${attempt}`;
    const login = await write(client, 'post', '/auth/login', { email: 'somos@example.test', password }).expect(200);
    assert.equal(login.body.user.name, 'Nombre verificado');
    const me = (await client.get(root + '/auth/me').expect(200)).body.user;
    assert.equal(me.name, 'Nombre verificado');
    assert.equal(me.id, id);
    assert.equal(me.role, 'supervisor');
    const listed = (await f.admin.get(root + '/access/users').expect(200)).body.items.find(user => user.id === id);
    assert.equal(listed.name, 'Nombre verificado');
    assert.equal(listed.email, 'somos@example.test');
    assert.equal(listed.provider, 'somos');
    assert.equal(listed.active, true);
    const saved = f.state.users.find(user => user.id === id);
    assert.equal(saved.externalId, 42);
    assert.equal(saved.passwordHash, undefined);
    assert.equal(saved.name, f.person.name, 'conserva la sincronización del dato original');
    assert.equal(saved.accessHistory.length, 1);
  }
  await client.get(root + '/access/users').expect(403);
  await write(client, 'post', '/auth/login', { email: 'somos@example.test', password: 'incorrecta' }).expect(401);
  f.person.active = false;
  await client.get(root + '/auth/me').expect(401);
  await write(client, 'post', '/auth/login', { email: 'somos@example.test', password }).expect(403);
});

test('inactivar revoca sesiones y enlaces; reactivar no revive la sesión anterior', async () => {
  const f = await fixture();
  const result = await write(f.admin, 'post', '/access/users', { name: 'Usuario QA', email: 'qa@example.test', role: 'supervisor' }).expect(201);
  const id = result.body.user.id, client = request.agent(f.app);
  await write(client, 'post', '/auth/password/complete', { token: tokenFrom(result), password }).expect(200);
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password }).expect(200);
  const reset = await write(f.admin, 'post', `/access/users/${id}/password-link`, {}).expect(200);
  await write(f.admin, 'patch', `/access/users/${id}`, { active: false }).expect(200);
  await client.get(root + '/auth/me').expect(401);
  await write(client, 'post', '/auth/password/complete', { token: tokenFrom(reset), password }).expect(400);
  const before = f.calls;
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password }).expect(401);
  assert.equal(f.calls, before, 'no hay fallback a Somos al fallar una cuenta propia');
  await write(f.admin, 'patch', `/access/users/${id}`, { active: true }).expect(200);
  await client.get(root + '/auth/me').expect(401);
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password }).expect(200);
  await write(f.admin, 'patch', '/access/users/admin', { active: false }).expect(409);
  await write(f.admin, 'patch', '/access/users/admin', { role: 'supervisor' }).expect(409);
});

test('reset invalida el enlace previo, vence y revoca sesiones solo al completar; SMTP fallido ofrece enlace al administrador', async () => {
  const f = await fixture({ sent: false });
  const created = await write(f.admin, 'post', '/access/users', { name: 'Usuario QA', email: 'qa@example.test', role: 'supervisor' }).expect(201);
  assert.equal(created.body.setup.delivery, 'manual');
  const id = created.body.user.id, client = request.agent(f.app);
  const renewed = await write(f.admin, 'post', `/access/users/${id}/password-link`, {}).expect(200);
  await write(client, 'post', '/auth/password/complete', { token: tokenFrom(created), password }).expect(400);
  await f.store.transaction(state => { state.users.find(user => user.id === id).passwordSetup.expiresAt = '2020-01-01T00:00:00Z'; });
  await write(client, 'post', '/auth/password/complete', { token: tokenFrom(renewed), password }).expect(400);
  const fresh = await write(f.admin, 'post', `/access/users/${id}/password-link`, {}).expect(200);
  await write(client, 'post', '/auth/password/complete', { token: tokenFrom(fresh), password }).expect(200);
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password }).expect(200);
  const reset = await write(f.admin, 'post', `/access/users/${id}/password-link`, {}).expect(200);
  await client.get(root + '/auth/me').expect(200);
  await write(request(f.app), 'post', '/auth/password/complete', { token: tokenFrom(reset), password: password + '-nueva' }).expect(200);
  await client.get(root + '/auth/me').expect(401);
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password }).expect(401);
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password: password + '-nueva' }).expect(200);
  const listing = await f.admin.get(root + '/access/users').expect(200);
  assert.ok(!JSON.stringify(listing.body).includes('scrypt:'));
  assert.ok(!JSON.stringify(listing.body).includes('passwordSetup'));
  await write(client, 'post', `/access/users/${id}/password-link`, {}).expect(403);
});

test('recuperación responde igual para cuentas locales, Somos e inexistentes y jamás revela tokens', async () => {
  const f = await fixture();
  const replies = [];
  for (const email of ['admin@example.test', 'somos@example.test', 'inexistente@example.test']) {
    replies.push((await write(request(f.app), 'post', '/auth/password/request', { email }).expect(200)).body);
  }
  assert.deepEqual(replies[0], replies[1]); assert.deepEqual(replies[1], replies[2]);
  assert.deepEqual(Object.keys(replies[0]), ['message']);
  assert.equal(f.messages.length, 1);
});

test('dos altas simultáneas del mismo correo solo crean una cuenta', async () => {
  const f = await fixture();
  const body = { name: 'Usuario QA', email: 'qa@example.test', role: 'supervisor' };
  const results = await Promise.all([write(f.admin, 'post', '/access/users', body), write(f.admin, 'post', '/access/users', body)]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  assert.equal(f.state.users.filter(user => user.email === body.email).length, 1);
});

test('un cookie de Somos no bloquea ingreso o activación local cuando Somos cae', async () => {
  const f = await fixture({ external: true });
  const result = await write(f.admin, 'post', '/access/users', { name: 'Usuario QA', email: 'qa@example.test', role: 'supervisor' }).expect(201);
  const client = request.agent(f.app);
  await write(client, 'post', '/auth/login', { email: 'somos@example.test', password }).expect(200);
  f.breakSomos();
  await write(client, 'post', '/auth/password/complete', { token: tokenFrom(result), password }).expect(200);
  await write(client, 'post', '/auth/login', { email: 'qa@example.test', password }).expect(200);
  await client.get(root + '/auth/me').expect(200);
});


test('no se puede crear una cuenta que colisione con el correo reservado de una identidad existente', async () => {
  const f = await fixture({ external: true });
  await write(f.admin, 'post', '/access/users', { name: 'QA', email: 'somos3c-person-42@pulso.local', role: 'supervisor' }).expect(409);
  assert.equal(f.state.users.find(user => user.id === 'somos3c-person:42').externalId, 42);
});

test('un enlace solo puede consumirse una vez incluso en solicitudes concurrentes', async () => {
  const f = await fixture();
  const result = await write(f.admin, 'post', '/access/users', { name: 'Usuario QA', email: 'qa@example.test', role: 'supervisor' }).expect(201);
  const body = { token: tokenFrom(result), password };
  const responses = await Promise.all([write(request(f.app), 'post', '/auth/password/complete', body), write(request(f.app), 'post', '/auth/password/complete', body)]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 400]);
});

test('los ingresos correctos no agotan el límite compartido por usuarios de una misma red', async () => {
  const f = await fixture();
  for (let i = 0; i < 12; i++) await write(request(f.app), 'post', '/auth/login', { email: 'admin@example.test', password }).expect(200);
});
