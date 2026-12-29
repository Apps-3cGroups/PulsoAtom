import { config, databaseConfig, atomDatabaseConfig } from '../src/config.js';
import { AtomHistoryStore, MysqlStore } from '../src/store.js';
import { AtomReader } from '../src/atom.js';
import { selectedEvaluation } from '../src/evaluation-context.js';
import { enqueueFapAfterEvaluation } from '../src/fap-automatic-review.js';
import { fapPilotWindow } from '../src/fap-shortage-pilot.js';

// Defaults to a read-only plan. Only the server worker can query FAP or
// publish a decision. No model, scheduler, migration or evaluation writes.
async function main(args) {
  const preview = !args.length;
  if (!preview && (args.length !== 1 || args[0] !== '--apply')) throw new Error('INVALID_ARGUMENTS');
  const app = databaseConfig(), atom = atomDatabaseConfig();
  if (config.demo || !app || !atom) throw new Error('REAL_DATABASE_REQUIRED');
  const store = new AtomHistoryStore(new MysqlStore(app), new AtomReader(atom, config.timezone));
  const since = fapPilotWindow(new Date()).from.toISOString();
  const stats = { preview, since, pending: 0, current: 0, recoveredNames: 0, recoveredWithConsensus: 0, queuedOrEligible: 0 };
  try {
    const [rows] = await store.base.pool.execute(`SELECT payload FROM fap_shortage_reviews
      WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.reportedAt')) >= ?
        AND JSON_EXTRACT(payload, '$.origin') = 'automatic'
        AND JSON_EXTRACT(payload, '$.status') = 'pendiente' ORDER BY conversation_id, id`, [since]);
    stats.pending = rows.length;
    const pending = new Map(rows.map(({ payload }) => {
      const row = typeof payload === 'string' ? JSON.parse(payload) : payload;
      return [row.candidateId, row];
    }));
    const ids = [...new Set([...pending.values()].map(r => r.conversationId))];
    for (let offset = 0; offset < ids.length; offset += 40) {
      const state = await store.readFapRecoveryContext(ids.slice(offset, offset + 40));
      const checks = [];
      for (const conversation of state.conversations) {
        const evaluation = selectedEvaluation(state, conversation);
        const job = state.jobs.find(j => j.id === evaluation?.jobId);
        if (!job || !enqueueFapAfterEvaluation(state, job, conversation)) continue;
        for (const check of state.fapAutomaticChecks) {
          const row = pending.get(check.candidateId);
          if (!row || row.sourceHash !== check.sourceHash || row.documentId !== check.documentId
              || JSON.stringify(row.evaluationIds) !== JSON.stringify(check.evaluationIds)) continue;
          stats.current++;
          if (check.productName && row.reason === 'nombre_del_faltante_sin_identificar') {
            stats.recoveredNames++;
            if (check.agreed) stats.recoveredWithConsensus++;
          }
          checks.push(check);
        }
      }
      stats.queuedOrEligible += await store.fapShortagePilot.recoverPendingAutomatic(since, checks, { preview, replay: true });
    }
    console.log(JSON.stringify(stats));
  } finally { await store.close(); }
}

main(process.argv.slice(2)).catch(error => {
  console.error('FAP:', error.code || error.name);
  process.exitCode = 1;
});
