import ExcelJS from 'exceljs';
import { setImmediate as yieldTurn } from 'node:timers/promises';

export const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const yes = value => value ? 'Sí' : 'No';
const labels = { evaluated: 'Evaluada', partial: 'Evaluación parcial', review_pending: 'Revisión pendiente', pending: 'Pendiente',
  critical: 'Crítico', normal: 'Menor', positive: 'Positivo' };
export function excelText(value) {
  const text = String(value ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '');
  return text.length > 32700 ? `${text.slice(0, 32700)}… [Texto abreviado; ver conversación en Pulso]` : text;
}
const columns = definitions => definitions.map(([header, width = 22, numFmt]) => ({ header, width, style: {
  font: { name: 'Calibri', size: 10 }, alignment: { vertical: 'top' }, ...(numFmt ? { numFmt } : {}),
} }));
const dateColumn = title => [title, 23, 'yyyy-mm-dd hh:mm:ss'];
const conversationColumns = columns([
  ['ID conversación', 22], ['ID externo Atom', 40], ['País', 23], ['Código país', 14], ['ID asesor asignado', 22], ['Asesor asignado', 30], ['Cliente', 30], ['Canal', 18],
  ['Fecha usada por el filtro', 24, 'yyyy-mm-dd'], ['Base de fecha', 20], ['Zona horaria', 27], dateColumn('Inicio local'), dateColumn('Última actividad local'), dateColumn('Inicio UTC'), dateColumn('Última actividad UTC'),
  ['Estado de conversación', 24], ['Estado de evaluación', 26], ['Ambos modelos completos', 26], ['Fuente modificada', 22], ['Flags críticos', 18], ['Flags menores', 18], ['Positivos', 16], ['Flags refutados', 18], ['Flags humanos', 18], ['Flags pendientes', 20],
  ['Flags vigentes', 60], ['ID evaluación', 40], dateColumn('Evaluación UTC'), ['Enlace a Pulso', 32],
]);
const flagColumns = columns([
  ['ID conversación', 22], ['Código país', 14], ['Asesor asignado', 30], ['Código flag', 44], ['Flag', 44], ['Familia', 28], ['Versión', 12], ['ID tipo de flag', 23], ['Tipo de flag', 24], ['Clasificación', 20], ['Método', 18],
  ['Estado del flag', 29], ['Valor automático guardado', 27], ['Flag vigente', 16], ['Origen', 18], ['Motivo automático', 80], ['Evidencia guardada', 100], ['IDs de mensajes', 35],
  ['Revisión humana', 23], ['Comentario de revisión', 70], ['Revisado por', 30], dateColumn('Revisión UTC'), ['Integración', 24], ['Resultado de verificación', 85], ['Referencias de consulta', 50], ['Enlace a Pulso', 32],
]);
const summaryColumns = columns([
  ['País', 23], ['Código país', 14], ['ID asesor asignado', 22], ['Asesor asignado', 30], ['Conversaciones', 20], ['Con evaluación', 20], ['Sin evaluación', 20], ['Ambos modelos completos', 26],
  ['Conversaciones con incidencias', 30], ['% con incidencias sobre evaluadas', 33, '0.0%'], ['Flags críticos', 18], ['Flags menores', 18], ['Positivos', 16], ['Flags refutados', 18], ['Flags humanos', 18], ['Flags pendientes', 20],
]);
const asDate = value => value && Number.isFinite(Date.parse(value)) ? new Date(value) : null;
function localDate(value, timezone) {
  if (!asDate(value)) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value));
  const p = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
}
export function flagExportStatus(v) {
  if (v.kind === 'refuted') return 'Refutado';
  if (v.kind === 'human') return 'Levantado por revisión humana';
  if (v.effective) return 'Detectado';
  if (v.historicalAutomaticFlagVisible) return 'Detección histórica';
  if (v.result.error) return 'Error de evaluación';
  if (v.consensusSuppressed) return 'Sin coincidencia de modelos';
  return v.result.status === 'evaluado' && v.result.value === 0 ? 'No detectado' : 'Pendiente';
}
function verificationText(verification) {
  if (!verification) return '';
  const cases = [...(verification.cases || []), ...(verification.hours?.cases || [])];
  return [verification.reason, ...cases.map(c => [c.productName || c.branchName || c.pair?.requested_product, c.status, c.reason || c.explanation, c.offerStatus].filter(Boolean).join(' · '))].filter(Boolean).join('\n');
}
function references(verification) {
  if (!verification) return '';
  const cases = [...(verification.cases || []), ...(verification.hours?.cases || [])];
  return [...new Set([verification.requestId, ...cases.flatMap(c => [c.requestId, ...(c.requestIds || [])])].filter(Boolean))].join('\n');
}

