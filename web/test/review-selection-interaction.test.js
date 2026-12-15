import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let dom, h, act, createRoot, createMemoryRouter, RouterProvider, ConfigProvider, Summary, Conversations, Conversation, PortalContext, root, router;
const originalFetch = globalThis.fetch;
const requests = [];
const reviewSelection = { id: 'review94', title: 'Selección para revisión', from: '2026-11-17', to: '2026-11-19', count: 94, sourceChangedCount: 68, timeCorrectionCount: 68,
  countries: [{ code: 'HN', count: 47 }, { code: 'PA', count: 47 }], reviewAt: '2026-11-25T01:00:00Z' };
const bootstrap = { reviewSelection, mode: 'demo', timezone: 'America/Tegucigalpa',
  dateRange: { min: '2026-11-01', max: '2026-11-24' }, activityDateRange: { min: '2026-11-01', max: '2026-11-24' },
  countries: [{ code: 'HN', name: 'Honduras' }, { code: 'PA', name: 'Panamá' }], agents: [], catalog: [] };
const rows = Array.from({ length: 94 }, (_, index) => ({
  id: String(index), country: index % 2 ? 'PA' : 'HN', countryName: index % 2 ? 'Panamá' : 'Honduras',
  agent: { id: `agent-${index % 2}`, name: 'Asistente' }, client: { name: `Cliente ${index}` },
  displayDate: `2026-11-${17 + index % 3}`, displayAt: `2026-11-${17 + index % 3}T12:00:00Z`,
  startedAt: '2026-11-17T12:00:00Z', activityAt: '2026-11-24T12:00:00Z', displayTimezone: 'America/Tegucigalpa',
  evaluated: true, evaluationStatus: index === 0 ? 'review_pending' : index === 1 ? 'partial' : 'evaluated',
  sourceChanged: index < 68, evaluationErrors: index === 1 ? 1 : 0, marks: [], p1: 0, p2: 0, positive: 0,
  topics: [], media: [], channel: 'WhatsApp', variables: [], messages: [], reviews: [],
}));
let ordinaryRows = [];
let exportMode = 'ready';
const exportRequests = [], downloads = [];
const originalCreateObjectURL = URL.createObjectURL, originalRevokeObjectURL = URL.revokeObjectURL;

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
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  URL.createObjectURL = () => 'blob:test-export'; URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = function () { downloads.push({ href: this.href, filename: this.download }); };
  ({ createElement: h, act } = await import('react'));
  ({ createRoot } = await import('react-dom/client'));
  ({ createMemoryRouter, RouterProvider } = await import('react-router-dom'));
  ({ ConfigProvider } = await import('antd'));
  const require = createRequire(import.meta.url);
  const folder = await mkdtemp(join(tmpdir(), 'pulso-review-selection-'));
  try {
    const result = await build({ stdin: {
      contents: "export {default as Summary} from './pages/Summary.jsx'; export {default as Conversations} from './pages/Conversations.jsx'; export {default as Conversation} from './pages/Conversation.jsx'; export {PortalContext} from './hooks.js';",
      resolveDir: fileURLToPath(new URL('../src/', import.meta.url)),
    }, bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.css': 'empty' },
    plugins: [{ name: 'packages', setup(builder) {
      builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    } }] });
    const file = join(folder, 'review-selection.mjs');
    await writeFile(file, result.outputFiles[0].text);
    ({ Summary, Conversations, Conversation, PortalContext } = await import(pathToFileURL(file).href));
  } finally { await rm(folder, { recursive: true, force: true }); }
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input, 'http://localhost');
    requests.push(url);
    if (url.pathname.includes('/conversations/exports')) {
      exportRequests.push({ url, options });
      if (url.pathname.endsWith('/file')) return new Response('synthetic workbook', { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } });
      const status = options.method === 'DELETE' ? 'cancelled' : options.method === 'POST' ? 'queued' : exportMode === 'empty' ? 'failed' : exportMode;
      return new Response(JSON.stringify({ export: { id: 'export-test', status, total: 12, flags: 18, processed: status === 'ready' ? 12 : 0, filename: 'pulso-test.xlsx',
        ...(exportMode === 'empty' ? { error: { code: 'EMPTY_EXPORT', message: 'No hay flags detectados y vigentes en las conversaciones filtradas.' } } : {}) } }), { headers: { 'Content-Type': 'application/json' } });
    }
    const country = url.searchParams.get('country') || url.searchParams.get('countries');
    const matches = row => (!country || country.split(',').includes(row.country))
      && (!url.searchParams.get('from') || row.displayDate >= url.searchParams.get('from'))
      && (!url.searchParams.get('to') || row.displayDate <= url.searchParams.get('to'));
    const selected = rows.filter(row => !country || country.split(',').includes(row.country));
    let body;
    if (url.pathname.endsWith('/summary')) body = { conversations: url.searchParams.has('reviewSelection') ? selected : ordinaryRows.filter(matches), metadata: {} };
    else if (url.pathname.endsWith('/conversations')) {
      const page = Number(url.searchParams.get('page') || 1), size = Number(url.searchParams.get('pageSize') || 15);
      const eligible = url.searchParams.has('reviewSelection') ? selected
        : ordinaryRows.filter(row => matches(row) && (url.searchParams.get('completion') !== 'both' || row.bothModelsComplete === true));
      body = { items: eligible.slice((page - 1) * size, page * size), total: eligible.length, page, pageSize: size };
    } else {
      const conversation = rows.find(row => row.id === url.pathname.split('/').at(-1));
      assert.ok(conversation, `Unexpected API request: ${url.pathname}`);
      body = { conversation: { ...conversation, evaluation: { sourceChanged: conversation.sourceChanged, evaluatedCount: 0, modelReviews: [] } } };
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  router?.dispose(); root = null; router = null; requests.length = 0; ordinaryRows = []; bootstrap.reviewSelection = reviewSelection; delete bootstrap.flagTypes;
  exportRequests.length = 0; downloads.length = 0; exportMode = 'ready';
});
after(() => { globalThis.fetch = originalFetch; URL.createObjectURL = originalCreateObjectURL; URL.revokeObjectURL = originalRevokeObjectURL; dom?.window.close(); });

