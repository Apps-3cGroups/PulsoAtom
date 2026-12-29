import { randomUUID } from 'node:crypto';
import { sourceFingerprint } from './evaluation-context.js';
import { PRICE_FLAG, priceCountries, priceCents } from './price-policy.js';
import { fapIndicators } from './fap-indicators.js';
import { fapReportTime } from './services/advisor-fap-shortages.js';

const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
const pick = (row, keys) => Object.fromEntries(keys.filter(key => row?.[key] !== undefined).map(key => [key, row[key]]));
export class OneLakeFlagQueryStore {
  constructor(pool) { this.pool = pool; }
  async start(row) {
    await this.pool.execute(`INSERT INTO onelake_flag_queries (id, conversation_id, source_hash, started_at, payload)
      VALUES (?, ?, ?, ?, ?)`, [row.id, row.conversationId, row.sourceHash, new Date(row.startedAt), JSON.stringify(row)]);
  }
  async finish(row) {
    await this.pool.execute('UPDATE onelake_flag_queries SET payload = ? WHERE id = ?', [JSON.stringify(row), row.id]);
  }
  async readForConversation(id, hash) {
    const [rows] = await this.pool.execute(`SELECT payload FROM onelake_flag_queries
      WHERE conversation_id = ? AND source_hash = ? ORDER BY started_at, id`, [id, hash]);
    return rows.map(row => parse(row.payload));
  }
}

function responseEvidence(integration, result) {
  const rows = integration === 'branch-hours' ? result.branches : integration === 'fap' ? result.matches : result.products;
  const fields = integration === 'fap' ? ['recordId', 'product', 'regionalProductCode', 'branch', 'enteredAt']
    : integration === 'branch-hours' ? ['id', 'country', 'countryId', 'unit', 'code', 'name', 'active', 'administrative', 'rawOpening', 'rawClosing', 'opening', 'closing', 'comparable', 'reason', 'explanation']
    : ['unit', 'code', 'localCode', 'name', 'presentation', 'purchaseUnit', 'fractionUnit', 'price', 'taxable', 'thirdTax', 'active',
      'substituteCode', 'substituteName', 'substituted', 'ingredient', 'concentration', 'publicPresentation'];
  return { complete: integration === 'fap' ? result.complete === true : Array.isArray(rows) && result.truncated === false,
    truncated: result.truncated === true, count: Array.isArray(rows) ? rows.length : null,
    scannedCount: result.scannedCount, currency: result.currency,
    ...(integration === 'fap' ? { similarityVersion: result.similarityVersion, unidentifiedCount: result.unidentifiedCount,
      rejected: (result.rejected || []).map(row => ({ ...pick(row, fields),
        similarity: pick(row.similarity, ['version', 'kind', 'score', 'reason', 'autoConfirmable']) })) } : {}),
    items: Array.isArray(rows) ? rows.map(row => ({ ...pick(row, fields),
      ...(integration === 'fap' && row.similarity ? { similarity: pick(row.similarity, ['version', 'kind', 'score', 'reason', 'autoConfirmable']) } : {}),
      ...(integration === 'fap' ? { enteredAt: Number.isFinite(fapReportTime(row.enteredAt)) ? new Date(fapReportTime(row.enteredAt)).toISOString() : null } : {}),
      ...(integration === 'onelake-price' ? { priceCents: priceCents(row.price) } : {}),
      ...(Array.isArray(row.substitutes) ? { substitutes: row.substitutes.map(target => pick(target,
        ['unit', 'code', 'localCode', 'name', 'active', 'ownBrand', 'presentation'])) } : {}) })) : [] };
}

// Log before calling the connector: crashes and retries remain separate attempts.
// Keep only business inputs and approved response fields, never SQL, tokens,
// headers, exception messages, or an arbitrary upstream payload.
export async function queryForFlag({ journal, check, integration, scope, origin = 'automatic', lookup, now = () => new Date() }) {
  if (!journal) return lookup();
  const flagIds = integration === 'fap' ? Object.keys(fapIndicators).filter(id => fapIndicators[id].type === check.type)
    : ['onelake-price', 'branch-hours'].includes(integration) ? [PRICE_FLAG] : (check.catalogVersions || []).filter(ref => ref.active).map(ref => ref.id);
  const row = { id: randomUUID(), integration, flagIds, origin,
    ...pick(check, ['conversationId', 'documentId', 'sourceHash', 'evaluationIds', 'jobId', 'messageId', 'type']),
    scope: pick(scope, ['country', 'unit', 'productName', 'regionalProductCode', 'branch', 'faUsername', 'reportedAt', 'checkedAt']),
    startedAt: now().toISOString(), status: 'in_progress' };
  await journal.start(row);
  let result;
  try { result = await lookup(); }
  catch (error) {
    await journal.finish({ ...row, status: 'error', finishedAt: now().toISOString(),
      requestId: /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(error?.requestId || '') ? error.requestId : null,
      errorCode: /^[A-Z][A-Z0-9_]{1,79}$/.test(error?.code || '') ? error.code : 'ONELAKE_QUERY_FAILED' });
    throw error;
  }
  await journal.finish({ ...row, status: 'completed', finishedAt: now().toISOString(),
    requestId: result.requestId || null, response: responseEvidence(integration, result) });
  return result;
}

export function flagQueryEvidence(queries = [], { variable, conversation, evaluation }) {
  if (!evaluation || evaluation.sourceHash !== sourceFingerprint(conversation)) return [];
  const ids = new Set((evaluation.modelReviews || []).map(row => row.evaluationId));
  return queries.filter(row => row.conversationId === conversation.id && row.documentId === conversation.sourceDocumentId
    && row.sourceHash === evaluation.sourceHash && row.scope?.country === conversation.country
    && row.flagIds?.includes(variable.id) && row.evaluationIds?.length
    && (row.integration === 'fap' ? row.evaluationIds.some(id => ids.has(id)) : row.evaluationIds.every(id => ids.has(id)))
    && (!row.jobId || row.jobId === evaluation.jobId)).map(row => ({
      ...pick(row, ['id', 'integration', 'origin', 'messageId', 'scope', 'startedAt', 'finishedAt', 'status', 'requestId', 'response', 'errorCode']),
      currency: priceCountries[conversation.country]?.currency,
      quote: conversation.messages.find(m => String(m.id) === row.messageId)?.text,
    }));
}
