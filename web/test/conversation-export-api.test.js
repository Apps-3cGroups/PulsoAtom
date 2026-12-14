import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/services/api.js';

test('Excel download uses the authenticated API and returns the workbook bytes', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/pulsoAtom/api/conversations/exports/test/file');
    assert.equal(options.credentials, 'same-origin');
    return new Response('workbook bytes', { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
  });
  const blob = await api('/conversations/exports/test/file', { responseType: 'xlsx' });
  assert.ok(blob instanceof Blob); assert.equal(await blob.text(), 'workbook bytes');
});

test('Excel download rejects an HTML proxy response and preserves structured API errors', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>Login</html>', { headers: { 'content-type': 'text/html' } }));
  await assert.rejects(api('/conversations/exports/test/file', { responseType: 'xlsx' }), { code: 'INVALID_RESPONSE' });
  globalThis.fetch = async () => Response.json({ error: { code: 'EXPORT_NOT_FOUND', message: 'Genera un archivo nuevo.' } }, { status: 404 });
  await assert.rejects(api('/conversations/exports/test/file', { responseType: 'xlsx' }), { code: 'EXPORT_NOT_FOUND', status: 404 });
});

test('an expired session during download triggers the existing login flow', async t => {
  const previous = globalThis.window, events = [];
  globalThis.window = { dispatchEvent: event => events.push(event.type) };
  t.after(() => { globalThis.window = previous; });
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'Sesión expirada' } }, { status: 401 }));
  await assert.rejects(api('/conversations/exports/test/file', { responseType: 'xlsx' }), { status: 401 });
  assert.deepEqual(events, ['pulso:unauthorized']);
});
