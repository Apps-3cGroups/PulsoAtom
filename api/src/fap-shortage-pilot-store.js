import { AppError } from './errors.js';
import { randomUUID } from 'node:crypto';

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

  async readForConversations(ids) {
    const result = [];
    const unique = [...new Set(ids)];
    for (let offset = 0; offset < unique.length; offset += 300) {
      const batch = unique.slice(offset, offset + 300);
      const [rows] = await this.pool.execute(`SELECT payload FROM fap_shortage_reviews
        WHERE conversation_id IN (${batch.map(() => '?').join(',')}) ORDER BY checked_at DESC, id`, batch);
      result.push(...rows.map(row => parse(row.payload)));
    }
    return result;
  }

  async enqueueAutomatic(connection, checks) {
    const data = checks.map(check => [check.id, JSON.stringify(check)]);
    await connection.execute(`INSERT IGNORE INTO fap_automatic_checks (id, payload, available_at)
      VALUES ${data.map(() => '(?, ?, UTC_TIMESTAMP(3))').join(', ')}`, data.flat());
  }

  async recoverPendingAutomatic(since) {
    // Revisit unresolved work after a policy, country configuration or mapping
    // change. Preserve completed decisions and leave in-flight leases alone.
    const [result] = await this.pool.execute(`UPDATE fap_automatic_checks c
      SET c.completed_at = NULL, c.lease_token = NULL, c.attempts = 0, c.available_at = UTC_TIMESTAMP(3)
      WHERE c.completed_at IS NOT NULL AND c.lease_token IS NULL
        AND JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.reportedAt')) >= ?
        AND EXISTS (SELECT 1 FROM fap_shortage_reviews r WHERE r.conversation_id = JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.conversationId'))
          AND r.source_hash = JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.sourceHash'))
          AND JSON_UNQUOTE(JSON_EXTRACT(r.payload, '$.candidateId')) = JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.candidateId'))
          AND JSON_UNQUOTE(JSON_EXTRACT(r.payload, '$.status')) = 'pendiente')
        AND NOT EXISTS (SELECT 1 FROM fap_shortage_reviews r WHERE r.conversation_id = JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.conversationId'))
          AND r.source_hash = JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.sourceHash'))
          AND JSON_UNQUOTE(JSON_EXTRACT(r.payload, '$.candidateId')) = JSON_UNQUOTE(JSON_EXTRACT(c.payload, '$.candidateId'))
          AND JSON_UNQUOTE(JSON_EXTRACT(r.payload, '$.status')) <> 'pendiente')`, [since]);
    return result.affectedRows;
  }

  async readRecoveryConversationIds(since, after = '') {
    const [rows] = await this.pool.execute(`SELECT DISTINCT e.conversation_key AS id FROM evaluations e
      JOIN JSON_TABLE(e.payload, '$.catalogVersions[*]' COLUMNS(
        variable_id VARCHAR(200) PATH '$.id', active BOOLEAN PATH '$.active')) refs
      WHERE e.conversation_key > ? AND JSON_UNQUOTE(JSON_EXTRACT(e.payload, '$.createdAt')) >= ?
        AND JSON_UNQUOTE(JSON_EXTRACT(e.payload, '$.purpose')) = 'operational'
        AND refs.active = TRUE AND refs.variable_id IN ('asistente_no_registro_faltante_agotado', 'asistente_no_registro_faltante_no_manejado')
      ORDER BY e.conversation_key LIMIT 100`, [after, since]);
    return rows.map(row => String(row.id));
  }

  async queueAutomatic(checks) {
    if (checks.length) await this.enqueueAutomatic(this.pool, checks);
  }

  async claimAutomatic() {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(`SELECT id, payload, attempts FROM fap_automatic_checks
        WHERE completed_at IS NULL AND available_at <= UTC_TIMESTAMP(3)
        ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      const row = rows[0];
      const token = row && randomUUID();
      if (row) await connection.execute(`UPDATE fap_automatic_checks
        SET lease_token = ?, attempts = attempts + 1, available_at = UTC_TIMESTAMP(3) + INTERVAL 3 MINUTE WHERE id = ?`, [token, row.id]);
      await connection.commit();
      return row ? { ...parse(row.payload), id: row.id, token, attempts: row.attempts + 1 } : null;
    } catch (error) {
      await connection.rollback(); throw error;
    } finally { connection.release(); }
  }

  async finishAutomatic({ id, token }, retryAt) {
    if (retryAt) {
      await this.pool.execute(`UPDATE fap_automatic_checks SET lease_token = NULL, available_at = ?
        WHERE id = ? AND lease_token = ? AND completed_at IS NULL`, [retryAt, id, token]);
      return;
    }
    await this.pool.execute(`UPDATE fap_automatic_checks SET lease_token = NULL, completed_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND lease_token = ? AND completed_at IS NULL`, [id, token]);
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
        const [mappings] = await connection.execute(`SELECT id, active, version, fa_username AS faUsername
          FROM advisor_mappings WHERE id IN (${ids.map(() => '?').join(',')}) FOR SHARE`, ids);
        if (conclusive.some(row => !mappings.some(mapping => mapping.id === row.mappingId && mapping.active
          && mapping.version === row.mappingVersion && mapping.faUsername === row.faUsername))) {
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
