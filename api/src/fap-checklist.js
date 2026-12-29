import { sourceFingerprint } from './evaluation-context.js';
import { fapIndicators, pendingFapResult } from './fap-indicators.js';
import { visibleFapChecks } from './fap-shortage-pilot.js';
import { immediateFapReason } from './fap-policy.js';
import { hasIdentifiedFapProductScope } from './services/fap-product-name.js';
import { validFapSimilarityDecision } from './services/fap-product-similarity.js';

const hour = 3600000;
const reasons = {
  en_cola: 'La verificación está en cola. Actualiza la conversación en unos momentos.',
  procesando: 'Pulso está verificando el faltante. Actualiza la conversación en unos momentos.',
  reintento: 'La consulta anterior no se completó. Pulso tiene un reintento programado.',
  producto_contextual_por_revisar: 'Confirma el nombre o la presentación del producto antes de atribuir una omisión.',
  nombre_del_faltante_sin_identificar: 'Falta identificar un único producto para verificarlo en FA Procesos.',
  vinculo_de_fa_sin_verificar: 'Falta confirmar el vínculo entre el autor del mensaje y el usuario de FA Procesos.',
  ventana_abierta: 'El plazo de 48 horas para registrar el faltante sigue abierto.',
  nombre_sin_coincidencia: 'No hubo coincidencias por nombre; eso no confirma una omisión.',
  cobertura_de_bi_sin_confirmar: 'Falta confirmar la cobertura completa de BI para la ventana de 48 horas.',
  error_de_consulta: 'La consulta a FA Procesos falló; el indicador sigue pendiente.',
  consulta_truncada: 'La consulta a FA Procesos está incompleta; el indicador sigue pendiente.',
  coincidencia_automatica_por_revisar: 'Hay coincidencias posibles; confirma el producto y el registro en la verificación de FA Procesos.',
  unidad_del_pais_sin_configurar: 'Falta configurar el alcance de FA Procesos para este país.',
  datos_de_consulta_incompletos: 'La respuesta de FA Procesos tiene datos incompletos; vuelve a verificar el caso.',
  deteccion_sin_consenso: 'Los modelos no coinciden en este faltante; requiere revisión antes de verificar el registro.',
  fuera_de_retencion: 'La fecha del faltante está fuera de los días disponibles en OneLake.',
  hora_de_ingreso_sin_verificar: 'La fecha del faltante no tiene una hora verificable.',
  mapeo_ambiguo: 'El usuario de FA Procesos coincide con otro país en la misma unidad; falta confirmar el vínculo.',
  consulta_sin_referencia: 'La consulta no devolvió una referencia verificable; el resultado sigue pendiente.',
};
const text = value => typeof value === 'string' && !!value.trim();
const pendingReason = row => reasons[row?.reason] || (row && row.status !== 'pendiente'
  ? 'La evidencia o el vínculo de FA cambió o está incompleto. Vuelve a verificar el caso.'
  : 'Pendiente de verificar todos los productos y mensajes del faltante en FA Procesos.');

