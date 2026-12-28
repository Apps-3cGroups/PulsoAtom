# Carga diaria de conversaciones de Atom

## Operación

PM2 mantiene el proceso pulso-atom-s3 en el servidor y la API conserva su programador de evaluaciones. Ambos leen ATOM_S3_DAILY_FROM del archivo ecosystem.config.js. El primer día de operación es el 29 de diciembre de 2026, para los mensajes del 28. La fecha de inicio corresponde al día del depósito en Honduras.

1. Desde las 07:03 de Honduras, el proceso busca exclusivamente el corte del día anterior en las ocho carpetas. El margen es de tres minutos después del depósito previsto. Si el servidor reinicia, el proceso vuelve a comprobar la jornada en curso.
2. Comprueba la identidad de lectura y el propietario del bucket. Verifica nombres de archivo, partes consecutivas desde cero, tamaño, ETag, compañía, país, fecha y mensajes. Agrupa los bloques por identificador de conversación y conserva los mensajes sin texto. Los tiempos se interpretan en la zona del país. Para México se usa la capital salvo configuración explícita.
3. Un archivo de cero bytes, espacios, [] o {} genera un lote LISTO de cero documentos. Un objeto ausente, un archivo inválido o una entrega con partes inconsistentes se vuelve a consultar cada tres minutos hasta terminar la jornada. Los otros países pueden continuar. El proceso nunca selecciona otro día para sustituir el depósito.
4. Los identificadores existentes se omiten por completo, incluso cuando aparecen en otro país o tienen mensajes nuevos. Los conflictos entre archivos o de remitente quedan fuera de la publicación y se cuentan en enRevision. Si todos los registros son ambiguos, se reintenta el país. Se conservan los autores identificables de cada mensaje. El JSON no garantiza asesor asignado ni cierre. Un canal sin coincidencia queda sin asignar.
5. Cada país se guarda en una transacción con clave única por país y corte. Antes de confirmar se comprueban cantidades, horas y documentos vigentes. La exclusión mutua de MySQL, la comprobación de claves y el índice único protegen frente a reintentos concurrentes. Se conserva la primera publicación confirmada. Una corrección posterior de Atom requiere revisión independiente.
6. En el siguiente sondeo de la API, solo entran en la selección del día los documentos vigentes con texto de lotes S3 terminados. El programador respeta las pausas, cupos y modelos configurados en Pulso. Los lotes vacíos no disparan evaluaciones ni alertas de ausencia. Los países que llegan más tarde se incorporan al quedar listos.

## Configuración y diagnóstico

Las credenciales se mantienen en el archivo privado de la API. Configurar AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, ATOM_S3_REGION, ATOM_S3_BUCKET y ATOM_S3_READER_ARN. El acceso a S3 se limita a listar y leer el prefijo de conversaciones. La identidad de MySQL del proceso diario se toma de ATOM_S3_WRITER_USER y ATOM_S3_WRITER_PASSWORD si se definen ambos. En su ausencia utiliza la conexión de Atom de la API. Requiere lectura de catálogos, lotes, conversaciones, documentos y eventos, inserción en estas últimas cuatro tablas y actualización de las referencias de las conversaciones nuevas y el estado de los lotes.

Las zonas de origen y los alias de canal opcionales se definen en ATOM_S3_SOURCE_ZONES y ATOM_S3_CHANNEL_ALIASES. Los alias deben corresponder a un único canal activo y estar separados por país.

Desde api, ejecutar `node scripts/atom-s3-daily.js --check` para comprobar la lectura y el mapeo del corte anterior sin insertar datos. El resultado contiene solo país, estado y motivo técnico. Para el diagnóstico de S3 sin base de datos se puede usar `npm run check:atom-s3 -- --status-only`. El comando manual `npm run import:atom-s3 -- --date AAAA-MM-DD` realiza una comparación de solo lectura. Su opción de escritura requiere habilitación independiente de países, zonas y usuario dedicado.

Revisar `pm2 logs pulso-atom-s3 --lines 30 --nostream` y la disponibilidad en Evaluaciones. Para detener nuevas cargas usar `pm2 stop pulso-atom-s3`. Antes de reactivar otra fuente, coordinar el cambio del selector de evaluación y evitar ejecutar ambos importadores. No borrar lotes ni reprocesar el histórico como medida de recuperación.
