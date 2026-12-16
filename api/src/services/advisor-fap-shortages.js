import { z } from 'zod';
import { createHash } from 'node:crypto';
import { AppError } from '../errors.js';
import { discoverGatewayTools } from './gatewayDiscovery.js';
import { GatewayApiClient } from './gatewayApiClient.js';
import { fapProductNameScore, hasIdentifiedFapProductName } from './fap-product-name.js';
import { compareFapProducts, FAP_SIMILARITY_VERSION } from './fap-product-similarity.js';

const maxRows = 100;
const columns = {
  recordId: 'codigo_faltante',
  enteredAt: 'fecha_ingreso',
  unit: 'codigo_unidad_negocio',
  branch: 'codigo_sucursal',
  regionalProductCode: 'codigo_producto_regional',
  product: 'descripcion_producto',
  reason: 'razon',
  action: 'accion',
  username: 'usuario_ingreso',
  userKey: 'key_codigo_usuario',
};
const fields = Object.keys(columns);
const sqlLiteral = value => `'${value.replaceAll("'", "''")}'`;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && !value.startsWith('0000-');
}, 'Selecciona una fecha válida.');
export const fapShortagesQuery = z.object({
  date: day,
  unit: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,24}$/).optional(),
}).strict();
const identifier = z.string().trim().min(1).max(128).regex(/^[^\p{Cc}]+$/u);
const locationCode = z.string().trim().regex(/^[a-zA-Z0-9_-]{1,24}$/).transform(value => value.toUpperCase());
export const fapShortageWindow = z.object({
  reportedAt: z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value))),
  unit: locationCode,
  branch: locationCode,
  regionalProductCode: z.string().trim().regex(/^[a-zA-Z0-9_-]{1,40}$/),
}).strict();
export const fapPilotShortageWindow = fapShortageWindow.partial({ branch: true });
export const fapNameWindow = fapPilotShortageWindow.omit({ regionalProductCode: true }).extend({
  productName: z.string().trim().min(3).max(160).refine(hasIdentifiedFapProductName,
    'Identifica el producto por su nombre; una referencia genérica al medicamento no es suficiente.'),
});
export const fapImmediateInput = fapPilotShortageWindow.extend({
  checkedAt: z.string().datetime({ offset: true }),
  regionalProductCode: fapPilotShortageWindow.shape.regionalProductCode.optional(),
  productName: fapNameWindow.shape.productName.optional(),
}).refine(input => input.productName || input.regionalProductCode, 'Identifica el producto.')
  .refine(input => Date.parse(input.checkedAt) >= Date.parse(input.reportedAt), 'La consulta debe ser posterior al mensaje.');

async function queryShortages({ mapping, filters, matchesScope, operation, env, fetchImpl, byAlias = false }) {
  const byKey = !byAlias && !!mapping.faUserKey;
  const selector = identifier.parse(byKey ? mapping.faUserKey : mapping.faUsername);
  const { tools } = await discoverGatewayTools({ env, fetchImpl });
  if (!tools.some(tool => tool.key === 'onelake' && tool.status === 'active')) {
    throw new AppError(503, 'OneLake no está activa en el catálogo del Gateway para Pulso.', 'ONELAKE_UNAVAILABLE');
  }
  const client = new GatewayApiClient({
    baseUrl: env.GATEWAY_BASE_URL, token: env.AGENT_SHARED_TOKEN, portalKey: env.GATEWAY_PORTAL_KEY ?? 'portal-pulso',
    timeoutMs: 60000, fetchImpl,
  });
  const identity = byKey ? `TRIM(CAST(key_codigo_usuario AS VARCHAR)) = ${sqlLiteral(selector)}`
    : `LOWER(TRIM(CAST(usuario_ingreso AS VARCHAR))) = LOWER(${sqlLiteral(selector)})`;
  const select = Object.entries(columns).map(([alias, source]) => `CAST(${source} AS VARCHAR) AS "${alias}"`).join(', ');
  const { response, requestId } = await client.invoke({
    toolKey: 'onelake', method: 'POST', path: '/query', operation,
    body: {
      query: `SELECT ${select} FROM faltantes
        WHERE ${identity} AND ${filters.join(' AND ')}
        ORDER BY TRY_CAST(fecha_ingreso AS TIMESTAMP) DESC NULLS LAST, codigo_faltante`,
      max_rows: maxRows,
    },
  });
  const invalid = () => Object.assign(new AppError(502, 'OneLake devolvió una estructura inesperada para los faltantes.', 'INVALID_FAP_RESPONSE'), { requestId });
  if (!response || typeof response.truncated !== 'boolean' || !Array.isArray(response.columns)
    || fields.some(field => !response.columns.includes(field)) || !Array.isArray(response.rows)
    || response.rows.length > maxRows || response.row_count !== response.rows.length) throw invalid();
  const rows = response.rows.map(row => {
    if (!row || fields.some(field => row[field] !== null && typeof row[field] !== 'string')) throw invalid();
    const item = Object.fromEntries(fields.map(field => [field, row[field]?.trim() || null]));
    const matches = byKey ? item.userKey === selector : item.username?.toLowerCase() === selector.toLowerCase();
    if (!matches || !matchesScope(item)) throw invalid();
    return item;
  });
  const items = [...new Map(rows.map(row => [JSON.stringify(row), row])).values()];
  const observedUnits = [...new Set(items.map(row => row.unit?.toUpperCase()).filter(Boolean))].sort();
  const observedKeys = [...new Set(items.map(row => row.userKey).filter(Boolean))].sort();
  const ambiguous = observedUnits.length > 1 || observedKeys.length > 1;
  const observedFaUserKey = !byKey && !response.truncated && !ambiguous && observedUnits.length === 1 && observedKeys.length === 1
    && items.every(row => row.unit && row.userKey) ? observedKeys[0] : null;
  const result = { matchBy: byKey ? 'key' : 'alias', items, observedUnits, observedFaUserKey, ambiguous,
    truncated: response.truncated, requestId };
  if (JSON.stringify(result).includes(env.AGENT_SHARED_TOKEN.trim())) throw invalid();
  return result;
}

