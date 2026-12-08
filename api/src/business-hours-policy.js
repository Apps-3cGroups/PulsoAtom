export const BUSINESS_HOURS_POLICY_VERSION = 1;
export const BUSINESS_HOURS_SOURCE = 'dbpqiygwlvvnhg.tblSucursales';
// These are source IDs, not Atom country IDs. Validate both ID and unit.
export const businessHoursCountries = Object.freeze({
  HN: { id: 4, unit: 'FA' }, SV: { id: 5, unit: 'FE' }, GT: { id: 3, unit: 'FG' },
  PA: { id: 8, unit: 'FP' }, NI: { id: 6, unit: 'FV' }, CR: { id: 7, unit: 'CR' },
  MX: { id: 2, unit: 'FM' }, DO: { id: 9, unit: 'FD' },
});
export const normalizeBranchText = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
export const businessHoursReasons = {
  pendiente: 'Pendiente de consultar el horario de la sucursal después de la evaluación general.',
  sin_horarios: 'No se identificaron afirmaciones de horarios del asistente para verificar.',
  sin_sucursal: 'No se identificó una sucursal de forma inequívoca en el mensaje o su contexto inmediato.',
  sucursal_ambigua: 'Se mencionan varias sucursales y no se puede asociar el horario a una sola.',
  pais_distinto: 'El código de sucursal no corresponde al país de la conversación.',
  horario_incompleto: 'La fuente no contiene apertura y cierre válidos.',
  horario_ambiguo: 'El horario de la fuente requiere validación: no se infiere PM, atención nocturna ni 24 horas.',
  horario_mencionado_ambiguo: 'El mensaje no permite identificar una hora inequívoca con AM/PM o formato de 24 horas.',
  alcance_especial: 'Se menciona un día, fecha, excepción o condición; la fuente solo contiene un horario general actual.',
  sucursal_no_comercial: 'El registro corresponde a un área administrativa, bodega o atención central, no a una sucursal de venta identificada.',
  consulta_incompleta: 'La consulta no confirmó país, sucursal, referencia o cobertura completa.',
  error_de_consulta: 'No se pudo consultar el catálogo de horarios. El caso queda pendiente.',
  pais_sin_configurar: 'El país no tiene una fuente de horarios configurada.',
  limite_de_horarios: 'La conversación supera el límite de horarios por verificación.',
  coincide: 'El horario informado coincide con el horario general actual de la sucursal.',
  diferencia: 'El horario informado difiere del horario general actual de la sucursal.',
};
export const hoursReason = code => businessHoursReasons[code] || businessHoursReasons.consulta_incompleta;

export function sourceClock(value) {
  const m = String(value ?? '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)(?::00)?$/);
  return m ? `${m[1]}:${m[2]}` : null;
}
export function branchHoursQuality(branch) {
  const scope = businessHoursCountries[branch.country];
  if (!scope || branch.countryId !== scope.id || branch.unit !== scope.unit || !branch.id) return 'consulta_incompleta';
  if (!branch.active || branch.administrative !== false || !new RegExp(`^${scope.unit}\\d{2,4}$`).test(branch.code || '')
    || /\b(?:administrativa|administrativo|administracion|informatica|bodega|cedis|call center|contact center|contac center)\b/.test(normalizeBranchText(branch.name))) return 'sucursal_no_comercial';
  const open = sourceClock(branch.rawOpening), close = sourceClock(branch.rawClosing);
  if (!open || !close) return 'horario_incompleto';
  // Mixed 12/24-hour source values were observed. Do not manufacture a PM value.
  if (close <= '12:59' || open >= close || open >= '13:00' || open < '05:00') return 'horario_ambiguo';
  return null;
}
