import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from './errors.js';
import { classificationOf, currentCatalog } from './catalog-presentation.js';
import { digest, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { hasCountry } from './integration-auth.js';
import { liveEvaluationCurrent } from './live-context.js';

const id = z.string().trim().min(1).max(180);
const timestamp = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString());
export const liveSnapshotSchema = z.object({
  externalId: id, revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), country: z.string().regex(/^[A-Z]{2}$/),
  startedAt: timestamp, completed: z.boolean(), closedAt: timestamp.nullable().default(null),
  channel: z.string().trim().min(1).max(80).default('chat'),
  agent: z.object({ id, name: z.string().trim().min(1).max(160) }).strict().nullable().default(null),
  messages: z.array(z.object({ id, actor: z.enum(['cliente', 'humano', 'bot', 'desconocido']),
    text: z.string().trim().min(1).max(16000), timestamp }).strict()).min(1).max(1000),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.messages.map(m => m.id)).size !== value.messages.length) ctx.addIssue({ code: 'custom', message: 'Los IDs de mensajes deben ser únicos.' });
  if (value.completed !== !!value.closedAt) ctx.addIssue({ code: 'custom', message: 'closedAt es obligatorio al cerrar y debe ser null mientras está abierta.' });
  if (value.messages.some((m, i) => m.timestamp < value.startedAt || (i > 0 && m.timestamp < value.messages[i - 1].timestamp) || (value.closedAt && m.timestamp > value.closedAt))) {
    ctx.addIssue({ code: 'custom', message: 'Los mensajes deben estar ordenados por fecha, entre startedAt y closedAt.' });
  }
});
export const liveReviewSchema = z.object({
  variableId: id, expectedRevision: z.number().int().positive(), expectedReviewId: id.nullable(),
  action: z.enum(['levantar', 'refutar', 'deshacer']), comment: z.string().trim().min(5).max(2000),
  messageId: id.optional(),
}).strict();

export function ensureLiveState(state) {
  for (const key of ['liveConversations', 'liveQueue', 'liveReceipts', 'liveReviews', 'liveChanges']) state[key] ||= [];
  state.metadata ||= {};
  return state;
}
export const liveId = (clientId, externalId) => `live-${digest([clientId, externalId]).slice(0, 48)}`;
export const isoNow = now => new Date(now).toISOString();
// MySQL JSON may reorder object properties; hashes must survive a round trip.
export const liveMessageHash = message => digest({ id: message.id, actor: message.actor, text: message.text, timestamp: message.timestamp });
export function findLive(state, client, conversationId, { allowExpired = false } = {}) {
  ensureLiveState(state);
  const item = state.liveConversations.find(c => c.id === conversationId && c.clientId === client.id && hasCountry(client, c.country));
  if (!item) throw new AppError(404, 'No se encontró la conversación en vivo.', 'NOT_FOUND');
  if (item.expiredAt && !allowExpired) throw new AppError(410, 'La transcripción en vivo expiró. Envía una revisión nueva para continuar.', 'LIVE_EXPIRED');
  return item;
}
export function appendLiveChange(state, item, type, now = Date.now()) {
  ensureLiveState(state);
  const sequence = (state.metadata.liveSequence || 0) + 1;
  state.metadata.liveSequence = sequence;
  state.liveChanges.push({ id: String(sequence), sequence, clientId: item.clientId, country: item.country,
    conversationId: item.id, externalId: item.externalId, revision: item.revision, type, createdAt: isoNow(now) });
  return sequence;
}
export function liveMutation(state, client, key, payload, now, apply) {
  ensureLiveState(state);
  const receiptId = digest([client.id, key]), requestHash = digest(payload);
  const previous = state.liveReceipts.find(r => r.id === receiptId);
  if (previous) {
    if (previous.requestHash !== requestHash) throw new AppError(409, 'La clave ya se utilizó con otros datos.', 'IDEMPOTENCY_CONFLICT');
    if (!hasCountry(client, previous.country)) throw new AppError(404, 'No se encontró el recurso solicitado.', 'NOT_FOUND');
    return { ...previous.response, replayed: true };
  }
  const response = apply();
  state.liveReceipts.push({ id: receiptId, clientId: client.id, country: response.conversation.country,
    requestHash, createdAt: isoNow(now), response });
  return { ...response, replayed: false };
}
export const publicLiveConversation = item => ({ id: item.id, externalId: item.externalId, country: item.country,
  revision: item.revision, completed: item.conversation.completed, updatedAt: item.updatedAt });

