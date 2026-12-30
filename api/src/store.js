import { evaluationHooks } from './evaluation-hooks.js';
import { ProductConfusionVerificationStore } from './product-confusion-verification-store.js';
import { isProductConfusionIndicator } from './product-confusion-policy.js';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { createState } from './data/seed.js';
import { missingDatabase, databaseError } from './errors.js';
import { copySourceFingerprint, ensureEvaluationState } from './evaluation-context.js';
import { migrateCatalogV5 } from './catalog-v5.js';
import { enableNavigationSummaryCache } from './navigation-cache.js';
import { navigationSummaryProjection, decodeNavigationSummary } from './navigation-projection.js';
import { requireReviewSelection, applyReviewSelection } from './review-selection.js';
import { AdvisorMappingStore } from './advisor-mapping-store.js';
import { FapShortagePilotStore } from './fap-shortage-pilot-store.js';
import { discoverFapPilot } from './fap-shortage-pilot.js';
import { isFapIndicator } from './fap-indicators.js';
import { isPriceIndicator } from './price-policy.js';
import { PriceVerificationStore } from './price-verification-store.js';
import { isSubstitutionIndicator } from './substitution-policy.js';
import { SubstitutionVerificationStore } from './substitution-verification-store.js';
import { localMidnight, nextDate } from './overview-query.js';
import { OneLakeFlagQueryStore } from './onelake-flag-queries.js';

