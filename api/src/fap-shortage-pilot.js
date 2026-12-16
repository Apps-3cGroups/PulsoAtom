import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from './errors.js';
import { digest, sourceFingerprint } from './evaluation-context.js';
import { validFapSimilarityDecision } from './services/fap-product-similarity.js';
import { fapNameWindow, fapPilotShortageWindow, fapReportTime, verifyAdvisorFapWindow } from './services/advisor-fap-shortages.js';
import { normalizeFapProductName, hasIdentifiedFapProductScope } from './services/fap-product-name.js';

export const pilotFlags = Object.freeze({
  no_manejado: 'asistente_no_registro_faltante_no_manejado',
  agotado: 'asistente_no_registro_faltante_agotado',
});
const baseFlags = { faltante_no_manejado: 'no_manejado', faltante_agotado: 'agotado' };
const limit = 20;
const hour = 3600000;
const zone = 'America/Tegucigalpa';
const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const id = z.string().regex(/^[1-9]\d{0,19}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const type = z.enum(['no_manejado', 'agotado']);
const iso = fapPilotShortageWindow.shape.reportedAt;
const reference = z.string().trim().min(3).max(200).regex(/^[^\p{Cc}]+$/u);
const uniqueBy = (items, key) => new Set(items.map(key)).size === items.length;
const candidateSelector = z.object({ conversationId: id, messageId: id, type }).strict();
const scope = fapPilotShortageWindow.omit({ reportedAt: true }).extend({
  mappingVersion: z.number().int().positive(),
  reference,
  // Accept prior private manifests and discard the branch-specific OneLake key.
  faUserKey: z.string().max(128).optional(),
}).transform(({ faUserKey: _legacyKey, ...input }) => input);
const coverage = z.object({
  unit: fapPilotShortageWindow.shape.unit, branch: fapPilotShortageWindow.shape.branch, type, from: iso, through: iso, reference,
}).strict().refine(row => Date.parse(row.from) <= Date.parse(row.through));
const conversationFapCodeInput = fapPilotShortageWindow.omit({ reportedAt: true }).extend({
  candidateId: hash,
  coverage: z.object({ from: iso, through: iso, reference }).strict()
    .refine(row => Date.parse(row.from) <= Date.parse(row.through), 'El inicio debe ser anterior al fin.').optional(),
});
export const conversationFapNameInput = fapNameWindow.omit({ reportedAt: true }).extend({ candidateId: hash });
export const conversationFapInput = z.union([
  conversationFapCodeInput,
  conversationFapNameInput.extend({ matchId: hash.optional() }),
]);
export const fapConversationId = id;
export const fapPilotManifest = z.object({
  advisorMappingIds: z.array(z.string().uuid()).min(1).max(3).refine(ids => uniqueBy(ids, value => value)),
  priority: z.array(candidateSelector).max(limit).default([]),
  cases: z.array(z.object({ candidateId: hash, scopes: z.array(scope).min(1).max(limit)
    .refine(rows => uniqueBy(rows, row => row.regionalProductCode)) }).strict()).max(limit)
    .refine(rows => uniqueBy(rows, row => row.candidateId)).default([]),
  coverage: z.array(coverage).max(limit).default([]),
}).strict();

const eventKey = ({ conversationId, messageId }) => `${conversationId}:${messageId}`;
const caseKey = item => `${eventKey(item)}:${item.type}`;
const status = reason => ({ status: 'pendiente', reason });
const toIso = time => new Date(time).toISOString();
const supply = (reason, evidence) => ({ ...status(reason), ...evidence });

export function fapPilotWindow(now) {
  const today = dateFormatter.format(now);
  // The seven published days exclude the current day in the pilot's zone.
  const unpublishedSince = Date.parse(`${today}T00:00:00-06:00`);
  return { from: new Date(unpublishedSince - 7 * 24 * hour), unpublishedSince };
}

export async function discoverFapPilot({ manifest, mappings, reader, repository, now, conversationId }) {
  const window = fapPilotWindow(now);
  const mappingByAuthor = new Map(mappings.map(mapping => [String(mapping.atomAdvisorId), mapping]));
  const advisorIds = [...mappingByAuthor.keys()];
  const latestMatureStart = new Date(now.getTime() - 48 * hour);
  const priorities = manifest?.priority || [];
  const preferred = new Set(priorities.map(caseKey));
  const preferredIds = [...new Set(priorities.map(row => row.conversationId))];
  const eventBatches = conversationId ? [await reader.readFapPilotEvents(advisorIds, { conversationIds: [conversationId] })] : await Promise.all([
    reader.readFapPilotEvents(advisorIds, { from: window.from, through: latestMatureStart }),
    reader.readFapPilotEvents(advisorIds, { conversationIds: preferredIds }),
  ]);
  const events = new Map(eventBatches.flat().filter(row => row.reportedAt).map(row => [eventKey(row), row]));
  const hits = await repository.readHits([...new Set([...events.values()].map(row => row.conversationId))], Object.keys(baseFlags));
  const groups = new Map();
  for (const hit of hits) {
    const event = events.get(eventKey(hit));
    const shortage = baseFlags[hit.variableId];
    if (!event || !shortage) continue;
    const item = { ...event, type: shortage };
    const key = caseKey(item);
    const reportedAt = Date.parse(item.reportedAt);
    if (!conversationId && !preferred.has(key) && (reportedAt < window.from.getTime() || reportedAt > latestMatureStart.getTime())) continue;
    if (!groups.has(key)) groups.set(key, { ...item, hits: [] });
    groups.get(key).hits.push(hit);
  }
  const ranked = [...groups.values()].sort((a, b) => Number(preferred.has(caseKey(b))) - Number(preferred.has(caseKey(a)))
    || b.reportedAt.localeCompare(a.reportedAt) || caseKey(a).localeCompare(caseKey(b)));
  const candidates = [];
  for (let offset = 0; offset < ranked.length && candidates.length < limit; offset += limit) {
    const batch = ranked.slice(offset, offset + limit);
    const { conversations } = await reader.read({ fresh: true, conversationIds: [...new Set(batch.map(row => row.conversationId))] });
    const byId = new Map(conversations.map(conversation => [conversation.id, conversation]));
    for (const { hits: matches, ...item } of batch) {
      const conversation = byId.get(item.conversationId);
      if (!conversation || conversation.country !== mappingByAuthor.get(item.atomAdvisorId)?.country || conversation.sourceDocumentId !== item.documentId
        || !conversation.messages.some(message => message.id === item.messageId && message.actor === 'humano' && message.timestamp === item.reportedAt)) continue;
      const sourceHash = sourceFingerprint(conversation);
      const confirmedHits = matches.filter(hit => hit.sourceHash === sourceHash);
      const { id: mappingId, version: mappingVersion, faUsername } = mappingByAuthor.get(item.atomAdvisorId);
      candidates.push({ ...item, country: conversation.country, id: digest([caseKey(item), sourceHash]), sourceHash, mappingId, mappingVersion,
        faUsername, evaluationIds: [...new Set(confirmedHits.map(hit => hit.evaluationId))].sort() });
    }
  }
  return candidates.slice(0, limit);
}

async function verifyCase({ candidate, scope: item, mapping, coverage, window, now, verify }) {
  const start = Date.parse(candidate.reportedAt);
  const end = start + 48 * hour;
  if (!candidate.evaluationIds.length) return status('evaluacion_de_otra_version');
  if (start < window.from.getTime()) return status('fuera_de_retencion');
  if (!mapping?.active || !mapping.faUsername || mapping.version !== candidate.mappingVersion
    || item && item.mappingVersion !== mapping.version) return status('vinculo_de_fa_sin_verificar');
  if (!item) return status('producto_o_unidad_sin_verificar');
  let result;
  try {
    const { unit, branch, regionalProductCode } = item;
    result = await verify({ mapping, input: { reportedAt: candidate.reportedAt, unit, branch, regionalProductCode }, pilot: true });
  } catch (error) {
    const errorCode = /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code || '') ? error.code : 'ONELAKE_QUERY_FAILED';
    return supply('error_de_consulta', { errorCode });
  }
  const query = { requestId: result.requestId, matches: result.matches.map(row => ({
    recordId: row.recordId, branch: row.branch?.toUpperCase(), enteredAt: row.enteredAt, reason: row.reason, action: row.action,
  })) };
  if (!result.requestId) return supply('consulta_sin_referencia', query);
  if (result.status === 'registrado') {
    const report = query.matches[0];
    return { status: 'registrado', requestId: result.requestId, recordId: report.recordId,
      enteredAt: toIso(fapReportTime(report.enteredAt)), report };
  }
  if (result.reason !== 'cobertura_de_bi_sin_confirmar') return supply(result.reason, query);
  if (now.getTime() < end) return supply('ventana_abierta', query);
  const certificate = coverage.find(row => row.type === candidate.type && row.unit === item.unit
    && (!row.branch || row.branch === item.branch)
    && Date.parse(row.from) <= start && Date.parse(row.through) >= end
    && Date.parse(row.through) <= window.unpublishedSince && Date.parse(row.through) <= now.getTime());
  if (end >= window.unpublishedSince || !certificate) return supply('cobertura_de_bi_sin_confirmar', query);
  return { status: 'omision_confirmada', flagId: pilotFlags[candidate.type], requestId: result.requestId, coverage: certificate };
}

