import { detectionStart } from './atom-s3-calendar.js';
import { evaluationHooks } from './evaluation-hooks.js';
import { randomUUID } from 'node:crypto';
import { AppError, databaseError } from './errors.js';
import { startEvaluationBatch, processTask, recoverEvaluationJobs } from './evaluation-service.js';
import { asRegistry } from './model-registry.js';
import { sourceFingerprint } from './evaluation-context.js';
import { activityOnDate, previousDate } from './daily-activity.js';
import { automationHasStarted, countryCanRun, migrateDailyAssignments, recordAutomationAlert, runtimeConfiguration, saveAutomationConfiguration, adoptLegacyAutomationJobs, automationSourceVersion } from './automation-configuration.js';
import { selectAutomationCandidates } from './automation-source.js';

const transient = code => ['AI_UNAVAILABLE', 'AI_TRANSIENT', 'AI_INCOMPLETE', 'AI_RESOURCE_LIMIT', 'INVALID_AI_RESULT', 'DATABASE_TRANSIENT'].includes(code);
const readState = store => store.readAutomationState ? store.readAutomationState() : store.read();
const readSource = (store, ids) => store.readWithConversations ? store.readWithConversations({ fresh: true, conversationIds: ids }) : store.read();
const finished = task => ['completed', 'failed', 'partial', 'deferred'].includes(task.status);
const due = (task, date) => ['pending', 'interrupted'].includes(task.status)
  || task.status === 'retry_wait' && Date.parse(task.nextAttemptAt || 0) <= date.getTime();
function prerequisitesFinished(state, job, task, date) {
  if (job.executionOrder === 'parallel') return true;
  const earlier = job.modelProfiles.slice(0, job.modelProfiles.findIndex(p => p.id === task.profile.id)).map(p => p.id);
  const tasks = state.taskProgress ? state.tasks.concat(state.taskProgress) : state.tasks;
  return !tasks.some(t => t.jobId === job.id && earlier.includes(t.profile.id) && !finished(t)
    && countryCanRun(state.runPolicy ?? state.settings, job.conversationCountries[t.conversationId], date)
    && (job.executionOrder === 'model-first' || t.conversationId === task.conversationId));
}
const runnable = (state, job, task, date) => due(task, date)
  && !(state.jobs.find(j => j.id === job.id) || job).automation?.cancelledAt
  && !['SOURCE_CHANGED', 'RECONFIGURE_MODELS'].includes(task.error?.code)
  && countryCanRun(state.runPolicy ?? state.settings, job.conversationCountries[task.conversationId], date)
  && prerequisitesFinished(state, job, task, date);
export function automationClock(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const p = type => parts.find(part => part.type === type).value;
  return { date: `${p('year')}-${p('month')}-${p('day')}`, time: `${p('hour')}:${p('minute')}` };
}

function updateAutomationProgress(state, job, date = new Date()) {
  const all = state.taskProgress ? state.tasks.concat(state.taskProgress) : state.tasks;
  const tasks = all.filter(t => t.jobId === job.id && t.status !== 'deferred');
  job.completed = tasks.filter(t => t.status === 'completed').length;
  job.partial = tasks.filter(t => t.status === 'partial').length;
  job.failed = tasks.filter(t => ['failed', 'partial'].includes(t.status)).length;
  job.errors = tasks.filter(t => t.error).map(t => ({ conversationId: t.conversationId, profileId: t.profile.id, ...t.error }));
  job.updatedAt = date.toISOString();
  return tasks;
}
export function refreshAutomationJob(state, job, date = new Date()) {
  const tasks = updateAutomationProgress(state, job, date);
  if (job.automation?.cancelledAt) {
    job.status = 'cancelled';
    job.finishedAt = job.automation.cancelledAt;
  } else if (tasks.every(finished)) {
    job.status = job.failed ? (job.completed || job.partial ? 'partial' : 'failed') : 'completed';
    job.finishedAt = date.toISOString();
  } else if (!tasks.some(t => !finished(t) && countryCanRun(state.settings, job.conversationCountries[t.conversationId], date))) job.status = 'paused';
  else job.status = tasks.some(t => runnable(state, job, t, date)) ? 'queued' : 'retry_wait';
}

