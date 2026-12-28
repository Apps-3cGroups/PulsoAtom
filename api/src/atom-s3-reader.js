// Lector de exportaciones de Atom. Solo emite conteos agregados en el informe.
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';

export const countries = new Map(
  Object.entries({
    costa_rica: 'CR',
    el_salvador: 'SV',
    guatemala: 'GT',
    honduras: 'HN',
    mexico: 'MX',
    nicaragua: 'NI',
    panama: 'PA',
    republica_dominicana: 'DO',
  }),
);
const actors = new Map([
  ['USER', 'humano'],
  ['CLIENT', 'cliente'],
  ...['FLOW BUILDER', 'Open AI', 'ATOM', 'API'].map((s) => [s, 'bot']),
]);
const hash = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function check(ok, reason) {
  if (!ok) throw Error(reason);
}
function local(value, date) {
  check(
    typeof value === 'string' &&
      value.startsWith(date + 'T') &&
      /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?$/.test(value),
    'hora fuera del corte o formato desconocido',
  );
  const [whole, fraction = ''] = value.split('.');
  return whole + '.' + fraction.padEnd(3, '0');
}
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw Error('JSON inválido');
  }
}
const nonempty = (s) => typeof s === 'string' && s.trim().length > 0;

export async function preview(paths, open = (path) => createReadStream(path, { encoding: 'utf8' })) {
  const groups = new Map(),
    blocks = new Map(),
    keys = new Map(),
    companies = new Map();
  for (const path of paths) {
    const parts = /^farmavalue_mensajes_([a-z_]+)_(\d{4})(\d{2})(\d{2})_\d{12}\.json$/.exec(basename(path));
    check(parts && countries.has(parts[1]), 'Nombre de archivo o país desconocido');
    const country = countries.get(parts[1]),
      date = parts.slice(2, 5).join('-');
    const day = Date.parse(date + 'T00:00:00Z');
    check(Number.isFinite(day) && new Date(day).toISOString().startsWith(date), 'Fecha inválida');
    const cut = country + '|' + date;
    if (!groups.has(cut)) groups.set(cut, { country, date, chats: new Map(), repeats: 0, emptyFiles: 0 });
    const group = groups.get(cut);
    let line = 0,
      records = 0,
      emptyMarker = false;
    const stream = await open(path);
    try {
      const input = createInterface({ input: stream, crlfDelay: Infinity });
      for await (const raw of input) {
        line++;
        if (!raw.trim()) continue;
        try {
          check(!emptyMarker, 'marcador vacío mezclado con datos');
          const r = parse(raw);
          if (r && typeof r === 'object' && !Object.keys(r).length) {
            check(!records, 'marcador vacío mezclado con datos');
            emptyMarker = true;
            continue;
          }
          check(
            r?.fecha_corte === date && nonempty(r.company_id) && nonempty(r.identificador_unico),
            'corte o identificadores inválidos',
          );
          const company = String(r.company_name)
            .normalize('NFD')
            .replace(/\p{M}/gu, '')
            .toLowerCase()
            .replaceAll(' ', '_');
          check(
            company === 'farmavalue_' + parts[1] || (country === 'HN' && company === 'farmacias_del_ahorro_honduras'),
            'empresa y país no coinciden, revisar',
          );
          check(
            !companies.has(country) || companies.get(country) === r.company_id,
            'empresa distinta para este país',
          );
          companies.set(country, r.company_id);
          const id = /^https:\/\/app\.atomchat\.io\/conversations\/([A-Za-z0-9_-]{20})$/.exec(r.URL)?.[1];
          check(
            id && (!keys.has(id) || keys.get(id) === country),
            'enlace no reconocido o ID compartido entre países',
          );
          keys.set(id, country);
          const msgs = typeof r.mensajes === 'string' ? parse(r.mensajes) : r.mensajes;
          check(
            Array.isArray(msgs) && msgs.length > 0 && String(msgs.length) === String(r.total_mensajes),
            'conteo de mensajes inválido',
          );
          const events = msgs.map((m) => {
            check(
              nonempty(m?.sender) && nonempty(m.from) && (typeof m.text === 'string' || m.text === null),
              'mensaje incompleto',
            );
            return {
              horaLocal: local(m.created_at, date),
              actor: actors.get(m.sender) ?? 'desconocido',
              emisor: m.sender,
              origen: m.from,
              texto: m.text,
              bloque: r.identificador_unico,
            };
          });
          events.sort((a, b) => a.horaLocal.localeCompare(b.horaLocal));
          check(local(r.fecha_primer_mensaje, date) === events[0].horaLocal, 'inicio inconsistente');
          records++;
          const sig = hash([cut, id, r.canal, r.telefono_canal, events]);
          if (blocks.has(r.identificador_unico)) {
            check(blocks.get(r.identificador_unico) === sig, 'mismo bloque con datos diferentes');
            group.repeats++;
            continue;
          }
          blocks.set(r.identificador_unico, sig);
          if (!group.chats.has(id))
            group.chats.set(id, { idExternoAtom: id, canal: r.canal, eventos: [], bloques: 0, alertas: new Set() });
          const chat = group.chats.get(id);
          if (chat.canal !== r.canal) chat.alertas.add('varios canales');
          chat.bloques++;
          for (const e of events) chat.eventos.push(e);
        } catch (error) {
          throw Error(
            cut + ' línea ' + line + ' · ' + (error instanceof TypeError ? 'estructura inválida' : error.message),
          );
        }
      }
    } finally {
      stream.destroy();
    }
    if (!records) group.emptyFiles++;
  }
  for (const group of groups.values())
    for (const chat of group.chats.values()) {
      chat.eventos.sort((a, b) => a.horaLocal.localeCompare(b.horaLocal));
      const authors = new Set();
      for (const [i, e] of chat.eventos.entries()) {
        if (i && chat.eventos[i - 1].horaLocal === e.horaLocal)
          chat.alertas.add('misma hora, verificar solapamiento');
        if (e.actor === 'humano') authors.add(e.origen);
        if (e.actor === 'desconocido') chat.alertas.add('emisor desconocido');
        if (!e.texto?.trim()) chat.alertas.add('sin texto ni tipo');
      }
      if (authors.size > 1) chat.alertas.add('varios asesores');
    }
  return groups;
}

