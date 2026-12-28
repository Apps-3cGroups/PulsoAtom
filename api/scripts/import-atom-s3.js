import { parseArgs } from 'node:util';
import { integrate, reason } from '../src/atom-s3-run.js';
import { CutError } from '../src/atom-s3-mapping.js';

try {
  const { values } = parseArgs({
    options: { date: { type: 'string' }, countries: { type: 'string' }, apply: { type: 'boolean' } },
  });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date || '')) throw new CutError('INDICAR_FECHA_AAAA_MM_DD');
  const result = await integrate({
    date: values.date,
    selectedCountries: values.countries?.split(','),
    apply: values.apply,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.some((r) => !['LEIDO', 'ARCHIVO_VACIO'].includes(r.estado))) process.exitCode = 2;
} catch (error) {
  console.error(reason(error));
  process.exitCode = 1;
}
