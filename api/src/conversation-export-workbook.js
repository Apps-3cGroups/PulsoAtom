import ExcelJS from 'exceljs';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { AppError } from './errors.js';

export const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const isExportableFlag = flag => flag.effective === true && ['critical', 'normal', 'positive'].includes(flag.classification);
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
  ['Estado de conversación', 24], ['Estado de evaluación', 26], ['Ambos modelos completos', 26], ['Fuente modificada', 22],
  ['ID evaluación', 40], dateColumn('Evaluación UTC'), ['Enlace a Pulso', 32], dateColumn('Exportado UTC'),
  ['ID asesor de atención', 23], ['Asesor de atención', 30], ['Origen del asesor', 30],
]);
const customerColumns = columns([['Número de identidad', 25, '@'], ['Celular', 22, '@'], ['Correo electrónico', 40, '@']]);
const flagColumns = columns([
  ['Código flag', 44], ['Flag', 44], ['Familia', 28], ['Versión flag', 14], ['ID tipo de flag', 23], ['Tipo de flag', 24], ['Clasificación', 20], ['Método', 18],
  ['Estado del flag', 29], ['Valor automático guardado', 27], ['Flag vigente', 16], ['Origen', 18], ['Motivo automático', 80], ['Evidencia guardada', 100], ['IDs de mensajes', 35],
  ['Revisión humana', 23], ['Comentario de revisión', 70], ['Revisado por', 30], dateColumn('Revisión UTC'), ['Integración', 24], ['Resultado de verificación', 85], ['Referencias de consulta', 50],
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
  const sheet = workbook.addWorksheet('Conversaciones', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = [...conversationColumns, ...(metadata.includeCustomer ? customerColumns : []), ...flagColumns];
  sheet.getRow(1).height = 32;
  sheet.getRow(1).eachCell(cell => { cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF157B66' } }; cell.alignment = { wrapText: true, vertical: 'middle' }; });
  sheet.getRow(1).commit();
  let rows = 1, count = 0, flagCount = 0;
  const add = values => {
    if (rows >= maxRows) throw new AppError(422, 'El resultado supera el límite de filas de una hoja de Excel. Reduce el período o filtra por país y vuelve a exportar.', 'EXPORT_ROW_LIMIT');
    const row = sheet.addRow(values.map(value => typeof value === 'string' ? excelText(value) : value));
    row.height = 15; row.commit(); rows++;
  };
  try {
    for await (const c of conversations) {
      signal?.throwIfAborted();
      const marks = c.variables.filter(isExportableFlag);
      if (!marks.length) continue;
      const timezone = c.displayTimezone || metadata.timezone;
      const url = new URL(`${metadata.basePath}/conversacion/${encodeURIComponent(c.id)}`, metadata.origin);
      for (const key of ['reviewSelection', 'modelProfileId']) if (metadata.query[key]) url.searchParams.set(key, metadata.query[key]);
      const link = { text: 'Abrir conversación', hyperlink: url.href };
      const inferred = c.agent.origin === 'last_response';
      const identified = c.agent.id !== 'sin-asesor';
      const conversationValues = [String(c.id), c.sourceId || '', c.countryName, c.country, inferred ? null : String(c.agent.id), inferred ? null : c.agent.name, c.client.name, c.channel,
        asDate(c.displayDate), c.dateBasis === 'started' ? 'Inicio' : 'Actividad / selección', timezone, localDate(c.startedAt, timezone), localDate(c.activityAt, timezone), asDate(c.startedAt), asDate(c.activityAt),
        c.sourceState || (c.completed ? 'Cerrada' : 'Abierta'), labels[c.evaluationStatus] || (c.evaluated ? 'Evaluada' : 'Pendiente'), yes(c.bothModelsComplete), yes(c.sourceChanged),
        c.evaluation?.id || '', asDate(c.evaluation?.createdAt), link, asDate(metadata.generatedAt),
        identified ? String(c.agent.id) : null, identified ? c.agent.name : null,
        inferred ? 'Última respuesta humana' : identified ? 'Asignación de Atom' : 'Sin identificar'];
      if (metadata.includeCustomer) conversationValues.push(c.customerData?.identity?.value ?? null,
        c.customerData?.mobile?.value ?? null, c.customerData?.email?.value ?? null);
      for (const v of marks) {
        const reviewedEvidence = v.review?.evidence;
        const evidence = [...(v.result.evidence || []), ...(Array.isArray(reviewedEvidence) ? reviewedEvidence : reviewedEvidence ? [reviewedEvidence] : [])];
        const review = v.review || v.verdict;
        const type = metadata.flagTypes.find(t => t.id === v.flagTypeId) || v.flagTypeSnapshot;
        add([...conversationValues, v.id, v.name, v.family, v.version, v.flagTypeId, type?.name || labels[v.classification], labels[v.classification], v.method,
          flagExportStatus(v), typeof v.result.value === 'number' ? v.result.value : null, yes(v.effective), v.origin === 'human' ? 'Revisión humana' : 'Sistema', v.result.reason || '',
          evidence.map(e => e.quote).join('\n'), [...new Set(evidence.map(e => e.messageId))].join(', '), review?.action || review?.outcome || '', review?.comment || '', review?.authorName || '', asDate(review?.createdAt),
          v.result.integration || '', verificationText(v.result.verification), references(v.result.verification)]);
        flagCount++;
      }
      count++; onProgress({ processed: count, flags: flagCount });
      if (count % 25 === 0) await yieldTurn(undefined, { signal });
    }
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: rows, column: sheet.columns.length } };
    sheet.commit(); signal?.throwIfAborted(); await workbook.commit();
    return { conversations: count, flags: flagCount, rows: rows - 1 };
  } catch (error) { stream.destroy(); throw error; }
}
