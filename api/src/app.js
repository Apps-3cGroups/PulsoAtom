import { mountConversationExports } from './conversation-export-routes.js';
import { mountFlagTypes, flagTypes, assignFlagType, flagTypeId } from './flag-types.js';
import { mountAccessAccounts, readAccountByEmail, normalizeEmail } from './access-accounts.js';
import { mountOtpLogin } from './otp-login.js';
import { mountAutomationRoutes } from './automation-routes.js';
import { mountAdvisorMappingRoutes } from './advisor-mapping-routes.js';
import { mountFapConversationRoutes } from './fap-conversation-routes.js';
import { mountBusinessHoursRoutes } from './business-hours-routes.js';
import { presentFapPilot } from './fap-shortage-pilot.js';
import { applyReviewSelection, publicReviewSelection } from './review-selection.js';
import { sendNavigationJson } from './navigation-response.js';
import { activeReason, publicOneOffRuns } from './one-off-evaluations.js';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { z, ZodError } from 'zod';
import { AppError } from './errors.js';
import { tokenHash, newToken, verifyPassword, publicUser, requireUser, requireAdmin } from './auth.js';
import { countries } from './data/seed.js';
import { createCatalogSchema, updateCatalogSchema, batchSchema, validateCatalog, saveCatalogVersion, ensureVersion, listQuerySchema, filteredConversations, summarize, priorityOrder, conversationView, viewContext, recordReview, reviewSchema } from './domain.js';
import { startEvaluationBatch, recoverEvaluationJobs, evaluationModelProgress } from './evaluation-service.js';
import { matchesSomos3cPassword } from './identity.js';
import { mountTdRoutes } from './td-routes.js';
import { registryFromEnv, asRegistry } from './model-registry.js';
import { mountModelRoutes } from './model-routes.js';
import { navigationExposures, sourceFingerprint } from './evaluation-context.js';
import { normalizeBasePath } from './basePath.js';
import { catalogAvailability, currentCatalog } from './catalog-presentation.js';
import { conversationDailyMetrics } from './daily-metrics.js';
import { appearanceSettings, appearanceUpdateSchema, updateAppearance } from './appearance.js';
import { activeFiguresSchema, activeConversations, activePriorityOrder } from './active-presentation.js';

const cookieName = 'pulso_session';
const loginSchema = z.object({ email: z.string().trim().email().max(254).optional(), username: z.string().trim().min(1).max(254).optional(), password: z.string().min(1).max(200) }).strict().refine(value => !!value.email !== !!value.username, 'Indica tu correo.');
const grantSchema = z.object({ externalId: z.number().int().positive(), role: z.enum(['admin', 'supervisor']) }).strict();
const settingsSchema = z.object({ dailyEnabled: z.boolean(), dailyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timezone: z.string().max(100).refine(value => { try { new Intl.DateTimeFormat('es', { timeZone: value }); return true; } catch { return false; } }, 'Zona horaria inválida'), expectedVersion: z.number().int().positive() }).strict();
const evaluationRequestSchema = z.object({ scope: z.enum(['new', 'period']), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), max: z.number().int().min(1).max(100).default(20), reviewMode: z.enum(['configured', 'local-dual']).default('configured'), idempotencyKey: z.string().uuid().optional() }).strict().refine(v => v.scope !== 'period' || (v.from && v.to && v.from <= v.to), 'Selecciona un período válido.');
const localDualModelIds = ['gemma-local', 'clef-local'];
export const integrationStatus = (registry = registryFromEnv(), env = process.env) => {
  const atomConfigured = !!(env.ATOM_DB_HOST && env.ATOM_DB_NAME && env.ATOM_CONVERSATIONS_TABLE && env.ATOM_MESSAGES_TABLE && env.ATOM_COUNTRIES_TABLE);
  const aiConfigured = registry.configured;
  return { ready: aiConfigured && atomConfigured && !!env.APP_DB_HOST, atomConfigured, aiConfigured,
    blockers: [...(atomConfigured ? [] : ['Configurar la lectura histórica de Atom.']), ...(aiConfigured ? [] : ['Configurar y habilitar los modelos de evaluación.'])] };
};