export class DemoStore {
  constructor(filename) { this.filename = filename; this.queue = Promise.resolve(); }
  async init() {
    try {
      this.state = JSON.parse(await readFile(this.filename, 'utf8'));
      if (this.state.schemaVersion !== 1 || !this.state.metadata?.demo) throw new Error('Archivo de demostración incompatible. Consérvalo antes de crear otro.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.state = createState(true); await this.persist(this.state);
    }
    ensureEvaluationState(this.state);
    if (migrateCatalogV5(this.state)) await this.persist(this.state);
    return this;
  }
  async persist(state) {
    await mkdir(path.dirname(this.filename), { recursive: true, mode: 0o700 });
    const temp = `${this.filename}.tmp`;
    await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
    await rename(temp, this.filename);
  }
  async read() { await this.queue; return structuredClone(this.state); }
  async readSettings() { await this.queue; return structuredClone(this.state.settings || {}); }
  async settingsTransaction(fn) { return this.transaction(state => fn(state.settings ||= {})); }
  async transaction(fn) {
    const run = this.queue.then(async () => {
      const draft = structuredClone(this.state);
      const result = await fn(draft);
      await this.persist(draft);
      this.state = draft;
      return structuredClone(result);
    });
    this.queue = run.catch(() => {});
    return run;
  }
  async close() { await this.queue; }
}

export class UnconfiguredStore {
  async readSettings() { return {}; }
  async read() { throw missingDatabase(); }
  async transaction() { throw missingDatabase(); }
  async close() {}
}

const tables = {
  catalog: 'catalog_items', catalogVersions: 'catalog_versions', catalogAudit: 'catalog_audit',
  users: 'users', sessions: 'sessions', evaluations: 'evaluations',
  reviews: 'review_events', jobs: 'evaluation_jobs',
  operationalRefs: 'operational_refs', comparisons: 'comparison_samples', tasks: 'evaluation_tasks',
  attempts: 'evaluation_attempts', verdicts: 'human_verdicts', exposures: 'evaluation_exposures', validations: 'validation_sessions',
  modelPolicies: 'model_policies', dailyAssignments: 'evaluation_daily_assignments',
};
const decode = value => typeof value === 'string' ? JSON.parse(value) : value;
const MAX_BATCH_ROWS = 100;
const MAX_BATCH_BYTES = 256 * 1024;
function* rowBatches(rows) {
  let batch = [], bytes = 0;
  for (const row of rows) {
    const size = row.reduce((total, value) => total + Buffer.byteLength(String(value ?? ''), 'utf8') + 16, 0);
    if (batch.length && (batch.length >= MAX_BATCH_ROWS || bytes + size > MAX_BATCH_BYTES)) {
      yield batch; batch = []; bytes = 0;
    }
    batch.push(row); bytes += size;
  }
  if (batch.length) yield batch;
}
async function insertRows(connection, statement, rows, suffix = '') {
  for (const batch of rowBatches(rows)) {
    const placeholders = batch.map(row => `(${row.map(() => '?').join(', ')})`).join(', ');
    await connection.execute(`${statement} VALUES ${placeholders}${suffix}`, batch.flat());
  }
}
async function persistEvaluationIndex(connection, evaluation) {
  const versions = new Map(evaluation.catalogVersions.map(ref => [ref.id, ref.version]));
  // Preserve the former sequential upsert semantics if a legacy payload happens
  // to repeat an ID: the last result and its evidence are the persisted ones.
  const results = [...new Map(evaluation.results.map(result => [result.variableId, result])).values()];
  await insertRows(connection,
    'INSERT INTO evaluation_results (evaluation_id, variable_id, catalog_version, status, value_json, reason)',
    results.map(result => [evaluation.id, result.variableId, versions.get(result.variableId), result.status,
      result.value === undefined ? null : JSON.stringify(result.value), result.reason ?? null]),
    ' ON DUPLICATE KEY UPDATE catalog_version = VALUES(catalog_version), status = VALUES(status), value_json = VALUES(value_json), reason = VALUES(reason)');
  // Only replace evidence for variables in this payload. Historical variables
  // omitted from an update and every other evaluation remain untouched.
  for (const batch of rowBatches(results.map(result => [result.variableId]))) {
    await connection.execute(`DELETE FROM evaluation_evidence WHERE evaluation_id = ? AND variable_id IN (${batch.map(() => '?').join(', ')})`, [evaluation.id, ...batch.flat()]);
  }
  await insertRows(connection,
    'INSERT INTO evaluation_evidence (evaluation_id, variable_id, source_message_id, quote)',
    results.flatMap(result => (result.evidence || []).map(evidence => [evaluation.id, result.variableId, evidence.messageId, evidence.quote])));
}
function emptyState() {
  const state = createState(false);
  for (const key of Object.keys(tables)) state[key] = [];
  // This is only a read scaffold. A fresh seed's marker must not claim that
  // a persisted legacy database has already received the catalog migration.
  delete state.metadata.catalogRevision;
  return state;
}
export class MysqlStore {
  constructor(options) {
    this.pool = mysql.createPool(options);
    this.advisorMappings = new AdvisorMappingStore(this.pool);
    this.fapShortagePilot = new FapShortagePilotStore(this.pool);
    this.priceVerifications = new PriceVerificationStore(this.pool);
    this.productConfusionVerifications = new ProductConfusionVerificationStore(this.pool);
    this.substitutionVerifications = new SubstitutionVerificationStore(this.pool);
    this.oneLakeQueries = new OneLakeFlagQueryStore(this.pool);
  }
  async readSettings() {
    const [rows] = await this.pool.execute("SELECT payload FROM portal_settings WHERE id = 'settings'");
    return rows[0] ? decode(rows[0].payload) : {};
  }
  // Reuse the same global lock as evaluation workers, but do not load or write
  // their tables. Fresh settings are merged inside the locked transaction.
  async settingsTransaction(fn) { return this.transaction(state => fn(state.settings ||= {}), []); }
  async catalogTransaction(fn) { return this.transaction(fn, ['catalog', 'catalogVersions', 'catalogAudit']); }
  async readCatalog(itemId) {
    return this.readSnapshot(async connection => {
      const state = await this.load(connection, ['catalog']);
      if (itemId !== undefined) {
        const [rows] = await connection.execute(`SELECT payload FROM catalog_versions
          WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.itemId')) = ? ORDER BY sequence_id`, [itemId]);
        state.catalogVersions = rows.map(row => decode(row.payload));
      }
      return state;
    });
  }
  async hasReadIndex(table, name) {
    this.readIndexes ||= new Map();
    const cached = this.readIndexes.get(name);
    if (cached && Date.now() - cached.at < (cached.present ? 60000 : 5000)) return cached.present;
    const [rows] = await this.pool.execute(`SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=? LIMIT 1`, [table, name]);
    const present = rows.length > 0;
    this.readIndexes.set(name, { present, at: Date.now() });
    return present;
  }
  async readEvaluationMonitor() {
    const indexed = await this.hasReadIndex('evaluation_tasks', 'ix_tasks_monitor');
    return this.readSnapshot(async connection => {
      const state = await this.load(connection, ['catalog', 'jobs', 'modelPolicies']);
      if (indexed) {
        const [rows] = await connection.query('SELECT job_key AS jobId, status_key AS status, profile_key AS profileId FROM evaluation_tasks');
        state.tasks = rows.map(({ profileId, ...row }) => ({ ...row, profile: { id: profileId } }));
        return state;
      }
      const [rows] = await connection.query(`SELECT JSON_OBJECT(
        'jobId', JSON_EXTRACT(payload, '$.jobId'), 'status', JSON_EXTRACT(payload, '$.status'),
        'profile', JSON_OBJECT('id', JSON_EXTRACT(payload, '$.profile.id'))) AS payload
        FROM evaluation_tasks ORDER BY sequence_id`);
      state.tasks = rows.map(row => decode(row.payload));
      return state;
    });
  }
  async readModelDirectory() {
    const indexed = await this.hasReadIndex('evaluations', 'ix_evaluations_profile_directory');
    return this.readSnapshot(async connection => {
      const state = await this.load(connection, ['modelPolicies']);
      const fields = ['profileId', 'profileLabel', 'model', 'provider', 'demo'];
      const [rows] = await connection.query(`SELECT JSON_OBJECT(
        ${fields.map(field => `'${field}', JSON_EXTRACT(payload, '$.${field}')`).join(', ')},
        'modelConfiguration', JSON_OBJECT('configurationHash', JSON_EXTRACT(payload, '$.modelConfiguration.configurationHash')))
        AS payload FROM evaluations ${indexed ? `WHERE sequence_id IN (
          SELECT first_sequence FROM (SELECT MIN(sequence_id) AS first_sequence
            FROM evaluations GROUP BY profile_directory_key) AS directory)` : ''} ORDER BY sequence_id`);
      state.evaluations = rows.map(row => decode(row.payload));
      return state;
    });
  }
  async readEvaluationAttempts(jobId) {
    return this.readSnapshot(async connection => {
      const state = emptyState();
      for (const key of ['tasks', 'attempts']) {
        const projection = key === 'tasks' ? "JSON_REMOVE(payload, '$.codeResults', '$.profileStates')" : 'payload';
        const [rows] = await connection.execute(`SELECT ${projection} AS payload FROM ${tables[key]}
          WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.jobId')) = ? ORDER BY sequence_id`, [jobId]);
        state[key] = rows.map(row => decode(row.payload));
      }
      return state;
    });
  }
  async readJobConversationIds(jobIds) {
    const ids = new Set();
    for (let offset = 0; offset < jobIds.length; offset += 300) {
      const batch = jobIds.slice(offset, offset + 300);
      const [rows] = await this.pool.execute(`SELECT DISTINCT conversation_key AS id FROM evaluation_tasks
        WHERE job_key IN (${batch.map(() => '?').join(',')})`, batch);
      for (const row of rows) if (row.id) ids.add(row.id);
    }
    return [...ids];
  }
  async readEvaluationConfiguration() {
    return this.readSnapshot(connection => this.load(connection, ['catalog']));
  }
  async loadAutomationAdministration(connection, monitor = false) {
    const state = await this.load(connection, monitor ? [] : ['catalog']);
    // Configuration changes only reconcile automatic/legacy daily jobs. Never
    // transfer historical answers, attempts, evidence or task prompt snapshots.
    const [jobs] = await connection.query(`SELECT payload FROM evaluation_jobs
      WHERE JSON_TYPE(JSON_EXTRACT(payload, '$.automation')) = 'OBJECT'
        OR JSON_TYPE(JSON_EXTRACT(payload, '$.dailyActivity')) = 'OBJECT'
      ORDER BY sequence_id`);
    state.jobs = jobs.map(row => decode(row.payload));
    const [assignments] = await connection.query('SELECT payload FROM evaluation_daily_assignments ORDER BY sequence_id');
    state.dailyAssignments = assignments.map(row => decode(row.payload));
    const ids = [...new Set([
      ...state.jobs.filter(job => monitor || job.automation && job.status !== 'running').map(job => job.id),
      ...(monitor ? state.dailyAssignments.map(row => row.jobId) : []),
    ])];
    const fields = ['id', 'jobId', 'conversationId', 'status', 'nextAttemptAt', 'error'];
    const projection = fields.map(field => `'${field}', JSON_EXTRACT(payload, '$.${field}')`).join(', ');
    for (let offset = 0; offset < ids.length; offset += 300) {
      const batch = ids.slice(offset, offset + 300);
      const [tasks] = await connection.query(`SELECT JSON_OBJECT(${projection},
        'profile', JSON_OBJECT('id', JSON_EXTRACT(payload, '$.profile.id'))) AS payload
        FROM evaluation_tasks WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.jobId')) IN (${batch.map(() => '?').join(',')})
        ORDER BY sequence_id`, batch);
      state.tasks.push(...tasks.map(row => decode(row.payload)));
    }
    return state;
  }
  async evaluationConfigurationTransaction(fn) {
    return this.transaction(async state => {
      const tasks = JSON.stringify(state.tasks);
      const result = await fn(state);
      if (JSON.stringify(state.tasks) !== tasks) throw new Error('Configuration cannot modify projected evaluation tasks.');
      return result;
    }, ['jobs', 'dailyAssignments'], connection => this.loadAutomationAdministration(connection));
  }
  async readAutomationMonitorState() {
    return this.readSnapshot(connection => this.loadAutomationAdministration(connection, true));
  }
  async readAuthentication(sessionId) {
    const [sessions] = await this.pool.execute('SELECT payload FROM sessions WHERE id = ?', [sessionId]);
    const session = sessions[0] && decode(sessions[0].payload);
    if (!session) return { sessions: [], users: [] };
    const [users] = await this.pool.execute('SELECT payload FROM users WHERE id = ?', [session.userId]);
    return { sessions: [session], users: users.map(row => decode(row.payload)) };
  }
  async readUserByEmail(email) {
    const [rows] = await this.pool.execute('SELECT payload FROM users WHERE email = ?', [email.toLowerCase()]);
    return rows[0] && decode(rows[0].payload);
  }
  async readUsers() {
    const [rows] = await this.pool.execute('SELECT payload FROM users ORDER BY sequence_id');
    return rows.map(row => decode(row.payload));
  }
  async authenticationTransaction(fn) { return this.transaction(fn, ['users', 'sessions']); }
  async loadAutomationQueue(connection) {
    const state = await this.load(connection, ['jobs', 'dailyAssignments', 'catalog', 'catalogVersions', 'modelPolicies']);
    // Scheduling needs identity, dependencies and retry state, never model answers.
    const fields = ['id', 'jobId', 'conversationId', 'status', 'nextAttemptAt', 'error', 'round'];
    const projection = fields.map(field => `'${field}', JSON_EXTRACT(payload, '$.${field}')`).join(', ');
    const [rows] = await connection.query(`SELECT JSON_OBJECT(${projection},
      'profile', JSON_OBJECT('id', JSON_EXTRACT(payload, '$.profile.id')),
      'context', JSON_OBJECT('sourceHash', JSON_EXTRACT(payload, '$.context.sourceHash'))) AS payload
      FROM evaluation_tasks ORDER BY sequence_id`);
    state.tasks = rows.map(row => decode(row.payload));
    return state;
  }
  async automationDetectionTransaction(fn) {
    return this.transaction(fn, ['jobs', 'dailyAssignments']);
  }
  async automationQueueTransaction(fn, { revisionOf, includeLegacy = false } = {}) {
    const queues = ['jobs', 'dailyAssignments'];
    return this.transaction(fn, [...queues, 'tasks', 'attempts'], async connection => {
      const state = await this.load(connection, queues);
      const runningIds = state.jobs.filter(job => job.status === 'running').map(job => job.id);
      const taskJobs = new Set(runningIds);
      if (revisionOf) taskJobs.add(revisionOf);
      if (includeLegacy) for (const job of state.jobs) {
        if (job.dailyActivity && !job.automation && !job.oneOffRun && job.status !== 'running') taskJobs.add(job.id);
      }
      // Reservation needs the queue and quotas. Only recovery and revisions
      // access existing tasks; only recovery can update in-flight attempts.
      for (const [key, ids] of [['tasks', [...taskJobs]], ['attempts', runningIds]]) {
        for (const batch of rowBatches(ids.map(id => [id]))) {
          const [rows] = await connection.execute(`SELECT payload FROM ${tables[key]}
            WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.jobId')) IN (${batch.map(() => '?').join(',')})
            ${key === 'attempts' ? "AND JSON_UNQUOTE(JSON_EXTRACT(payload, '$.status')) = 'running'" : ''}
            ORDER BY sequence_id`, batch.flat());
          state[key].push(...rows.map(row => decode(row.payload)));
        }
      }
      return state;
    });
  }
  async loadEvaluationWorker(connection, jobId, recovery) {
    const state = await this.load(connection, ['jobs', 'catalog', 'catalogVersions', 'modelPolicies']);
    // Repair only needs the selected pair and the other tasks' counters.
    // Preserve the complete job and all newer jobs for supersession checks.
    if (recovery) {
      const [tasks] = await connection.execute(`SELECT IF(conversation_key = ?, payload, ${navigationSummaryProjection('tasks')}) AS payload
        FROM evaluation_tasks WHERE job_key = ? ORDER BY sequence_id`, [recovery.cid, jobId]);
      state.tasks = tasks.map(r => decode(r.payload));
      const [results] = await connection.execute('SELECT payload FROM evaluations WHERE conversation_key = ? ORDER BY sequence_id', [recovery.cid]);
      state.evaluations = results.map(r => decode(r.payload));
      const ids = state.evaluations.find(e => e.id === recovery.oldId)?.attemptIds || [];
      if (ids.length) {
        const [attempts] = await connection.query('SELECT payload FROM evaluation_attempts WHERE id IN (?) ORDER BY sequence_id', [ids]);
        state.attempts = attempts.map(r => decode(r.payload));
      }
    } else {
      for (const key of ['tasks', 'attempts', 'evaluations']) {
        const [rows] = await connection.execute(`SELECT payload FROM ${tables[key]}
          WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.jobId')) = ? ORDER BY sequence_id`, [jobId]);
        state[key] = rows.map(row => decode(row.payload));
      }
    }
    const ids = recovery ? [recovery.cid] : state.jobs.find(job => job.id === jobId)?.conversationIds || [];
    for (const batch of rowBatches(ids.map(id => [id]))) {
      const [refs] = await connection.execute(`SELECT payload FROM operational_refs WHERE id IN (${batch.map(() => '?').join(',')})`, batch.flat());
      state.operationalRefs.push(...refs.map(row => decode(row.payload)));
    }
    const anchors = [...new Set(state.operationalRefs.map(ref => ref.evaluationId))].filter(id => !state.evaluations.some(e => e.id === id));
    for (const batch of rowBatches(anchors.map(id => [id]))) {
      const [rows] = await connection.execute(`SELECT payload FROM evaluations WHERE id IN (${batch.map(() => '?').join(',')})`, batch.flat());
      state.evaluations.push(...rows.map(row => decode(row.payload)));
    }
    return state;
  }
  // Only the active pair may be modified. The rest of the job contributes
  // counters and prerequisites, never partial payloads in a writable collection.
  async loadAutomationTask(connection, jobId, task, phase, attemptIds) {
    const { id, conversationId } = task;
    const publish = phase === 'publish';
    // Only the final alert transaction can edit settings. Keep the read-only
    // policy separate so a projection can never replace portal_settings.
    const state = emptyState();
    if (phase === 'claim') {
      const [rows] = await connection.execute(`SELECT JSON_OBJECT('automation', payload->'$.automation',
        'evaluationMaintenance', payload->'$.evaluationMaintenance') AS policy FROM portal_settings WHERE id = 'settings'`);
      state.runPolicy = rows.length ? decode(rows[0].policy) : {};
    }
    const read = async (key, sql, params) => {
      const [rows] = await connection.execute(sql, params);
      state[key] = rows.map(row => decode(row.payload));
    };
    await read('jobs', 'SELECT payload FROM evaluation_jobs WHERE id = ?', [jobId]);
    const [tasks] = await connection.execute(`SELECT conversation_key AS cid,
      IF(conversation_key = ?, payload, JSON_OBJECT('jobId', job_key, 'conversationId', conversation_key,
        'status', status_key, 'profile', JSON_OBJECT('id', profile_key), 'error', JSON_EXTRACT(payload, '$.error'))) AS payload
      FROM evaluation_tasks WHERE job_key = ? ORDER BY sequence_id`, [conversationId, jobId]);
    state.taskProgress = [];
    for (const row of tasks) (row.cid === conversationId ? state.tasks : state.taskProgress).push(decode(row.payload));
    if (phase === 'finish') {
      // Settings include the complete prompt history. Fetch them only to
      // add an error or resolve this task's alert, under the same app lock.
      const current = state.tasks.find(t => t.id === id);
      const [rows] = await connection.execute(`SELECT payload FROM portal_settings WHERE id = 'settings'
        AND (? = 1 OR JSON_CONTAINS(payload, JSON_OBJECT('id', ?), '$.automationRuntime.alerts'))`,
        [Number(current?.status !== 'completed' || !!current?.error), 'task:' + id]);
      if (rows.length) state.settings = decode(rows[0].payload);
      else if (current?.status !== 'completed' || current?.error) throw new Error('Missing automation settings');
    }
    if (attemptIds.length && (phase === 'attempt' || publish)) {
      await read('attempts', `SELECT payload FROM evaluation_attempts WHERE id IN (${attemptIds.map(() => '?').join(',')}) ORDER BY sequence_id`, attemptIds);
      if (state.attempts.length !== attemptIds.length || state.attempts.some(a => a.taskId !== id || a.jobId !== jobId)) {
        throw new Error('Unexpected evaluation attempt history');
      }
    }
    if (publish && state.jobs.length) {
      await read('catalog', 'SELECT payload FROM catalog_items ORDER BY sequence_id', []);
      await read('catalogVersions', 'SELECT payload FROM catalog_versions ORDER BY sequence_id', []);
      // Keep the supersession guard even when a newer job has not published yet.
      const [newer] = await connection.execute(`SELECT payload FROM evaluation_jobs
        WHERE payload->>'$.purpose' = 'operational' AND payload->>'$.createdAt' > ?
        AND JSON_CONTAINS(payload, JSON_QUOTE(?), '$.conversationIds')`, [state.jobs[0].createdAt, conversationId]);
      state.jobs.push(...newer.map(row => decode(row.payload)));
      await read('evaluations', 'SELECT payload FROM evaluations WHERE conversation_key = ? ORDER BY sequence_id', [conversationId]);
      await read('operationalRefs', 'SELECT payload FROM operational_refs WHERE id = ?', [conversationId]);
    }
    return state;
  }
  evaluationWorker(jobId, recovery) {
    const load = connection => this.loadEvaluationWorker(connection, jobId, recovery);
    return {
      ...(!recovery && {
        // Claim and close update only the job. Never hydrate historical model
        // answers here. Error recovery still uses the full worker transaction.
        blockTransaction: fn => this.transaction(fn, ['jobs'], async connection => {
          const state = await this.load(connection, []);
          const [jobs] = await connection.execute(`SELECT payload FROM evaluation_jobs
            WHERE id = ? OR payload->>'$.status' = 'running'`, [jobId]);
          state.jobs = jobs.map(row => decode(row.payload));
          const [tasks] = await connection.execute('SELECT payload FROM evaluation_tasks WHERE job_key = ? ORDER BY sequence_id', [jobId]);
          state.tasks = tasks.map(row => decode(row.payload));
          return state;
        }),
        readBlockContext: () => this.readSnapshot(async connection => {
          const state = await this.load(connection, ['catalogVersions', 'modelPolicies']);
          // One lookup outside the write lock per block. No DDL or new index
          // needed. All later reads use the primary key, even on retries.
          const [rows] = await connection.execute(`SELECT id, payload->>'$.taskId' AS taskId
            FROM evaluation_attempts WHERE payload->>'$.jobId' = ? ORDER BY sequence_id`, [jobId]);
          state.attempts = rows;
          return state;
        }),
        heartbeat: (token, at) => this.transaction(state => {
          const job = state.jobs[0];
          if (job?.status === 'running' && job.workerToken === token && (!job.updatedAt || job.updatedAt < at)) job.updatedAt = at;
        }, ['jobs'], async connection => {
          const [rows] = await connection.execute('SELECT payload FROM evaluation_jobs WHERE id = ?', [jobId]);
          return { jobs: rows.map(row => decode(row.payload)) };
        }),
        forTask: (task, phase, attemptIds) => ({
          transaction: async fn => {
            const keys = ['jobs', 'tasks', 'attempts'];
            if (phase === 'publish') keys.push('evaluations', 'operationalRefs');
            return this.transaction(fn, keys, connection => this.loadAutomationTask(connection, jobId, task, phase, attemptIds));
          },
        }),
      }),
      read: () => this.readSnapshot(load),
      transaction: fn => this.transaction(fn, ['jobs', 'tasks', 'attempts', 'evaluations', 'operationalRefs'], load),
    };
  }
  async readAutomationState() {
    return this.readSnapshot(connection => this.loadAutomationQueue(connection));
  }
  async readSchedulerState({ summaryOnly = false } = {}) {
    const [jobs, settings, policies] = await Promise.all([
      this.pool.query(`SELECT ${summaryOnly ? navigationSummaryProjection('jobs') : 'payload'} AS payload FROM evaluation_jobs ORDER BY sequence_id`),
      this.pool.query('SELECT id, payload FROM portal_settings'),
      this.pool.query('SELECT payload FROM model_policies ORDER BY sequence_id'),
    ]);
    return { jobs: jobs[0].map(row => decode(row.payload)), modelPolicies: policies[0].map(row => decode(row.payload)), ...Object.fromEntries(settings[0].map(row => [row.id, decode(row.payload)])) };
  }
  async readNavigation(conversationIds = [], { summaryOnly = false, dashboardOnly = false } = {}) {
    const compact = summaryOnly || dashboardOnly;
    // During an online rollout an index may still be waiting for a source transaction.
    // The JSON predicate is equivalent and keeps navigation available until it exists.
    if (!this.navigationColumns || Date.now() - this.navigationColumnsAt > 60000) {
      const [columns] = await this.pool.query("SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('evaluations','evaluation_tasks') AND COLUMN_NAME='conversation_key'");
      this.navigationColumns = new Set(columns.map(row => row.TABLE_NAME)); this.navigationColumnsAt = Date.now();
    }
    const connection = await this.pool.getConnection();
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction();
      const state = emptyState();
      const read = async (key, column, ids) => {
        if (!ids) {
          const [rows] = await connection.query(`SELECT payload FROM ${tables[key]} ORDER BY sequence_id`);
          state[key] = rows.map(row => decode(row.payload)); return;
        }
        for (let offset = 0; offset < ids.length; offset += 10000) {
          const batch = ids.slice(offset, offset + 10000);
          const predicate = column === 'conversation_key' && !this.navigationColumns.has(tables[key]) ? "JSON_UNQUOTE(JSON_EXTRACT(payload, '$.conversationId'))" : column;
          const projection = compact ? navigationSummaryProjection(key, { preserveAiResult: dashboardOnly })
            : key === 'tasks' ? "JSON_REMOVE(payload, '$.codeResults')" : 'payload';
          const cacheable = ['evaluations', 'tasks', 'comparisons', 'jobs'].includes(key);
          const fields = cacheable ? 'id, sequence_id, SHA2(CAST(payload AS CHAR), 256) AS revision' : 'sequence_id, payload';
          const [rows] = await connection.query(`SELECT ${fields} FROM ${tables[key]} WHERE ${predicate} IN (${batch.map(() => '?').join(',')}) ORDER BY sequence_id`, batch);
          if (cacheable) {
            this.navigationCache ||= new Map(); this.navigationCacheBytes ||= 0;
            // A summary cache entry must never satisfy a later full detail read.
            const cacheKey = row => `${dashboardOnly ? 'dashboard' : summaryOnly ? 'summary' : 'full'}:${key}:${row.id}:${row.revision}`;
            const values = new Map(rows.flatMap(row => this.navigationCache.has(cacheKey(row)) ? [[row.id, this.navigationCache.get(cacheKey(row)).value]] : []));
            const missing = rows.filter(row => !values.has(row.id));
            if (missing.length) {
              // Same repeatable-read snapshot as the revision query, including updates
              // to existing task/evaluation IDs. Never trust age or sequence alone.
              const revisions = new Map(missing.map(row => [row.id, row]));
              const payloadBatchSize = compact ? 250 : missing.length;
              for (let start = 0; start < missing.length; start += payloadBatchSize) {
                const selected = missing.slice(start, start + payloadBatchSize);
                const [fresh] = await connection.query(`SELECT id, ${projection} AS payload FROM ${tables[key]} WHERE id IN (${selected.map(() => '?').join(',')})`, selected.map(row => row.id));
                for (const row of fresh) {
                  const value = compact ? decodeNavigationSummary(key, decode(row.payload)) : decode(row.payload);
                  const bytes = Buffer.byteLength(JSON.stringify(value));
                  this.navigationRevisions ||= new WeakMap(); this.navigationRevisions.set(value, revisions.get(row.id).revision);
                  values.set(row.id, value);
                  const id = cacheKey(revisions.get(row.id));
                  if (!this.navigationCache.has(id)) { this.navigationCache.set(id, { value, bytes }); this.navigationCacheBytes += bytes; }
                }
              }
              while (this.navigationCacheBytes > 128 * 1024 * 1024) {
                const first = this.navigationCache.keys().next().value;
                this.navigationCacheBytes -= this.navigationCache.get(first).bytes; this.navigationCache.delete(first);
              }
            }
            state[key].push(...rows.map(row => ({ sequence: row.sequence_id, value: values.get(row.id) })));
          } else state[key].push(...rows.map(row => ({ sequence: row.sequence_id, value: decode(row.payload) })));
        }
        state[key] = state[key].sort((a, b) => a.sequence - b.sequence).map(row => row.value);
      };
      for (const key of ['catalog', 'catalogVersions', 'modelPolicies']) await read(key);
      const [settings] = await connection.query('SELECT id, payload FROM portal_settings');
      for (const row of settings) state[row.id] = decode(row.payload);
      const ids = [...new Set(conversationIds)];
      await read('evaluations', 'conversation_key', ids);
      await read('tasks', 'conversation_key', ids);
      await read('operationalRefs', 'id', ids);
      for (const key of ['reviews', 'verdicts']) await read(key, "JSON_UNQUOTE(JSON_EXTRACT(payload, '$.conversationId'))", ids);
      const jobIds = [...new Set([...state.tasks, ...state.evaluations].map(item => item.jobId).filter(Boolean))];
      await read('jobs', 'id', jobIds);
      await read('comparisons', 'id', jobIds);
      await connection.commit();
      return state;
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }
  async recordExposures(exposures) {
    const unique = [...new Map(exposures.map(item => [item.id, item])).values()];
    for (let offset = 0; offset < unique.length; offset += 10000) {
      const batch = unique.slice(offset, offset + 10000);
      const [rows] = await this.pool.execute(`SELECT id FROM evaluation_exposures WHERE id IN (${batch.map(() => '?').join(',')})`, batch.map(item => item.id));
      const existing = new Set(rows.map(row => row.id));
      await insertRows(this.pool, 'INSERT IGNORE INTO evaluation_exposures (id, payload)',
        batch.filter(item => !existing.has(item.id)).map(item => [item.id, JSON.stringify(item)]));
    }
  }
  async load(connection, keys = Object.keys(tables)) {
    const state = emptyState();
    for (const key of keys) {
      const table = tables[key];
      const [rows] = await connection.query(`SELECT payload FROM ${table} ORDER BY sequence_id`);
      state[key] = rows.map(row => decode(row.payload));
    }
    const [settings] = await connection.query('SELECT id, payload FROM portal_settings');
    for (const row of settings) state[row.id] = decode(row.payload);
    return state;
  }
  async read() {
    return this.readSnapshot(connection => this.load(connection));
  }
  async readSnapshot(load) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const state = await load(connection);
      await connection.commit(); return state;
    } catch (error) { await connection.rollback(); throw databaseError(error); }
    finally { connection.release(); }
  }
  async transaction(fn, keys = Object.keys(tables), load = connection => this.load(connection, keys)) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('SELECT id FROM app_lock WHERE id = 1 FOR UPDATE');
      const previous = await load(connection);
      const draft = structuredClone(previous);
      const result = await fn(draft);
      for (const key of keys) {
        const table = tables[key];
        const before = new Map(previous[key].map(item => [item.id, JSON.stringify(item)]));
        const after = new Set(draft[key].map(item => item.id));
        for (const item of draft[key]) {
          const payload = JSON.stringify(item);
          if (before.get(item.id) === payload) continue;
          if (key === 'users') await connection.execute('INSERT INTO users (id, email, payload) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload)', [item.id, item.email.toLowerCase(), payload]);
          else await connection.execute(`INSERT INTO ${table} (id, payload) VALUES (?, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload)`, [item.id, payload]);
          if (key === 'evaluations') await persistEvaluationIndex(connection, item);
        }
        // Solo las sesiones expiran o se eliminan; el histórico es acumulativo.
        if (key === 'sessions') for (const id of before.keys()) if (!after.has(id)) await connection.execute('DELETE FROM sessions WHERE id = ?', [id]);
      }
      for (const key of ['settings', 'metadata']) if (JSON.stringify(previous[key]) !== JSON.stringify(draft[key])) await connection.execute('INSERT INTO portal_settings (id, payload) VALUES (?, ?) ON DUPLICATE KEY UPDATE payload = VALUES(payload)', [key, JSON.stringify(draft[key])]);
      if (draft.clefRecoveryDone) {
        const [receipt] = await connection.execute(`UPDATE clef_recovery_queue
          SET state='completed', reason=NULL, attempts=attempts+1, finished_at=UTC_TIMESTAMP(3)
          WHERE task_id=? AND state=?`, [draft.clefRecoveryDone, draft.clefRecoveryState]);
        if (receipt.affectedRows !== 1) throw new Error('La tarea de recuperación ya no está pendiente.');
      }
      if (draft.fapAutomaticChecks?.length) await this.fapShortagePilot.enqueueAutomatic(connection, draft.fapAutomaticChecks);
      if (draft.productConfusionAutomaticChecks?.length) await this.productConfusionVerifications.enqueue(connection, draft.productConfusionAutomaticChecks);
      if (draft.priceAutomaticChecks?.length) await this.priceVerifications.enqueue(connection, draft.priceAutomaticChecks);
      if (draft.substitutionAutomaticChecks?.length) await this.substitutionVerifications.enqueue(connection, draft.substitutionAutomaticChecks);
      await connection.commit(); return result;
    } catch (error) { await connection.rollback(); throw databaseError(error); }
    finally { connection.release(); }
  }
  async close() { await this.pool.end(); }
}

