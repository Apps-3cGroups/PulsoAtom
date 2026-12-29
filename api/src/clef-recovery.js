import { isDeepStrictEqual } from 'node:util';
import { automationSourceVersion, countryCanRun, fingerprint } from './automation-configuration.js';
import { recoveryWindow, S3_TIMEZONE } from './atom-s3-calendar.js';
import { withGatewayBudget } from './services/gatewayApiClient.js';
import { supportsAiVariable } from './evaluator.js';
import { jobEvaluationContext, processTask } from './evaluation-service.js';
import { asRegistry } from './model-registry.js';
import { hasCompleteLocalModelPair, operationalEvaluation } from './operational-evaluation.js';

const CLEF = 'clef-local';
const GEMMA = 'gemma-local';
export const incident = 'gateway-20261228';
const PRODUCT = 'asistente_confundio_producto';
const open = new Set(['running', 'pending', 'interrupted', 'retry_wait']);
class Defer extends Error {}
class Exclude extends Error {}

// The daily selector has first refusal, including reservations that are being
// created and retries which are not due yet. All time limits are Honduras time.
export function idleForRecovery({ settings, jobs, tasks, dailyAssignments }, now) {
  const config = settings.automation;
  const runtime = settings.automationRuntime;
  if (settings.evaluationMaintenance || !config?.enabled || config.paused || config.timezone !== S3_TIMEZONE) return false;
  const window = recoveryWindow(now, config.time);
  if (!window || runtime?.activityDate !== window.activityDate) return false;
  const detectedAt = Date.parse(runtime.lastSuccessfulDetectionAt);
  const age = window.detectionReference - detectedAt;
  if (!(detectedAt >= window.detectionStartAt && age >= 0 && age <= 180000) || runtime.alerts?.some(a => a.id === 'source-unavailable' && !a.resolvedAt)) return false;
  if (jobs.some(j => ['running', 'queued', 'retry_wait'].includes(j.status)
    || (j.automation && j.status === 'interrupted') || j.sourceRecheckIds?.length)) return false;
  const automatic = new Set(jobs.filter(j => j.automation && !j.automation.cancelledAt).map(j => j.id));
  if (tasks.some(t => automatic.has(t.jobId) && open.has(t.status))) return false;
  const counts = new Map();
  for (const a of dailyAssignments) if (a.activityDate === window.activityDate && !a.campaignExclusion) counts.set(a.country, (counts.get(a.country) || 0) + 1);
  return config.countries.filter(c => c.enabled && !c.paused).every(c => {
    if (window.requiresLoads && !runtime.loads?.some(load => load.country === c.code)) return false;
    const n = runtime.availability?.[c.code];
    return Number.isInteger(n) && (counts.get(c.code) || 0) >= Math.min(n, c.dailyLimit);
  });
}

function sameAssignment(state, row) {
  const latest = state.dailyAssignments.filter(a => a.conversationId === row.cid && a.activityDate >= row.day);
  return latest.length === 1 && latest[0].jobId === row.job && latest[0].country === row.country
    && latest[0].activityDate === row.day && latest[0].sourceVersion === row.sourceVersion;
}

