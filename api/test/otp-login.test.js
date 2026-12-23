import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createState } from '../src/data/seed.js';
import { hashPassword } from '../src/auth.js';
import { Somos3cPersonIdentity } from '../src/identity.js';

const base = '/pulsoAtom/api';
const origin = 'https://pulso.example.test';
const local = 'qa@example.test';
const email = 'laboral@example.test';
const password = 'synthetic-qa-password';
const post = (client, path, data) => client.post(base + path).set('Origin', origin).send(data);

function fixture({ demo = false, send = async () => ({ success: true }) } = {}) {
  let state = createState(false);
  state.users.push(
    { id: 'qa', email: local, active: true, name: 'QA', role: 'admin', passwordHash: hashPassword(password) },
    { id: 'somos3c-person:42', externalId: 42, externalGrant: true, active: true, email: 'somos3c-person-42@pulso.local', name: 'Persona', role: 'supervisor' },
    { id: 'new', email: 'new@example.test', active: true, name: 'Nueva', role: 'supervisor' },
  );
  let queue = Promise.resolve();
  const store = {
    read: async () => structuredClone(state),
    authenticationTransaction(fn) {
      const job = queue.then(async () => {
        const draft = structuredClone(state);
        const result = await fn(draft);
        state = draft;
        return result;
      });
      queue = job.catch(() => {});
      return job;
    },
  };
  const person = { id: 42, institutionalEmail: email, active: 1, name: 'Persona QA' };
  const identity = Object.create(Somos3cPersonIdentity.prototype);
  const queries = [];
  Object.assign(identity, { mode: 'person-email', table: 'people', pool: { async execute(sql, [identifier]) {
    queries.push(sql);
    if (identifier === 'duplicado@example.test') return [[person, person]];
    return [[email, 'personal@example.test', 42].includes(identifier) ? [person] : []];
  } } });
  const messages = [];
  const mail = { async sendMail(message) { messages.push(message); return send(message); } };
  const config = { origin, demo, sessionHours: 8, basePath: '/pulsoAtom', timezone: 'America/Tegucigalpa' };
  const app = createApp(store, config, { configured: false }, identity, { mail });
  const client = request.agent(app);
  async function issue(address = email) {
    const result = await post(client, '/auth/otp/request', { email: address }).expect(202).expect('Cache-Control', 'no-store');
    await setImmediate(); // The directory and mail test doubles only use microtasks.
    return result.body;
  }
  const code = () => messages.at(-1).text.match(/\b\d{6}\b/)[0];
  const verify = (value, address = email) => post(client, '/auth/otp/verify', { email: address, code: value });
  return { app, client, messages, person, queries, issue, verify, code, get state() { return state; }, get external() { return state.users[1]; } };
}

test('Somos sin clave y con permiso ingresa por su correo institucional, sin crear usuarios ni modificar claves', async () => {
  const f = fixture();
  const reply = await f.issue('  LABORAL@example.test ');
  assert.deepEqual(Object.keys(reply), ['message']);
  assert.equal(f.messages[0].to, email);
  assert.match(f.messages[0].text, /5 minutos/);
  assert.ok(f.external.loginOtp.digest);
  assert.equal(f.external.loginOtp.code, undefined);
  assert.equal(f.state.sessions.length, 0);
  const result = await f.verify(f.code()).expect(200);
  assert.deepEqual(Object.keys(result.body.user).sort(), ['email', 'id', 'name', 'role']);
  assert.match(result.headers['set-cookie'][0], /HttpOnly/);
  assert.equal(f.external.loginOtp, undefined);
  assert.equal(f.external.loginEmail, email);
  assert.equal(f.external.passwordHash, undefined);
  assert.equal(f.state.users.length, 3);
  assert.equal((await f.client.get(base + '/auth/me').expect(200)).body.user.role, 'supervisor');
  assert.ok(f.queries.every(sql => !/Credenciales/.test(sql)));
  await f.verify(f.code()).expect(401);
  f.person.active = 0;
  await f.client.get(base + '/auth/me').expect(401);
});

test('el mismo mensaje cubre cuenta inexistente, alias, ambigüedad, falta de permiso, baja y reenvío inmediato', async () => {
  const f = fixture();
  const reply = await f.issue(local);
  for (const address of [local, 'nadie@example.test', 'personal@example.test', 'duplicado@example.test', f.external.email]) {
    assert.deepEqual(await f.issue(address), reply);
  }
  f.person.institutionalEmail = 'labóral@example.test';
  assert.deepEqual(await f.issue(), reply);
  f.person.institutionalEmail = email;
  f.external.externalGrant = false;
  assert.deepEqual(await f.issue(), reply);
  f.external.externalGrant = true;
  f.external.active = false;
  assert.deepEqual(await f.issue(), reply);
  f.external.active = true;
  f.person.active = 0;
  assert.deepEqual(await f.issue(), reply);
  assert.equal(f.messages.length, 1);
  assert.equal(f.state.sessions.length, 0);
});

test('el código local no sustituye la contraseña y solo una solicitud concurrente abre sesión', async () => {
  const f = fixture();
  await Promise.all([f.issue(local), f.issue(local)]);
  assert.equal(f.messages.length, 1);
  const responses = await Promise.all([f.verify(f.code(), local), f.verify(f.code(), local)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 401]);
  assert.equal(f.state.sessions.length, 1);
  await post(f.client, '/auth/login', { email: local, password }).expect(200);
  await f.issue('new@example.test');
  const list = await f.client.get(base + '/access/users').expect(200);
  assert.doesNotMatch(JSON.stringify(list.body), /digest|nonce|loginOtp|otpRequests|attemptsLeft/);
  assert.equal(list.body.items.at(-1).lastOtpDelivery.status, 'accepted');
  await f.verify(f.code(), 'new@example.test').expect(200);
  assert.ok(f.state.users.at(-1).otpVerifiedAt);
  assert.equal(f.state.users.at(-1).passwordHash, undefined);
});

