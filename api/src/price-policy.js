export const PRICE_FLAG = 'asistente_dio_info_incorrecta';
export const PRICE_POLICY_VERSION = 1;
export const PRICE_TOLERANCE_CENTS = 1;
export const priceCountries = Object.freeze({
  HN: { unit: 'FA', currency: 'HNL' }, SV: { unit: 'FE', currency: 'USD' },
  GT: { unit: 'FG', currency: 'GTQ' }, PA: { unit: 'FP', currency: 'USD' },
  NI: { unit: 'FV', currency: 'NIO' }, CR: { unit: 'CR', currency: 'CRC' },
  MX: { unit: 'FM', currency: 'MXN' }, DO: { unit: 'FD', currency: 'DOP' },
});
export const isPriceIndicator = id => id === PRICE_FLAG;
export const supportsPriceIndicator = v => isPriceIndicator(v.id) && v.phase === 2 && v.type === 'Flag' && v.method === 'IA + código';
export const priceOnlyAvailabilityReason = 'Comparación automática contra precio final según producto y país de OneLake, al terminar la evaluación general. Tolerancia de 0.01 en moneda local; requiere producto y presentación identificados. No evalúa promociones ni horarios.';
export const priceAvailabilityReason = 'Verificación automática al terminar la evaluación general: precio final según producto y país de OneLake (tolerancia de 0.01 en moneda local, mismo producto y presentación) y horario general actual de tblSucursales (país y sucursal identificados). Datos ambiguos quedan pendientes. Sin promociones ni horarios especiales por día o feriado.';
export const priceReasons = {
  precio_final_sin_confirmar: 'Falta confirmar el precio final con impuesto para este producto y país. Se omite la comparación.',
  pendiente: 'Pendiente de comparar los precios después de la evaluación general.',
  sin_precios: 'No se identificaron precios explícitos comparables en los mensajes del asistente.',
  producto_sin_identificar: 'Los modelos y el mensaje no identifican un único producto para este precio.',
  precio_ambiguo: 'El mensaje contiene varios importes o un formato numérico ambiguo.',
  moneda_distinta: 'La moneda informada no corresponde a la moneda del país.',
  alcance_no_comparable: 'El importe corresponde a un total, envío, promoción o condición que no permite comparar el precio del producto.',
  cantidad_sin_identificar: 'No se puede determinar con seguridad la cantidad cotizada.',
  presentacion_sin_identificar: 'No se puede confirmar que el precio corresponda a la misma presentación del catálogo.',
  sin_coincidencia: 'No se encontró el producto en el catálogo activo de este país.',
  producto_ambiguo: 'Hay más de un producto o presentación posible en el catálogo.',
  precio_no_disponible: 'El precio actual del producto no está disponible o es cero.',
  consulta_incompleta: 'OneLake devolvió datos incompletos; no se puede confirmar una diferencia.',
  error_de_consulta: 'No se pudo consultar OneLake. El caso queda sin evaluar.',
  pais_sin_configurar: 'El país no tiene una unidad y moneda configuradas para esta comparación.',
  limite_de_precios: 'La conversación supera el límite de precios de una verificación automática.',
};
export function pendingPriceResult(variable, reason = priceReasons.pendiente) {
  return { variableId: variable.id, method: variable.method, status: 'no_evaluado', value: null,
    evidence: [], integration: 'onelake-price', codeRule: 'pulso-current-price-v1', reason,
    comparison: { codeOnly: true, cells: [], label: 'Comparación contra precio actual de OneLake' } };
}

// Decimal arithmetic: round half up to minor units without floating-point ties.
export function priceCents(value) {
  const match = String(value ?? '').trim().match(/^(\d{1,10})(?:\.(\d{1,12}))?$/);
  if (!match) return null;
  const fraction = (match[2] || '').padEnd(3, '0');
  const cents = BigInt(match[1]) * 100n + BigInt(fraction.slice(0, 2)) + (fraction[2] >= '5' ? 1n : 0n);
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}