export function enqueueLive(state, item, options, now, { immediate = false, reset = false } = {}) {
  let queue = state.liveQueue.find(q => q.id === item.id);
  if (!queue) {
    queue = { id: item.id, status: 'idle', attempts: 0, leaseToken: null, leaseUntil: null, jobId: null };
    state.liveQueue.push(queue);
  }
  const evaluation = selectedEvaluation(state, item.conversation);
  if (!reset && liveEvaluationCurrent(state, item.conversation, evaluation) && !evaluation.partial && !evaluation.modelReviewPending
    && !(evaluation.modelReviews || []).some(model => model.status !== 'completed' || model.errorCount)) {
    if (queue.status !== 'running') Object.assign(queue, { status: 'idle', targetRevision: item.revision, lastError: null });
    return queue;
  }
  const first = queue.status === 'pending' || (queue.status === 'running' && queue.targetRevision !== queue.processingRevision)
    ? queue.firstQueuedAt : now;
  Object.assign(queue, { clientId: item.clientId, country: item.country, targetRevision: item.revision,
    firstQueuedAt: first ?? now, dueAt: immediate ? now : Math.min(now + options.debounceMs, (first ?? now) + options.maxWaitMs),
    ...(queue.status === 'running' ? {} : { status: 'pending', attempts: 0, lastError: null }) });
  return queue;
}
export function ingestLiveSnapshot(state, client, input, options, now) {
  ensureLiveState(state);
  if (!hasCountry(client, input.country)) throw new AppError(403, 'País no autorizado para esta integración.', 'INTEGRATION_COUNTRY_REQUIRED');
  const conversationId = liveId(client.id, input.externalId), payloadHash = digest(input);
  let item = state.liveConversations.find(c => c.id === conversationId);
  if (item && item.country !== input.country) throw new AppError(409, 'El país de la conversación no puede cambiar.', 'COUNTRY_CONFLICT');
  if (item && input.revision < item.revision) throw new AppError(409, 'Se recibió una revisión anterior de la conversación.', 'OUT_OF_ORDER');
  if (item && input.revision === item.revision) {
    if (item.payloadHash !== payloadHash) throw new AppError(409, 'La revisión ya existe con otro contenido.', 'REVISION_CONFLICT');
    if (item.expiredAt) throw new AppError(410, 'La transcripción expiró. Envía una revisión nueva.', 'LIVE_EXPIRED');
    return { conversation: publicLiveConversation(item), unchanged: true };
  }
  const conversation = { id: conversationId, sourceId: input.externalId, country: input.country, countryName: input.country,
    completed: input.completed, startedAt: input.startedAt, endedAt: input.closedAt || input.messages.at(-1).timestamp,
    date: input.startedAt.slice(0, 10), channel: input.channel, agent: input.agent || { id: 'sin-asesor', name: 'Sin asesor' },
    client: { name: 'Cliente' }, messages: input.messages, topics: [], media: [], demo: false };
  if (!item) {
    item = { id: conversationId, clientId: client.id, externalId: input.externalId, country: input.country, createdAt: isoNow(now) };
    state.liveConversations.push(item);
  }
  Object.assign(item, { revision: input.revision, payloadHash, conversation, sourceHash: sourceFingerprint(conversation),
    updatedAt: isoNow(now), expiredAt: null });
  enqueueLive(state, item, options, now, { immediate: input.completed });
  appendLiveChange(state, item, 'conversation.updated', now);
  return { conversation: publicLiveConversation(item), unchanged: false };
}

