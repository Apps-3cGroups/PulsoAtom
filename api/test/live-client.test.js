import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPulsoLiveClient, PulsoError } from '../../docs/examples/pulso-live-client.mjs';

test('generador entrega permisos automáticos sin conceder revisiones manuales', () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/create-integration-credentials.js', import.meta.url)),
    'automatic-test', 'HN'], { encoding: 'utf8' });
  const clients = JSON.parse(output.match(/^PULSO_INTEGRATION_CLIENTS='(.+)'$/m)[1]);
  assert.deepEqual(clients[0].scopes, ['catalog:read', 'flags:read', 'evaluations:write', 'live:write']);
});

test('cliente de ejemplo envía la instantánea y conserva clave/cuerpo al reintentar una respuesta perdida', async () => {
  const requests = [];
  const client = createPulsoLiveClient({ baseUrl: 'http://127.0.0.1:4001/pulsoAtom/api/integrations/v1', token: 'synthetic-test-token',
    async fetchImpl(url, options) {
      requests.push({ url, options });
      if (requests.length === 1) throw new Error('Respuesta perdida');
      return Response.json({ conversation: { id: 'live-test' }, replayed: true });
    } });
  const input = { externalId: 'chat-1', revision: 1 };
  const result = await client.sendSnapshot(input, { idempotencyKey: 'saved-uuid' });
  assert.equal(result.replayed, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.body, requests[1].options.body);
  assert.equal(requests[1].options.headers['Idempotency-Key'], 'saved-uuid');
  assert.equal(requests[1].options.headers.Authorization, 'Bearer synthetic-test-token');
  assert.ok(requests[1].url.endsWith('/live/conversations'));
});

test('cliente automático no reintenta conflictos ni consulta sin identidad o envía sin clave persistida', async () => {
  let calls = 0;
  const client = createPulsoLiveClient({ baseUrl: 'http://127.0.0.1/pulsoAtom/api/integrations/v1', token: 'synthetic', async fetchImpl() {
    calls++; return Response.json({ error: { code: 'VERSION_CONFLICT', message: 'Recargar.' } }, { status: 409 });
  } });
  await assert.rejects(client.sendSnapshot({}, { idempotencyKey: 'key' }), e => e instanceof PulsoError && e.code === 'VERSION_CONFLICT');
  assert.equal(calls, 1);
  await assert.rejects(client.sendSnapshot({}, {}), /Idempotency-Key/);
  assert.throws(() => client.flags('chat', {}), /usuario/);
  assert.equal(client.review, undefined);
});

test('feed del ejemplo avanza el cursor después de entregar la página y admite cancelación', async () => {
  const urls = [], controller = new AbortController();
  const client = createPulsoLiveClient({ baseUrl: 'http://127.0.0.1/pulsoAtom/api/integrations/v1', token: 'synthetic', async fetchImpl(url) {
    urls.push(url); return Response.json({ events: [], nextCursor: urls.length + 10, hasMore: false });
  } });
  const iterator = client.watchChanges({ cursor: 9, signal: controller.signal });
  assert.equal((await iterator.next()).value.nextCursor, 11);
  assert.equal(urls.length, 1);
  assert.ok(urls[0].includes('after=9'));
  await iterator.next();
  assert.ok(urls[1].includes('after=11'));
  controller.abort();
  assert.equal((await iterator.next()).done, true);
});
