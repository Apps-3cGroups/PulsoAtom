import { z } from 'zod';
import { AppError } from './errors.js';
import { businessHoursCountries } from './business-hours-policy.js';

const querySchema = z.object({
  country: z.enum(Object.keys(businessHoursCountries)),
  branchCode: z.string().trim().toUpperCase().regex(/^[A-Z]{2}\d{2,4}$/).optional(),
  query: z.string().trim().min(2).max(100).regex(/[\p{L}\p{N}]{2}/u).optional(),
}).strict();

export function mountBusinessHoursRoutes(app, prefix, { service, config }) {
  app.get(`${prefix}/reference/branch-hours`, async (req, res) => {
    const input = querySchema.parse(req.query);
    if (config.demo || !service) throw new AppError(503, 'La consulta de horarios requiere la fuente real configurada.', 'HOURS_UNAVAILABLE');
    if (input.branchCode && !input.branchCode.startsWith(businessHoursCountries[input.country].unit)) {
      throw new AppError(422, 'La sucursal no corresponde al país seleccionado.', 'HOURS_COUNTRY_MISMATCH');
    }
    res.set('Cache-Control', 'no-store').json(await service.lookup(input));
  });
}
