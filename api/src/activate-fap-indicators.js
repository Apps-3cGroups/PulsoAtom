import { AppError } from './errors.js';
import { validateCatalog, saveCatalogVersion } from './domain.js';
import { fapIndicators } from './fap-indicators.js';

export function activateFapIndicators(state, actor) {
  if (!actor?.active || actor.role !== 'admin') throw new AppError(403, 'La activación requiere un administrador activo.', 'FORBIDDEN');
  const items = Object.keys(fapIndicators).map(id => state.catalog.find(v => v.id === id));
  if (items.some(v => !v)) throw new AppError(409, 'Faltan los indicadores de FAP en el catálogo.', 'FAP_CATALOG_MISSING');
  for (const item of items) validateCatalog({ ...item, active: true });
  const dependencies = [...Object.values(fapIndicators).map(v => v.dependency), 'productos_solicitados'];
  if (dependencies.some(id => !state.catalog.some(v => v.id === id && v.active && !v.retired))) {
    throw new AppError(409, 'Activa primero la detección de faltantes y productos solicitados.', 'FAP_DEPENDENCIES_INACTIVE');
  }
  const changes = [];
  for (const item of items.filter(v => !v.active)) {
    const previousVersion = item.version;
    item.active = true; item.version++;
    saveCatalogVersion(state, item, actor, 'activar');
    changes.push({ id: item.id, previousVersion, version: item.version });
  }
  return { changed: changes.length, items: changes };
}
