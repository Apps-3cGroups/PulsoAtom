import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let dom, h, act, createRoot, Access, PortalContext, App, ConfigProvider, root;
const originalFetch = globalThis.fetch;
const requests = [];
const existing = Array.from({ length: 11 }, (_, index) => ({
  id: `somos3c-person:${index + 1}`, externalId: index + 1, name: `Usuario ${index + 1}`, email: `user${index+1}@example.test`, provider: 'local', role: 'supervisor', active: true,
}));
const added = { id: 'local-12', name: 'Nuevo usuario', email: 'nuevo@example.test', provider: 'local', pendingActivation: true, role: 'supervisor', active: true };
const json = (value, status = 200) => Response.json(value, { status });
let mutate;

before(async () => {
  dom = new JSDOM('<!doctype html><html><body><main id="test"></main></body></html>', { url: 'http://localhost/pulsoAtom/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLBodyElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'SVGElement', 'ShadowRoot', 'Node', 'MutationObserver', 'FormData']) globalThis[key] = dom.window[key];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.getComputedStyle = element => dom.window.getComputedStyle(element);
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  globalThis.MessageChannel = dom.window.MessageChannel;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.matchMedia = query => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  ({ createElement: h, act } = await import('react'));
  ({ createRoot } = await import('react-dom/client'));
  ({ App, ConfigProvider } = await import('antd'));
  const require = createRequire(import.meta.url);
  const folder = await mkdtemp(join(tmpdir(), 'pulso-access-'));
  try {
    const { outputFiles } = await build({
      stdin: {
        contents: "export { default as Access } from './pages/Access.jsx'; export { PortalContext } from './hooks.js';",
        resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      },
      bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' },
      plugins: [{ name: 'packages', setup(builder) {
        builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
      } }],
    });
    const entry = join(folder, 'access.mjs');
    await writeFile(entry, outputFiles[0].text);
    ({ Access, PortalContext } = await import(pathToFileURL(entry).href));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  globalThis.fetch = async (url, options) => {
    const path = new URL(url, 'http://localhost').pathname.split('/access/')[1];
    const method = options.method;
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ path, method, body });
    if (method === 'GET' && path === 'users') return json({ items: existing });
    if (method === 'GET' && path === 'appearance') return json({ appearance: { fontScale: 1, version: 1 } });
    if (method === 'POST' && path === 'lookup') return json({ user: { id: 12, name: added.name, username: body.username, active: true } });
    return mutate({ path, method, body });
  };
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = null; requests.length = 0;
});
after(() => { globalThis.fetch = originalFetch; dom?.window.close(); });

async function render() {
  root = createRoot(document.querySelector('#test'));
  await act(async () => root.render(h(ConfigProvider, { theme: { token: { motion: false } } }, h(App, null,
    h(PortalContext.Provider, { value: { user: { id: 'admin', role: 'admin' }, bootstrap: { mode: 'real' } } }, h(Access))))));
}

const listReads = () => requests.filter(r => r.path === 'users' && r.method === 'GET').length;
const button = (text, parent = document) => [...parent.querySelectorAll('button')].find(el => el.textContent.trim() === text);
const row = name => [...document.querySelectorAll('.ant-table-tbody tr')].find(el => el.querySelector('td b')?.textContent === name);
const click = element => {
  assert.ok(element);
  return act(async () => element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
};

async function fill(input, value) {
  assert.ok(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('alta local muestra el usuario pendiente y el enlace si falla el correo, sin recargar la tabla', async () => {
  let finish;
  mutate = () => new Promise(resolve => { finish = resolve; });
  await render();
  const form = document.querySelector('.access-create form');
  await fill(form.querySelector('input[id$="name"]'), 'Nuevo usuario');
  await fill(form.querySelector('input[id$="email"]'), 'nuevo@example.test');
  await act(async () => {
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 30));
  });
  assert.deepEqual(requests.at(-1), { path: 'users', method: 'POST', body: { name: 'Nuevo usuario', email: 'nuevo@example.test', role: 'supervisor' } });
  assert.equal(form.querySelector('input').disabled, true);
  assert.equal(button('Inactivar', row('Usuario 1')).disabled, false);
  await act(async () => finish(json({ user: added, setup: { url: 'https://example.test/pulsoAtom/activar-clave#token=synthetic', expiresAt: '2026-12-10T16:00:00Z', delivery: 'manual' } }, 201)));
  assert.ok(row('Nuevo usuario'));
  assert.match(row('Nuevo usuario').textContent, /Pendiente de activación/);
  assert.match(document.querySelector('.ant-modal-content').textContent, /no se pudo enviar el correo/);
  assert.match(document.querySelector('.ant-modal-content').textContent, /activar-clave#token=synthetic/);
  assert.match(document.querySelector('.table-panel-head').textContent, /12 registros/);
  assert.equal(listReads(), 1);
});

test('editar, inactivar y activar mantienen la tabla; un error conserva el rol anterior', async () => {
  let fail = true;
  mutate = ({ body }) => fail ? json({ error: { message: 'No se pudo guardar.' } }, 503) : json({ user: { ...existing[0], ...body } });
  await render();
  await click(button('Editar', row('Usuario 1')));
  await click(document.querySelector('.ant-modal .ant-select-selector'));
  await click([...document.querySelectorAll('.ant-select-item-option')].find(el => el.textContent === 'Administrador'));
  await click(button('Guardar', document.querySelector('.ant-modal')));
  assert.match(document.querySelector('.ant-alert-error').textContent, /No se pudo guardar/);
  assert.match(row('Usuario 1').textContent, /Supervisor/);
  fail = false;
  await click(button('Guardar', document.querySelector('.ant-modal')));
  assert.match(row('Usuario 1').textContent, /Administrador/);
  const updated = { ...existing[0], role: 'admin' };
  mutate = ({ body }) => json({ user: { ...updated, ...body } });
  await click(button('Inactivar', row('Usuario 1')));
  await click(button('Inactivar', document.querySelector('.ant-popconfirm')));
  assert.match(row('Usuario 1').textContent, /Inactivo/);
  await click(button('Activar', row('Usuario 1')));
  assert.match(row('Usuario 1').textContent, /Activo/);
  assert.equal(listReads(), 1);
});
