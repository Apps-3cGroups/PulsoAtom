import { randomUUID } from 'node:crypto';
import { AppError, databaseError } from './errors.js';

const columns = `id, country_code AS country, atom_advisor_id AS atomAdvisorId, atom_advisor_name AS atomAdvisorName,
  fa_username AS faUsername, fa_user_key AS faUserKey, active, version`;
const mappingValues = item => [item.country, item.atomAdvisorId, item.atomAdvisorName, item.faUsername, item.faUserKey, item.active];
const publicRow = row => row && { ...row, active: !!row.active };

export class AdvisorMappingStore {
  constructor(pool) { this.pool = pool; }

  async list() {
    const [rows] = await this.pool.execute(`SELECT ${columns} FROM advisor_mappings ORDER BY country_code, fa_username, id`);
    return rows.map(publicRow);
  }

  async find(id) {
    const [rows] = await this.pool.execute(`SELECT ${columns} FROM advisor_mappings WHERE id = ?`, [id]);
    return publicRow(rows[0]);
  }

  async create(item, author) {
    const row = { id: randomUUID(), ...item, version: 1 };
    await this.write(`INSERT INTO advisor_mappings
      (id, country_code, atom_advisor_id, atom_advisor_name, fa_username, fa_user_key, active, updated_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [row.id, ...mappingValues(row), author]);
    return row;
  }

  async update(item, expectedVersion, author) {
    const result = await this.write(`UPDATE advisor_mappings
      SET country_code = ?, atom_advisor_id = ?, atom_advisor_name = ?, fa_username = ?, fa_user_key = ?,
          active = ?, updated_by = ?, version = version + 1
      WHERE id = ? AND version = ?`, [...mappingValues(item), author, item.id, expectedVersion]);
    if (result.affectedRows !== 1) throw new AppError(409, 'El vínculo cambió. Actualiza el listado antes de volver a guardar.', 'VERSION_CONFLICT');
    return { ...item, version: expectedVersion + 1 };
  }

  async write(sql, params) {
    try {
      const [result] = await this.pool.execute(sql, params);
      return result;
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'El asesor de Atom o la cuenta de FA ya figura en otro vínculo. Revisa el registro existente.', 'ADVISOR_MAPPING_EXISTS');
      }
      throw databaseError(error);
    }
  }
}
