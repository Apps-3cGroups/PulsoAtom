import { pathToFileURL } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { config, databaseConfig, atomDatabaseConfig, identityDatabaseConfig } from '../src/config.js';
import { MysqlStore } from '../src/store.js';
import { AtomReader } from '../src/atom.js';
import { Somos3cIdentity, Somos3cPersonIdentity } from '../src/identity.js';
import { AppError } from '../src/errors.js';
import { discoverFapPilot, fapPilotManifest, runFapPilot } from '../src/fap-shortage-pilot.js';

const usage = 'Uso: node scripts/run-fap-shortage-pilot.js discover|run --manifest archivo.json --admin-id ID [--out archivo-resultado.json] [--report-only]';

export function parseArgs([mode, ...args]) {
  const options = { mode };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--report-only' && !options.reportOnly) {
      options.reportOnly = true;
      continue;
    }
    const key = { '--manifest': 'manifest', '--admin-id': 'adminId', '--out': 'output' }[arg];
    if (!key || options[key] || !args[i + 1] || args[i + 1].startsWith('--')) throw new AppError(422, usage, 'INVALID_ARGUMENTS');
    options[key] = args[++i];
  }
  if (!['discover', 'run'].includes(mode) || !options.manifest || !options.adminId || mode !== 'run' && options.reportOnly) {
    throw new AppError(422, usage, 'INVALID_ARGUMENTS');
  }
  return options;
}

async function requirePilotAdmin(store, identity, id) {
  const user = (await store.readUsers()).find(row => row.id === id && row.active);
  if (user && identity && user.externalId) {
    const source = await identity.byId(user.externalId);
    if (source?.active && !source.changeRequired && !source.blocked
      && (source.sourceRoles.includes('super_admin') || user.role === 'admin' && user.externalGrant)) return user.id;
  } else if (user?.role === 'admin') return user.id;
  throw new AppError(403, 'La corrida requiere un administrador activo de Pulso.', 'FAP_PILOT_ADMIN_REQUIRED');
}

export async function main(args = process.argv.slice(2)) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return; }
  const options = parseArgs(args);
  const appDb = databaseConfig(), atomDb = atomDatabaseConfig(), identityDb = identityDatabaseConfig();
  if (config.demo || !appDb || !atomDb) throw new AppError(409, 'El piloto requiere las bases reales de Pulso y Atom.', 'FAP_PILOT_REAL_MODE_REQUIRED');
  const manifest = fapPilotManifest.parse(JSON.parse(await readFile(options.manifest, 'utf8')));
  const store = new MysqlStore(appDb);
  const reader = new AtomReader(atomDb, config.timezone);
  const identity = identityDb ? identityDb.mode === 'person-email' ? new Somos3cPersonIdentity(identityDb) : new Somos3cIdentity(identityDb) : null;
  try {
    const adminId = await requirePilotAdmin(store, identity, options.adminId);
    const mappings = (await store.advisorMappings.list()).filter(row => manifest.advisorMappingIds.includes(row.id)
      && row.active && row.country === 'HN' && row.atomAdvisorId);
    if (mappings.length !== manifest.advisorMappingIds.length) throw new AppError(409, 'El piloto requiere vínculos activos de Honduras.', 'FAP_PILOT_MAPPINGS_UNAVAILABLE');
    const repository = store.fapShortagePilot;
    const now = new Date();
    const candidates = await discoverFapPilot({ manifest, mappings, reader, repository, now });
    const result = options.mode === 'discover' ? { casesDiscovered: candidates.length, cases: candidates }
      : await runFapPilot({ manifest, candidates, mappings, repository, adminId, now, reportOnly: options.reportOnly });
    const { cases, ...summary } = result;
    if (options.output) {
      await writeFile(options.output, JSON.stringify(result, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      console.log(JSON.stringify(summary, null, 2));
    } else console.log(JSON.stringify(result, null, 2));
  } finally {
    await Promise.all([store.close(), reader.close(), identity?.close()]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const code = /^[A-Z][A-Z0-9_]{1,79}$/.test(error?.code || '') ? error.code : 'FAP_PILOT_FAILED';
    const message = error instanceof AppError ? error.message : 'No se pudo completar la corrida. Revisa el manifiesto y las conexiones.';
    console.error(JSON.stringify({ code, message })); process.exitCode = 1;
  });
}
