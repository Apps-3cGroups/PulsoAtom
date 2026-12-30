import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { databaseConfig, atomDatabaseConfig, config } from '../api/src/config.js';
import { MysqlStore } from '../api/src/store.js';
import { AtomReader } from '../api/src/atom.js';
import { runtimeConfiguration, fingerprint } from '../api/src/automation-configuration.js';
import { registryFromEnv } from '../api/src/model-registry.js';
import { gemmaContractConversation as sample } from '../api/src/gemma-contract-check.js';
import { supportsAiVariable } from '../api/src/evaluator.js';
import { withGatewayBudget } from '../api/src/services/gatewayApiClient.js';
import { idleForRecovery } from '../api/src/clef-recovery.js';
import { deliveryClock } from '../api/src/atom-s3-calendar.js';
import { nextDate } from '../api/src/overview-query.js';
import ecosystem from '../ecosystem.config.js';

const ids = ['clef-local', 'gemma-local'];
const decode = v => typeof v === 'string' ? JSON.parse(v) : v;
const stop = () => { throw new Error('PROBE_STOPPED'); };
const modelResult = r => {
  const item = r.aiResult || r;
  return fingerprint([r.status, r.value, item.status, item.value, r.evidence || [], item.evidence || [], r.productExtraction || null]);
};

// Synthetic transcript only. No production job, assignment, review or result.
export async function compareModels(registry, variables, guard, remaining) {
  const measure = async id => {
    await guard();
    const profile = registry.resolve(id);
    const start = Date.now();
    const result = await withGatewayBudget(remaining, () =>
      profile.evaluator.evaluate(structuredClone(sample), variables, { validationErrors: [] }));
    if (result.failure || result.model !== profile.model || result.validationErrors?.length || result.results.some(r => r.error) ||
        result.results.length !== variables.length) stop();
    const results = new Map(result.results.map(r => [r.variableId, modelResult(r)]));
    if (variables.some(v => !results.has(v.id))) stop();
    return { ms: Date.now() - start, results };
  };
  const baseline = [];
  for (const id of ids) baseline.push(await measure(id));
  const started = Date.now();
  const both = await Promise.allSettled(ids.map(measure));
  const elapsed = Date.now() - started;
  if (both.some(r => r.status !== 'fulfilled')) stop();
  const differences = baseline.map((b,i) =>
    variables.filter(v => b.results.get(v.id) !== both[i].value.results.get(v.id)).length);
  return { state: differences.some(Boolean) ? 'review' : 'compared', variables: variables.length,
    serialMs: baseline.reduce((n,r) => n + r.ms, 0), parallelMs: elapsed,
    models: ids.map((id,i) => ({ id, serialMs: baseline[i].ms, parallelMs: both[i].value.ms, differences: differences[i] })) };
}

const busySql = `SELECT 1 FROM evaluation_jobs WHERE payload->>'$.status' IN ('running','queued','pending','retry_wait')
  OR (payload->>'$.status'='interrupted' AND JSON_TYPE(payload->'$.automation')='OBJECT')
  OR JSON_LENGTH(payload, '$.sourceRecheckIds')>0 LIMIT 1`;
const lock = "CONCAT('pulso-clef-', LEFT(DATABASE(),48))";

