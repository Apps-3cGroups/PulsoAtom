import mysql from 'mysql2/promise';
import { CutError, channelDirectory, directory, digestCut, prepareCut } from './atom-s3-mapping.js';

export function atomTables(tables) {
  const names = { ...tables, batches: tables.batches || tables.documents.replace(/[^.]+$/, 'tblLotesIngesta') };
  return Object.fromEntries(Object.entries(names).map(([k, v]) => [k, mysql.escapeId(v)]));
}
const chunks = function* (rows, size = 250) {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size);
};
const query = async (db, sql, params = []) => (await db.query(sql, params))[0];

// Parámetros binarios para texto libre, también con NO_BACKSLASH_ESCAPES.
async function insertRows(db, sql, rows) {
  const placeholders = '(' + rows[0].map(() => '?').join(',') + ')';
  const [result] = await db.execute(sql + ' VALUES ' + rows.map(() => placeholders).join(','), rows.flat());
  if (result.affectedRows !== rows.length) throw new CutError('INSERCION_INCOMPLETA');
  return result;
}

export async function mapCut(db, t, group, files, zone, aliases) {
  const country = await query(db, 'SELECT CodigoPais AS id FROM ' + t.countries + ' WHERE ISO_Code2=?', [
    group.country,
  ]);
  if (country.length !== 1) throw new CutError('PAIS_NO_UNICO');
  const agents = await query(db, 'SELECT IdAsesor AS id,Nombre FROM ' + t.agents + ' WHERE IsActivo=1');
  const channels = await query(
    db,
    'SELECT IdCanal AS id,Nombre,NombreOrigen FROM ' + t.channels + ' WHERE IsActivo=1',
  );
  const cut = prepareCut(group, files, zone, {
    agent: directory(agents, ['Nombre']),
    channel: channelDirectory(channels, group.country, aliases),
  });
  cut.code = country[0].id;
  return cut;
}

// Solo se leen identificadores y tiempos. La intersección se calcula por día local.
export async function compareCut(db, t, cut) {
  const stats = {
    ...cut.stats,
    nuevos: 0,
    anteriores: 0,
    conActividadEnCorte: 0,
    posteriores: 0,
    conflictos: 0,
    canalCoincide: 0,
    canalDifiere: 0,
  };
  for (const batch of chunks(cut.rows)) {
    const existing = await query(
      db,
      `SELECT c.IdExternoAtom AS external,c.CodigoPais AS code,
      c.FechaUltimaActividadUtc AS lastAt,d.Estado AS status,c.IdCanal AS channelId,
      EXISTS(SELECT 1 FROM ${t.events} e WHERE e.IdDocumento=d.IdDocumento
        AND e.FechaHoraUtc >= ? AND e.FechaHoraUtc < ?) AS active
      FROM ${t.conversations} c LEFT JOIN ${t.documents} d ON c.IdDocumentoVigente=d.IdDocumento
      WHERE c.IdExternoAtom IN (?)`,
      [cut.start, cut.end, batch.map((r) => r.external)],
    );
    const byId = new Map(existing.map((r) => [r.external.toLowerCase(), r]));
    for (const row of batch) {
      const prev = byId.get(row.external.toLowerCase());
      if (
        prev?.code === cut.code &&
        prev.external === row.external &&
        row.channelId != null &&
        prev.channelId != null
      ) {
        if (prev.channelId === row.channelId) stats.canalCoincide++;
        else stats.canalDifiere++;
      }
      if (!prev) stats.nuevos++;
      else if (prev.external !== row.external || prev.code !== cut.code || prev.status !== 'LISTO' || !prev.lastAt)
        stats.conflictos++;
      else if (prev.active) stats.conActividadEnCorte++;
      else if (prev.lastAt >= cut.end) stats.posteriores++;
      else if (prev.lastAt < cut.start) stats.anteriores++;
      else stats.conflictos++;
    }
  }
  return stats;
}

