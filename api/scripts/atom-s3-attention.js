import mysql from 'mysql2/promise';
import { depositDatabase, isolateConflicts } from '../src/atom-s3-daily.js';
import { deliveryClock } from '../src/atom-s3-calendar.js';
import { connectAtomS3 } from '../src/atom-s3-client.js';
import { countries, probe } from '../src/atom-s3-reader.js';
import { mapCut } from '../src/atom-s3-store.js';
import { applyAttention } from '../src/atom-s3-attention.js';
import { CutError } from '../src/atom-s3-mapping.js';
import { conversationTimezone, parseCountryTimezones } from '../src/conversation-timezone.js';

async function backfill() {
  const { day, cut } = deliveryClock();
  if (day !== '2026-12-29' || process.argv[2] !== '--apply-delivery=' + day)
    throw new CutError('ENTREGA_NO_AUTORIZADA');
  const { connection, t } = depositDatabase();
  const zones = parseCountryTimezones(process.env.ATOM_S3_SOURCE_ZONES);
  const db = await mysql.createConnection(connection);
  let source;
  try {
    await db.query("SET SESSION time_zone='+00:00'");
    await db.query('SET SESSION innodb_lock_wait_timeout=5');
    source = await connectAtomS3(process.env);
    const cuts = [];
    const report = await probe(source, cut, {
      async onCut(group, files) {
        const zone = conversationTimezone({ country: group.country }, zones).displayTimezone;
        cuts.push(await mapCut(db, t, group, files, zone, process.env.ATOM_S3_CHANNEL_ALIASES));
      },
    });
    if (cuts.length !== countries.size || report.some((r) => r.estado !== 'LEIDO'))
      throw new CutError('ENTREGA_INCOMPLETA');
    isolateConflicts(cuts);
    await applyAttention(db, t, cuts, day, () => deliveryClock().day === day);
    console.log('ATOM_S3_ATENCION_VERIFICADA');
  } finally {
    source?.close();
    await db.end();
  }
}

backfill().catch((error) => {
  console.error('ATOM_S3_ATENCION_ERROR', error instanceof CutError ? error.message : error.code || 'ERROR');
  process.exitCode = 1;
});
