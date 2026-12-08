import { AppError } from '../errors.js';
import { GatewayApiClient } from './gatewayApiClient.js';
import { discoverGatewayTools } from './gatewayDiscovery.js';
import { priceCountries } from '../price-policy.js';
import { priceSearchTerms, productMatchesName } from './onelake-prices.js';

const fields = { unit: 'codigo_unidad_negocio', code: 'codigo_producto_regional', localCode: 'codigo_producto',
  name: 'nombre_producto', active: 'activo', substituteCode: 'codigo_producto_sustituto',
  substituteName: 'nombre_producto_sustituto', substituted: 'sustituido' };
const targetFields = { unit: 'codigo_unidad_negocio', code: 'codigo_producto_regional', localCode: 'codigo_producto',
  name: 'nombre_producto', active: 'activo', ownBrand: 'marca_propia', presentation: 'presentacion' };
const literal = value => `'${value.replaceAll("'", "''")}'`;
export function substitutionQuery(country, productName) {
  const scope = priceCountries[country], terms = priceSearchTerms(productName);
  if (!scope || !terms.length) throw new AppError(422, 'Identifica el país y el producto.', 'SUBSTITUTION_SCOPE_REQUIRED');
  const words = "regexp_replace(regexp_replace(regexp_replace(lower(strip_accents(replace(COALESCE(p.nombre_producto, ''), '+', ' plus '))), '([a-z])([0-9])', '\\1 \\2', 'g'), '([0-9])([a-z])', '\\1 \\2', 'g'), '[^a-z0-9]+', ' ', 'g')";
  return `SELECT ${Object.entries(fields).map(([alias, field]) => `CAST(p.${field} AS VARCHAR) AS "${alias}"`).join(', ')},
    ${Object.entries(targetFields).map(([alias, field]) => `CAST(s.${field} AS VARCHAR) AS "target_${alias}"`).join(', ')}
    FROM catalogo_productos p LEFT JOIN catalogo_productos s
      ON s.codigo_unidad_negocio = p.codigo_unidad_negocio AND s.codigo_producto = p.codigo_producto_sustituto
      AND TRY_CAST(p.codigo_producto_sustituto AS BIGINT) > 0
    WHERE p.codigo_unidad_negocio = ${literal(scope.unit)} AND TRY_CAST(p.activo AS INTEGER) = 1
      AND ${terms.map(term => `strpos(' ' || ${words} || ' ', ${literal(` ${term} `)}) > 0`).join(' AND ')}
    ORDER BY p.codigo_producto_regional, s.codigo_producto_regional`;
}
export async function lookupSubstitutions({ country, productName, env = process.env, fetchImpl = fetch, now = () => new Date() }) {
  const query = substitutionQuery(country, productName);
  const { tools } = await discoverGatewayTools({ env, fetchImpl });
  if (!tools.some(t => t.key === 'onelake' && t.status === 'active')) throw new AppError(503, 'OneLake no está disponible.', 'ONELAKE_UNAVAILABLE');
  const client = new GatewayApiClient({ baseUrl: env.GATEWAY_BASE_URL, token: env.AGENT_SHARED_TOKEN,
    portalKey: env.GATEWAY_PORTAL_KEY ?? 'portal-pulso', timeoutMs: 60000, fetchImpl });
  const { response, requestId } = await client.invoke({ toolKey: 'onelake', method: 'POST', path: '/query',
    operation: 'verificar-sustituto-declarado', body: { query, max_rows: 50 } });
  const keys = [...Object.keys(fields), ...Object.keys(targetFields).map(k => `target_${k}`)];
  const invalid = () => Object.assign(new AppError(502, 'OneLake devolvió una relación de sustitución incompleta.', 'INVALID_SUBSTITUTION_RESPONSE'), { requestId });
  if (!requestId || !Array.isArray(response?.columns) || keys.some(k => !response.columns.includes(k))
    || !Array.isArray(response.rows) || response.rows.length > 50 || response.row_count !== response.rows.length
    || typeof response.truncated !== 'boolean') throw invalid();
  const products = new Map();
  for (const row of response.rows) {
    if (!row || keys.some(k => row[k] !== null && (typeof row[k] !== 'string' || row[k].length > 1000))) throw invalid();
    const read = (definition, prefix = '') => Object.fromEntries(Object.keys(definition).map(k => [k, row[`${prefix}${k}`]?.trim() || null]));
    const product = read(fields), target = read(targetFields, 'target_');
    if (product.unit !== priceCountries[country].unit || product.active !== '1' || !product.code || !product.localCode
      || !productMatchesName(productName, product.name)) throw invalid();
    if (target.unit && target.unit !== product.unit) throw invalid();
    const key = JSON.stringify(product);
    if (!products.has(key)) products.set(key, { ...product, substitutes: [] });
    if (Object.values(target).some(Boolean) && !products.get(key).substitutes.some(t => JSON.stringify(t) === JSON.stringify(target))) products.get(key).substitutes.push(target);
  }
  return { products: [...products.values()], unit: priceCountries[country].unit, requestId,
    checkedAt: now().toISOString(), truncated: response.truncated };
}
