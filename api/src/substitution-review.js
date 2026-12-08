import { digest, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { hasCompleteLocalModelPair } from './operational-evaluation.js';
import { agreedProductNames } from './price-claims.js';
import { priceCountries } from './price-policy.js';
import { normalizeFapProductName as normalize, hasIdentifiedFapProductName } from './services/fap-product-name.js';
import { productMatchesName, priceSearchTerms } from './services/onelake-prices.js';
import { lookupSubstitutions } from './services/onelake-substitutions.js';
import { queryForFlag } from './onelake-flag-queries.js';
import { SUBSTITUTION_POLICY_VERSION, substitutionIndicators, isSubstitutionIndicator,
  pendingSubstitutionResult, substitutionReasons } from './substitution-policy.js';

const assistant = m => ['humano', 'bot'].includes(m.actor);
const contains = (text, name) => ` ${normalize(text)} `.includes(` ${normalize(name)} `);
const offerIds = ['asistente_ofrecio_sustituto', 'asistente_ofrecio_sustituto_marca_propia'];
const unknown = reason => ({ value: null, reason });
const decision = (value, reason) => ({ value, reason });
const fields = ['applicable', 'omitted', 'ownBrandApplicable', 'ownBrandOmitted'];
const allUnknown = reason => Object.fromEntries(fields.map(field => [field, unknown(reason)]));

export function enqueueSubstitutionsAfterEvaluation(state, job, conversation) {
  const refs = job.catalogVersions?.filter(ref => ref.active && isSubstitutionIndicator(ref.id)) || [];
  if (!refs.length || job.substitutionPolicyVersion !== SUBSTITUTION_POLICY_VERSION || job.demo
    || job.purpose !== 'operational' || job.mode !== 'dual' || !conversation.sourceDocumentId) return false;
  const evaluation = selectedEvaluation(state, conversation);
  if (evaluation?.jobId !== job.id || !hasCompleteLocalModelPair(evaluation)
    || evaluation.sourceHash !== sourceFingerprint(conversation)) return false;
  const evaluations = job.modelProfiles.map(profile => {
    const task = state.tasks.find(t => t.jobId === job.id && t.conversationId === conversation.id && t.profile.id === profile.id);
    return state.evaluations.find(e => e.id === task?.evaluationId);
  });
  if (evaluations.length !== 2 || evaluations.some(e => !e)) return false;
  const productNames = agreedProductNames(evaluations, conversation.messages.filter(m => m.actor === 'cliente'));
  const productScopeComplete = evaluations.every(e => {
    const value = e.results.find(r => r.variableId === 'productos_solicitados' && r.status === 'evaluado' && !r.error)?.value;
    return Array.isArray(value) && value.length > 0 && new Set(value.map(normalize)).size === productNames.length
      && value.every(name => typeof name === 'string' && productNames.some(n => normalize(n) === normalize(name)));
  });
  const offers = evaluations.map(e => ({ evaluationId: e.id, profileId: e.profileId,
    results: Object.fromEntries(offerIds.map(id => {
      const enabled = job.catalogVersions.some(r => r.id === id && r.active);
      const row = enabled && e.results.find(r => r.variableId === id && r.status === 'evaluado' && !r.error && !r.codeRule);
      return [id, row && [0, 1].includes(row.value) ? { value: row.value, evidence: row.evidence || [] } : null];
    })) }));
  const check = { conversationId: conversation.id, documentId: conversation.sourceDocumentId, country: conversation.country,
    sourceHash: evaluation.sourceHash, jobId: job.id, evaluationIds: evaluations.map(e => e.id).sort(),
    catalogVersions: refs, policyVersion: SUBSTITUTION_POLICY_VERSION, productNames, productScopeComplete, offers };
  check.id = digest([check.conversationId, check.sourceHash, job.id, check.evaluationIds, refs, SUBSTITUTION_POLICY_VERSION]);
  state.substitutionAutomaticChecks = [check];
  return true;
}

function offerDecision(conversation, item, offers, ownBrand) {
  const requestedAt = conversation.messages.findIndex(m => m.actor === 'cliente' && contains(m.text, item.productName));
  const messages = conversation.messages.slice(requestedAt + 1).filter(assistant);
  const general = offers?.map(o => o.results?.[offerIds[0]]);
  const branded = offers?.map(o => o.results?.[offerIds[1]]);
  if (general?.length !== 2 || general.some(r => !r || ![0, 1].includes(r.value)) || general[0].value !== general[1].value) return unknown('modelos_sin_acuerdo');
  const target = item.product.substitutes[0];
  // A positive model vote is checked against its original assistant message and
  // the declared product. Merely mentioning the brand or ingredient is not proof.
  const matches = text => productMatchesName(target.name, text)
    || new RegExp(`\\b(?:codigo|sku)\\s*:?\\s*${target.localCode}\\b`, 'i').test(normalize(text));
  const offered = text => /\b(?:ofre[cz]\w*|ofrecer\w*|tenemos|tengo|disponible|alternativa|opcion|sustituto|puedo\s+dar\w*)\b/.test(normalize(text))
    && !/\b(?:no|sin|agotad\w*|antes|ayer|manana|proximamente|pedido\s+especial)\b/.test(normalize(text));
  if (general[0].value === 1) {
    const evidence = general.map(row => row.evidence.filter(e => messages.some(m => String(m.id) === String(e.messageId)
      && typeof e.quote === 'string' && e.quote.trim() && m.text.includes(e.quote)
      && matches(e.quote) && offered(e.quote))));
    if (evidence.every(list => list.length)) return { ...decision(0, 'oferta_verificada'), evidence: [...new Map(evidence.flat().map(e => [String(e.messageId), e])).values()] };
    return unknown('oferta_sin_validar');
  }
  if (branded?.some(row => row?.value === 1)) return unknown('modelos_sin_acuerdo');
  if (ownBrand && (branded?.length !== 2 || branded.some(r => !r || r.value !== 0))) return unknown('modelos_sin_acuerdo');
  if (conversation.completed !== true || (conversation.media || []).some(type => type !== 'ubicación')
    || conversation.messages.some(m => m.actor === 'desconocido' || /\[(?:archivo|imagen|audio|video|llamada)\]/i.test(m.text))) return unknown('contexto_incompleto');
  const distinctive = priceSearchTerms(target.name).filter(word => word.length >= 4 && hasIdentifiedFapProductName(word));
  if (messages.some(m => matches(m.text) || distinctive.some(word => contains(m.text, word)))) return unknown('mencion_sin_validar');
  return decision(1, 'no_ofrecido');
}

export function substitutionCase(conversation, item, offers) {
  const scope = priceCountries[conversation.country];
  if (item.reason) return allUnknown(item.reason);
  if (!scope || !item.requestId || !Number.isFinite(Date.parse(item.checkedAt)) || item.truncated
    || item.unit !== scope.unit) return allUnknown('consulta_incompleta');
  const p = item.product;
  if (!p || p.unit !== scope.unit || p.active !== '1' || !/^\d+$/.test(p.code || '') || !/^\d+$/.test(p.localCode || '')
    || !productMatchesName(item.productName, p.name) || !Array.isArray(p.substitutes)
    || !conversation.messages.some(m => m.actor === 'cliente' && contains(m.text, item.productName))) return allUnknown('consulta_incompleta');
  if (p.substituteCode === '0' && !p.substituteName && normalize(p.substituted) === 'no' && p.substitutes.length === 0) return Object.fromEntries(fields.map(f => [f, decision(0, 'sin_sustituto')]));
  if (!/^[1-9]\d*$/.test(p.substituteCode || '') || !p.substituteName || normalize(p.substituted) !== 'si'
    || p.substituteCode === p.localCode) return allUnknown('relacion_inconsistente');
  const target = p.substitutes[0];
  if (p.substitutes.length !== 1 || target.unit !== p.unit || target.localCode !== p.substituteCode
    || !/^\d+$/.test(target.code || '') || target.active !== '1' || normalize(target.name) !== normalize(p.substituteName)) return allUnknown('destino_sin_validar');
  const brand = target.ownBrand === 'Marca Propia' ? true : target.ownBrand === 'Otros' ? false : null;
  const omitted = offerDecision(conversation, item, offers, false);
  return { applicable: decision(1, 'aplicable'), omitted,
    ownBrandApplicable: brand === null ? unknown('marca_sin_identificar') : decision(Number(brand), brand ? 'aplicable' : 'no_marca_propia'),
    ownBrandOmitted: brand === null ? unknown('marca_sin_identificar') : brand ? offerDecision(conversation, item, offers, true) : decision(0, 'no_marca_propia') };
}

export async function evaluateSubstitutions({ check, conversation, lookup = lookupSubstitutions, now = () => new Date(), renew = async () => {}, journal }) {
  const result = { ...check, unit: priceCountries[conversation.country]?.unit || null, source: 'catalogo_productos',
    checkedAt: now().toISOString(), reference: 'current', cases: [] };
  delete result.token; delete result.attempts;
  if (!result.unit) return { result: { ...result, reason: 'pais_sin_configurar' }, retry: false };
  if (!check.productNames.length) return { result: { ...result, reason: 'sin_productos' }, retry: false };
  if (check.productNames.length > 20) return { result: { ...result, reason: 'limite_productos' }, retry: false };
  let retry = false;
  for (const productName of check.productNames) {
    await renew();
    const requested = conversation.messages.find(m => m.actor === 'cliente' && contains(m.text, productName));
    const item = { productName, requestEvidence: requested ? [{ messageId: String(requested.id), quote: requested.text }] : [] };
    result.cases.push(item);
    try {
      const response = await queryForFlag({ journal, check: { ...check, messageId: requested && String(requested.id) },
        integration: 'onelake-substitution', now, scope: { country: conversation.country, unit: result.unit, productName },
        lookup: () => lookup({ country: conversation.country, productName }) });
      Object.assign(item, { unit: response.unit, checkedAt: response.checkedAt, requestId: response.requestId, truncated: response.truncated });
      if (response.truncated || !Array.isArray(response.products)) item.reason = 'consulta_incompleta';
      else if (response.products.length !== 1) item.reason = response.products.length ? 'producto_ambiguo' : 'sin_coincidencia';
      else item.product = response.products[0];
    } catch { item.reason = 'error_de_consulta'; retry = true; }
    item.decisions = substitutionCase(conversation, item, check.offers);
  }
  return { result, retry };
}

export function substitutionChecklistResult({ variable, conversation, evaluation, reviews = [] }) {
  const pending = reason => pendingSubstitutionResult(variable, reason);
  if (!evaluation || evaluation.sourceHash !== sourceFingerprint(conversation) || !hasCompleteLocalModelPair(evaluation)) return pending('Se requiere la evaluación completa de la versión actual de la conversación.');
  const ids = evaluation.modelReviews.map(r => r.evaluationId).sort();
  const review = reviews.find(r => r.conversationId === conversation.id && r.documentId === conversation.sourceDocumentId
    && r.sourceHash === evaluation.sourceHash && r.jobId === evaluation.jobId && r.country === conversation.country
    && r.policyVersion === SUBSTITUTION_POLICY_VERSION && JSON.stringify(r.evaluationIds) === JSON.stringify(ids)
    && r.catalogVersions?.some(ref => ref.id === variable.id && ref.version === variable.version && ref.active));
  if (!review) return pending();
  const field = substitutionIndicators[variable.id].field;
  const cases = (review.cases || []).map(item => {
    const validSource = item.requestEvidence?.length && item.requestEvidence.every(e => conversation.messages.some(m => m.actor === 'cliente'
      && String(m.id) === e.messageId && m.text === e.quote && contains(m.text, item.productName)));
    const decisions = validSource ? substitutionCase(conversation, item, review.offers) : allUnknown('consulta_incompleta');
    return { ...item, decisions };
  });
  const marked = cases.filter(c => c.decisions[field].value === 1);
  const complete = review.productScopeComplete && cases.length > 0 && cases.length === review.productNames?.length
    && cases.every(c => c.decisions[field].value === 0);
  const reason = marked[0]?.decisions[field].reason || cases.find(c => c.decisions[field].value === null)?.decisions[field].reason
    || review.reason || (!review.productScopeComplete ? 'modelos_sin_acuerdo' : 'pendiente');
  const result = pending(substitutionReasons[reason] || substitutionReasons.consulta_incompleta);
  if (marked.length || complete) Object.assign(result, { status: 'evaluado', value: marked.length ? 1 : 0,
    reason: marked.length ? substitutionReasons[marked[0].decisions[field].reason] : cases.every(c => c.decisions[field].reason === 'sin_sustituto')
      ? substitutionReasons.sin_sustituto : field.endsWith('Omitted') || field === 'omitted'
        ? 'No se confirmó omisión del sustituto declarado en los productos verificados.' : 'No se encontró un sustituto aplicable de esta categoría en los productos verificados.',
    evidence: [...new Map(marked.flatMap(c => c.requestEvidence).map(e => [e.messageId, e])).values()] });
  result.verification = { source: 'onelake-substitution', checkedAt: review.checkedAt, reference: 'current', unit: review.unit,
    cases: cases.map(item => ({ productName: item.productName, product: item.product, requestEvidence: item.requestEvidence,
      offerEvidence: [...new Map((review.offers || []).flatMap(o => o.results?.[offerIds[0]]?.evidence || []).map(e => [String(e.messageId), e])).values()],
      checkedAt: item.checkedAt, requestId: item.requestId, value: item.decisions[field].value,
      reason: substitutionReasons[item.decisions[field].reason] || substitutionReasons.consulta_incompleta,
      offerStatus: substitutionReasons[item.decisions.omitted.reason] })) };
  return result;
}

export function startSubstitutionWorker(store, { lookup, intervalMs = 5000, now = () => new Date() } = {}) {
  let active = null, stopped = false;
  const repository = store.substitutionVerifications;
  const drain = async () => {
    while (!stopped) {
      const check = await repository.claim();
      if (!check) return;
      try {
        const state = await store.readFapRecoveryContext([check.conversationId]);
        const conversation = state.conversations.find(c => c.id === check.conversationId);
        const evaluation = conversation && selectedEvaluation(state, conversation);
        if (!conversation || conversation.sourceDocumentId !== check.documentId || sourceFingerprint(conversation) !== check.sourceHash
          || evaluation?.jobId !== check.jobId || !hasCompleteLocalModelPair(evaluation)) { await repository.finish(check, null); continue; }
        const { result, retry } = await evaluateSubstitutions({ check, conversation, lookup, now, journal: store.oneLakeQueries,
          renew: async () => { if (!await repository.renew(check)) throw Object.assign(new Error('La reserva venció.'), { code: 'SUBSTITUTION_LEASE_LOST' }); } });
        await repository.finish(check, result, retry && check.attempts < 3 ? new Date(now().getTime() + check.attempts * 30000) : null);
      } catch (error) {
        const result = { ...check, cases: [], reason: 'error_de_consulta', checkedAt: now().toISOString() };
        delete result.token; delete result.attempts;
        await repository.finish(check, result, check.attempts < 3 ? new Date(now().getTime() + check.attempts * 30000) : null);
        console.error('Error al verificar sustitutos:', error.code || error.name);
      }
    }
  };
  const wake = () => { if (!active && !stopped) active = drain().catch(error => console.error('Error en la cola de sustitutos:', error.code || error.name)).finally(() => { active = null; }); };
  const timer = setInterval(wake, intervalMs); timer.unref(); wake();
  return { wake, stop: async () => { stopped = true; clearInterval(timer); await active; } };
}
