import { randomUUID } from 'node:crypto';
import { PRICE_FLAG, PRICE_POLICY_VERSION, priceOnlyAvailabilityReason } from './price-policy.js';

export function migratePriceCatalog(state, now = new Date().toISOString()) {
  state.metadata ||= {};
  if (state.metadata.pricePolicyVersion >= PRICE_POLICY_VERSION) return false;
  const item = state.catalog.find(v => v.id === PRICE_FLAG);
  if (!item) throw new Error('Falta el indicador de información incorrecta en el catálogo.');
  const actor = 'Activación de comparación de precios actuales';
  const save = () => state.catalogVersions.push({ id: `${item.id}:${item.version}`, itemId: item.id,
    version: item.version, snapshot: structuredClone(item), actor, createdAt: now });
  if (!state.catalogVersions.some(v => v.id === `${item.id}:${item.version}`)) save();
  Object.assign(item, { active: true, retired: false, phase: 2, method: 'IA + código', type: 'Flag',
    definition: '1 si un precio explícito del asistente difiere del precio final calculado con datos de OneLake en más de 0.01 en moneda local, para el mismo producto y presentación.',
    condition: 'Usa productos identificados por ambos modelos y precios explícitos del mensaje. Compara importes redondeados a dos decimales. Precio cero, producto o presentación ambiguos quedan no evaluados. Referencia actual para todas las sucursales del país; con impuesto verificable por país, sin promociones ni horarios.',
    availability: priceOnlyAvailabilityReason, pricePolicyVersion: PRICE_POLICY_VERSION,
    version: Math.max(item.version, ...state.catalogVersions.filter(v => v.itemId === item.id).map(v => v.version)) + 1 });
  save();
  state.catalogAudit.push({ id: randomUUID(), itemId: item.id, version: item.version, action: 'activar_precio_actual',
    authorId: 'price-policy-v1', authorName: actor, createdAt: now });
  state.metadata.pricePolicyVersion = PRICE_POLICY_VERSION;
  return true;
}
