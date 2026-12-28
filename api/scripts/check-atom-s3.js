// Solo lectura. Verifica la identidad del servicio antes de acceder al bucket.
import dotenv from 'dotenv';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { probe } from '../src/atom-s3-reader.js';
import { connectAtomS3, diagnosticEnv, safeCode } from '../src/atom-s3-client.js';

async function main() {
  let source;
  try {
    const path = fileURLToPath(new URL('../.env', import.meta.url));
    let file = {};
    try {
      file = dotenv.parse(readFileSync(path));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const env = diagnosticEnv(file);
    source = await connectAtomS3(env);
    const limited = process.argv[2] === '--status-only';
    const results = await probe(source, limited ? undefined : process.argv[2], { onError: safeCode });
    const report = limited ? results.map(({ pais, estado }) => ({ pais, estado })) : results;
    console.log(JSON.stringify({ identidadVerificada: true, report }, null, 2));
    if (report.some((r) => !['LEIDO', 'ARCHIVO_VACIO'].includes(r.estado))) process.exitCode = 2;
  } catch (error) {
    console.error(error.code === 'EACCES' ? 'ENV_API_NO_LEGIBLE' : safeCode(error));
    process.exitCode = 1;
  } finally {
    source?.close();
  }
}
void main();
