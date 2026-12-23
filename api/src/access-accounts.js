import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { AppError } from './errors.js';
import { hashPassword, newToken, tokenHash, requireAdmin, userDisplayName } from './auth.js';
import { sendMail } from './services/tdMailService.js';

export const normalizeEmail = value => String(value || '').trim().toLowerCase();
export const isLocalAccount = user => !!user && !user.externalId;
export const accountEmail = user => user.loginEmail || (!user.email?.endsWith('@pulso.local') ? user.email : null);
function deliverySummary({ at, status }) {
  return { at, status: status === 'pending' && Date.now() - Date.parse(at) > 60_000 ? 'unconfirmed' : status };
}
export const accountSummary = user => ({ id: user.id, name: userDisplayName(user), email: accountEmail(user), role: user.role,
  active: user.active, sourceManaged: !!user.externalId && (!user.externalGrant || !!user.sourceAdministrator), provider: isLocalAccount(user) ? 'local' : 'somos',
  pendingActivation: isLocalAccount(user) && !user.passwordHash && !user.otpVerifiedAt,
  ...(user.lastOtpDelivery && { lastOtpDelivery: deliverySummary(user.lastOtpDelivery) }) });
export const readAccounts = store => store.readUsers ? store.readUsers() : store.read().then(state => state.users);
export const readAccountByEmail = async (store, email) => store.readUserByEmail ? store.readUserByEmail(email)
  : (await readAccounts(store)).find(user => normalizeEmail(user.email) === normalizeEmail(email));
export function auditAccess(user, action, actorId, detail = {}) {
  (user.accessHistory ||= []).push({ action, actorId, at: new Date().toISOString(), ...detail });
}
const duplicate = () => new AppError(409, 'Ese correo ya tiene una cuenta en Pulso. Edita su acceso en el listado.', 'ACCOUNT_EXISTS');
const inactiveSource = () => new AppError(403, 'La cuenta de Somos está inactiva, bloqueada o requiere actualizar su contraseña.', 'SOURCE_ACCOUNT_BLOCKED');
const emailSchema = z.string().trim().email().max(254).transform(normalizeEmail);
const roleSchema = z.enum(['admin', 'supervisor']);
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const recoveryMessage = 'Si el correo corresponde a una cuenta propia de Pulso activa, recibirás un enlace. Si usas tus credenciales de Somos, recupera la contraseña allí o contacta al administrador.';