export function recoveryInputs(state, row, chat) {
  const job = state.jobs.find(j => j.id === row.job);
  const task = state.tasks.find(t => t.id === row.tid);
  const recovery = row.incident === incident;
  const model = recovery ? row.model : CLEF;
  const peer = state.tasks.find(t => t.id === (recovery ? row.peerId : row.gid));
  const find = id => state.evaluations.find(e => e.id === id);
  const prior = find(row.oldId), other = find(peer?.evaluationId);
  const anchor = find(state.operationalRefs.find(r => r.id === row.cid)?.evaluationId);
  const inScope = recovery
    ? row.day >= '2026-12-23' && row.day <= '2026-12-27' && [CLEF, GEMMA].includes(model)
      && ['AI_TRANSIENT', 'INVALID_AI_RESULT'].includes(row.error) && task?.error?.code === row.error
      && !task.gatewayRecovery && ['partial', 'completed'].includes(peer?.status)
      && (peer.status === 'partial' ? other?.partial : !peer.error && !other?.partial && !other?.validationErrors?.length)
    : !row.incident && row.day >= '2026-12-14' && row.day <= '2026-12-20' && task?.error?.code === 'INVALID_AI_RESULT'
      && peer?.status === 'completed' && !peer.error && peer.evaluationId === row.gemmaId && !other?.partial && !other?.validationErrors?.length;
  if (!inScope || !job?.automation || job.automation.activityDate !== row.day
    || job.automation.cancelledAt || job.demo || job.status !== 'partial' || job.mode !== 'dual' || job.purpose !== 'operational'
    || job.fallback || !job.promptSnapshot || !task || !peer || !prior || !other || anchor?.jobId !== job.id
    || anchor.conversationId !== row.cid || [task, peer, prior, other].some(v => v.jobId !== job.id || v.conversationId !== row.cid)
    || task.profile.id !== model || task.profile.provider !== 'gateway' || task.profile.configurationHash !== row.profileHash
    || task.status !== 'partial' || task.fallback || task.clefRetro20261222
    || String(task.round) !== String(row.round) || task.evaluationId !== row.oldId || !prior.partial || prior.taskId !== task.id
    || prior.profileId !== model || peer.profile.id !== (model === CLEF ? GEMMA : CLEF)
    || other.profileId !== peer.profile.id || other.taskId !== peer.id) {
    throw new Exclude('not_current');
  }
  if (!chat || chat.id !== row.cid || chat.country !== row.country || automationSourceVersion(chat) !== row.sourceVersion) throw new Exclude('document_changed');
  const catalog = job.catalogVersions.map(ref => {
    const version = state.catalogVersions.find(v => v.itemId === ref.id && v.version === ref.version);
    if (!version?.snapshot) throw new Exclude('missing_catalog');
    return { ...version.snapshot, active: ref.active };
  });
  const context = jobEvaluationContext(chat, catalog, job, model);
  if (context.sourceHash !== row.sourceHash || context.modelPromptHash !== task.context.modelPromptHash
    || ['sourceHash', 'catalogHash', 'rulesVersion', 'promptHash'].some(key =>
      [task.context, peer.context, prior, other].some(v => v[key] !== context[key]))) throw new Exclude('context_changed');
  const saved = task.profileStates?.[model];
  const retained = new Set(saved?.results?.map(v => v.variableId));
  const active = catalog.filter(v => v.active && supportsAiVariable(v));
  const pending = active.filter(v => !retained.has(v.id));
  const variableIds = pending.map(v => v.id);
  const matches = errors => errors?.length === pending.length
    && pending.every(v => errors.some(e => e.variableId === v.id));
  if (saved?.model !== task.profile.model || !pending.length || retained.size !== saved.results?.length
    || retained.size + pending.length !== active.length || !matches(saved.validationErrors) || !matches(prior.validationErrors)
    || (!recovery && (!retained.size || pending.length !== 1 || variableIds[0] !== PRODUCT))
    || saved.results.some(r => r.error || !isDeepStrictEqual(r, prior.results.find(v => v.variableId === r.variableId)))) throw new Exclude('unexpected_scope');
  return { job, task, anchor, catalog, variableIds, peer, version: fingerprint([task, peer, prior, other, job.promptSnapshot]) };
}

