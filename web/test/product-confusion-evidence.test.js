import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';
import { canActivateCatalogDraft, activationReason } from '../src/services/catalogAvailability.js';
import { buildMessageFlags } from '../src/services/messageFlags.js';

const folder = await mkdtemp(join(tmpdir(), 'pulso-product-ui-')), require = createRequire(import.meta.url);
let Evidence;
try {
  const result = await build({ entryPoints: [fileURLToPath(new URL('../src/components/ProductConfusionEvidence.jsx', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic',
    plugins: [{ name: 'packages', setup(builder) { builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true })); } }] });
  const file = join(folder, 'evidence.mjs'); await writeFile(file, result.outputFiles[0].text);
  Evidence = (await import(pathToFileURL(file).href)).default;
} finally { await rm(folder, { recursive: true, force: true }); }
const render = verification => renderToStaticMarkup(createElement(Evidence, { verification, clock: { dateTime: value => value }, onShowMessage() {} })).replace(/<[^>]+>/g, ' ');

test('product evidence shows identities, differences, messages and query references without fetching', () => {
  const original = globalThis.fetch; globalThis.fetch = () => { throw new Error('No query on render'); };
  try {
    const text = render({ checkedAt: '2026-12-14T18:00:00Z', cases: [{ pair: { requested_product: 'Producto 5 mg', responded_product: 'Producto 10 mg' },
      requested: { name: 'Producto 5 mg', code: '1001', localCode: '1', ingredient: 'Ingrediente', concentration: '5 mg', presentation: 'Tableta' },
      responded: { name: 'Producto 10 mg', code: '1002', localCode: '2', ingredient: 'Ingrediente', concentration: '10 mg', presentation: 'Tableta' },
      value: 1, reason: 'Diferencia confirmada.', differences: [{ field: 'concentration', label: 'Concentración', requested: '5 mg', responded: '10 mg' }],
      requestIds: ['query-original', 'query-response'], evidence: [{ messageId: 'm0', quote: 'Busco Producto 5 mg.' }, { messageId: 'm1', quote: 'Tenemos Producto 10 mg.' }] }] });
    for (const phrase of ['Solicitado por el cliente', 'Respondido por el asistente', 'Confusión confirmada', 'Concentración', '5 mg', '10 mg',
      'Diferencias encontradas', 'Ver mensaje en la conversación', 'query-original', 'query-response', 'alternativa ofrecida explícitamente']) assert.ok(text.includes(phrase), phrase);
    assert.match(render(null), /después de completar la evaluación general/);
    assert.match(render({ cases: [{ value: null, reason: 'Datos ambiguos.' }] }), /Pendiente de verificar/);
    assert.match(render({ cases: [{ value: 0, reason: 'Alternativa explícita.' }] }), /Sin confusión confirmada/);
  } finally { globalThis.fetch = original; }
});
test('catalog edits preserve the integrated contract and both messages link to the flag', () => {
  const item = { phase: 2, type: 'Flag', method: 'IA + código', availability: { canActivate: true, integration: 'onelake-product', reason: 'Catálogo OneLake.' } };
  assert.equal(canActivateCatalogDraft(item, item), true);
  for (const change of [{ phase: 1 }, { method: 'IA' }, { type: 'Métrica' }]) assert.equal(canActivateCatalogDraft(item, { ...item, ...change }), false);
  const variable = { id: 'asistente_confundio_producto', ...item, kind: 'normal', automaticFlagVisible: true,
    result: { status: 'evaluado', value: 1, integration: 'onelake-product', comparison: { codeOnly: true }, evidence: [{ messageId: 'm0', quote: 'Pedido' }, { messageId: 'm1', quote: 'Respuesta' }] } };
  const flags = buildMessageFlags({ messages: [{ id: 'm0', text: 'Pedido' }, { id: 'm1', text: 'Respuesta' }], variables: [variable] });
  assert.deepEqual(flags.byMessage.get('m0'), [variable]); assert.deepEqual(flags.byMessage.get('m1'), [variable]);
});
