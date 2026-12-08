import { randomUUID } from 'node:crypto';
import { SUBSTITUTION_POLICY_VERSION, substitutionIndicators, substitutionAvailabilityReason } from './substitution-policy.js';

export function migrateSubstitutionCatalog(state, now = new Date().toISOString()) {
  state.metadata ||= {};
  if (state.metadata.substitutionPolicyVersion >= SUBSTITUTION_POLICY_VERSION) return false;
  const actor = 'Activación de sustitutos declarados en OneLake';
  const definitions = {
    sustituto_aplicable: '1 si el producto pedido por el cliente tiene un sustituto declarado, único y activo en el catálogo actual de OneLake del mismo país.',
    sustituto_aplicable_no_ofrecido: '1 si existe un sustituto declarado aplicable y ambos modelos indican que el asistente no ofreció sustituto, con contexto suficiente. Una oferta solo se da por verificada si identifica al sustituto declarado.',
    sustituto_marca_propia_aplicable: '1 si el producto pedido tiene un sustituto declarado activo que OneLake clasifica como Marca Propia.',
    sustituto_marca_propia_aplicable_no_ofrecido: '1 si existe un sustituto declarado de Marca Propia y ambos modelos coinciden en que no se ofreció sustituto ni sustituto de marca propia, con contexto suficiente.',
  };
  for (const [id, contract] of Object.entries(substitutionIndicators)) {
    const item = state.catalog.find(v => v.id === id);
    if (!item) throw new Error(`Falta el indicador ${id}.`);
    const save = () => state.catalogVersions.push({ id: `${id}:${item.version}`, itemId: id, version: item.version,
      snapshot: structuredClone(item), actor, createdAt: now });
    if (!state.catalogVersions.some(v => v.id === `${id}:${item.version}`)) save();
    Object.assign(item, { active: true, retired: false, phase: 2, type: contract.type, method: contract.method,
      definition: definitions[id], condition: substitutionAvailabilityReason,
      availability: substitutionAvailabilityReason, substitutionPolicyVersion: SUBSTITUTION_POLICY_VERSION,
      version: Math.max(item.version, ...state.catalogVersions.filter(v => v.itemId === id).map(v => v.version)) + 1 });
    save();
    state.catalogAudit.push({ id: randomUUID(), itemId: id, version: item.version, action: 'activar_sustitutos_onelake',
      authorId: 'substitution-policy-v1', authorName: actor, createdAt: now });
  }
  state.metadata.substitutionPolicyVersion = SUBSTITUTION_POLICY_VERSION;
  return true;
}