// Cancellation keeps completed results and audit records, but permanently removes
// unfinished tasks from automatic selection and manual resume of this run.
export function cancelAutomationJob(state, job, { reason, author }, date = new Date()) {
  if (!job?.automation) throw new AppError(404, 'No se encontró la corrida automática.', 'NOT_FOUND');
  if (job.automation.cancelledAt) return job;
  if (job.status === 'running' || state.tasks.some(t => t.jobId === job.id && t.status === 'running')) {
    throw new AppError(409, 'Pausa la automatización y espera a que termine la solicitud en curso.', 'EVALUATION_RUNNING');
  }
  const pending = state.tasks.filter(t => t.jobId === job.id && !['completed', 'deferred'].includes(t.status));
  if (!pending.length) return job;
  const cancelledAt = date.toISOString();
  for (const task of pending) {
    task.previousStatus = task.status;
    task.status = 'deferred';
    task.cancelledAt = cancelledAt;
    task.nextAttemptAt = null;
  }
  Object.assign(job.automation, { cancelledAt, cancellationReason: reason, cancelledBy: author });
  job.cancelled = pending.length;
  job.sourceRecheckIds = [];
  job.sourceRecheckAfter = {};
  const taskIds = new Set(pending.map(t => `task:${t.id}`));
  for (const alert of state.settings.automationRuntime?.alerts || []) {
    if (taskIds.has(alert.id) || alert.id === `job:${job.id}` || alert.id?.startsWith(`revision:${job.id}:`)) alert.resolvedAt = cancelledAt;
  }
  refreshAutomationJob(state, job, date);
  return job;
}

// Each mutation is fenced by the persisted worker token. A stale worker cannot
// publish after another process has recovered its expired heartbeat.
function fencedStore(store, job) {
  return {
    read: () => store.read(),
    ...evaluationHooks(store),
    ...(store.readWithConversations ? { readWithConversations: options => store.readWithConversations(options) } : {}),
    transaction: fn => store.transaction(async state => {
      const current = state.jobs.find(j => j.id === job.id);
      if (current?.status !== 'running' || current.workerToken !== job.workerToken) throw new AppError(409, 'La ejecución fue recuperada por otro trabajador.', 'WORKER_REPLACED');
      const watched = state.taskProgress && state.tasks.map(t => [t.status, t.error]);
      const result = await fn(state);
      // Heartbeats keep the lease fresh. Writing an attempt or its response
      // doesn't change job counters unless a task status or error also changed.
      if (watched && state.tasks.every((t, i) => watched[i][0] === t.status && watched[i][1] === t.error)) return result;
      // Publish counters with each task while retaining this worker's lease.
      if (current.status === 'running') updateAutomationProgress(state, current);
      return result;
    }),
  };
}

export async function startAutomationWorker(store, evaluator, jobId, date = new Date()) {
  store = store.evaluationWorker ? store.evaluationWorker(jobId) : store;
  const claim = store.blockTransaction || (fn => store.transaction(fn));
  const claimed = await claim(state => {
    if (state.jobs.some(j => j.status === 'running')) return null;
    const job = state.jobs.find(j => j.id === jobId);
    if (!job?.automation) return null;
    if (!state.tasks.some(t => t.jobId === jobId && runnable(state, job, t, date))) { refreshAutomationJob(state, job, date); return null; }
    let tasks = state.tasks.filter(t => t.jobId === jobId && due(t, date)
      && !['SOURCE_CHANGED', 'RECONFIGURE_MODELS'].includes(t.error?.code) && countryCanRun(state.settings, job.conversationCountries[t.conversationId], date));
    // Don't let a second phase waiting on a delayed retry starve later blocks.
    // Keep both phases of each eligible conversation in the same claim.
    if (job.executionOrder === 'block-first') {
      const eligible = new Set();
      for (const task of tasks) {
        if (!eligible.has(task.conversationId) && runnable(state, job, task, date)) eligible.add(task.conversationId);
        if (eligible.size >= job.automation.configuration.blockSize) break;
      }
      tasks = tasks.filter(t => eligible.has(t.conversationId));
    }
    if (!tasks.length) { refreshAutomationJob(state, job, date); return null; }
    Object.assign(job, { status: 'running', workerToken: randomUUID(), updatedAt: date.toISOString(), lastServedAt: date.toISOString(), finishedAt: null });
    return { job: structuredClone(job), tasks: structuredClone(tasks) };
  });
  if (!claimed) return null;
  return { job: claimed.job, completion: processAutomationQuantum(store, evaluator, claimed, date) };
}

