import { randomUUID } from 'node:crypto';
import { PRODUCT_CONFUSION_FLAG, PRODUCT_CONFUSION_POLICY_VERSION, productConfusionAvailability } from './product-confusion-policy.js';
export function migrateProductConfusionCatalog(state, now = new Date().toISOString()) {
  state.metadata ||= {};
  if (state.metadata.productConfusionPolicyVersion >= PRODUCT_CONFUSION_POLICY_VERSION) return false;
  const item = state.catalog.find(v => v.id === PRODUCT_CONFUSION_FLAG);
  if (!item) throw new Error('Falta el indicador de confusión de producto.');
  const actor = 'Activación de identidad de producto en OneLake';
  const save = () => state.catalogVersions.push({ id: `${item.id}:${item.version}`, itemId: item.id, version: item.version,
    snapshot: structuredClone(item), actor, createdAt: now });
  if (!state.catalogVersions.some(v => v.id === `${item.id}:${item.version}`)) save();
  Object.assign(item, { active: true, retired: false, phase: 2, type: 'Flag', method: 'IA + código',
    definition: '1 si ambos modelos relacionan la solicitud con una respuesta sobre un producto distinto y OneLake confirma la diferencia. Las alternativas explícitas no son confusión; la ambigüedad queda pendiente.',
    condition: productConfusionAvailability, availability: productConfusionAvailability, productConfusionPolicyVersion: PRODUCT_CONFUSION_POLICY_VERSION,
    version: Math.max(item.version, ...state.catalogVersions.filter(v => v.itemId === item.id).map(v => v.version)) + 1 });
  save();
  state.catalogAudit.push({ id: randomUUID(), itemId: item.id, version: item.version, action: 'activar_identidad_producto_onelake',
    authorId: 'product-confusion-policy-v1', authorName: actor, createdAt: now });
  state.metadata.productConfusionPolicyVersion = PRODUCT_CONFUSION_POLICY_VERSION;
  return true;
}
