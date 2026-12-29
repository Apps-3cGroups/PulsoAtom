import { randomUUID } from 'node:crypto';
import { GatewayApiClient } from '../src/services/gatewayApiClient.js';
import { discoverGatewayTools } from '../src/services/gatewayDiscovery.js';
import assert from 'node:assert/strict';
import { databaseConfig, atomDatabaseConfig } from '../src/config.js';
import { MysqlStore, AtomHistoryStore } from '../src/store.js';
import { AtomReader } from '../src/atom.js';
import { selectedEvaluation, digest, sourceFingerprint } from '../src/evaluation-context.js';
import { PRICE_FLAG, priceCents, priceCountries } from '../src/price-policy.js';
import { comparePrice, summarizePrices } from '../src/final-price.js';
import { priceChecklistResult } from '../src/price-review.js';
import { samePresentation } from '../src/price-claims.js';
import { productMatchesName } from '../src/services/onelake-prices.js';

const [auditId, mode, expected] = process.argv.slice(2);
const capture = auditId === '--capture';
if (!capture) assert.match(auditId || '', /^[0-9a-f-]{36}$/);
else assert.ok(!mode);
assert.ok(!mode || mode === '--apply' && expected);
const parse = x => typeof x === 'string' ? JSON.parse(x) : x;
const base = new MysqlStore(databaseConfig()), reader = new AtomReader(atomDatabaseConfig(), 'America/Tegucigalpa');
const store = new AtomHistoryStore(base, reader);
const db = await base.pool.getConnection();
const q = async (sql, args = []) => (await db.query(sql, args))[0];
try {
  const candidates = await q(`SELECT DISTINCT p.id,p.conversation_id AS cid,p.result,p.source_hash,
      SHA2(CAST(p.result AS CHAR),256) AS fingerprint, o.payload->>'$.evaluationId' AS ref
    FROM price_verifications p JOIN operational_refs o ON o.id=p.conversation_id
    JOIN JSON_TABLE(p.result,'$.cases[*]' COLUMNS (
      cents BIGINT PATH '$.catalogCents', outcome INT PATH '$.value', basePrice VARCHAR(30) PATH '$.product.basePrice'
    )) x
    WHERE p.completed_at IS NOT NULL AND p.lease_token IS NULL AND p.result IS NOT NULL
      AND JSON_CONTAINS(p.payload->'$.evaluationIds',o.payload->'$.evaluationId')
      AND p.result->'$.priceCorrection' IS NULL
      AND x.cents>0 AND x.outcome IS NOT NULL AND x.basePrice IS NULL
    ORDER BY p.id LIMIT 51`);
  assert.ok(candidates.length <= 50);
  const ids = candidates.map(r => r.cid);
  if (!ids.length) { console.log('Sin comparaciones pendientes de corregir.'); }
  else if (capture) {
    const filter = new Set();
    for (const row of candidates) {
      const result = parse(row.result);
      for (const { product, status } of result.cases) {
        if (status !== 'evaluado' || product?.basePrice != null) continue;
        assert.ok(product?.unit && product.unit === priceCountries[result.country]?.unit);
        assert.match(product.code, /^\d{1,16}$/);
        filter.add(`(codigo_unidad_negocio='${product.unit}' AND codigo_producto_regional=${product.code})`);
      }
    }
    assert.ok(filter.size && filter.size <= 50);
    const { tools } = await discoverGatewayTools();
    assert.ok(tools.some(t => t.key === 'onelake' && t.status === 'active'));
    const env = process.env;
    const client = new GatewayApiClient({ baseUrl: env.GATEWAY_BASE_URL, token: env.AGENT_SHARED_TOKEN,
      portalKey: env.GATEWAY_PORTAL_KEY ?? 'portal-pulso', timeoutMs: 60000 });
    const query = `SELECT codigo_unidad_negocio AS unit, CAST(codigo_producto_regional AS VARCHAR) AS code,
      CAST(codigo_producto AS VARCHAR) AS localCode, nombre_producto AS name, CAST(precio_producto AS VARCHAR) AS price,
      CAST(impuesto_obligatorio AS VARCHAR) AS taxable, CAST(admite_isv_tercera AS VARCHAR) AS thirdTax,
      CAST(presentacion AS VARCHAR) AS presentation, CAST(unidad_de_compra AS VARCHAR) AS purchaseUnit,
      CAST(unidad_de_fraccionamiento AS VARCHAR) AS fractionUnit FROM catalogo_productos
      WHERE TRY_CAST(activo AS INTEGER)=1 AND (${[...filter].join(' OR ')}) LIMIT 80`;
    const { requestId, response } = await client.invoke({ toolKey: 'onelake', method: 'POST', path: '/query',
      operation: 'verificar-precio-actual', body: { query, max_rows: 80 } });
    assert.ok(requestId && response.truncated === false && response.rows.length === filter.size);
    const id = randomUUID();
    await q('INSERT INTO price_reference_audits (id, checked_at, payload) VALUES (?, UTC_TIMESTAMP(3), ?)',
      [id, JSON.stringify({ prices: { requestId, rows: response.rows, truncated: false } })]);
    console.log('Referencia privada', id);
  } else {
    const [audit] = await q(`SELECT checked_at, payload FROM price_reference_audits
      WHERE id=? AND checked_at BETWEEN UTC_TIMESTAMP(3) - INTERVAL 1 HOUR AND UTC_TIMESTAMP(3)`, [auditId]);
    const prices = parse(audit?.payload)?.prices;
    assert.ok(prices?.requestId && prices.truncated === false && prices.rows.length);
    const state = await store.readFapRecoveryContext(ids);
    const plan = [];
    for (const row of candidates) {
      const result = parse(row.result);
      const conversation = state.conversations.find(c => c.id === row.cid);
      const evaluation = conversation && selectedEvaluation(state, conversation);
      if (!evaluation || result.sourceHash !== row.source_hash || evaluation.sourceHash !== result.sourceHash
        || sourceFingerprint(conversation) !== result.sourceHash || conversation.country !== result.country
        || conversation.sourceDocumentId !== result.documentId || conversation.evaluationId !== row.ref
        || result.conversationId !== row.cid || result.jobId !== evaluation.jobId || result.evaluationIds.length !== 2
        || !result.evaluationIds.every(id => evaluation.modelReviews?.some(m => m.evaluationId === id))) {
        console.log(row.cid, 'omitida por versión', { evaluation: !!evaluation, source: evaluation?.sourceHash === result.sourceHash,
          content: !!conversation && sourceFingerprint(conversation) === result.sourceHash, ref: conversation?.evaluationId === row.ref,
          job: result.jobId === evaluation?.jobId, pair: evaluation?.modelReviews?.length }); continue;
      }
      const scope = priceCountries[result.country];
      const previous = [];
      for (const [index, item] of result.cases.entries()) {
        if (item.status !== 'evaluado' || item.value == null || item.product?.basePrice != null) continue;
        const matches = prices.rows.filter(p => p.unit === scope.unit && p.code === item.product?.code);
        const product = matches[0];
        if (matches.length !== 1 || !item.requestId || !Number.isSafeInteger(item.quotedCents) || item.quotedCents <= 0
          || item.currency !== scope.currency || result.currency !== scope.currency || result.unit !== scope.unit
          || !['unit','localCode','name','presentation','fractionUnit','purchaseUnit'].every(k => product[k] === item.product[k])
          || !productMatchesName(item.productName, product.name) || !samePresentation(item, product)
          || priceCents(product.price) !== item.catalogCents || priceCents(item.product.price) !== item.catalogCents
          || !conversation.messages.some(m => String(m.id) === item.messageId && m.text === item.quote && ['humano','bot'].includes(m.actor))) {
          throw Error('Referencia no coincidente en ' + row.cid);
        }
        const { product: old, checkedAt, requestId, status, reason, value, catalogCents, differenceCents } = item;
        previous.push({ index, product: old, checkedAt, requestId, status, reason, value, catalogCents, differenceCents });
        Object.assign(item, comparePrice(item, result.country, product),
          { checkedAt: audit.checked_at.toISOString(), requestId: prices.requestId });
      }
      if (!previous.length) continue;
      result.priceCorrection = { auditId, previous, status: result.status, reason: result.reason, value: result.value };
      summarizePrices(result);
      const variable = { id: PRICE_FLAG, version: result.catalogVersion, businessHoursPolicyVersion: result.businessHoursPolicyVersion };
      const visible = priceChecklistResult({ variable, conversation, evaluation, reviews: [result] });
      console.log(row.cid, result.country, previous.map(({ index }) => result.cases[index].reason), 'flag combinado', visible.value);
      plan.push({ ...row, result });
    }
    const fingerprint = digest(plan.map(p => [p.id, p.ref, p.fingerprint, p.result]));
    console.log('Conversaciones', plan.length, 'comparaciones', plan.reduce((n,p) => n+p.result.priceCorrection.previous.length,0), fingerprint);
    if (mode === '--apply' && plan.length) {
      assert.equal(fingerprint, expected);
      await db.beginTransaction();
      for (const row of plan) {
        const changed = await q(`UPDATE price_verifications p JOIN operational_refs o ON o.id=p.conversation_id
          SET p.result=? WHERE p.id=? AND p.source_hash=? AND p.completed_at IS NOT NULL AND p.lease_token IS NULL
          AND SHA2(CAST(p.result AS CHAR),256)=? AND o.payload->>'$.evaluationId'=?`,
        [JSON.stringify(row.result), row.id, row.source_hash, row.fingerprint, row.ref]);
        assert.equal(changed.affectedRows, 1);
        const [saved] = await q('SELECT result FROM price_verifications WHERE id=?', [row.id]);
        assert.ok(digest(parse(saved.result).businessHours ?? null) === digest(row.result.businessHours ?? null));
      }
      await db.commit();
      console.log('Correcciones confirmadas.');
    }
  }
} catch (error) {
  await db.rollback();
  console.error(error.code || error.name, error.code ? '' : error.message.slice(0,80));
  process.exitCode = 1;
} finally { db.release(); await base.pool.end(); await reader.pool.end(); }
