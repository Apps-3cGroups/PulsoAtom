import { readCampaignDocuments } from './atom-s3-campaigns.js';
import { activeDelivery, lotKey } from './atom-s3-calendar.js';
import { countries as atomCountries } from './atom-s3-reader.js';
import { zonedDayBounds } from './automation-source.js';
import { digest, sourceFingerprint, rememberSourceFingerprint } from './evaluation-context.js';
import { localMidnight, nextDate } from './overview-query.js';
import { oneOffRuns } from './one-off-evaluations.js';
import { isThursdayIngestionRun, readThursdayIngestionSnapshot } from './thursday-ingestion.js';
import mysql from 'mysql2/promise';
import { AppError } from './errors.js';
import { normalizeSearchText } from './search-text.js';

const READ_BATCH_SIZE = 300;
const validateConversationIds = ids => {
  if (!Array.isArray(ids) || ids.length > 1000 || ids.some(id => typeof id === 'number'
    ? !Number.isSafeInteger(id) || id < 1
    : typeof id !== 'string' || !id.trim() || id.length > 200 || id.includes('\0'))) {
    throw new AppError(422, 'La selección de conversaciones debe contener hasta 1000 identificadores válidos.', 'INVALID_CONVERSATION_SCOPE');
  }
  return [...new Set(ids.map(String))];
};

const iso = value => {
  if (value instanceof Date) return value.toISOString();
  const text = String(value).trim();
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text) ? text : `${text}Z`).toISOString();
};
const optionalIso = value => {
  if (value == null || value === '') return null;
  try { return iso(value); } catch { return null; }
};
const dateFormats = new Map();
const localDate = (value, timezone) => {
  if (!dateFormats.has(timezone)) dateFormats.set(timezone, new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }));
  const parts = dateFormats.get(timezone).formatToParts(new Date(value));
  const part = type => parts.find(item => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
};
const mediaType = type => ({ file: 'archivo', call: 'llamada', geopoint: 'ubicación' })[type] || null;
const normalizeIdentity = value => String(value || '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es');
const normalizeAgentName = value => normalizeIdentity(value).replace(/\s+/gu, ' ');
export const atomAgentNameIndex = agents => new Set(agents.map(agent => normalizeAgentName(agent.Nombre)).filter(Boolean));

// Sender metadata, never the wording of a greeting, determines participation.
// Atom uses ATOM for bot messages and SISTEMA/ATOM for automatic follow-ups.
export function atomMessageActor(event, row = {}, agentNames) {
  const role = normalizeIdentity(event.RolEmisor);
  const origin = normalizeIdentity(event.DeOrigen);
  const direction = normalizeIdentity(event.Direccion);
  if (['log', 'note'].includes(event.TipoOrigen)) return 'sistema';
  if (direction === 'entrante' || role === 'cliente' || (origin && origin === normalizeIdentity(row.ClienteNombre))) return 'cliente';
  if (['atom', 'bot', 'sistema', 'system', 'chatbot'].includes(role)) return 'bot';
  if (['asesor', 'agente', 'humano'].includes(role) || event.IdAsesor != null) return 'humano';
  if (origin && origin === normalizeIdentity(row.AsesorNombre)) return 'humano';
  if (['atom', 'bot', 'sistema', 'system', 'api', 'agent_builder', 'flow builder'].includes(origin)
    || /(?:^|[ _-])cortex(?:$|[ _-])/.test(origin) || /^flujo\b/.test(origin)) return 'bot';
  // A reassignment changes the conversation's current advisor, not the author
  // of earlier messages. Exports can retain only DeOrigen for those authors.
  if (origin && normalizeAgentName(origin) !== normalizeAgentName(row.ClienteNombre)
    && agentNames?.has(normalizeAgentName(origin))) return 'humano';
  return 'desconocido';
}

// No reutilizar datos de atención si Atom reemplaza el documento vigente.
const sameDocument = "BINARY JSON_UNQUOTE(JSON_EXTRACT(c.MetadatosJson,'$.atencionS3.documento')) = BINARY d.Sha256";
const attentionId = `CASE WHEN c.IdAsesorActual IS NULL AND ${sameDocument}
  THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(c.MetadatosJson,'$.atencionS3.asesorId')) AS UNSIGNED) END`;