async function processAutomationQuantum(store, evaluator, { job, tasks }, date) {
  const fenced = fencedStore(store, job);
  const config = job.automation.configuration;
  let heartbeatBusy = false;
  const timer = setInterval(async () => {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    try {
      if (store.heartbeat) await store.heartbeat(job.workerToken, new Date().toISOString());
      else await fenced.transaction(s => { s.jobs.find(j => j.id === job.id).updatedAt = new Date().toISOString(); });
    } catch { /* A replaced worker cannot refresh its lease. */ }
    finally { heartbeatBusy = false; }
  }, 15000);
  timer.unref();
  try {
    const state = await (store.readBlockContext ? store.readBlockContext() : readState(store));
    const registry = asRegistry(evaluator).forState(state).withRuntime(job.runtimeConfiguration);
    const catalog = job.catalogVersions.map(ref => {
      const snapshot = state.catalogVersions.find(v => v.itemId === ref.id && v.version === ref.version)?.snapshot;
      if (!snapshot) throw new AppError(409, 'Falta una versión del checklist.', 'MISSING_CATALOG_VERSION');
      return { ...snapshot, active: ref.active };
    });
    let quantum = tasks;
    if (job.executionOrder === 'model-first') {
      const phase = job.modelProfiles.find(p => tasks.some(t => t.profile.id === p.id));
      quantum = tasks.filter(t => t.profile.id === phase.id);
    }
    const ids = [...new Set(quantum.map(t => t.conversationId))].slice(0, config.blockSize);
    quantum = quantum.filter(t => ids.includes(t.conversationId));
    const run = async task => {
      // The owner is exclusive for the block. Keep only IDs across transactions;
      // reload the corresponding records by primary key, including prior retries.
      const scoped = job.executionOrder === 'block-first' && store.forTask && store.readWithConversations;
      const attemptIds = scoped ? state.attempts.filter(a => a.taskId === task.id).map(a => a.id) : [];
      const phase = name => scoped ? fencedStore(store.forTask(task, name, attemptIds), job) : fenced;
      const attemptStore = phase('attempt');
      if (scoped) attemptStore.onAttemptStarted = id => attemptIds.push(id);
      const publisher = phase('publish');
      const canRun = await phase('claim').transaction(s => {
        const current = s.tasks.find(t => t.id === task.id);
        if (!runnable(s, job, current, date)) return false;
        current.automaticAttempts = (current.automaticAttempts || 0) + 1;
        current.nextAttemptAt = null; current.status = 'running';
        return true;
      });
      if (!canRun) return;
      let error;
      try {
        const source = await readSource(publisher, [task.conversationId]);
        await processTask(publisher, registry, job, task, source.conversations.find(c => c.id === task.conversationId), catalog, attemptStore);
      } catch (caught) {
        if (caught.code === 'WORKER_REPLACED') throw caught;
        const normalized = databaseError(caught);
        error = { code: normalized instanceof AppError ? normalized.code : 'EVALUATION_FAILED', message: normalized instanceof AppError ? normalized.message : 'No se pudo completar la evaluación.',
          ...(normalized.code === 'DATABASE_TRANSIENT' ? { databaseCode: normalized.details?.databaseCode } : {}) };
      }
      await phase('finish').transaction(s => {
        const current = s.tasks.find(t => t.id === task.id);
        if (error && current.status !== 'completed') { current.error = error; current.status = 'failed'; }
        if (current.status !== 'completed' && current.error && transient(current.error.code) && current.automaticAttempts <= config.retries) {
          const delay = config.retryDelaysSeconds[Math.min(current.automaticAttempts - 1, config.retryDelaysSeconds.length - 1)];
          current.status = 'retry_wait'; current.nextAttemptAt = new Date(Math.max(date.getTime(), Date.now()) + delay * 1000).toISOString();
        }
        if (current.error) recordAutomationAlert(s.settings, { id: `task:${task.id}`, type: current.status === 'retry_wait' ? 'model_unavailable' : transient(current.error.code) ? 'retries_exhausted' : 'evaluation_attention',
          message: current.status === 'retry_wait' ? `${task.profile.label}: evaluación pendiente de reintento.` : `${task.profile.label}: ${current.error.message}`,
          country: job.conversationCountries[task.conversationId], modelId: task.profile.id, activityDate: job.automation.activityDate }, date);
        else {
          const alert = s.settings.automationRuntime?.alerts?.find(a => a.id === `task:${task.id}`);
          if (alert) alert.resolvedAt = date.toISOString();
        }
      });
    };
    const pool = async (items, concurrency, handler) => {
      const queue = [...items];
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => { while (queue.length) await handler(queue.shift()); }));
    };
    if (job.executionOrder === 'parallel') {
      await Promise.all(job.modelProfiles.map(p => pool(quantum.filter(t => t.profile.id === p.id), config.concurrency[p.id], run)));
    } else if (job.executionOrder === 'block-first') {
      // One shared inference host. Await persistence and recheck pause/retry
      // eligibility in run() before every task, including the second phase.
      for (const profile of job.modelProfiles) {
        for (const task of quantum) if (task.profile.id === profile.id) await run(task);
      }
    } else if (job.executionOrder === 'model-first') {
      await pool(quantum, config.concurrency[quantum[0].profile.id], run);
    } else {
      // Bound each model even when different conversations overlap.
      await pool(ids, Math.min(...Object.values(config.concurrency)), async id => {
        for (const p of job.modelProfiles) {
          const task = quantum.find(t => t.conversationId === id && t.profile.id === p.id);
          if (task) await run(task);
        }
      });
    }
    const finish = store.blockTransaction ? fencedStore({ transaction: store.blockTransaction }, job) : fenced;
    return await finish.transaction(s => {
      const current = s.jobs.find(j => j.id === job.id);
      refreshAutomationJob(s, current, new Date(Math.max(date.getTime(), Date.now())));
      return current;
    });
  } catch (error) {
    if (error.code !== 'WORKER_REPLACED') await fenced.transaction(s => {
      const current = s.jobs.find(j => j.id === job.id);
      const attention = error instanceof AppError && !transient(error.code);
      for (const task of s.tasks.filter(t => t.jobId === job.id && (attention ? !finished(t) : t.status === 'running'))) {
        task.status = attention ? 'failed' : 'interrupted';
        task.error = { code: attention ? error.code : 'WORKER_INTERRUPTED', message: attention ? error.message : 'El trabajador fue interrumpido.' };
      }
      for (const attempt of s.attempts.filter(a => a.jobId === job.id && a.status === 'running')) {
        attempt.status = 'interrupted'; attempt.finishedAt = date.toISOString();
      }
      refreshAutomationJob(s, current, date);
      recordAutomationAlert(s.settings, { id: `job:${job.id}`, type: 'worker_error', message: 'La ejecución fue interrumpida; se conservaron los resultados guardados.', activityDate: job.automation.activityDate }, date);
    });
    throw error;
  } finally { clearInterval(timer); }
}