// A persisted decision must still refer to this source, author mapping, model
// evidence and product scope. Do not turn missing or stale records into zeros.
function proven(row, type, mappings, country) {
  if (!hasIdentifiedFapProductScope(row.scope) || !validFapSimilarityDecision(row)) return false;
  const mapping = mappings.find(m => m.id === row.mappingId);
  if (!mapping?.active || mapping.country !== country || mapping.version !== row.mappingVersion
    || mapping.faUsername !== row.faUsername || String(mapping.atomAdvisorId) !== String(row.atomAdvisorId)) return false;
  const start = Date.parse(row.reportedAt), checked = Date.parse(row.checkedAt);
  if (row.policyVersion === 2) {
    if (row.country !== country || !Number.isFinite(start) || !Number.isFinite(checked) || checked < start
      || !text(row.requestId) || !text(row.scope?.unit)
      || row.query?.complete !== true || Date.parse(row.query.from) !== start || Date.parse(row.query.through) !== checked
      || !Number.isInteger(row.query.matchCount) || (row.origin === 'automatic' && !row.agreed)) return false;
    if (row.status === 'registrado') {
      const entered = Date.parse(row.enteredAt);
      return row.query.matchCount > 0 && text(row.recordId) && text(row.report?.branch)
        && Number.isFinite(entered) && entered >= start && entered <= checked;
    }
    return row.status === 'omision_confirmada' && row.query.matchCount === 0
      && row.flagId === Object.keys(fapIndicators).find(id => fapIndicators[id].type === type);
  }
  // Historical decisions retain their original 48-hour policy and HN scope.
  if (country !== 'HN') return false;
  const end = start + 48 * hour;
  if (!Number.isFinite(start) || !Number.isFinite(checked) || Date.parse(row.deadline) !== end
    || checked < start || !text(row.requestId) || !text(row.scope?.unit)
    || (!text(row.scope.regionalProductCode) && !text(row.scope.productLookup))) return false;
  if (row.status === 'registrado') {
    const entered = Date.parse(row.enteredAt);
    return text(row.recordId) && text(row.report?.branch || row.scope.branch)
      && Number.isFinite(entered) && entered >= start && entered <= end && entered <= checked
      && (row.origin !== 'automatic' || row.agreed === true);
  }
  const coverage = row.coverage;
  const publishedThrough = Math.floor((checked - 6 * hour) / (24 * hour)) * 24 * hour + 6 * hour;
  return row.status === 'omision_confirmada' && row.origin !== 'automatic'
    && row.flagId === Object.keys(fapIndicators).find(id => fapIndicators[id].type === type)
    && text(row.scope.regionalProductCode) && text(coverage?.reference)
    && coverage.type === type && coverage.unit === row.scope.unit
    && (!coverage.branch || coverage.branch === row.scope.branch)
    && checked >= end && end < publishedThrough
    && Date.parse(coverage.from) <= start && Date.parse(coverage.through) >= end
    && Date.parse(coverage.through) <= publishedThrough;
}

