import { z } from 'zod';

export const liveDefaults = { enabled: false, debounceMs: 3000, maxWaitMs: 15000, maxConcurrent: 1,
  maxAttempts: 3, retryMs: 10000, leaseMs: 90000, tickMs: 1000, retentionDays: 7 };
export function liveConfigFromEnv(env) {
  const positive = (name, fallback, max) => z.coerce.number().int().min(1).max(max).parse(env[name] ?? fallback);
  try {
    return { ...liveDefaults, enabled: env.PULSO_LIVE_ENABLED === 'true',
      debounceMs: positive('PULSO_LIVE_DEBOUNCE_MS', 3000, 30000),
      maxWaitMs: positive('PULSO_LIVE_MAX_WAIT_MS', 15000, 60000),
      maxConcurrent: positive('PULSO_LIVE_CONCURRENCY', 1, 4),
      retentionDays: positive('PULSO_LIVE_RETENTION_DAYS', 7, 90) };
  } catch { throw new Error('Configuración PULSO_LIVE inválida. Revisa los límites de api/.env.example.'); }
}