export function mountAccessAccounts(app, prefix, { store, config, identity, transaction, externalUserId, mail = { sendMail } }) {
  const realMode = (_req, _res, next) => config.demo ? next(new AppError(409, 'Esta operación requiere el modo real.', 'DEMO_MODE')) : next();
  const issueLink = (user, actorId) => {
    const token = newToken();
    const purpose = user.passwordHash || user.otpVerifiedAt ? 'reset' : 'activation';
    user.passwordSetup = { tokenHash: tokenHash(token), purpose, createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + (purpose === 'activation' ? 24 : 1) * 3600000).toISOString() };
    auditAccess(user, 'password_link', actorId, { purpose });
    // The fragment is not sent in HTTP requests or Referer headers.
    const url = new URL(`${prefix.slice(0, -4)}/activar-clave`, config.origin);
    url.hash = `token=${token}`;
    return { url: url.href, expiresAt: user.passwordSetup.expiresAt };
  };
  const deliver = async (user, link) => {
    try {
      const result = await mail.sendMail({ to: user.email, subject: 'Define tu contraseña de Pulso',
        text: `Hola ${user.name},\n\nUsa este enlace para definir tu contraseña de Pulso:\n${link.url}\n\nVence el ${link.expiresAt} y funciona una sola vez. Después ingresa con tu correo y contraseña en Pulso.\n\nSi no esperabas este acceso, contacta al administrador.` });
      return result?.success ? 'sent' : 'manual';
    } catch { return 'manual'; }
  };
  const publicLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT', message: 'Demasiados intentos. Intenta de nuevo en unos minutos.' } } });
  app.post(`${prefix}/auth/password/request`, realMode, publicLimiter, async (req, res) => {
    const { email } = z.object({ email: emailSchema }).strict().parse(req.body);
    const delivery = await transaction(state => {
      const user = state.users.find(user => isLocalAccount(user) && normalizeEmail(user.email) === email && user.active);
      if (!user || Date.now() - Date.parse(user.passwordSetup?.createdAt) < 60000) return null;
      return { user: { email: user.email, name: user.name }, link: issueLink(user, user.id) };
    });
    // Keep account existence out of the public response and its SMTP latency.
    if (delivery) void deliver(delivery.user, delivery.link);
    res.set('Cache-Control', 'no-store').json({ message: recoveryMessage });
  });
  app.post(`${prefix}/auth/password/complete`, realMode, publicLimiter, async (req, res) => {
    const { token, password } = z.object({ token: tokenSchema, password: z.string().min(12, 'Usa al menos 12 caracteres.').max(200) }).strict().parse(req.body);
    const digest = tokenHash(token);
    const passwordHash = hashPassword(password);
    await transaction(state => {
      const user = state.users.find(user => isLocalAccount(user) && user.active && user.passwordSetup?.tokenHash === digest
        && Date.parse(user.passwordSetup.expiresAt) > Date.now());
      if (!user) throw new AppError(400, 'El enlace venció o ya fue utilizado. Solicita uno nuevo.', 'PASSWORD_LINK_INVALID');
      user.passwordHash = passwordHash;
      user.passwordChangedAt = new Date().toISOString();
      delete user.passwordSetup;
      delete user.loginOtp;
      state.sessions = state.sessions.filter(session => session.userId !== user.id);
      auditAccess(user, 'password_set', user.id);
    });
    res.set('Cache-Control', 'no-store').json({ message: 'Contraseña guardada. Ya puedes iniciar sesión con tu correo.' });
  });
  app.get(`${prefix}/access/users`, requireAdmin, realMode, async (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ items: (await readAccounts(store)).map(accountSummary) });
  });
  app.post(`${prefix}/access/users`, requireAdmin, realMode, async (req, res) => {
    const input = z.object({ name: z.string().trim().min(2).max(100), email: emailSchema, role: roleSchema }).strict().parse(req.body);
    // Check Somos aliases before reserving a local login; never create a password
    // bypass for an existing blocked/inactive external identity.
    const source = identity ? await identity.lookup(input.email) : null;
    if (source && (!source.active || source.blocked || source.changeRequired)) throw inactiveSource();
    const result = await transaction(state => {
      if (state.users.some(user => normalizeEmail(user.email) === input.email || normalizeEmail(accountEmail(user)) === input.email)) throw duplicate();
      let user, link;
      if (source) {
        const id = externalUserId(source.id);
        if (state.users.some(user => user.id === id)) throw duplicate();
        user = { id, externalId: source.id, externalGrant: true, loginEmail: input.email,
          email: `${id.replace(':', '-')}@pulso.local`, sourceAdministrator: source.sourceRoles.includes('super_admin'), name: source.name, role: source.sourceRoles.includes('super_admin') ? 'admin' : input.role };
      } else user = { id: randomUUID(), name: input.name, email: input.email, role: input.role };
      Object.assign(user, { active: true, createdAt: new Date().toISOString(), createdBy: req.user.id });
      auditAccess(user, 'created', req.user.id, { role: user.role, provider: source ? 'somos' : 'local' });
      if (!source) link = issueLink(user, req.user.id);
      state.users.push(user);
      return { user, link };
    });
    const delivery = result.link ? await deliver(result.user, result.link) : null;
    res.status(201).set('Cache-Control', 'no-store').json({ user: accountSummary(result.user),
      ...(result.link && { setup: { ...result.link, delivery } }) });
  });
  app.patch(`${prefix}/access/users/:id`, requireAdmin, realMode, async (req, res) => {
    const input = z.object({ name: z.string().trim().min(2).max(100).optional(), role: roleSchema.optional(), active: z.boolean().optional() })
      .strict().refine(value => Object.keys(value).length > 0).parse(req.body);
    const user = await transaction(state => {
      const user = state.users.find(item => item.id === req.params.id);
      if (!user) throw new AppError(404, 'Usuario no encontrado.', 'NOT_FOUND');
      if (user.id === req.user.id && (input.active === false || input.role === 'supervisor')) throw new AppError(409, 'No puedes retirar tu propio acceso administrativo.', 'SELF_ACCESS');
      if (!isLocalAccount(user) && input.name !== undefined) throw new AppError(422, 'El nombre de esta cuenta se administra en Somos.', 'EXTERNAL_NAME');
      if (user.externalId && (!user.externalGrant || user.sourceAdministrator)) throw new AppError(409, 'Este acceso administrativo se gestiona en Somos.', 'SOURCE_ADMIN');
      const revokeSessions = input.active === false || input.role !== undefined && input.role !== user.role;
      Object.assign(user, input, { updatedAt: new Date().toISOString(), updatedBy: req.user.id });
      if (revokeSessions) state.sessions = state.sessions.filter(session => session.userId !== user.id);
      if (revokeSessions) delete user.loginOtp;
      if (input.active === false) delete user.passwordSetup;
      auditAccess(user, 'updated', req.user.id, input);
      return user;
    });
    res.json({ user: accountSummary(user) });
  });
  app.post(`${prefix}/access/users/:id/password-link`, requireAdmin, realMode, async (req, res) => {
    z.object({}).strict().parse(req.body);
    const { user, link } = await transaction(state => {
      const user = state.users.find(item => item.id === req.params.id);
      if (!isLocalAccount(user) || !user.active) throw new AppError(409, 'Solo puedes generar un enlace para una cuenta propia de Pulso activa.', 'PASSWORD_LINK_UNAVAILABLE');
      return { user, link: issueLink(user, req.user.id) };
    });
    res.set('Cache-Control', 'no-store').json({ user: accountSummary(user), setup: { ...link, delivery: await deliver(user, link) } });
  });
}
