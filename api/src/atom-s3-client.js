import { Readable } from 'node:stream';
import { S3Client, GetObjectCommand, paginateListObjectsV2 } from '@aws-sdk/client-s3';
import { STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';

// El par y su token siempre provienen de una sola fuente. No recurrir al perfil AWS por defecto.
export function diagnosticEnv(file = {}, runtime = process.env) {
  const credentials = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN'];
  const source = credentials.some((key) => file[key]?.trim()) ? file : runtime;
  const result = {};
  for (const key of credentials) result[key] = source[key];
  for (const key of ['ATOM_S3_BUCKET', 'ATOM_S3_READER_ARN', 'ATOM_S3_REGION']) {
    result[key] = file[key]?.trim() || runtime[key]?.trim();
  }
  return result;
}

export function s3Options(env) {
  const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim();
  const sessionToken = env.AWS_SESSION_TOKEN?.trim();
  if (!accessKeyId || !secretAccessKey) throw new Error('FALTAN_CREDENCIALES');
  if ((env.ATOM_S3_REGION || 'us-east-1') !== 'us-east-1') throw new Error('REGION_INCORRECTA');
  return {
    region: 'us-east-1',
    maxAttempts: 3,
    ignoreConfiguredEndpointUrls: true,
    credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
  };
}

// No propagar excepciones de AWS o MySQL a los registros de operación.
export function safeCode(error) {
  const known = [
    'AccessDenied',
    'AccessDeniedException',
    'InvalidAccessKeyId',
    'InvalidClientTokenId',
    'ExpiredToken',
    'SignatureDoesNotMatch',
    'RequestTimeTooSkewed',
    'PreconditionFailed',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'ENOTFOUND',
    'TimeoutError',
    'NoSuchKey',
    'NoSuchBucket',
    'ER_TABLEACCESS_DENIED_ERROR',
    'ER_ACCESS_DENIED_ERROR',
    'ER_NO_SUCH_TABLE',
    'ER_LOCK_WAIT_TIMEOUT',
  ];
  const internal = [
    'FALTA_DESTINO_S3',
    'FALTAN_CREDENCIALES',
    'REGION_INCORRECTA',
    'IDENTIDAD_INCORRECTA',
    'OBJETO_CAMBIADO',
  ];
  return (
    known.find((code) => [error?.name, error?.code].includes(code)) ||
    (internal.includes(error?.message) ? error.message : 'ERROR_CONEXION')
  );
}

export async function connectAtomS3(
  env,
  makeSts = (options) => new STSClient(options),
  makeS3 = (options) => new S3Client(options),
) {
  const options = s3Options(env);
  const expected = env.ATOM_S3_READER_ARN || '';
  const bucket = env.ATOM_S3_BUCKET || '';
  if (
    !/^arn:aws:iam::[0-9]{12}:user\/[a-zA-Z0-9_+=,.@/-]+$/.test(expected) ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)
  )
    throw new Error('FALTA_DESTINO_S3');
  const owner = expected.split(':')[4];
  const sts = makeSts(options);
  try {
    const identity = await sts.send(new GetCallerIdentityCommand({}), { abortSignal: AbortSignal.timeout(25000) });
    if (identity.Arn !== expected) throw new Error('IDENTIDAD_INCORRECTA');
  } finally {
    sts.destroy();
  }
  const client = makeS3(options);
  const target = { Bucket: bucket, ExpectedBucketOwner: owner };
  return {
    bucket,
    async list(Prefix) {
      const objects = [];
      for await (const page of paginateListObjectsV2(
        { client, stopOnSameToken: true },
        { ...target, Prefix },
        { abortSignal: AbortSignal.timeout(60000) },
      ))
        objects.push(...(page.Contents || []));
      return objects;
    },
    async read({ Key, ETag, Size }) {
      if (!ETag) throw new Error('OBJETO_CAMBIADO');
      const {
        Body,
        ContentLength,
        ETag: actual,
      } = await client.send(new GetObjectCommand({ ...target, Key, IfMatch: ETag }), {
        abortSignal: AbortSignal.timeout(120000),
      });
      if (!Body || ContentLength !== Size || actual !== ETag) {
        Body?.destroy();
        throw new Error('OBJETO_CAMBIADO');
      }
      // Rechazar transmisiones interrumpidas aunque terminen justo entre dos líneas JSON.
      return Readable.from(
        (async function* () {
          let received = 0;
          for await (const chunk of Body) {
            received += chunk.length;
            if (received > Size) throw new Error('OBJETO_CAMBIADO');
            yield chunk;
          }
          if (received !== Size) throw new Error('OBJETO_CAMBIADO');
        })(),
        { objectMode: false },
      );
    },
    close() {
      client.destroy();
    },
  };
}
