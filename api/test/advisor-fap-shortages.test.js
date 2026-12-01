import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import request from 'supertest';
import { mountAdvisorMappingRoutes } from '../src/advisor-mapping-routes.js';
import { GatewayApiClient } from '../src/services/gatewayApiClient.js';
import { readAdvisorFapShortages, verifyAdvisorFapWindow } from '../src/services/advisor-fap-shortages.js';

const date = '2026-11-30';
const id = '30000000-0000-4000-8000-000000000001';
const mapping = { id, atomAdvisorId: '7', country: 'HN', faUsername: 'TEST.USER', active: true };
const env = {
  GATEWAY_BASE_URL: 'https://gateway.example.invalid',
  GATEWAY_PORTAL_KEY: 'portal-pulso',
  AGENT_SHARED_TOKEN: 'synthetic-gateway-token-only-for-tests',
};
const sample = {
  recordId: '001', enteredAt: '2026-11-30 14:02:00', unit: 'FA', branch: '003', regionalProductCode: '004',
  product: 'Producto sintético', reason: 'Razón de prueba', action: null, username: 'TEST.USER', userKey: '0009',
};
const response = { columns: Object.keys(sample), rows: [sample], row_count: 1, truncated: false };

function fixture(payload = response, toolStatus = 'active') {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/v1/tools')) return Response.json({ tools: [{ key: 'onelake', status: toolStatus }] });
    return Response.json({ ok: true, tool_key: 'onelake', method: 'POST', path: '/query', request_uuid: 'req-sample',
      upstream_status_code: 200, response: payload });
  };
  return { calls, fetchImpl };
}

test('consulta por alias cuando falta la clave y devuelve el registro, la unidad y la clave observada', async () => {
  const { calls, fetchImpl } = fixture({ ...response, rows: [sample, sample], row_count: 2 });
  const result = await readAdvisorFapShortages({ mapping, date, unit: 'fa', env, fetchImpl });
  assert.deepEqual(result, {
    date, matchBy: 'alias', items: [sample], observedUnits: ['FA'], observedFaUserKey: '0009',
    ambiguous: false, truncated: false, requestId: 'req-sample',
  });
  assert.deepEqual(calls.map(call => [new URL(call.url).pathname, call.options.method]), [
    ['/v1/tools', 'GET'], ['/v1/tools/onelake/invoke', 'POST'],
  ]);
  assert.equal(calls[1].options.headers['X-Gateway-Token'], env.AGENT_SHARED_TOKEN);
  assert.equal(calls[1].options.redirect, 'error');
  assert.doesNotMatch(calls[1].options.body, /synthetic-gateway-token/);
  const { body, path, portal_key: portal } = JSON.parse(calls[1].options.body);
  assert.equal(path, '/query');
  assert.equal(portal, 'portal-pulso');
  assert.match(body.query, /FROM faltantes/);
  assert.match(body.query, /TRY_CAST\(fecha AS DATE\) = DATE '2026-11-30'/);
  assert.match(body.query, /LOWER\(TRIM\(CAST\(usuario_ingreso AS VARCHAR\)\)\) = LOWER\('TEST\.USER'\)/);
  assert.match(body.query, /UPPER\(TRIM\(CAST\(codigo_unidad_negocio AS VARCHAR\)\)\) = 'FA'/);
  assert.equal(body.max_rows, 100);
});

test('usa la clave guardada, conserva ceros a la izquierda y valida el alcance de la respuesta', async () => {
  const differentAlias = { ...sample, username: 'UPDATED.USER' };
  const { calls, fetchImpl } = fixture({ ...response, rows: [differentAlias] });
  const result = await readAdvisorFapShortages({ mapping: { ...mapping, faUserKey: '0009' }, date, env, fetchImpl });
  assert.equal(result.matchBy, 'key');
  assert.equal(result.observedFaUserKey, null);
  assert.match(JSON.parse(calls[1].options.body).body.query, /TRIM\(CAST\(key_codigo_usuario AS VARCHAR\)\) = '0009'/);
  await assert.rejects(readAdvisorFapShortages({ mapping, date, env, fetchImpl }), { code: 'INVALID_FAP_RESPONSE' });
  const wrongUnit = fixture();
  await assert.rejects(readAdvisorFapShortages({ mapping, date, unit: 'CR', env, fetchImpl: wrongUnit.fetchImpl }), { code: 'INVALID_FAP_RESPONSE' });
});