// Actual XLSX strings remain strings, including text beginning with =, +, - or @.
// Only links constructed from the configured portal origin become hyperlinks.
export async function writeConversationWorkbook({ stream, conversations, metadata, signal, onProgress = () => {}, maxRows = 1048576 }) {
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: true, useSharedStrings: false, zip: { zlib: { level: 1 } } });
  workbook.creator = 'Pulso'; workbook.created = new Date(metadata.generatedAt);
  const summary = workbook.addWorksheet('Resumen por asesor', { views: [{ state: 'frozen', ySplit: 1 }] });
  summary.columns = summaryColumns;
  const header = sheet => {
    sheet.getRow(1).height = 32;
    sheet.getRow(1).eachCell(cell => { cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF157B66' } }; cell.alignment = { wrapText: true, vertical: 'middle' }; });
    sheet.getRow(1).commit();
  };
  header(summary);
  const rollingSheet = (name, definitions) => {
    let sheet, part = 0, rows = 1;
    const finish = () => { if (sheet) { sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows, column: definitions.length } }; sheet.commit(); } };
    const create = () => { sheet = workbook.addWorksheet(part++ ? `${name} ${part}` : name, { views: [{ state: 'frozen', ySplit: 1 }] }); sheet.columns = definitions; rows = 1; header(sheet); };
    create();
    return { add(values) { if (rows >= maxRows) { finish(); create(); } const row = sheet.addRow(values.map(value => typeof value === 'string' ? excelText(value) : value)); row.height = 15; row.commit(); rows++; }, finish };
  };
  const conversationSheet = rollingSheet('Conversaciones', conversationColumns), flagsSheet = rollingSheet('Flags', flagColumns);
  const groups = new Map(); let count = 0, flagCount = 0;
  try {
    for await (const c of conversations) {
      signal?.throwIfAborted();
      const timezone = c.displayTimezone || metadata.timezone;
      const url = new URL(`${metadata.basePath}/conversacion/${encodeURIComponent(c.id)}`, metadata.origin);
      for (const key of ['reviewSelection', 'modelProfileId']) if (metadata.query[key]) url.searchParams.set(key, metadata.query[key]);
      const link = { text: 'Abrir conversación', hyperlink: url.href };
      const marks = c.variables.filter(v => v.classification && v.effective);
      conversationSheet.add([String(c.id), c.sourceId || '', c.countryName, c.country, String(c.agent.id), c.agent.name, c.client.name, c.channel,
        asDate(c.displayDate), c.dateBasis === 'started' ? 'Inicio' : 'Actividad / selección', timezone, localDate(c.startedAt, timezone), localDate(c.activityAt, timezone), asDate(c.startedAt), asDate(c.activityAt),
        c.sourceState || (c.completed ? 'Cerrada' : 'Abierta'), labels[c.evaluationStatus] || (c.evaluated ? 'Evaluada' : 'Pendiente'), yes(c.bothModelsComplete), yes(c.sourceChanged),
        ...[c.p1, c.p2, c.positive, c.refuted, c.human, c.pendingFlags].map(n => c.evaluated ? n : null), marks.map(v => v.name).join('\n'), c.evaluation?.id || '', asDate(c.evaluation?.createdAt), link]);
      const key = JSON.stringify([c.country, c.agent.id]);
      const group = groups.get(key) || { country: c.countryName, code: c.country, id: String(c.agent.id), name: c.agent.name, total: 0, evaluated: 0, complete: 0, incidents: 0, critical: 0, normal: 0, positive: 0, refuted: 0, human: 0, pending: 0 };
      group.total++; group.evaluated += Number(c.evaluated); group.complete += Number(c.bothModelsComplete); group.incidents += Number(c.p1 > 0 || c.p2 > 0);
      for (const [field, value] of [['critical', c.p1], ['normal', c.p2], ['positive', c.positive], ['refuted', c.refuted], ['human', c.human], ['pending', c.pendingFlags]]) group[field] += value || 0;
      groups.set(key, group);
      for (const v of marks) {
        const reviewedEvidence = v.review?.evidence;
        const evidence = [...(v.result.evidence || []), ...(Array.isArray(reviewedEvidence) ? reviewedEvidence : reviewedEvidence ? [reviewedEvidence] : [])];
        const review = v.review || v.verdict;
        const type = metadata.flagTypes.find(t => t.id === v.flagTypeId) || v.flagTypeSnapshot;
        flagsSheet.add([String(c.id), c.country, c.agent.name, v.id, v.name, v.family, v.version, v.flagTypeId, type?.name || labels[v.classification], labels[v.classification], v.method,
          flagExportStatus(v), typeof v.result.value === 'number' ? v.result.value : null, yes(v.effective), v.origin === 'human' ? 'Revisión humana' : 'Sistema', v.result.reason || '',
          evidence.map(e => e.quote).join('\n'), [...new Set(evidence.map(e => e.messageId))].join(', '), review?.action || review?.outcome || '', review?.comment || '', review?.authorName || '', asDate(review?.createdAt),
          v.result.integration || '', verificationText(v.result.verification), references(v.result.verification), link]);
        flagCount++;
      }
      count++; onProgress({ processed: count, flags: flagCount });
      if (count % 25 === 0) await yieldTurn(undefined, { signal });
    }
    for (const g of [...groups.values()].sort((a, b) => a.code.localeCompare(b.code) || a.name.localeCompare(b.name, 'es'))) {
      summary.addRow([g.country, g.code, g.id, g.name, g.total, g.evaluated, g.total - g.evaluated, g.complete, g.incidents, g.evaluated ? g.incidents / g.evaluated : null,
        g.critical, g.normal, g.positive, g.refuted, g.human, g.pending].map(value => typeof value === 'string' ? excelText(value) : value)).commit();
    }
    summary.autoFilter = { from: { row: 1, column: 1 }, to: { row: groups.size + 1, column: summaryColumns.length } }; summary.commit();
    conversationSheet.finish(); flagsSheet.finish();
    const info = rollingSheet('Criterios', columns([['Campo', 38], ['Valor / explicación', 110]]));
    info.add(['Generado (UTC)', metadata.generatedAt]); info.add(['Conversaciones exportadas', count]); info.add(['Flags detectados y vigentes', flagCount]);
    info.add(['Vista', metadata.search ? 'Búsqueda de conversaciones' : 'Histórico de conversaciones']);
    for (const [key, value] of Object.entries(metadata.filters)) info.add([key, String(value)]);
    info.add(['Alcance', 'Todas las conversaciones que coinciden con los filtros al iniciar la exportación, en el orden del listado. La paginación no limita el archivo.']);
    info.add(['Detalle de flags', 'La hoja Flags contiene únicamente los flags detectados y vigentes de cada conversación seleccionada, incluidos los positivos y los levantados por revisión humana. El filtro de flag selecciona conversaciones.']);
    info.add(['Asesor asignado', 'Agrupación por el asesor asignado en Atom. No atribuye automáticamente cada hallazgo al autor de un mensaje cuando participaron varias personas.']);
    info.add(['Pendientes', 'Una conversación sin evaluación conserva sus contadores vacíos. Un resultado pendiente o sin consenso no equivale a un flag descartado.']);
    info.add(['Con evaluación', 'Tiene una evaluación guardada; puede ser parcial. La columna Ambos modelos completos muestra la cobertura completa.']);
    info.add(['% con incidencias', 'Conversaciones con flags críticos o menores vigentes divididas entre conversaciones con evaluación. Sin evaluaciones, el porcentaje queda vacío.']);
    info.add(['Flags vigentes', 'Respeta el resultado operativo y las revisiones humanas del portal. Los no detectados, pendientes, errores, resultados sin consenso, refutados e históricos no vigentes no generan filas en la hoja Flags.']);
    info.add(['Valor automático guardado', 'Valor original de la evaluación. Para analizar incidencias usa Estado del flag y Flag vigente, que consideran consenso y revisión humana.']);
    info.add(['Datos disponibles', 'Datos y evidencias ya guardados en Pulso/Atom. No ejecuta modelos, OneLake ni el API de horarios. El ID externo Atom identifica la conversación.']);
    info.add(['Textos extensos', 'Los textos que exceden la capacidad de una celda se identifican como abreviados; el enlace abre la información en Pulso.']);
    info.add(['Fechas', 'Las horas locales usan la zona indicada en cada conversación. Las columnas UTC conservan una referencia común.']);
    info.finish(); signal?.throwIfAborted(); await workbook.commit();
    return { conversations: count, flags: flagCount };
  } catch (error) { stream.destroy(); throw error; }
}