async function prepareChangedSelection(store, evaluator, state, date) {
  const transaction = (fn, revisionOf) => store.automationQueueTransaction ? store.automationQueueTransaction(fn, { revisionOf }) : store.transaction(fn);
  let inspected = 0;
  for (const job of state.jobs.filter(j => j.automation && !j.automation.cancelledAt && j.status !== 'running')) {
    const tasks = state.tasks.filter(t => t.jobId === job.id && ['SOURCE_CHANGED', 'RECONFIGURE_MODELS'].includes(t.error?.code) && t.status !== 'deferred');
    for (const id of new Set([...tasks.map(t => t.conversationId), ...(job.sourceRecheckIds || [])])) {
      if (!countryCanRun(state.settings, job.conversationCountries[id], date) || Date.parse(job.sourceRecheckAfter?.[id] || 0) > date.getTime()) continue;
      if (inspected++ >= state.settings.automation.blockSize) return false;
      try {
        const source = await (store.readAutomationBatchSource ? store.readAutomationBatchSource([id]) : readSource(store, [id]));
        const conversation = source.conversations.find(c => c.id === id);
        if (!conversation) throw new AppError(409, 'La conversación seleccionada todavía no está disponible en Atom.', 'SOURCE_UNAVAILABLE');
        const previous = state.tasks.find(t => t.jobId === job.id && t.conversationId === id);
        if (!tasks.some(t => t.conversationId === id && t.error?.code === 'RECONFIGURE_MODELS') && sourceFingerprint(conversation) === previous.context.sourceHash) {
          await transaction(s => {
            const j = s.jobs.find(j => j.id === job.id); j.sourceRecheckIds = (j.sourceRecheckIds || []).filter(value => value !== id);
            const a = s.dailyAssignments.find(a => a.jobId === job.id && a.conversationId === id);
            if (a) a.sourceVersion = automationSourceVersion(conversation);
            for (const task of s.tasks.filter(t => t.jobId === job.id && t.conversationId === id && t.error?.code === 'SOURCE_CHANGED' && t.status !== 'deferred')) {
              task.status = 'pending'; task.error = null; task.round++;
            }
          }, job.id);
          continue;
        }
        await startEvaluationBatch(store, evaluator, { conversationIds: [id], max: 1, pendingOnly: false, includeOpen: job.automation.configuration.includeOpen,
          modelIds: job.modelProfiles.map(p => p.id), executionOrder: job.executionOrder, runtimeConfiguration: job.runtimeConfiguration,
          automation: { ...job.automation, revisionOf: job.id } });
        const updateAlert = settings => {
          const alert = settings.automationRuntime?.alerts?.find(a => a.id === `revision:${job.id}:${id}`);
          if (alert) alert.resolvedAt = date.toISOString();
        };
        if (store.settingsTransaction) await store.settingsTransaction(updateAlert);
        else await transaction(s => updateAlert(s.settings));
        return true;
      } catch (error) {
        await transaction(s => {
          const j = s.jobs.find(j => j.id === job.id);
          (j.sourceRecheckAfter ||= {})[id] = new Date(date.getTime() + state.settings.automation.pollSeconds * 1000).toISOString();
          recordAutomationAlert(s.settings, { id: `revision:${job.id}:${id}`, type: 'revision_attention', country: job.conversationCountries[id], activityDate: job.automation.activityDate,
            message: error instanceof AppError ? error.message : 'No se pudo preparar la revisión. El resto de la cola puede continuar.' }, date);
        });
      }
    }
  }
  return false;
}