// Únicamente se imprimen totales. Los datos personales se procesan en memoria.
export function summary(groups) {
  return Array.from(groups.values(), (g) => {
    const chats = [...g.chats.values()];
    const counts = {
      pais: g.country,
      corte: g.date,
      archivosVacios: g.emptyFiles,
      bloques: 0,
      bloquesRepetidosOmitidos: g.repeats,
      hilos: chats.length,
      hilosConVariosBloques: 0,
      mensajes: 0,
      sinTexto: 0,
      avisosPorHilo: {},
    };
    for (const c of chats) {
      counts.bloques += c.bloques;
      counts.hilosConVariosBloques += Number(c.bloques > 1);
      counts.mensajes += c.eventos.length;
      counts.sinTexto += c.eventos.filter((m) => !m.texto?.trim()).length;
      for (const a of c.alertas) counts.avisosPorHilo[a] = (counts.avisosPorHilo[a] ?? 0) + 1;
    }
    return counts;
  });
}

const prefix = 'atom-conversaciones/';

function statusFor(error, stage) {
  if (error?.name === 'AccessDenied') return 'ACCESO_DENEGADO';
  return 'ERROR_' + stage;
}

export async function probe(source, requested, { selectedCountries, onCut, onEmpty, onError } = {}) {
  if (requested)
    check(
      /^\d{4}-\d{2}-\d{2}$/.test(requested) &&
        Number.isFinite(Date.parse(requested)) &&
        new Date(requested).toISOString().startsWith(requested),
      'Fecha inválida',
    );
  const inventory = [];
  let newest = '';
  for (const [slug, pais] of countries) {
    if (selectedCountries && !selectedCountries.includes(pais)) continue;
    const folder = prefix + 'atom-' + slug + '/';
    const item = { pais, files: [] };
    inventory.push(item);
    try {
      for (const file of await source.list(folder)) {
        if (!file.Key?.startsWith(folder)) continue;
        const filename = basename(file.Key);
        const match = /^farmavalue_mensajes_([a-z_]+)_(\d{4})(\d\d)(\d\d)_(\d{12})\.json$/.exec(filename);
        if (!match || match[1] !== slug || file.Key !== folder + filename) continue;
        const date = match.slice(2, 5).join('-');
        if (!Number.isFinite(Date.parse(date)) || !new Date(date).toISOString().startsWith(date)) continue;
        if (date > newest) newest = date;
        item.files.push({ ...file, date, part: Number(match[5]) });
      }
    } catch (error) {
      item.error = statusFor(error, 'LISTADO');
    }
  }
  const date = requested || newest;
  const output = [];
  for (const { pais, files, error } of inventory) {
    const selected = files.filter((f) => f.date === date).sort((a, b) => a.part - b.part);
    const row = { pais, corte: date || null, archivos: selected.length };
    output.push(row);
    if (error) {
      row.estado = error;
      continue;
    }
    if (!selected.length) {
      row.estado = 'SIN_ARCHIVO';
      continue;
    }
    if (selected.some((o, i) => o.part !== i)) {
      row.estado = 'REVISAR_PARTES';
      continue;
    }
    if (
      selected.some((o) => !Number.isSafeInteger(o.Size) || o.Size < 0) ||
      selected.reduce((s, o) => s + o.Size, 0) > 128 * 1024 * 1024
    ) {
      row.estado = 'REVISAR_TAMANO';
      continue;
    }
    let stage = 'LECTURA';
    try {
      const byKey = new Map(selected.map((o) => [o.Key, o]));
      const groups = await preview([...byKey.keys()], async (key) => {
        stage = 'LECTURA';
        const stream = await source.read(byKey.get(key));
        stage = 'FORMATO';
        return stream;
      });
      const [counts] = summary(groups);
      Object.assign(row, counts);
      row.estado = counts.archivosVacios ? 'ARCHIVO_VACIO' : 'LEIDO';
      if (counts.archivosVacios && counts.archivosVacios !== selected.length) {
        row.estado = 'REVISAR_PARTES';
        continue;
      }
      const handle = row.estado === 'LEIDO' ? onCut : onEmpty;
      if (handle) {
        stage = 'INTEGRACION';
        row.integracion = await handle(groups.values().next().value, selected);
      }
    } catch (error) {
      row.estado = statusFor(error, stage);
      if (onError && (stage !== 'FORMATO' || error?.message === 'OBJETO_CAMBIADO')) row.motivo = onError(error);
    }
  }
  return output;
}