export function createApp(store, config, evaluator = registryFromEnv({ demo: config.demo }), identity = null, tdServices = {}, modelServices = {}) {
  const registry = asRegistry(evaluator);
  const localDualAvailable = state => {
    const bound = registry.forState(state);
    try {
      const profiles = localDualModelIds.map(id => bound.resolve(id));
      return new Set(profiles.map(p => `${p.provider}:${p.model}`)).size === profiles.length;
    } catch { return false; }
  };
  const status = state => {
    const currentRegistry = registry.forState(state);
    const blockers = [];
    if (!store.readWithConversations) blockers.push('Configura la lectura histórica de Atom.');
    const modelsReady = currentRegistry.configured && currentRegistry.policyAvailable(state);
    if (!modelsReady) blockers.push('Configura y habilita los modelos de la política seleccionada.');
    return { ...integrationStatus(currentRegistry), aiConfigured: modelsReady, ready: !config.demo && !!store.readWithConversations && modelsReady, blockers };
  };
  const basePath = normalizeBasePath(config.basePath);
  const prefix = `${basePath}/api`;
  const app = express();
  const externalUserId = id => `${identity?.mode === 'person-email' ? 'somos3c-person' : 'somos3c'}:${id}`;
  const readHistory = (fresh = false) => store.readWithConversations ? store.readWithConversations({ fresh }) : store.read();
  const readSelectedHistory = async id => store.readReviewSelection ? store.readReviewSelection(id) : applyReviewSelection(await readHistory(), id);
  const catalogTransaction = fn => store.catalogTransaction ? store.catalogTransaction(fn) : store.transaction(fn);
  const authenticationTransaction = fn => store.authenticationTransaction ? store.authenticationTransaction(fn) : store.transaction(fn);
  const readSettings = async () => store.readSettings ? store.readSettings() : (await store.read()).settings || {};
  const settingsTransaction = fn => store.settingsTransaction ? store.settingsTransaction(fn) : store.transaction(state => fn(state.settings ||= {}));
  const reviewHistory = fn => store.transactionWithConversations ? store.transactionWithConversations(fn) : store.transaction(fn);
  app.disable('x-powered-by');
  app.use(helmet());
  const tdUploadPath = `${prefix}/integrations/td/s3/upload`;
  const tdMailPath = `${prefix}/integrations/td/mail/send`;
  const standardJson = express.json({ limit: '1mb' });
  app.use((req, res, next) => [tdUploadPath, tdMailPath].includes(req.path) ? next() : standardJson(req, res, next));
  app.use(cookieParser());
  app.use(prefix, (req, _res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.get('Origin');
      const allowed = [config.origin];
      if (config.demo && config.origin === 'http://127.0.0.1:3000') allowed.push('http://localhost:3000');
      if (origin && !allowed.includes(origin)) return next(new AppError(403, 'Origen de solicitud no autorizado.', 'INVALID_ORIGIN'));
      if (!req.is('application/json')) return next(new AppError(415, 'La solicitud debe usar JSON.', 'INVALID_CONTENT_TYPE'));
    }
    next();
  });
  app.get(`${prefix}/health`, async (_req, res) => {
    let storageReady = true, state;
    try { state = await (store.readSchedulerState ? store.readSchedulerState() : store.read()); } catch { storageReady = false; }
    res.status(storageReady ? 200 : 503).json({ status: storageReady ? 'ok' : 'configuration_required', mode: config.demo ? 'demo' : 'real', storage: config.demo ? 'local_demo_file' : 'mysql', storageReady, evaluationReady: storageReady && status(state).ready });
  });
  app.get(`${prefix}/meta`, async (_req, res) => {
    const { fontScale } = appearanceSettings(await readSettings());
    res.json({ name: 'Pulso', mode: config.demo ? 'demo' : 'real', authMode: 'unified', timezone: config.timezone, version: '0.1.0', appearance: { fontScale } });
  });
  app.use(prefix, async (req, _res, next) => {
    // Public credential flows must work even with an old Somos cookie and an unavailable identity source.
    if (['/auth/login', '/auth/otp/request', '/auth/otp/verify', '/auth/password/request', '/auth/password/complete'].includes(req.path)) return next();
    const token = req.cookies[cookieName];
    if (typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      const state = store.readAuthentication ? await store.readAuthentication(tokenHash(token)) : await store.read();
      const session = state.sessions.find(s => s.id === tokenHash(token) && Date.parse(s.expiresAt) > Date.now());
      const user = session && state.users.find(u => u.id === session.userId && u.active);
      if (user) {
        if (identity && user.externalId) {
          const source = await identity.byId(user.externalId);
          if (!source?.active || source.changeRequired || source.blocked || (!user.externalGrant && !source.sourceRoles.includes('super_admin'))) return next();
          req.user = publicUser({ ...user, role: source.sourceRoles.includes('super_admin') ? 'admin' : user.role, name: source.name });
        } else req.user = publicUser(user);
        req.sessionId = session.id;
      }
    }
    next();
  });
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: config.secureCookie, path: basePath, maxAge: config.sessionHours * 3600000 };
  async function startSession(req, res, authorize) {
    const token = newToken();
    const user = await authenticationTransaction(state => {
      const authorized = authorize(state);
      // Failed attempts must commit their counter, without issuing a session.
      if (!authorized) return null;
      state.sessions = state.sessions.filter(s => Date.parse(s.expiresAt) > Date.now() && s.id !== req.sessionId);
      state.sessions.push({ id: tokenHash(token), userId: authorized.id, expiresAt: new Date(Date.now() + cookieOptions.maxAge).toISOString() });
      return publicUser(authorized);
    });
    if (!user) return false;
    res.set('Cache-Control', 'no-store').cookie(cookieName, token, cookieOptions).json({ user, mode: config.demo ? 'demo' : 'real' });
    return true;
  }
  function signIn(req, res, user) {
    return startSession(req, res, state => {
      const current = state.users.find(item => item.id === user.id && item.active);
      if (!current || (!current.externalId && current.passwordHash !== user.passwordHash)) throw new AppError(401, 'El acceso cambió. Inicia sesión nuevamente.', 'INVALID_CREDENTIALS');
      return current;
    });
  }
  mountOtpLogin(app, prefix, { store, config, identity, transaction: authenticationTransaction, externalUserId, startSession, mail: tdServices.mail });
  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, standardHeaders: 'draft-8', legacyHeaders: false, message: { error: { code: 'RATE_LIMIT', message: 'Demasiados intentos. Intenta de nuevo en unos minutos.' } } });
  app.post(`${prefix}/auth/demo`, loginLimiter, async (req, res) => {
    if (!config.demo) throw new AppError(404, 'La demostración está deshabilitada.');
    const { role } = z.object({ role: z.enum(['admin', 'supervisor']) }).strict().parse(req.body);
    const state = await store.read();
    const user = state.users.find(u => u.id === `demo-${role}` && u.active);
    if (!user) throw new AppError(503, 'La cuenta de demostración no está disponible.');
    await signIn(req, res, user);
  });
  app.post(`${prefix}/auth/login`, loginLimiter, async (req, res) => {
    if (config.demo) throw new AppError(409, 'Usa uno de los accesos de demostración.');
    const input = loginSchema.parse(req.body);
    const identifier = normalizeEmail(input.email || input.username);
    const candidate = await readAccountByEmail(store, identifier);
    if (candidate && !candidate.externalId) {
      if (!verifyPassword(input.password, candidate.active ? candidate.passwordHash : null)) throw new AppError(401, 'Correo o contraseña incorrectos.', 'INVALID_CREDENTIALS');
      // Recheck under the auth lock, in case the password or access changed while hashing.
      const user = await authenticationTransaction(state => {
        const current = state.users.find(user => user.id === candidate.id && user.active && !user.externalId && user.passwordHash === candidate.passwordHash);
        if (!current) throw new AppError(401, 'Correo o contraseña incorrectos.', 'INVALID_CREDENTIALS');
        return current;
      });
      return signIn(req, res, user);
    }
    if (identity) {
      const source = await identity.lookup(identifier, { credentials: true });
      if (!source || !matchesSomos3cPassword(source.passwordHash, input.password)) throw new AppError(401, 'Usuario o contraseña incorrectos.', 'INVALID_CREDENTIALS');
      if (!source.active || source.blocked) throw new AppError(403, 'La cuenta de origen está inactiva o bloqueada.', 'SOURCE_ACCOUNT_BLOCKED');
      if (source.changeRequired) throw new AppError(403, 'Debes actualizar tu contraseña en el portal de origen antes de entrar a Pulso.', 'PASSWORD_CHANGE_REQUIRED');
      const user = await authenticationTransaction(state => {
        const id = externalUserId(source.id);
        let current = state.users.find(item => item.id === id);
        const sourceAdmin = source.sourceRoles.includes('super_admin');
        if (!sourceAdmin && (!current?.externalGrant || !current.active)) throw new AppError(403, 'Tu usuario aún no tiene acceso a Pulso.', 'PULSO_ACCESS_REQUIRED');
        if (!current) {
          current = { id, externalId: source.id, externalGrant: false, email: `${id.replace(':', '-')}@pulso.local`, name: source.name, role: 'admin', active: true, createdAt: new Date().toISOString() };
          state.users.push(current);
        }
        if (state.users.some(user => !user.externalId && normalizeEmail(user.email) === identifier)) throw new AppError(409, 'Este correo tiene un acceso distinto. Contacta al administrador.', 'AMBIGUOUS_IDENTITY');
        current.sourceAdministrator = sourceAdmin;
        current.loginEmail = identifier;
        current.name = source.name;
        if (sourceAdmin) current.active = true;
        return { ...current, role: sourceAdmin ? 'admin' : current.role };
      });
      return signIn(req, res, user);
    }
    verifyPassword(input.password, null);
    throw new AppError(401, 'Correo o contraseña incorrectos.', 'INVALID_CREDENTIALS');
  });
  app.get(`${prefix}/auth/me`, requireUser, (req, res) => res.json({ user: req.user, mode: config.demo ? 'demo' : 'real' }));
  app.post(`${prefix}/auth/logout`, async (req, res) => {
    if (req.sessionId) await authenticationTransaction(state => { state.sessions = state.sessions.filter(s => s.id !== req.sessionId); return null; });
    res.clearCookie(cookieName, { path: basePath, httpOnly: true, sameSite: 'strict', secure: config.secureCookie }).status(204).end();
  });
  mountAccessAccounts(app, prefix, { store, config, identity, transaction: authenticationTransaction, externalUserId, mail: tdServices.mail });
  app.use(prefix, requireUser);
  mountFlagTypes(app, prefix, { store });
  mountBusinessHoursRoutes(app, prefix, { service: modelServices.businessHours, config });
  mountModelRoutes(app, prefix, { store, registry, config, requireAdmin, readHistory, reviewHistory, ...modelServices });
  mountTdRoutes(app, prefix, requireAdmin, { enabled: !config.demo, ...tdServices });
  mountAdvisorMappingRoutes(app, prefix, { store, requireAdmin, config });
  mountFapConversationRoutes(app, prefix, { store, requireAdmin, config });
  app.get(`${prefix}/access/appearance`, requireAdmin, async (_req, res) => {
    res.json({ appearance: appearanceSettings(await readSettings()) });
  });
  app.patch(`${prefix}/access/appearance`, requireAdmin, async (req, res) => {
    const input = appearanceUpdateSchema.parse(req.body);
    const appearance = await settingsTransaction(settings => updateAppearance(settings, input, req.user.id));
    res.json({ appearance });
  });
  app.get(`${prefix}/access/grants`, requireAdmin, async (_req, res) => {
    if (!identity) throw new AppError(409, 'La identidad externa no está configurada.', 'INTEGRATION_PENDING');
    const users = store.readUsers ? await store.readUsers() : (await store.read()).users;
    res.json({ items: users.filter(user => user.externalId && user.externalGrant).map(({ id, externalId, name, role, active }) => ({ id, externalId, name, role, active })) });
  });
  app.post(`${prefix}/access/lookup`, requireAdmin, async (req, res) => {
    if (!identity) throw new AppError(409, 'La identidad externa no está configurada.', 'INTEGRATION_PENDING');
    const { username } = z.object({ username: z.string().trim().min(1).max(254) }).strict().parse(req.body);
    const source = await identity.lookup(username);
    if (!source) throw new AppError(404, 'No se encontró el usuario en Somos3C.', 'NOT_FOUND');
    res.json({ user: { id: source.id, username: source.username, name: source.name, active: source.active, changeRequired: source.changeRequired, blocked: source.blocked } });
  });
  app.post(`${prefix}/access/grants`, requireAdmin, async (req, res) => {
    if (!identity) throw new AppError(409, 'La identidad externa no está configurada.', 'INTEGRATION_PENDING');
    const input = grantSchema.parse(req.body);
    const source = await identity.byId(input.externalId);
    if (!source?.active) throw new AppError(422, 'El usuario de origen no está activo.', 'SOURCE_ACCOUNT_BLOCKED');
    if (source.sourceRoles.includes('super_admin')) throw new AppError(409, 'El superadministrador de origen ya tiene acceso administrativo.', 'SOURCE_ADMIN');
    const grant = await authenticationTransaction(state => {
      const id = externalUserId(source.id);
      let user = state.users.find(item => item.id === id);
      if (!user) { user = { id, externalId: source.id, email: `${id.replace(':', '-')}@pulso.local`, createdAt: new Date().toISOString() }; state.users.push(user); }
      delete user.loginOtp;
      Object.assign(user, { name: source.name, role: input.role, active: true, externalGrant: true, updatedBy: req.user.id, updatedAt: new Date().toISOString() });
      return { id, externalId: source.id, name: source.name, role: user.role, active: true };
    });
    res.status(201).json({ grant });
  });
  app.patch(`${prefix}/access/grants/:id`, requireAdmin, async (req, res) => {
    if (!identity) throw new AppError(409, 'La identidad externa no está configurada.', 'INTEGRATION_PENDING');
    const input = z.object({ role: z.enum(['admin', 'supervisor']).optional(), active: z.boolean().optional() }).strict().refine(value => value.role !== undefined || value.active !== undefined).parse(req.body);
    if (req.params.id === req.user.id && (input.active === false || input.role === 'supervisor')) throw new AppError(409, 'No puedes retirar tu propio acceso administrativo.', 'SELF_ACCESS');
    const grant = await authenticationTransaction(state => {
      const user = state.users.find(item => item.id === req.params.id && item.externalGrant);
      if (!user) throw new AppError(404, 'Acceso no encontrado.', 'NOT_FOUND');
      delete user.loginOtp;
      Object.assign(user, input, { updatedBy: req.user.id, updatedAt: new Date().toISOString() });
      return { id: user.id, externalId: user.externalId, name: user.name, role: user.role, active: user.active };
    });
    res.json({ grant });
  });
  app.get(`${prefix}/bootstrap`, async (_req, res) => {
    const state = store.readBootstrap ? await store.readBootstrap() : await readHistory();
    const dates = state.conversations.map(c => c.date).sort();
    const activityDates = state.conversations.map(c => c.activityDate || c.date).sort();
    res.json({
      flagTypes: flagTypes(state),
      mode: config.demo ? 'demo' : 'real', metadata: state.metadata, timezone: config.timezone,
      countries: (state.countries || countries).map(({ code, name }) => ({ code, name })),
      agents: [...new Map(state.conversations.map(c => [c.agent.id, { ...c.agent, country: c.country }])).values()],
      catalog: currentCatalog(state).map(v => ({ id: v.id, name: v.name, family: v.family, phase: v.phase, mark: v.mark, type: v.type, flagTypeId: flagTypeId(v), flagTypeSnapshot: v.flagTypeSnapshot, active: v.active, version: v.version, availability: catalogAvailability(v) })),
      dateRange: { min: dates.at(0) || null, max: dates.at(-1) || null },
      activityDateRange: { min: activityDates.at(0) || null, max: activityDates.at(-1) || null },
      integrations: status(state), reviewSelection: publicReviewSelection(state),
    });
  });
  app.get(`${prefix}/catalog`, async (req, res) => {
    const q = z.object({ q: z.string().max(300).optional(), family: z.string().max(120).optional(), type: z.enum(['Flag', 'Métrica', 'Descriptor', 'Calculado']).optional(), phase: z.coerce.number().int().min(1).max(3).optional(), active: z.enum(['true', 'false']).optional(), page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25) }).parse(req.query);
    const state = store.readCatalog ? await store.readCatalog() : await store.read();
    const normalized = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const catalog = currentCatalog(state);
    const filtered = catalog.filter(v => (!q.q || normalized(`${v.name} ${v.variable} ${v.definition}`).includes(normalized(q.q))) && (!q.family || v.family === q.family) && (!q.type || v.type === q.type) && (!q.phase || v.phase === q.phase) && (!q.active || v.active === (q.active === 'true'))).sort((a, b) => a.order - b.order);
    res.json({ items: filtered.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map(v => ({ ...v, availability: catalogAvailability(v) })), total: filtered.length, totalCatalog: catalog.length, totalActive: catalog.filter(v => v.active).length, families: [...new Set(catalog.map(v => v.family))], page: q.page, pageSize: q.pageSize });
  });
  app.post(`${prefix}/catalog`, requireAdmin, async (req, res) => {
    const input = createCatalogSchema.parse(req.body);
    const item = await catalogTransaction(state => {
      if (state.catalog.some(v => v.variable === input.variable)) throw new AppError(409, 'Ya existe una variable con ese código.', 'DUPLICATE_VARIABLE');
      const item = { ...input, id: input.variable, order: Math.max(0, ...state.catalog.map(v => v.order)) + 1, version: 1, template: false };
      assignFlagType(state, item); validateCatalog(item); state.catalog.push(item); saveCatalogVersion(state, item, req.user, 'crear'); return item;
    });
    res.status(201).json({ item });
  });
  app.post(`${prefix}/catalog/batch-status`, requireAdmin, async (req, res) => {
    const input = batchSchema.parse(req.body);
    if (new Set(input.items.map(v => v.id)).size !== input.items.length) throw new AppError(422, 'La selección contiene variables duplicadas.');
    const result = await catalogTransaction(state => {
      const selected = input.items.map(ref => {
        const item = state.catalog.find(v => v.id === ref.id);
        if (!item) throw new AppError(404, 'Una variable seleccionada ya no existe.');
        ensureVersion(item, ref.version); validateCatalog({ ...item, active: input.active }); return item;
      });
      let changed = 0;
      for (const item of selected) if (item.active !== input.active) {
        item.active = input.active; item.version++; changed++;
        saveCatalogVersion(state, item, req.user, input.active ? 'activar' : 'inactivar');
      }
      return { changed };
    });
    res.json(result);
  });
  app.get(`${prefix}/catalog/:id/history`, async (req, res) => {
    const state = store.readCatalog ? await store.readCatalog(req.params.id) : await store.read();
    if (!state.catalog.some(v => v.id === req.params.id)) throw new AppError(404, 'Variable no encontrada.');
    res.json({ items: state.catalogVersions.filter(v => v.itemId === req.params.id).reverse() });
  });
  app.patch(`${prefix}/catalog/:id`, requireAdmin, async (req, res) => {
    const { expectedVersion, ...input } = updateCatalogSchema.parse(req.body);
    const item = await catalogTransaction(state => {
      const current = state.catalog.find(v => v.id === req.params.id);
      if (!current) throw new AppError(404, 'Variable no encontrada.');
      ensureVersion(current, expectedVersion);
      const updated = { ...current, ...input, version: current.version + 1 };
      if (input.flagTypeId === undefined && (!['Flag', 'Calculado'].includes(input.type) || input.mark !== current.mark || input.polarity !== current.polarity)) { delete updated.flagTypeId; delete updated.flagTypeSnapshot; }
      assignFlagType(state, updated, current); validateCatalog(updated); Object.assign(current, updated);
      saveCatalogVersion(state, current, req.user, 'editar'); return current;
    });
    res.json({ item });
  });
  const persistExposures = async exposures => {
    if (!exposures.length) return;
    if (store.recordExposures) await store.recordExposures(exposures);
    else await store.transaction(state => {
      const existing = new Set(state.exposures.map(row => row.id));
      state.exposures.push(...exposures.filter(row => !existing.has(row.id)));
    });
  };
  const expose = (state, userId, conversations, profileId) => persistExposures(navigationExposures(state, userId, conversations, profileId));
  mountConversationExports(app, prefix, { store, config: { ...config, basePath }, persistExposures,
    directory: modelServices.exportDirectory,
    readInitial: (query, search) => query.reviewSelection ? readSelectedHistory(query.reviewSelection)
      : store.readForNavigation ? store.readForNavigation(query, { summaryOnly: true, textSearch: search }) : readHistory(),
  });
  app.get(`${prefix}/active`, async (req, res) => {
    const query = listQuerySchema.parse({ ...req.query, pageSize: req.query.pageSize || 12 });
    const requestedFigures = activeFiguresSchema.parse(req.query.figures);
    if (query.modelProfileId && req.user.role !== 'admin') throw new AppError(403, 'La consulta por modelo está disponible solo en administración.', 'FORBIDDEN');
    const state = store.readForNavigation ? await store.readForNavigation(query, { activeOnly: true, summaryOnly: true }) : await readHistory();
    const kinds = flagTypes(state).map(type => type.id);
    const figures = req.query.figures === undefined ? kinds : requestedFigures;
    if (figures.some(id => !kinds.includes(id))) throw new AppError(422, 'Un tipo de flag seleccionado no existe.', 'UNKNOWN_FLAG_TYPE');
    const reasons = new Map(state.conversations.map(c => [c.id, activeReason(c, state.settings)]));
    const active = { ...state, conversations: state.conversations.filter(c => reasons.get(c.id)) };
    const conversations = activeConversations(filteredConversations(active, query), figures, kinds).sort(activePriorityOrder);
    const items = conversations.slice((query.page - 1) * query.pageSize, query.page * query.pageSize)
      .map(c => ({ ...c, activeReason: reasons.get(c.id) }));
    const ids = new Set(items.map(c => c.id));
    await expose(state, req.user.id, state.conversations.filter(c => ids.has(c.id)), query.modelProfileId);
    await sendNavigationJson(req, res, { items, total: conversations.length, metrics: summarize(conversations),
      pending: conversations.filter(c => c.evaluationStatus !== 'evaluated' || c.sourceChanged).length,
      page: query.page, pageSize: query.pageSize, runs: publicOneOffRuns(state) });
  });
  app.get(`${prefix}/summary`, async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    if (query.modelProfileId && req.user.role !== 'admin') throw new AppError(403, 'La consulta por modelo está disponible solo en administración.', 'FORBIDDEN');
    const state = query.reviewSelection ? await readSelectedHistory(query.reviewSelection)
      : store.readForNavigation ? await store.readForNavigation(query, { summaryOnly: true }) : await readHistory();
    const conversations = filteredConversations(state, query);
    const visibleIds = new Set(conversations.map(c => c.id));
    await expose(state, req.user.id, state.conversations.filter(c => visibleIds.has(c.id)), query.modelProfileId);
    const priority = conversations.filter(c => c.p1 || c.p2).sort(priorityOrder);
    await sendNavigationJson(req, res, { metrics: summarize(conversations), conversations, priority: priority.slice(0, 3), priorityTotal: priority.length, metadata: state.metadata, reviewSelection: query.reviewSelection ? publicReviewSelection(state) : null });
  });
  const list = (search = false) => async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    if (query.modelProfileId && req.user.role !== 'admin') throw new AppError(403, 'La consulta por modelo está disponible solo en administración.', 'FORBIDDEN');
    const state = query.reviewSelection ? await readSelectedHistory(query.reviewSelection)
      : store.readForNavigation ? await store.readForNavigation(query, { summaryOnly: true, textSearch: search }) : await readHistory();
    const items = filteredConversations(state, query, search);
    await expose(state, req.user.id, state.conversations.filter(c => items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).some(v => v.id === c.id)), query.modelProfileId);
    await sendNavigationJson(req, res, { items: items.slice((query.page - 1) * query.pageSize, query.page * query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize, reviewSelection: query.reviewSelection ? publicReviewSelection(state) : null });
  };
  app.get(`${prefix}/conversations`, list());
  app.get(`${prefix}/search`, list(true));
  app.get(`${prefix}/conversations/:id`, async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    if (query.modelProfileId && req.user.role !== 'admin') throw new AppError(403, 'La consulta por modelo está disponible solo en administración.', 'FORBIDDEN');
    const state = query.reviewSelection ? await readSelectedHistory(query.reviewSelection)
      : store.readConversation ? await store.readConversation(req.params.id) : await readHistory();
    const conversation = state.conversations.find(c => c.id === req.params.id);
    if (!conversation) throw new AppError(404, 'No se encontró esta conversación.', 'NOT_FOUND');
    await expose(state, req.user.id, [conversation], query.modelProfileId);
    if (!config.demo && !query.modelProfileId && store.oneLakeQueries) {
      state.oneLakeQueries = await store.oneLakeQueries.readForConversation(conversation.id, sourceFingerprint(conversation));
    }
    const detail = conversationView(state, conversation, viewContext(state, query.modelProfileId), true);
    if (!config.demo && !query.modelProfileId && store.fapShortagePilot) {
      const checks = await store.fapShortagePilot.readForConversation(conversation.id, sourceFingerprint(conversation));
      detail.fapShortagePilot = presentFapPilot(checks.filter(row => row.documentId === conversation.sourceDocumentId), state.catalog);
    }
    // Read-only daily figures are separate from the original saved evaluation.
    if (req.user.role === 'admin' && store.customerData) {
      try {
        const customer = (await store.customerData.read([conversation])).get(conversation.id);
        detail.customerData = customer ? { status: 'processed', ...customer } : { status: 'pending' };
      } catch {
        detail.customerData = { status: 'unavailable' };
        console.error('No se pudieron consultar los datos del cliente.');
      }
    }
    detail.dailyMetrics = conversationDailyMetrics(conversation, { timezone: config.timezone });
    await sendNavigationJson(req, res, { conversation: detail, reviewSelection: query.reviewSelection ? publicReviewSelection(state) : null });
  });
  app.post(`${prefix}/conversations/:id/reviews`, async (req, res) => {
    const input = reviewSchema.parse(req.body);
    const review = await reviewHistory(state => recordReview(state, req.params.id, input, req.user));
    res.status(201).json({ review });
  });
  app.get(`${prefix}/evaluations`, requireAdmin, async (_req, res) => {
    await recoverEvaluationJobs(store);
    const state = store.readEvaluationMonitor ? await store.readEvaluationMonitor() : await store.read();
    const dualAvailable = localDualAvailable(state);
    res.json({ status: status(state), settings: state.settings,
      jobs: state.jobs.map(job => ({ ...job, modelProgress: evaluationModelProgress(state, job) })),
      limits: { manual: 100, comparison: 20, daily: 100 }, localDualAvailable: dualAvailable,
      localDualReady: !config.demo && !!store.readWithConversations && dualAvailable,
      activeCount: state.catalog.filter(v => v.active).length, mode: config.demo ? 'demo' : 'real' });
  });
  mountAutomationRoutes(app, prefix, { store, registry, requireAdmin, config });
  app.patch(`${prefix}/evaluations/settings`, requireAdmin, async (req, res) => {
    const { expectedVersion, ...input } = settingsSchema.parse(req.body);
    if (input.dailyEnabled && (config.demo || !store.readWithConversations)) throw new AppError(409, 'La evaluación diaria requiere Atom y Pulso en modo real.', 'INTEGRATION_PENDING');
    const settings = await store.transaction(state => {
      if (state.settings.evaluationMaintenance) throw new AppError(409, 'Se está renovando el histórico de evaluaciones.', 'EVALUATION_MAINTENANCE');
      if (input.dailyEnabled && !status(state).ready) throw new AppError(409, 'Completa la configuración de los modelos seleccionados.', 'AI_CONFIGURATION');
      ensureVersion(state.settings, expectedVersion);
      if (state.settings.automation) throw new AppError(409, 'Guarda la programación desde Configuración de evaluaciones.', 'AUTOMATION_CONFIGURATION_REQUIRED');
      state.settings = { ...state.settings, ...input, dailyStartedAt: state.settings.dailyStartedAt || (input.dailyEnabled ? new Date().toISOString() : null), version: state.settings.version + 1, updatedBy: req.user.name, updatedAt: new Date().toISOString() };
      return state.settings;
    });
    res.json({ settings });
  });
  app.post(`${prefix}/evaluations`, requireAdmin, async (req, res) => {
    const input = evaluationRequestSchema.parse(req.body);
    const state = await store.read();
    const dual = input.reviewMode === 'local-dual';
    if (!(dual ? localDualAvailable(state) : status(state).aiConfigured)) throw new AppError(409, dual ? 'Configura y habilita Gemma y Clef como modelos distintos.' : 'Configura y habilita los modelos de la política seleccionada.', 'EVALUATION_DISABLED');
    if (config.demo || !store.readWithConversations) throw new AppError(409, 'La evaluación requiere Atom y la base real de Pulso.', 'INTEGRATION_PENDING');
    const { job, completion } = await startEvaluationBatch(store, registry, { pendingOnly: input.scope === 'new', from: input.from, to: input.to, max: input.max, idempotencyKey: input.idempotencyKey, author: req.user,
      ...(dual ? { modelIds: state.settings.automation?.modelOrder || localDualModelIds, executionOrder: state.settings.automation?.executionOrder || 'model-first' } : {}) });
    completion.catch(error => console.error('Error en ejecución de Pulso:', error.code || error.name));
    res.status(202).json({ job });
  });
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Ruta no encontrada.' } }));
  app.use((error, _req, res, _next) => {
    if (error instanceof ZodError) return res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: error.issues.map(i => `${i.path.join('.') || 'Datos'}: ${i.message}`).join(' · ') } });
    if (error instanceof AppError) return res.status(error.status).json({ error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'El contenido JSON no es válido.' } });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'La solicitud supera el tamaño permitido.' } });
    const databaseError = error.code && /^(ER_|ECONN|ENOTFOUND|ETIMEDOUT)/.test(error.code);
    console.error('Error Pulso:', error.code || error.name);
    res.status(databaseError ? 503 : 500).json({ error: { code: databaseError ? 'DATABASE_UNAVAILABLE' : 'INTERNAL_ERROR', message: databaseError ? 'No se pudo acceder a una base de datos. Revisa las conexiones de Pulso y Atom.' : 'No se pudo completar la operación. No se ha confirmado ningún cambio.' } });
  });
  return app;
}