export async function runAutomationTick(store, evaluator, date = new Date()) {
  await recoverEvaluationJobs(store);
  let state = await readState(store);
  if (state.settings.automation && state.jobs.some(j => j.dailyActivity && !j.automation && !j.oneOffRun && j.status !== 'running' && state.tasks.some(t => t.jobId === j.id && !['completed', 'deferred'].includes(t.status)))) {
    if (store.automationQueueTransaction) await store.automationQueueTransaction(adoptLegacyAutomationJobs, { includeLegacy: true });
    else await store.transaction(adoptLegacyAutomationJobs);
    state = await readState(store);
  }
  const config = state.settings.automation;
  const detectionVersion = state.settings.version;
  if (!config || !config.enabled || config.paused || state.settings.evaluationMaintenance || !automationHasStarted(state.settings, date)) return null;
  const clock = automationClock(date, config.timezone);
  const activityDate = previousDate(clock.date);
  const runtime = state.settings.automationRuntime || {};
  const detectionTime = detectionStart(clock.date, config.time);
  if (clock.time >= detectionTime && (!runtime.lastDetectionAt || date.getTime() - Date.parse(runtime.lastDetectionAt) >= config.pollSeconds * 1000)) {
    // Claim a detection interval under the same lock used to reserve quota.
    const settingsTransaction = store.settingsTransaction ? fn => store.settingsTransaction(fn) : fn => store.transaction(s => fn(s.settings));
    const claimed = await settingsTransaction(settings => {
      const current = settings.automationRuntime ||= {};
      if (settings.version !== state.settings.version || current.lastDetectionAt && date.getTime() - Date.parse(current.lastDetectionAt) < config.pollSeconds * 1000) return false;
      current.lastDetectionAt = date.toISOString(); return true;
    });
    if (claimed) {
      let source;
      try {
        source = store.readAutomationSource ? await store.readAutomationSource({ date: activityDate, timezone: config.timezone })
          : { ...await readSource(store), loads: [] };
        if (!store.readAutomationSource) source.conversations = source.conversations.filter(c => activityOnDate(c, activityDate, config.timezone) && c.messages?.some(m => m.text));
        const detectionTransaction = store.automationDetectionTransaction ? fn => store.automationDetectionTransaction(fn) : fn => store.transaction(fn);
        await detectionTransaction(s => {
          migrateDailyAssignments(s);
          for (const row of source.conversations) {
            const assignment = s.dailyAssignments.find(a => a.activityDate === activityDate && a.country === row.country && a.conversationId === row.id);
            if (!assignment || assignment.campaignExclusion || assignment.sourceVersion === automationSourceVersion(row)) continue;
            const job = s.jobs.find(j => j.id === assignment.jobId && j.automation);
            if (job && !job.automation.cancelledAt) job.sourceRecheckIds = [...new Set([...(job.sourceRecheckIds || []), row.id])];
          }
          const current = s.settings.automationRuntime;
          current.activityDate = activityDate; current.lastSuccessfulDetectionAt = date.toISOString();
          current.availability = Object.fromEntries(config.countries.map(c => [c.code, source.conversations.filter(row => row.country === c.code && (config.includeOpen || row.completed !== false)).length]));
          current.loads = source.loads || [];
          (current.days ||= {})[activityDate] = { availability: structuredClone(current.availability),
            countries: structuredClone(config.countries), lastSuccessfulDetectionAt: date.toISOString() };
          const newCountries = (source.countries || []).filter(country => !s.settings.automation.countries.some(c => c.code === country.code));
          if (newCountries.length) saveAutomationConfiguration(s, { expectedVersion: s.settings.version,
            automation: { ...s.settings.automation, countries: [...s.settings.automation.countries, ...newCountries.map(c => ({ code: c.code, name: c.name, enabled: false, paused: false, dailyLimit: 100 }))] } },
            { id: 'automation', name: 'Sincronización del catálogo de países' }, source.countries);
          const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
          for (const c of config.countries.filter(c => c.enabled)) {
            const hasLoad = source.loads?.find(l => l.country === c.code);
            const available = current.availability[c.code];
            if (hasLoad || available) {
              const alert = current.alerts?.find(a => a.id === `load:${activityDate}:${c.code}`);
              if (alert) alert.resolvedAt = date.toISOString();
            } else if (minutes(clock.time) - minutes(detectionTime) >= config.missingLoadMinutes) recordAutomationAlert(s.settings, {
              id: `load:${activityDate}:${c.code}`, type: 'missing_load', message: 'Todavía no se detecta carga disponible para este país.', country: c.code, activityDate }, date);
            if (hasLoad && !hasLoad.empty && !available) recordAutomationAlert(s.settings, { id: `empty:${activityDate}:${c.code}`, type: 'no_eligible', message: 'Se detectó carga, sin conversaciones elegibles para la jornada.', country: c.code, activityDate }, date);
            if (available || hasLoad?.empty) { const alert = current.alerts?.find(a => a.id === `empty:${activityDate}:${c.code}`); if (alert) alert.resolvedAt = date.toISOString(); }
          }
          const errorAlert = current.alerts?.find(a => a.id === 'source-unavailable');
          if (errorAlert) errorAlert.resolvedAt = date.toISOString();
        });
        state = await readState(store);
        const candidates = selectAutomationCandidates(source.conversations, state.dailyAssignments || [], config, activityDate);
        if (candidates.length) await startEvaluationBatch(store, evaluator, {
          conversationIds: candidates.map(c => c.id), max: candidates.length, pendingOnly: false, includeOpen: config.includeOpen,
          modelIds: config.modelOrder, executionOrder: config.executionOrder, runtimeConfiguration: runtimeConfiguration(config),
          automation: { activityDate, runDate: clock.date, configurationVersion: detectionVersion, configuration: structuredClone(config) },
        });
      } catch (error) {
        if (!['DAILY_ALREADY_STARTED', 'SCHEDULE_CHANGED'].includes(error.code)) await settingsTransaction(settings => recordAutomationAlert(settings, {
          id: 'source-unavailable', type: 'detection_error', message: error instanceof AppError ? error.message : 'No se pudo consultar la carga. Se volverá a intentar.', activityDate }, date));
      }
    }
  }
  state = await readState(store);
  if (state.jobs.some(j => j.status === 'running')) return null;
  await prepareChangedSelection(store, evaluator, state, date);
  state = await readState(store);
  const candidates = state.jobs.filter(j => j.automation && state.tasks.some(t => t.jobId === j.id && runnable(state, j, t, date)))
    .sort((a, b) => (a.lastServedAt || a.createdAt).localeCompare(b.lastServedAt || b.createdAt));
  if (!candidates.length) {
    store.runIdleClefRecovery?.(state, date);
    return null;
  }
  const execution = await startAutomationWorker(store, evaluator, candidates[0].id, date);
  if (execution) execution.completion.catch(error => console.error('Automatización Pulso:', error.code || error.name));
  return execution;
}

