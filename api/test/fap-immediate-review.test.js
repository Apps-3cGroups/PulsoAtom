import test from 'node:test';
import assert from 'node:assert/strict';
import { findAdvisorFapImmediate } from '../src/services/advisor-fap-shortages.js';
import { enqueueFapAfterEvaluation, runAutomaticFapCheck, recoverAutomaticFap, recoverMappedFap } from '../src/fap-automatic-review.js';
import { fapCountryUnits } from '../src/fap-policy.js';
import { verifyImmediateFap } from '../src/fap-immediate-review.js';
import { fixture } from './fixtures/fap-state.js';
import { sourceFingerprint } from '../src/evaluation-context.js';
import { FapShortagePilotStore } from '../src/fap-shortage-pilot-store.js';
import { hasIdentifiedFapProductName } from '../src/services/fap-product-name.js';
import { memoryJournal } from './fixtures/onelake-journal.js';
import { digest } from '../src/evaluation-context.js';

const ID = 'asistente_no_registro_faltante_agotado';
const env = { GATEWAY_BASE_URL: 'https://gateway.example.invalid', GATEWAY_PORTAL_KEY: 'portal-pulso', AGENT_SHARED_TOKEN: 'test-only-synthetic-token' };
const reportedAt = '2026-12-05T12:00:00.000Z', checkedAt = '2026-12-07T16:00:00.000Z';
const sample = { recordId: '001', enteredAt: '2026-12-07T15:00:00Z', unit: 'TESTPA', branch: '003',
  regionalProductCode: '004', product: 'Faptest 5mg', reason: null, action: null, username: 'TEST.USER', userKey: '001' };
function connector(rows = [], truncated = false) {
  const calls = [];
  return { calls, fetchImpl: async (url, options) => {
    if (url.endsWith('/v1/tools')) return Response.json({ tools: [{ key: 'onelake', status: 'active' }] });
    calls.push(JSON.parse(options.body).body.query);
    return Response.json({ ok: true, tool_key: 'onelake', method: 'POST', path: '/query', request_uuid: 'test-immediate',
      upstream_status_code: 200, response: { columns: Object.keys(sample), rows, row_count: rows.length, truncated } });
  } };
}
test('la consulta regional llega al instante actual, incluyendo registros posteriores a 48 horas', async () => {
  const remote = connector([sample]);
  const result = await findAdvisorFapImmediate({ mapping: { faUsername: 'TEST.USER' },
    input: { reportedAt, checkedAt, unit: 'TESTPA', productName: 'Faptest 5 mg' }, env, fetchImpl: remote.fetchImpl });
  assert.equal(result.complete, true); assert.equal(result.matches.length, 1);
  assert.equal(result.through, checkedAt);
  assert.match(remote.calls[0], /'TESTPA'/);
  assert.match(remote.calls[0], /2026-12-07T16:00:00.000Z/);
  assert.doesNotMatch(remote.calls[0], /INTERVAL|2026-12-07T12:00:00/);
});
test('sin resultados es una consulta completa; truncamiento y fechas sin zona no lo son', async () => {
  for (const [rows, truncated, complete] of [[[], false, true], [[sample], true, false], [[{ ...sample, enteredAt: '2026-12-07 15:00:00' }], false, false]]) {
    const remote = connector(rows, truncated);
    const r = await findAdvisorFapImmediate({ mapping: { faUsername: 'TEST.USER' },
      input: { reportedAt, checkedAt, unit: 'TESTPA', productName: 'Faptest 5mg' }, env, fetchImpl: remote.fetchImpl });
    assert.equal(r.complete, complete);
  }
});

