import mysql from 'mysql2/promise';
import { atomDatabaseConfig, config } from './config.js';
import { connectAtomS3 } from './atom-s3-client.js';
import { countries, probe } from './atom-s3-reader.js';
import { CutError } from './atom-s3-mapping.js';
import { reason } from './atom-s3-run.js';
import { atomTables, mapCut, selectNew, publishCut } from './atom-s3-store.js';
import { conversationTimezone, parseCountryTimezones } from './conversation-timezone.js';
import { deliveryClock, lotKey } from './atom-s3-calendar.js';

const codes = [...countries.values()];

// Comparar los identificadores de los países antes de publicar cualquier lote.
export function isolateConflicts(cuts) {
  const ids = new Map();
  for (const cut of cuts)
    for (const row of cut.rows) {
      const key = row.external.toLowerCase();
      ids.set(key, (ids.get(key) || 0) + 1);
    }
  for (const cut of cuts) {
    const rows = cut.rows.filter((r) => ids.get(r.external.toLowerCase()) === 1);
    cut.enRevision = cut.stats.ambiguas + cut.rows.length - rows.length;
    cut.rows = rows;
    cut.stats.ambiguas = 0;
  }
}

export async function processDeposit({
  db,
  t,
  source,
  date,
  selectedCountries,
  check,
  env = process.env,
  stillCurrent = () => true,
}) {
  const zones = parseCountryTimezones(env.ATOM_S3_SOURCE_ZONES);
  const cuts = new Map();
  async function prepare(group, files) {
    const zone = conversationTimezone({ country: group.country }, zones).displayTimezone;
    const cut = await mapCut(db, t, group, files, zone, env.ATOM_S3_CHANNEL_ALIASES);
    cut.vacio = !group.chats.size;
    cuts.set(group.country, cut);
  }
  const report = await probe(source, date, { selectedCountries, onCut: prepare, onEmpty: prepare, onError: reason });
  isolateConflicts([...cuts.values()]);
  for (const row of report) {
    const cut = cuts.get(row.pais);
    if (!cut) continue;
    try {
      if (!cut.rows.length && cut.enRevision) throw new CutError('REVISAR_CORTE');
      if (check) {
        const fresh = await selectNew(db, t, cut);
        row.integracion = { nuevas: fresh.rows.length, existentes: fresh.omitidas, enRevision: cut.enRevision };
      } else {
        if (!stillCurrent()) throw new CutError('FUERA_DE_JORNADA');
        row.integracion = await publishCut(db, t, cut, source.bucket);
      }
    } catch (error) {
      row.estado = 'ERROR_INTEGRACION';
      row.motivo = reason(error);
    }
  }
  return report;
}

export function depositDatabase() {
  const options = atomDatabaseConfig();
  if (config.demo || !options) throw new CutError('FALTA_CONFIGURACION_ATOM');
  const t = atomTables(options.tables);
  const { connectionLimit, ...connection } = options.connection;
  if (process.env.ATOM_S3_WRITER_USER || process.env.ATOM_S3_WRITER_PASSWORD) {
    if (!process.env.ATOM_S3_WRITER_USER || !process.env.ATOM_S3_WRITER_PASSWORD)
      throw new CutError('FALTA_USUARIO_DE_INGESTA');
    connection.user = process.env.ATOM_S3_WRITER_USER;
    connection.password = process.env.ATOM_S3_WRITER_PASSWORD;
  }
  return { connection, t };
}

export async function daily({ check = false } = {}) {
  const clock = deliveryClock();
  if (!check && !clock.due) return;
  const { connection, t } = depositDatabase();
  const db = await mysql.createConnection(connection);
  let source;
  try {
    if (check) await db.query('SET SESSION TRANSACTION READ ONLY');
    else {
      const [[lock]] = await db.query('SELECT GET_LOCK(?,0) AS acquired', ['pulso-atom-s3:' + clock.cut]);
      if (Number(lock.acquired) !== 1) return;
    }
    const [lots] = await db.query(
      'SELECT IdExternoN8n AS lot FROM ' +
        t.batches +
        " WHERE Estado='LISTO' AND DocumentosEsperados=DocumentosProcesados AND IdExternoN8n IN (?)",
      [codes.map((c) => lotKey(c, clock.cut))],
    );
    const done = new Set(lots.map((r) => r.lot));
    const selectedCountries = codes.filter((c) => check || !done.has(lotKey(c, clock.cut)));
    if (!selectedCountries.length) return { date: clock.cut, complete: true, report: [] };
    source = await connectAtomS3(process.env);
    const report = await processDeposit({
      db,
      t,
      source,
      date: clock.cut,
      selectedCountries,
      check,
      stillCurrent: () => deliveryClock().day === clock.day,
    });
    return { date: clock.cut, complete: report.every((r) => r.integracion), report };
  } finally {
    source?.close();
    await db.end(); // También libera el bloqueo si hubo un error.
  }
}
