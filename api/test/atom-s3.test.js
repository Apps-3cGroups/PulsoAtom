import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview, summary } from '../src/atom-s3-reader.js';

const sample = (id, time = '12:00:00', text = 'texto') => {
  const date = '2026-12-01',
    stamp = date + 'T' + time;
  return {
    company_id: 'empresa',
    company_name: 'FarmaValue El Salvador',
    fecha_corte: date,
    URL: 'https://app.atomchat.io/conversations/abcdefghijklmnopqrst',
    identificador_unico: id,
    canal: 'test',
    fecha_primer_mensaje: stamp,
    total_mensajes: '1',
    mensajes: JSON.stringify([{ sender: 'CLIENT', from: 'ejemplo', created_at: stamp, text }]),
  };
};
async function fixture(t, rows) {
  const dir = await mkdtemp(join(tmpdir(), 'atom-piloto-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'farmavalue_mensajes_el_salvador_20261201_000000000000.json');
  await writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n'));
  return file;
}
test('Agrupa, ordena y conserva mensajes sin texto. Releer el archivo no suma eventos', async (t) => {
  const path = await fixture(t, [sample('a'), sample('b', '10:00:00.9', null)]);
  const groups = await preview([path, path]);
  const [s] = summary(groups);
  assert.deepEqual([s.hilos, s.mensajes, s.bloquesRepetidosOmitidos, s.sinTexto], [1, 2, 2, 1]);
  assert.equal([...groups.values()][0].chats.values().next().value.eventos[0].horaLocal, '2026-12-01T10:00:00.900');
  assert.ok(!JSON.stringify(s).includes('ejemplo'));
});
test('Detiene bloques contradictorios', async (t) => {
  const file = await fixture(t, [sample('a'), sample('a', '10:00:00')]);
  await assert.rejects(preview([file]), /mismo bloque/);
});
test('Señala posible duplicación aunque cambie el identificador', async (t) => {
  const file = await fixture(t, [sample('a'), sample('b')]);
  assert.equal(summary(await preview([file]))[0].avisosPorHilo['misma hora, verificar solapamiento'], 1);
});
test('Distingue archivos vacíos', async (t) => {
  const file = await fixture(t, []);
  assert.equal(summary(await preview([file]))[0].archivosVacios, 1);
});
for (const [field, value] of [
  ['total_mensajes', '2'],
  ['fecha_corte', '2026-12-02'],
  ['mensajes', '['],
  ['company_name', 'Otra'],
  ['URL', 'otro'],
]) {
  test('Rechaza ' + field + ' inválido', async (t) => {
    const file = await fixture(t, [{ ...sample('a'), [field]: value }]);
    await assert.rejects(preview([file]), /línea 1/);
  });
}

import { Readable } from 'node:stream';
import { probe } from '../src/atom-s3-reader.js';
const sv = 'atom-conversaciones/atom-el_salvador/';
const part = (n, size = 2048) => ({
  Key: sv + 'farmavalue_mensajes_el_salvador_20261201_' + String(n).padStart(12, '0') + '.json',
  Size: size,
});
test('Solo lee los objetos del país y del día seleccionado, sin imprimir datos personales', async () => {
  const calls = [];
  const results = await probe(
    {
      async list(folder) {
        if (folder === sv) return [part(1), part(0), { Key: part(2).Key.replace('20261201', '20261202'), Size: 10 }];
        if (folder.endsWith('mexico/')) throw Object.assign(Error('secreto'), { name: 'AccessDenied' });
        return [];
      },
      async read({ Key }) {
        calls.push(Key);
        return Readable.from([JSON.stringify(sample(Key, Key === part(0).Key ? '08:00:00' : '09:00:00'))]);
      },
    },
    '2026-12-01',
  );
  assert.deepEqual(calls, [part(0).Key, part(1).Key]);
  assert.equal(results.length, 8);
  assert.equal(results.find((r) => r.pais === 'SV').mensajes, 2);
  assert.equal(results.find((r) => r.pais === 'MX').estado, 'ACCESO_DENEGADO');
  assert.equal(results.filter((r) => r.estado === 'SIN_ARCHIVO').length, 6);
  assert.doesNotMatch(JSON.stringify(results), /ejemplo|secreto|abcdefghijklmnopqrst/);
});
test('Informa archivo vacío y partes faltantes, sin confundirlos con un corte completo', async () => {
  for (const [object, status] of [
    [part(0, 0), 'ARCHIVO_VACIO'],
    [part(1), 'REVISAR_PARTES'],
  ]) {
    const result = await probe({
      list: async (p) => (p === sv ? [object] : []),
      read: async () => Readable.from([]),
    });
    assert.equal(result.find((r) => r.pais === 'SV').estado, status);
  }
});
test('Rechaza una fecha inválida antes de consultar AWS', async () => {
  await assert.rejects(probe({}, '2026-02-30'), /Fecha inválida/);
});

test('Acepta Farmacias del Ahorro Honduras exclusivamente en la carpeta HN', async () => {
  const file = 'farmavalue_mensajes_honduras_20261201_000000000000.json';
  const row = { ...sample('h'), company_name: 'Farmacias del Ahorro Honduras' };
  const open = async () => Readable.from([JSON.stringify(row)]);
  const [report] = summary(await preview([file], open));
  assert.equal(report.pais, 'HN');
  assert.equal(report.mensajes, 1);
  await assert.rejects(preview([file.replace('honduras', 'el_salvador')], open), /empresa y país/);
  await assert.rejects(
    preview([file], async () => Readable.from([JSON.stringify(sample('sv'))])),
    /empresa y país/,
  );
});

import { connectAtomS3, diagnosticEnv, s3Options, safeCode } from '../src/atom-s3-client.js';
import { channelDirectory, clockFor, directory, prepareCut } from '../src/atom-s3-mapping.js';
import { writerConfig } from '../src/atom-s3-run.js';
import { compareCut, publishCut, atomTables } from '../src/atom-s3-store.js';
const bucket = 'ejemplo-atom';

test('Requiere credenciales explícitas y verifica la identidad antes de listar objetos', async () => {
  assert.throws(() => s3Options({}), /FALTAN_CREDENCIALES/);
  const env = { AWS_ACCESS_KEY_ID: 'prueba', AWS_SECRET_ACCESS_KEY: 'ejemplo' };
  assert.throws(() => s3Options({ ...env, ATOM_S3_REGION: 'us-west-2' }), /REGION_INCORRECTA/);
  await assert.rejects(connectAtomS3(env), /FALTA_DESTINO_S3/);
  let closed = false;
  await assert.rejects(
    connectAtomS3(
      { ...env, ATOM_S3_BUCKET: bucket, ATOM_S3_READER_ARN: 'arn:aws:iam::111111111111:user/ejemplo' },
      () => ({
        async send() {
          return { Arn: 'arn:aws:iam::000000000000:user/otra-cuenta' };
        },
        destroy() {
          closed = true;
        },
      }),
    ),
    /IDENTIDAD_INCORRECTA/,
  );
  assert.equal(closed, true);
  assert.equal(safeCode(Error('datos privados')), 'ERROR_CONEXION');
  assert.equal(safeCode(Object.assign(Error('datos privados'), { name: 'AccessDenied' })), 'AccessDenied');
});

test('La escritura exige país autorizado, zona explícita y usuario distinto del lector', () => {
  const env = {
    ATOM_S3_WRITE_COUNTRIES: 'SV',
    ATOM_S3_SOURCE_ZONES: '{"SV":"America/El_Salvador"}',
    ATOM_DB_USER: 'lector',
    ATOM_S3_WRITER_USER: 'carga',
    ATOM_S3_WRITER_PASSWORD: 'prueba',
  };
  assert.throws(() => writerConfig(env), /PAIS_O_ZONA/);
  assert.throws(() => writerConfig(env, ['SV', 'HN']), /PAIS_O_ZONA/);
  assert.throws(() => writerConfig({ ...env, ATOM_S3_SOURCE_ZONES: '{}' }, ['SV']), /PAIS_O_ZONA/);
  assert.throws(() => writerConfig({ ...env, ATOM_S3_WRITER_USER: 'lector' }, ['SV']), /FALTA_USUARIO/);
  assert.equal(writerConfig(env, ['SV']).user, 'carga');
});

test('Transforma horas civiles y no inventa tipos, asignaciones ni nombres ambiguos', async (t) => {
  const path = await fixture(t, [sample('a', '00:30:00', null)]);
  const [group] = (await preview([path])).values();
  const lookup = directory(
    [
      { id: 1, Nombre: 'María' },
      { id: 2, Nombre: 'Maria' },
    ],
    ['Nombre'],
  );
  assert.equal(lookup('maría'), null);
  const cut = prepareCut(group, [part(0)], 'America/El_Salvador', { agent: lookup, channel: () => 3 });
  assert.equal(cut.rows[0].events[0][1].toISOString(), '2026-12-01T06:30:00.000Z');
  assert.equal(cut.rows[0].events[0][3], 'sin_tipo');
  assert.equal(cut.rows[0].channelId, 3);
  assert.throws(() => clockFor(group.date, 'UTC'), /ZONA_SIN_CONFIRMAR/);
  assert.throws(() => clockFor('2026-03-08', 'America/New_York'), /CAMBIO_DE_HORA/);
});

test('La comparación separa conflictos, hilos nuevos y coincidencias del mismo día', async () => {
  const start = new Date('2026-12-01T06:00:00Z'),
    end = new Date(+start + 86400000);
  const rows = ['a', 'b', 'c', 'd', 'e'].map((external) => ({ external }));
  const t = atomTables({ documents: 'base.documentos', conversations: 'base.hilos', events: 'base.eventos' });
  const db = {
    async query(sql) {
      assert.match(sql, /^SELECT/);
      return [
        [
          { external: 'a', active: 1, lastAt: start },
          { external: 'b', lastAt: new Date(+start - 1) },
          { external: 'c', lastAt: end },
          { external: 'd', code: 99, lastAt: start },
        ].map((r) => ({ code: 70, status: 'LISTO', ...r })),
      ];
    },
  };
  const result = await compareCut(db, t, { rows, code: 70, start, end, stats: {} });
  assert.deepEqual(result, {
    nuevos: 1,
    anteriores: 1,
    conActividadEnCorte: 1,
    posteriores: 1,
    conflictos: 1,
    canalCoincide: 0,
    canalDifiere: 0,
  });
});

test('No escribe sobre cortes repetidos o corregidos y revierte el lote', async () => {
  let rolledBack = 0;
  const db = {
    async beginTransaction() {},
    async rollback() {
      rolledBack++;
    },
    async query(sql) {
      assert.match(sql, /^SELECT/);
      return [[{ Estado: 'LISTO', huella: 'anterior' }]];
    },
  };
  const cut = { stats: {}, files: [part(0)], country: 'SV', date: '2026-12-01', fingerprint: 'anterior' };
  assert.equal((await publishCut(db, {}, cut, bucket)).guardadas, 0);
  await assert.rejects(publishCut(db, {}, { ...cut, fingerprint: 'modificado' }, bucket), /CORTE_MODIFICADO/);
  await assert.rejects(publishCut(db, {}, { ...cut, stats: { ambiguas: 1 } }, bucket), /EVENTOS_AMBIGUOS/);
  assert.equal(rolledBack, 2);
});

import { S3Client } from '@aws-sdk/client-s3';

test('El cliente pagina las listas y rechaza objetos que cambiaron o llegaron truncados antes de publicar', async () => {
  const Arn = 'arn:aws:iam::111111111111:user/ejemplo';
  const env = {
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
    ATOM_S3_BUCKET: bucket,
    ATOM_S3_READER_ARN: Arn,
  };
  const text = JSON.stringify(sample('a')) + '\n';
  const file = { ...part(0, Buffer.byteLength(text)), ETag: 'version' };
  let receipt = 'incompleto';
  let cuts = 0;
  const source = await connectAtomS3(
    env,
    () => ({ send: async () => ({ Arn }), destroy() {} }),
    (options) => {
      const client = new S3Client(options);
      client.send = async (command) => {
        assert.equal(command.input.ExpectedBucketOwner, '111111111111');
        assert.equal(command.input.Bucket, bucket);
        if (command.input.Prefix) {
          assert.equal(command.input.Prefix, sv);
          return command.input.ContinuationToken
            ? { Contents: [file] }
            : { Contents: [], NextContinuationToken: 'dos' };
        }
        assert.equal(command.input.IfMatch, file.ETag);
        return {
          ETag: receipt === 'modificado' ? 'nuevo' : file.ETag,
          ContentLength: file.Size,
          Body: Readable.from([Buffer.from(receipt === 'incompleto' ? text.trim() : text)]),
        };
      };
      return client;
    },
  );
  try {
    for (receipt of ['incompleto', 'modificado', 'completo']) {
      const [result] = await probe(source, '2026-12-01', {
        selectedCountries: ['SV'],
        onError: safeCode,
        onCut: () => {
          cuts++;
        },
      });
      if (receipt === 'completo') assert.equal(result.estado, 'LEIDO');
      else assert.equal(result.motivo, 'OBJETO_CAMBIADO');
    }
    assert.equal(cuts, 1);
  } finally {
    source.close();
  }
});

test('Los alias de canal se aíslan por país y solo admiten canales activos sin contradicciones', () => {
  const channels = [
    { id: 1, Nombre: 'Canal A' },
    { id: 2, Nombre: 'Canal B' },
  ];
  const config = JSON.stringify({ SV: { 'Otro nombre': 2 }, GT: { 'Otro nombre': 1 } });
  assert.equal(channelDirectory(channels, 'SV', config)('  Otro  nombre'), 2);
  assert.equal(channelDirectory(channels, 'GT', config)('Otro nombre'), 1);
  assert.equal(channelDirectory(channels, 'HN', config)('Otro nombre'), null);
  assert.equal(channelDirectory(channels, 'HN', config)('Canal A'), 1);
  for (const invalid of [
    '[',
    'null',
    '{"SV":{"Inactivo":3}}',
    '{"SV":{"Canal A":2}}',
    '{"SV":{"otro":2,"OTRO":1}}',
  ]) {
    assert.throws(() => channelDirectory(channels, 'SV', invalid), /ALIAS_DE_CANAL/);
  }
});

test('El diagnóstico acepta variables de ejecución, sin combinar dos pares de credenciales', () => {
  const runtime = {
    AWS_ACCESS_KEY_ID: 'id-proceso',
    AWS_SECRET_ACCESS_KEY: 'valor-proceso',
    AWS_SESSION_TOKEN: 'temporal',
    OTRA: 'no leer',
  };
  const file = { ATOM_S3_BUCKET: 'prueba', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '' };
  const viaRuntime = diagnosticEnv(file, runtime);
  assert.equal(viaRuntime.ATOM_S3_BUCKET, 'prueba');
  assert.equal(viaRuntime.OTRA, undefined);
  assert.equal(s3Options(viaRuntime).credentials.sessionToken, 'temporal');
  assert.throws(
    () => s3Options(diagnosticEnv({ ...file, AWS_ACCESS_KEY_ID: 'solo-id' }, runtime)),
    /FALTAN_CREDENCIALES/,
  );
  const viaFile = diagnosticEnv(
    { ...file, AWS_ACCESS_KEY_ID: 'id-archivo', AWS_SECRET_ACCESS_KEY: 'valor-archivo' },
    runtime,
  );
  assert.deepEqual(s3Options(viaFile).credentials, { accessKeyId: 'id-archivo', secretAccessKey: 'valor-archivo' });
});