export async function runFapPilot({ manifest, candidates, mappings, repository, adminId, now = new Date(),
  verify = verifyAdvisorFapWindow, reportOnly = false }) {
  const runId = randomUUID();
  const window = fapPilotWindow(now);
  const mappingById = new Map(mappings.map(row => [row.id, row]));
  const scopesByCase = new Map(manifest.cases.map(row => [row.candidateId, row.scopes]));
  if (manifest.cases.some(row => !candidates.some(candidate => candidate.id === row.candidateId))) {
    throw new AppError(409, 'Un caso verificado ya no pertenece a la muestra vigente. Vuelve a descubrir los candidatos.', 'FAP_PILOT_SOURCE_CHANGED');
  }
  const planned = candidates.flatMap(candidate => (scopesByCase.get(candidate.id) || [null]).map(item => ({ candidate, item })));
  if (planned.length > limit) throw new AppError(422, 'La corrida admite hasta 20 casos por producto.', 'FAP_PILOT_TOO_MANY_CASES');
  const checks = [];
  for (const { candidate, item } of planned) {
    const mapping = mappingById.get(candidate.mappingId);
    const decision = await verifyCase({ candidate, scope: item, mapping, coverage: manifest.coverage, window, now, verify });
    checks.push({ candidate, item, decision });
  }
  const recordKey = ({ item, decision }) => JSON.stringify([item.unit, decision.report.branch, decision.recordId]);
  const assigned = new Map();
  for (const check of checks.filter(row => row.decision.status === 'registrado')) {
    const key = recordKey(check);
    assigned.set(key, (assigned.get(key) || 0) + 1);
  }
  const rows = checks.map(({ candidate, item, decision }) => {
    const outcome = decision.status === 'registrado' && assigned.get(recordKey({ item, decision })) > 1
      ? supply('registro_coincide_con_varios_casos', { requestId: decision.requestId, recordId: decision.recordId })
      : decision;
    const productIdentity = item?.regionalProductCode
      ?? (item?.productLookup ? ['name', normalizeFapProductName(item.productLookup)] : null);
    return { ...candidate, ...outcome, id: digest([candidate.id, productIdentity]), candidateId: candidate.id,
      checkedAt: now.toISOString(), deadline: toIso(Date.parse(candidate.reportedAt) + 48 * hour),
      runId, adminId, scope: item, faUsername: mappingById.get(candidate.mappingId)?.faUsername };
  });
  if (!reportOnly) await repository.save(rows);
  const flags = { no_manejado: 0, agotado: 0 };
  const pending = {};
  let registered = 0;
  for (const row of rows) {
    if (row.status === 'registrado') registered++;
    else if (row.status === 'omision_confirmada') flags[row.type]++;
    else pending[row.reason] = (pending[row.reason] || 0) + 1;
  }
  return { runId, published: !reportOnly, casesReviewed: rows.length, registered, flags, pending, cases: rows };
}

