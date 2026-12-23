import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from './errors.js';
import { normalizeEmail, readAccountByEmail } from './access-accounts.js';
import { sendMail } from './services/tdMailService.js';

const minute = 60_000;
const ttl = 5 * minute;
const windowMs = 15 * minute;
const requestSchema = z.object({ email: z.string().trim().email().max(254).transform(normalizeEmail) }).strict();
const verifySchema = requestSchema.extend({ code: z.string().regex(/^\d{6}$/, 'Escribe los seis dígitos.') });
const invalidCode = () => new AppError(401, 'Código incorrecto o vencido. Usa el último que recibiste o solicita otro.', 'INVALID_OTP');

export function mountOtpLogin(app, prefix, { store, config, identity, transaction, externalUserId, startSession, mail }) {
  const secret = config.otpSecret || randomBytes(32);
  const deliveryService = mail ?? { sendMail };
  if (Buffer.byteLength(secret) < 32) throw new Error('OTP_SECRET debe tener al menos 32 bytes.');
  const digest = (id, email, nonce, code) => createHmac('sha256', secret)
    .update(JSON.stringify([id, email, nonce, code])).digest();

  // Never trust a saved login alias as a delivery address. Check the source
  // again on verification, including accounts with no password in Somos.
  async function resolve(email) {
    if (email.endsWith('@pulso.local')) return null;
    const local = await readAccountByEmail(store, email);
    if (local) return !local.externalId && normalizeEmail(local.email) === email ? { id: local.id, email } : null;
    if (identity?.mode !== 'person-email') return null;
    let source;
    try { source = await identity.lookup(email, { institutionalOnly: true }); }
    catch (error) {
      if (error.code === 'AMBIGUOUS_IDENTITY') return null;
      throw error;
    }
    if (!source?.active || source.blocked || source.changeRequired) return null;
    return { id: externalUserId(source.id), email, source };
  }

  function authorizedUser(state, account) {
    if (!account) return null;
    const user = state.users.find(item => item.id === account.id && item.active);
    if (!user) return null;
    if (!account.source) return !user.externalId && normalizeEmail(user.email) === account.email ? user : null;
    if (user.externalId !== account.source.id || !user.externalGrant) return null;
    if (state.users.some(item => !item.externalId && normalizeEmail(item.email) === account.email)) return null;
    return user;
  }

  async function issue(email) {
    const account = await resolve(email);
    if (!account) return;
    const nonce = await transaction(state => {
      const user = authorizedUser(state, account);
      if (!user) return null;
      const now = Date.now();
      const recent = (user.otpRequests || []).filter(at => now - at < windowMs);
      if (recent.length >= 5 || now - recent.at(-1) < minute) return null;
      user.otpRequests = [...recent, now];
      user.loginOtp = { nonce: randomBytes(16).toString('hex'), expiresAt: now + ttl, attemptsLeft: 5 };
      user.lastOtpDelivery = { at: new Date(now).toISOString(), status: 'pending' };
      return user.loginOtp.nonce;
    });
    if (!nonce) return;
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    let accepted = false;
    try {
      const result = await deliveryService.sendMail({
        to: email, subject: 'Tu código de acceso a Pulso',
        text: `Tu código para entrar a Pulso es ${code}.\n\nVence en 5 minutos y solo funciona una vez. No compartas este código con nadie. Si no lo solicitaste, ignora este mensaje.`,
      });
      accepted = result?.success === true;
    } catch { /* Do not log the provider response, which can contain the code. */ }
    // SMTP never holds the authentication lock. A late response cannot
    // restore a superseded code or one revoked by an administrator.
    await transaction(state => {
      const user = state.users.find(item => item.id === account.id);
      if (user?.loginOtp?.nonce !== nonce) return;
      user.lastOtpDelivery.status = accepted ? 'accepted' : 'failed';
      if (accepted && authorizedUser(state, account)) user.loginOtp.digest = digest(user.id, email, nonce, code).toString('hex');
      else delete user.loginOtp;
    });
  }

  const realMode = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (config.demo) return next(new AppError(409, 'Esta operación requiere el modo real.', 'DEMO_MODE'));
    next();
  };
  const limit = (max, skipSuccessfulRequests = false) => rateLimit({
    windowMs, limit: max, skipSuccessfulRequests, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT', message: 'Demasiados intentos. Intenta de nuevo en unos minutos.' } },
  });
  app.post(`${prefix}/auth/otp/request`, realMode, limit(60), (req, res) => {
    const { email } = requestSchema.parse(req.body);
    if (!mail && !process.env.TD_API_BASE_URL && !process.env['URL-Base']) {
      throw new AppError(503, 'El envío de códigos no está disponible. Contacta al administrador.', 'OTP_UNAVAILABLE');
    }
    // Keep directory matches, throttling and mail latency out of the public response.
    void issue(email).catch(() => console.error('Pulso: no se pudo procesar la solicitud de código.'));
    res.status(202).json({ message: 'Si tu correo tiene acceso, recibirás un código de seis dígitos.' });
  });

  app.post(`${prefix}/auth/otp/verify`, realMode, limit(60, true), async (req, res) => {
    const { email, code } = verifySchema.parse(req.body);
    const account = await resolve(email);
    const signedIn = await startSession(req, res, state => {
      const user = authorizedUser(state, account);
      const otp = user?.loginOtp;
      if (!otp?.digest) return null;
      if (otp.expiresAt <= Date.now()) { delete user.loginOtp; return null; }
      if (!timingSafeEqual(Buffer.from(otp.digest, 'hex'), digest(user.id, email, otp.nonce, code))) {
        if (--otp.attemptsLeft <= 0) delete user.loginOtp;
        return null;
      }
      delete user.loginOtp;
      user.otpVerifiedAt = new Date().toISOString();
      if (account.source) {
        user.loginEmail = email;
        user.name = account.source.name;
      }
      return user;
    });
    if (!signedIn) throw invalidCode();
  });
}
