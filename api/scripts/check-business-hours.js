import { businessHoursDatabaseConfig } from '../src/config.js';
import { BranchHoursService } from '../src/services/branch-hours.js';
import { businessHoursCountries } from '../src/business-hours-policy.js';

const service = new BranchHoursService(businessHoursDatabaseConfig());
try {
  const coverage = [];
  for (const country of Object.keys(businessHoursCountries)) {
    const result = await service.lookup({ country });
    if (result.truncated) throw Object.assign(new Error('Cobertura truncada'), { code: 'HOURS_TRUNCATED' });
    coverage.push({ country, records: result.branches.length,
      comparable: result.branches.filter(branch => branch.comparable).length, requestId: result.requestId });
  }
  console.log(JSON.stringify({ source: 'tblSucursales', readOnly: true, coverage }));
} catch (error) {
  console.error(JSON.stringify({ source: 'tblSucursales', ok: false, code: error.code || 'HOURS_CHECK_FAILED' }));
  process.exitCode = 1;
} finally { await service.close(); }