const attentionColumns = `att.IdAsesor AS IdAsesorAtencion, att.Nombre AS AsesorAtencion,
  CASE WHEN ${sameDocument} THEN JSON_UNQUOTE(JSON_EXTRACT(c.MetadatosJson,'$.atencionS3.canal')) END AS CanalS3`;

export function mapAtomConversation(row, events, country, timezone, agentNames) {
  const startedAt = iso(row.FechaInicioUtc || row.FechaUltimaActividadUtc);
  const lastActivityAt = optionalIso(row.FechaUltimaActividadUtc);
  const messages = [];
  const media = new Set();
  for (const event of events) {
    const type = mediaType(event.TipoOrigen);
    if (type) media.add(type);
    if (!['text', 'quickReply', 'interactive', 'template', 'file', 'call', 'geopoint'].includes(event.TipoOrigen)) continue;
    const text = String(event.Texto || '').trim() || (type ? `[${type}]` : '');
    if (!text) continue;
    messages.push({ id: String(event.IdEvento), actor: atomMessageActor(event, row, agentNames), text, timestamp: iso(event.FechaHoraUtc) });
  }
  // Navigation and date filters use the same activity basis as evaluation
  // selection. Preserve the original start and message timestamps: changing a
  // display date must not invalidate saved model answers or their evidence.
  const latestMessageTime = messages.reduce((latest, message) => Math.max(latest, Date.parse(message.timestamp)), -Infinity);
  const activityAt = lastActivityAt || optionalIso(row.ResumenActividadUtc) || (Number.isFinite(latestMessageTime) ? new Date(latestMessageTime).toISOString() : startedAt);
  return {
    id: String(row.IdConversacion), sourceId: row.IdExternoAtom,
    sourceDocumentId: row.IdDocumentoVigente == null ? null : String(row.IdDocumentoVigente), demo: false,
    sourceDocumentHash: row.DocumentoSha256 || null,
    sourceState: String(row.EstadoOrigen || '').trim().toUpperCase(), sourceClosedAt: optionalIso(row.FechaFinUtc),
    ingestionBatchId: row.IdLoteIngesta == null ? null : String(row.IdLoteIngesta),
    ingestionStartedAt: optionalIso(row.IngestaInicioUtc),
    country: country.code, countryName: country.name, sourceCountryCode: Number(row.CodigoPais),
    agent: row.IdAsesorActual == null && row.IdAsesorAtencion != null && row.AsesorAtencion
      ? { id: String(row.IdAsesorAtencion), name: row.AsesorAtencion, origin: 'last_response' }
      : { id: row.IdAsesorActual == null ? 'sin-asesor' : String(row.IdAsesorActual), name: row.AsesorNombre || 'Sin asesor asignado' },
    client: { name: row.ClienteNombre || 'Cliente', code: row.IdExternoAtom, phoneLast4: null },
    date: localDate(activityAt, timezone), activityDate: localDate(activityAt, timezone),
    startedDate: localDate(startedAt, timezone), startedAt,
    lastActivityAt, activityAt,
    sourceCreatedAt: row.FechaCreacionUtc ? iso(row.FechaCreacionUtc) : startedAt,
    sourceUpdatedAt: row.FechaActualizacionUtc ? iso(row.FechaActualizacionUtc) : startedAt,
    endedAt: row.FechaFinUtc ? iso(row.FechaFinUtc) : activityAt,
    completed: !!row.FechaFinUtc,
    channel: row.CanalNombre || row.CanalS3 || 'Sin canal', topics: [], media: [...media], messages,
    sourceUrl: null, evaluationId: null,
  };
}