async function render(url = '/') {
  router = createMemoryRouter([{ path: '/', element: h(Summary) }, { path: '/historico', element: h(Conversations) }, { path: '/conversacion/:id', element: h(Conversation) }], { initialEntries: [url] });
  root = createRoot(document.querySelector('#test'));
  await act(async () => root.render(h(ConfigProvider, { theme: { token: { motion: false } } },
    h(PortalContext.Provider, { value: { bootstrap, user: { role: 'supervisor' } } }, h(RouterProvider, { router })))));
}
const button = text => [...document.querySelectorAll('button')].find(element => element.textContent.trim() === text);
async function click(element) {
  assert.ok(element, 'Expected actionable element');
  await act(async () => element.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
}
const latestRequest = () => requests.at(-1);

test('Excel button sends the displayed filters and saved selection without pagination, then downloads the workbook', async () => {
  await render('/historico?reviewSelection=review94&country=HN&page=2&pageSize=15&from=2026-11-17&to=2026-11-19');
  const list = latestRequest();
  assert.match(document.querySelector('.conversation-export').textContent, /47 conversaciones filtradas de todas las páginas/);
  assert.match(document.querySelector('.conversation-export').textContent, /Una sola hoja: una fila por flag levantado/);
  assert.match(document.querySelector('.conversation-export').textContent, /exporta solo flags detectados y vigentes: críticos, menores y positivos/);
  assert.match(document.querySelector('.conversation-export').textContent, /recuento distinto de ID conversación/);
  await click(button('Exportar a Excel'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const created = exportRequests.find(r => r.options.method === 'POST');
  const payload = JSON.parse(created.options.body);
  for (const key of ['country', 'reviewSelection', 'from', 'to', 'dateBasis']) assert.equal(payload.query[key], list.searchParams.get(key));
  assert.equal(payload.query.page, undefined); assert.equal(payload.query.pageSize, undefined); assert.equal(payload.search, false);
  assert.deepEqual(downloads, [{ href: 'blob:test-export', filename: 'pulso-test.xlsx' }]);
  assert.match(document.querySelector('.conversation-export').textContent, /Excel preparado: 12 conversaciones con flags y 18 flags levantados/);
  await click(button('Descargar de nuevo'));
  assert.equal(downloads.length, 2);
});

test('Excel preparation can be cancelled with the API JSON contract and does not download', async () => {
  exportMode = 'writing';
  await render('/historico?reviewSelection=review94&country=HN');
  await click(button('Exportar a Excel'));
  assert.equal(button('Exportar a Excel').disabled, true);
  await click(button('Cancelar exportación'));
  const cancelled = exportRequests.find(r => r.options.method === 'DELETE');
  assert.equal(cancelled.options.body, '{}');
  assert.match(document.querySelector('.conversation-export').textContent, /Exportación cancelada/);
  assert.equal(downloads.length, 0); assert.equal(button('Exportar a Excel').disabled, false);
});

test('Excel export stays disabled when the current filters have no matches', async () => {
  await render('/historico?country=HN');
  assert.equal(button('Exportar a Excel').disabled, true);
});

test('evaluated conversations without raised flags show an explanation without downloading an empty workbook', async () => {
  exportMode = 'empty';
  await render('/historico?reviewSelection=review94&country=HN&status=evaluated');
  await click(button('Exportar a Excel'));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const created = exportRequests.find(r => r.options.method === 'POST');
  assert.equal(JSON.parse(created.options.body).query.status, 'evaluated');
  assert.match(document.querySelector('.conversation-export .ant-alert-info').textContent, /No hay flags detectados y vigentes/);
  assert.equal(downloads.length, 0); assert.equal(button('Descargar de nuevo'), undefined);
  assert.ok(!exportRequests.some(r => r.url.pathname.endsWith('/file')));
});

test('restored historical flags are visible in the default period and counted as saved findings', async () => {
  const mark = { id: 'restored', name: 'Hallazgo original', kind: 'critical', classification: 'critical',
    historical: true, historicalDualDetected: true, effective: false, dualDetected: false };
  ordinaryRows = [
    { ...rows[2], sourceChanged: false, displayDate: '2026-11-22', bothModelsComplete: true, p1: 1, marks: [{ ...mark, historical: false, effective: true }] },
    { ...rows[3], sourceChanged: true, displayDate: '2026-11-22', bothModelsComplete: true, marks: [], historicalFlagsAvailable: true, historicalMarks: [mark] },
    { ...rows[4], sourceChanged: true, displayDate: '2026-11-24', bothModelsComplete: true, marks: [], historicalFlagsAvailable: true, historicalMarks: [] },
  ];
  await render();
  assert.equal(document.querySelectorAll('.conversation-cell').length, 3);
  assert.equal(document.querySelectorAll('.source-changed-cell').length, 2);
  assert.equal(document.querySelectorAll('.summary-page .anticon-clock-circle').length, 0);
  assert.equal(document.querySelectorAll('.source-changed-cell .mark-critical').length, 1);
  assert.match(document.querySelector('.summary-source-note').textContent, /sin ejecutar nuevas evaluaciones/);
  assert.match(document.querySelector('.summary-total-flags').textContent, /66\.7%/);
  assert.match(document.querySelector('.summary-total-flags').textContent, /Sobre 3 evaluaciones guardadas/);
  assert.match(document.querySelector('.summary-total-positive').textContent, /0%/);
  await act(async () => router.navigate('/?from=2026-11-24&to=2026-11-24'));
  assert.equal(document.querySelectorAll('.conversation-cell').length, 1);
  assert.match(document.querySelector('.summary-total-flags').textContent, /0%/);
  assert.match(document.querySelector('.summary-total-positive').textContent, /0%/);
});

test('Resumen opens on three days with no saved selection or completion filter, including on the first request', async () => {
  ordinaryRows = [
    { ...rows[2], displayDate: '2026-11-22', bothModelsComplete: true },
    { ...rows[1], displayDate: '2026-11-24', bothModelsComplete: false },
    { ...rows[3], displayDate: '2026-11-19', bothModelsComplete: true },
  ];
  await render();
  assert.equal(router.state.location.search, '');
  assert.equal(button('3 días').getAttribute('aria-pressed'), 'true');
  assert.match(document.querySelector('.summary-range').textContent, /22 nov 2026 — 24 nov 2026/);
  assert.equal(document.querySelectorAll('.conversation-cell').length, 2);
  assert.ok(requests.length > 0 && requests.every(request =>
    request.searchParams.get('from') === '2026-11-22' && request.searchParams.get('to') === '2026-11-24'
    && !request.searchParams.has('reviewSelection') && !request.searchParams.has('completion')));
  assert.doesNotMatch(document.querySelector('#test').textContent, /Selección para revisión|Ambos modelos completos|17 nov 2026/);
  assert.equal(document.querySelector('input[type="date"]'), null);
  await click(document.querySelector('.conversation-cell'));
  assert.equal(latestRequest().searchParams.has('reviewSelection'), false);
  await click(button('Resumen'));
  assert.equal(router.state.location.search, '');
  await click(document.querySelector('.country-title button'));
  assert.equal(latestRequest().searchParams.get('from'), '2026-11-22');
  assert.equal(latestRequest().searchParams.get('to'), '2026-11-24');
  assert.equal(latestRequest().searchParams.has('completion'), false);
  const historyUrl = router.state.location.search;
  await click(document.querySelector('.table-client'));
  await click(button('Histórico'));
  assert.equal(router.state.location.search, historyUrl);
});

test('bookmarks from the previous meeting reopen the standard period with country and exception filters', async () => {
  await render('/?reviewSelection=all&from=2026-11-17&to=2026-11-19&completion=both&meetingPeriod=meeting-six-20261125&countries=HN&figures=critical');
  assert.equal(router.state.location.search, '?countries=HN&figures=critical');
  assert.ok(requests.every(request => request.searchParams.get('from') === '2026-11-22'
    && request.searchParams.get('countries') === 'HN' && !request.searchParams.has('completion')));
  for (const [label, days] of [['Ayer', '1'], ['3 días', '3'], ['30 días', '30']]) {
    await click(button(label));
    const params = new URLSearchParams(router.state.location.search);
    assert.deepEqual(Object.fromEntries(params), { countries: 'HN', figures: 'critical', days });
    assert.equal(latestRequest().searchParams.get('to'), '2026-11-24');
  }
  await act(async () => router.navigate('/?reviewSelection=review94&countries=HN'));
  assert.equal(router.state.location.search, '?countries=HN');
  assert.equal(button('3 días').getAttribute('aria-pressed'), 'true');
  assert.equal(latestRequest().searchParams.has('reviewSelection'), false);
});

test('explicit custom dates and country filters survive, with the retired completion filter cleared', async () => {
  await render('/?reviewSelection=all&from=2026-11-10&to=2026-11-12&countries=HN&figures=critical&completion=both');
  const params = new URLSearchParams(router.state.location.search);
  assert.deepEqual(Object.fromEntries(params), { from: '2026-11-10', to: '2026-11-12', countries: 'HN', figures: 'critical' });
  assert.equal(latestRequest().searchParams.has('completion'), false);
  assert.match(document.querySelector('.summary-range').textContent, /10 nov 2026 — 12 nov 2026/);
});

test('clearing the last exception filter restores the standard overview', async () => {
  await render('/?figures=critical');
  await click(button('Restablecer excepciones'));
  assert.equal(router.state.location.search, '');
  assert.equal(button('3 días').getAttribute('aria-pressed'), 'true');
  assert.ok(requests.every(url => !url.searchParams.has('reviewSelection')));
});

test('an explicit selection kept in history retains its coverage and detail return link', async () => {
  await render('/historico?reviewSelection=review94&country=HN');
  const historyUrl = router.state.location.search;
  assert.equal(latestRequest().searchParams.get('reviewSelection'), 'review94');
  assert.equal(latestRequest().searchParams.get('country'), 'HN');
  assert.match(document.querySelector('.table-panel-head').textContent, /47 de 94/);
  assert.match(document.querySelector('thead').textContent, /DÍA DE SELECCIÓN/);
  await click(document.querySelector('.table-client'));
  assert.equal(latestRequest().searchParams.get('reviewSelection'), 'review94');
  assert.match(document.querySelector('#test').textContent, /68 conversaciones se evaluaron antes de la corrección de horas/);
  await click(button('Histórico'));
  assert.equal(router.state.location.search, historyUrl);
});

test('a legacy started-date link uses selection days while ordinary history keeps start dates', async () => {
  await render('/historico?reviewSelection=review94&dateBasis=started&from=2026-11-17&to=2026-11-19&country=HN');
  assert.equal(new URLSearchParams(router.state.location.search).get('dateBasis'), 'activity');
  assert.ok(requests.length > 0);
  assert.ok(requests.every(url => url.searchParams.get('dateBasis') === 'activity'), 'the first request also uses the saved selection day');
  assert.equal(latestRequest().searchParams.get('reviewSelection'), 'review94');
  assert.equal(latestRequest().searchParams.get('country'), 'HN');
  assert.match(document.querySelector('thead').textContent, /DÍA DE SELECCIÓN/);
  assert.doesNotMatch(document.querySelector('thead').textContent, /FECHA DE INICIO/);
  assert.match(document.querySelector('[title^="Fecha y hora guardadas"]').textContent, /17(?: de)? nov/);
  await act(async () => router.navigate('/historico?dateBasis=started'));
  assert.equal(latestRequest().searchParams.get('dateBasis'), 'started');
  assert.equal(latestRequest().searchParams.has('reviewSelection'), false);
  assert.match(document.querySelector('thead').textContent, /FECHA DE INICIO/);
});

test('invalid explicit periods wait for correction instead of querying another date range', async () => {
  await render('/?from=2026-11-01&to=2026-12-02');
  assert.equal(requests.length, 0);
  assert.match(document.querySelector('#test').textContent, /máximo de 31 días/);
});


test('Histórico restaura y envía el tipo personalizado del filtro en la URL', async () => {
  bootstrap.flagTypes = [{ id: 'ft_custom', name: 'Oportunidad comercial', icon: 'star', color: '#8055a5', behavior: 'normal', active: true }];
  await render('/historico?flagType=ft_custom&country=HN');
  assert.equal(latestRequest().searchParams.get('flagType'), 'ft_custom');
  assert.equal(latestRequest().searchParams.get('country'), 'HN');
  assert.match(document.querySelector('.filter-panel').textContent, /Oportunidad comercial/);
  await act(async () => router.navigate('/historico?country=HN'));
  assert.equal(latestRequest().searchParams.has('flagType'), false);
});
