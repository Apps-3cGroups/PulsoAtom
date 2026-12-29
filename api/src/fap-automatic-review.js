import { digest, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { hasCompleteLocalModelPair, operationalConsensus } from './operational-evaluation.js';
import { resolveFapProduct } from './services/fap-product-context.js';
import { fapIndicators } from './fap-indicators.js';
import { FAP_POLICY_VERSION, fapCountryUnits } from './fap-policy.js';
import { verifyImmediateFap } from './fap-immediate-review.js';
import { fapPilotWindow } from './fap-shortage-pilot.js';
import { FAP_SIMILARITY_VERSION } from './services/fap-product-similarity.js';

const shortageTypes = { faltante_no_manejado: 'no_manejado', faltante_agotado: 'agotado' };

export function enqueueFapAfterEvaluation(state, job, conversation) {
  if (!/^[A-Z]{2}$/.test(conversation.country || '') || !conversation.sourceDocumentId || job.demo
    || job.purpose !== 'operational' || job.mode !== 'dual') return false;
  const evaluation = selectedEvaluation(state, conversation);
  if (evaluation?.jobId !== job.id || !hasCompleteLocalModelPair(evaluation)
    || evaluation.sourceHash !== sourceFingerprint(conversation)) return false;
  const checks = [];
  for (const result of evaluation.results) {
    const type = shortageTypes[result.variableId];
    if (!type || !result.comparison?.cells?.length) continue;
    const indicatorId = Object.keys(fapIndicators).find(id => fapIndicators[id].type === type);
    // Respect the version frozen for this job; catalog edits affect new work.
    if (job.fapChecklistVersion >= 1 && !job.catalogVersions?.some(ref => ref.id === indicatorId && ref.active)) continue;
    const cells = result.comparison.cells;
    const detections = cells.filter(cell => cell.result?.status === 'evaluado' && cell.result.value === 1
      && !cell.error && !cell.result.error && !cell.result.codeRule);
    const messages = new Set(detections.flatMap(cell => cell.result.evidence || []).map(row => String(row.messageId)));
    const evaluationIds = cells.map(cell => cell.evaluationId).sort();
    const savedEvaluations = state.evaluations.filter(row => evaluationIds.includes(row.id));
    for (const messageId of messages) {
      const evidence = conversation.messages.find(row => String(row.id) === messageId && row.actor === 'humano');
      if (!evidence || !Number.isFinite(Date.parse(evidence.timestamp))) continue;
      const candidateId = digest([`${conversation.id}:${messageId}:${type}`, evaluation.sourceHash]);
      const agreed = operationalConsensus(evaluation, result.variableId)?.detected === true
        && detections.every(cell => cell.result.evidence?.some(row => String(row.messageId) === messageId));
      const product = resolveFapProduct(savedEvaluations, conversation.messages, evidence);
      checks.push({ id: digest([candidateId, evaluationIds, FAP_POLICY_VERSION, FAP_SIMILARITY_VERSION]), candidateId, conversationId: conversation.id,
        country: conversation.country, policyVersion: FAP_POLICY_VERSION, similarityVersion: FAP_SIMILARITY_VERSION,
        documentId: conversation.sourceDocumentId, sourceHash: evaluation.sourceHash, messageId,
        reportedAt: evidence.timestamp, type, evaluationIds, agreed,
        productContextVersion: 1, productName: product?.name ?? null, productContext: product && { messageId: product.messageId, method: product.method } });
    }
  }
  if (!checks.length) return false;
  state.fapAutomaticChecks = checks;
  return true;
}

export async function runAutomaticFapCheck({ check, reader, advisorMappings, repository, units = fapCountryUnits(),
  now = new Date(), lookup, journal }) {
  const { conversations } = await reader.read({ fresh: true, conversationIds: [check.conversationId] });
  const conversation = conversations.find(item => item.id === check.conversationId);
  if (!conversation || conversation.sourceDocumentId !== check.documentId
    || sourceFingerprint(conversation) !== check.sourceHash) return false;
  const allMappings = await advisorMappings.list();
  const mappings = allMappings.filter(row => row.active && row.country === conversation.country && row.atomAdvisorId);
  const byAuthor = new Map(mappings.map(row => [String(row.atomAdvisorId), row]));
  const events = await reader.readFapPilotEvents([...byAuthor.keys()], { conversationIds: [check.conversationId] });
  const event = events.find(row => row.documentId === check.documentId && row.messageId === check.messageId
    && row.reportedAt === check.reportedAt && (!row.country || row.country === conversation.country));
  const mapping = event && byAuthor.get(String(event.atomAdvisorId));
  const alias = value => String(value || '').trim().toLowerCase();
  const ambiguous = mapping && allMappings.some(row => row.active && row.country !== conversation.country
    && units[row.country] === units[conversation.country] && alias(row.faUsername) === alias(mapping.faUsername));
  return verifyImmediateFap({ check, mapping, repository, country: conversation.country,
    unit: units[conversation.country], now, lookup, ambiguous, journal });
}

export async function recoverAutomaticFap(store, now = new Date()) {
  const repository = store.fapShortagePilot, since = fapPilotWindow(now).from.toISOString();
  if (!repository.readRecoveryConversationIds || !store.readFapRecoveryContext) return;
  let after = '';
  for (;;) {
    const ids = await repository.readRecoveryConversationIds(since, after);
    if (!ids.length) return;
    const state = await store.readFapRecoveryContext(ids), checks = [];
    for (const conversation of state.conversations) {
      const evaluation = selectedEvaluation(state, conversation);
      const job = state.jobs.find(row => row.id === evaluation?.jobId);
      if (job && enqueueFapAfterEvaluation(state, job, conversation)) checks.push(...state.fapAutomaticChecks);
    }
    if (checks.length) await repository.recoverPendingAutomatic?.(since, checks);
    await repository.queueAutomatic(checks);
    after = ids.at(-1);
  }
}

// After an advisor mapping changes, only reopen unresolved checks for
// messages whose author can now be identified. No model calls or new jobs.
export async function recoverMappedFap(store, mappings, now = new Date()) {
  const repository = store.fapShortagePilot;
  const since = fapPilotWindow(now).from.toISOString();
  const ids = await repository.mappingCandidates(since);
  const active = mappings.filter(m => m.active && m.atomAdvisorId && m.faUsername);
  if (!active.length) return;
  for (let start = 0; start < ids.length; start += 40) {
    const batch = ids.slice(start, start + 40);
    const events = await store.reader.readFapPilotEvents(active.map(m => String(m.atomAdvisorId)), { conversationIds: batch });
    if (!events.length) continue;
    const state = await store.readFapRecoveryContext(batch), checks = [];
    for (const c of state.conversations) {
      const jobId = selectedEvaluation(state, c)?.jobId;
      const job = state.jobs.find(j => j.id === jobId);
      if (!job || !enqueueFapAfterEvaluation(state, job, c)) continue;
      for (const check of state.fapAutomaticChecks) {
        if (events.some(e => e.country === c.country && e.conversationId === c.id && e.documentId === check.documentId
          && e.messageId === check.messageId && e.reportedAt === check.reportedAt
          && active.some(m => m.country === c.country && String(m.atomAdvisorId) === String(e.atomAdvisorId)))) checks.push(check);
      }
    }
    if (checks.length) await repository.recoverPendingAutomatic(since, checks, { mappingOnly: true });
  }
}

export function startFapAutomaticWorker(store, units = fapCountryUnits()) {
  const repository = store.fapShortagePilot;
  let active = null, stopped = false;
  let recovered = false, signature, nextMappingCheck = 0;
  const drain = async () => {
    if (repository.mappingCandidates && Date.now() >= nextMappingCheck) {
      nextMappingCheck = Date.now() + 60_000;
      try {
        const mappings = await store.advisorMappings.list();
        const version = digest(mappings.map(m => [m.id, m.version, m.active]));
        if (recovered && signature !== version) await recoverMappedFap(store, mappings);
        signature = version;
      } catch (error) {
        console.error('Error al revisar vínculos de FA:', error.code || error.name);
      }
    }
    if (!recovered) {
      await recoverAutomaticFap(store);
      recovered = true;
    }
    while (!stopped) {
      const check = await repository.claimAutomatic();
      if (!check) return;
      let retry;
      try {
        retry = await runAutomaticFapCheck({ check, reader: store.reader, advisorMappings: store.advisorMappings,
          repository, units, journal: store.oneLakeQueries });
      } catch (error) {
        console.error('Error en la consulta automática de faltantes:', error.code || error.name);
        await repository.finishAutomatic(check, new Date(Date.now() + Math.min(check.attempts, 10) * 30_000));
        continue;
      }
      await repository.finishAutomatic(check, retry && check.attempts < 3 ? new Date(Date.now() + check.attempts * 30_000) : null);
    }
  };
  const wake = () => {
    if (!active && !stopped) {
      active = drain().catch(error => console.error('Error en la cola de faltantes:', error.code || error.name))
        .finally(() => { active = null; });
    }
  };
  const timer = setInterval(wake, 5000);
  timer.unref();
  wake();
  return { wake, stop: async () => { stopped = true; clearInterval(timer); await active; } };
}
