import { randomUUID } from 'node:crypto';
import mysql from 'mysql2/promise';
import { AppError } from '../errors.js';
import { businessHoursCountries, BUSINESS_HOURS_SOURCE, branchHoursQuality, sourceClock, normalizeBranchText, hoursReason } from '../business-hours-policy.js';

export class BranchHoursService {
  constructor(connection, { pool, now = () => new Date() } = {}) {
    this.pool = pool || (connection ? mysql.createPool({ ...connection, connectionLimit: 2, queueLimit: 20 }) : null);
    this.now = now;
  }
  async lookup({ country, query, branchCode } = {}) {
    const scope = businessHoursCountries[country];
    if (!scope) throw new AppError(422, 'País no admitido para horarios.', 'INVALID_HOURS_COUNTRY');
    if (!this.pool) throw new AppError(503, 'La fuente de horarios no está configurada.', 'HOURS_UNAVAILABLE');
    const requestId = randomUUID();
    try {
      // Fixed projection excludes credentials, contacts, employees and location.
      // The source is used exclusively for SELECT; no caller can submit SQL.
      const [rows] = await this.pool.execute({ sql: `SELECT /*+ MAX_EXECUTION_TIME(8000) */
        s.Codigo_Sucursal AS id, s.Codigo_Pais AS countryId, s.Codigo_InternoSucursal AS code,
        s.Nombre_Sucursal AS name, s.HoraApertura AS rawOpening, s.HoraCierre AS rawClosing,
        s.isActivo AS active, s.isAdministrativa AS administrative,
        p.Nombre_Pais AS countryName, p.Codigo_UnidadNegocio AS unit
        FROM tblSucursales s JOIN tblPaises p ON p.Codigo_Pais = s.Codigo_Pais
        WHERE s.Codigo_Pais = ? AND UPPER(p.Codigo_UnidadNegocio) = ?
          AND p.isActivo = 1 AND s.isActivo = 1
        ORDER BY s.Codigo_Sucursal LIMIT 201`, timeout: 10000 }, [scope.id, scope.unit]);
      const branches = rows.slice(0, 200).map(row => {
        const branch = { id: String(row.id), countryId: Number(row.countryId), country, countryName: row.countryName,
          unit: String(row.unit).toUpperCase(), code: String(row.code || '').trim().toUpperCase(), name: row.name,
          active: row.active === 1, administrative: row.administrative === 1 ? true : row.administrative === 0 ? false : null,
          rawOpening: row.rawOpening, rawClosing: row.rawClosing, opening: sourceClock(row.rawOpening), closing: sourceClock(row.rawClosing) };
        const reason = branchHoursQuality(branch);
        return { ...branch, comparable: !reason, reason, explanation: reason ? hoursReason(reason) : null };
      }).filter(branch => (!branchCode || branch.code === branchCode.toUpperCase())
        && (!query || normalizeBranchText(`${branch.code} ${branch.name}`).includes(normalizeBranchText(query))));
      return { source: BUSINESS_HOURS_SOURCE, reference: 'current_general', requestId,
        checkedAt: this.now().toISOString(), country, countryId: scope.id, unit: scope.unit,
        truncated: rows.length > 200, branches };
    } catch (error) {
      throw Object.assign(new AppError(503, 'No se pudo consultar el catálogo de horarios.', 'HOURS_QUERY_FAILED'), { requestId });
    }
  }
  async close() { await this.pool?.end(); }
}
