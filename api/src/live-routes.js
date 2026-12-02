import { z } from 'zod';
import { AppError } from './errors.js';
import { exposeEvaluation, selectedEvaluation } from './evaluation-context.js';
import { requireIntegrationScope, integrationActor, hasCountry } from './integration-auth.js';
import { liveDefaults } from './live-config.js';
import { appendLiveChange, enqueueLive, ensureLiveState, findLive, ingestLiveSnapshot, liveFlagsView, liveId,
  liveMutation, liveReviewSchema, liveSnapshotSchema, publicLiveConversation, recordLiveReview } from './live-domain.js';

const noQuery = z.object({}).strict();
const keyOf = req => z.string().uuid().parse(req.get('Idempotency-Key'));
const querySchema = z.object({ after: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100), wait: z.coerce.number().int().min(0).max(25).default(0) }).strict();

export function liveChangesPage(state, client, input) {
  ensureLiveState(state);
  const head = state.metadata.liveSequence || 0;
  if (input.after === undefined) return { events: [], nextCursor: head, hasMore: false };
  if (input.after > head) throw new AppError(409, 'El cursor está adelantado. Resincroniza los chats abiertos.', 'CURSOR_INVALID', { resetCursor: head });
  if (input.after < (state.metadata.livePrunedThrough || 0)) throw new AppError(410, 'El cursor expiró. Resincroniza los chats abiertos.', 'CURSOR_EXPIRED', { resetCursor: head });
  const available = state.liveChanges.filter(e => e.sequence > input.after && e.clientId === client.id && hasCountry(client, e.country));
  const page = available.slice(0, input.limit), hasMore = available.length > page.length;
  return { events: page.map(({ sequence, conversationId, externalId, revision, type, createdAt }) => ({ sequence, conversationId, externalId, revision, type, createdAt })),
    nextCursor: hasMore ? page.at(-1).sequence : head, hasMore };
}

export function mountLiveRoutes(router, { store, registry, config, identity }) {
  const scoped = id => store.liveStore ? store.liveStore({ conversationId: id }) : store;
  const feed = store.liveStore ? store.liveStore({ mode: 'feed' }) : store;
  const options = { ...liveDefaults, ...config.live }, actor = integrationActor(store, identity), scope = requireIntegrationScope;
  router.use('/live', (_req, _res, next) => {
    if (!options.enabled || config.demo) throw new AppError(503, 'La integración en vivo no está habilitada en modo real.', 'LIVE_DISABLED');
    next();
  });
  router.post('/live/conversations', scope('live:write'), async (req, res) => {
    noQuery.parse(req.query);
    const input = liveSnapshotSchema.parse(req.body), key = keyOf(req), now = Date.now(), client = req.integrationClient;
    const result = await scoped(liveId(client.id, input.externalId)).transaction(state => liveMutation(state, client, key, { operation: 'snapshot', input }, now,
      () => ingestLiveSnapshot(state, client, input, options, now)));
    res.status(result.replayed || result.unchanged ? 200 : 202).json(result);
  });
  router.get('/live/conversations/resolve', scope('flags:read'), async (req, res) => {
    const { externalId } = z.object({ externalId: z.string().trim().min(1).max(180) }).strict().parse(req.query);
    const id = liveId(req.integrationClient.id, externalId);
    const item = findLive(await scoped(id).read(), req.integrationClient, id);
    res.json({ conversation: publicLiveConversation(item) });
  });
  router.get('/live/conversations/:id/flags', scope('flags:read'), actor, async (req, res) => {
    noQuery.parse(req.query);
    const state = ensureLiveState(await scoped(req.params.id).read()), item = findLive(state, req.integrationClient, req.params.id);
    const view = liveFlagsView(state, item), evaluation = selectedEvaluation(state, item.conversation);
    if (!req.integrationClient.scopes.includes('reviews:write')) {
      for (const flag of view.flags) flag.allowedActions = [];
    }
    if (evaluation) await scoped(req.params.id).transaction(draft => exposeEvaluation(draft, req.integrationActor.id, evaluation));
    res.json(view);
  });
  router.post('/live/conversations/:id/reviews', scope('reviews:write'), actor, async (req, res) => {
    noQuery.parse(req.query);
    const input = liveReviewSchema.parse(req.body), key = keyOf(req), now = Date.now();
    const result = await scoped(req.params.id).transaction(state => {
      const item = findLive(state, req.integrationClient, req.params.id);
      return liveMutation(state, req.integrationClient, key, { operation: 'review', conversationId: item.id, actorId: req.integrationActor.id, input }, now, () => {
        const result = recordLiveReview(state, item, input, req.integrationActor, now);
        exposeEvaluation(state, req.integrationActor.id, selectedEvaluation(state, item.conversation));
        return result;
      });
    });
    res.status(result.replayed ? 200 : 201).json(result);
  });
  router.post('/live/conversations/:id/evaluations', scope('live:write'), scope('evaluations:write'), async (req, res) => {
    noQuery.parse(req.query); z.object({}).strict().parse(req.body);
    const key = keyOf(req), now = Date.now();
    const result = await scoped(req.params.id).transaction(state => {
      const item = findLive(state, req.integrationClient, req.params.id);
      return liveMutation(state, req.integrationClient, key, { operation: 'evaluate', conversationId: item.id }, now, () => {
        const queue = enqueueLive(state, item, options, now, { immediate: true, reset: true });
        appendLiveChange(state, item, 'analysis.requested', now);
        return { conversation: publicLiveConversation(item), analysis: { status: queue.status } };
      });
    });
    res.status(result.replayed ? 200 : 202).json(result);
  });
  const feeds = new Map();
  router.get('/live/changes', scope('flags:read'), async (req, res) => {
    const input = querySchema.parse(req.query), client = req.integrationClient;
    if ((feeds.get(client.id) || 0) >= 4) {
      res.set('Retry-After', '5');
      throw new AppError(429, 'Hay demasiadas consultas de cambios simultáneas.', 'LIVE_FEED_LIMIT');
    }
    feeds.set(client.id, (feeds.get(client.id) || 0) + 1);
    let closed = false, wake;
    const close = () => { closed = true; wake?.(); };
    res.once('close', close);
    const deadline = Date.now() + input.wait * 1000;
    try {
      do {
        const page = liveChangesPage(await feed.read(), client, input);
        if (closed) return;
        if (page.events.length || !input.wait || input.after === undefined || Date.now() >= deadline) return res.json(page);
        await new Promise(resolve => {
          const timer = setTimeout(() => { wake = null; resolve(); }, Math.min(1000, Math.max(0, deadline - Date.now())));
          wake = () => { clearTimeout(timer); wake = null; resolve(); };
          if (closed) wake();
        });
      } while (!closed);
    } finally {
      res.off('close', close);
      feeds.set(client.id, Math.max(0, (feeds.get(client.id) || 1) - 1));
    }
  });
}
