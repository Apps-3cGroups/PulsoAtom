import { randomBytes, createHash } from 'node:crypto';
import { automaticIntegrationScopes, parseIntegrationClients } from '../src/integration-auth.js';

// Explicit operator command. It neither reads .env nor writes any credentials.
const [id, countryList, ...extra] = process.argv.slice(2);
if (!id || !countryList || extra.length) {
  console.error('Uso: npm run integration:credentials -- call-center HN,GT');
  process.exitCode = 1;
} else {
  try {
    const token = randomBytes(32).toString('base64url');
    const clients = parseIntegrationClients([{ id, tokenHash: createHash('sha256').update(token).digest('hex'),
      scopes: automaticIntegrationScopes, countries: countryList.split(',') }]);
    console.log('Secreto para el entorno del BACKEND consumidor (no navegador):');
    console.log(`PULSO_API_TOKEN=${token}`);
    console.log('\nConfiguración para api/.env de PULSO (contiene solo el hash):');
    console.log(`PULSO_INTEGRATION_CLIENTS='${JSON.stringify(clients)}'`);
    console.log('\nConserva los otros clientes existentes al combinar esta configuración. Reinicia la API después de configurarla.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
