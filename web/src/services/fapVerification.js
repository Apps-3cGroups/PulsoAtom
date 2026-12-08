const dependencies = {
  faltante_agotado: 'asistente_no_registro_faltante_agotado',
  faltante_no_manejado: 'asistente_no_registro_faltante_no_manejado',
};

export function conversationFapResult(conversation, variable) {
  if (conversation.rawModelView || conversation.sourceChanged || conversation.evaluation?.sourceChanged) return null;
  const target = dependencies[variable.id]
    ? conversation.variables.find(v => v.id === dependencies[variable.id]) : variable;
  return target?.enabledInEvaluation && target.result?.integration === 'fap' ? target.result : null;
}

export function fapStatusLabel(result) {
  if (result.status !== 'evaluado') return 'Registro en FAP pendiente de verificar';
  if (result.value === 1) return 'Sin registro en FAP al consultar';
  return result.verification?.cases?.some(item => item.status === 'registrado')
    ? 'Sí registrado en FA Procesos' : 'Sin faltante que verificar';
}
