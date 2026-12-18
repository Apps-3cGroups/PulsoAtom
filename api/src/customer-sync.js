import { extractCustomer, fields } from './customer-extraction.js';

async function readMessages(reader, batch) {
  const docs = new Map(batch.map(c => [c.sourceDocumentId, c]));
  // Keep the order of turns, including non-text responses, so a request for
  // a phone cannot be matched to an unrelated later number.
  const [events] = await reader.pool.query(`SELECT CAST(IdDocumento AS CHAR) AS doc, CAST(IdEvento AS CHAR) AS id,
    CASE WHEN RolEmisor='CLIENTE' AND Direccion='ENTRANTE' AND IdAsesor IS NULL THEN 'cliente'
         WHEN RolEmisor='ASESOR' AND Direccion='SALIENTE' THEN 'humano'
         WHEN RolEmisor='ATOM' AND Direccion='SALIENTE' THEN 'bot' ELSE 'otro' END AS actor,
    CASE WHEN TipoOrigen='text' AND CHAR_LENGTH(Texto)<=4096 THEN Texto ELSE NULL END AS text
    FROM ${reader.tables.events} WHERE IdDocumento IN (?) AND TipoOrigen NOT IN ('log','note')
    ORDER BY IdDocumento, FechaHoraUtc, NumeroFila, IdEvento`, [[...docs.keys()]]);
  for (const row of events) docs.get(String(row.doc))?.messages.push(row);
}

export async function syncCustomers(reader, repository, { dryRun = false, verify = false, stop = () => false, progress = () => {}, limit = Infinity, ids } = {}) {
  const t = reader.tables;
  const counts = { scanned: 0, processed: 0, current: 0, any: 0, all: 0, identity: 0, mobile: 0, email: 0 };
  let cursor = '0';
  while (!stop() && counts.scanned < limit) {
    const size = Math.min(2500, limit - counts.scanned);
    const [rows] = await reader.pool.query(`SELECT CAST(c.IdConversacion AS CHAR) AS id, p.ISO_Code2 AS country,
      CAST(c.IdDocumentoVigente AS CHAR) AS sourceDocumentId
      FROM ${t.conversations} c JOIN ${t.documents} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado='LISTO'
      JOIN ${t.countries} p ON p.CodigoPais = c.CodigoPais
      WHERE c.IdConversacion > ? ${ids ? 'AND c.IdConversacion IN (?)' : ''}
      ORDER BY c.IdConversacion LIMIT ?`, ids ? [cursor, ids, size] : [cursor, size]);
    if (!rows.length) break;
    cursor = rows.at(-1).id;
    const saved = dryRun ? new Map() : await repository.read(rows, { metadataOnly: !verify });
    counts.scanned += rows.length;
    counts.current += saved.size;
    const pending = verify ? rows : rows.filter(c => !saved.has(c.id));
    for (let i = 0; i < pending.length && !stop(); i += 400) {
      const batch = pending.slice(i, i + 400).map(c => ({ ...c, messages: [] }));
      if (!verify) await readMessages(reader, batch);
      for (const c of batch) {
        c.data = verify ? saved.get(c.id) : extractCustomer(c);
        if (!c.data) continue;
        if (fields.some(f => c.data[f])) counts.any++;
        if (fields.every(f => c.data[f])) counts.all++;
        for (const f of fields) if (c.data[f]) counts[f]++;
      }
      if (!dryRun && !verify) await repository.save(batch);
      if (!verify) counts.processed += batch.length;
    }
    progress({ ...counts });
    if (rows.length < size) break;
  }
  return counts;
}

// Reconcile missing or changed Atom documents, including conversations outside
// the evaluation sample. The independent pass also catches failed evaluations.
export function startCustomerSync(reader, repository) {
  const queued = new Set();
  let stopped = false, running;
  const tick = (priority = false) => {
    if (running || stopped) return;
    const ids = priority ? [...queued].slice(0, 400) : undefined;
    if (priority && !ids.length) return;
    running = syncCustomers(reader, repository, { ids, stop: () => stopped })
      .then(() => ids?.forEach(id => queued.delete(id)))
      .catch(() => console.error('No se completó la captura de datos del cliente. Se reintentará.'))
      .finally(() => { running = null; });
  };
  const timer = setInterval(tick, 15 * 60_000);
  const afterEvaluation = setInterval(() => tick(true), 5000);
  afterEvaluation.unref();
  timer.unref();
  tick();
  return {
    enqueue(id) { if (queued.size < 5000) queued.add(String(id)); },
    async stop() { stopped = true; clearInterval(timer); clearInterval(afterEvaluation); await running; },
  };
}
