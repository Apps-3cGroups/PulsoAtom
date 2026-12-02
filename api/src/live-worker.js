import { randomUUID } from 'node:crypto';
import { startEvaluationBatch } from './evaluation-service.js';
import { asRegistry } from './model-registry.js';
import { AppError } from './errors.js';
import { selectedEvaluation } from './evaluation-context.js';
import { liveEvaluationCurrent } from './live-context.js';
import { hasCountry } from './integration-auth.js';
import { liveDefaults } from './live-config.js';
import { appendLiveChange, ensureLiveState, isoNow } from './live-domain.js';

const blockedErrors = new Set(['AI_NOT_CONFIGURED', 'AI_CONFIGURATION', 'EVALUATION_MAINTENANCE', 'INTEGRATION_REVOKED']);
const transientErrors = new Set(['AI_UNAVAILABLE', 'AI_TRANSIENT', 'AI_RESOURCE_LIMIT', 'DATABASE_TRANSIENT', 'INVALID_AI_RESULT', 'AI_INCOMPLETE', 'EVALUATION_FAILED', 'CATALOG_CHANGED', 'PROMPT_CHANGED', 'MODEL_CHANGED', 'LIVE_LEASE_LOST']);
const safeError = error => ({ code: error instanceof AppError ? error.code : 'EVALUATION_FAILED',
  message: error instanceof AppError ? error.message : 'No se pudo completar el análisis en vivo.' });

// A job analyzes the exact accepted snapshot even if more messages arrive. Its
// sourceHash/revision remain visible; only a fenced lease may publish the result.
function snapshotStore(store, conversation) {
  return { read: () => store.read(), transaction: fn => store.transaction(fn),
    async readWithConversations() {
      const state = await store.read();
      state.conversations = [structuredClone(conversation)];
      return state;
    } };
}
function abandonLease(state, queue, now) {
  for (const job of state.jobs.filter(j => j.status === 'running' && j.live?.leaseToken === queue.leaseToken)) {
    job.status = 'interrupted'; job.finishedAt = isoNow(now);
    for (const task of state.tasks.filter(t => t.jobId === job.id && ['pending', 'running'].includes(t.status))) task.status = 'interrupted';
    for (const attempt of state.attempts.filter(a => a.jobId === job.id && a.status === 'running')) {
      attempt.status = 'interrupted'; attempt.finishedAt = isoNow(now);
    }
  }
}
export function pruneLiveState(state, options, now) {
  ensureLiveState(state);
  const cutoff = now - options.retentionDays * 86400000;
  const expiredChanges = state.liveChanges.filter(e => Date.parse(e.createdAt) < cutoff);
  if (expiredChanges.length) state.metadata.livePrunedThrough = expiredChanges.reduce((max, e) => Math.max(max, e.sequence), state.metadata.livePrunedThrough || 0);
  state.liveChanges = state.liveChanges.filter(e => Date.parse(e.createdAt) >= cutoff);
  state.liveReceipts = state.liveReceipts.filter(r => Date.parse(r.createdAt) >= cutoff);
  for (const item of state.liveConversations) {
    const queue = state.liveQueue.find(q => q.id === item.id);
    if (!item.expiredAt && item.conversation.completed && Date.parse(item.updatedAt) < cutoff && queue?.status !== 'running') {
      item.conversation.messages = [];
      item.expiredAt = isoNow(now);
      if (queue) Object.assign(queue, { status: 'expired', lastError: null });
      appendLiveChange(state, item, 'conversation.expired', now);
    }
  }
}

