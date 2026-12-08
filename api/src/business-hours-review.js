import { extractBusinessHoursClaims, resolveHoursBranch } from './business-hours-claims.js';
import { BUSINESS_HOURS_POLICY_VERSION, BUSINESS_HOURS_SOURCE, businessHoursCountries, branchHoursQuality, sourceClock, hoursReason } from './business-hours-policy.js';
import { queryForFlag } from './onelake-flag-queries.js';

const sameClaim = (a, b) => ['messageId', 'quote', 'lineIndex', 'opening', 'closing', 'openingLiteral', 'closingLiteral'].every(k => a[k] === b[k]);
function decide(claim, branches, country) {
  if (claim.reason) return { reason: claim.reason };
  const resolved = resolveHoursBranch(claim, branches, country);
  if (resolved.reason) return resolved;
  const branch = resolved.branch, reason = branchHoursQuality(branch);
  if (reason) return { branch, reason };
  const different = !!(claim.opening && claim.opening !== sourceClock(branch.rawOpening)
    || claim.closing && claim.closing !== sourceClock(branch.rawClosing));
  return { branch, reason: different ? 'diferencia' : 'coincide', status: 'evaluado', value: different ? 1 : 0 };
}
export async function evaluateBusinessHours({ check, conversation, lookup, journal, now = () => new Date(), renew = async () => {} }) {
  const claims = extractBusinessHoursClaims(conversation), scope = businessHoursCountries[conversation.country];
  const result = { policyVersion: BUSINESS_HOURS_POLICY_VERSION, source: BUSINESS_HOURS_SOURCE, reference: 'current_general',
    checkedAt: now().toISOString(), country: conversation.country, unit: scope?.unit || null,
    status: 'no_evaluado', value: null, reason: 'sin_horarios', cases: [] };
  if (!claims.length) return { result, retry: false };
  if (!scope) return { result: { ...result, reason: 'pais_sin_configurar' }, retry: false };
  if (claims.length > 30) return { result: { ...result, reason: 'limite_de_horarios' }, retry: false };
  let response, retry = false;
  const queryClaim = claims.find(c => !c.reason);
  if (queryClaim) {
    await renew();
    try {
      response = await queryForFlag({ journal, check: { ...check, messageId: queryClaim.messageId },
        integration: 'branch-hours', scope: { country: conversation.country, unit: scope.unit, branch: 'Catálogo de sucursales del país' }, now,
        lookup: () => lookup({ country: conversation.country }) });
    } catch { retry = true; }
  }
  const complete = response && response.source === BUSINESS_HOURS_SOURCE && response.reference === 'current_general'
    && response.requestId && Number.isFinite(Date.parse(response.checkedAt)) && response.country === conversation.country
    && response.countryId === scope.id && response.unit === scope.unit && response.truncated === false && Array.isArray(response.branches)
    && response.branches.every(b => b.country === conversation.country && b.countryId === scope.id && b.unit === scope.unit);
  for (const claim of claims) result.cases.push({ ...claim, status: 'no_evaluado', value: null,
    ...(claim.reason ? { reason: claim.reason } : !complete ? { reason: retry ? 'error_de_consulta' : 'consulta_incompleta' }
      : decide(claim, response.branches, conversation.country)) });
  // Navigation reads this compact result. Full returned rows live only in the
  // per-flag journal loaded by the conversation detail, not in every summary.
  result.consultation = response ? { requestId: response.requestId, checkedAt: response.checkedAt,
    complete: !!complete, branches: [...new Map(result.cases.flatMap(c => c.branch ? [c.branch] : c.candidates || []).map(b => [b.id, b])).values()] } : null;
  const different = result.cases.some(c => c.value === 1), all = result.cases.every(c => c.status === 'evaluado');
  if (different || all) Object.assign(result, { status: 'evaluado', value: different ? 1 : 0, reason: different ? 'diferencia' : 'coincide' });
  else result.reason = result.cases.find(c => c.status !== 'evaluado').reason;
  return { result, retry };
}

export function businessHoursChecklist(review, conversation) {
  const claims = extractBusinessHoursClaims(conversation), scope = businessHoursCountries[conversation.country];
  const result = { source: BUSINESS_HOURS_SOURCE, reference: 'current_general', status: 'no_evaluado', value: null,
    reason: hoursReason('pendiente'), cases: [], evidence: [] };
  if (!review || !scope || review.policyVersion !== BUSINESS_HOURS_POLICY_VERSION || review.source !== BUSINESS_HOURS_SOURCE
    || review.reference !== 'current_general' || review.country !== conversation.country || review.unit !== scope.unit) return result;
  const saved = review.consultation;
  const ready = !!(saved?.complete && saved.requestId && Number.isFinite(Date.parse(saved.checkedAt)) && Array.isArray(saved.branches)
    && saved.branches.every(b => b.country === conversation.country && b.countryId === scope.id && b.unit === scope.unit));
  result.checkedAt = review.checkedAt;
  result.requestId = saved?.requestId;
  // Re-extract literal times and branch context from the current transcript;
  // stored decisions and normalized source times are not authoritative.
  for (const claim of claims) {
    const item = review.cases?.find(c => sameClaim(c, claim));
    const decision = item?.status === 'evaluado' && !claim.reason && ready ? decide(claim, saved.branches, conversation.country) : {};
    if (decision.status === 'evaluado' && (decision.value !== item.value || decision.branch.id !== item.branch?.id)) {
      Object.assign(decision, { status: 'no_evaluado', value: null, reason: 'consulta_incompleta' });
    }
    result.cases.push({ ...claim, branch: decision.branch || item?.branch, status: decision.status || 'no_evaluado',
      value: decision.value ?? null, reason: hoursReason(decision.reason || claim.reason || item?.reason || 'consulta_incompleta'),
      requestId: saved?.requestId, checkedAt: saved?.checkedAt });
  }
  const different = result.cases.filter(c => c.value === 1), all = result.cases.length > 0 && result.cases.every(c => c.status === 'evaluado');
  if (different.length || all) Object.assign(result, { status: 'evaluado', value: different.length ? 1 : 0,
    reason: hoursReason(different.length ? 'diferencia' : 'coincide'), evidence: different.map(c => ({ messageId: c.messageId, quote: c.quote })) });
  else result.reason = result.cases.find(c => c.status !== 'evaluado')?.reason || hoursReason(review.reason);
  result.notApplicable = claims.length === 0 && review.reason === 'sin_horarios';
  return result;
}
