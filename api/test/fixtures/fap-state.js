import { createState } from '../../src/data/seed.js';
import { conversationView } from '../../src/domain.js';
import { fapIndicators, pendingFapResult } from '../../src/fap-indicators.js';
import { dualizeEvaluation } from './dual-state.js';
const ID = 'asistente_no_registro_faltante_agotado';
export function fixture(id = ID, country = 'HN') {
  const state = createState(false), dependency = fapIndicators[id].dependency;
  state.catalog = state.catalog.filter(v => [id, dependency].includes(v.id)).map(v => ({ ...v, active: true }));
  state.catalogVersions = state.catalog.map(v => ({ id: `${v.id}:${v.version}`, itemId: v.id, version: v.version, snapshot: structuredClone(v) }));
  const c = { id: '123', sourceDocumentId: 'doc', country, countryName: 'Honduras', agent: { id: '9', name: 'Asesor de prueba' },
    client: { name: 'Cliente de prueba' }, date: '2026-11-27', startedAt: '2026-11-27T12:00:00.000Z', completed: true,
    messages: [{ id: '321', actor: 'humano', text: 'El producto de prueba está agotado.', timestamp: '2026-11-27T12:00:00.000Z' }],
    topics: [], media: [], evaluationId: 'evaluation' };
  state.conversations = [c];
  const variable = state.catalog.find(v => v.id === id);
  state.evaluations = [{ id: 'evaluation', conversationId: c.id, createdAt: '2026-12-01T12:00:00.000Z',
    catalogVersions: state.catalog.map(v => ({ id: v.id, version: v.version, active: true })),
    results: [{ variableId: dependency, method: 'IA', status: 'evaluado', value: 1, reason: 'Faltante explícito.',
      evidence: [{ messageId: '321', quote: c.messages[0].text }] }, pendingFapResult(variable, 'HN')] }];
  const pair = dualizeEvaluation(state, c);
  const mapping = { id: 'mapping', active: true, country, version: 2, atomAdvisorId: '9', faUsername: 'USER.TEST' };
  state.advisorMappings = [mapping];
  const row = { id: 'check', candidateId: 'candidate', type: fapIndicators[id].type, conversationId: c.id,
    documentId: c.sourceDocumentId, sourceHash: pair.first.sourceHash, messageId: '321', reportedAt: c.messages[0].timestamp,
    deadline: '2026-11-29T12:00:00.000Z', checkedAt: '2026-12-01T12:00:00.000Z',
    evaluationIds: [pair.first.id, pair.second.id], mappingId: 'mapping', mappingVersion: 2, atomAdvisorId: '9', faUsername: 'USER.TEST',
    scope: { unit: 'FA', regionalProductCode: '00123', reference: 'Producto verificado' }, requestId: 'query-test',
    status: 'omision_confirmada', flagId: id,
    coverage: { type: fapIndicators[id].type, unit: 'FA', from: '2026-11-27T06:00:00.000Z', through: '2026-11-30T06:00:00.000Z', reference: 'Certificación BI de prueba' } };
  state.fapShortageReviews = [row];
  const view = () => conversationView(state, c, undefined, true);
  const result = () => view().variables.find(v => v.id === id);
  return { state, c, row, pair, variable, view, result };
}

