import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('el catálogo permite agregar un alias, vincularlo por ID y activar o inactivar en la misma pantalla', async () => {
  const dom = new JSDOM('<!doctype html><main></main>', { url: 'http://localhost/pulsoAtom/', pretendToBeVisual: true });
  const originalFetch = globalThis.fetch;
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLBodyElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'SVGElement', 'ShadowRoot', 'Node', 'MutationObserver', 'FormData']) globalThis[key] = dom.window[key];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.getComputedStyle = element => dom.window.getComputedStyle(element);
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  globalThis.MessageChannel = dom.window.MessageChannel;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  dom.window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const { createElement: h, act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { ConfigProvider, App } = await import('antd');
  const require = createRequire(import.meta.url);
  const folder = await mkdtemp(join(tmpdir(), 'pulso-advisor-mappings-'));
  let root;
  try {
    const { outputFiles } = await build({
      stdin: {
        contents: "export { default as AdvisorMappings } from './pages/AdvisorMappings.jsx'; export { PortalContext } from './hooks.js';",
        resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
      },
      bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' },
      plugins: [{ name: 'packages', setup(builder) {
        builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
      } }],
    });
    const entry = join(folder, 'advisor-mappings.mjs');
    await writeFile(entry, outputFiles[0].text);
    const { AdvisorMappings, PortalContext } = await import(pathToFileURL(entry).href);
    const { document } = dom.window;
    let item;
    let reads = 0, fapRequests = 0, windowRequests = 0;
    globalThis.fetch = async (url, { method, body }) => {
      const path = new URL(url, 'http://localhost').pathname;
      if (method === 'GET' && path.endsWith('/atom-advisors')) {
        return Response.json({ items: [{ id: '7', name: 'Asesor sintético', active: true, countries: ['HN'] }] });
      }
      if (method === 'GET' && path.endsWith('/mapping/fap-shortages')) {
        fapRequests += 1;
        assert.match(new URL(url, 'http://localhost').searchParams.get('date'), /^\d{4}-\d{2}-\d{2}$/);
        return Response.json({ date: '2026-11-30', matchBy: 'alias', requestId: 'fap-test', observedFaUserKey: '0009', items: [
          { recordId: '009', enteredAt: '2026-11-30T08:00:00', unit: 'FA', branch: '003', product: 'Producto sintético', regionalProductCode: '002', reason: 'Razón de prueba' },
        ] });
      }
      if (method === 'GET' && path.endsWith('/mapping/fap-shortage-window')) {
        windowRequests += 1;
        const { reportedAt, ...scope } = Object.fromEntries(new URL(url, 'http://localhost').searchParams);
        assert.match(reportedAt, /^2026-11-28T08:02:01(?:\.000)?-06:00$/);
        assert.deepEqual(scope, { unit: 'FA', branch: '003', regionalProductCode: '002' });
        return Response.json({ status: 'pendiente', reason: 'cobertura_de_bi_sin_confirmar', matches: [],
          from: '2026-11-28T14:02:01.000Z', through: '2026-11-30T14:02:01.000Z', requestId: 'fap-window-test' });
      }
      if (method === 'GET') { reads += 1; return Response.json({ items: [] }); }
      const fields = JSON.parse(body);
      if (method === 'POST') {
        assert.deepEqual(fields, { country: 'HN', faUsername: 'DEMO.USER', faUserKey: null, atomAdvisorId: null });
        item = { ...fields, id: 'mapping', version: 1, active: false, atomAdvisorName: null };
      } else {
        const { expectedVersion, ...changes } = fields;
        assert.equal(expectedVersion, item.version);
        item = { ...item, ...changes, version: item.version + 1 };
        if (changes.atomAdvisorId) item.atomAdvisorName = 'Asesor sintético';
      }
      return Response.json({ item });
    };
    root = createRoot(document.querySelector('main'));
    await act(async () => root.render(h(ConfigProvider, { theme: { token: { motion: false } } }, h(App, null,
      h(PortalContext.Provider, { value: { user: { role: 'admin' }, bootstrap: { mode: 'real', countries: [{ code: 'HN', name: 'Honduras' }] } } }, h(AdvisorMappings))))));

    const button = (text, parent = document) => [...parent.querySelectorAll('button')].find(el => el.textContent.trim() === text);
    const click = element => {
      assert.ok(element, 'Expected an interactive catalog control');
      return act(async () => element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    };
    const pick = async (label, text) => {
      await click(document.querySelector(`input[aria-label="${label}"]`).closest('.ant-select').querySelector('.ant-select-selector'));
      const option = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find(el => el.textContent === text);
      await click(option);
    };
    const tbody = () => document.querySelector('.ant-table-tbody');
    await click(button('Agregar vínculo'));
    await pick('País', 'Honduras');
    const alias = [...document.querySelectorAll('.ant-modal label')].find(label => label.textContent === 'Usuario de FA Procesos');
    const input = document.getElementById(alias.htmlFor);
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, 'DEMO.USER');
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await click(button('Guardar'));
    assert.match(tbody().textContent, /DEMO.USER.*Pendiente/);
    assert.equal(button('Activar', tbody()).disabled, true);
    assert.equal(button('Consultar FAP', tbody()).disabled, true);
    await click(button('Editar', tbody()));
    await pick('Asesor de Atom', 'Asesor sintético · Atom 7 · HN');
    await click(button('Guardar'));
    assert.match(tbody().textContent, /Asesor sintético.*Inactivo/);
    await click(button('Activar', tbody()));
    assert.match(tbody().textContent, /Activo/);
    await click(button('Consultar FAP', tbody()));
    const report = [...document.querySelectorAll('.ant-modal')].find(el => el.textContent.includes('Faltantes en FA Procesos'));
    assert.match(report.textContent, /Clave de FA observada · 0009/);
    assert.match(report.textContent, /Producto sintético/);
    await click([...report.querySelectorAll('[role=tab]')].find(tab => tab.textContent === 'Verificar 48 horas'));
    const fill = async (label, value) => {
      const field = [...report.querySelectorAll('label')].find(element => element.textContent === label);
      assert.ok(field, label);
      const fieldInput = document.getElementById(field.htmlFor);
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(fieldInput, value);
        fieldInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    };
    await fill('Fecha y hora del mensaje', '2026-11-28T08:02:01');
    await fill('Unidad de negocio', 'FA');
    await fill('Sucursal', '003');
    await fill('Código regional de producto', '002');
    await click(button('Verificar en OneLake', report));
    assert.match(report.textContent, /Verificación pendiente/);
    assert.match(report.textContent, /fap-window-test/);
    assert.equal(windowRequests, 1);
    await click(button('Cerrar', report));
    assert.equal(fapRequests, 1);
    await click(button('Inactivar', tbody()));
    await click(button('Inactivar', document.querySelector('.ant-popconfirm')));
    assert.match(tbody().textContent, /Inactivo/);
    assert.equal(reads, 1);
  } finally {
    if (root) await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.window.close();
    await rm(folder, { recursive: true, force: true });
  }
});
