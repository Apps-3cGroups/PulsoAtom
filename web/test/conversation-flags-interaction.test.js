import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let dom, h, act, createRoot, createMemoryRouter, RouterProvider, ConfigProvider, Conversation, PortalContext, root, router, conversation, fapRequest;
const originalFetch = globalThis.fetch;
const scrolls = [];
before(async () => {
  dom = new JSDOM('<!doctype html><html><body><main id="test"></main></body></html>', { url: 'http://localhost/pulsoAtom/', pretendToBeVisual: true });
  for (const key of ['window', 'document', 'HTMLElement', 'HTMLBodyElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'SVGElement', 'ShadowRoot', 'Node', 'MutationObserver', 'FormData']) globalThis[key] = dom.window[key];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.getComputedStyle = element => dom.window.getComputedStyle(element);
  globalThis.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
  globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.MessageChannel = dom.window.MessageChannel;
  dom.window.matchMedia = query => ({ matches: false, media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  dom.window.HTMLElement.prototype.scrollIntoView = function () { scrolls.push(this.id); };
  ({ createElement: h, act } = await import('react'));
  ({ createRoot } = await import('react-dom/client'));
  ({ createMemoryRouter, RouterProvider } = await import('react-router-dom'));
  ({ ConfigProvider } = await import('antd'));
  const require = createRequire(import.meta.url), folder = await mkdtemp(join(tmpdir(), 'pulso-message-flags-'));
  try {
    const result = await build({ stdin: { contents: "export {default as Conversation} from './pages/Conversation.jsx'; export {PortalContext} from './hooks.js';", resolveDir: fileURLToPath(new URL('../src/', import.meta.url)) },
      bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' },
      plugins: [{ name: 'packages', setup(builder) {
        builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
      } }] });
    const file = join(folder, 'conversation.mjs');
    await writeFile(file, result.outputFiles[0].text);
    ({ Conversation, PortalContext } = await import(pathToFileURL(file).href));
  } finally { await rm(folder, { recursive: true, force: true }); }
  globalThis.fetch = async (input, options) => {
    assert.match(String(input), /\/conversations\/synthetic/);
    const url = new URL(input, 'http://localhost');
    if (/\/fap-shortages(?:\/matches)?$/.test(url.pathname)) return fapRequest(options, url);
    return new Response(JSON.stringify({ conversation }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  router?.dispose(); root = null; router = null; scrolls.length = 0; fapRequest = null;
});
after(() => { globalThis.fetch = originalFetch; dom?.window.close(); });

function fixture(historical) {
  const messages = [
    { id: 'one', actor: 'cliente', text: 'Primer mensaje original.' },
    { id: 'two', actor: 'humano', text: 'Segundo mensaje original.' },
    { id: 'three', actor: 'bot', text: 'Tercer mensaje original.' },
  ].map(message => ({ ...message, timestamp: '2026-11-18T15:00:00Z' }));
  const variables = [['first', 'Primer flag', messages.slice(0, 2)], ['second', 'Segundo flag', messages.slice(2)]].map(([id, name, cited]) => {
    const result = { status: 'evaluado', value: 1, method: 'IA', type: 'Flag', reason: 'Justificación guardada.',
      evidence: cited.map(message => ({ messageId: message.id, quote: message.text })) };
    return { id, name, version: 1, type: 'Flag', method: 'IA', family: 'Familia de prueba', definition: 'Criterio original.',
      enabledInEvaluation: true, classification: 'critical', kind: historical ? null : 'critical', effective: !historical,
      historicalAutomaticFlagVisible: historical, historicalKind: historical ? 'critical' : null, dualDetected: !historical,
      result: { ...result, comparison: { agreement: 'agree-positive', sourceChanged: historical, detections: 2, votes: 2, expected: 2,
        cells: ['Clef', 'Gemma'].map(label => ({ profileId: label, label, model: `synthetic-${label}`, status: 'completed', result })) } } };
  });
  return { id: 'synthetic', country: 'HN', countryName: 'Honduras', displayTimezone: 'America/Tegucigalpa',
    date: '2026-11-18', activityAt: '2026-11-18T15:00:00Z', startedAt: '2026-11-18T15:00:00Z', channel: 'WhatsApp',
    agent: { name: 'Asesor de prueba' }, client: { name: 'Cliente de prueba' }, topics: [], media: [], reviews: [],
    variables, messages, evaluated: true, evaluationStatus: 'evaluated', sourceChanged: historical, historicalFlagsAvailable: historical,
    evaluation: { sourceChanged: historical, evaluatedCount: 2, modelReviews: [] } };
}
async function render(value, role = 'supervisor', flagTypes) {
  conversation = value;
  router = createMemoryRouter([{ path: '/conversacion/:id', element: h(Conversation) }], { initialEntries: ['/conversacion/synthetic'] });
  root = createRoot(document.querySelector('#test'));
  await act(async () => root.render(h(ConfigProvider, { theme: { token: { motion: false } } },
    h(PortalContext.Provider, { value: { bootstrap: { timezone: 'America/Tegucigalpa', flagTypes }, user: { role } } }, h(RouterProvider, { router })))));
}
async function click(element) {
  assert.ok(element, 'Expected actionable element');
  await act(async () => element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
}
const highlighted = () => [...document.querySelectorAll('.message-row-highlighted')].map(element => element.dataset.messageId);

for (const status of ['difference', 'matches', 'pending']) test(`horarios ${status}: evidencia visible en el flag y salto al mensaje sin consultar la fuente`, async () => {
  const value = fixture(false), base = value.variables[0], pending = status === 'pending', different = status === 'difference';
  base.id = 'asistente_dio_info_incorrecta'; base.name = 'Dio información incorrecta';
  base.kind = different ? 'normal' : null; base.automaticFlagVisible = different;
  base.classification = 'normal'; base.dualDetected = false; base.method = 'IA + código';
  base.result = { integration: 'onelake-price', status: pending ? 'no_evaluado' : 'evaluado', value: pending ? null : different ? 1 : 0,
    evidence: different ? [{ messageId: 'two', quote: value.messages[1].text }] : [], comparison: { codeOnly: true, cells: [] },
    verification: { cases: [], businessHours: { reason: 'Horario general actual.', cases: [{ messageId: 'two', lineIndex: 0,
      quote: value.messages[1].text, opening: '07:00', closing: '21:00', checkedAt: '2026-11-18T16:00:00Z', requestId: 'hours-reference',
      status: pending ? 'no_evaluado' : 'evaluado', value: pending ? null : different ? 1 : 0,
      reason: pending ? 'El horario requiere validación.' : different ? 'Diferencia confirmada.' : 'Horario coincide.',
      branch: { country:'HN',code:'FA21',name:'Las Minitas',rawOpening:'07:00:00',rawClosing:pending ? '09:00:00' : '22:00:00' } }] },
      consultations: [{ id:'hours-attempt',integration:'branch-hours',origin:'automatic',status:'completed',requestId:'hours-reference',
        scope:{country:'HN',unit:'FA',branch:'Catálogo de sucursales del país'},startedAt:'2026-11-18T16:00:00Z',
        response:{complete:true,truncated:false,count:1,items:[{code:'FA21',name:'Las Minitas',rawOpening:'07:00:00',rawClosing:'22:00:00',comparable:true}]} }] } };
  await render(value);
  if (different) await click(document.querySelector('[aria-label="Ver revisión de Dio información incorrecta"]'));
  else {
    await click([...document.querySelectorAll('button')].find(b=>b.textContent==='Checklist'));
    await click([...document.querySelectorAll('.checklist-summary-row')].find(b=>b.textContent.includes('Dio información incorrecta')));
  }
  const section=document.querySelector('.ant-drawer [aria-label="Verificación de horarios de sucursales"]');
  assert.ok(section); assert.match(section.textContent,/Las Minitas/); assert.match(section.textContent,/hours-reference/);
  assert.match(section.textContent,pending ? /Pendiente de validación/ : different ? /Horario diferente/ : /Horario coincide/);
  assert.match(document.querySelector('.ant-drawer').textContent,/Consultas de referencia/);
  await click([...section.querySelectorAll('button')].find(b=>b.textContent==='Ver mensaje del horario'));
  assert.deepEqual(highlighted(),['two']); assert.equal(scrolls.at(-1),'message-two');
});

for (const status of ['registrado', 'omision_confirmada', 'pendiente']) test(`el flag de la conversación muestra FAP ${status} sin consultas adicionales y enlaza el mensaje original`, async () => {
  const value = fixture(false), base = value.variables[0];
  base.id = 'faltante_agotado'; base.name = 'Producto agotado';
  const registered = status === 'registrado', pending = status === 'pendiente';
  value.variables.push({ ...base, id: 'asistente_no_registro_faltante_agotado', name: 'No registró el faltante',
    kind: null, effective: false, dualDetected: false, result: { integration: 'fap',
      status: pending ? 'no_evaluado' : 'evaluado', value: pending ? null : registered ? 0 : 1,
      reason: pending ? 'Falta identificar el producto.' : 'Consulta guardada.', evidence: [],
      verification: { cases: [{ id: 'synthetic-case', status, origin: 'automatic', policyVersion: 2,
        messageId: 'two', quote: value.messages[1].text, reportedAt: value.messages[1].timestamp,
        productName: 'Producto sintético', checkedAt: '2026-11-18T16:00:00Z', requestId: 'synthetic-query',
        ...(registered ? { recordId: 'synthetic-record', branch: 'FA01', faUsername: 'TEST.USER', enteredAt: '2026-11-18T15:30:00Z' } : {}) }] } } });
  fapRequest = () => { assert.fail('Abrir la evidencia no debe consultar OneLake ni guardar una decisión.'); };
  await render(value);
  await click(document.querySelector('[aria-label="Ver revisión de Producto agotado"]'));
  const section = document.querySelector('.ant-drawer [aria-label="Registro del faltante de esta conversación"]');
  assert.ok(section);
  assert.match(section.textContent, registered ? /Sí registrado en FA Procesos/ : pending ? /Pendiente de verificar/ : /Sin registro al consultar/);
  assert.match(section.textContent, /synthetic-query/);
  assert.equal(section.textContent.includes('synthetic-record'), registered);
  assert.equal(section.textContent.includes('FA01'), registered);
  await click([...section.querySelectorAll('button')].find(button => button.textContent === 'Ver mensaje que originó la verificación'));
  assert.deepEqual(highlighted(), ['two']);
  assert.equal(scrolls.at(-1), 'message-two');
});

for (const historical of [false, true]) test(`${historical ? 'historical verified' : 'current'} flag selection scrolls and stays highlighted until another selection or explicit clearing`, async () => {
  await render(fixture(historical));
  const first = document.querySelector('[aria-label="Resaltar mensajes de Primer flag"]');
  await click(first);
  assert.deepEqual(highlighted(), ['one', 'two']);
  assert.equal(first.getAttribute('aria-pressed'), 'true');
  assert.equal(scrolls.at(-1), 'message-one');
  await click(document.querySelector('[aria-label="Siguiente mensaje del flag seleccionado"]'));
  assert.equal(scrolls.at(-1), 'message-two');
  assert.deepEqual(highlighted(), ['one', 'two']);
  await click(document.querySelector('[aria-label="Ver revisión de Primer flag"]'));
  assert.deepEqual(highlighted(), ['one', 'two']);
  assert.match(document.querySelector('.ant-drawer .conversation-flag-details').textContent, /Mensajes vinculados \(2\)/);
  await click(document.querySelector('.ant-drawer-close'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  assert.deepEqual(highlighted(), ['one', 'two']);
  await click(document.querySelector('[aria-label="Resaltar mensajes de Segundo flag"]'));
  assert.deepEqual(highlighted(), ['three']);
  assert.equal(scrolls.at(-1), 'message-three');
  await click(document.querySelector('[aria-label="Quitar selección de flag"]'));
  assert.deepEqual(highlighted(), []);
});

test('verified historical drawer links return to the original message with persistent focus and no review authorization', async () => {
  await render(fixture(true));
  await click(document.querySelector('[aria-label="Ver revisión de Primer flag"]'));
  const linked = [...document.querySelectorAll('.ant-drawer button.evidence-quote')].find(element => element.textContent.includes('Segundo mensaje original.'));
  await click(linked);
  assert.equal(document.querySelector('.ant-drawer-open'), null);
  assert.deepEqual(highlighted(), ['two']);
  assert.equal(scrolls.at(-1), 'message-two');
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
  assert.deepEqual(highlighted(), ['two']);
  await click(document.querySelector('[aria-label="Ver revisión de Primer flag"]'));
  assert.equal(document.querySelector('.flag-details-heading .ant-btn'), null);
});

test('altered or missing historical evidence opens the saved review without highlighting unrelated current text', async () => {
  const value = fixture(true);
  value.messages[0].text = 'Primer mensaje editado.';
  value.messages[1].id = 'replacement';
  await render(value);
  assert.equal(document.querySelector('[aria-label="Resaltar mensajes de Primer flag"]'), null);
  await click(document.querySelector('[aria-label="Ver revisión de Primer flag, sin mensaje vinculable"]'));
  assert.deepEqual(highlighted(), []);
  assert.equal(scrolls.length, 0);
  assert.match(document.querySelector('.ant-drawer .conversation-flag-details').textContent, /Mensajes vinculados \(0\)/);
  assert.equal(document.querySelectorAll('.ant-drawer button.evidence-quote').length, 0);
  assert.match(document.querySelector('.ant-drawer .conversation-flag-details').textContent, /Primer mensaje original/);
});

test('el piloto muestra una alerta por tipo y enlaza el mensaje de Atom', async () => {
  const value = fixture(false);
  const flagged = { type: 'agotado', status: 'omision_confirmada', messageId: 'two',
    deadline: '2026-11-20T15:00:00Z', requestId: 'fap-query-test' };
  value.fapShortagePilot = {
    flags: [{ id: 'asistente_no_registro_faltante_agotado', name: 'No registró el producto agotado' }],
    cases: [{ ...flagged, id: 'case1', productCode: '004' }, { ...flagged, id: 'case2', productCode: '005' },
      { ...flagged, id: 'case3', type: 'no_manejado', status: 'pendiente', reason: 'cobertura_de_bi_sin_confirmar' }],
  };
  await render(value);
  const card = [...document.querySelectorAll('.ant-card')].find(node => node.textContent.includes('Verificación de faltantes en FA Procesos'));
  assert.deepEqual([...card.querySelectorAll('.ant-tag')].map(node => node.textContent), ['No registró el producto agotado']);
  assert.match(card.textContent, /Falta confirmar que BI cubrió toda la ventana/);
  assert.match(card.textContent, /fap-query-test/);
  await click([...card.querySelectorAll('button')].find(element => element.textContent === 'Ver mensaje de Atom'));
  assert.deepEqual(highlighted(), ['two']);
});

test('la conversación muestra cuándo se consultó OneLake y las coincidencias automáticas pendientes', async () => {
  const value = fixture(false);
  value.fapShortagePilot = { flags: [], cases: [{
    id: 'auto-check', type: 'agotado', status: 'pendiente', origin: 'automatic', messageId: 'two',
    checkedAt: '2026-11-19T17:00:00Z', deadline: '2026-11-20T15:00:00Z', productName: 'Tirzepatida',
    reason: 'coincidencia_automatica_por_revisar', requestId: 'request-automatic',
    matches: [{ product: 'Tirzepatida 5 mg', branch: 'FA03', recordId: '009', enteredAt: '2026-11-19T16:00:00Z' }],
  }] };
  await render(value);
  const card = document.querySelector('.ant-card.detail-alert');
  assert.match(card.textContent, /Consulta automática/);
  assert.match(card.textContent, /Tirzepatida 5 mg · Sucursal FA03 · Registro 009/);
  assert.match(card.textContent, /request-automatic/);
  assert.equal(card.querySelectorAll('.ant-tag').length, 0);
});

test('un administrador verifica el faltante y lee el resultado desde el mismo detalle', async () => {
  const value = fixture(false);
  value.fapShortagePilot = { flags: [], cases: [] };
  let saved;
  fapRequest = ({ method, body }) => {
    if (method === 'GET') return Response.json({ items: [{ id: 'candidate', type: 'agotado', messageId: 'two',
      reportedAt: value.messages[1].timestamp, faUsername: 'TEST.USER', unit: 'FA' }] });
    assert.equal(method, 'POST');
    saved = JSON.parse(body);
    value.fapShortagePilot.cases.push({ id: 'saved', type: 'agotado', status: 'pendiente', messageId: 'two',
      deadline: '2026-11-20T15:00:00Z', requestId: 'request-hn', productCode: '004', reason: 'cobertura_de_bi_sin_confirmar' });
    return new Response(null, { status: 204 });
  };
  await render(value, 'admin');
  await click([...document.querySelectorAll('button')].find(element => element.textContent === 'Validar faltante'));
  const modal = document.querySelector('.ant-modal');
  assert.match(modal.textContent, /TEST.USER/);
  assert.match(modal.textContent, /Segundo mensaje original/);
  await click(modal.querySelector('input[value="code"]'));
  await fill(modal, 'Unidad de negocio', 'FA');
  await fill(modal, 'Código regional de producto', '004');
  await click([...modal.querySelectorAll('button')].find(element => element.textContent === 'Verificar y guardar'));
  assert.deepEqual(saved, { candidateId: 'candidate', unit: 'FA', regionalProductCode: '004' });
  assert.match(document.querySelector('.ant-card.detail-alert').textContent, /Producto agotado · Pendiente/);
  assert.match(document.querySelector('.ant-card.detail-alert').textContent, /request-hn/);
});

async function fill(modal, label, text) {
  const field = [...modal.querySelectorAll('label')].find(element => element.textContent === label);
  assert.ok(field, label);
  const input = document.getElementById(field.htmlFor);
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  });
}

test('el administrador busca por nombre y elige la presentación sin introducir un código', async () => {
  const value = fixture(false);
  value.fapShortagePilot = { flags: [], cases: [] };
  let saved, searches = 0;
  fapRequest = ({ method, body }, url) => {
    if (url.pathname.endsWith('/matches')) {
      searches++;
      assert.deepEqual(Object.fromEntries(url.searchParams), { candidateId: 'candidate', unit: 'FA', productName: 'Tirzepatida' });
      return Response.json({ items: [
        { id: 'match', product: 'Tirzepatida 5 mg', branch: 'FA03', recordId: '009', enteredAt: '2026-11-19T16:00:00Z' },
        { id: 'different', product: 'Tirzepatida 10 mg', branch: 'FA04', recordId: '010', enteredAt: '2026-11-19T16:00:00Z' },
      ] });
    }
    if (method === 'GET') return Response.json({ items: [{ id: 'candidate', type: 'agotado', messageId: 'two',
      reportedAt: value.messages[1].timestamp, faUsername: 'TEST.USER', unit: 'FA' }] });
    saved = JSON.parse(body);
    value.fapShortagePilot.cases.push({ id: 'saved', type: 'agotado', status: 'registrado', messageId: 'two',
      deadline: '2026-11-20T15:00:00Z', productName: 'Tirzepatida 5 mg', recordId: '009', enteredAt: '2026-11-19T16:00:00Z' });
    return new Response(null, { status: 204 });
  };
  await render(value, 'admin');
  await click([...document.querySelectorAll('button')].find(element => element.textContent === 'Validar faltante'));
  const modal = document.querySelector('.ant-modal');
  await fill(modal, 'Unidad de negocio', 'FA');
  await fill(modal, 'Nombre del producto', 'Tirzepatida');
  await click([...modal.querySelectorAll('button')].find(element => element.textContent === 'Buscar en OneLake'));
  const save = [...modal.querySelectorAll('button')].find(element => element.textContent === 'Verificar y guardar');
  assert.equal(save.disabled, true);
  await click(modal.querySelector('.ant-select-selector'));
  const options = [...document.querySelectorAll('.ant-select-dropdown .ant-select-item-option')];
  assert.ok(options.some(el => el.textContent.includes('Tirzepatida 10 mg')));
  await click(options.find(el => el.textContent.includes('Tirzepatida 5 mg')));
  assert.equal(save.disabled, false);
  await click(save);
  assert.deepEqual(saved, { candidateId: 'candidate', unit: 'FA', productName: 'Tirzepatida', matchId: 'match' });
  assert.equal(searches, 1);
  assert.match(document.querySelector('.ant-card.detail-alert').textContent, /Registrado · Tirzepatida 5 mg.*Registro 009/);
});


test('tipo personalizado aparece con su nombre e ícono en la conversación', async () => {
  const type = { id: 'ft_custom', name: 'Oportunidad comercial', behavior: 'normal', icon: 'star', color: '#8055a5', active: true };
  const value = fixture(false);
  Object.assign(value.variables[0], { flagTypeId: type.id, flagTypeSnapshot: type });
  await render(value, 'supervisor', [type]);
  const group = document.querySelector(`.message-flag-group-${type.id}`);
  assert.ok(group);
  assert.match(group.querySelector('h4').textContent, /Oportunidad comercial/);
  assert.match(group.querySelector('.message-flag-source').textContent, /Oportunidad comercial/);
  assert.ok(group.querySelector('[role="img"][aria-label="Oportunidad comercial"] svg'));
});

for (const status of ['difference', 'matches', 'pending']) test(`producto ${status}: abre la evidencia del checklist y salta a ambos mensajes originales`, async () => {
  const value = fixture(false), base = value.variables[0], pending = status === 'pending', positive = status === 'difference';
  Object.assign(base, { id: 'asistente_confundio_producto', name: 'Confundió el producto', phase: 2, method: 'IA + código',
    classification: 'normal', kind: positive ? 'normal' : null, effective: positive, dualDetected: false, automaticFlagVisible: positive });
  base.result = { status: pending ? 'no_evaluado' : 'evaluado', value: pending ? null : positive ? 1 : 0, integration: 'onelake-product',
    reason: 'Comparación guardada.', comparison: { codeOnly: true, cells: [] }, evidence: positive ? value.messages.slice(0, 2).map(m => ({ messageId: m.id, quote: m.text })) : [],
    verification: { cases: [{ pair: { requested_product: 'Producto 5 mg', responded_product: 'Producto 10 mg' },
      requested: { name: 'Producto 5 mg', code: '1001', localCode: '1', concentration: '5 mg' }, responded: { name: 'Producto 10 mg', code: '1002', localCode: '2', concentration: '10 mg' },
      value: pending ? null : positive ? 1 : 0, reason: 'Comparación guardada.', requestIds: ['original-query', 'response-query'],
      evidence: value.messages.slice(0, 2).map(m => ({ messageId: m.id, quote: m.text })) }] } };
  await render(value);
  if (positive) await click(document.querySelector('[aria-label="Ver revisión de Confundió el producto"]'));
  else {
    await click([...document.querySelectorAll('button')].find(b => b.textContent === 'Checklist'));
    await click([...document.querySelectorAll('.checklist-summary-row')].find(b => b.textContent.includes('Confundió el producto')));
  }
  let section = document.querySelector('.ant-drawer [aria-label="Comparación de productos"]');
  assert.ok(section); assert.match(section.textContent, /Producto 5 mg/); assert.match(section.textContent, /response-query/);
  assert.match(section.textContent, pending ? /Pendiente de verificar/ : positive ? /Confusión confirmada/ : /Sin confusión confirmada/);
  const buttons = [...section.querySelectorAll('button')].filter(b => b.textContent === 'Ver mensaje en la conversación');
  await click(buttons[0]); assert.deepEqual(highlighted(), ['one']); assert.equal(scrolls.at(-1), 'message-one');
  // Reopen the flag after the source navigation closes the details drawer.
  await click([...document.querySelectorAll('button')].find(b => b.textContent === 'Checklist'));
  await click([...document.querySelectorAll('.checklist-summary-row')].find(b => b.textContent.includes('Confundió el producto')));
  section = document.querySelector('.ant-drawer [aria-label="Comparación de productos"]');
  await click([...section.querySelectorAll('button')].filter(b => b.textContent === 'Ver mensaje en la conversación')[1]);
  assert.deepEqual(highlighted(), ['two']); assert.equal(scrolls.at(-1), 'message-two');
});
