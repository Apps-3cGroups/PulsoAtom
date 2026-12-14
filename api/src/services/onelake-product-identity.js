import { AppError } from '../errors.js';
import { GatewayApiClient } from './gatewayApiClient.js';
import { discoverGatewayTools } from './gatewayDiscovery.js';
import { priceCountries } from '../price-policy.js';

const fields = { unit: 'codigo_unidad_negocio', code: 'codigo_producto_regional', localCode: 'codigo_producto',
  name: 'nombre_producto', presentation: 'presentacion', publicPresentation: 'presentacion_publico',
  ingredient: 'principio_activo', concentration: 'concentracion', active: 'activo' };
const literal = text => `'${text.replaceAll("'", "''")}'`;
import { priceSearchTerms, productMatchesName } from './onelake-prices.js';
export async function lookupProductIdentity({ country, productName, env = process.env, fetchImpl = fetch, now = () => new Date() }) {
  const scope = priceCountries[country], terms = priceSearchTerms(productName);
  if (!scope || !terms.length) throw new AppError(422, 'Identifica el país y el producto.', 'PRODUCT_IDENTITY_SCOPE_REQUIRED');
  const { tools } = await discoverGatewayTools({ env, fetchImpl });
  if (!tools.some(t => t.key === 'onelake' && t.status === 'active')) throw new AppError(503, 'OneLake no está disponible.', 'ONELAKE_UNAVAILABLE');
  const client = new GatewayApiClient({ baseUrl: env.GATEWAY_BASE_URL, token: env.AGENT_SHARED_TOKEN,
    portalKey: env.GATEWAY_PORTAL_KEY ?? 'portal-pulso', timeoutMs: 60000, fetchImpl });
  const words = "regexp_replace(regexp_replace(regexp_replace(lower(strip_accents(replace(COALESCE(nombre_producto, ''), '+', ' plus '))), '([a-z])([0-9])', '\\1 \\2', 'g'), '([0-9])([a-z])', '\\1 \\2', 'g'), '[^a-z0-9]+', ' ', 'g')";
  const query = `SELECT ${Object.entries(fields).map(([alias, field]) => `CAST(${field} AS VARCHAR) AS "${alias}"`).join(', ')}
    FROM catalogo_productos WHERE codigo_unidad_negocio = ${literal(scope.unit)} AND TRY_CAST(activo AS INTEGER) = 1
    AND ${terms.map(term => `strpos(' ' || ${words} || ' ', ${literal(` ${term} `)}) > 0`).join(' AND ')}
    ORDER BY codigo_producto_regional`;
  const { response, requestId } = await client.invoke({ toolKey: 'onelake', method: 'POST', path: '/query',
    operation: 'verificar-identidad-producto', body: { query, max_rows: 30 } });
  const checkedAt = now().toISOString();
  const invalid = () => Object.assign(new AppError(502, 'OneLake devolvió datos de producto incompletos.', 'INVALID_PRODUCT_IDENTITY_RESPONSE'), { requestId });
  if (!requestId || !Array.isArray(response?.columns) || Object.keys(fields).some(f => !response.columns.includes(f))
    || !Array.isArray(response.rows) || response.rows.length > 30 || response.row_count !== response.rows.length
    || typeof response.truncated !== 'boolean') throw invalid();
  const products = response.rows.map(row => {
    if (!row || Object.keys(fields).some(f => row[f] !== null && typeof row[f] !== 'string')) throw invalid();
    const product = Object.fromEntries(Object.keys(fields).map(f => [f, row[f]?.trim() || null]));
    if (product.unit !== scope.unit || !product.code || !product.localCode || product.active !== '1' || !product.name || !productMatchesName(productName, product.name)) throw invalid();
    return product;
  });
  return { products: [...new Map(products.map(p => [JSON.stringify(p), p])).values()], requestId,
    checkedAt, truncated: response.truncated, unit: scope.unit };
}