// Use the recovery lock only during inference, never app_lock. An active
// recovery finishes undisturbed. Every new HTTP request checks the daily queue.
export async function probeIfIdle({ db, atom, cutoff, now = Date.now, makeRegistry = registryFromEnv }) {
  const query = async (sql, params = []) => (await db.query({sql, values: params, timeout: 10000}))[0];
  if (now() + 480000 > cutoff || (await query(busySql)).length) return null;
  if ((await query('SELECT GET_LOCK(' + lock + ', 0) acquired'))[0].acquired !== 1) return null;
  try {
    const settings = decode((await query("SELECT payload FROM portal_settings WHERE id='settings'"))[0].payload);
    const activity = settings.automationRuntime?.activityDate;
    if (!activity || !settings.automation?.countries?.some(c => c.enabled && !c.paused)) return null;
    const dailyAssignments = (await query("SELECT payload FROM evaluation_daily_assignments WHERE payload->>'$.activityDate'=?", [activity])).map(r=>decode(r.payload));
    const jobs = await query("SELECT id, payload->>'$.automation.cancelledAt' cancelled FROM evaluation_jobs WHERE JSON_TYPE(payload->'$.automation')='OBJECT'");
    for (const job of jobs) job.automation = { cancelledAt: job.cancelled };
    const tasks = await query("SELECT job_key jobId,status_key status FROM evaluation_tasks WHERE status_key IN ('pending','running','interrupted','retry_wait')");
    if (!idleForRecovery({settings, dailyAssignments, jobs, tasks}, new Date(now())) || await atom.ingestionBusy()) return null;
    const variables = (await query('SELECT payload FROM catalog_items ORDER BY sequence_id')).map(r=>decode(r.payload))
      .filter(v=>v.active && !v.retired && supportsAiVariable(v));
    if (!variables.length) stop();
    const end = Math.min(cutoff, now()+480000);
    const remaining = () => {
      const ms = end-now();
      if (ms < 1000) stop();
      return ms;
    };
    let stopped = false;
    const guard = async () => {
      if (stopped) stop();
      remaining();
      if ((await query(busySql)).length || (await query("SELECT 1 FROM portal_settings WHERE id='settings' AND JSON_EXTRACT(payload,'$.automation.enabled')=true AND JSON_EXTRACT(payload,'$.automation.paused')=false AND COALESCE(payload->>'$.evaluationMaintenance','null')='null' AND IS_USED_LOCK("+lock+")=CONNECTION_ID()")).length !== 1) {
        stopped = true;
        stop();
      }
    };
    let requests = 0;
    const registry = makeRegistry({ fetchImpl: async (url, options) => {
      if (++requests > 48) stop();
      await guard();
      remaining();
      return fetch(url, options);
    } }).forState({settings}).withRuntime(runtimeConfiguration(settings.automation));
    if (ids.some(id => registry.resolve(id).provider !== 'gateway')) stop();
    return await compareModels(registry, variables, guard, remaining);
  } finally {
    await query('SELECT RELEASE_LOCK(' + lock + ')');
  }
}

async function main() {
  if (process.argv[2] === '--status' && /^model-probe-[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(process.argv[3])) {
    const log = await readFile('.data/review-runs/' + process.argv[3] + '/worker.log', 'utf8');
    const last = JSON.parse(log.trim().split('\n').at(-1));
    if (!['waiting','compared','review','expired','testing','stopped'].includes(last.state)) stop();
    return last;
  }
  if (process.argv.length !== 3 || process.argv[2] !== '--wait') stop();
  if (config.demo || !databaseConfig() || !atomDatabaseConfig()) stop();
  process.env.ATOM_S3_DAILY_FROM = ecosystem.apps.find(a => a.name === 'pulso-atom-api').env.ATOM_S3_DAILY_FROM;
  const start = deliveryClock();
  const cutoff = Date.parse((start.time < '06:40' ? start.day : nextDate(start.day)) + 'T06:40:00-06:00');
  const store = new MysqlStore(databaseConfig()), atom = new AtomReader(atomDatabaseConfig(), config.timezone);
  try {
    console.log(JSON.stringify({state:'waiting', cutoff:new Date(cutoff)}));
    while (Date.now()+480000 < cutoff) {
      const db = await store.pool.getConnection();
      try {
        await db.query('SET SESSION TRANSACTION READ ONLY');
        const result = await probeIfIdle({db, atom, cutoff});
        if (result) return result;
      } finally { db.destroy(); }
      await delay(30000);
    }
    return {state:'expired'};
  } finally { await Promise.all([store.close(),atom.close()]); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
  .then(result => console.log(JSON.stringify(result)))
  .catch(() => { console.error('PROBE_STOPPED'); process.exitCode = 1; });