test('la similitud recorre los registros del asesor, sin filtrar por nombre exacto ni código; conserva descartes y datos incompletos', async () => {
  const rows = [sample, { ...sample, recordId: '2', product: 'Faptesst 5mg' },
    { ...sample, recordId: '3', product: 'Faptest 50mg' }, { ...sample, recordId: '4', product: 'Otroproducto 5mg' }];
  const remote = connector(rows);
  const input = { reportedAt, checkedAt, unit: 'TESTPA', productName: 'Faptest 5mg' };
  const result = await findAdvisorFapImmediate({ mapping: { faUsername: 'TEST.USER' }, input, env, fetchImpl: remote.fetchImpl });
  assert.equal(result.scannedCount, 4);
  assert.deepEqual(result.matches.map(row => row.similarity.kind), ['equivalent', 'similar']);
  assert.deepEqual(result.rejected.map(row => row.product), ['Faptest 50mg']);
  assert.equal(result.complete, true);
  const where = remote.calls[0].split('WHERE')[1];
  assert.doesNotMatch(where, /descripcion_producto|codigo_producto_regional|Faptest/);
  for (const product of [null, 'el medicamento que solicita']) {
    const invalid = connector([{ ...sample, product }]);
    const result = await findAdvisorFapImmediate({ mapping: { faUsername: 'TEST.USER' }, input, env, fetchImpl: invalid.fetchImpl });
    assert.equal(result.complete, false);
    assert.equal(result.unidentifiedCount, 1);
  }
  const ambiguous = connector([sample, { ...sample, recordId: '2', userKey: 'other-person' }]);
  assert.equal((await findAdvisorFapImmediate({ mapping: { faUsername: 'TEST.USER' }, input, env, fetchImpl: ambiguous.fetchImpl })).complete, false);
});

test('desde el conector hasta el flag: registro, parecido, ausencia, dosis distinta y respuesta incompleta conservan su evidencia', async () => {
  for (const [names, status, value] of [
    [['FAPTEST 5 mg', 'Faptest 5mg'], 'registrado', 0],
    [['Faptesst 5mg'], 'pendiente', null], [['Faptest'], 'pendiente', null],
    [[], 'omision_confirmada', 1], [['Faptest 50mg'], 'omision_confirmada', 1],
    [['el medicamento que solicita'], 'pendiente', null],
  ]) {
    const f = fixture(), mapping = f.state.advisorMappings[0], journal = memoryJournal();
    const check = { ...f.row, productName: 'Faptest 5mg', agreed: true };
    const remote = connector(names.map((product, i) => ({ ...sample, product, recordId: String(i + 1),
      unit: 'FA', username: mapping.faUsername, enteredAt: '2026-11-27T13:00:00Z' })));
    await verifyImmediateFap({ check, mapping, country: 'HN', unit: 'FA', now: new Date(f.row.checkedAt), journal,
      repository: { async save(rows) { f.state.fapShortageReviews = rows; } },
      lookup: args => findAdvisorFapImmediate({ ...args, env, fetchImpl: remote.fetchImpl }) });
    f.state.oneLakeQueries = journal.rows();
    const result = f.result().result, saved = f.state.fapShortageReviews[0];
    assert.equal(saved.status, status, names.join(','));
    assert.equal(result.value, value, names.join(','));
    assert.equal(result.verification.cases[0].status, status);
    const consultation = result.verification.consultations[0];
    assert.equal(consultation.scope.productName, 'Faptest 5mg');
    assert.equal(consultation.requestId, 'test-immediate');
    assert.equal(consultation.response.scannedCount, names.length);
    if (status === 'registrado') {
      assert.equal(result.verification.cases[0].recordId, '1');
      assert.equal(result.verification.cases[0].matching.method, 'equivalent_name');
      assert.equal(consultation.response.items[0].similarity.kind, 'equivalent');
      saved.report.product = 'Faptest 50mg';
      assert.equal(f.result().result.value, null);
      assert.equal(f.result().result.verification.cases[0].recordId, undefined);
    }
    if (names[0] === 'Faptest 50mg') assert.equal(consultation.response.rejected[0].product, names[0]);
  }
});

