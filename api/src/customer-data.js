import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { extractionVersion, fields } from './customer-extraction.js';

export function customerKey() {
  const hex = process.env.PULSO_CUSTOMER_DATA_KEY || readFileSync(process.env.PULSO_CUSTOMER_KEY_FILE || new URL('../.data/customer-data.key', import.meta.url), 'utf8').trim();
  if (!/^[a-f0-9]{64}$/i.test(hex)) throw new Error('Clave de datos de cliente inválida.');
  return Buffer.from(hex, 'hex');
}

function context(c, field) {
  return Buffer.from(JSON.stringify(['pulso.customer', extractionVersion, String(c.id), c.country, String(c.sourceDocumentId), field]));
}

export class CustomerData {
  constructor(pool, key) {
    this.pool = pool;
    this.key = key;
    this.keyId = createHash('sha256').update(key).digest('hex').slice(0, 16);
  }
  seal(c, field, data) {
    if (!data) return null;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(context(c, field));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  open(c, field, bytes) {
    if (bytes == null) return null;
    const cipher = createDecipheriv('aes-256-gcm', this.key, bytes.subarray(0, 12));
    cipher.setAAD(context(c, field));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
  }
  async read(conversations, { metadataOnly = false } = {}) {
    const found = new Map();
    const byId = new Map(conversations.filter(c => c?.sourceDocumentId && /^\d+$/.test(c.id)).map(c => [String(c.id), c]));
    if (!byId.size) return found;
    const columns = metadataOnly ? '' : ', identity_encrypted, mobile_encrypted, email_encrypted';
    const [rows] = await this.pool.query(`SELECT CAST(conversation_id AS CHAR) AS id, country_code, CAST(document_id AS CHAR) AS doc,
      extraction_version, key_id ${columns} FROM conversation_customer_data WHERE conversation_id IN (?)`, [[...byId.keys()]]);
    for (const row of rows) {
      const c = byId.get(String(row.id));
      if (!c || row.country_code !== c.country) continue;
      if (row.key_id !== this.keyId) throw new Error('Clave de cliente no coincide con la clave guardada.');
      if (String(c.sourceDocumentId) !== String(row.doc) || row.extraction_version !== extractionVersion) continue;
      found.set(c.id, metadataOnly ? true : Object.fromEntries(fields.map(f => [f, this.open(c, f, row[f + '_encrypted'])])));
    }
    return found;
  }
  async save(batch) {
    if (!batch.length) return;
    const values = batch.map(c => [c.id, c.country, c.sourceDocumentId, extractionVersion, this.keyId, ...fields.map(f => this.seal(c, f, c.data[f]))]);
    // Atom document IDs increase on re-ingestion. Never overwrite a newer
    // document or newer extractor if two workers overlap during deployment.
    const update = ['identity_encrypted', 'mobile_encrypted', 'email_encrypted', 'processed_at', 'document_id', 'extraction_version']
      .map(col => col + ' = IF(key_id = VALUES(key_id) AND document_id <= VALUES(document_id) AND extraction_version <= VALUES(extraction_version), VALUES(' + col + '), ' + col + ')');
    await this.pool.query(`INSERT INTO conversation_customer_data
      (conversation_id,country_code,document_id,extraction_version,key_id,identity_encrypted,mobile_encrypted,email_encrypted)
      VALUES ? ON DUPLICATE KEY UPDATE ${update.join(', ')}`, [values]);
  }
}
