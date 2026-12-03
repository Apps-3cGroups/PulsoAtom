// These two hybrid indicators use verified external records, never an AI vote
// about whether a person entered data in another system.
export const fapIndicators = Object.freeze({
  asistente_no_registro_faltante_agotado: { type: 'agotado', dependency: 'faltante_agotado' },
  asistente_no_registro_faltante_no_manejado: { type: 'no_manejado', dependency: 'faltante_no_manejado' },
});
export const isFapIndicator = id => Object.hasOwn(fapIndicators, id);
export const supportsFapIndicator = variable => isFapIndicator(variable.id)
  && variable.phase === 2 && variable.method === 'IA + código' && variable.type === 'Flag';
export const fapAvailabilityReason = 'Verificación en FA Procesos para Honduras. Requiere un asesor vinculado y un producto identificado. Una omisión exige 48 horas cumplidas y cobertura de BI confirmada; sin esos datos queda pendiente.';
export function pendingFapResult(variable, country, reason) {
  return { variableId: variable.id, method: variable.method, status: 'no_evaluado', value: null,
    evidence: [], integration: 'fap', codeRule: `pulso-fap-v1:${variable.id}`,
    reason: reason || (country === 'HN' ? 'Pendiente de verificar el registro en FA Procesos.'
      : 'La verificación en FA Procesos está disponible por ahora para Honduras.'),
    comparison: { codeOnly: true, label: 'Verificación en FA Procesos · sin votos de IA', cells: [] } };
}
