import { digest } from './evaluation-context.js';
import { fapIndicators } from './fap-indicators.js';
import { FAP_POLICY_VERSION } from './fap-policy.js';
import { fapPilotWindow } from './fap-shortage-pilot.js';
import { findAdvisorFapImmediate, fapReportTime } from './services/advisor-fap-shortages.js';
import { normalizeFapProductName, hasIdentifiedFapProductName } from './services/fap-product-name.js';
import { AppError } from './errors.js';
import { queryForFlag } from './onelake-flag-queries.js';
import { compareFapProducts, selectFapProductMatch, FAP_SIMILARITY_VERSION } from './services/fap-product-similarity.js';

export async function verifyImmediateFap({ check, mapping, unit, repository, country,
  now = new Date(), origin = 'automatic', regionalProductCode, branch, selectedMatchId, adminId,
  lookup = findAdvisorFapImmediate, ambiguous = false, journal }) {
  const checkedAt = now.toISOString();
  const outcome = { id: digest([check.candidateId || check.id, origin, FAP_POLICY_VERSION,
    origin === 'automatic' ? null : regionalProductCode || normalizeFapProductName(check.productName)]),
    candidateId: check.candidateId || check.id, conversationId: check.conversationId,
    documentId: check.documentId, sourceHash: check.sourceHash, messageId: check.messageId,
    reportedAt: check.reportedAt, type: check.type, evaluationIds: check.evaluationIds, agreed: check.agreed === true,
    origin, policyVersion: FAP_POLICY_VERSION, similarityVersion: FAP_SIMILARITY_VERSION, country, checkedAt, deadline: null, status: 'pendiente',
    ...(check.productContext ? { productContext: check.productContext } : {}),
    ...(adminId ? { adminId } : {}),
    scope: { unit, branch, regionalProductCode, productLookup: check.productName },
  };
  const pending = async (reason, retry = false) => { await repository.save([{ ...outcome, reason }]); return retry; };
  if (Date.parse(check.reportedAt) < fapPilotWindow(now).from.getTime()) return pending('fuera_de_retencion');
  if (!Number.isFinite(Date.parse(check.reportedAt)) || Date.parse(check.reportedAt) > now.getTime()) return pending('hora_de_ingreso_sin_verificar');
  if (!mapping?.active || mapping.country !== country || !mapping.atomAdvisorId || !mapping.faUsername) return pending('vinculo_de_fa_sin_verificar');
  if (ambiguous) return pending('mapeo_ambiguo');
  Object.assign(outcome, { atomAdvisorId: mapping.atomAdvisorId, mappingId: mapping.id,
    mappingVersion: mapping.version, faUsername: mapping.faUsername });
  if (!unit) return pending('unidad_del_pais_sin_configurar');
  if (!regionalProductCode && !hasIdentifiedFapProductName(check.productName)) return pending('nombre_del_faltante_sin_identificar');
  if (origin === 'automatic' && !check.agreed) return pending('deteccion_sin_consenso');
  let result;
  try {
    const input = { reportedAt: check.reportedAt, checkedAt, unit,
      ...(branch ? { branch } : {}), ...(regionalProductCode ? { regionalProductCode } : { productName: check.productName }) };
    result = await queryForFlag({ journal, check, integration: 'fap', origin,
      scope: { ...input, country, faUsername: mapping.faUsername }, lookup: () => lookup({ mapping, input }) });
  } catch (error) {
    outcome.errorCode = /^[A-Z][A-Z0-9_]{1,79}$/.test(error?.code || '') ? error.code : 'ONELAKE_QUERY_FAILED';
    return pending('error_de_consulta', true);
  }
  outcome.requestId = result.requestId;
  const selection = regionalProductCode ? { candidates: result.matches, selected: result.matches.length === 1 ? result.matches[0] : null }
    : selectFapProductMatch(check.productName, result.matches);
  outcome.matches = selection.candidates.map(row => ({ recordId: row.recordId, product: row.product,
    regionalProductCode: row.regionalProductCode, branch: row.branch,
    ...(row.similarity ? { similarity: row.similarity } : {}),
    enteredAt: Number.isFinite(fapReportTime(row.enteredAt)) ? new Date(fapReportTime(row.enteredAt)).toISOString() : null }));
  outcome.query = { complete: result.complete === true, from: result.from, through: result.through,
    matchCount: selection.candidates.length, scannedCount: result.scannedCount, unidentifiedCount: result.unidentifiedCount,
    rejectedCount: result.rejected?.length };
  if (!result.requestId) return pending('consulta_sin_referencia', true);
  if (result.truncated) return pending('consulta_truncada');
  if (!result.complete || result.unidentifiedCount > 0 || result.from !== new Date(check.reportedAt).toISOString() || result.through !== checkedAt
    || result.matches.some(row => !row.recordId || !row.branch || !Number.isFinite(fapReportTime(row.enteredAt))
      || fapReportTime(row.enteredAt) < Date.parse(check.reportedAt) || fapReportTime(row.enteredAt) > now.getTime()
      || (regionalProductCode ? row.regionalProductCode !== regionalProductCode : compareFapProducts(check.productName, row.product).kind === 'unidentified'))) {
    return pending('datos_de_consulta_incompletos');
  }
  const match = selectedMatchId ? selection.candidates.find(row => row.id === selectedMatchId) : selection.selected;
  if (origin === 'manual' && !regionalProductCode && (selectedMatchId && !match || selection.candidates.length && !selectedMatchId)) {
    throw new AppError(409, 'Actualiza la búsqueda y selecciona el registro del producto.', 'FAP_MATCH_REVIEW_REQUIRED');
  }
  if (selectedMatchId && !match) return pending('coincidencia_automatica_por_revisar');
  if (match) {
    const enteredAt = new Date(fapReportTime(match.enteredAt)).toISOString();
    Object.assign(outcome, { status: 'registrado', recordId: match.recordId, enteredAt,
      matching: { method: regionalProductCode ? 'regional_code' : origin === 'manual' ? 'manual_selection' : 'equivalent_name',
        ...(match.similarity ? { similarity: match.similarity } : {}) },
      report: { ...match, enteredAt }, scope: { ...outcome.scope, productName: match.product,
        regionalProductCode: match.regionalProductCode || regionalProductCode } });
  } else if (origin === 'automatic' && ['short_name', 'spelling'].includes(check.productContext?.method)) {
    // Approximate attribution may recover a verified registration. A negative
    // search does not establish that the advisor omitted this product.
    return pending('producto_contextual_por_revisar');
  } else if (!selection.candidates.length) {
    Object.assign(outcome, { status: 'omision_confirmada',
      flagId: Object.keys(fapIndicators).find(id => fapIndicators[id].type === check.type) });
  } else return pending('coincidencia_automatica_por_revisar');
  outcome.type = check.type;
  await repository.save([outcome]);
  return false;
}