export function fapChecklistResult({ variable, conversation, evaluation, checks = [], openChecks = [], mappings = [] }) {
  const pending = (reason, pendingCode = 'evaluacion_incompleta') => ({ ...pendingFapResult(variable, conversation.country, reason), pendingCode });
  if (!evaluation || evaluation.sourceHash !== sourceFingerprint(conversation)) {
    return pending('Hace falta una evaluación de la versión actual de la conversación antes de verificar FAP.');
  }
  const { type, dependency } = fapIndicators[variable.id];
  const base = evaluation.results.find(r => r.variableId === dependency);
  const cells = base?.comparison?.cells || [];
  const usable = cells.filter(c => c.identityVerified && c.sourceHash === evaluation.sourceHash
    && !c.error && !c.result?.error && !c.result?.codeRule && c.result?.status === 'evaluado');
  // Publish only decisions tied to the current conversation evidence. A stale
  // mapping or incomplete response must not expose a registered badge/record.
  const verification = rows => ({ source: 'fap', caseIds: rows.map(r => r.id),
    requestIds: [...new Set(rows.map(r => r.requestId).filter(Boolean))],
    checkedAt: rows.map(r => r.checkedAt).filter(Boolean).sort().at(-1) || null,
    cases: rows.map(row => {
      const confirmed = proven(row, type, mappings, conversation.country);
      const message = conversation.messages.find(m => m.id === row.messageId);
      return { id: row.id, ...(!confirmed && { pendingCode: row.status === 'pendiente' ? row.reason : 'evidencia_desactualizada' }), status: confirmed ? row.status : 'pendiente',
        reason: confirmed ? row.policyVersion === 2 ? immediateFapReason(row.status)
          : `Verificación histórica dentro del plazo de 48 horas: ${row.status === 'registrado' ? 'registro confirmado' : 'omisión confirmada'}.`
          : pendingReason(row),
        origin: row.origin, policyVersion: row.policyVersion,
        messageId: message.id, quote: message.text, reportedAt: row.reportedAt,
        checkedAt: row.checkedAt, requestId: row.requestId,
        productName: row.scope?.productLookup || row.scope?.productName || null,
        productLookup: row.scope?.productLookup || null,
        ...(confirmed ? { faUsername: row.faUsername, unit: row.scope?.unit,
          productCode: row.scope?.regionalProductCode,
          ...(row.status === 'registrado' ? { recordId: row.recordId, enteredAt: row.enteredAt,
            matching: row.matching,
            productName: row.report?.product || row.scope?.productName || row.scope?.productLookup,
            branch: row.report?.branch || row.scope?.branch } : {}) } : {}) };
    }) });
  const finish = (value, reason, rows = []) => ({ ...pending(), status: 'evaluado', value, reason,
    evidence: value === 1 ? [...new Map(rows.map(row => {
      const message = conversation.messages.find(m => m.id === row.messageId);
      return [message.id, { messageId: message.id, quote: message.text }];
    })).values()] : [],
    verification: verification(rows) });
  if (cells.length === 2 && usable.length === 2 && new Set(usable.map(c => `${c.provider}:${c.model}`)).size === 2
    && usable.every(c => c.result.value === 0)) {
    return finish(0, 'Ambos modelos descartaron este tipo de faltante; no hay una omisión de registro que verificar.');
  }
  const positive = usable.filter(c => c.result.value === 1);
  const messageIds = [...new Set(positive.flatMap(c => c.result.evidence || []).map(e => e.messageId))];
  if (!messageIds.length) return pending('La detección del faltante todavía no tiene evidencia suficiente para verificar su registro.');
  const messages = conversation.messages.filter(m => messageIds.includes(m.id) && m.actor === 'humano');
  if (messages.length !== messageIds.length) return pending('La verificación requiere identificar al asesor humano que informó el faltante.', 'sin_asesor');
  const evaluationIds = new Set(cells.map(c => c.evaluationId).filter(Boolean));
  const rows = visibleFapChecks(checks.filter(row => row.type === type && row.conversationId === conversation.id
    && row.documentId === conversation.sourceDocumentId && row.sourceHash === evaluation.sourceHash
    && messages.some(m => m.id === row.messageId && m.timestamp === row.reportedAt)
    && row.evaluationIds?.some(id => evaluationIds.has(id))));
  const confirmed = rows.filter(row => proven(row, type, mappings, conversation.country));
  const omissions = confirmed.filter(row => row.status === 'omision_confirmada');
  if (omissions.length) return { ...finish(1, omissions.some(row => row.policyVersion === 2) ? immediateFapReason('omision_confirmada')
    : 'FA Procesos no tiene el registro del faltante dentro de las 48 horas. La consulta y la cobertura completa de BI están confirmadas.', omissions),
    verification: verification(rows) };
  if (rows.length && confirmed.length === rows.length && rows.every(row => row.status === 'registrado')
    && messageIds.every(id => rows.some(row => row.messageId === id))) {
    return finish(0, confirmed.some(row => row.policyVersion === 2) ? immediateFapReason('registrado')
      : 'Los faltantes detectados tienen registros verificados en FA Procesos dentro de las 48 horas.', confirmed);
  }
  const unresolved = rows.find(row => !confirmed.includes(row));
  const open = openChecks.find(check => check.conversationId === conversation.id && check.type === type
    && check.sourceHash === evaluation.sourceHash && check.documentId === conversation.sourceDocumentId
    && messageIds.includes(check.messageId) && evaluationIds.size === 2 && check.evaluationIds?.length === 2
    && [...evaluationIds].every(id => check.evaluationIds.includes(id))
    && !rows.some(r => r.messageId === check.messageId && r.origin === 'manual'));
  const code = open?.stage || (unresolved ? unresolved.status === 'pendiente' ? unresolved.reason : 'evidencia_desactualizada'
    : usable.length < 2 ? 'evaluacion_incompleta' : positive.length < 2 ? 'deteccion_sin_consenso' : 'sin_verificacion');
  return { ...pending(reasons[code] || pendingReason(unresolved), code), verification: verification(rows) };
}
