export const SUBSTITUTION_POLICY_VERSION = 1;
export const substitutionIndicators = Object.freeze({
  sustituto_aplicable: { type: 'Flag', method: 'IA + código', field: 'applicable' },
  sustituto_aplicable_no_ofrecido: { type: 'Calculado', method: 'Cálculo', field: 'omitted' },
  sustituto_marca_propia_aplicable: { type: 'Flag', method: 'IA + código', field: 'ownBrandApplicable' },
  sustituto_marca_propia_aplicable_no_ofrecido: { type: 'Calculado', method: 'Cálculo', field: 'ownBrandOmitted' },
});
export const isSubstitutionIndicator = id => Object.hasOwn(substitutionIndicators, id);
export const supportsSubstitutionIndicator = v => isSubstitutionIndicator(v.id) && v.phase === 2
  && v.type === substitutionIndicators[v.id].type && v.method === substitutionIndicators[v.id].method;
export const substitutionAvailabilityReason = 'Verificación automática del sustituto declarado en OneLake al terminar la evaluación general. La omisión requiere acuerdo de ambos modelos y contexto suficiente. La marca propia proviene del catálogo del sustituto.';
export const substitutionReasons = {
  pendiente: 'Pendiente de verificar sustitutos después de la evaluación general.',
  sin_productos: 'No se identificó un producto pedido por el cliente y reconocido por ambos modelos.',
  producto_ambiguo: 'El nombre corresponde a varias presentaciones o productos; no se elige uno por aproximación.',
  sin_coincidencia: 'No se encontró un producto activo inequívoco en el catálogo del país.',
  consulta_incompleta: 'La respuesta de OneLake está incompleta o no corresponde a este país.',
  relacion_inconsistente: 'El código y la declaración del sustituto son inconsistentes en OneLake.',
  destino_sin_validar: 'El sustituto declarado no se pudo validar como un producto único y activo del mismo país.',
  marca_sin_identificar: 'OneLake no permite confirmar si el sustituto es de marca propia.',
  sin_sustituto: 'El catálogo actual declara que este producto no tiene sustituto.',
  aplicable: 'El catálogo actual declara un sustituto activo para este producto.',
  oferta_verificada: 'Ambos modelos detectaron una oferta y su evidencia identifica al sustituto declarado.',
  no_ofrecido: 'Ambos modelos indican que no se ofreció un sustituto; el catálogo declara uno aplicable.',
  oferta_sin_validar: 'Se detectó una oferta, pero no se pudo confirmar que corresponda al sustituto declarado.',
  modelos_sin_acuerdo: 'Los modelos discrepan o no tienen una conclusión verificable sobre la oferta.',
  contexto_incompleto: 'La conversación abierta, multimedia o con emisores sin identificar no permite confirmar una omisión.',
  mencion_sin_validar: 'El asistente menciona términos del sustituto; se requiere revisión para confirmar si lo ofreció.',
  no_marca_propia: 'El sustituto declarado está clasificado como Otros en OneLake.',
  error_de_consulta: 'No se pudo consultar OneLake; la verificación queda sin evaluar.',
  pais_sin_configurar: 'El país no tiene una unidad de OneLake configurada.',
  limite_productos: 'La conversación supera el límite de productos de una verificación automática.',
};
export function pendingSubstitutionResult(variable, reason = substitutionReasons.pendiente) {
  return { variableId: variable.id, method: variable.method, status: 'no_evaluado', value: null, evidence: [],
    integration: 'onelake-substitution', codeRule: 'pulso-declared-substitution-v1', reason,
    comparison: { codeOnly: true, cells: [], label: 'Sustituto declarado en OneLake' } };
}
