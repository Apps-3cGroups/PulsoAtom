import { daily } from '../src/atom-s3-daily.js';
import { deliveryClock } from '../src/atom-s3-calendar.js';
import { reason } from '../src/atom-s3-run.js';

async function check() {
  const result = await daily({ check: true });
  console.log(
    JSON.stringify({
      corte: result.date,
      soloLectura: true,
      report: result.report.map(({ pais, estado, motivo }) => ({ pais, estado, motivo })),
    }),
  );
  if (!result.complete) process.exitCode = 2;
}
let lastComplete;
async function tick() {
  const clock = deliveryClock();
  let wait = 30000;
  try {
    if (clock.due && lastComplete !== clock.cut) {
      wait = 180000;
      const result = await daily();
      if (result?.complete) lastComplete = result.date;
      if (result)
        console.log(
          JSON.stringify({
            corte: result.date,
            completo: result.complete,
            report: result.report.map(({ pais, estado, motivo, integracion }) => ({
              pais,
              estado,
              motivo,
              integracion,
            })),
          }),
        );
    }
  } catch (error) {
    console.error('ATOM_S3_REINTENTO', clock.cut, reason(error));
  } finally {
    setTimeout(tick, wait);
  }
}
if (process.argv[2] === '--check')
  check().catch((error) => {
    console.error(reason(error));
    process.exitCode = 1;
  });
else if (process.argv.length === 2 && process.env.ATOM_S3_DAILY_FROM) {
  console.log('ATOM_S3_PROGRAMADO', process.env.ATOM_S3_DAILY_FROM);
  void tick();
} else {
  console.error('ATOM_S3_CONFIGURACION_INVALIDA');
  process.exitCode = 1;
}
