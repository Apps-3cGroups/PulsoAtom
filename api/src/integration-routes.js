import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from './errors.js';
import { conversationView, recordReview, reviewSchema } from './domain.js';
import { catalogAvailability, classificationOf, currentCatalog } from './catalog-presentation.js';
import { digest, exposeEvaluation, selectedEvaluation, sourceFingerprint } from './evaluation-context.js';
import { recoverEvaluationJobs, startEvaluationBatch } from './evaluation-service.js';
import { hasCountry, integrationActor, integrationAuth, parseIntegrationClients, requireIntegrationScope } from './integration-auth.js';
import { mountLiveRoutes } from './live-routes.js';

const identifier = z.string().trim().min(1).max(180);
const emptyQuery = z.object({}).strict();
const evaluationSchema = z.object({ conversationId: identifier, includeOpen: z.boolean().default(false) }).strict();
const integrationReviewSchema = reviewSchema.extend({ expectedVerdictId: identifier.nullable() });
const requestKey = req => z.string().uuid('Idempotency-Key debe ser un UUID.').parse(req.get('Idempotency-Key'));
const notFound = () => new AppError(404, 'No se encontró el recurso solicitado.', 'NOT_FOUND');
const publicReview = review => ({ id: review.id, conversationId: review.conversationId, evaluationId: review.evaluationId || null,
  variableId: review.variableId, action: review.action, reason: review.reason, comment: review.comment,
  evidence: review.evidence, authorId: review.authorId, authorName: review.authorName, createdAt: review.createdAt });
const publicJob = job => ({ id: job.id, status: job.status, conversationId: job.conversationIds[0],
  total: job.total, completed: job.completed, failed: job.failed, partial: job.partial || 0,
  errors: job.errors.map(({ code, message }) => ({ code, message })),
  createdAt: job.createdAt, updatedAt: job.updatedAt, finishedAt: job.finishedAt });

function findConversation(state, client, id) {
  const conversation = state.conversations.find(c => c.id === id && hasCountry(client, c.country));
  if (!conversation) throw notFound();
  return conversation;
}
function exposureSnapshot(state, conversation) {
  const evaluation = selectedEvaluation(state, conversation);
  if (!evaluation) return null;
  return evaluation.sourceHash ? evaluation : { ...evaluation, sourceHash: sourceFingerprint(conversation),
    catalogVersions: evaluation.catalogVersions.map(v => ({ ...v, active: evaluation.results.some(r => r.variableId === v.id) })) };
}