export class AtomHistoryStore {
  constructor(base, reader) { this.base = base; this.reader = reader; }
  get oneLakeQueries() { return this.base.oneLakeQueries; }
  get advisorMappings() { return this.base.advisorMappings; }
  get fapShortagePilot() { return this.base.fapShortagePilot; }
  get supportsAutomaticFap() { return !!this.fapShortagePilot; }
  get productConfusionVerifications() { return this.base.productConfusionVerifications; }
  get supportsAutomaticProductConfusion() { return !!this.productConfusionVerifications; }
  wakeAutomaticProductConfusion() { this.automaticProductConfusionWorker?.wake(); }
  get priceVerifications() { return this.base.priceVerifications; }
  get supportsAutomaticPrices() { return !!this.priceVerifications; }
  wakeAutomaticPrices() { this.automaticPriceWorker?.wake(); }
  get substitutionVerifications() { return this.base.substitutionVerifications; }
  get supportsAutomaticSubstitutions() { return !!this.substitutionVerifications; }
  wakeAutomaticSubstitutions() { this.automaticSubstitutionWorker?.wake(); }
  wakeAutomaticFap() { this.automaticFapWorker?.wake(); }
  async readFapRecoveryContext(conversationIds) {
    const [state, source] = await Promise.all([this.base.readNavigation(conversationIds),
      this.reader.read({ fresh: true, conversationIds })]);
    return this.attach(state, source);
  }
  async readFapConversationCandidates(conversationId, now) {
    const mappings = (await this.advisorMappings.list()).filter(row => row.active && row.atomAdvisorId);
    const candidates = await discoverFapPilot({ mappings, reader: this.reader, repository: this.fapShortagePilot, now, conversationId });
    return { candidates: candidates.filter(candidate => candidate.evaluationIds.length > 0), mappings };
  }
  async readAtomAdvisors(id) { return this.reader.readAdvisorDirectory(id); }
  async read() { return this.base.read(); }
  async readCatalog(itemId) { return this.base.readCatalog ? this.base.readCatalog(itemId) : this.base.read(); }
  async readEvaluationMonitor() { return this.base.readEvaluationMonitor ? this.base.readEvaluationMonitor() : this.base.read(); }
  async readModelDirectory() { return this.base.readModelDirectory ? this.base.readModelDirectory() : this.base.read(); }
  async readEvaluationAttempts(jobId) { return this.base.readEvaluationAttempts ? this.base.readEvaluationAttempts(jobId) : this.base.read(); }
  async readSettings() { return this.base.readSettings ? this.base.readSettings() : (await this.base.read()).settings || {}; }
  async settingsTransaction(fn) { return this.base.settingsTransaction ? this.base.settingsTransaction(fn) : this.base.transaction(state => fn(state.settings ||= {})); }
  async readAuthentication(id) { return this.base.readAuthentication ? this.base.readAuthentication(id) : this.base.read(); }
  async readUsers() { return this.base.readUsers ? this.base.readUsers() : (await this.base.read()).users; }
  async readUserByEmail(email) { return this.base.readUserByEmail ? this.base.readUserByEmail(email) : (await this.base.read()).users.find(u => u.email.toLowerCase() === email.toLowerCase()); }
  async authenticationTransaction(fn) { return this.base.authenticationTransaction ? this.base.authenticationTransaction(fn) : this.base.transaction(fn); }
  async catalogTransaction(fn) { return this.base.catalogTransaction ? this.base.catalogTransaction(fn) : this.base.transaction(fn); }
  async readAutomationState() { return this.base.readAutomationState ? this.base.readAutomationState() : this.base.read(); }
  async automationDetectionTransaction(fn) { return this.base.automationDetectionTransaction ? this.base.automationDetectionTransaction(fn) : this.base.transaction(fn); }
  async automationQueueTransaction(fn, options) { return this.base.automationQueueTransaction ? this.base.automationQueueTransaction(fn, options) : this.base.transaction(fn); }
  async readAutomationBatchSource(conversationIds) {
    const [state, source] = await Promise.all([this.readEvaluationConfiguration(), this.reader.read({ fresh: true, conversationIds })]);
    return this.attach(state, source);
  }
  evaluationWorker(jobId, recovery) {
    if (!this.base.evaluationWorker) return this;
    const worker = this.base.evaluationWorker(jobId, recovery);
    return {
      ...worker,
      ...evaluationHooks(this),
      ...(worker.forTask && { forTask: (task, phase, attemptIds) => ({
        ...worker.forTask(task, phase, attemptIds),
        ...evaluationHooks(this),
        // Both source checks still read Atom afresh. They only use the transcript.
        readWithConversations: () => this.reader.read({ fresh: true, conversationIds: [task.conversationId] }),
      }) }),
      readWithConversations: async ({ fresh = false, conversationIds } = {}) => {
        const [state, source] = await Promise.all([worker.read(), this.reader.read({ fresh, ...(conversationIds !== undefined ? { conversationIds } : {}) })]);
        return this.attach(state, source);
      },
    };
  }
  async readEvaluationConfiguration() { return this.base.readEvaluationConfiguration ? this.base.readEvaluationConfiguration() : this.base.read(); }
  async evaluationConfigurationTransaction(fn) { return this.base.evaluationConfigurationTransaction ? this.base.evaluationConfigurationTransaction(fn) : this.base.transaction(fn); }
  async readAutomationMonitorState() { return this.base.readAutomationMonitorState ? this.base.readAutomationMonitorState() : this.readAutomationState(); }
  async readAutomationSource(options) { return this.reader.readAutomationSource(options); }
  async readCountryCatalog() { return this.reader.readCountryCatalog(); }
  async readSchedulerState(options) { return this.base.readSchedulerState ? this.base.readSchedulerState(options) : this.base.read(); }
  async recordExposures(exposures) {
    if (this.base.recordExposures) return this.base.recordExposures(exposures);
    return this.base.transaction(state => { for (const item of exposures) if (!state.exposures.some(e => e.id === item.id)) state.exposures.push(item); });
  }
  async readBootstrap() {
    if (!this.base.readNavigation || !this.reader.readOverview) return this.readWithConversations();
    const [state, source] = await Promise.all([this.base.readNavigation([]), this.reader.readOverview({}, { metadataOnly: true })]);
    return this.attach(state, source);
  }
  async readReviewSelection(id) {
    const metadata = this.base.readNavigation ? await this.base.readNavigation([]) : await this.base.read();
    const selection = requireReviewSelection(metadata, id);
    const conversationIds = selection.cases.map(item => item.conversationId);
    const [state, source] = await Promise.all([
      this.base.readNavigation ? this.base.readNavigation(conversationIds) : Promise.resolve(metadata),
      this.reader.read({ conversationIds }),
    ]);
    // Keep the selected metadata and its members from the same initial read.
    return this.attachFapVerification(applyReviewSelection(this.attach({ ...state, reviewSelection: selection }, source), id));
  }
  async readForNavigation(query, { activeOnly = false, summaryOnly = false, textSearch = false, now = new Date() } = {}) {
    if (query.reviewSelection) return this.readReviewSelection(query.reviewSelection);
    if (!this.base.readNavigation || !this.reader.readOverview) return this.readWithConversations();
    const scheduling = activeOnly ? await this.readSchedulerState() : null;
    const source = await this.reader.readOverview(query, { activeOnly, settings: scheduling?.settings, now });
    const [state, searchMatches] = await Promise.all([
      this.base.readNavigation(source.conversations.map(c => c.id), { summaryOnly: summaryOnly && !query.modelProfileId }),
      textSearch && query.q ? this.reader.readSearchMatches(source.conversations, query.q) : null,
    ]);
    if (searchMatches) state.searchMatches = searchMatches;
    const evaluatedIds = new Set(state.evaluations.map(e => e.conversationId));
    const fapIds = new Set(state.evaluations.filter(e => e.catalogVersions?.some(ref => ref.active && (isFapIndicator(ref.id) || isPriceIndicator(ref.id) || isSubstitutionIndicator(ref.id) || isProductConfusionIndicator(ref.id)))).map(e => e.conversationId));
    source.conversations = await this.reader.hydrateOverview(source.conversations, evaluatedIds, fapIds);
    if (activeOnly) state.jobs = [...new Map([...state.jobs, ...scheduling.jobs].map(j => [j.id, j])).values()];
    const attached = await this.attachFapVerification(this.attach(state, source));
    this.navigationViewCache ||= new Map();
    enableNavigationSummaryCache(attached, this.navigationViewCache, this.base.navigationRevisions);
    return attached;
  }
  async readIngestionSnapshot(run) { return this.reader.readIngestionSnapshot(run); }
  async readModelDashboard(query = {}) {
    if (!this.base.readJobConversationIds || !this.reader.readOverview) return this.readWithConversations();
    const scheduling = await this.readSchedulerState({ summaryOnly: true });
    // The dashboard period is the job date, not conversation activity. Keep all
    // job/profile choices while hydrating only cases in the requested period.
    const from = query.from && localMidnight(query.from, this.reader.timezone).getTime();
    const through = query.to && localMidnight(nextDate(query.to), this.reader.timezone).getTime();
    const jobs = scheduling.jobs.filter(job => {
      // Historical complements also determine global model choices, even
      // outside the period. Preserve their full provenance validation.
      if (job.cohortId?.startsWith('clef-complement-')) return true;
      const time = Date.parse(job.createdAt);
      return Number.isFinite(time) && (!from || time >= from) && (!through || time < through)
        && (!query.jobId || job.id === query.jobId);
    });
    const ids = await this.base.readJobConversationIds(jobs.map(job => job.id));
    // Global country choices need only their codes, not metadata for every
    // conversation ever loaded. Provenance still reads every selected source.
    const scopedSource = typeof this.reader.readOverviewCountries === 'function';
    const [state, source, countries] = await Promise.all([
      this.base.readNavigation(ids, { dashboardOnly: true }),
      this.reader.readOverview({}, { metadataOnly: true, ...(scopedSource ? { conversationIds: ids } : {}) }),
      scopedSource ? this.reader.readOverviewCountries() : null,
    ]);
    if (countries) state.dashboardCountries = countries;
    source.conversations = await this.reader.hydrateOverview(source.conversations,
      new Set(state.evaluations.map(e => e.conversationId)));
    // Even jobs without a completed answer contribute model choices in this view.
    state.jobs = scheduling.jobs;
    return this.attach(state, source);
  }
  async readConversation(id) {
    if (!this.base.readNavigation) return this.readWithConversations({ conversationIds: [id] });
    // A detail view needs the complete evidence for this conversation, never
    // the full portal history or an in-flight unscoped Atom read.
    const [state, source, openChecks] = await Promise.all([
      this.base.readNavigation([id]), this.reader.read({ conversationIds: [id] }),
      this.fapShortagePilot?.readOpenChecks?.(id) || [],
    ]);
    state.openFapChecks = openChecks;
    return this.attachFapVerification(this.attach(state, source));
  }
  async readExportConversations(conversationIds) {
    if (!this.base.readNavigation) return this.readWithConversations({ fresh: true, conversationIds });
    const [state, source] = await Promise.all([
      this.base.readNavigation(conversationIds), this.reader.read({ fresh: true, conversationIds }),
    ]);
    return this.attachFapVerification(this.attach(state, source));
  }
  async readWithConversations({ fresh = false, conversationIds } = {}) {
    const [state, source] = await Promise.all([this.base.read(), this.reader.read({ fresh, ...(conversationIds !== undefined ? { conversationIds } : {}) })]);
    return this.attachFapVerification(this.attach(state, source));
  }
  async attachFapVerification(state) {
    const ids = state.conversations.map(c => c.id);
    if (!ids.length) return state;
    const [checks, mappings, prices, substitutions, products] = await Promise.all([
      this.fapShortagePilot?.readForConversations?.(ids) || [], this.advisorMappings?.list?.() || [],
      this.priceVerifications?.readForConversations?.(ids) || [],
      this.substitutionVerifications?.readForConversations?.(ids) || [],
      this.productConfusionVerifications?.readForConversations?.(ids) || [],
    ]);
    state.fapShortageReviews = checks;
    state.advisorMappings = mappings;
    state.priceReviews = prices;
    state.substitutionReviews = substitutions;
    state.productConfusionReviews = products;
    return state;
  }
  attach(state, source) {
    ensureEvaluationState(state);
    const latest = new Map();
    for (const evaluation of state.evaluations.filter(e => e.purpose !== 'comparison' && !e.taskId)) {
      const previous = latest.get(evaluation.conversationId);
      if (!previous || evaluation.createdAt >= previous.createdAt) latest.set(evaluation.conversationId, evaluation);
    }
    const references = new Map(state.operationalRefs.map(r => [r.id, r.evaluationId]));
    state.conversations = source.conversations.map(conversation => {
      const attached = { ...conversation, evaluationId: references.get(conversation.id) || latest.get(conversation.id)?.id || null };
      copySourceFingerprint(conversation, attached); return attached;
    });
    state.countries = source.countries;
    state.metadata = { ...state.metadata, source: 'Atom', lastLoadedAt: source.loadedAt };
    return state;
  }
  async transaction(fn) { return this.base.transaction(fn); }
  async transactionWithConversations(fn) {
    const source = await this.reader.read({ fresh: true });
    return this.base.transaction(state => fn(this.attach(state, source)));
  }
  async close() {
    await Promise.all([this.automaticFapWorker?.stop(), this.automaticPriceWorker?.stop(), this.automaticSubstitutionWorker?.stop(), this.automaticProductConfusionWorker?.stop()]);
    await Promise.all([this.base.close(), this.reader.close()]);
  }
}