test('distingue resultados ambiguos, truncados y vacíos sin inferir una omisión', async () => {
  const cases = [
    [{ ...response, rows: [sample, { ...sample, unit: 'CR' }], row_count: 2 }, true, false],
    [{ ...response, rows: [sample, { ...sample, userKey: '0020' }], row_count: 2 }, true, false],
    [{ ...response, rows: [sample, { ...sample, userKey: null }], row_count: 2 }, false, false],
    [{ ...response, truncated: true }, false, true],
    [{ ...response, rows: [], row_count: 0 }, false, false],
  ];
  for (const [payload, ambiguous, truncated] of cases) {
    const { fetchImpl } = fixture(payload);
    const result = await readAdvisorFapShortages({ mapping, date, env, fetchImpl });
    assert.equal(result.ambiguous, ambiguous);
    assert.equal(result.truncated, truncated);
    assert.equal(result.observedFaUserKey, null);
    assert.equal(Object.hasOwn(result, 'flag'), false);
  }
});

test('valida fechas y unidades antes de consultar y conserva las comillas en los alias', async () => {
  const { calls, fetchImpl } = fixture();
  await assert.rejects(readAdvisorFapShortages({ mapping, date: '2026-11-31', env, fetchImpl }), { name: 'ZodError' });
  await assert.rejects(readAdvisorFapShortages({ mapping, date, unit: "' ;", env, fetchImpl }), { name: 'ZodError' });
  assert.equal(calls.length, 0);
  const name = "TEST.O'NAME";
  const quoted = fixture({ ...response, rows: [{ ...sample, username: name }] });
  await readAdvisorFapShortages({ mapping: { ...mapping, faUsername: name }, date, env, fetchImpl: quoted.fetchImpl });
  assert.match(JSON.parse(quoted.calls[1].options.body).body.query, /LOWER\('TEST\.O''NAME'\)/);
});

test('OneLake requiere una herramienta activa y solo permite POST /query para ella', async () => {
  const { calls, fetchImpl } = fixture(response, 'inactive');
  await assert.rejects(readAdvisorFapShortages({ mapping, date, env, fetchImpl }), { code: 'ONELAKE_UNAVAILABLE' });
  const client = new GatewayApiClient({ baseUrl: env.GATEWAY_BASE_URL, token: env.AGENT_SHARED_TOKEN, portalKey: env.GATEWAY_PORTAL_KEY, fetchImpl });
  await assert.rejects(client.invoke({ toolKey: 'other', method: 'POST', path: '/query' }), { code: 'AI_CONFIGURATION' });
  await assert.rejects(client.invoke({ toolKey: 'onelake', method: 'POST', path: '/v1/chat/completions' }), { code: 'AI_CONFIGURATION' });
  assert.equal(calls.length, 1);
});

test('la ruta solo consulta el vínculo activo guardado y evita cachear la respuesta', async () => {
  const app = express();
  const consulted = [];
  let current = mapping;
  mountAdvisorMappingRoutes(app, '/api', {
    config: { demo: false }, store: { advisorMappings: { find: async () => current }, readAtomAdvisors: async () => [] },
    requireAdmin(req, res, next) { if (req.get('x-test-role') !== 'admin') return res.sendStatus(403); next(); },
    readFap: async input => { consulted.push(input); return { items: [], requestId: 'req-sample' }; },
  });
  app.use((error, _req, res, _next) => res.status(error.status || 422).json({ code: error.code }));
  const path = `/api/advisor-mappings/${id}/fap-shortages?date=${date}&unit=FA`;
  await request(app).get(path).expect(403);
  current = { ...mapping, active: false };
  await request(app).get(path).set('x-test-role', 'admin').expect(409);
  assert.equal(consulted.length, 0);
  current = mapping;
  await request(app).get(path).set('x-test-role', 'admin').expect('Cache-Control', 'no-store').expect(200);
  assert.deepEqual(consulted, [{ mapping, date, unit: 'FA' }]);
});

const windowInput = { reportedAt: '2026-11-28T08:02:00-06:00', unit: 'FA', branch: '003', regionalProductCode: '004' };
const enteredOnTime = { ...sample, enteredAt: '2026-11-30 14:02:00.000000+00' };
const withKey = { ...mapping, faUserKey: '0009' };

