import { digest, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { hasCompleteLocalModelPair } from './operational-evaluation.js';
import { agreedProductNames, extractPriceClaims, samePresentation } from './price-claims.js';
import { lookupCurrentPrice, productMatchesName } from './services/onelake-prices.js';
import { queryForFlag } from './onelake-flag-queries.js';
import { BUSINESS_HOURS_POLICY_VERSION } from './business-hours-policy.js';
import { evaluateBusinessHours, businessHoursChecklist } from './business-hours-review.js';
import { PRICE_FLAG, PRICE_POLICY_VERSION, PRICE_TOLERANCE_CENTS, priceCountries, priceCents,
  priceReasons, pendingPriceResult } from './price-policy.js';

export function enqueuePriceAfterEvaluation(state, job, conversation) {
  const ref = job.catalogVersions?.find(r => r.id === PRICE_FLAG && r.active);
  if (!ref || job.pricePolicyVersion !== PRICE_POLICY_VERSION || job.demo || job.purpose !== 'operational'
    || job.mode !== 'dual' || !conversation.sourceDocumentId) return false;
  const evaluation = selectedEvaluation(state, conversation);
  if (evaluation?.jobId !== job.id || !hasCompleteLocalModelPair(evaluation)
    || evaluation.sourceHash !== sourceFingerprint(conversation)) return false;
  const ids = job.modelProfiles.map(p => state.tasks.find(t => t.jobId === job.id && t.conversationId === conversation.id
    && t.profile.id === p.id)?.evaluationId).filter(Boolean).sort();
  const evaluations = ids.map(id => state.evaluations.find(e => e.id === id));
  if (ids.length !== 2 || evaluations.some(e => !e)) return false;
  const check = { conversationId: conversation.id, documentId: conversation.sourceDocumentId,
    sourceHash: evaluation.sourceHash, jobId: job.id, evaluationIds: ids, catalogVersion: ref.version,
    country: conversation.country, policyVersion: PRICE_POLICY_VERSION,
    productNames: agreedProductNames(evaluations, conversation.messages) };
  if (job.businessHoursPolicyVersion === BUSINESS_HOURS_POLICY_VERSION) check.businessHoursPolicyVersion = BUSINESS_HOURS_POLICY_VERSION;
  check.id = digest([check.conversationId, check.sourceHash, job.id, ids, ref.version, PRICE_POLICY_VERSION]);
  state.priceAutomaticChecks = [check];
  return true;
}

async function evaluatePricesOnly({ check, conversation, lookup = lookupCurrentPrice, now = () => new Date(), renew = async () => {}, journal }) {
  const scope = priceCountries[conversation.country];
  const result = { ...check, checkedAt: now().toISOString(), source: 'catalogo_productos.precio_producto',
    reference: 'current', toleranceCents: PRICE_TOLERANCE_CENTS, unit: scope?.unit || null,
    currency: scope?.currency || null, cases: [], status: 'no_evaluado', value: null };
  delete result.token; delete result.attempts;
  if (!scope) return { result: { ...result, reason: 'pais_sin_configurar' }, retry: false };
  const claims = extractPriceClaims(conversation, check.productNames);
  if (!claims.length) return { result: { ...result, reason: 'sin_precios' }, retry: false };
  if (claims.length > 30) return { result: { ...result, reason: 'limite_de_precios' }, retry: false };
  const cache = new Map();
  let retry = false;
  for (const claim of claims) {
    await renew();
    const item = { ...claim, status: 'no_evaluado', value: null };
    result.cases.push(item);
    if (claim.reason) continue;
    let response;
    try {
      if (!cache.has(claim.productName)) cache.set(claim.productName, await queryForFlag({ journal,
        check: { ...check, messageId: claim.messageId }, integration: 'onelake-price', now,
        scope: { country: conversation.country, unit: scope.unit, productName: claim.productName },
        lookup: () => lookup({ country: conversation.country, productName: claim.productName }) }));
      response = cache.get(claim.productName);
    } catch {
      item.reason = 'error_de_consulta'; retry = true; continue;
    }
    Object.assign(item, { checkedAt: response.checkedAt, requestId: response.requestId });
    if (!response.requestId || !Number.isFinite(Date.parse(response.checkedAt)) || response.truncated
      || response.unit !== scope.unit || response.currency !== scope.currency || !Array.isArray(response.products)) {
      item.reason = 'consulta_incompleta'; continue;
    }
    if (response.products.length !== 1) { item.reason = response.products.length ? 'producto_ambiguo' : 'sin_coincidencia'; continue; }
    const product = response.products[0];
    item.product = product;
    if (product.unit !== scope.unit || !product.code || !productMatchesName(claim.productName, product.name)) {
      item.reason = 'consulta_incompleta'; continue;
    }
    if (!samePresentation(claim, product)) { item.reason = 'presentacion_sin_identificar'; continue; }
    const catalogCents = priceCents(product.price);
    if (catalogCents === null || catalogCents <= 0) { item.reason = 'precio_no_disponible'; continue; }
    const differenceCents = Math.abs(claim.quotedCents - catalogCents);
    Object.assign(item, { catalogCents, differenceCents, value: differenceCents > PRICE_TOLERANCE_CENTS ? 1 : 0,
      status: 'evaluado', reason: differenceCents > PRICE_TOLERANCE_CENTS ? 'diferencia' : 'coincide' });
  }
  const different = result.cases.some(c => c.status === 'evaluado' && c.value === 1);
  const complete = result.cases.every(c => c.status === 'evaluado');
  if (different || complete) Object.assign(result, { status: 'evaluado', value: different ? 1 : 0,
    reason: different ? 'diferencia' : 'coincide' });
  else result.reason = result.cases.find(c => c.status !== 'evaluado').reason;
  return { result, retry };
}

function priceOnlyChecklistResult({ variable, conversation, evaluation, reviews = [] }) {
  const pending = reason => pendingPriceResult(variable, reason);
  if (!evaluation || evaluation.sourceHash !== sourceFingerprint(conversation)) return pending('Se requiere una evaluación de la versión actual de la conversación.');
  const review = reviews.find(r => r.conversationId === conversation.id && r.sourceHash === evaluation.sourceHash
    && r.documentId === conversation.sourceDocumentId && r.jobId === evaluation.jobId && r.country === conversation.country
    && r.policyVersion === PRICE_POLICY_VERSION && r.catalogVersion === variable.version);
  if (!review) return pending();
  const scope = priceCountries[conversation.country];
  const cases = review.cases || [];
  // Recompute conclusive decisions from persisted source evidence. A row alone
  // cannot turn a stale source, wrong country or rounded float into a flag.
  const proven = item => item.status === 'evaluado' && item.requestId && scope && review.unit === scope.unit
    && review.currency === scope.currency && item.currency === scope.currency
    && Number.isFinite(Date.parse(item.checkedAt)) && item.product?.unit === scope.unit
    && item.product?.code && productMatchesName(item.productName, item.product.name)
    && samePresentation(item, item.product) && Number.isSafeInteger(item.quotedCents) && item.quotedCents > 0
    && priceCents(item.product.price) === item.catalogCents && item.catalogCents > 0
    && item.differenceCents === Math.abs(item.quotedCents - item.catalogCents)
    && item.value === (item.differenceCents > PRICE_TOLERANCE_CENTS ? 1 : 0)
    && conversation.messages.some(m => String(m.id) === item.messageId && m.text === item.quote && ['humano', 'bot'].includes(m.actor));
  const valid = cases.filter(proven), different = valid.filter(c => c.value === 1);
  const complete = cases.length > 0 && valid.length === cases.length;
  const result = pending(priceReasons[review.reason] || priceReasons.pendiente);
  if (different.length || complete) Object.assign(result, { status: 'evaluado', value: different.length ? 1 : 0,
    reason: different.length ? 'El precio informado difiere del precio actual de OneLake en más de 0.01 en la moneda indicada.'
      : 'Los precios identificados coinciden con el precio actual de OneLake dentro de la tolerancia de 0.01.',
    evidence: [...new Map(different.map(c => [c.messageId, { messageId: c.messageId, quote: c.quote }])).values()] });
  result.verification = { source: 'onelake-price', reference: 'current', checkedAt: review.checkedAt,
    currency: review.currency, unit: review.unit, toleranceCents: PRICE_TOLERANCE_CENTS,
    cases: cases.map(c => ({ messageId: c.messageId, quote: c.quote, productName: c.productName,
      product: c.product, currency: c.currency, quotedCents: c.quotedCents,
      catalogCents: c.catalogCents, differenceCents: c.differenceCents, checkedAt: c.checkedAt, requestId: c.requestId,
      status: proven(c) ? 'evaluado' : 'no_evaluado', value: proven(c) ? c.value : null,
      reason: proven(c) ? c.value ? 'Diferencia contra el precio actual' : 'Dentro de tolerancia'
        : priceReasons[c.reason] || priceReasons.consulta_incompleta })) };
  return result;
}

export async function evaluateCurrentPrices(options) {
  const outcome = await evaluatePricesOnly(options);
  if (options.check.businessHoursPolicyVersion === BUSINESS_HOURS_POLICY_VERSION) {
    const hours = await evaluateBusinessHours({ ...options, lookup: options.hoursLookup });
    outcome.result.businessHours = hours.result;
    outcome.retry ||= hours.retry;
  }
  return outcome;
}

export function priceChecklistResult(options) {
  const result = priceOnlyChecklistResult(options);
  const { variable, conversation, evaluation, reviews = [] } = options;
  if (variable.businessHoursPolicyVersion !== BUSINESS_HOURS_POLICY_VERSION) return result;
  const review = evaluation && evaluation.sourceHash === sourceFingerprint(conversation) && reviews.find(r =>
    r.conversationId === conversation.id && r.documentId === conversation.sourceDocumentId && r.country === conversation.country
    && r.sourceHash === evaluation.sourceHash && r.jobId === evaluation.jobId && r.catalogVersion === variable.version
    && r.policyVersion === PRICE_POLICY_VERSION && r.businessHoursPolicyVersion === BUSINESS_HOURS_POLICY_VERSION
    && r.evaluationIds?.length === 2 && r.evaluationIds.every(id => evaluation.modelReviews?.some(m => m.evaluationId === id)));
  const hours = businessHoursChecklist(review?.businessHours, conversation);
  const price = { status: result.status, value: result.value, reason: result.reason, notApplicable: review?.reason === 'sin_precios' };
  result.verification = { cases: [], ...result.verification, businessHours: hours, priceOutcome: price };
  result.comparison = { codeOnly: true, cells: [], label: 'Precios actuales y horarios generales de sucursales' };
  result.codeRule = 'pulso-current-price-and-hours-v1';
  const different = price.value === 1 || hours.value === 1;
  const complete = (price.notApplicable || price.status === 'evaluado') && (hours.notApplicable || hours.status === 'evaluado')
    && (price.status === 'evaluado' || hours.status === 'evaluado');
  result.status = different || complete ? 'evaluado' : 'no_evaluado';
  result.value = different ? 1 : complete ? 0 : null;
  result.evidence = [...new Map([...result.evidence, ...hours.evidence].map(e => [e.messageId, e])).values()];
  result.reason = different ? [price.value === 1 ? price.reason : null, hours.value === 1 ? hours.reason : null].filter(Boolean).join(' ')
    : complete ? 'La información verificable coincide con las referencias actuales consultadas.'
      : [!price.notApplicable && price.status !== 'evaluado' ? price.reason : null,
        !hours.notApplicable && hours.status !== 'evaluado' ? hours.reason : null].filter(Boolean).join(' ') || price.reason;
  return result;
}

export function startPriceWorker(store, { lookup, hoursLookup, intervalMs = 5000, now = () => new Date() } = {}) {
  let active = null, stopped = false;
  const repository = store.priceVerifications;
  const drain = async () => {
    while (!stopped) {
      const check = await repository.claim();
      if (!check) return;
      try {
        const state = await store.readFapRecoveryContext([check.conversationId]);
        const conversation = state.conversations.find(c => c.id === check.conversationId);
        const evaluation = conversation && selectedEvaluation(state, conversation);
        if (!conversation || conversation.sourceDocumentId !== check.documentId || sourceFingerprint(conversation) !== check.sourceHash
          || evaluation?.jobId !== check.jobId || !hasCompleteLocalModelPair(evaluation)) {
          await repository.finish(check, null); continue;
        }
        const { result, retry } = await evaluateCurrentPrices({ check, conversation, lookup, hoursLookup, now, journal: store.oneLakeQueries,
          renew: async () => { if (repository.renew && !await repository.renew(check)) throw Object.assign(new Error('La reserva venció.'), { code: 'PRICE_LEASE_LOST' }); } });
        await repository.finish(check, result, retry && check.attempts < 3 ? new Date(now().getTime() + check.attempts * 30000) : null);
      } catch (error) {
        const result = { ...check, cases: [], status: 'no_evaluado', value: null, reason: 'error_de_consulta', checkedAt: now().toISOString() };
        delete result.token;
        await repository.finish(check, result, check.attempts < 3 ? new Date(now().getTime() + check.attempts * 30000) : null);
        console.error('Error al verificar precios:', error.code || error.name);
      }
    }
  };
  const wake = () => { if (!active && !stopped) active = drain().catch(error => console.error('Error en la cola de precios:', error.code || error.name)).finally(() => { active = null; }); };
  const timer = setInterval(wake, intervalMs); timer.unref(); wake();
  return { wake, stop: async () => { stopped = true; clearInterval(timer); await active; } };
}