export class AtomReader {
  constructor(options, timezone) {
    this.pool = mysql.createPool(options.connection);
    this.tables = Object.fromEntries(Object.entries(options.tables).map(([key, value]) => [key, mysql.escapeId(value)]));
    this.tables.batches ||= mysql.escapeId(options.tables.documents.includes('.') ? `${options.tables.documents.split('.')[0]}.tblLotesIngesta` : 'tblLotesIngesta');
    this.timezone = timezone;
    this.overviewCache = new Map();
    this.cache = null;
    this.pending = null;
  }
  async fetch({ conversationIds } = {}) {
    const { conversations: c, documents: d, agents: a, channels: ch, countries: p, events: e } = this.tables;
    const scope = conversationIds === undefined ? undefined : validateConversationIds(conversationIds);
    const batches = scope === undefined ? [undefined] : Array.from({ length: Math.ceil(scope.length / READ_BATCH_SIZE) }, (_, i) => scope.slice(i * READ_BATCH_SIZE, (i + 1) * READ_BATCH_SIZE));
    const countryMap = new Map(), rows = [];
    for (const batch of batches) {
      const where = batch ? ` WHERE c.IdConversacion IN (${batch.map(() => '?').join(',')})` : '';
      const [countries] = await this.pool.query(`SELECT DISTINCT p.CodigoPais AS code, p.ISO_Code2 AS iso2, p.NombrePais AS name FROM ${p} p INNER JOIN ${c} c ON c.CodigoPais = p.CodigoPais INNER JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO'${where} ORDER BY p.NombrePais`, batch);
      for (const country of countries) countryMap.set(String(country.code), country);
      const [conversations] = await this.pool.query(`SELECT c.IdConversacion, c.IdExternoAtom, c.CodigoPais, c.IdAsesorActual, c.ClienteNombre, c.FechaInicioUtc, c.FechaFinUtc, c.FechaUltimaActividadUtc, c.FechaCreacionUtc, c.FechaActualizacionUtc, c.IdDocumentoVigente, c.EstadoOrigen, d.IdLoteIngesta, d.Sha256 AS DocumentoSha256, l.FechaInicioUtc AS IngestaInicioUtc, a.Nombre AS AsesorNombre, ch.Nombre AS CanalNombre, ${attentionColumns} FROM ${c} c INNER JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO' LEFT JOIN ${this.tables.batches} l ON l.IdLoteIngesta = d.IdLoteIngesta LEFT JOIN ${a} a ON a.IdAsesor = c.IdAsesorActual LEFT JOIN ${a} att ON att.IdAsesor = ${attentionId} LEFT JOIN ${ch} ch ON ch.IdCanal = c.IdCanal${where} ORDER BY c.FechaUltimaActividadUtc DESC, c.IdConversacion DESC`, batch);
      rows.push(...conversations);
    }
    const countryRows = [...countryMap.values()];
    if (batches.length > 1) {
      countryRows.sort((a, b) => a.name.localeCompare(b.name, 'es'));
      rows.sort((a, b) => new Date(b.FechaUltimaActividadUtc) - new Date(a.FechaUltimaActividadUtc)
        || String(b.IdConversacion).localeCompare(String(a.IdConversacion), 'en', { numeric: true }));
    }
    const countries = countryRows.map(row => ({ code: String(row.iso2), name: row.name, sourceCode: Number(row.code) }));
    const byCountry = new Map(countries.map(row => [row.sourceCode, row]));
    const byDocument = new Map(rows.map(row => [String(row.IdDocumentoVigente), []]));
    const ids = [...byDocument.keys()];
    for (let offset = 0; offset < ids.length; offset += READ_BATCH_SIZE) {
      const batch = ids.slice(offset, offset + READ_BATCH_SIZE);
      const [eventRows] = await this.pool.query(`SELECT IdDocumento, IdEvento, FechaHoraUtc, Texto, TipoOrigen, RolEmisor, DeOrigen, Direccion, IdAsesor FROM ${e} WHERE IdDocumento IN (${batch.map(() => '?').join(',')}) ORDER BY FechaHoraUtc, NumeroFila`, batch);
      for (const row of eventRows) byDocument.get(String(row.IdDocumento))?.push(row);
    }
    // One catalog read per fetch, shared by all batches; keep former advisors
    // eligible so historical messages remain identifiable after reassignment.
    const [agents] = rows.length ? await this.pool.query(`SELECT Nombre FROM ${a} WHERE JSON_EXTRACT(MetadatosJson, '$.paisS3') IS NULL`) : [[]];
    const agentNames = atomAgentNameIndex(agents);
    const conversations = rows.map(row => {
      const country = byCountry.get(Number(row.CodigoPais));
      if (!country?.code) throw new Error(`Falta el país ${row.CodigoPais} en el catálogo configurado de Atom.`);
      return mapAtomConversation(row, byDocument.get(String(row.IdDocumentoVigente)) || [], country, this.timezone, agentNames);
    });
    return { conversations, countries, loadedAt: new Date().toISOString() };
  }
  async readFapPilotEvents(advisorIds, { from, through, conversationIds }) {
    if (!advisorIds.length || conversationIds?.length === 0) return [];
    const { conversations: c, countries: p, documents: d, events: e } = this.tables;
    const ids = conversationIds === undefined ? null : validateConversationIds(conversationIds);
    const scope = ids
      ? `c.IdConversacion IN (${ids.map(() => '?').join(',')})`
      : 'e.FechaHoraUtc >= ? AND e.FechaHoraUtc <= ?';
    const [rows] = await this.pool.execute(`SELECT CAST(c.IdConversacion AS CHAR) AS conversationId,
      CAST(c.IdDocumentoVigente AS CHAR) AS documentId, CAST(e.IdEvento AS CHAR) AS messageId,
      CAST(e.IdAsesor AS CHAR) AS atomAdvisorId, p.ISO_Code2 AS country, e.FechaHoraUtc AS reportedAt
      FROM ${e} e JOIN ${c} c ON c.IdDocumentoVigente = e.IdDocumento
      JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO'
      JOIN ${p} p ON p.CodigoPais = c.CodigoPais
      WHERE e.IdAsesor IN (${advisorIds.map(() => '?').join(',')}) AND ${scope}
      ORDER BY e.FechaHoraUtc DESC, e.IdEvento DESC`, [...advisorIds, ...(ids || [from, through])]);
    return rows.map(row => ({ ...row, reportedAt: optionalIso(row.reportedAt) }));
  }
  async readCountryCatalog() {
    // The corporate catalog contains every country. Keep only operations already
    // represented in Atom, independently of today's activity or document status.
    const [rows] = await this.pool.query(`SELECT p.CodigoPais AS code, p.ISO_Code2 AS iso2, p.NombrePais AS name
      FROM ${this.tables.countries} p
      WHERE EXISTS (SELECT 1 FROM ${this.tables.conversations} c WHERE c.CodigoPais = p.CodigoPais)
      ORDER BY p.NombrePais`);
    return rows.filter(row => /^[A-Z]{2}$/.test(row.iso2 || '')).map(row => ({ code: row.iso2, name: row.name, sourceCode: Number(row.code) }));
  }
  async readAdvisorDirectory(advisorId) {
    const { agents: a, conversations: c, countries: p } = this.tables;
    const where = advisorId === undefined ? '' : 'WHERE a.IdAsesor = ?';
    const [rows] = await this.pool.execute(`SELECT CAST(a.IdAsesor AS CHAR) AS id, a.Nombre AS name, a.IsActivo AS active,
      COALESCE(GROUP_CONCAT(DISTINCT p.ISO_Code2 ORDER BY p.ISO_Code2),
        JSON_UNQUOTE(JSON_EXTRACT(a.MetadatosJson,'$.paisS3'))) AS countries
      FROM ${a} a LEFT JOIN ${c} c ON c.IdAsesorActual = a.IdAsesor
      LEFT JOIN ${p} p ON p.CodigoPais = c.CodigoPais
      ${where} GROUP BY a.IdAsesor, a.Nombre, a.IsActivo, JSON_UNQUOTE(JSON_EXTRACT(a.MetadatosJson,'$.paisS3')) ORDER BY a.Nombre, a.IdAsesor`,
    advisorId === undefined ? [] : [advisorId]);
    return rows.map(row => ({ id: row.id, name: row.name, active: !!row.active, countries: row.countries?.split(',') ?? [] }));
  }
  async ingestionBusy() {
    const [rows] = await this.pool.query(`SELECT 1 FROM ${this.tables.batches}
      WHERE (Estado NOT IN ('LISTO','PARCIAL','ERROR') AND FechaActualizacionUtc >= UTC_TIMESTAMP() - INTERVAL 24 HOUR)
        OR FechaInicioUtc >= UTC_TIMESTAMP() - INTERVAL 15 MINUTE
        OR FechaFinUtc >= UTC_TIMESTAMP() - INTERVAL 15 MINUTE LIMIT 1`);
    return rows.length > 0;
  }
  async readAutomationSource({ date, timezone }) {
    const { conversations: c, documents: d, countries: p, batches: b, events: e } = this.tables;
    if (activeDelivery(nextDate(date))) {
      const keys = [...atomCountries.values()].map(country => lotKey(country, date));
      const [loads] = await this.pool.query(`SELECT IdLoteIngesta AS id, IdExternoN8n AS lot, FechaFinUtc AS loadedAt,
        DocumentosProcesados AS total FROM ${b}
        WHERE IdExternoN8n IN (?) AND Estado='LISTO' AND DocumentosProcesados=DocumentosEsperados AND FechaFinUtc IS NOT NULL`, [keys]);
      const countries = await this.readCountryCatalog();
      if (!loads.length) return { countries, loads: [], conversations: [] };
      // Use committed batch IDs, not a UTC time range. Each country uses its own civil day.
      const [rows] = await this.pool.query(`SELECT c.IdConversacion,c.FechaFinUtc,c.FechaUltimaActividadUtc,
        c.IdDocumentoVigente,d.Sha256,d.IdLoteIngesta,l.FechaInicioUtc AS IngestaInicioUtc,p.ISO_Code2 AS CountryCode
        FROM ${b} l JOIN ${d} d ON d.IdLoteIngesta=l.IdLoteIngesta AND d.Estado='LISTO'
        JOIN ${c} c ON c.IdConversacion=d.IdConversacion AND c.IdDocumentoVigente=d.IdDocumento
        JOIN ${p} p ON p.CodigoPais=c.CodigoPais
        WHERE l.IdLoteIngesta IN (?) AND l.Estado='LISTO'
        AND EXISTS (SELECT 1 FROM ${e} ev WHERE ev.IdDocumento=d.IdDocumento
          AND ev.TipoOrigen='text' AND LENGTH(TRIM(COALESCE(ev.Texto,'')))>0)
        ORDER BY c.IdConversacion`, [loads.map(row => row.id)]);
      const lots = new Map(loads.map(row => [String(row.id), row.lot]));
      if (rows.some(row => lots.get(String(row.IdLoteIngesta)) !== lotKey(row.CountryCode, date)))
        throw new Error('ATOM_S3_LOTE_INCONSISTENTE');
      const excluded = await readCampaignDocuments(this.pool, this.tables, loads);
      const source = this.automationSource(date, countries, loads.map(row => ({
        country: row.lot.split(':')[1], loadedAt: iso(row.loadedAt), empty: Number(row.total) === 0,
      })), rows);
      source.excludedCampaigns = source.conversations.filter(c => excluded.has(c.sourceDocumentId));
      source.conversations = source.conversations.filter(c => !excluded.has(c.sourceDocumentId));
      return source;
    }
    const { start, end } = zonedDayBounds(date, timezone);
    // Activity is based on source messages, including chats that continued later.
    // Return identifiers/metadata only. Full text is fetched for selected IDs.
    const [rows] = await this.pool.execute(`SELECT c.IdConversacion, c.FechaFinUtc, c.FechaUltimaActividadUtc,
      c.IdDocumentoVigente, d.Sha256, d.IdLoteIngesta, l.FechaInicioUtc AS IngestaInicioUtc,
      p.ISO_Code2 AS CountryCode
      FROM ${c} c INNER JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO'
      INNER JOIN ${p} p ON p.CodigoPais = c.CodigoPais LEFT JOIN ${b} l ON l.IdLoteIngesta = d.IdLoteIngesta
      WHERE ((c.FechaUltimaActividadUtc >= ? AND c.FechaUltimaActividadUtc < ?)
        OR EXISTS (SELECT 1 FROM ${e} activity WHERE activity.IdDocumento = c.IdDocumentoVigente
          AND activity.FechaHoraUtc >= ? AND activity.FechaHoraUtc < ?))
      AND EXISTS (SELECT 1 FROM ${e} text_event WHERE text_event.IdDocumento = c.IdDocumentoVigente
        AND text_event.TipoOrigen IN ('text','quickReply','interactive','template') AND LENGTH(TRIM(COALESCE(text_event.Texto,''))) > 0)
      ORDER BY c.IdConversacion`, [start, end, start, end]);
    const countries = await this.readCountryCatalog();
    // A completed ingestion may legitimately contain zero eligible chats. The
    // ingestion signal is independent of activity/eligibility, avoiding false alarms.
    const [loads] = await this.pool.execute(`SELECT p.ISO_Code2 AS country, MAX(l.FechaInicioUtc) AS loadedAt
      FROM ${c} c INNER JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO'
      INNER JOIN ${p} p ON p.CodigoPais = c.CodigoPais INNER JOIN ${b} l ON l.IdLoteIngesta = d.IdLoteIngesta
      WHERE l.FechaInicioUtc >= ? GROUP BY p.ISO_Code2`, [end]);
    return this.automationSource(date, countries, loads.map(row => ({ country: row.country, loadedAt: iso(row.loadedAt) })), rows);
  }
  automationSource(date, countries, loads, rows) {
    return { countries, loads,
      conversations: rows.map(row => ({ id: String(row.IdConversacion), country: row.CountryCode, completed: !!row.FechaFinUtc,
        date, lastActivityAt: optionalIso(row.FechaUltimaActividadUtc), sourceDocumentId: String(row.IdDocumentoVigente),
        sourceDocumentHash: row.Sha256 || null, ingestionBatchId: row.IdLoteIngesta == null ? null : String(row.IdLoteIngesta),
        ingestionStartedAt: optionalIso(row.IngestaInicioUtc) })) };
  }
  async readOverviewCountries() {
    const { conversations: c, documents: d, countries: p } = this.tables;
    const [rows] = await this.pool.query(`SELECT DISTINCT p.ISO_Code2 AS code FROM ${p} p
      INNER JOIN ${c} c ON c.CodigoPais = p.CodigoPais
      INNER JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO'
      ORDER BY p.ISO_Code2`);
    return rows.map(row => row.code).filter(Boolean);
  }
  async readOverview(query = {}, { activeOnly = false, settings, now = new Date(), metadataOnly = false, conversationIds } = {}) {
    const { conversations: c, documents: d, countries: p, agents: a, channels: ch, batches: b, events: e } = this.tables;
    const where = [], values = [];
    if (conversationIds) {
      if (!conversationIds.length) return { conversations: [], countries: [], loadedAt: new Date().toISOString() };
      where.push(`c.IdConversacion IN (${conversationIds.map(() => '?').join(',')})`); values.push(...conversationIds);
    }
    const countries = query.countries || (query.country ? [query.country] : []);
    if (countries.length) { where.push(`p.ISO_Code2 IN (${countries.map(() => '?').join(',')})`); values.push(...countries); }
    const dateColumn = query.dateBasis === 'started' ? 'c.FechaInicioUtc' : 'c.FechaUltimaActividadUtc';
    // Null source dates retain their original message/start-date fallback; final
    // domain filtering applies the exact same semantics as the legacy route.
    if (query.from) { where.push(`(${dateColumn} >= ? OR ${dateColumn} IS NULL)`); values.push(localMidnight(query.from, this.timezone)); }
    if (query.to) { where.push(`(${dateColumn} < ? OR ${dateColumn} IS NULL)`); values.push(localMidnight(nextDate(query.to), this.timezone)); }
    if (query.agent === 'sin-asesor') where.push('COALESCE(c.IdAsesorActual, att.IdAsesor) IS NULL');
    else if (query.agent) { where.push('COALESCE(c.IdAsesorActual, att.IdAsesor) = ?'); values.push(query.agent); }
    if (activeOnly) {
      const conditions = ["(c.FechaFinUtc IS NULL AND UPPER(TRIM(c.EstadoOrigen)) IN ('ABIERTO','REASIGNADO','REINGRESO'))"];
      for (const run of oneOffRuns(settings).filter(r => r.enabled && now.toISOString() >= r.ingestionFrom && now.toISOString() < r.expiresAt)) {
        conditions.push(`(l.FechaInicioUtc >= ? AND l.FechaInicioUtc < ? AND p.ISO_Code2 IN (${run.countries.map(() => '?').join(',')}))`);
        values.push(new Date(run.ingestionFrom), new Date(run.expiresAt), ...run.countries);
      }
      where.push(`(${conditions.join(' OR ')})`);
    }
    const [rows] = await this.pool.execute(`SELECT c.IdConversacion, c.IdExternoAtom, c.CodigoPais, c.IdAsesorActual,
      c.ClienteNombre, c.FechaInicioUtc, c.FechaFinUtc, c.FechaUltimaActividadUtc, c.FechaCreacionUtc,
      c.FechaActualizacionUtc, c.IdDocumentoVigente, c.EstadoOrigen, d.IdLoteIngesta, d.Sha256 AS DocumentoSha256,
      l.FechaInicioUtc AS IngestaInicioUtc, a.Nombre AS AsesorNombre, ch.Nombre AS CanalNombre, ${attentionColumns},
      p.ISO_Code2 AS CountryCode, p.NombrePais AS CountryName,
      CASE WHEN c.FechaUltimaActividadUtc IS NULL THEN (SELECT MAX(e.FechaHoraUtc) FROM ${e} e
        WHERE e.IdDocumento = c.IdDocumentoVigente AND e.TipoOrigen IN ('text','quickReply','interactive','template','file','call','geopoint')
        AND (e.TipoOrigen IN ('file','call','geopoint') OR LENGTH(TRIM(COALESCE(e.Texto,''))) > 0)) ELSE NULL END AS ResumenActividadUtc
      FROM ${c} c INNER JOIN ${d} d ON d.IdDocumento = c.IdDocumentoVigente AND d.Estado = 'LISTO'
      INNER JOIN ${p} p ON p.CodigoPais = c.CodigoPais
      LEFT JOIN ${b} l ON l.IdLoteIngesta = d.IdLoteIngesta
      LEFT JOIN ${a} a ON a.IdAsesor = c.IdAsesorActual LEFT JOIN ${a} att ON att.IdAsesor = ${attentionId} LEFT JOIN ${ch} ch ON ch.IdCanal = c.IdCanal
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY c.FechaUltimaActividadUtc DESC, c.IdConversacion DESC`, values);
    const countriesById = new Map(rows.map(row => [row.CountryCode, { code: row.CountryCode, name: row.CountryName, sourceCode: row.CodigoPais }]));
    const conversations = rows.map(row => mapAtomConversation(row, [], countriesById.get(row.CountryCode), this.timezone));
    if (!metadataOnly) {
      const byDocument = new Map(conversations.map(conversation => [conversation.sourceDocumentId, conversation]));
      const ids = [...byDocument.keys()];
      for (let offset = 0; offset < ids.length; offset += 10000) {
        const batch = ids.slice(offset, offset + 10000);
        const [media] = await this.pool.execute(`SELECT IdDocumento, TipoOrigen FROM ${e}
          WHERE IdDocumento IN (${batch.map(() => '?').join(',')}) AND TipoOrigen IN ('file','call','geopoint')
          ORDER BY FechaHoraUtc, NumeroFila`, batch);
        for (const row of media) {
          const conversation = byDocument.get(String(row.IdDocumento)), type = mediaType(row.TipoOrigen);
          if (conversation && !conversation.media.includes(type)) conversation.media.push(type);
        }
      }
    }
    return { conversations, countries: [...countriesById.values()].sort((a, b) => a.name.localeCompare(b.name, 'es')), loadedAt: new Date().toISOString() };
  }
  async readSearchMatches(conversations, query) {
    const matches = new Map();
    if (!query || !conversations.length) return matches;
    const needle = normalizeSearchText(query);
    const byDocument = new Map(conversations.map(c => [c.sourceDocumentId, c]));
    const ids = [...byDocument.keys()];
    const [agents] = await this.pool.query(`SELECT Nombre FROM ${this.tables.agents} WHERE JSON_EXTRACT(MetadatosJson, '$.paisS3') IS NULL`);
    const agentNames = atomAgentNameIndex(agents);
    for (let offset = 0; offset < ids.length; offset += 1000) {
      const batch = ids.slice(offset, offset + 1000);
      // SQL narrows the transfer; the same JS normalization as the existing
      // search remains authoritative (including literal %, _ and accents).
      const [rows] = await this.pool.execute(`SELECT IdDocumento, IdEvento, Texto, TipoOrigen,
        RolEmisor, DeOrigen, Direccion, IdAsesor FROM ${this.tables.events}
        WHERE IdDocumento IN (${batch.map(() => '?').join(',')})
          AND TipoOrigen IN ('text','quickReply','interactive','template','file','call','geopoint')
          AND (LOCATE(CONVERT(? USING utf8mb4) COLLATE utf8mb4_unicode_ci,
            CONVERT(Texto USING utf8mb4) COLLATE utf8mb4_unicode_ci) > 0
            OR TipoOrigen IN ('file','call','geopoint'))
        ORDER BY FechaHoraUtc, NumeroFila`, [...batch, needle]);
      for (const row of rows) {
        const conversation = byDocument.get(String(row.IdDocumento));
        const type = mediaType(row.TipoOrigen);
        const text = String(row.Texto || '').trim() || (type ? `[${type}]` : '');
        if (!conversation || matches.has(conversation.id) || !normalizeSearchText(text).includes(needle)) continue;
        matches.set(conversation.id, { id: String(row.IdEvento), text,
          actor: atomMessageActor(row, { ClienteNombre: conversation.client.name, AsesorNombre: conversation.agent.origin === 'last_response' ? null : conversation.agent.name }, agentNames) });
      }
    }
    return matches;
  }
  async hydrateOverview(conversations, evaluatedIds, fapConversationIds = new Set()) {
    const missing = [], keys = new Map();
    for (const c of conversations.filter(c => evaluatedIds.has(c.id))) {
      const key = c.sourceDocumentHash && digest([c.id, c.sourceDocumentId, c.sourceDocumentHash, c.country, c.completed, c.client.name, c.agent.id, c.agent.name, fapConversationIds.has(c.id)]);
      keys.set(c.id, key);
      if (!key || !this.overviewCache.has(key)) missing.push(c.id);
    }
    const fresh = new Map();
    for (let offset = 0; offset < missing.length; offset += READ_BATCH_SIZE) {
      const source = await this.fetch({ conversationIds: missing.slice(offset, offset + READ_BATCH_SIZE) });
      for (const c of source.conversations) fresh.set(c.id, c);
    }
    return conversations.map(c => {
      if (!evaluatedIds.has(c.id)) return c;
      const key = keys.get(c.id);
      let cached = key && this.overviewCache.get(key);
      if (!cached) {
        const complete = fresh.get(c.id);
        if (!complete) throw new AppError(409, 'El origen cambió durante la lectura. Actualiza la pantalla.', 'SOURCE_CHANGED');
        // Do not attach messages from a different document than the selected metadata.
        if (complete.sourceDocumentId !== c.sourceDocumentId || complete.sourceDocumentHash !== c.sourceDocumentHash || complete.country !== c.country || complete.completed !== c.completed || complete.client.name !== c.client.name || complete.agent.name !== c.agent.name || complete.agent.id !== c.agent.id) throw new AppError(409, 'El documento cambió durante la lectura. Actualiza la pantalla.', 'SOURCE_CHANGED');
        cached = { media: complete.media, fingerprint: sourceFingerprint(complete),
          // External verification needs the original human message, not the
          // entire transcript. Other summaries keep their compact source view.
          fapMessages: fapConversationIds.has(c.id) ? complete.messages.filter(m => m.actor === 'humano') : [] };
        if (key) {
          this.overviewCache.set(key, cached);
          while (this.overviewCache.size > 10000) this.overviewCache.delete(this.overviewCache.keys().next().value);
        }
      }
      const hydrated = { ...c, media: cached.media, ...(fapConversationIds.has(c.id) && { messages: cached.fapMessages }) };
      rememberSourceFingerprint(hydrated, cached.fingerprint);
      return hydrated;
    });
  }
  async readIngestionSnapshot(run) {
    if (isThursdayIngestionRun(run)) return readThursdayIngestionSnapshot(this, run);
    const { batches: b, documents: d, conversations: c, countries: p } = this.tables;
    const [rows] = await this.pool.execute(`SELECT l.IdLoteIngesta AS id, l.Estado AS status, p.ISO_Code2 AS country
      FROM ${b} l LEFT JOIN ${d} d ON d.IdLoteIngesta = l.IdLoteIngesta
      LEFT JOIN ${c} c ON c.IdConversacion = d.IdConversacion LEFT JOIN ${p} p ON p.CodigoPais = c.CodigoPais
      WHERE l.FechaInicioUtc >= ? AND l.FechaInicioUtc < ?
      GROUP BY l.IdLoteIngesta, l.Estado, p.ISO_Code2`, [new Date(run.ingestionFrom), new Date(run.expiresAt)]);
    const batches = new Map();
    for (const row of rows) {
      const id = String(row.id);
      if (!batches.has(id)) batches.set(id, { id, status: row.status, countries: [] });
      if (row.country) batches.get(id).countries.push(row.country);
    }
    return { batches: [...batches.values()] };
  }
  async read({ fresh = false, conversationIds } = {}) {
    // Targeted evaluation reads always query the source independently. They
    // neither join an unscoped pending read nor replace the navigation cache.
    if (conversationIds !== undefined) return this.fetch({ conversationIds });
    if (!fresh && this.cache && Date.now() - this.cache.time < 60_000) return this.cache.value;
    if (!this.pending) this.pending = this.fetch().then(value => { this.cache = { time: Date.now(), value }; return value; }).finally(() => { this.pending = null; });
    return this.pending;
  }
  async close() { await this.pool.end(); }
}
