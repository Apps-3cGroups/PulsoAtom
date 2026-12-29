import { createHash } from 'node:crypto';
import { normalizeSearchText } from './search-text.js';

// SHA-256 del cuerpo íntegro normalizado, sin el saludo personalizado.
// No publicar plantillas reales, nombres ni enlaces del cliente en el repositorio.
// Ahorro Puntos: envío automático, saludo de asesor, versión corta y catálogo.
const approved = new Set([
  '8067bfdf93bc072e9a71ab8f62fa990807b9b3c122bb9781f2e98236375ea77f',
  'cb4cb40319d761094af4d65d05cfe152e287f8bc8509307d3e9ba73edc777457',
  '0d5c3d26b8ab7e03d1082839d69407d3a399960eb9739a301eadb1435031cb4f',
  '18f4d717055f3a993c45a93080e553ae7803c656aadbeba78dfc1a603250096d',
]);
const normalize = text => normalizeSearchText(text || '').trim().replace(/\s+/gu, ' ');
const marker = 'como parte de nuestro programa ahorro puntos';
function matches(event, templates) {
  if (event.direction !== 'SALIENTE' || event.kind !== 'text' || event.source !== 'atom-s3') return false;
  const human = event.sender === 'USER' && event.actor === 'ASESOR';
  if (!human && !(event.sender === 'ATOM' && event.actor === 'BOT')) return false;
  const text = normalize(event.content);
  const offset = text.indexOf(marker);
  if (offset < 1) return false;
  const greeting = text.slice(0, offset).trim();
  const author = normalize(event.author);
  const generic = /^buen dia [\p{L} .'-]{1,100} le contactamos de parte de farmavalue\.$/u.test(greeting);
  const personal = human && author && /^buenos dias[\p{L} .'-]{1,100}le saluda/u.test(greeting)
    && greeting.split('le saluda').length === 2 && greeting.split('le saluda')[1].trim() === author;
  if (!generic && !personal) return false;
  return templates.has(createHash('sha256').update(text.slice(offset)).digest('hex'));
}

export function campaignDocuments(events, templates = approved) {
  const docs = new Map();
  for (const row of events) {
    const id = String(row.doc);
    const entry = docs.get(id) || { total: Number(row.total), count: 0, ok: true };
    entry.count++;
    entry.ok &&= entry.total === Number(row.total) && Number(row.line) === entry.count && matches(row, templates);
    docs.set(id, entry);
  }
  return new Set([...docs].filter(([, item]) => item.ok && item.count === item.total).map(([id]) => id));
}

// Solo en la selección automática de lotes S3. Revisar todos los eventos del
// documento vigente, incluidos archivos y eventos que el evaluador no lee.
export async function readCampaignDocuments(pool, tables, loads) {
  const { documents: d, events: e, conversations: c } = tables;
  const [events] = await pool.query(`SELECT ev.IdDocumento AS doc, d.NumeroFilas AS total,
    ev.NumeroFila AS line, ev.Direccion AS direction, ev.TipoOrigen AS kind, ev.RolEmisor AS actor,
    ev.DeOrigen AS author, ev.Texto AS content,
    JSON_UNQUOTE(JSON_EXTRACT(ev.MetadatosJson,'$.origen')) AS source,
    JSON_UNQUOTE(JSON_EXTRACT(ev.MetadatosJson,'$.emisor')) AS sender
    FROM ${d} d JOIN ${c} c ON c.IdDocumentoVigente=d.IdDocumento AND c.IdConversacion=d.IdConversacion
    JOIN ${e} ev ON ev.IdDocumento=d.IdDocumento
    WHERE d.IdLoteIngesta IN (?) AND d.Estado='LISTO'
      AND NOT EXISTS (SELECT 1 FROM ${e} inbound WHERE inbound.IdDocumento=d.IdDocumento
        AND (inbound.Direccion='ENTRANTE' OR inbound.RolEmisor='CLIENTE'))
    ORDER BY ev.IdDocumento,ev.NumeroFila`, [loads.map(row => row.id)]);
  return campaignDocuments(events);
}