test('revisión manual vuelve a consultar y permite confirmar un candidato parecido, pero no una dosis incompatible', async () => {
  const f = fixture(), mapping = f.state.advisorMappings[0], rows = [];
  const check = { ...f.row, productName: 'Faptest 5mg', agreed: true };
  const execute = (product, selectedMatchId) => verifyImmediateFap({ check, mapping, country: 'HN', unit: 'FA',
    now: new Date(f.row.checkedAt), origin: 'manual', selectedMatchId,
    repository: { async save(decisions) { rows.push(...decisions); } },
    lookup: async ({ input }) => ({ requestId: 'q', complete: true, truncated: false, from: check.reportedAt,
      through: input.checkedAt, matches: [{ ...sample, id: 'choice', product, enteredAt: '2026-11-27T13:00:00Z' }] }) });
  await assert.rejects(execute('Faptesst 5mg'), { code: 'FAP_MATCH_REVIEW_REQUIRED' });
  await assert.rejects(execute('Faptest 50mg', 'choice'), { code: 'FAP_MATCH_REVIEW_REQUIRED' });
  await execute('Faptesst 5mg', 'choice');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'registrado');
  assert.equal(rows[0].matching.method, 'manual_selection');
});
test('configurar países es explícito y un país desconocido nunca hereda la unidad de Honduras', () => {
  assert.deepEqual(fapCountryUnits({}), { HN: 'FA', SV: 'FE', CR: 'CR', GT: 'FG', PA: 'FP', NI: 'FV', MX: 'FM', DO: 'FD' });
  assert.equal(fapCountryUnits({}).CO, undefined);
  assert.equal(fapCountryUnits({}).AP, undefined);
  assert.equal(fapCountryUnits({}).PN, undefined);
  assert.equal(fapCountryUnits({}).RD, undefined);
  assert.equal(fapCountryUnits({ FAP_AUTOMATIC_HN_UNIT: 'TESTHN' }).HN, 'TESTHN');
  assert.equal(fapCountryUnits({ FAP_COUNTRY_UNITS: '{"PA":"TESTPA"}' }).PA, 'TESTPA');
  assert.equal(fapCountryUnits({ FAP_COUNTRY_UNITS: '{"HN":"FA"}' }).SV, 'FE');
  assert.throws(() => fapCountryUnits({ FAP_COUNTRY_UNITS: '{"PA":"FA\u0027 OR 1=1"}' }));
});
for (const [country, unit] of Object.entries({ HN: 'FA', PA: 'FP', GT: 'FG', SV: 'FE', NI: 'FV', CR: 'CR', MX: 'FM', DO: 'FD' })) {
  test(`${country}: el fin de la evaluación encola una sola comprobación estable y el resultado aparece en el checklist`, async () => {
    const f = fixture(ID, country);
    for (const e of [f.pair.first, f.pair.second]) e.results.push({ variableId: 'productos_solicitados', status: 'evaluado', value: ['producto de prueba'] });
    const job = f.state.jobs.find(j => j.id === f.pair.jobId);
    f.pair.profiles.forEach((profile, i) => {
      Object.assign(profile, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
      Object.assign(i ? f.pair.second : f.pair.first, { profileId: profile.id, requestedProfileId: profile.id,
        provider: profile.provider, model: profile.model });
    });
    job.catalogVersions = structuredClone(f.pair.first.catalogVersions);
    job.fapChecklistVersion = 2;
    assert.equal(enqueueFapAfterEvaluation(f.state, job, f.c), true);
    const check = f.state.fapAutomaticChecks[0];
    assert.equal(check.country, country); assert.equal(check.productName, 'producto de prueba');
    assert.equal(enqueueFapAfterEvaluation(f.state, job, f.c), true);
    assert.equal(f.state.fapAutomaticChecks[0].id, check.id);
    const now = new Date('2026-11-27T13:00:00.000Z'), journal = memoryJournal();
    await runAutomaticFapCheck({ check, units: fapCountryUnits({}), now, journal,
      reader: { async read() { return { conversations: [f.c] }; }, async readFapPilotEvents() {
        return [{ country, documentId: f.c.sourceDocumentId, messageId: check.messageId, reportedAt: check.reportedAt, atomAdvisorId: '9' }];
      } }, advisorMappings: { async list() { return f.state.advisorMappings; } },
      repository: { async save(rows) { f.state.fapShortageReviews = rows; } },
      lookup: async ({ input }) => {
        assert.equal(input.unit, unit);
        return { requestId: 'query-now', complete: true, truncated: false, matches: [], from: input.reportedAt, through: input.checkedAt };
      } });
    assert.equal(f.result().result.value, 1);
    assert.match(f.result().result.reason, /al consultar/);
    assert.equal(f.result().effective, true);
    // A real execution starts with this conversation's queued check; the only
    // substitute in this test is the external response, never a saved verdict.
    await runAutomaticFapCheck({ check, units: fapCountryUnits({}), now, journal,
      reader: { async read() { return { conversations: [f.c] }; }, async readFapPilotEvents() {
        return [{ country, documentId: f.c.sourceDocumentId, messageId: check.messageId, reportedAt: check.reportedAt, atomAdvisorId: '9' }];
      } }, advisorMappings: { async list() { return f.state.advisorMappings; } },
      repository: { async save(rows) { f.state.fapShortageReviews = rows; } },
      lookup: async ({ input }) => {
        assert.equal(input.unit, unit);
        assert.equal(input.productName, check.productName);
        return { requestId: 'query-registered', complete: true, truncated: false,
          from: input.reportedAt, through: input.checkedAt, matches: [{ recordId: 'synthetic-record',
            product: check.productName, branch: `${unit}01`, regionalProductCode: 'synthetic-product',
            enteredAt: '2026-11-27T12:30:00Z' }] };
      } });
    f.state.oneLakeQueries = journal.rows();
    const registered = f.result();
    assert.deepEqual(registered.result.verification.consultations.map(q => q.requestId), ['query-now', 'query-registered']);
    assert.equal(registered.result.value, 0);
    assert.equal(registered.effective, false);
    assert.equal(f.view().variables.find(v => v.id === 'faltante_agotado').effective, true);
    assert.equal(registered.result.verification.cases[0].status, 'registrado');
    assert.equal(registered.result.verification.cases[0].recordId, 'synthetic-record');
    assert.equal(registered.result.verification.cases[0].messageId, check.messageId);
    assert.equal(registered.result.verification.cases[0].requestId, 'query-registered');
    f.state.advisorMappings[0].version++;
    assert.equal(f.result().result.value, null);
  });
}
test('sin vínculo activo, país configurado o consenso no se consulta ni se inventa un resultado', async () => {
  const writes = [], f = fixture(ID, 'PA'), mapping = f.state.advisorMappings[0];
  const check = { ...f.row, candidateId: f.row.candidateId, agreed: true, productName: 'Producto de prueba' };
  let calls = 0;
  const execute = overrides => verifyImmediateFap({ check, country: 'PA', mapping, unit: 'TESTPA', now: new Date(f.row.checkedAt),
    repository: { async save(rows) { writes.push(...rows); } }, lookup: async () => { calls++; }, ...overrides });
  await execute({ mapping: { ...mapping, country: 'HN' } });
  await execute({ mapping: { ...mapping, active: false } });
  await execute({ unit: undefined });
  await execute({ check: { ...check, agreed: false } });
  assert.equal(calls, 0);
  assert.ok(writes.every(row => row.status === 'pendiente'));
});
const genericNames = ['el medicamento', 'ESTE PRODUCTO', 'las tabletas de 20 mg', 'lo solicitado', '',
  'el medicamento que solicita', 'EL MEDICAMENTO QUE SOLICITÓ', 'el medicamento que recomendaron',
  'el producto que necesita el cliente', 'lo que pidió', 'la medicina de la receta',
  'el de la foto', 'el medicamento solicitado por el cliente', 'enjuage bucal', 'probiioticos'];
test('una descripción genérica queda pendiente sin consultar ni sostener un flag guardado', async () => {
  for (const name of genericNames) {
    assert.equal(hasIdentifiedFapProductName(name), false);
    const f = fixture(ID, 'SV'), rows = [];
    await verifyImmediateFap({ check: { ...f.row, productName: name, agreed: true }, country: 'SV',
      mapping: f.state.advisorMappings[0], unit: 'FE', now: new Date(f.row.checkedAt),
      lookup: async () => { assert.fail('Una categoría no debe consultarse como producto.'); },
      repository: { async save(decisions) { rows.push(...decisions); } } });
    assert.equal(rows[0].status, 'pendiente');
    assert.equal(rows[0].reason, 'nombre_del_faltante_sin_identificar');
    Object.assign(f.row, { policyVersion: 2, country: 'SV', agreed: true, origin: 'automatic',
      scope: { unit: 'FE', productLookup: name },
      query: { complete: true, from: f.row.reportedAt, through: f.row.checkedAt, matchCount: 0 } });
    assert.equal(f.result().result.value, null);
    assert.equal(f.result().effective, false);
    assert.match(f.result().result.reason, /Falta identificar un único producto/);
  }
  for (const name of ['Carvedi-Denk 6.25mg 30 Tabletas', 'Paracetamol', 'Crema Nivea', 'Tirzepatida 5 mg', 'B12']) {
    assert.equal(hasIdentifiedFapProductName(name), true);
  }
});
test('el conector también rechaza descripciones genéricas antes de llamar al Gateway', async () => {
  for (const name of genericNames.filter(Boolean)) {
    await assert.rejects(findAdvisorFapImmediate({ mapping: { faUsername: 'TEST.USER' },
      input: { reportedAt, checkedAt, unit: 'TESTPA', productName: name }, env,
      fetchImpl: async () => assert.fail('No debe descubrir herramientas ni consultar OneLake.') }), { name: 'ZodError' });
  }
});
test('la cola descarta una referencia genérica y conserva el nombre explícito del contexto cercano', () => {
  for (const product of [null, 'Paracetamol']) {
    const f = fixture(ID, 'SV'), job = f.state.jobs.find(j => j.id === f.pair.jobId);
    f.c.messages[0].text = 'No tenemos el medicamento que solicita.';
    if (product) f.c.messages.unshift({ id: '320', actor: 'cliente', text: `¿Tiene ${product}?`, timestamp: f.row.reportedAt });
    f.pair.profiles.forEach((profile, i) => {
      Object.assign(profile, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
      const evaluation = i ? f.pair.second : f.pair.first;
      Object.assign(evaluation, { profileId: profile.id, requestedProfileId: profile.id,
        provider: profile.provider, model: profile.model, sourceHash: sourceFingerprint(f.c) });
      evaluation.results.push({ variableId: 'productos_solicitados', status: 'evaluado',
        value: ['el medicamento que solicita', ...(product ? [product] : [])] });
    });
    job.catalogVersions = structuredClone(f.pair.first.catalogVersions);
    job.fapChecklistVersion = 2;
    assert.equal(enqueueFapAfterEvaluation(f.state, job, f.c), true);
    assert.equal(f.state.fapAutomaticChecks[0].productName, product);
  }
});
test('el cambio de origen antes de procesar invalida la comprobación en cola', async () => {
  const f = fixture(ID, 'SV'), check = { ...f.row, sourceHash: sourceFingerprint(f.c) };
  f.c.messages[0].text += ' cambió';
  let called = false;
  assert.equal(await runAutomaticFapCheck({ check, reader: { async read() { return { conversations: [f.c] }; } },
    advisorMappings: { async list() { called = true; return []; } } }), false);
  assert.equal(called, false);
});
test('la recuperación reabre solo pendientes terminados y conserva decisiones y tareas en curso', async () => {
  const statements = [];
  const store = new FapShortagePilotStore({ async execute(sql, args) { statements.push({ sql, args }); return [{ affectedRows: 2 }]; } });
  assert.equal(await store.recoverPendingAutomatic(reportedAt, [{ id: 'test' }]), 2);
  assert.match(statements[0].sql, /completed_at IS NOT NULL AND c.lease_token IS NULL/);
  assert.match(statements[0].sql, /NOT EXISTS/);
  assert.deepEqual(statements[0].args, [JSON.stringify([{ id: 'test' }]), reportedAt, 0]);
  assert.match(statements[0].sql, /c.payload = fresh.item/);
  assert.match(statements[0].sql, /evaluationIds/);
  assert.match(statements[0].sql, /productContextVersion/);
});
test('la recuperación de una evaluación regional completa no vuelve a inferir ni duplica comprobaciones', async () => {
  const f = fixture(ID, 'SV'), job = f.state.jobs.find(row => row.id === f.pair.jobId);
  f.pair.profiles.forEach((profile, i) => {
    Object.assign(profile, { id: i ? 'gemma-local' : 'clef-local', provider: 'gateway', model: `local-${i}` });
    Object.assign(i ? f.pair.second : f.pair.first, { profileId: profile.id, requestedProfileId: profile.id,
      provider: profile.provider, model: profile.model });
  });
  job.catalogVersions = structuredClone(f.pair.first.catalogVersions); job.fapChecklistVersion = 2;
  const queued = new Map(), pages = [];
  const store = { fapShortagePilot: {
    async recoverPendingAutomatic() {},
    async readRecoveryConversationIds(since, after) { pages.push(after); return after ? [] : [f.c.id]; },
    async queueAutomatic(checks) { for (const check of checks) queued.set(check.id, check); },
  }, async readFapRecoveryContext(ids) { assert.deepEqual(ids, ['123']); return f.state; } };
  await recoverAutomaticFap(store, new Date('2026-12-01T12:00:00Z'));
  await recoverAutomaticFap(store, new Date('2026-12-01T12:00:00Z'));
  assert.equal(queued.size, 1);
  const [newCheck] = queued.values();
  assert.equal(newCheck.similarityVersion, 1);
  assert.notEqual(newCheck.id, digest([newCheck.candidateId, newCheck.evaluationIds, 2]));
  assert.deepEqual(pages, ['', '123', '', '123']);
  const reopened = [];
  store.fapShortagePilot.mappingCandidates = async () => [f.c.id];
  store.fapShortagePilot.recoverPendingAutomatic = async (_, checks, opts) => {
    assert.equal(opts.mappingOnly, true);
    reopened.push(...checks);
  };
  const event = { ...newCheck, atomAdvisorId: '9', country: 'GT' };
  store.reader = { readFapPilotEvents: async () => [event] };
  await recoverMappedFap(store, f.state.advisorMappings);
  assert.equal(reopened.length, 0);
  event.country = 'SV';
  await recoverMappedFap(store, f.state.advisorMappings);
  assert.deepEqual(reopened, [newCheck]);
  assert.equal(f.state.evaluations.length, 2);
});

test('la simulación del retroactivo aplica los mismos filtros sin modificar la cola', async () => {
  const store = new FapShortagePilotStore({ async execute(sql, args) {
    assert.match(sql, /^SELECT COUNT/);
    assert.doesNotMatch(sql, /UPDATE|INSERT|DELETE/);
    assert.match(sql, /operational_refs/);
    assert.match(sql, /manual/);
    assert.equal(args.at(-1), 1);
    return [[{ n: 1 }]];
  } });
  assert.equal(await store.recoverPendingAutomatic(reportedAt, [{ id: 'test' }], { preview: true, replay: true }), 1);
  assert.equal(await store.recoverPendingAutomatic(reportedAt, []), 0);
});
