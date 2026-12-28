import mysql from 'mysql2/promise';
import { atomDatabaseConfig, config } from './config.js';
import { conversationTimezone, parseCountryTimezones } from './conversation-timezone.js';
import { atomTables, mapCut, compareCut, publishCut } from './atom-s3-store.js';
import { CutError } from './atom-s3-mapping.js';
import { connectAtomS3, safeCode } from './atom-s3-client.js';
import { countries, probe } from './atom-s3-reader.js';

export const reason = (error) => (error instanceof CutError ? error.message : safeCode(error));

export function writerConfig(env, selectedCountries) {
  const enabled = (env.ATOM_S3_WRITE_COUNTRIES || '').split(',').filter(Boolean);
  const zones = parseCountryTimezones(env.ATOM_S3_SOURCE_ZONES);
  if (!selectedCountries?.length || !selectedCountries.every((code) => enabled.includes(code) && zones[code])) {
    throw new CutError('PAIS_O_ZONA_NO_HABILITADOS');
  }
  const user = env.ATOM_S3_WRITER_USER,
    password = env.ATOM_S3_WRITER_PASSWORD;
  if (!user || !password || user === env.ATOM_DB_USER) throw new CutError('FALTA_USUARIO_DE_INGESTA');
  return { user, password };
}

export async function integrate({ date, selectedCountries, apply = false, source, env = process.env }) {
  const options = atomDatabaseConfig();
  if (!options || config.demo) throw new CutError('FALTA_CONFIGURACION_ATOM');
  if (!date || (selectedCountries && !selectedCountries.every((c) => [...countries.values()].includes(c))))
    throw new CutError('SELECCION_INVALIDA');
  const writer = apply ? writerConfig(env, selectedCountries) : {};
  const zones = parseCountryTimezones(env.ATOM_S3_SOURCE_ZONES);
  const t = atomTables(options.tables);
  const s3 = source || (await connectAtomS3(env));
  const { connectionLimit, ...connection } = options.connection;
  let db;
  try {
    return await probe(s3, date, {
      selectedCountries,
      onError: reason,
      async onCut(group, files) {
        const zone = zones[group.country] || conversationTimezone({ country: group.country }).displayTimezone;
        db ??= await mysql.createConnection({ ...connection, ...writer });
        if (!apply) await db.query('SET SESSION TRANSACTION READ ONLY');
        const cut = await mapCut(db, t, group, files, zone, env.ATOM_S3_CHANNEL_ALIASES);
        if (!apply)
          return {
            modo: 'comparacion',
            zona: zone,
            zonaConfirmada: Boolean(zones[group.country]),
            ...(await compareCut(db, t, cut)),
          };
        return publishCut(db, t, cut, s3.bucket);
      },
    });
  } finally {
    if (!source) s3.close();
    if (db) await db.end();
  }
}