// Una transacción por país y día. El índice único IdExternoN8n protege contra carreras.
// Una segunda entrega distinta requiere conciliación. No reemplazar un documento a ciegas.
export async function publishCut(db, t, cut, bucket) {
  if (cut.stats.ambiguas) throw new CutError('EVENTOS_AMBIGUOS');
  if (cut.files.length !== 1) throw new CutError('CONFIRMAR_PARTES');
  const file = cut.files[0],
    name = file.Key.split('/').pop();
  const key = 'ATOM-S3:' + cut.country + ':' + cut.date;
  const meta = JSON.stringify({
    origen: 'atom-s3',
    codigoPais: cut.code,
    corte: cut.date,
    huella: cut.fingerprint,
    archivo: file.Key,
    etag: file.ETag,
  });
  await db.beginTransaction();
  try {
    const previous = await query(
      db,
      `SELECT Estado,JSON_UNQUOTE(JSON_EXTRACT(MetadatosJson,'$.huella')) AS huella
      FROM ${t.batches} WHERE IdExternoN8n=? FOR UPDATE`,
      [key],
    );
    if (previous.length) {
      if (previous[0].Estado !== 'LISTO' || previous[0].huella !== cut.fingerprint)
        throw new CutError('CORTE_MODIFICADO');
      await db.rollback();
      return { estado: 'YA_CARGADO', guardadas: 0 };
    }
    const lot = await query(
      db,
      `INSERT INTO ${t.batches}
      (IdExternoN8n,Estado,FechaInicioUtc,DocumentosEsperados,MetadatosJson)
      VALUES (?,'PROCESANDO',UTC_TIMESTAMP(3),?,?)`,
      [key, cut.rows.length, meta],
    );
    let continuations = 0;
    for (const batch of chunks(cut.rows, 100)) {
      const ids = batch.map((r) => r.external);
      const lock = async () =>
        query(
          db,
          `SELECT IdConversacion AS id, IdExternoAtom AS external,
        CodigoPais AS code,IdDocumentoVigente AS doc,FechaUltimaActividadUtc AS lastAt,FechaFinUtc AS closed
        FROM ${t.conversations} WHERE IdExternoAtom IN (?) ORDER BY IdExternoAtom FOR UPDATE`,
          [ids],
        );
      const current = await lock();
      const existing = new Map(current.map((r) => [r.external, r]));
      const fresh = batch.filter((r) => !existing.has(r.external));
      if (fresh.length)
        await insertRows(
          db,
          `INSERT INTO ${t.conversations}
        (IdExternoAtom,CodigoPais,ClienteNombre,IdCanal,FechaInicioUtc,FechaUltimaActividadUtc,MetadatosJson)`,
          fresh.map((r) => [
            r.external,
            cut.code,
            r.client,
            r.channelId,
            r.events[0][1],
            r.events.at(-1)[1],
            JSON.stringify({ origen: 'atom-s3' }),
          ]),
        );
      const byId = new Map((await lock()).map((r) => [r.external, r]));
      const docs = [];
      for (const row of batch) {
        const r = byId.get(row.external);
        if (!r || r.code !== cut.code) throw new CutError('CONFLICTO_DE_PAIS');
        let version = 1,
          priorRows = 0,
          previousHash = null;
        if (existing.has(r.external)) {
          if (!r.doc || !r.lastAt || r.closed || r.lastAt >= cut.start) throw new CutError('REVISAR_SOLAPAMIENTO');
          const [old] = await query(
            db,
            `SELECT VersionNumero,Sha256,NumeroFilas,Estado,
            (SELECT MAX(FechaHoraUtc) FROM ${t.events} WHERE IdDocumento=d.IdDocumento) AS lastEvent
            FROM ${t.documents} d WHERE IdDocumento=? AND IdConversacion=? FOR UPDATE`,
            [r.doc, r.id],
          );
          if (!old || old.Estado !== 'LISTO' || !old.lastEvent || old.lastEvent >= cut.start)
            throw new CutError('REVISAR_DOCUMENTO');
          version = Number(old.VersionNumero) + 1;
          priorRows = Number(old.NumeroFilas);
          previousHash = old.Sha256;
          continuations++;
        }
        docs.push([
          lot.insertId,
          r.id,
          version,
          bucket,
          file.Key,
          name,
          'application/x-ndjson',
          file.Size,
          digestCut([previousHash, row.hash, cut.zone]),
          priorRows + row.events.length,
          cut.zone,
          'LISTO',
          JSON.stringify({ origen: 'atom-s3', corte: cut.date, anterior: r.doc, etag: file.ETag }),
        ]);
      }
      await insertRows(
        db,
        `INSERT INTO ${t.documents}
        (IdLoteIngesta,IdConversacion,VersionNumero,BucketS3,KeyS3,NombreOriginal,MimeType,
        TamanoBytes,Sha256,NumeroFilas,ZonaHorariaOrigen,Estado,MetadatosJson)`,
        docs,
      );
      const added = await query(
        db,
        `SELECT IdDocumento AS doc,IdConversacion AS id,NumeroFilas AS total
        FROM ${t.documents} WHERE IdLoteIngesta=? AND IdConversacion IN (?)`,
        [lot.insertId, docs.map((d) => d[1])],
      );
      const versions = new Map(added.map((d) => [d.id, d]));
      const pending = [];
      for (const row of batch) {
        const r = byId.get(row.external),
          version = versions.get(r.id);
        if (!version) throw new CutError('FALTA_DOCUMENTO');
        let n = 0;
        if (r.doc) {
          const history = await query(
            db,
            `INSERT INTO ${t.events}
            (IdDocumento,NumeroFila,FechaHoraOriginal,FechaHoraUtc,DeOrigen,ParaOrigen,TipoOrigen,Texto,Direccion,RolEmisor,IdAsesor,MetadatosJson)
            SELECT ?,ROW_NUMBER() OVER (ORDER BY FechaHoraUtc,NumeroFila),FechaHoraOriginal,FechaHoraUtc,DeOrigen,ParaOrigen,
              TipoOrigen,Texto,Direccion,RolEmisor,IdAsesor,MetadatosJson FROM ${t.events} WHERE IdDocumento=?`,
            [version.doc, r.doc],
          );
          n = history.affectedRows;
        }
        for (const event of row.events) pending.push([version.doc, ++n, ...event]);
        if (n !== Number(version.total)) throw new CutError('CONTEO_INCONSISTENTE');
      }
      for (const events of chunks(pending, 150)) {
        await insertRows(
          db,
          `INSERT INTO ${t.events}
          (IdDocumento,NumeroFila,FechaHoraOriginal,FechaHoraUtc,DeOrigen,TipoOrigen,Texto,Direccion,RolEmisor,IdAsesor,MetadatosJson)`,
          events,
        );
      }
      // Detectar un segundo ajuste horario por disparadores en la base destino.
      const bounds = await query(
        db,
        `SELECT e.IdDocumento AS doc, COUNT(*) AS n,MAX(e.FechaHoraUtc) AS lastAt
        FROM ${t.events} e WHERE e.IdDocumento IN (?) GROUP BY e.IdDocumento`,
        [added.map((v) => v.doc)],
      );
      const totals = new Map(bounds.map((b) => [b.doc, b]));
      for (const row of batch) {
        const v = versions.get(byId.get(row.external).id);
        const b = totals.get(v.doc);
        if (!b || Number(b.n) !== Number(v.total) || +b.lastAt !== +row.events.at(-1)[1])
          throw new CutError('VERIFICAR_EVENTOS_UTC');
      }
      const updated = await query(
        db,
        `UPDATE ${t.conversations} c
        JOIN ${t.documents} d ON d.IdConversacion=c.IdConversacion AND d.IdLoteIngesta=?
        SET c.IdDocumentoVigente=d.IdDocumento,
            c.FechaUltimaActividadUtc=(SELECT MAX(e.FechaHoraUtc) FROM ${t.events} e WHERE e.IdDocumento=d.IdDocumento)
        WHERE c.IdConversacion IN (?)`,
        [lot.insertId, docs.map((d) => d[1])],
      );
      if (updated.affectedRows !== batch.length) throw new CutError('VIGENCIAS_INCOMPLETAS');
    }
    await query(
      db,
      `UPDATE ${t.batches} SET Estado='LISTO', FechaFinUtc=UTC_TIMESTAMP(3),
      DocumentosProcesados=? WHERE IdLoteIngesta=?`,
      [cut.rows.length, lot.insertId],
    );
    await db.commit();
    return { estado: 'LISTO', guardadas: cut.rows.length, continuaciones: continuations };
  } catch (error) {
    await db.rollback();
    throw error;
  }
}
