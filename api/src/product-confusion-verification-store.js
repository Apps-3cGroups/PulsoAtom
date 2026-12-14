import { randomUUID } from 'node:crypto';
const parse = value => typeof value === 'string' ? JSON.parse(value) : value;
export class ProductConfusionVerificationStore {
  constructor(pool) { this.pool = pool; }
  async enqueue(connection, checks) {
    if (!checks.length) return;
    await connection.execute(`INSERT IGNORE INTO product_confusion_verifications (id, conversation_id, source_hash, payload, available_at)
      VALUES ${checks.map(() => '(?, ?, ?, ?, UTC_TIMESTAMP(3))').join(', ')}`,
    checks.flatMap(c => [c.id, c.conversationId, c.sourceHash, JSON.stringify(c)]));
  }
  async readForConversations(ids) {
    const result = [], unique = [...new Set(ids)];
    for (let offset = 0; offset < unique.length; offset += 300) {
      const batch = unique.slice(offset, offset + 300);
      const [rows] = await this.pool.execute(`SELECT result FROM product_confusion_verifications
        WHERE conversation_id IN (${batch.map(() => '?').join(',')}) AND result IS NOT NULL`, batch);
      result.push(...rows.map(row => parse(row.result)));
    }
    return result;
  }
  async claim() {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(`SELECT id, payload, attempts FROM product_confusion_verifications
        WHERE completed_at IS NULL AND available_at <= UTC_TIMESTAMP(3)
        ORDER BY available_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`);
      const row = rows[0], token = row && randomUUID();
      if (row) await connection.execute(`UPDATE product_confusion_verifications SET lease_token = ?, attempts = attempts + 1,
        available_at = UTC_TIMESTAMP(3) + INTERVAL 3 MINUTE WHERE id = ?`, [token, row.id]);
      await connection.commit();
      return row ? { ...parse(row.payload), id: row.id, token, attempts: row.attempts + 1 } : null;
    } catch (error) { await connection.rollback(); throw error; } finally { connection.release(); }
  }
  async renew(check) {
    const [result] = await this.pool.execute(`UPDATE product_confusion_verifications SET available_at = UTC_TIMESTAMP(3) + INTERVAL 3 MINUTE
      WHERE id = ? AND lease_token = ? AND completed_at IS NULL`, [check.id, check.token]);
    return result.affectedRows === 1;
  }
  async finish(check, result, retryAt = null) {
    // Lease fencing makes the evidence and completion atomic. An expired worker
    // cannot overwrite a newer worker's decision or re-open completed work.
    await this.pool.execute(`UPDATE product_confusion_verifications SET result = ?, lease_token = NULL,
      available_at = COALESCE(?, available_at), completed_at = IF(? IS NULL, UTC_TIMESTAMP(3), NULL)
      WHERE id = ? AND lease_token = ? AND completed_at IS NULL`,
    [result ? JSON.stringify(result) : null, retryAt, retryAt, check.id, check.token]);
  }
}
