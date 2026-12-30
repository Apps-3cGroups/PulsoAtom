import { readFile, readlink, readdir, appendFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { databaseConfig, atomDatabaseConfig, config } from '../api/src/config.js';
import { MysqlStore } from '../api/src/store.js';
import { AtomReader } from '../api/src/atom.js';
import { runtimeConfiguration } from '../api/src/automation-configuration.js';
import { registryFromEnv } from '../api/src/model-registry.js';
import { supportsAiVariable } from '../api/src/evaluator.js';
import { deliveryClock } from '../api/src/atom-s3-calendar.js';
import { compareModels } from './probe-model-concurrency.mjs';

const decode = v => typeof v === 'string' ? JSON.parse(v) : v;
const stop = code => { throw Object.assign(new Error('probe stopped'), {probeCode:code}); };
const lock = "CONCAT('pulso-clef-',LEFT(DATABASE(),48))";

// Only retire a waiting probe for this same date while holding its recovery
// lock. Never signal a scheduler, model or worker based on a PID file alone.
async function replaceWaiting(log) {
  const last = JSON.parse((await readFile(log,'utf8')).trim().split('\n').at(-1));
  if (last.state !== 'waiting' || Date.parse(last.cutoff) <= Date.now()) stop('NOT_WAITING');
  const matches = async pid => {
    try {
      return await readlink('/proc/'+pid+'/fd/1') === log &&
        await readlink('/proc/'+pid+'/cwd') === process.cwd() &&
        (await readFile('/proc/'+pid+'/cmdline','utf8')) === 'node\0../ops/probe-model-concurrency.mjs\0--wait\0';
    } catch { return false; }
  };
  const workers = [];
  for (const pid of await readdir('/proc')) if (/^\d+$/.test(pid) && await matches(pid)) workers.push(Number(pid));
  if (workers.length > 1) stop('AMBIGUOUS_WORKER');
  if (workers.length) {
    const [pid] = workers;
    if (!await matches(pid)) stop('WORKER_CHANGED');
    process.kill(pid,'SIGTERM');
    await delay(500);
    if (await matches(pid)) stop('WORKER_BUSY');
  }
  await appendFile(log, JSON.stringify({state:'testing'})+'\n');
}

export async function pausedTrial({db, atom, replace, makeRegistry=registryFromEnv, send=fetch, now=Date.now}) {
  const query = async (sql,values=[]) => (await db.query({sql,values,timeout:10000}))[0];
  if ((await query('SELECT GET_LOCK('+lock+',0) acquired'))[0]?.acquired !== 1) stop('RECOVERY_BUSY');
  try {
    const settings = decode((await query("SELECT payload FROM portal_settings WHERE id='settings'"))[0].payload);
    if (settings.automation?.paused !== true || !settings.automation.enabled || settings.evaluationMaintenance ||
        settings.automationHistory?.at(-1)?.authorId !== 'pulso-ops-model-probe') stop('PAUSE_REQUIRED');
    const until = now()+480000;
    let aborted, active=0, peak=0, calls=0, slowest=0;
    const remaining = () => {
      if (aborted) stop(aborted);
      const ms=until-now();
      if (ms < 1000) stop('TIME_LIMIT');
      return Math.min(ms,45000);
    };
    const guard = async () => {
      remaining();
      const rows = await query(`SELECT 1 FROM portal_settings WHERE id='settings' AND payload->>'$.version'=?
        AND JSON_EXTRACT(payload,'$.automation.paused')=true AND COALESCE(payload->>'$.evaluationMaintenance','null')='null'
        AND IS_USED_LOCK(${lock})=CONNECTION_ID()
        AND NOT EXISTS (SELECT 1 FROM evaluation_jobs WHERE payload->>'$.status' IN ('running','queued','pending','retry_wait'))
        AND NOT EXISTS (SELECT 1 FROM evaluation_tasks WHERE status_key='running')`,[String(settings.version)]);
      if (rows.length!==1) stop('QUEUE_CHANGED');
    };
    await guard();
    if ((await query("SELECT 1 FROM evaluation_attempts WHERE payload->>'$.status'='running' LIMIT 1")).length ||
        await atom.ingestionBusy()) stop('BUSY');
    const variables = (await query('SELECT payload FROM catalog_items ORDER BY sequence_id')).map(r=>decode(r.payload))
      .filter(v=>v.active && !v.retired && supportsAiVariable(v));
    if (!variables.length || variables.length>48) stop('CHECKLIST_SIZE');
    const registry=makeRegistry({fetchImpl:async (url,options)=>{
      try {
        await guard();
        const request=JSON.parse(options.body);
        if (request.method==='POST' && (request.path!=='/v1/chat/completions' || ++calls>4*Math.ceil(variables.length/8))) stop('REQUEST_LIMIT');
        if(active>=2) stop('CONCURRENCY_LIMIT');
        const started=now();
        remaining();
        peak=Math.max(peak,++active);
        try {
          const response=await send(url,options);
          if (!response.ok) stop('GATEWAY_HTTP');
          const envelope=await response.clone().json();
          if(!envelope.ok || envelope.upstream_status_code!==200) stop('UPSTREAM_ERROR');
          slowest=Math.max(slowest,now()-started);
          if(slowest>40000) stop('HIGH_LATENCY');
          return response;
        } finally { active--; }
      } catch(e) { aborted ||= e.probeCode || 'GATEWAY_UNAVAILABLE'; throw e; }
    }}).forState({settings}).withRuntime(runtimeConfiguration(settings.automation));
    for(const id of ['clef-local','gemma-local']) {
      const p=registry.resolve(id);
      if(p.provider!=='gateway'||p.demo||!(/^(clef-flash|gemma-.+)$/.test(p.model))||p.evaluator.protocol==='systemone') stop('UNEXPECTED_MODEL');
    }
    await guard();
    await replace();
    try {
      const result=await compareModels(registry,variables,guard,remaining);
      await guard();
      if (peak!==2 || calls!==4*Math.ceil(variables.length/8)) stop('INCOMPLETE_TRIAL');
      return {...result,calls,peak,slowestMs:slowest};
    } catch(e) {
      return {state:'stopped',reason:aborted || e.probeCode || 'INVALID_RESULT',calls,peak,slowestMs:slowest};
    }
  } finally { await query('SELECT RELEASE_LOCK('+lock+')'); }
}

async function main() {
  const request=process.argv[2], clock=deliveryClock();
  if(config.demo || !databaseConfig() || !atomDatabaseConfig() || request!=='model-probe-'+clock.day ||
    clock.time<'07:30' || clock.time>'23:40') stop('OUTSIDE_WINDOW');
  const log=process.cwd()+'/.data/review-runs/'+request+'/worker.log';
  const store=new MysqlStore(databaseConfig()), atom=new AtomReader(atomDatabaseConfig(),config.timezone);
  try {
    const db=await store.pool.getConnection();
    try {
      await db.query('SET SESSION TRANSACTION READ ONLY');
      const result=await pausedTrial({db,atom,replace:async()=>{
        await writeFile(log+'.paused','started',{flag:'wx',mode:0o600});
        await replaceWaiting(log);
      }});
      await appendFile(log,JSON.stringify(result)+'\n');
      return result;
    } finally { db.destroy(); }
  } finally { await Promise.all([store.close(),atom.close()]); }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) main()
  .then(result=>{ console.log(JSON.stringify(result)); if(result.state==='stopped') process.exitCode=1; })
  .catch(e=>{console.error('PROBE_STOPPED',e.probeCode||'PREFLIGHT_FAILED');process.exitCode=1;});
