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

const folder = await mkdtemp(join(tmpdir(), 'pulso-substitution-ui-')), require = createRequire(import.meta.url);
let Evidence;
try {
  const result = await build({ entryPoints: [fileURLToPath(new URL('../src/components/SubstitutionVerificationEvidence.jsx', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'esm', jsx: 'automatic',
    plugins: [{ name: 'packages', setup(builder) { builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true })); } }] });
  const file = join(folder, 'evidence.mjs'); await writeFile(file, result.outputFiles[0].text);
  Evidence = (await import(pathToFileURL(file).href)).default;
} finally { await rm(folder, { recursive: true, force: true }); }
const render = verification => renderToStaticMarkup(createElement(Evidence, { verification, clock: { dateTime: value => value }, onShowMessage() {} })).replace(/<[^>]+>/g, ' ');

test('substitution evidence identifies the declared target and makes current reference and inventory limits visible without a query', () => {
  const original = globalThis.fetch; globalThis.fetch = () => { throw new Error('No query on render'); };
  try {
    const text = render({ cases: [{ productName: 'Pedido sintético', product: { name: 'Pedido sintético', localCode: '1', substituteCode: '2', substituteName: 'Alternativa sintética', substitutes: [{ ownBrand: 'Marca Propia' }] },
      value: 1, reason: 'El catálogo declara un sustituto.', offerStatus: 'No se ofreció.', checkedAt: '2026-12-08T15:00:00Z', requestId: 'synthetic-query',
      requestEvidence: [{ messageId: 'm0', quote: 'Busco producto.' }], offerEvidence: [] }] });
    for (const phrase of ['Sustituto declarado en OneLake', 'catálogo actual del país', 'no confirma existencias', 'Alternativa sintética', 'Marca Propia', 'No se ofreció.', 'Busco producto.', 'Ver mensaje en la conversación', 'synthetic-query']) assert.ok(text.includes(phrase), phrase);
    assert.match(render(null), /terminar la evaluación general/);
    assert.match(render({ cases: [{ productName: 'Ambiguo', value: null, reason: 'Sin confirmar.', offerStatus: 'No evaluado' }] }), /No evaluado/);
  } finally { globalThis.fetch = original; }
});
test('all four catalog controls preserve their implemented Flag or Calculado contract', () => {
  for (const [type, method] of [['Flag', 'IA + código'], ['Calculado', 'Cálculo']]) {
    const item = { phase: 2, type, method, availability: { canActivate: true, integration: 'onelake-substitution', reason: 'Sustituto declarado en OneLake.' } };
    assert.equal(canActivateCatalogDraft(item, item), true); assert.match(activationReason(item), /OneLake/);
    for (const change of [{ phase: 1 }, { method: 'IA' }, { type: 'Métrica' }]) {
      assert.equal(canActivateCatalogDraft(item, { ...item, ...change }), false);
      assert.match(activationReason(item, { ...item, ...change }), /Conserva la fase 2/);
    }
  }
});
test('an omitted substitute flag links its request evidence to the conversation', () => {
  const variable = { id: 'sustituto_aplicable_no_ofrecido', type: 'Calculado', method: 'Cálculo', kind: 'normal', automaticFlagVisible: true,
    result: { status: 'evaluado', value: 1, integration: 'onelake-substitution', comparison: { codeOnly: true }, evidence: [{ messageId: 'm0', quote: 'Busco producto.' }] } };
  assert.deepEqual(buildMessageFlags({ messages: [{ id: 'm0', text: 'Busco producto.' }], variables: [variable] }).byMessage.get('m0'), [variable]);
});
