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

const folder = await mkdtemp(join(tmpdir(), 'pulso-onelake-evidence-')), require = createRequire(import.meta.url);
let components;
try {
  const result = await build({ stdin: { contents: `export {default as fap} from './FapVerificationEvidence.jsx';
    export {default as price} from './PriceVerificationEvidence.jsx';
    export {default as substitution} from './SubstitutionVerificationEvidence.jsx';`,
    resolveDir: fileURLToPath(new URL('../src/components/', import.meta.url)) }, bundle: true, write: false,
    platform: 'node', format: 'esm', jsx: 'automatic', plugins: [{ name: 'packages', setup(builder) {
      builder.onResolve({ filter: /^[^./]/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }));
    } }] });
  const file = join(folder, 'evidence.mjs'); await writeFile(file, result.outputFiles[0].text);
  components = await import(pathToFileURL(file).href);
} finally { await rm(folder, { recursive: true, force: true }); }

for (const [name, integration] of [['fap', 'fap'], ['price', 'onelake-price'], ['substitution', 'onelake-substitution']]) {
  test(`${name}: query input, candidates, failed attempts and original message render inside the flag without fetching`, () => {
    const query = { id: 'query-1', integration, origin: 'automatic', status: 'completed',
      scope: { country: 'HN', unit: 'FA', productName: 'Producto sintético', faUsername: 'TEST.USER' },
      startedAt: '2026-12-08T16:00:00Z', finishedAt: '2026-12-08T16:00:01Z', requestId: 'query-reference',
      messageId: 'm1', quote: 'Mensaje de origen sintético.', currency: 'HNL',
      response: { complete: false, truncated: true, count: 1, scannedCount: 4, unidentifiedCount: 1,
        rejected: [{ product: 'Faptest 50mg', recordId: 'rejected-test', similarity: { reason: 'concentracion_o_presentacion_distinta' } }],
        items: [{ product: 'Producto sintético', name: 'Producto sintético',
        similarity: { reason: 'escritura_parecida_requiere_revision' },
        recordId: 'record-test', code: '001', branch: 'FA01', priceCents: 12550,
        substituteName: 'Sustituto sintético', substituteCode: '002', substitutes: [{ name: 'Sustituto sintético', ownBrand: 'Marca Propia' }] }] } };
    const verification = { cases: [], consultations: [query, { ...query, id: 'query-2', status: 'error', response: undefined, errorCode: 'ONELAKE_QUERY_FAILED' }] };
    const original = globalThis.fetch; globalThis.fetch = () => { throw new Error('Opening evidence cannot query OneLake'); };
    try {
      const text = renderToStaticMarkup(createElement(components[name], { verification,
        result: { status: 'no_evaluado', value: null, verification, reason: 'Pendiente.' },
        clock: { dateTime: value => value }, onShowMessage() {} })).replace(/<[^>]+>/g, ' ');
      for (const phrase of ['Consultas a OneLake (2)', 'Producto sintético', 'Respuesta truncada', 'Consulta fallida',
        'query-reference', 'TEST.USER', 'Mensaje de origen sintético.', 'Ver mensaje de origen de la consulta']) assert.ok(text.includes(phrase), phrase);
      if (name === 'price') assert.match(text, /HNL\s*125[.,]50/);
      if (name === 'substitution') assert.match(text, /Sustituto sintético/);
      if (name === 'fap') {
        for (const phrase of ['Registros de FA Procesos revisados: 4', 'sin nombre de producto identificable',
          'Nombre parecido', 'Registros descartados', 'Faptest 50mg', 'concentración o presentación distinta']) assert.ok(text.includes(phrase), phrase);
      }
      assert.ok(!text.includes('Sí registrado en FA Procesos'));
    } finally { globalThis.fetch = original; }
  });
}
