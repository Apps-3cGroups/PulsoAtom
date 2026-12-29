import { randomUUID } from 'node:crypto';
import { PRICE_FLAG, priceAvailabilityReason } from './price-policy.js';
import { BUSINESS_HOURS_POLICY_VERSION } from './business-hours-policy.js';

export function migrateBusinessHoursCatalog(state, now = new Date().toISOString()) {
  state.metadata ||= {};
  if (state.metadata.businessHoursPolicyVersion >= BUSINESS_HOURS_POLICY_VERSION) return false;
  const item = state.catalog.find(v => v.id === PRICE_FLAG);
  if (!item) throw new Error('Falta el indicador de información incorrecta.');
  const actor = 'Comparación de horarios de sucursales';
  const save = () => state.catalogVersions.push({ id: `${item.id}:${item.version}`, itemId: item.id,
    version: item.version, snapshot: structuredClone(item), actor, createdAt: now });
  if (!state.catalogVersions.some(v => v.id === `${item.id}:${item.version}`)) save();
  Object.assign(item, {
    definition: '1 si un precio explícito difiere del precio final calculado con datos de OneLake en más de 0.01 en moneda local, para el mismo producto y presentación, o si una hora explícita de apertura o cierre difiere del horario general actual de una sucursal identificada.',
    condition: 'Precios: producto y presentación identificados, con impuesto verificable por país y sin promociones. Horarios: sucursal y país inequívocos, fuente actual tblSucursales.HoraApertura/HoraCierre. No infiere PM, jornadas nocturnas ni 24 horas; días, fechas, feriados y datos ambiguos quedan pendientes. Una diferencia comprobada activa el flag; una comprobación pendiente no equivale a información correcta.',
    availability: priceAvailabilityReason, businessHoursPolicyVersion: BUSINESS_HOURS_POLICY_VERSION,
    version: Math.max(item.version, ...state.catalogVersions.filter(v => v.itemId === item.id).map(v => v.version)) + 1,
  });
  save();
  state.catalogAudit.push({ id: randomUUID(), itemId: item.id, version: item.version, action: 'incorporar_horarios',
    authorId: 'business-hours-policy-v1', authorName: actor, createdAt: now });
  state.metadata.businessHoursPolicyVersion = BUSINESS_HOURS_POLICY_VERSION;
  return true;
}