const unitFilter = unit => `UPPER(TRIM(CAST(codigo_unidad_negocio AS VARCHAR))) = ${sqlLiteral(unit)}`;

export async function findAdvisorFapImmediate({ mapping, input, env = process.env, fetchImpl = fetch }) {
  const { reportedAt, checkedAt, unit, branch, productName, regionalProductCode } = fapImmediateInput.parse(input);
  const start = Date.parse(reportedAt), end = Date.parse(checkedAt);
  const timestamp = value => `TIMESTAMPTZ ${sqlLiteral(new Date(value).toISOString())}`;
  const filters = [unitFilter(unit),
    `(TRY_CAST(fecha_ingreso AS TIMESTAMPTZ) BETWEEN ${timestamp(start)} AND ${timestamp(end)} OR TRY_CAST(fecha_ingreso AS TIMESTAMPTZ) IS NULL)`];
  if (branch) filters.push(`UPPER(TRIM(CAST(codigo_sucursal AS VARCHAR))) = ${sqlLiteral(branch)}`);
  if (regionalProductCode) filters.push(`TRIM(CAST(codigo_producto_regional AS VARCHAR)) = ${sqlLiteral(regionalProductCode)}`);
  const result = await queryShortages({ mapping, filters, env, fetchImpl, byAlias: true,
    operation: 'verificar-faltante-inmediato',
    matchesScope: item => item.unit?.toUpperCase() === unit && (!branch || item.branch?.toUpperCase() === branch)
      && (!regionalProductCode || item.regionalProductCode === regionalProductCode),
  });
  const comparisons = new Map(result.items.map(item => [item, regionalProductCode ? null : compareFapProducts(productName, item.product)]));
  const unidentifiedCount = result.items.filter(item => !item.product || comparisons.get(item)?.kind === 'unidentified').length;
  const complete = !!result.requestId && !result.truncated && !result.ambiguous && !unidentifiedCount && result.items.every(item => {
    const entered = fapReportTime(item.enteredAt);
    return item.recordId && item.product && item.branch && Number.isFinite(entered) && entered >= start && entered <= end;
  });
  const matches = result.items.flatMap(item => {
    const enteredAt = fapReportTime(item.enteredAt);
    if (!item.recordId || !item.branch || !Number.isFinite(enteredAt) || enteredAt < start || enteredAt > end) return [];
    const similarity = comparisons.get(item);
    const score = regionalProductCode ? 100 : similarity.score;
    if (!score) return [];
    return [{ ...item, score, ...(similarity ? { similarity } : {}), id: createHash('sha256').update(JSON.stringify([item.unit, item.branch,
      item.recordId, item.enteredAt, item.regionalProductCode, item.product])).digest('hex') }];
  }).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const rejected = result.items.filter(item => comparisons.get(item)?.kind === 'conflict')
    .map(item => ({ ...item, similarity: comparisons.get(item) }));
  return { requestId: result.requestId, truncated: result.truncated, complete, matches, scannedCount: result.items.length,
    similarityVersion: FAP_SIMILARITY_VERSION, unidentifiedCount, rejected,
    from: new Date(start).toISOString(), through: new Date(end).toISOString() };
}