// Reconciliación explícita durante mantenimiento. Conservar la reserva y las
// tareas para auditoría. No separar pares si algún modelo ya comenzó.
export function deferUnstartedCampaigns(state, jobId, excluded, date = new Date()) {
  const job = state.jobs.find(j => j.id === jobId);
  if (!state.settings.evaluationMaintenance || !job?.automation || job.automation.cancelledAt
    || !['queued', 'paused', 'retry_wait'].includes(job.status) || state.jobs.some(j => j.status === 'running'))
    throw new AppError(409, 'La cola debe estar en mantenimiento y sin ejecuciones.', 'EVALUATION_RUNNING');
  const tasks = state.tasks.filter(t => t.jobId === jobId);
  const candidates = new Map(excluded.map(c => [c.id, c]));
  const removed = new Set();
  const timestamp = date.toISOString();
  for (const row of state.dailyAssignments) {
    const c = candidates.get(row.conversationId);
    if (row.jobId !== jobId || row.campaignExclusion || !c || row.country !== c.country
      || job.automation.activityDate !== row.activityDate || c.date !== row.activityDate
      || !c.sourceDocumentHash || row.sourceVersion !== automationSourceVersion(c)
      || !job.conversationIds.includes(c.id) || job.sourceRecheckIds?.includes(c.id)) continue;
    const pair = tasks.filter(t => t.conversationId === c.id);
    if (pair.length !== job.modelProfiles.length || !pair.length
      || !job.modelProfiles.every(p => pair.some(t => t.profile.id === p.id))
      || pair.some(t => t.status !== 'pending' || t.round !== 1 || t.automaticAttempts || t.evaluationId || t.error
        || state.attempts?.some(a => a.taskId === t.id))) continue;
    for (const task of pair) Object.assign(task, { status: 'deferred', deferredReason: 'campaign-only', deferredAt: timestamp });
    row.campaignExclusion = { jobId, sourceVersion: row.sourceVersion, at: timestamp, reason: 'campaign-only' };
    removed.add(c.id);
  }
  if (removed.size) {
    job.originalConversationIds ??= [...job.conversationIds];
    job.deferredConversationIds = [...new Set([...(job.deferredConversationIds || []), ...removed])];
    job.conversationIds = job.conversationIds.filter(id => !removed.has(id));
    job.caseCount = job.conversationIds.length;
    job.total = tasks.filter(t => t.status !== 'deferred').length;
    refreshAutomationJob(state, job, date);
  }
  return removed.size;
}
