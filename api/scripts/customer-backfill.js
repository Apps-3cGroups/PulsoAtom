import mysql from 'mysql2/promise';
import { AtomReader } from '../src/atom.js';
import { config, atomDatabaseConfig, databaseConfig } from '../src/config.js';
import { CustomerData, customerKey } from '../src/customer-data.js';
import { syncCustomers } from '../src/customer-sync.js';

const mode = process.argv[2] || '--dry-run';
if (!['--dry-run','--apply','--verify'].includes(mode)) throw new Error('Usa --dry-run, --apply o --verify.');
const dryRun = mode === '--dry-run', verify = mode === '--verify';
const atom = atomDatabaseConfig();
if (!atom || (!dryRun && !databaseConfig())) throw new Error('Falta configurar la conexión.');
const reader = new AtomReader({ ...atom, connection: { ...atom.connection, connectTimeout: 20000 } }, config.timezone);
const pool = dryRun ? null : mysql.createPool({ ...databaseConfig(), connectTimeout: 20000 });
try {
  const repo = pool && new CustomerData(pool, customerKey());
  const result = await syncCustomers(reader, repo, { dryRun, verify, limit: Number(process.argv[3] || Infinity),
    progress: counts => console.log(JSON.stringify(counts)) });
  console.log(mode, result);
  if (verify && result.current !== result.scanned) process.exitCode = 2;
} catch (error) {
  console.error('No se pudo completar el proceso', error.code || error.name);
  process.exitCode = 1;
} finally {
  await reader.pool.end();
  await pool?.end();
}