test('cinco errores agotan el código y no se puede usar en otra cuenta', async () => {
  const f = fixture();
  await f.issue();
  const code = f.code();
  const other = code === '000000' ? '000001' : '000000';
  await f.verify(code, local).expect(401);
  for (let i = 0; i < 5; i++) await f.verify(other).expect(401);
  assert.equal(f.external.loginOtp, undefined);
  await f.verify(code).expect(401);
  assert.equal(f.state.sessions.length, 0);
});

test('caducidad, reemplazo y cuota de cinco envíos en quince minutos', async () => {
  const f = fixture();
  await f.issue();
  const previous = f.external.loginOtp.digest;
  const first = f.code();
  f.external.otpRequests[0] -= 61_000;
  await f.issue();
  assert.notEqual(f.external.loginOtp.digest, previous);
  if (first !== f.code()) await f.verify(first).expect(401);
  f.external.loginOtp.expiresAt = Date.now() - 1;
  await f.verify(f.code()).expect(401);
  for (let i = 0; i < 5; i++) {
    f.external.otpRequests = f.external.otpRequests.map(at => at - 61_000);
    await f.issue();
  }
  assert.equal(f.messages.length, 5);
  assert.equal(f.state.sessions.length, 0);
});

test('permisos y titularidad se vuelven a comprobar al validar', async () => {
  const f = fixture();
  await f.issue();
  f.person.institutionalEmail = 'nuevo@example.test';
  await f.verify(f.code()).expect(401);
  f.person.institutionalEmail = email;
  f.person.active = 0;
  await f.verify(f.code()).expect(401);
  f.person.active = 1;
  f.external.externalGrant = false;
  await f.verify(f.code()).expect(401);
  f.external.externalGrant = true;
  await post(f.client, '/auth/login', { email: local, password }).expect(200);
  for (const active of [false, true]) {
    await f.client.patch(base + '/access/users/' + encodeURIComponent(f.external.id)).set('Origin', origin).send({ active }).expect(200);
  }
  await f.verify(f.code()).expect(401);
  assert.equal(f.external.loginOtp, undefined);
});

test('si TD rechaza o falla no queda un código válido y el administrador ve el estado sin detalles privados', async () => {
  for (const send of [async () => ({ success: false }), async () => { throw new Error('detalle privado'); }]) {
    const f = fixture({ send });
    assert.deepEqual(await f.issue(), await f.issue('ausente@example.test'));
    await f.verify(f.code()).expect(401);
    assert.equal(f.external.loginOtp, undefined);
    await post(f.client, '/auth/login', { email: local, password }).expect(200);
    const list = await f.client.get(base + '/access/users').expect(200);
    assert.equal(list.body.items[1].lastOtpDelivery.status, 'failed');
    assert.doesNotMatch(JSON.stringify(list.body), /detalle privado/);
  }
});

test('una respuesta tardía del correo no reactiva un código revocado', async () => {
  let finish;
  const f = fixture({ send: () => new Promise(resolve => { finish = resolve; }) });
  await f.issue();
  assert.equal(f.external.lastOtpDelivery.status, 'pending');
  await f.verify(f.code()).expect(401);
  delete f.external.loginOtp;
  finish({ success: true });
  await setImmediate();
  assert.equal(f.external.loginOtp, undefined);
  await f.verify(f.code()).expect(401);
});

test('las rutas exigen modo real, origen autorizado, correo y seis dígitos', async () => {
  const f = fixture();
  await post(f.client, '/auth/otp/request', { email: 'malo' }).expect(422);
  await f.client.post(base + '/auth/otp/request').set('Origin', 'https://otro.example.test').send({ email }).expect(403);
  await f.verify('12345a').expect(422);
  await f.verify(123456).expect(422);
  const demo = fixture({ demo: true });
  await post(demo.client, '/auth/otp/request', { email }).expect(409);
  await demo.verify('123456').expect(409);
  assert.equal(demo.messages.length, 0);
});

test('definir una contraseña invalida el código pendiente, sin impedir la entrada con la nueva clave', async () => {
  const f = fixture();
  await post(f.client, '/auth/login', { email: local, password }).expect(200);
  const link = await post(f.client, '/access/users/new/password-link', {}).expect(200);
  const token = new URLSearchParams(new URL(link.body.setup.url).hash.slice(1)).get('token');
  const address = 'new@example.test';
  await f.issue(address);
  await post(f.client, '/auth/password/complete', { token, password }).expect(200);
  await f.verify(f.code(), address).expect(401);
  await post(f.client, '/auth/login', { email: address, password }).expect(200);
});

test('los dos límites de red son independientes y no bloquean el ingreso alternativo', async () => {
  const f = fixture();
  for (let i = 0; i < 60; i++) await f.issue('ausente@example.test');
  await post(f.client, '/auth/otp/request', { email }).expect(429);
  await f.verify('123456').expect(401);
  await post(f.client, '/auth/login', { email: local, password }).expect(200);
  assert.equal(f.messages.length, 0);
});
