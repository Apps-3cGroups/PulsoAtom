import { isDeepStrictEqual } from 'node:util';
import { lotKey } from './atom-s3-calendar.js';
import { attentionMetadata, CutError } from './atom-s3-mapping.js';

function requireMatch(condition, code) {
  if (!condition) throw new CutError(code);
}

// Únicamente documentos creados en el depósito. Los hilos omitidos por existir
// previamente nunca son candidatos, aunque estén presentes en el mismo archivo.
export async function planAttention(db, t, cut, day) {
  const [lots] = await db.execute(
    `SELECT IdLoteIngesta AS lot, DocumentosProcesados AS expected
     FROM ${t.batches} WHERE IdExternoN8n=? AND Estado='LISTO'
       AND DocumentosProcesados=DocumentosEsperados
       AND FechaInicioUtc >= ? AND FechaInicioUtc < DATE_ADD(?, INTERVAL 1 DAY)
       AND JSON_UNQUOTE(JSON_EXTRACT(MetadatosJson,'$.huella'))=?`,
    [lotKey(cut.country, cut.date), day + ' 06:00:00', day + ' 06:00:00', cut.fingerprint],
  );
  requireMatch(lots.length === 1, 'LOTE_NO_COINCIDE');
  const [saved] = await db.execute(
    `SELECT c.IdConversacion AS id,c.IdExternoAtom AS external,d.IdDocumento AS doc,
       d.Sha256 AS hash,d.NumeroFilas AS total,
       JSON_UNQUOTE(JSON_EXTRACT(c.MetadatosJson,'$.atencionS3')) AS previous,
       (SELECT e.IdAsesor FROM ${t.events} e WHERE e.IdDocumento=d.IdDocumento
        AND e.RolEmisor='ASESOR' ORDER BY e.FechaHoraUtc DESC,e.NumeroFila DESC LIMIT 1) AS lastId
     FROM ${t.documents} d JOIN ${t.conversations} c
       ON c.IdConversacion=d.IdConversacion AND c.IdDocumentoVigente=d.IdDocumento
     WHERE d.IdLoteIngesta=? AND d.Estado='LISTO' AND d.VersionNumero=1
       AND c.CodigoPais=? AND d.KeyS3=? AND d.ZonaHorariaOrigen=?
       AND JSON_UNQUOTE(JSON_EXTRACT(c.MetadatosJson,'$.origen'))='atom-s3'
       AND JSON_UNQUOTE(JSON_EXTRACT(d.MetadatosJson,'$.corte'))=?
       AND c.IdAsesorActual IS NULL AND c.IdCanal IS NULL ORDER BY c.IdConversacion`,
    [lots[0].lot, cut.code, cut.files[0].Key, cut.zone, cut.date],
  );
  requireMatch(saved.length === Number(lots[0].expected), 'DOCUMENTOS_NO_COINCIDEN');
  const index = new Map(cut.rows.map((row) => [row.external, row]));
  const pending = [];
  for (const item of saved) {
    const row = index.get(item.external);
    requireMatch(row && row.events.length === Number(item.total), 'HILO_NO_COINCIDE');
    const data = attentionMetadata(row, cut.zone);
    requireMatch(data.documento === item.hash, 'HUELLA_NO_COINCIDE');
    if (item.lastId == null || String(data.asesorId) !== String(item.lastId)) delete data.asesorId;
    if (item.previous != null) {
      requireMatch(isDeepStrictEqual(JSON.parse(item.previous), data), 'ATENCION_EN_CONFLICTO');
    } else pending.push({ id: item.id, doc: item.doc, data });
  }
  return pending;
}

export async function applyAttention(db, t, cuts, day, isCurrent) {
  const plan = async () => {
    const rows = [];
    for (const cut of cuts) rows.push(...(await planAttention(db, t, cut, day)));
    return rows;
  };
  const changes = await plan();
  if (!changes.length) return;
  requireMatch(isCurrent(), 'FECHA_CAMBIO');
  await db.beginTransaction();
  try {
    for (let i = 0; i < changes.length; i += 100) {
      const batch = changes.slice(i, i + 100);
      const cases = batch.map(() => 'WHEN ? THEN ?').join(' ');
      const keys = batch.map(() => '(?,?)').join(',');
      const [result] = await db.execute(
        `UPDATE ${t.conversations}
         SET MetadatosJson=JSON_SET(MetadatosJson,'$.atencionS3',
           CAST((CASE IdConversacion ${cases} END) AS JSON)),
           FechaActualizacionUtc=FechaActualizacionUtc
         WHERE (IdConversacion,IdDocumentoVigente) IN (${keys})
           AND IdAsesorActual IS NULL AND IdCanal IS NULL
           AND JSON_UNQUOTE(JSON_EXTRACT(MetadatosJson,'$.origen'))='atom-s3'
           AND JSON_EXTRACT(MetadatosJson,'$.atencionS3') IS NULL`,
        [...batch.flatMap((r) => [r.id, JSON.stringify(r.data)]), ...batch.flatMap((r) => [r.id, r.doc])],
      );
      requireMatch(result.affectedRows === batch.length, 'CAMBIO_CONCURRENTE');
    }
    requireMatch((await plan()).length === 0 && isCurrent(), 'VERIFICACION_INCOMPLETA');
    await db.commit();
  } catch (error) {
    await db.rollback();
    throw error;
  }
}