export function createLiveWorker(store, evaluator, config, { clock = Date.now } = {}) {
  const options = { ...liveDefaults, ...config.live }, registry = asRegistry(evaluator);
  let timer, stopped = false, ticking = false, cleanupAt = 0;
  const running = new Set();
  const authorized = item => config.integrationClients?.some(c => c.id === item.clientId && c.scopes.includes('live:write') && hasCountry(c, item.country));

  async function processClaim(claim) {
    const { queue, item } = claim;
    const scoped = store.liveStore ? store.liveStore({ conversationId: item.id }) : store;
    let pendingHeartbeat = null;
    const heartbeat = setInterval(() => {
      if (pendingHeartbeat) return;
      pendingHeartbeat = scoped.transaction(s => {
        const current = ensureLiveState(s).liveQueue.find(q => q.id === queue.id);
        if (current?.leaseToken === queue.leaseToken && current.status === 'running') current.leaseUntil = clock() + options.leaseMs;
      }).catch(() => {}).finally(() => { pendingHeartbeat = null; });
    }, Math.max(10, Math.floor(options.leaseMs / 3)));
    heartbeat.unref();
    let finished, failure;
    try {
      if (!authorized(item)) throw new AppError(403, 'La integración ya no puede analizar esta conversación.', 'INTEGRATION_REVOKED');
      const state = await scoped.read(), bound = registry.forState(state);
      const modelIds = bound.localOnly ? state.settings.automation?.modelOrder || ['clef-local', 'gemma-local'] : undefined;
      const { job, completion } = await startEvaluationBatch(snapshotStore(scoped, item.conversation), registry, {
        conversationIds: [item.id], pendingOnly: false, includeOpen: true, max: 1,
        ...(modelIds ? { modelIds } : {}),
        idempotencyKey: `live:${item.id}:${queue.leaseToken}`,
        live: { clientId: item.clientId, conversationId: item.id, revision: item.revision, leaseToken: queue.leaseToken },
      });
      // Attach a rejection handler immediately, even if the next storage write fails.
      completion.catch(() => {});
      await scoped.transaction(s => {
        const current = s.liveQueue.find(q => q.id === queue.id);
        if (current?.leaseToken === queue.leaseToken) current.jobId = job.id;
      });
      finished = await completion;
      if (finished.status !== 'completed') failure = finished.errors[0] || { code: 'EVALUATION_FAILED', message: 'Análisis incompleto.' };
    } catch (error) { failure = safeError(error); }
    finally { clearInterval(heartbeat); await pendingHeartbeat; }
    await scoped.transaction(state => {
      ensureLiveState(state);
      const current = state.liveQueue.find(q => q.id === queue.id), latest = state.liveConversations.find(c => c.id === item.id);
      if (current?.leaseToken !== queue.leaseToken || !latest) return;
      const now = clock();
      Object.assign(current, { leaseToken: null, leaseUntil: null, lastError: failure || null });
      const changed = current.targetRevision !== queue.processingRevision;
      const evaluation = selectedEvaluation(state, latest.conversation);
      if (!failure && liveEvaluationCurrent(state, latest.conversation, evaluation)) {
        Object.assign(current, { status: 'idle', attempts: 0, targetRevision: latest.revision, lastError: null });
      } else if (changed) {
        Object.assign(current, { status: 'pending', attempts: 0, dueAt: Math.min(current.dueAt, now + options.debounceMs) });
      } else if (failure?.code === 'EVALUATION_RUNNING') {
        // Another process admitted a historical batch between claim and start.
        Object.assign(current, { status: 'pending', dueAt: now + options.retryMs, attempts: 0 });
      } else if (failure && blockedErrors.has(failure.code)) {
        Object.assign(current, { status: 'blocked', dueAt: now + 60000, attempts: 0 });
      } else if ((!failure || transientErrors.has(failure.code)) && current.attempts < options.maxAttempts) {
        Object.assign(current, { status: 'pending', dueAt: now + options.retryMs * 2 ** Math.max(0, current.attempts - 1) });
      } else current.status = 'failed';
      appendLiveChange(state, latest, failure ? 'analysis.failed' : 'flags.changed', now);
    });
  }

  async function tick() {
    if (stopped || ticking || !options.enabled || config.demo) return;
    ticking = true;
    try {
      const queueStore = store.liveStore ? store.liveStore({ mode: 'queue' }) : store;
      const now = clock(), snapshot = ensureLiveState(await queueStore.read());
      const cleanup = now >= cleanupAt;
      if (!cleanup && !snapshot.liveQueue.some(q => (['pending', 'blocked'].includes(q.status) && q.dueAt <= now) || (q.status === 'running' && q.leaseUntil <= now))) return;
      const control = store.liveStore ? store.liveStore({ mode: cleanup ? 'maintenance' : 'claim', now }) : store;
      const claims = await control.transaction(state => {
        ensureLiveState(state);
        if (cleanup) pruneLiveState(state, options, now);
        for (const queue of state.liveQueue.filter(q => q.status === 'running' && q.leaseUntil <= now)) {
          abandonLease(state, queue, now);
          Object.assign(queue, { status: queue.attempts >= options.maxAttempts ? 'failed' : 'pending', leaseToken: null, leaseUntil: null,
            dueAt: now, lastError: { code: 'LIVE_INTERRUPTED', message: 'Se interrumpió el trabajador de análisis.' } });
          const item = state.liveConversations.find(c => c.id === queue.id);
          if (item) appendLiveChange(state, item, 'analysis.interrupted', now);
        }
        if (state.settings.evaluationMaintenance) return [];
        if (state.jobs.some(j => j.status === 'running' && !j.live)) return [];
        let slots = options.maxConcurrent - state.liveQueue.filter(q => q.status === 'running').length;
        const picked = [];
        for (const queue of state.liveQueue.filter(q => ['pending', 'blocked'].includes(q.status) && q.dueAt <= now).sort((a, b) => a.dueAt - b.dueAt)) {
          if (slots <= 0) break;
          const item = state.liveConversations.find(c => c.id === queue.id);
          if (!item || item.expiredAt) continue;
          Object.assign(queue, { status: 'running', attempts: queue.attempts + 1, leaseToken: randomUUID(), leaseUntil: now + options.leaseMs,
            processingRevision: item.revision, firstQueuedAt: now, targetRevision: item.revision });
          appendLiveChange(state, item, 'analysis.started', now);
          picked.push(structuredClone({ queue, item })); slots--;
        }
        return picked;
      });
      if (cleanup) cleanupAt = now + 3600000;
      for (const claim of claims) {
        const task = processClaim(claim).catch(error => console.error('Error del trabajador en vivo:', error.code || error.name));
        running.add(task); task.finally(() => running.delete(task));
      }
    } finally { ticking = false; }
  }
  return { tick,
    async drain() { await Promise.all([...running]); },
    start() {
      const run = () => tick().catch(error => console.error('Error de cola en vivo:', error.code || error.name));
      if (!timer) { timer = setInterval(run, options.tickMs); timer.unref(); run(); }
    },
    async stop() { stopped = true; clearInterval(timer); while (ticking) await new Promise(resolve => setTimeout(resolve, 10)); await Promise.all([...running]); },
  };
}
