import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from './errors.js';

export const integrationScopes = ['catalog:read', 'flags:read', 'evaluations:write', 'reviews:write', 'live:write'];
export const automaticIntegrationScopes = ['catalog:read', 'flags:read', 'evaluations:write', 'live:write'];
const clientsSchema = z.array(z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  tokenHash: z.string().regex(/^[a-f0-9]{64}$/),
  scopes: z.array(z.enum(integrationScopes)).min(1),
  countries: z.array(z.string().regex(/^(?:[A-Z]{2}|\*)$/)).min(1),
}).strict()).max(20);

export function parseIntegrationClients(value = []) {
  try {
    const clients = clientsSchema.parse(typeof value === 'string' ? JSON.parse(value) : value);
    if (new Set(clients.map(c => c.id)).size !== clients.length || new Set(clients.map(c => c.tokenHash)).size !== clients.length) throw new Error();
    return clients;
  } catch {
    // Never include the configuration or credentials in startup errors.
    throw new Error('PULSO_INTEGRATION_CLIENTS inválido: requiere clientes únicos con id, tokenHash SHA-256, scopes y countries.');
  }
}

export function integrationAuth(clients) {
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!clients.length) throw new AppError(503, 'La API de integración no está habilitada.', 'INTEGRATION_DISABLED');
    const match = /^Bearer ([A-Za-z0-9_-]{43,256})$/i.exec(req.get('Authorization') || '');
    const hash = createHash('sha256').update(match?.[1] || '').digest();
    const client = clients.find(c => timingSafeEqual(hash, Buffer.from(c.tokenHash, 'hex')));
    if (!match || !client) {
      res.set('WWW-Authenticate', 'Bearer realm="pulso-integration"');
      throw new AppError(401, 'Credencial de integración inválida.', 'INVALID_INTEGRATION_TOKEN');
    }
    req.integrationClient = client;
    next();
  };
}

export const hasCountry = (client, country) => client.countries.includes('*') || client.countries.includes(country);
export const requireIntegrationScope = scope => (req, _res, next) => {
  if (!req.integrationClient.scopes.includes(scope)) throw new AppError(403, 'La integración no tiene permiso para esta operación.', 'INTEGRATION_SCOPE_REQUIRED');
  next();
};

// The trusted backend supplies this ID from its authenticated session, never from
// a free-form browser field. Pulso still checks its own grant and source account.
export function integrationActor(store, identity) {
  return async (req, _res, next) => {
    const id = req.get('X-Pulso-User-Id');
    if (!id || id.length > 180) throw new AppError(401, 'Indica el usuario de Pulso en X-Pulso-User-Id.', 'INTEGRATION_USER_REQUIRED');
    const users = store.readUsers ? await store.readUsers() : (await store.read()).users;
    const user = users.find(u => u.id === id && u.active && ['admin', 'supervisor'].includes(u.role));
    if (!user) throw new AppError(403, 'El usuario no tiene acceso activo a Pulso.', 'PULSO_ACCESS_REQUIRED');
    if (user.externalId && !identity) throw new AppError(503, 'No está disponible la validación de la cuenta de origen.', 'IDENTITY_UNAVAILABLE');
    if (identity && user.externalId) {
      const source = await identity.byId(user.externalId);
      if (!source?.active || source.blocked || source.changeRequired || (!user.externalGrant && !source.sourceRoles.includes('super_admin'))) {
        throw new AppError(403, 'La cuenta de origen no permite acceso a Pulso.', 'SOURCE_ACCOUNT_BLOCKED');
      }
      req.integrationActor = { id: user.id, name: source.name, role: source.sourceRoles.includes('super_admin') ? 'admin' : user.role };
    } else req.integrationActor = { id: user.id, name: user.name, role: user.role };
    next();
  };
}