export function mountIntegrationRoutes(app, prefix, { store, registry, config, identity, readHistory, reviewHistory }) {
  const router = Router();
  const clients = parseIntegrationClients(config.integrationClients || []);
  const actor = integrationActor(store, identity);
  const scope = requireIntegrationScope;
  // Separate limits protect authentication and authenticated clients. No token is
  // ever used as a log field, persistence key or rate-limit key.
  router.use(rateLimit({ windowMs: 60_000, limit: 1800, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT', message: 'Demasiadas solicitudes. Respeta Retry-After.' } } }));
  router.use(integrationAuth(clients));
  router.use(rateLimit({ windowMs: 60_000, limit: 600, keyGenerator: req => req.integrationClient.id,
    standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT', message: 'La integración alcanzó su límite. Respeta Retry-After.' } } }));

  router.get('/catalog', scope('catalog:read'), async (req, res) => {
    emptyQuery.parse(req.query);
    const state = await (store.readEvaluationConfiguration ? store.readEvaluationConfiguration() : store.read());
    const items = currentCatalog(state).filter(v => classificationOf(v)).map(v => ({
      id: v.id, name: v.name, family: v.family, definition: v.definition, condition: v.condition,
      version: v.version, active: v.active, classification: classificationOf(v), availability: catalogAvailability(v),
    }));
    res.json({ items });
  });

  router.get('/conversations/resolve', scope('flags:read'), async (req, res) => {
    const input = z.object({ externalId: identifier, country: z.string().regex(/^[A-Z]{2}$/) }).strict().parse(req.query);
    if (!hasCountry(req.integrationClient, input.country)) throw notFound();
    const state = await readHistory(true);
    const matches = state.conversations.filter(c => c.country === input.country && c.sourceId != null && String(c.sourceId) === input.externalId);
    if (!matches.length) throw notFound();
    if (matches.length > 1) throw new AppError(409, 'El identificador externo coincide con varias conversaciones.', 'AMBIGUOUS_CONVERSATION');
    res.json({ conversation: { id: matches[0].id, externalId: String(matches[0].sourceId), country: matches[0].country } });
  });

  router.get('/conversations/:id/flags', scope('flags:read'), actor, async (req, res) => {
    emptyQuery.parse(req.query);
    const state = await readHistory(true);
    const conversation = findConversation(state, req.integrationClient, identifier.parse(req.params.id));
    const view = conversationView(state, conversation, undefined, true);
    const flags = view.variables.filter(v => v.classification && v.enabledInEvaluation).map(v => {
      const allowedActions = [];
      if (req.integrationClient.scopes.includes('reviews:write') && view.evaluated && !view.sourceChanged) {
        if (v.review) allowedActions.push('deshacer');
        else if (v.result.status === 'evaluado') {
          if (v.effective && v.result.value === 1) allowedActions.push('refutar');
          if (v.result.value === 0) allowedActions.push('levantar');
        }
      }
      return { variableId: v.id, name: v.name, version: v.version, classification: v.classification,
        state: v.kind === 'refuted' ? 'refuted' : v.effective ? 'present' : v.result.status === 'evaluado' && v.result.value === 0 ? 'absent' : 'not_evaluated',
        effective: v.effective, origin: v.origin, dualDetected: v.dualDetected,
        resultStatus: v.result.status, reason: v.review?.comment || v.result.reason || null,
        evidence: v.review?.action === 'levantar' && v.review.evidence ? [v.review.evidence] : v.result.evidence || [],
        review: v.review ? publicReview(v.review) : null,
        expectedReviewId: view.reviews.filter(r => r.variableId === v.id).at(-1)?.id || null,
        expectedVerdictId: v.verdict?.id || null, allowedActions };
    });
    const exposure = exposureSnapshot(state, conversation);
    if (exposure) await store.transaction(draft => exposeEvaluation(draft, req.integrationActor.id, exposure));
    res.json({ conversation: { id: conversation.id, externalId: conversation.sourceId == null ? null : String(conversation.sourceId),
      country: conversation.country, completed: conversation.completed !== false },
    status: !view.evaluated ? 'not_evaluated' : view.sourceChanged ? 'stale' : view.evaluationIncomplete ? 'partial' : 'ready',
    evaluation: view.evaluation ? { id: view.evaluation.id, createdAt: view.evaluation.createdAt, provisional: view.provisional,
      sourceChanged: view.sourceChanged, incomplete: view.evaluationIncomplete } : null,
    counts: { critical: view.critical, normal: view.normal, positive: view.positive, refuted: view.refuted,
      pending: flags.filter(v => v.state === 'not_evaluated').length }, flags,
    demo: !!config.demo });
  });

  const sendJob = (res, job, replayed = false) => {
    const active = job.status === 'running';
    res.location(`${prefix}/integrations/v1/evaluations/${job.id}`);
    if (active) res.set('Retry-After', '5');
    return res.status(active ? 202 : 200).json({ job: publicJob(job), replayed });
  };
  router.post('/evaluations', scope('evaluations:write'), async (req, res) => {
    emptyQuery.parse(req.query);
    const input = evaluationSchema.parse(req.body);
    const key = `integration:${req.integrationClient.id}:evaluation:${requestKey(req)}`;
    const requestHash = digest(input);
    await recoverEvaluationJobs(store);
    const replay = state => {
      const existing = state.jobs.find(j => j.idempotencyKey === key && j.integration?.clientId === req.integrationClient.id);
      if (!existing) return null;
      if (!hasCountry(req.integrationClient, existing.integration.country)) throw notFound();
      if (existing.integration.requestHash !== requestHash) throw new AppError(409, 'Idempotency-Key ya se utilizó con otros datos.', 'IDEMPOTENCY_CONFLICT');
      return existing;
    };
    const previous = replay(await store.read());
    if (previous) return sendJob(res, previous, true);
    if (config.demo || !store.readWithConversations) throw new AppError(409, 'La evaluación de integración requiere el origen Atom en modo real.', 'INTEGRATION_PENDING');
    const state = await readHistory(true);
    const conversation = findConversation(state, req.integrationClient, input.conversationId);
    if (conversation.completed === false && !input.includeOpen) throw new AppError(422, 'La conversación sigue abierta. Usa includeOpen para una evaluación provisional.', 'CONVERSATION_OPEN');
    if (!conversation.messages.length) throw new AppError(422, 'La conversación no tiene mensajes evaluables.', 'EMPTY_CONVERSATION');
    try {
      const { job, completion } = await startEvaluationBatch(store, registry, {
        conversationIds: [conversation.id], country: conversation.country, includeOpen: input.includeOpen, pendingOnly: false, max: 1,
        idempotencyKey: key, integration: { clientId: req.integrationClient.id, country: conversation.country,
          sourceHash: sourceFingerprint(conversation), requestHash },
      });
      completion.catch(error => console.error('Error en evaluación de integración:', error.code || error.name));
      return sendJob(res, job);
    } catch (error) {
      // The database lock arbitrates concurrent requests, including retries that
      // both passed the first read before either committed its job.
      if (['DUPLICATE_EXECUTION', 'IDEMPOTENCY_CONFLICT'].includes(error.code)) {
        const existing = replay(await store.read());
        if (existing) return sendJob(res, existing, true);
      }
      if (error.code === 'EVALUATION_RUNNING') res.set('Retry-After', '5');
      throw error;
    }
  });

  router.get('/evaluations/:id', scope('evaluations:write'), async (req, res) => {
    emptyQuery.parse(req.query);
    const id = z.string().uuid().parse(req.params.id);
    await recoverEvaluationJobs(store);
    const job = (await store.read()).jobs.find(j => j.id === id && j.integration?.clientId === req.integrationClient.id
      && hasCountry(req.integrationClient, j.integration.country));
    if (!job) throw notFound();
    if (job.status === 'running') res.set('Retry-After', '5');
    res.json({ job: publicJob(job) });
  });

  router.post('/conversations/:id/reviews', scope('reviews:write'), actor, async (req, res) => {
    emptyQuery.parse(req.query);
    const id = identifier.parse(req.params.id);
    const input = integrationReviewSchema.parse(req.body);
    const key = requestKey(req);
    const client = req.integrationClient;
    const requestHash = digest({ conversationId: id, actorId: req.integrationActor.id, ...input });
    const result = await reviewHistory(state => {
      const conversation = findConversation(state, client, id);
      const existing = state.reviews.find(r => r.integration?.clientId === client.id && r.integration.idempotencyKey === key);
      if (existing) {
        if (existing.integration.requestHash !== requestHash) throw new AppError(409, 'Idempotency-Key ya se utilizó con otros datos.', 'IDEMPOTENCY_CONFLICT');
        return { review: publicReview(existing), replayed: true };
      }
      const review = recordReview(state, id, input, req.integrationActor);
      review.integration = { clientId: client.id, idempotencyKey: key, requestHash };
      const verdict = state.verdicts?.find(v => v.id === review.id);
      if (verdict) verdict.integration = { ...review.integration };
      exposeEvaluation(state, req.integrationActor.id, exposureSnapshot(state, conversation));
      return { review: publicReview(review), replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json(result);
  });

  mountLiveRoutes(router, { store, registry, config, identity });
  // Do not let an unknown integration route fall through to cookie-authenticated routes.
  router.use((_req, _res, next) => next(notFound()));
  app.use(`${prefix}/integrations/v1`, router);
}
