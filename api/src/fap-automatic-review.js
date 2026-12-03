import { digest, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { hasCompleteLocalModelPair, operationalConsensus } from './operational-evaluation.js';
import { fapPilotWindow } from './fap-shortage-pilot.js';
import { fapNameWindow, fapReportTime, findAdvisorFapByName } from './services/advisor-fap-shortages.js';
import { normalizeFapProductName } from './services/fap-product-name.js';
import { fapIndicators } from './fap-indicators.js';

const shortageTypes = { faltante_no_manejado: 'no_manejado', faltante_agotado: 'agotado' };
const hour = 3600000;
const hasName = (text, name) => ` ${text} `.includes(` ${name} `);

function productMention(evaluations, messages, evidence) {
  const requested = new Map();
  for (const evaluation of evaluations) {
    const result = evaluation.results.find(row => row.variableId === 'productos_solicitados' && row.status === 'evaluado' && !row.error);
    if (!Array.isArray(result?.value)) continue;
    for (const name of result.value) {
      if (typeof name !== 'string' || name.length > 160) continue;
      const normalized = normalizeFapProductName(name);
      if (normalized.length >= 3) requested.set(normalized, name.trim());
    }
  }
  // Only send a name supported by the source. A reply without a product can
  // use its nearby context when one requested name fits that context.
  const explicit = normalizeFapProductName(evidence.text);
  const direct = [...requested].filter(([name]) => hasName(explicit, name));
  if (direct.length) return direct.length === 1 ? direct[0][1] : null;
  const index = messages.indexOf(evidence);
  const previous = messages.slice(Math.max(0, index - 5), index).map(row => normalizeFapProductName(row.text));
  const nearby = [...requested].filter(([name]) => previous.some(text => hasName(text, name)));
  return nearby.length === 1 ? nearby[0][1] : null;
}

export function enqueueFapAfterEvaluation(state, job, conversation) {
  if (conversation.country !== 'HN' || !conversation.sourceDocumentId || job.demo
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
    if (job.fapChecklistVersion === 1 && !job.catalogVersions?.some(ref => ref.id === indicatorId && ref.active)) continue;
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
      checks.push({ id: digest([candidateId, evaluationIds]), candidateId, conversationId: conversation.id,
        documentId: conversation.sourceDocumentId, sourceHash: evaluation.sourceHash, messageId,
        reportedAt: evidence.timestamp, type, evaluationIds, agreed,
        productName: productMention(savedEvaluations, conversation.messages, evidence) });
    }
  }
  if (!checks.length) return false;
  state.fapAutomaticChecks = checks;
  return true;
}

export async function runAutomaticFapCheck({ check, reader, advisorMappings, repository, unit,
  now = new Date(), findByName = findAdvisorFapByName }) {
  const { conversations } = await reader.read({ fresh: true, conversationIds: [check.conversationId] });
  const conversation = conversations.find(item => item.id === check.conversationId);
  if (conversation?.country !== 'HN' || conversation.sourceDocumentId !== check.documentId
    || sourceFingerprint(conversation) !== check.sourceHash) return false;
  const deadline = new Date(Date.parse(check.reportedAt) + 48 * hour).toISOString();
  const { productName, token: _token, attempts: _attempts, ...evidence } = check;
  const outcome = { ...evidence, id: digest([check.candidateId, 'automatic']), origin: 'automatic', runId: check.id,
    checkedAt: now.toISOString(), deadline, status: 'pendiente', scope: productName ? { unit, productLookup: productName } : null };
  if (Date.parse(check.reportedAt) < fapPilotWindow(now).from.getTime()) {
    await repository.save([{ ...outcome, reason: 'fuera_de_retencion' }]);
    return false;
  }
  if (!productName) {
    await repository.save([{ ...outcome, reason: 'nombre_del_faltante_sin_identificar' }]);
    return false;
  }
  const mappings = (await advisorMappings.list()).filter(row => row.active && row.country === 'HN' && row.atomAdvisorId);
  const byAuthor = new Map(mappings.map(row => [String(row.atomAdvisorId), row]));
  const events = await reader.readFapPilotEvents([...byAuthor.keys()], { conversationIds: [check.conversationId] });
  const event = events.find(row => row.documentId === check.documentId && row.messageId === check.messageId
    && row.reportedAt === check.reportedAt);
  const mapping = event && byAuthor.get(event.atomAdvisorId);
  if (!mapping) {
    await repository.save([{ ...outcome, reason: 'vinculo_de_fa_sin_verificar' }]);
    return false;
  }
  Object.assign(outcome, { atomAdvisorId: event.atomAdvisorId, mappingId: mapping.id, mappingVersion: mapping.version, faUsername: mapping.faUsername });
  let result;
  try {
    result = await findByName({ mapping, input: { productName, unit, reportedAt: check.reportedAt } });
  } catch (error) {
    const errorCode = /^[A-Z][A-Z0-9_]{1,79}$/.test(error?.code || '') ? error.code : 'ONELAKE_QUERY_FAILED';
    await repository.save([{ ...outcome, reason: 'error_de_consulta', errorCode }]);
    return true;
  }
  outcome.requestId = result.requestId;
  outcome.matches = result.matches.map(row => ({ recordId: row.recordId, product: row.product, regionalProductCode: row.regionalProductCode,
    branch: row.branch, enteredAt: new Date(fapReportTime(row.enteredAt)).toISOString() }));
  const match = outcome.matches[0];
  if (check.agreed && result.requestId && !result.truncated && outcome.matches.length === 1
    && normalizeFapProductName(match.product) === normalizeFapProductName(productName)) {
    Object.assign(outcome, { status: 'registrado', recordId: match.recordId, enteredAt: match.enteredAt, report: match,
      scope: { ...outcome.scope, productName: match.product, regionalProductCode: match.regionalProductCode } });
  } else {
    outcome.reason = !result.requestId ? 'consulta_sin_referencia' : result.truncated ? 'consulta_truncada' : match
      ? 'coincidencia_automatica_por_revisar' : now.getTime() < Date.parse(deadline) ? 'ventana_abierta' : 'nombre_sin_coincidencia';
  }
  await repository.save([outcome]);
  return !result.requestId;
}

export function startFapAutomaticWorker(store, unit) {
  const repository = store.fapShortagePilot;
  const normalizedUnit = fapNameWindow.shape.unit.parse(unit);
  let active = null, stopped = false;
  const drain = async () => {
    while (!stopped) {
      const check = await repository.claimAutomatic();
      if (!check) return;
      let retry;
      try {
        retry = await runAutomaticFapCheck({ check, reader: store.reader, advisorMappings: store.advisorMappings,
          repository, unit: normalizedUnit });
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