export function visibleFapChecks(rows) {
  // Revalidate saved evidence when reading it, including decisions from older
  // workers. Keep the original audit record; insufficient identity cannot
  // publish an omission or a verified registration in any portal view.
  rows = rows.map(row => ['registrado', 'omision_confirmada'].includes(row.status)
    && !hasIdentifiedFapProductScope(row.scope)
    ? { ...row, status: 'pendiente', reason: 'nombre_del_faltante_sin_identificar',
      flagId: null, recordId: null, enteredAt: null, report: null, matches: [] } : row);
  rows = rows.map(row => !validFapSimilarityDecision(row)
    ? { ...row, status: 'pendiente', reason: 'coincidencia_automatica_por_revisar',
      flagId: null, recordId: null, enteredAt: null, report: null } : row);
  const immediate = new Set(rows.filter(row => row.policyVersion === 2).map(row => row.candidateId));
  rows = rows.filter(row => row.policyVersion === 2 || !immediate.has(row.candidateId));
  const resolved = new Set(rows.filter(row => row.scope).map(row => row.candidateId));
  const manualDecisions = new Set(rows.filter(row => row.origin !== 'automatic' && row.status !== 'pendiente')
    .map(row => row.candidateId));
  const nameKey = row => JSON.stringify([row.candidateId, normalizeFapProductName(row.scope?.productLookup)]);
  const registeredNames = new Set(rows.filter(row => row.status === 'registrado' && row.scope?.productLookup).map(nameKey));
  return rows.filter(row => (row.scope || !resolved.has(row.candidateId))
    && !(row.origin === 'automatic' && manualDecisions.has(row.candidateId))
    && !(row.status === 'pendiente' && !row.scope?.regionalProductCode && row.scope?.productLookup && registeredNames.has(nameKey(row))));
}

export function presentFapPilot(rows, catalog) {
  const cases = visibleFapChecks(rows).map(row => ({
    id: row.id, type: row.type, flagId: row.flagId || null, status: row.status, reason: row.reason || null,
    policyVersion: row.policyVersion || 1,
    messageId: row.messageId, reportedAt: row.reportedAt, deadline: row.deadline, checkedAt: row.checkedAt,
    productCode: row.scope?.regionalProductCode || null,
    productName: row.scope?.productName || row.scope?.productLookup || null,
    recordId: row.recordId || null, branch: row.report?.branch || row.scope?.branch || null,
    enteredAt: row.enteredAt || null, requestId: row.requestId || null,
    ...(row.origin === 'automatic' && { origin: row.origin, matches: row.matches || [] }),
  }));
  const flags = [...new Set(cases.filter(row => row.status === 'omision_confirmada').map(row => row.flagId))]
    .map(id => ({ id, name: catalog.find(item => item.id === id)?.name || id }));
  return { flags, cases };
}
