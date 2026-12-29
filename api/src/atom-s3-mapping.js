import { createHash } from 'node:crypto';
import { zonedDayBounds } from './automation-source.js';
import { normalizeSearchText } from './search-text.js';

export const digestCut = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class CutError extends Error {}
export const normalizeName = (value) =>
  normalizeSearchText(value || '')
    .trim()
    .replace(/\s+/g, ' ');

// Se rechazan días con saltos de reloj hasta contar con un offset explícito de Atom.
export function clockFor(date, zone) {
  if (!zone || zone === 'UTC' || !zone.includes('/')) throw new CutError('ZONA_SIN_CONFIRMAR');
  const { start, end } = zonedDayBounds(date, zone);
  if (+end - +start !== 86400000) throw new CutError('CORTE_CON_CAMBIO_DE_HORA');
  const offset = +start - Date.parse(date + 'T00:00:00Z');
  return { start, end, toUtc: (stamp) => new Date(Date.parse(stamp + 'Z') + offset) };
}

export function directory(rows, fields) {
  const index = new Map();
  for (const { id, ...row } of rows)
    for (const field of fields) {
      const name = normalizeName(row[field]);
      if (name) index.set(name, index.has(name) && index.get(name) !== id ? null : id);
    }
  return (name) => index.get(normalizeName(name)) ?? null;
}

// Los alias se confirman por país. No inferir un canal por coincidencia parcial ni crear canales.
export function channelDirectory(rows, country, config) {
  const byName = directory(rows, ['Nombre', 'NombreOrigen']);
  if (!config) return byName;
  let aliases;
  try {
    aliases = JSON.parse(config);
  } catch {
    throw new CutError('ALIAS_DE_CANAL_INVALIDO');
  }
  const record = (value) => value && typeof value === 'object' && !Array.isArray(value);
  if (!record(aliases) || Object.entries(aliases).some(([key, value]) => !/^[A-Z]{2}$/.test(key) || !record(value)))
    throw new CutError('ALIAS_DE_CANAL_INVALIDO');
  const ids = new Set(rows.map((r) => r.id));
  const lookup = new Map();
  for (const [name, id] of Object.entries(aliases[country] || {})) {
    const key = normalizeName(name);
    if (!key || !Number.isSafeInteger(id) || !ids.has(id)) throw new CutError('ALIAS_DE_CANAL_INVALIDO');
    const previous = lookup.get(key) ?? byName(name);
    if (previous != null && previous !== id) throw new CutError('ALIAS_DE_CANAL_CONTRADICTORIO');
    lookup.set(key, id);
  }
  return (value) => lookup.get(normalizeName(value)) ?? byName(value);
}

// La atribución pertenece únicamente al documento del que se extrajo.
export function attentionMetadata(row, zone) {
  return { ...row.attention, documento: digestCut([row.hash, zone]) };
}

export function prepareCut(group, files, zone, { agent, channel }) {
  const { start, end, toUtc } = clockFor(group.date, zone);
  if (!files.length || (group.emptyFiles ? group.emptyFiles !== files.length || group.chats.size : !group.chats.size))
    throw new CutError('CORTE_VACIO');
  const rows = [];
  const stats = { variosAsesores: 0, sinIdentificarAsesor: 0, sinCanal: 0, sinTexto: 0, ambiguas: 0 };
  for (const chat of group.chats.values()) {
    const blocking = [...chat.alertas].some((a) => !['sin texto ni tipo', 'varios asesores'].includes(a));
    if (blocking) {
      stats.ambiguas++;
      continue;
    }
    const customers = new Set(),
      authors = new Set();
    // El lector ordena los eventos y aparta los empates. Una última respuesta
    // ambigua invalida la atribución aunque conozcamos al asesor anterior.
    let lastAdvisor = null;
    const events = chat.eventos.map((e) => {
      const role = { humano: 'ASESOR', bot: 'BOT', cliente: 'CLIENTE' }[e.actor];
      const advisor = role === 'ASESOR' ? agent(e.origen) : null;
      if (role === 'CLIENTE') customers.add(e.origen.trim());
      if (role === 'ASESOR') {
        authors.add(advisor);
        lastAdvisor = advisor;
      }
      const hasText = Boolean(e.texto?.trim());
      if (!hasText) stats.sinTexto++;
      return [
        e.horaLocal,
        toUtc(e.horaLocal),
        e.origen,
        hasText ? 'text' : 'sin_tipo',
        e.texto,
        role === 'CLIENTE' ? 'ENTRANTE' : 'SALIENTE',
        role,
        advisor,
        JSON.stringify({ origen: 'atom-s3', bloque: e.bloque, emisor: e.emisor }),
      ];
    });
    if (authors.has(null)) stats.sinIdentificarAsesor++;
    if (chat.alertas.has('varios asesores')) stats.variosAsesores++;
    const channelId = channel(chat.canal);
    if (channelId == null) stats.sinCanal++;
    // USER identifica al autor del mensaje. La exportación no indica asignación ni cierre.
    const canal = typeof chat.canal === 'string' ? chat.canal.trim() : '';
    const attention = {};
    if (lastAdvisor != null) attention.asesorId = lastAdvisor;
    if (canal && !/[\x00-\x1f]/.test(canal)) attention.canal = canal;
    rows.push({
      attention,
      external: chat.idExternoAtom,
      channelId,
      client: customers.size === 1 ? [...customers][0] : null,
      events,
      hash: digestCut([chat.idExternoAtom, chat.canal, chat.eventos]),
    });
  }
  rows.sort((a, b) => (a.external < b.external ? -1 : a.external > b.external ? 1 : 0));
  return {
    country: group.country,
    date: group.date,
    zone,
    start,
    end,
    rows,
    stats,
    files,
    fingerprint: digestCut([zone, files.map((f) => [f.Key, f.ETag]), rows.map((r) => r.hash)]),
  };
}
