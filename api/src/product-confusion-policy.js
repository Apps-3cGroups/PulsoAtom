export const PRODUCT_CONFUSION_FLAG = 'asistente_confundio_producto';
export const PRODUCT_CONFUSION_POLICY_VERSION = 1;
export const isProductConfusionIndicator = id => id === PRODUCT_CONFUSION_FLAG;
export const supportsProductConfusionIndicator = v => isProductConfusionIndicator(v.id)
  && v.phase === 2 && v.type === 'Flag' && v.method === 'IA + código';
export const productConfusionAvailability = 'Compara el producto solicitado y el respondido con el catálogo actual de OneLake del mismo país. Requiere acuerdo de ambos modelos sobre los mensajes y productos. Una alternativa explícita no es una confusión; datos ambiguos quedan pendientes.';
export const productConfusionReasons = {
  pendiente: 'Pendiente de verificar el producto solicitado y el respondido en OneLake.',
  sin_pares: 'No hay pares de solicitud y respuesta identificados por ambos modelos.',
  contexto_ambiguo: 'No se puede relacionar con seguridad esta respuesta con la solicitud o distinguirla de una alternativa.',
  producto_ambiguo: 'El catálogo no identifica un único producto activo para cada mención.',
  consulta_incompleta: 'La consulta no tiene evidencia completa del mismo país.',
  error_de_consulta: 'La consulta a OneLake falló; la comparación queda pendiente.',
  modelos_sin_acuerdo: 'Los modelos no coinciden en todos los intercambios; no se puede descartar una confusión global.',
  diferencia: 'El asesor respondió sobre un producto distinto al solicitado sin presentarlo como alternativa.',
  coincide: 'El producto solicitado y el respondido corresponden al mismo registro del catálogo.',
  alternativa: 'El asesor presentó explícitamente una alternativa. Este intercambio no confirma una confusión de producto.',
  identidad_inconsistente: 'Los códigos o características del catálogo no permiten confirmar una identidad única.',
  pais_sin_configurar: 'El país no tiene una unidad de OneLake configurada.',
};
export function pendingProductConfusionResult(variable, reason = productConfusionReasons.pendiente) {
  return { variableId: variable.id, method: variable.method, status: 'no_evaluado', value: null, evidence: [],
    integration: 'onelake-product', codeRule: 'pulso-product-identity-v1', reason,
    comparison: { codeOnly: true, cells: [], label: 'Identidad del producto en OneLake' } };
}
