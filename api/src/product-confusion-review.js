import { digest, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { hasCompleteLocalModelPair } from './operational-evaluation.js';
import { agreedProductPairs, pairKey, validProductPair } from './product-pairs.js';
import { lookupProductIdentity } from './services/onelake-product-identity.js';
import { productMatchesName } from './services/onelake-prices.js';
import { normalizeFapProductName as normalize } from './services/fap-product-name.js';
import { priceCountries } from './price-policy.js';
import { queryForFlag } from './onelake-flag-queries.js';
import { PRODUCT_CONFUSION_FLAG, PRODUCT_CONFUSION_POLICY_VERSION, pendingProductConfusionResult, productConfusionReasons } from './product-confusion-policy.js';

export function enqueueProductConfusionAfterEvaluation(state, job, conversation) {
  const ref = job.catalogVersions?.find(r => r.id === PRODUCT_CONFUSION_FLAG && r.active);
  if (!ref || job.productConfusionPolicyVersion !== PRODUCT_CONFUSION_POLICY_VERSION || job.demo
    || job.purpose !== 'operational' || job.mode !== 'dual' || !conversation.sourceDocumentId) return false;
  const evaluation = selectedEvaluation(state, conversation);
  if (evaluation?.jobId !== job.id || !hasCompleteLocalModelPair(evaluation)
    || evaluation.sourceHash !== sourceFingerprint(conversation)) return false;
  const ids = job.modelProfiles.map(p => state.tasks.find(t => t.jobId === job.id && t.conversationId === conversation.id
    && t.profile.id === p.id)?.evaluationId).filter(Boolean).sort();
  const evaluations = ids.map(id => state.evaluations.find(e => e.id === id));
  if (ids.length !== 2 || evaluations.some(e => !e)) return false;
  const { pairs, complete } = agreedProductPairs(evaluations, conversation, PRODUCT_CONFUSION_FLAG);
  const check = { conversationId: conversation.id, documentId: conversation.sourceDocumentId, country: conversation.country,
    sourceHash: evaluation.sourceHash, jobId: job.id, evaluationIds: ids, catalogVersions: [ref],
    policyVersion: PRODUCT_CONFUSION_POLICY_VERSION, pairs, scopeComplete: complete };
  check.id = digest([check.conversationId, check.sourceHash, job.id, ids, ref, PRODUCT_CONFUSION_POLICY_VERSION]);
  state.productConfusionAutomaticChecks = [check];
  return true;
}

const alternative = text => /\b(?:alternativa|sustituto|opcion|en lugar|otra marca|otro producto|le ofrezco|te ofrezco|cambiar|cambio|equivalente)\b/.test(normalize(text));
const ambiguous = text => /[?¿]/.test(text) || /\b(?:no|sin|agotad\w*|antes|ayer|manana|corrijo|correccion|error|disculp\w*|pero|prefiere|quiere|busca)\b/.test(normalize(text));
const asserted = text => /\b(?:tenemos|tengo|disponible|cuesta|vale|precio|sale|es|son|confirmo|si|cotiz\w*)\b/.test(normalize(text));
const mentions = (text, product) => (` ${normalize(text)} `).includes(` ${normalize(product)} `);
const decision = (value, reason, differences = []) => ({ value, reason, differences });
const fields = { name: 'Nombre', ingredient: 'Principio activo', concentration: 'Concentración', presentation: 'Presentación', publicPresentation: 'Presentación al público' };
export function productConfusionCase(conversation, item) {
  const pair = item.pair;
  if (!validProductPair(pair, conversation) || pair.relation === 'incierto') return decision(null, 'contexto_ambiguo');
  const ri = conversation.messages.findIndex(m => m.id === pair.request_message_id), ai = conversation.messages.findIndex(m => m.id === pair.response_message_id);
  // A later customer message may change or clarify the request. Require a new pair.
  if (conversation.messages.slice(ri + 1, ai).some(m => m.actor === 'cliente' || m.actor === 'desconocido')) return decision(null, 'contexto_ambiguo');
  const text = conversation.messages[ai].text;
  if (pair.relation === 'alternativa' ? !alternative(text) : alternative(text) || ambiguous(text) || !asserted(text)) return decision(null, 'contexto_ambiguo');
  // A list containing both products is not proof that one replaced the other.
  if (pair.relation === 'respuesta' && normalize(pair.requested_product) !== normalize(pair.responded_product)
    && (mentions(text, pair.requested_product) || mentions(conversation.messages[ri].text, pair.responded_product))) return decision(null, 'contexto_ambiguo');
  if (item.reason) return decision(null, item.reason);
  const scope = priceCountries[conversation.country];
  if (!scope) return decision(null, 'pais_sin_configurar');
  const responses = [item.requestedLookup, item.respondedLookup];
  if (responses.some(r => !r || !r.requestId || !Number.isFinite(Date.parse(r.checkedAt))
    || r.truncated !== false || r.unit !== scope.unit || !Array.isArray(r.products))) return decision(null, 'consulta_incompleta');
  if (responses.some(r => r.products.length !== 1)) return decision(null, 'producto_ambiguo');
  const products = responses.map(r => r.products[0]);
  if (products.some((p, i) => p.unit !== scope.unit || p.active !== '1' || !p.code || !p.localCode || !p.name
    || !productMatchesName(i ? pair.responded_product : pair.requested_product, p.name))) return decision(null, 'consulta_incompleta');
  const [a, b] = products;
  const differences = Object.entries(fields).filter(([key]) => a[key] && b[key] && normalize(a[key]) !== normalize(b[key]))
    .map(([key, label]) => ({ field: key, label, requested: a[key], responded: b[key] }));
  if ((a.code === b.code) !== (a.localCode === b.localCode)) return decision(null, 'identidad_inconsistente');
  if (a.code === b.code) return differences.length ? decision(null, 'identidad_inconsistente') : decision(0, 'coincide');
  if (!differences.length) return decision(null, 'identidad_inconsistente');
  if (pair.relation === 'alternativa') return decision(0, 'alternativa', differences);
  return decision(1, 'diferencia', differences);
}

export async function evaluateProductConfusion({ check, conversation, lookup = lookupProductIdentity, now = () => new Date(), renew = async () => {}, journal }) {
  const result = { ...check, checkedAt: now().toISOString(), cases: [], source: 'catalogo_productos', reference: 'current' };
  delete result.token; delete result.attempts;
  if (!priceCountries[conversation.country]) return { result: { ...result, reason: 'pais_sin_configurar' }, retry: false };
  if (!check.pairs?.length) return { result: { ...result, reason: 'sin_pares' }, retry: false };
  if (check.pairs.length > 20) return { result: { ...result, reason: 'contexto_ambiguo' }, retry: false };
  let retry = false;
  const cache = new Map();
  for (const pair of check.pairs) {
    const item = { pair }; result.cases.push(item);
    if (!validProductPair(pair, conversation)) { item.reason = 'contexto_ambiguo'; continue; }
    for (const [key, productName, messageId] of [['requestedLookup', pair.requested_product, pair.request_message_id], ['respondedLookup', pair.responded_product, pair.response_message_id]]) {
      await renew();
      try {
        const cacheKey = JSON.stringify([messageId, productName]);
        if (!cache.has(cacheKey)) cache.set(cacheKey, await queryForFlag({ journal, check: { ...check, messageId },
          integration: 'onelake-product', now, scope: { country: conversation.country, unit: priceCountries[conversation.country].unit, productName },
          lookup: () => lookup({ country: conversation.country, productName }) }));
        item[key] = cache.get(cacheKey);
      } catch { item.reason = 'error_de_consulta'; retry = true; }
    }
    item.decision = productConfusionCase(conversation, item);
  }
  return { result, retry };
}

export function productConfusionChecklistResult({ variable, conversation, evaluation, reviews = [] }) {
  const pending = reason => pendingProductConfusionResult(variable, reason);
  if (!evaluation || evaluation.sourceHash !== sourceFingerprint(conversation) || !hasCompleteLocalModelPair(evaluation)) return pending();
  const ids = evaluation.modelReviews.map(r => r.evaluationId).sort();
  const review = reviews.find(r => r.conversationId === conversation.id && r.documentId === conversation.sourceDocumentId
    && r.sourceHash === evaluation.sourceHash && r.country === conversation.country && r.jobId === evaluation.jobId
    && r.policyVersion === PRODUCT_CONFUSION_POLICY_VERSION && JSON.stringify(r.evaluationIds) === JSON.stringify(ids)
    && r.catalogVersions?.some(ref => ref.id === variable.id && ref.version === variable.version && ref.active));
  if (!review) return pending();
  const expectedPairs = new Set((review.pairs || []).map(pairKey));
  const seen = new Set();
  const cases = (review.cases || []).filter(item => {
    if (!validProductPair(item.pair, conversation)) return false;
    const key = pairKey(item.pair);
    if (!expectedPairs.has(key) || seen.has(key)) return false;
    seen.add(key); return true;
  }).map(item => ({ ...item, decision: productConfusionCase(conversation, item) }));
  const positives = cases.filter(c => c.decision.value === 1);
  const complete = review.scopeComplete && conversation.completed === true && !(conversation.media || []).some(m => m !== 'ubicación')
    && !conversation.messages.some(m => m.actor === 'desconocido' || /\[(?:imagen|audio|video|archivo|llamada)\]/i.test(m.text))
    && cases.length > 0 && cases.length === review.pairs?.length && cases.every(c => c.decision.value === 0);
  const result = pending(productConfusionReasons[cases.find(c => c.decision.value === null)?.decision.reason || review.reason || 'modelos_sin_acuerdo']);
  if (positives.length || complete) Object.assign(result, { status: 'evaluado', value: positives.length ? 1 : 0,
    reason: positives.length ? productConfusionReasons.diferencia : 'Los intercambios verificados corresponden al mismo producto o a alternativas explícitas.',
    evidence: [...new Set(positives.flatMap(c => [c.pair.request_message_id, c.pair.response_message_id]))].map(id => {
      const m = conversation.messages.find(m => m.id === id); return { messageId: id, quote: m.text };
    }) });
  result.verification = { source: 'onelake-product', checkedAt: review.checkedAt, reference: 'current', cases: cases.map(c => ({
    pair: c.pair, requested: c.requestedLookup?.products?.length === 1 ? c.requestedLookup.products[0] : null,
    responded: c.respondedLookup?.products?.length === 1 ? c.respondedLookup.products[0] : null,
    value: c.decision.value, reason: productConfusionReasons[c.decision.reason], differences: c.decision.differences,
    requestIds: [c.requestedLookup?.requestId, c.respondedLookup?.requestId].filter(Boolean),
    evidence: [c.pair.request_message_id, c.pair.response_message_id].flatMap(id => {
      const m = conversation.messages.find(m => m.id === id); return m ? [{ messageId: id, quote: m.text }] : [];
    }),
  })) };
  return result;
}

export function startProductConfusionWorker(store, { lookup, intervalMs = 5000, now = () => new Date() } = {}) {
  let active = null, stopped = false;
  const repository = store.productConfusionVerifications;
  const drain = async () => {
    while (!stopped) {
      const check = await repository.claim(); if (!check) return;
      try {
        const state = await store.readFapRecoveryContext([check.conversationId]);
        const conversation = state.conversations.find(c => c.id === check.conversationId);
        const evaluation = conversation && selectedEvaluation(state, conversation);
        if (!conversation || conversation.sourceDocumentId !== check.documentId || sourceFingerprint(conversation) !== check.sourceHash
          || evaluation?.jobId !== check.jobId || !hasCompleteLocalModelPair(evaluation)
          || JSON.stringify(evaluation.modelReviews.map(r => r.evaluationId).sort()) !== JSON.stringify(check.evaluationIds)) {
          await repository.finish(check, null); continue;
        }
        const { result, retry } = await evaluateProductConfusion({ check, conversation, lookup, now, journal: store.oneLakeQueries,
          renew: async () => { if (!await repository.renew(check)) throw Object.assign(new Error('Reserva vencida'), { code: 'PRODUCT_LEASE_LOST' }); } });
        await repository.finish(check, result, retry && check.attempts < 3 ? new Date(now().getTime() + check.attempts * 30000) : null);
      } catch (error) {
        const { token, attempts, ...safe } = check;
        await repository.finish(check, { ...safe, checkedAt: now().toISOString(), cases: [], reason: 'error_de_consulta' },
          attempts < 3 ? new Date(now().getTime() + attempts * 30000) : null);
        console.error('Error al verificar identidad del producto:', error.code || error.name);
      }
    }
  };
  const wake = () => { if (!active && !stopped) active = drain().catch(e => console.error('Error en cola de productos:', e.code || e.name)).finally(() => { active = null; }); };
  const timer = setInterval(wake, intervalMs); timer.unref(); wake();
  return { wake, stop: async () => { stopped = true; clearInterval(timer); await active; } };
}
