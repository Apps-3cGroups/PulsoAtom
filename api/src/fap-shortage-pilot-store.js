import { AppError } from './errors.js';

const parse = value => typeof value === 'string' ? JSON.parse(value) : value;

export class FapShortagePilotStore {
  constructor(pool) { this.pool = pool; }

  async readHits(conversationIds, variableIds) {
    const hits = [];
    for (let offset = 0; offset < conversationIds.length; offset += 300) {
      const batch = conversationIds.slice(offset, offset + 300);
      const [rows] = await this.pool.execute(`SELECT e.conversation_key AS conversationId, e.id AS evaluationId,
        JSON_UNQUOTE(JSON_EXTRACT(e.payload, '$.sourceHash')) AS sourceHash,
        x.source_message_id AS messageId, r.variable_id AS variableId
        FROM evaluations e JOIN evaluation_results r ON r.evaluation_id = e.id
        JOIN evaluation_evidence x ON x.evaluation_id = r.evaluation_id AND x.variable_id = r.variable_id
        WHERE e.conversation_key IN (${batch.map(() => '?').join(',')})
          AND r.variable_id IN (${variableIds.map(() => '?').join(',')})
          AND r.status = 'evaluado' AND CAST(r.value_json AS CHAR) = '1'
          AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(e.payload, '$.purpose')), '') <> 'comparison'`,
      [...batch, ...variableIds]);
      hits.push(...rows);
    }
    return hits;
  }

  async readForConversation(id, fingerprint) {
    const [rows] = await this.pool.execute(`SELECT payload FROM fap_shortage_reviews
      WHERE conversation_id = ? AND source_hash = ? ORDER BY checked_at DESC, id`, [id, fingerprint]);
    return rows.map(row => parse(row.payload));
  }

  async save(decisions) {
    if (!decisions.length) return;
    const values = decisions.map(row => [row.id, row.conversationId, row.sourceHash, new Date(row.checkedAt), JSON.stringify(row)]);
    const conclusive = decisions.filter(row => row.status !== 'pendiente');
    const ids = [...new Set(conclusive.map(row => row.mappingId))];
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      if (ids.length) {
        const [mappings] = await connection.execute(`SELECT id, active, version, fa_user_key AS faUserKey
          FROM advisor_mappings WHERE id IN (${ids.map(() => '?').join(',')}) FOR SHARE`, ids);
        if (conclusive.some(row => !mappings.some(mapping => mapping.id === row.mappingId && mapping.active
          && mapping.version === row.mappingVersion && mapping.faUserKey === row.scope.faUserKey))) {
          throw new AppError(409, 'Un vínculo de FA cambió durante la corrida. Vuelve a verificar los casos.', 'FAP_PILOT_MAPPING_CHANGED');
        }
      }
      await connection.execute(`INSERT INTO fap_shortage_reviews (id, conversation_id, source_hash, checked_at, payload)
        VALUES ${values.map(() => '(?, ?, ?, ?, ?)').join(', ')}
        ON DUPLICATE KEY UPDATE
          payload = IF(VALUES(checked_at) >= checked_at, VALUES(payload), payload),
          checked_at = GREATEST(checked_at, VALUES(checked_at))`, values.flat());
      await connection.commit();
    } catch (error) {
      await connection.rollback(); throw error;
    } finally { connection.release(); }
  }
}
