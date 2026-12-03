// Run only after the API containing the FAP checklist integration is deployed.
// Defaults to a read-only plan; the same checks run again under the catalog lock.
import { databaseConfig } from '../src/config.js';
import { MysqlStore } from '../src/store.js';
import { activateFapIndicators } from '../src/activate-fap-indicators.js';

const args = process.argv.slice(2), apply = args.includes('--apply');
const actorIndex = args.indexOf('--actor-id'), actorId = actorIndex >= 0 ? args[actorIndex + 1] : null;
if (!actorId || actorId.startsWith('--')) throw new Error('Indica --actor-id con el ID de un administrador activo de Pulso.');
const options = databaseConfig();
if (!options) throw new Error('Configura APP_DB_* antes de consultar el catálogo.');
const store = new MysqlStore(options);
try {
  const actor = (await store.readUsers()).find(user => user.id === actorId);
  const plan = state => activateFapIndicators(state, actor);
  const result = apply ? await store.catalogTransaction(plan) : plan(await store.readEvaluationConfiguration());
  console.log(JSON.stringify({ mode: apply ? 'applied' : 'dry-run', ...result }));
} finally { await store.close(); }
