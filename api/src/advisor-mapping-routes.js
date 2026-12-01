import { z } from 'zod';
import { AppError } from './errors.js';
import { fapShortagesQuery, fapShortageWindow, readAdvisorFapShortages, verifyAdvisorFapWindow } from './services/advisor-fap-shortages.js';

const code = z.string().trim().min(1).max(128).regex(/^[^\p{Cc}]+$/u);
const details = z.object({
  country: z.string().regex(/^[A-Z]{2}$/),
  atomAdvisorId: z.string().regex(/^[1-9]\d{0,19}$/).nullable(),
  faUsername: code,
  faUserKey: code.nullable().optional(),
}).strict();
const expectedVersion = z.number().int().positive();
const edit = z.union([
  details.extend({ expectedVersion }),
  z.object({ active: z.boolean(), expectedVersion }).strict(),
]);
const mappingId = z.string().uuid();

export function mountAdvisorMappingRoutes(app, prefix, {
  store, requireAdmin, config, readFap = readAdvisorFapShortages, verifyFap = verifyAdvisorFapWindow,
}) {
  const path = `${prefix}/advisor-mappings`;
  const repository = () => {
    if (config.demo || !store.advisorMappings || !store.readAtomAdvisors) {
      throw new AppError(409, 'El catálogo de asesores requiere el origen de Atom y la base de Pulso.', 'INTEGRATION_PENDING');
    }
    return store.advisorMappings;
  };
  const resolveAdvisor = async (id, requireActive = false) => {
    if (!id) {
      if (requireActive) throw new AppError(422, 'Selecciona el asesor de Atom antes de activar el vínculo.', 'ATOM_ADVISOR_REQUIRED');
      return null;
    }
    const [advisor] = await store.readAtomAdvisors(id);
    if (!advisor) throw new AppError(422, 'El asesor seleccionado ya no está disponible en Atom.', 'ATOM_ADVISOR_NOT_FOUND');
    if (requireActive && !advisor.active) throw new AppError(422, 'El asesor está inactivo en Atom.', 'ATOM_ADVISOR_INACTIVE');
    return advisor;
  };
  const activeMapping = async id => {
    const mapping = await repository().find(mappingId.parse(id));
    if (!mapping) throw new AppError(404, 'No se encontró el vínculo de asesor.', 'NOT_FOUND');
    if (!mapping.active || !mapping.atomAdvisorId) {
      throw new AppError(409, 'Activa el vínculo de asesor antes de consultar FA Procesos.', 'ADVISOR_MAPPING_INACTIVE');
    }
    return mapping;
  };
  app.get(path, requireAdmin, async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ items: await repository().list() });
  });
  app.get(`${path}/atom-advisors`, requireAdmin, async (_req, res) => {
    repository();
    res.set('Cache-Control', 'no-store').json({ items: await store.readAtomAdvisors() });
  });
  app.get(`${path}/:id/fap-shortages`, requireAdmin, async (req, res) => {
    const query = fapShortagesQuery.parse(req.query);
    const mapping = await activeMapping(req.params.id);
    const result = await readFap({ mapping, ...query });
    res.set('Cache-Control', 'no-store').json(result);
  });
  app.get(`${path}/:id/fap-shortage-window`, requireAdmin, async (req, res) => {
    const input = fapShortageWindow.parse(req.query);
    const mapping = await activeMapping(req.params.id);
    res.set('Cache-Control', 'no-store').json(await verifyFap({ mapping, input }));
  });
  app.post(path, requireAdmin, async (req, res) => {
    const mappings = repository();
    const input = details.parse(req.body);
    const advisor = await resolveAdvisor(input.atomAdvisorId);
    const item = await mappings.create({
      ...input, atomAdvisorName: advisor?.name ?? null, faUserKey: input.faUserKey ?? null, active: false,
    }, req.user.id);
    res.status(201).json({ item });
  });
  app.patch(`${path}/:id`, requireAdmin, async (req, res) => {
    const mappings = repository();
    const id = mappingId.parse(req.params.id);
    const { expectedVersion, ...changes } = edit.parse(req.body);
    const current = await mappings.find(id);
    if (!current) throw new AppError(404, 'No se encontró el vínculo de asesor.', 'NOT_FOUND');
    if (current.version !== expectedVersion) throw new AppError(409, 'El vínculo cambió. Actualiza el listado antes de volver a guardar.', 'VERSION_CONFLICT');
    let item;
    if ('active' in changes) {
      if (changes.active) await resolveAdvisor(current.atomAdvisorId, true);
      item = { ...current, active: changes.active };
    } else {
      const advisor = changes.atomAdvisorId === current.atomAdvisorId ? null : await resolveAdvisor(changes.atomAdvisorId);
      const faUserKey = changes.faUserKey ?? null;
      const sameLink = changes.country === current.country && changes.atomAdvisorId === current.atomAdvisorId
        && changes.faUsername === current.faUsername && faUserKey === current.faUserKey;
      item = { ...current, ...changes, faUserKey, active: current.active && sameLink,
        atomAdvisorName: changes.atomAdvisorId === current.atomAdvisorId ? current.atomAdvisorName : advisor?.name ?? null };
    }
    res.json({ item: await mappings.update(item, expectedVersion, req.user.id) });
  });
}