test('verifica 48 horas desde el mensaje y acepta un registro en el límite exacto', async () => {
  const { calls, fetchImpl } = fixture({ ...response, rows: [enteredOnTime] });
  const result = await verifyAdvisorFapWindow({ mapping: withKey, input: windowInput, env, fetchImpl });
  assert.deepEqual(result, {
    status: 'registrado', reason: null, from: '2026-11-28T14:02:00.000Z', through: '2026-11-30T14:02:00.000Z',
    matches: [enteredOnTime], requestId: 'req-sample',
  });
  const { body } = JSON.parse(calls[1].options.body);
  assert.match(body.query, /TRIM\(CAST\(key_codigo_usuario AS VARCHAR\)\) = '0009'/);
  assert.match(body.query, /TRIM\(CAST\(codigo_sucursal AS VARCHAR\)\)\) = '003'/);
  assert.match(body.query, /TRIM\(CAST\(codigo_producto_regional AS VARCHAR\)\) = '004'/);
  assert.doesNotMatch(body.query, /TRY_CAST\(fecha AS DATE\)/);
});

test('una consulta sin coincidencias, con identidad ambigua o sin hora verificable queda pendiente', async () => {
  for (const [rows, advisor, truncated, reason] of [
    [[], withKey, false, 'cobertura_de_bi_sin_confirmar'],
    [[{ ...enteredOnTime, enteredAt: '2026-11-30 14:02:01+00' }], withKey, false, 'cobertura_de_bi_sin_confirmar'],
    [[{ ...enteredOnTime, enteredAt: '2026-11-28 14:01:59+00' }], withKey, false, 'cobertura_de_bi_sin_confirmar'],
    [[sample], withKey, false, 'hora_de_ingreso_sin_verificar'],
    [[enteredOnTime], mapping, false, 'clave_de_fa_sin_verificar'],
    [[enteredOnTime, { ...enteredOnTime, recordId: '002' }], withKey, false, 'varias_coincidencias'],
    [[enteredOnTime], withKey, true, 'consulta_truncada'],
  ]) {
    const { fetchImpl } = fixture({ ...response, rows, row_count: rows.length, truncated });
    const result = await verifyAdvisorFapWindow({ mapping: advisor, input: windowInput, env, fetchImpl });
    assert.equal(result.status, 'pendiente');
    assert.equal(result.reason, reason);
    assert.equal(Object.hasOwn(result, 'flag'), false);
  }
});

test('la verificación rechaza filas de otro producto y un inicio sin desplazamiento UTC', async () => {
  const { calls, fetchImpl } = fixture({ ...response, rows: [{ ...enteredOnTime, regionalProductCode: '04' }] });
  await assert.rejects(verifyAdvisorFapWindow({
    mapping: withKey, input: { ...windowInput, reportedAt: '2026-11-28T08:02:00' }, env, fetchImpl,
  }), { name: 'ZodError' });
  assert.equal(calls.length, 0);
  await assert.rejects(verifyAdvisorFapWindow({ mapping: withKey, input: windowInput, env, fetchImpl }),
    { code: 'INVALID_FAP_RESPONSE' });
});

test('la verificación de 48 horas está reservada a administradores y usa el vínculo activo', async () => {
  const app = express();
  const consulted = [];
  let current = { ...withKey, active: false };
  mountAdvisorMappingRoutes(app, '/api', {
    config: { demo: false }, store: { advisorMappings: { find: async () => current }, readAtomAdvisors: async () => [] },
    requireAdmin(req, res, next) { if (req.get('x-test-role') !== 'admin') return res.sendStatus(403); next(); },
    verifyFap: async input => { consulted.push(input); return { status: 'pendiente' }; },
  });
  app.use((error, _req, res, _next) => res.status(error.status || 422).json({ code: error.code }));
  const endpoint = `/api/advisor-mappings/${id}/fap-shortage-window`;
  await request(app).get(endpoint).query(windowInput).expect(403);
  await request(app).get(endpoint).query(windowInput).set('x-test-role', 'admin').expect(409);
  current = withKey;
  await request(app).get(endpoint).query(windowInput).set('x-test-role', 'admin').expect('Cache-Control', 'no-store').expect(200);
  assert.deepEqual(consulted, [{ mapping: withKey, input: windowInput }]);
});