export function liveFlagsView(state, item) {
  const evaluation = selectedEvaluation(state, item.conversation);
  const fresh = liveEvaluationCurrent(state, item.conversation, evaluation);
  const job = evaluation && state.jobs.find(j => j.id === evaluation.jobId);
  const queue = state.liveQueue.find(q => q.id === item.id);
  const refs = new Map((evaluation?.catalogVersions || []).map(v => [v.id, v]));
  const results = new Map((evaluation?.results || []).map(r => [r.variableId, r]));
  const latest = new Map(state.liveReviews.filter(r => r.conversationId === item.id).map(r => [r.variableId, r]));
  const definitions = new Map(currentCatalog(state).filter(v => v.active && classificationOf(v)).map(v => [v.id, v]));
  const activeIds = new Set(definitions.keys());
  // A raised human flag stays visible even if its catalog entry is later disabled.
  for (const [variableId, review] of latest) if (!definitions.has(variableId) && review.action !== 'deshacer') definitions.set(variableId, review.definition);
  const flags = [...definitions.values()].map(variable => {
    const result = refs.get(variable.id)?.version === variable.version ? results.get(variable.id) : null;
    const review = latest.get(variable.id);
    const message = review?.evidence && item.conversation.messages.find(m => m.id === review.evidence.messageId);
    const manualCurrent = !!review && review.action !== 'deshacer' && review.definition.version === variable.version
      && (review.action === 'levantar' ? !!message && liveMessageHash(message) === review.messageHash : fresh && review.sourceHash === item.sourceHash);
    // Keep earlier detections visible while catching up, explicitly provisional.
    // An old negative result must never become "no flags" for newer messages.
    const agreement = result?.comparison?.agreement;
    const present = manualCurrent ? review.action === 'levantar' : result?.status === 'evaluado' && result.value === 1
      && (!evaluation?.dual || agreement === 'agree-positive');
    const absent = fresh && result?.status === 'evaluado' && result.value === 0
      && (!evaluation?.dual || agreement === 'agree-negative');
    const allowedActions = [];
    if (review && review.action !== 'deshacer') allowedActions.push('deshacer');
    if (activeIds.has(variable.id) && (!manualCurrent || review.action !== 'levantar')) allowedActions.push('levantar');
    if (fresh && result?.value === 1 && !manualCurrent) allowedActions.push('refutar');
    return { variableId: variable.id, name: variable.name, version: variable.version, classification: classificationOf(variable),
      state: present ? 'present' : manualCurrent && review.action === 'refutar' ? 'refuted' : absent ? 'absent' : 'not_evaluated',
      effective: !!present, origin: manualCurrent ? 'human' : 'system', current: manualCurrent || fresh,
      comparison: result?.comparison || null,
      provisional: !item.conversation.completed || (!manualCurrent && !fresh),
      evidence: manualCurrent ? review.evidence ? [review.evidence] : [] : present || fresh ? result?.evidence || [] : [],
      reason: manualCurrent ? review.comment : present || fresh ? result?.reason || null : null,
      manualReview: review ? { id: review.id, action: review.action, comment: review.comment, authorId: review.authorId,
        authorName: review.authorName, createdAt: review.createdAt, applicable: manualCurrent } : null,
      expectedReviewId: review?.id || null, allowedActions };
  });
  const pending = flags.filter(f => f.state === 'not_evaluated').length;
  return { conversation: publicLiveConversation(item),
    analysis: { status: queue?.status || 'idle', targetRevision: queue?.targetRevision || item.revision,
      evaluatedRevision: job?.live?.revision || null, stale: !!evaluation && !fresh,
      provisional: !item.conversation.completed, lastError: queue?.lastError || null },
    evaluation: evaluation ? { id: evaluation.id, createdAt: evaluation.createdAt, revision: job?.live?.revision || null,
      provisional: !!evaluation.provisional, current: fresh, incomplete: !!evaluation.partial || !!evaluation.modelReviewPending || pending > 0,
      models: evaluation.modelReviews || [] } : null,
    flags, counts: { critical: flags.filter(f => f.effective && f.classification === 'critical').length,
      normal: flags.filter(f => f.effective && f.classification === 'normal').length,
      positive: flags.filter(f => f.effective && f.classification === 'positive').length, pending } };
}
export function recordLiveReview(state, item, input, actor, now) {
  if (input.expectedRevision !== item.revision) throw new AppError(409, 'Llegaron mensajes nuevos. Actualiza la conversación.', 'VERSION_CONFLICT');
  const view = liveFlagsView(state, item), flag = view.flags.find(f => f.variableId === input.variableId);
  if (!flag || flag.expectedReviewId !== input.expectedReviewId) throw new AppError(409, 'El flag cambió. Actualiza sus datos.', 'VERSION_CONFLICT');
  if (!flag.allowedActions.includes(input.action)) throw new AppError(422, 'Esta acción no está disponible para el flag.', 'INVALID_REVIEW_ACTION');
  const previous = state.liveReviews.find(r => r.id === flag.expectedReviewId);
  const definition = currentCatalog(state).find(v => v.id === input.variableId && v.active) || previous?.definition;
  const message = item.conversation.messages.find(m => m.id === input.messageId);
  if (input.action === 'levantar' && !message) throw new AppError(422, 'Selecciona un mensaje de esta conversación como evidencia.', 'INVALID_EVIDENCE');
  const review = { id: randomUUID(), clientId: item.clientId, conversationId: item.id, revision: item.revision,
    variableId: definition.id, definition: structuredClone(definition), action: input.action, comment: input.comment,
    sourceHash: item.sourceHash, messageHash: input.action === 'levantar' ? liveMessageHash(message) : null,
    evidence: input.action === 'levantar' ? { messageId: message.id, quote: message.text } : null,
    authorId: actor.id, authorName: actor.name, createdAt: isoNow(now) };
  state.liveReviews.push(review);
  appendLiveChange(state, item, 'flags.changed', now);
  return { conversation: publicLiveConversation(item), review: { id: review.id, variableId: review.variableId,
    action: review.action, evidence: review.evidence, authorId: review.authorId, authorName: review.authorName, createdAt: review.createdAt } };
}