// Commit one model and its receipt atomically. A second missing model may
// follow later. The normal consensus checks still require both results.
export async function recoverOne(store, evaluator, row, refresh, now = () => new Date()) {
  if (await store.reader.ingestionBusy()) throw new Defer();
  const worker = store.evaluationWorker(row.job, row);
  const source = await worker.readWithConversations({ fresh: true, conversationIds: [row.cid] });
  const chat = source.conversations.find(c => c.id === row.cid);
  const { job, task, catalog, version } = recoveryInputs(source, row, chat);
  const registry = asRegistry(evaluator).forState(source).withRuntime(job.runtimeConfiguration);
  const next = structuredClone(task);
  Object.assign(next, { status: 'pending', error: null, automaticAttempts: 0, nextAttemptAt: null, round: task.round + 1,
    [row.incident === incident ? 'gatewayRecovery' : 'clefRetro20261222']: { at: now().toISOString(), prior: task.evaluationId } });
  const staging = { tasks: [next], attempts: [] };
  const publishing = {
    ...worker,
    readWithConversations: options => store.reader.read(options),
    transaction: publish => worker.transaction(state => {
      if (+now() >= deadline || state.jobs.some(j => ['running', 'queued', 'retry_wait'].includes(j.status)) || !countryCanRun(state.settings, row.country, now())) throw new Defer();
      const current = recoveryInputs(state, row, chat);
      if (current.version !== version) throw new Exclude('changed_before_commit');
      if (staging.attempts.length !== 1 || staging.attempts[0].profileId !== current.task.profile.id
        || !isDeepStrictEqual(staging.attempts[0].variableIds, current.variableIds)) throw new Exclude('unexpected_attempt');
      Object.assign(current.task, next);
      state.attempts.push(...staging.attempts);
      const checks = publish(state);
      if (current.task.status !== 'completed') throw new Error('incomplete');
      if (current.peer.status === 'completed' && !hasCompleteLocalModelPair(operationalEvaluation(state, current.anchor))) throw new Exclude('invalid_pair');
      refresh(state, current.job, now());
      const alert = state.settings.automationRuntime?.alerts?.find(a => a.id === `task:${row.tid}`);
      if (alert) alert.resolvedAt = now().toISOString();
      state.clefRecoveryDone = row.tid;
      state.clefRecoveryState = row.incident === incident ? 'gateway_wait' : 'waiting';
      return checks;
    }),
  };
  const queue = await store.readAutomationState();
  if (await store.reader.ingestionBusy()) throw new Defer();
  const start = now();
  if (!idleForRecovery(queue, start) || !countryCanRun(queue.settings, row.country, start)) throw new Defer();
  if (!sameAssignment(queue, row)) throw new Exclude('assignment_changed');
  const { deadline } = recoveryWindow(start, queue.settings.automation.time);
  const remaining = () => {
    const ms = deadline - now().getTime();
    if (ms < 1000) throw new Defer();
    return ms;
  };
  remaining();
  try {
    await processTask(publishing, registry, job, next, chat, catalog, { transaction: fn => fn(staging) },
      invoke => withGatewayBudget(remaining, invoke));
  } catch (error) {
    // A timeout at the morning cutoff is a pause, not a failed attempt.
    remaining();
    throw error;
  }
}

// A nonblocking, connection-scoped lock serializes PM2 instances. It is not
// the application write lock. A restart releases it and leaves the row waiting.
export async function runRecovery(store, evaluator, refresh, now) {
  const db = await store.base.pool.getConnection();
  let locked = false;
  try {
    const [[lock]] = await db.query("SELECT GET_LOCK(CONCAT('pulso-clef-', LEFT(DATABASE(), 48)), 0) AS acquired");
    if (lock.acquired !== 1) return;
    locked = true;
    const [rows] = await db.query(`SELECT task_id, selection, attempts, state FROM clef_recovery_queue
      WHERE state IN ('waiting','gateway_wait') AND available_at <= UTC_TIMESTAMP(3) ORDER BY available_at, seq LIMIT 1`);
    if (!rows.length) return 'empty';
    const item = rows[0];
    const row = typeof item.selection === 'string' ? JSON.parse(item.selection) : item.selection;
    try {
      if (!row || row.tid !== item.task_id || (row.incident === incident) !== (item.state === 'gateway_wait')) throw new Exclude('invalid_selection');
      await recoverOne(store, evaluator, row, refresh, now);
    } catch (error) {
      const deferred = error instanceof Defer;
      const review = error instanceof Exclude || (!deferred && item.attempts >= 2);
      const reason = error instanceof Exclude ? error.message : deferred ? 'deferred' : 'retry_error';
      await db.execute(`UPDATE clef_recovery_queue SET state=?, reason=?, attempts=attempts+?,
        available_at=DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 5 MINUTE), finished_at=IF(?=1,UTC_TIMESTAMP(3),NULL)
        WHERE task_id=? AND state=?`, [review ? 'review' : item.state, reason, deferred ? 0 : 1, review ? 1 : 0, item.task_id, item.state]);
      if (!deferred && !(error instanceof Exclude)) throw error;
    }
  } finally {
    try {
      if (locked) await db.query("SELECT RELEASE_LOCK(CONCAT('pulso-clef-', LEFT(DATABASE(), 48)))");
      db.release();
    } catch { db.destroy(); }
  }
}

export function createRecoveryRunner(store, evaluator, refresh) {
  let active = false, after = 0;
  return (state, now) => {
    if (active || +now < after || !idleForRecovery(state, now)) return;
    active = true;
    runRecovery(store, evaluator, refresh).then(result => {
      if (result === 'empty') after = Date.now() + 60000;
    }).catch(error => {
      after = Date.now() + 60000;
      console.error('Recuperación de Clef pendiente', error.code || error.name);
    }).finally(() => { active = false; });
  };
}