export async function readAdvisorFapShortages({ mapping, date, unit, env = process.env, fetchImpl = fetch }) {
  const input = fapShortagesQuery.parse({ date, unit });
  const normalizedUnit = input.unit?.toUpperCase();
  const filters = [`TRY_CAST(fecha AS DATE) = DATE ${sqlLiteral(input.date)}`];
  if (normalizedUnit) filters.push(unitFilter(normalizedUnit));
  const result = await queryShortages({ mapping, filters,
    matchesScope: item => !normalizedUnit || item.unit?.toUpperCase() === normalizedUnit,
    operation: 'consultar-faltantes-asesor', env, fetchImpl });
  return { date: input.date, ...result };
}

// DuckDB emits TIMESTAMPTZ offsets as +00 or +00:00. A timezone-less
// value remains unverified so it cannot move a record into the window.
export function fapReportTime(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(value)) return NaN;
  const time = Date.parse(value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
  const subMillisecond = value.match(/\.\d{3}(\d+)/)?.[1];
  return subMillisecond ? time + Number(`0.${subMillisecond}`) : time;
}

export async function findAdvisorFapByName({ mapping, input, env = process.env, fetchImpl = fetch }) {
  const { reportedAt, unit, branch, productName } = fapNameWindow.parse(input);
  const start = Date.parse(reportedAt);
  const end = start + 48 * 60 * 60 * 1000;
  const timestamp = value => `TIMESTAMPTZ ${sqlLiteral(new Date(value).toISOString())}`;
  const filters = [unitFilter(unit),
    `TRY_CAST(fecha_ingreso AS TIMESTAMPTZ) BETWEEN ${timestamp(start)} AND ${timestamp(end)}`];
  if (branch) filters.push(`UPPER(TRIM(CAST(codigo_sucursal AS VARCHAR))) = ${sqlLiteral(branch)}`);
  const { items, requestId, truncated } = await queryShortages({
    mapping, filters, operation: 'buscar-faltante-por-nombre', env, fetchImpl, byAlias: true,
    matchesScope: item => item.unit?.toUpperCase() === unit && (!branch || item.branch?.toUpperCase() === branch),
  });
  const matches = items.flatMap(item => {
    const enteredAt = fapReportTime(item.enteredAt);
    if (!item.recordId || !item.branch || !Number.isFinite(enteredAt) || enteredAt < start || enteredAt > end) return [];
    const score = fapProductNameScore(productName, item.product);
    if (!score) return [];
    const id = createHash('sha256').update(JSON.stringify([item.unit, item.branch, item.recordId, item.enteredAt,
      item.regionalProductCode, item.product])).digest('hex');
    return [{ ...item, id, score }];
  }).sort((a, b) => b.score - a.score || a.product.localeCompare(b.product) || a.id.localeCompare(b.id));
  return { requestId, truncated, matches: matches.slice(0, 20) };
}

export async function verifyAdvisorFapWindow({ mapping, input, env = process.env, fetchImpl = fetch, pilot = false }) {
  const { reportedAt, unit, branch, regionalProductCode } = (pilot ? fapPilotShortageWindow : fapShortageWindow).parse(input);
  const start = Date.parse(reportedAt);
  const end = start + 48 * 60 * 60 * 1000;
  const filters = [unitFilter(unit), `TRIM(CAST(codigo_producto_regional AS VARCHAR)) = ${sqlLiteral(regionalProductCode)}`];
  if (branch) filters.push(`UPPER(TRIM(CAST(codigo_sucursal AS VARCHAR))) = ${sqlLiteral(branch)}`);
  const { matchBy, items, truncated, requestId } = await queryShortages({
    mapping, operation: pilot ? 'verificar-faltante-piloto' : 'verificar-ventana-faltante', env, fetchImpl, byAlias: pilot,
    filters,
    matchesScope: item => item.unit?.toUpperCase() === unit && (!branch || item.branch?.toUpperCase() === branch)
      && item.regionalProductCode === regionalProductCode,
  });
  const matches = items.filter(item => {
    const enteredAt = fapReportTime(item.enteredAt);
    return Number.isFinite(enteredAt) && enteredAt >= start && enteredAt <= end;
  });
  let reason = null;
  if (truncated) reason = 'consulta_truncada';
  else if (matches.length > 1) reason = 'varias_coincidencias';
  else if (items.some(item => !Number.isFinite(fapReportTime(item.enteredAt)))) reason = 'hora_de_ingreso_sin_verificar';
  else if (!pilot && matchBy !== 'key') reason = 'clave_de_fa_sin_verificar';
  else if (!matches.length) reason = 'cobertura_de_bi_sin_confirmar';
  else if (!matches[0].branch) reason = 'sucursal_del_registro_sin_verificar';
  else if (!matches[0].recordId) reason = 'codigo_de_registro_no_disponible';
  return {
    status: reason ? 'pendiente' : 'registrado', reason,
    from: new Date(start).toISOString(), through: new Date(end).toISOString(),
    matches, requestId,
  };
}
