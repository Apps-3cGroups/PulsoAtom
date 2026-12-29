const dependencies = {
  faltante_agotado: 'asistente_no_registro_faltante_agotado',
  faltante_no_manejado: 'asistente_no_registro_faltante_no_manejado',
};

export function fapSimilarityLabel(similarity) {
  if (!similarity) return null;
  const labels = {
    nombre_y_presentacion_coinciden: 'Coinciden el nombre y los detalles indicados del producto.',
    escritura_parecida_requiere_revision: 'Nombre parecido; requiere confirmar que sea el mismo producto.',
    nombre_o_presentacion_incompleta: 'Faltan detalles para confirmar el mismo producto o presentación.',
    formato_numerico_ambiguo: 'La escritura de las cantidades es ambigua; requiere revisión.',
    concentracion_o_presentacion_distinta: 'Descartado: concentración o presentación distinta.',
  };
  return labels[similarity.reason] || 'Coincidencia pendiente de revisión.';
}

export function conversationFapResult(conversation, variable) {
  if (conversation.rawModelView || conversation.sourceChanged || conversation.evaluation?.sourceChanged) return null;
  const target = dependencies[variable.id]
    ? conversation.variables.find(v => v.id === dependencies[variable.id]) : variable;
  return target?.enabledInEvaluation && target.result?.integration === 'fap' ? target.result : null;
}

const pendingLabels = {
  en_cola: 'FAP · En cola',
  procesando: 'FAP · Verificación en curso',
  reintento: 'FAP · Reintento programado',
  evaluacion_incompleta: 'FAP · Falta evidencia de la evaluación',
  sin_asesor: 'FAP · Sin asesor humano identificado',
  vinculo_de_fa_sin_verificar: 'FAP · Falta vincular al asesor',
  mapeo_ambiguo: 'FAP · Revisar el vínculo del asesor',
  nombre_del_faltante_sin_identificar: 'FAP · Falta identificar el producto',
  producto_contextual_por_revisar: 'FAP · Confirmar el producto',
  deteccion_sin_consenso: 'FAP · Los modelos no coinciden',
  datos_de_consulta_incompletos: 'FAP · Respuesta incompleta',
  consulta_truncada: 'FAP · Consulta incompleta',
  consulta_sin_referencia: 'FAP · Consulta sin referencia',
  error_de_consulta: 'FAP · Falló la consulta',
  fuera_de_retencion: 'FAP · Fuera del período disponible',
  coincidencia_automatica_por_revisar: 'FAP · Revisar posibles coincidencias',
  unidad_del_pais_sin_configurar: 'FAP · Falta configurar el país',
  evidencia_desactualizada: 'FAP · Revalidar el vínculo o la evidencia',
  sin_verificacion: 'FAP · Sin verificación vigente',
};

export function fapStatusLabel(result, fallback = 'Registro en FAP pendiente de verificar') {
  if (result.status !== 'evaluado') return pendingLabels[result.pendingCode] || fallback;
  if (result.value === 1) return 'Sin registro en FAP al consultar';
  return result.verification?.cases?.some(item => item.status === 'registrado')
    ? 'Sí registrado en FA Procesos' : 'Sin faltante que verificar';
}
