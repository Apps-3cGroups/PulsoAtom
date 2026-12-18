import path from 'node:path';
import { z } from 'zod';
import { apiRoot } from './config.js';
import { AppError } from './errors.js';
import { listQuerySchema } from './domain.js';
import { ConversationExportJobs } from './conversation-export-jobs.js';
import { generateConversationExport } from './conversation-export.js';
import { xlsxMime } from './conversation-export-workbook.js';

export function mountConversationExports(app, prefix, { store, config, readInitial, persistExposures, directory }) {
  const jobs = new ConversationExportJobs({ directory: directory || path.join(apiRoot, '.data', 'conversation-exports'),
    generate: input => generateConversationExport({ ...input, store, config, readInitial }) });
  app.locals.conversationExports = jobs;
  const route = `${prefix}/conversations/exports`;
  app.use(route, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  app.post(route, async (req, res) => {
    const input = z.object({ query: z.record(z.unknown()), search: z.boolean().default(false) }).strict().parse(req.body);
    const { page, pageSize, ...query } = listQuerySchema.parse(input.query);
    if (query.modelProfileId && req.user.role !== 'admin') throw new AppError(403, 'La consulta por modelo está disponible solo en administración.', 'FORBIDDEN');
    res.status(202).json({ export: await jobs.create(req.user, { query, search: input.search, includeCustomer: req.user.role === 'admin' && !!store.customerData }) });
  });
  app.get(`${route}/:id`, (req, res) => res.json({ export: jobs.status(req.params.id, req.user) }));
  app.delete(`${route}/:id`, async (req, res) => res.json({ export: await jobs.cancel(req.params.id, req.user) }));
  app.get(`${route}/:id/file`, async (req, res, next) => {
    const job = jobs.get(req.params.id, req.user);
    if (job.status !== 'ready') throw new AppError(409, 'El Excel todavía no está listo para descargar.', 'EXPORT_NOT_READY');
    // A failed audit must prevent disclosure, just as in the conversation view.
    await persistExposures(job.exposures || []);
    jobs.get(req.params.id, req.user);
    if (job.status !== 'ready') throw new AppError(409, 'La exportación fue cancelada.', 'EXPORT_NOT_READY');
    // The authenticated owner may download only this server-generated path,
    // including when the private export directory lives inside .data.
    res.type(xlsxMime).download(job.path, job.filename, { dotfiles: 'allow' }, error => { if (error) { if (!res.headersSent) next(error); else res.destroy(); } });
  });
}
