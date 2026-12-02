// Copiar al BACKEND del portal consumidor. Node.js >= 20.19, sin dependencias.
// La base incluye /pulsoAtom/api/integrations/v1. Nunca enviar el token al navegador.
import { setTimeout as delay } from 'node:timers/promises';

export class PulsoError extends Error {
  constructor(message, { status = 0, code = 'NETWORK_ERROR', retryAfter = null, details = null } = {}) {
    super(message); Object.assign(this, { name: 'PulsoError', status, code, retryAfter, details });
  }
}
export function createPulsoLiveClient({ baseUrl, token, fetchImpl = fetch }) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('Base URL de Pulso inválida.');
  if (!token) throw new Error('Falta el token de Pulso en el backend.');
  const base = url.href.replace(/\/$/, '');
  async function request(path, { method = 'GET', body, userId, idempotencyKey, signal, retries = 3, timeoutMs = 35000 } = {}) {
    if (method !== 'GET' && !idempotencyKey) throw new Error('Guardar y proporcionar un Idempotency-Key por operación.');
    const encodedBody = body === undefined ? undefined : JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted();
      try {
        const response = await fetchImpl(`${base}${path}`, { method,
          headers: { Authorization: `Bearer ${token}`,
            ...(encodedBody === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(userId ? { 'X-Pulso-User-Id': userId } : {}),
            ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
          ...(encodedBody === undefined ? {} : { body: encodedBody }),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        });
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new PulsoError(payload?.error?.message || 'Pulso no pudo completar la solicitud.', {
          status: response.status, code: payload?.error?.code || 'HTTP_ERROR', details: payload?.error?.details,
          retryAfter: Number(response.headers.get('Retry-After')) || null,
        });
        if (!payload) throw new PulsoError('Respuesta JSON inválida de Pulso.', { status: 502, code: 'INVALID_RESPONSE' });
        return payload;
      } catch (error) {
        signal?.throwIfAborted();
        const normalized = error instanceof PulsoError ? error : new PulsoError('No se pudo contactar a Pulso.');
        const retryable = normalized.status === 0 || [429, 500, 502, 503, 504].includes(normalized.status);
        if (!retryable || attempt >= retries) throw normalized;
        await delay(Math.min(60000, normalized.retryAfter ? normalized.retryAfter * 1000 : 1000 * 2 ** attempt), undefined, { signal });
      }
    }
  }
  const conversationPath = id => `/live/conversations/${encodeURIComponent(id)}`;
  const changes = ({ cursor, wait = 25, limit = 100, signal } = {}) => {
    const query = new URLSearchParams({ wait: String(wait), limit: String(limit) });
    if (cursor !== undefined && cursor !== null) query.set('after', String(cursor));
    return request(`/live/changes?${query}`, { signal });
  };
  return {
    catalog: ({ signal } = {}) => request('/catalog', { signal }),
    sendSnapshot: (snapshot, { idempotencyKey, signal }) => request('/live/conversations', { method: 'POST', body: snapshot, idempotencyKey, signal }),
    resolve: (externalId, { signal } = {}) => request(`/live/conversations/resolve?${new URLSearchParams({ externalId })}`, { signal }),
    flags: (id, { userId, signal }) => {
      if (!userId) throw new Error('El backend debe resolver el usuario autenticado de Pulso.');
      return request(`${conversationPath(id)}/flags`, { userId, signal });
    },
    requestAnalysis: (id, { idempotencyKey, signal }) => request(`${conversationPath(id)}/evaluations`, { method: 'POST', body: {}, idempotencyKey, signal }),
    changes,
    async *watchChanges({ cursor, signal } = {}) {
      while (!signal?.aborted) {
        const page = await changes({ cursor, signal });
        // Persist page.nextCursor only AFTER handling every event successfully.
        yield page;
        cursor = page.nextCursor;
      }
    },
  };
}
