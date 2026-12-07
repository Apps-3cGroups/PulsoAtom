// These two hybrid indicators use verified external records, never an AI vote
// about whether a person entered data in another system.
export const fapIndicators = Object.freeze({
  asistente_no_registro_faltante_agotado: { type: 'agotado', dependency: 'faltante_agotado' },
  asistente_no_registro_faltante_no_manejado: { type: 'no_manejado', dependency: 'faltante_no_manejado' },
});
export const isFapIndicator = id => Object.hasOwn(fapIndicators, id);
export const supportsFapIndicator = variable => isFapIndicator(variable.id)
  && variable.phase === 2 && variable.method === 'IA + código' && variable.type === 'Flag';
export const fapAvailabilityReason = 'Verificación automática en FA Procesos al terminar la evaluación, sin espera de 48 horas. Requiere un asesor vinculado, un producto identificado y el alcance del país configurado. El resultado corresponde a los datos disponibles al consultar.';
export function pendingFapResult(variable, country, reason) {
  return { variableId: variable.id, method: variable.method, status: 'no_evaluado', value: null,
    evidence: [], integration: 'fap', codeRule: `pulso-fap-v1:${variable.id}`,
    reason: reason || 'Pendiente de verificar el registro en FA Procesos con el usuario vinculado del país.',
    comparison: { codeOnly: true, label: 'Verificación en FA Procesos · sin votos de IA', cells: [] } };
}
