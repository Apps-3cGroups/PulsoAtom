import { classificationOf } from './flags.js';

export const behaviorLabels = { critical: 'Atención prioritaria', normal: 'Atención normal', positive: 'Resultado positivo' };
export const flagTypeOf = item => item.flagTypeId || classificationOf(item);
export const resolveFlagType = (types, item) => (types || []).find(type => type.id === (typeof item === 'string' ? item : flagTypeOf(item))) || item?.flagTypeSnapshot;
export const flagTypeKinds = (types, fallback = ['critical', 'normal', 'positive']) => types?.length ? types.map(type => type.id) : fallback;
export const typeOptions = (types, current) => types.filter(type => type.active || type.id === current)
  .map(type => ({ value: type.id, label: `${type.name}${type.active ? '' : ' (inactivo)'}` }));
