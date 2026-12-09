import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let dom, App, h, act, createRoot, BrowserRouter, root;
let sessionUser, rejectLogin, requests;
const user = { id: 'qa', role: 'admin' };
const originalFetch = globalThis.fetch;

before(async () => {
  dom = new JSDOM('<!doctype html><html><body><main id="test"></main></body></html>', {
    url: 'http://localhost/pulsoAtom/', pretendToBeVisual: true,
  });
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'SVGElement', 'ShadowRoot', 'Node', 'MutationObserver', 'Event']) globalThis[key] = dom.window[key];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.getComputedStyle = element => dom.window.getComputedStyle(element);
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  globalThis.MessageChannel = dom.window.MessageChannel;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  window.scrollTo = () => {};
  window.matchMedia = media => ({ matches: false, media, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  ({ createElement: h, act } = await import('react'));
  ({ createRoot } = await import('react-dom/client'));
  ({ BrowserRouter } = await import('react-router-dom'));
  const require = createRequire(import.meta.url), folder = await mkdtemp(join(tmpdir(), 'pulso-login-'));
  try {
    const result = await build({
      entryPoints: [fileURLToPath(new URL('../src/App.jsx', import.meta.url))],
      bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' },
      define: { 'import.meta.env.VITE_BASE_PATH': '"/pulsoAtom"', 'import.meta.env.VITE_API_BASE_URL': '"/pulsoAtom/api"' },
      plugins: [{ name: 'test-routes', setup(builder) {
        // Keep App, Login and Portal real; the destination only needs to expose
        // the router location, without fetching unrelated page data.
        builder.onResolve({ filter: /^\.\/routes$/ }, () => ({ path: 'routes', namespace: 'test-routes' }));
        builder.onLoad({ filter: /.*/, namespace: 'test-routes' }, () => ({
          contents: 'import {createElement} from "react"; import {useLocation} from "react-router-dom"; export default function Routes(){ const l=useLocation(); return createElement("output", {"data-testid":"destination"}, l.pathname+l.search+l.hash); }',
        }));
      } }, { name: 'packages', setup(builder) {
        builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
      } }],
    });
    const file = join(folder, 'app.mjs'); await writeFile(file, result.outputFiles[0].text);
    ({ default: App } = await import(pathToFileURL(file).href));
  } finally { await rm(folder, { recursive: true, force: true }); }
});
afterEach(async () => { if (root) await act(async () => root.unmount()); root = null; });
after(() => { globalThis.fetch = originalFetch; dom?.window.close(); });

async function render(path, { restored = false, fail = false } = {}) {
  window.history.replaceState(null, '', path);
  sessionUser = restored ? user : null; rejectLogin = fail; requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, window.location.origin).pathname;
    requests.push({ path, method: options.method, body: options.body ? JSON.parse(options.body) : undefined });
    let status = 200, data;
    if (path.endsWith('/meta')) data = { mode: 'real', authMode: 'somos3c-email', appearance: { fontScale: 1 } };
    else if (path.endsWith('/auth/me')) { status = sessionUser ? 200 : 401; data = { user: sessionUser }; }
    else if (path.endsWith('/auth/login')) {
      status = rejectLogin ? 401 : 200;
      data = rejectLogin ? { error: { message: 'Credenciales inválidas' } } : { user };
    } else if (path.endsWith('/auth/password/complete')) data = { message: 'Contraseña guardada.' };
    else if (path.endsWith('/auth/password/request')) data = { message: 'Si tienes una cuenta, recibirás un enlace.' };
    else if (path.endsWith('/bootstrap')) data = { mode: 'real', timezone: 'America/Tegucigalpa', countries: [], catalog: [] };
    else throw new Error(`Unexpected request: ${path}`);
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };
  root = createRoot(document.querySelector('#test'));
  await act(async () => root.render(h(BrowserRouter, { basename: '/pulsoAtom' }, h(App))));
}

async function signIn() {
  for (const [selector, value] of [['input[type="text"]', 'qa@example.test'], ['input[type="password"]', 'synthetic-password']]) {
    const input = document.querySelector(selector); assert.ok(input, selector);
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }
  await act(async () => {
    document.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
  });
}

test('successful sign-in from Histórico replaces the route with Resumen and clears old filters and hash', async () => {
  await render('/pulsoAtom/historico?country=HN&page=4#resultado');
  const historyLength = window.history.length;
  await signIn();
  assert.equal(document.querySelector('[data-testid="destination"]')?.textContent, '/');
  assert.equal(window.location.pathname, '/pulsoAtom');
  assert.equal(window.location.search, '');
  assert.equal(window.location.hash, '');
  assert.equal(window.history.length, historyLength);
  assert.equal(requests.filter(r => r.path.endsWith('/auth/login')).length, 1);
});

test('failed sign-in keeps the login form and does not navigate', async () => {
  await render('/pulsoAtom/historico?country=HN', { fail: true });
  await signIn();
  assert.ok(document.querySelector('form'));
  assert.match(document.querySelector('#test').textContent, /Credenciales inválidas/);
  assert.equal(window.location.pathname + window.location.search, '/pulsoAtom/historico?country=HN');
  assert.equal(requests.filter(r => r.path.endsWith('/bootstrap')).length, 0);
});

test('restoring an authenticated session preserves its deep link and filters', async () => {
  await render('/pulsoAtom/conversacion/123?returnTo=%2Fhistorico#mensaje', { restored: true });
  assert.equal(document.querySelector('[data-testid="destination"]')?.textContent, '/conversacion/123?returnTo=%2Fhistorico#mensaje');
  assert.equal(requests.filter(r => r.path.endsWith('/auth/login')).length, 0);
});


test('ingreso único usa correo y no muestra selector de proveedor', async () => {
  await render('/pulsoAtom/');
  assert.match(document.querySelector('form').textContent, /Correo electrónico/);
  assert.doesNotMatch(document.querySelector('form').textContent, /Somos/);
  assert.equal(document.querySelector('form select'), null);
  await signIn();
  assert.deepEqual(requests.find(r => r.path.endsWith('/auth/login')).body, { email: 'qa@example.test', password: 'synthetic-password' });
});

test('activar contraseña funciona sin sesión y el token solo viaja en POST', async () => {
  await render('/pulsoAtom/activar-clave#token=synthetic-token');
  assert.equal(requests.some(r => r.path.endsWith('/auth/me')), false);
  assert.match(document.querySelector('#test').textContent, /Define tu contraseña/);
  for (const input of document.querySelectorAll('input[type="password"]')) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, 'clave-sintetica-123');
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  }
  await act(async () => {
    document.querySelector('form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setTimeout(resolve, 30));
  });
  assert.deepEqual(requests.find(r => r.path.endsWith('/auth/password/complete')).body, { token: 'synthetic-token', password: 'clave-sintetica-123' });
  assert.equal(window.location.hash, '');
  assert.match(document.querySelector('#test').textContent, /Contraseña guardada/);
});
