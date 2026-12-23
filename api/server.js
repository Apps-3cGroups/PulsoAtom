import { createRecoveryRunner } from './src/clef-recovery.js';
import { refreshAutomationJob } from './src/automation-scheduler.js';
import { startProductConfusionWorker } from './src/product-confusion-review.js';
import { migrateProductConfusionCatalog } from './src/product-confusion-catalog-migration.js';
import { config, databaseConfig, atomDatabaseConfig, identityDatabaseConfig, businessHoursDatabaseConfig } from './src/config.js';
import { AtomHistoryStore, DemoStore, MysqlStore, UnconfiguredStore } from './src/store.js';
import { AtomReader } from './src/atom.js';
import { createApp } from './src/app.js';
import { registryFromEnv } from './src/model-registry.js';
import { CustomerData, customerKey } from './src/customer-data.js';
import { startCustomerSync } from './src/customer-sync.js';
import { startDailyScheduler } from './src/daily-scheduler.js';
import { Somos3cIdentity, Somos3cPersonIdentity } from './src/identity.js';
import { migrateCatalogV5 } from './src/catalog-v5.js';
import { startFapAutomaticWorker } from './src/fap-automatic-review.js';
import { startPriceWorker } from './src/price-review.js';
import { migratePriceCatalog } from './src/price-catalog-migration.js';
import { startSubstitutionWorker } from './src/substitution-review.js';
import { migrateSubstitutionCatalog } from './src/substitution-catalog-migration.js';
import { BranchHoursService } from './src/services/branch-hours.js';
import { migrateBusinessHoursCatalog } from './src/business-hours-catalog-migration.js';

// CAMBIAR AQUÍ LA RUTA BASE DEL PORTAL: BASE_PATH en api/.env.
const options = databaseConfig();
const atomOptions = config.demo ? null : atomDatabaseConfig();
const identityOptions = config.demo ? null : identityDatabaseConfig();
const businessHours = config.demo ? null : new BranchHoursService(businessHoursDatabaseConfig());
const store = config.demo ? await new DemoStore(config.demoFile).init() : options ? atomOptions ? new AtomHistoryStore(new MysqlStore(options), new AtomReader(atomOptions, config.timezone)) : new MysqlStore(options) : new UnconfiguredStore();
// Apply the data revision before starting any scheduler or accepting evaluations.
// An unconfigured instance must retain its existing configuration-required health response.
if (!config.demo && options) await store.catalogTransaction(state => { migrateCatalogV5(state); migratePriceCatalog(state); migrateSubstitutionCatalog(state); migrateBusinessHoursCatalog(state); migrateProductConfusionCatalog(state); });
if (store.supportsAutomaticFap) store.automaticFapWorker = startFapAutomaticWorker(store);
if (store.supportsAutomaticPrices) store.automaticPriceWorker = startPriceWorker(store, { hoursLookup: input => businessHours.lookup(input) });
if (store.supportsAutomaticSubstitutions) store.automaticSubstitutionWorker = startSubstitutionWorker(store);
if (store.supportsAutomaticProductConfusion) store.automaticProductConfusionWorker = startProductConfusionWorker(store);
if (!config.demo && atomOptions && options) {
  try {
    store.customerData = new CustomerData(store.base.pool, customerKey());
    store.customerSync = startCustomerSync(store.reader, store.customerData);
  } catch {
    console.error('Captura de clientes inactiva. Revisa la clave de cifrado.');
  }
}
const evaluator = registryFromEnv({ demo: config.demo });
const identity = identityOptions ? identityOptions.mode === 'person-email' ? new Somos3cPersonIdentity(identityOptions) : new Somos3cIdentity(identityOptions) : null;
const app = createApp(store, config, evaluator, identity, {}, { businessHours });
// Configuration can be completed in the portal after boot. Each tick checks the
// saved policy before doing any work; no process restart is needed after edits.
if (!config.demo && atomOptions && options) {
  store.runIdleClefRecovery = createRecoveryRunner(store, evaluator, refreshAutomationJob);
}
const stopScheduler = !config.demo && atomOptions
  ? startDailyScheduler(store, evaluator) : () => {};
const server = app.listen(config.port, config.host, () => {
  console.log(`Pulso API: http://${config.host}:${config.port}${config.basePath}/api/health`);
  console.log(config.demo ? 'Modo demostración: datos sintéticos, guardado local separado.' : atomOptions ? 'Modo real: histórico de Atom en lectura y evaluaciones en Pulso.' : 'Modo real: falta configurar el origen Atom.');
});
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
  stopScheduler();
  server.close(async () => { await app.locals.conversationExports.close(); await store.customerSync?.stop(); await store.close(); await Promise.all([identity?.close(), businessHours?.close()]); process.exit(0); });
});
