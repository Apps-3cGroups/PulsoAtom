import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from './errors.js';
import { requireAdmin } from './auth.js';

export const flagIcons = [
  ['circle', 'Círculo'], ['square', 'Cuadrado'], ['triangle', 'Triángulo'], ['diamond', 'Rombo'],
  ['star', 'Estrella'], ['flag', 'Bandera'], ['bell', 'Campana'], ['check', 'Verificación'],
  ['plus', 'Más'], ['heart', 'Corazón'], ['alert', 'Alerta'],
].map(([value, label]) => ({ value, label }));
export const flagColors = [
  ['#c94a43', 'Rojo'], ['#c33c67', 'Rosa'], ['#167b54', 'Verde'], ['#2563a6', 'Azul'],
  ['#8055a5', 'Morado'], ['#a46412', 'Ámbar'], ['#157c86', 'Turquesa'], ['#56616d', 'Gris'],
].map(([value, label]) => ({ value, label }));
export const defaultFlagTypes = [
  { id: 'critical', name: 'Flag crítico', behavior: 'critical', icon: 'circle', color: '#c94a43' },
  { id: 'normal', name: 'Flag menor', behavior: 'normal', icon: 'circle', color: '#c33c67' },
  { id: 'positive', name: 'Positivo', behavior: 'positive', icon: 'plus', color: '#167b54' },
].map(item => ({ ...item, active: true, version: 1 }));
export const flagTypeId = item => !['Flag', 'Calculado'].includes(item.type) ? null : item.flagTypeId || (item.mark === '+' || item.polarity === 'positivo' ? 'positive' : ['Crítico', 'P1'].includes(item.mark) ? 'critical' : 'normal');
export const flagTypes = state => state.settings?.flagTypes || defaultFlagTypes;
export const flagTypeSnapshot = ({ id, name, behavior, icon, color, version }) => ({ id, name, behavior, icon, color, version });
const normalize = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const fields = z.object({ name: z.string().trim().min(3).max(80), behavior: z.enum(['critical', 'normal', 'positive']),
  icon: z.enum(flagIcons.map(item => item.value)), color: z.enum(flagColors.map(item => item.value)), active: z.boolean() }).strict();

// Only assignment/behavior is versioned with the variable. Cosmetic edits apply
// to the dashboard without rewriting any saved evaluation or detection.
export function assignFlagType(state, item, previous) {
  if (!['Flag', 'Calculado'].includes(item.type)) {
    if (item.flagTypeId) throw new AppError(422, 'Solo los flags y calculados pueden tener un tipo de flag.', 'INVALID_FLAG_TYPE');
    item.flagTypeId = null; item.flagTypeSnapshot = null;
    return;
  }
  const id = flagTypeId(item);
  const type = flagTypes(state).find(type => type.id === id);
  if (!type) throw new AppError(422, 'El tipo de flag no existe.', 'UNKNOWN_FLAG_TYPE');
  if (!type.active && (!previous || !['Flag', 'Calculado'].includes(previous.type) || flagTypeId(previous) !== id)) {
    throw new AppError(422, 'El tipo de flag está inactivo. Selecciona uno activo.', 'INACTIVE_FLAG_TYPE');
  }
  item.flagTypeId = id;
  item.flagTypeSnapshot = flagTypeSnapshot(type);
  item.mark = type.behavior === 'critical' ? 'Crítico' : type.behavior === 'positive' ? '+' : '';
  if (type.behavior === 'positive') item.polarity = 'positivo';
  else if (item.polarity === 'positivo') item.polarity = 'negativo';
}

export function mountFlagTypes(app, prefix, { store }) {
  const read = () => store.readCatalog ? store.readCatalog() : store.read();
  const transaction = fn => store.catalogTransaction ? store.catalogTransaction(fn) : store.transaction(fn);
  app.get(`${prefix}/flag-types`, async (_req, res) => {
    const state = await read();
    res.set('Cache-Control', 'no-store').json({ items: flagTypes(state).map(type => ({ ...type,
      variables: state.catalog.filter(item => !item.retired && ['Flag', 'Calculado'].includes(item.type) && flagTypeId(item) === type.id).length })), icons: flagIcons, colors: flagColors });
  });
  const save = (state, input, actor, id, expectedVersion) => {
    state.settings ||= {};
    state.settings.flagTypes ||= structuredClone(defaultFlagTypes);
    const types = state.settings.flagTypes;
    const current = id && types.find(type => type.id === id);
    if (id && !current) throw new AppError(404, 'Tipo de flag no encontrado.', 'NOT_FOUND');
    if (current && current.version !== expectedVersion) throw new AppError(409, 'Otra persona modificó este tipo. Recarga antes de guardar.', 'VERSION_CONFLICT');
    if (current && current.behavior !== input.behavior) throw new AppError(422, 'El impacto en indicadores es permanente. Crea otro tipo para cambiarlo.', 'IMMUTABLE_BEHAVIOR');
    if (types.some(type => type.id !== id && normalize(type.name) === normalize(input.name))) throw new AppError(409, 'Ya existe un tipo con ese nombre.', 'DUPLICATE_FLAG_TYPE');
    if (!id && types.length >= 100) throw new AppError(422, 'Se alcanzó el límite de 100 tipos de flags.', 'FLAG_TYPE_LIMIT');
    const before = current ? structuredClone(current) : null;
    const item = { ...input, id: id || `ft_${randomUUID()}`, version: (current?.version || 0) + 1 };
    if (current) Object.assign(current, item); else types.push(item);
    (state.settings.flagTypeAudit ||= []).push({ id: randomUUID(), typeId: item.id, at: new Date().toISOString(),
      actorId: actor.id, actorName: actor.name, before, after: structuredClone(item) });
    return item;
  };
  app.post(`${prefix}/flag-types`, requireAdmin, async (req, res) => {
    const input = fields.parse(req.body);
    const item = await transaction(state => save(state, input, req.user));
    res.status(201).json({ item });
  });
  app.patch(`${prefix}/flag-types/:id`, requireAdmin, async (req, res) => {
    const { expectedVersion, ...input } = fields.extend({ expectedVersion: z.number().int().positive() }).parse(req.body);
    const item = await transaction(state => save(state, input, req.user, req.params.id, expectedVersion));
    res.json({ item });
  });
}
