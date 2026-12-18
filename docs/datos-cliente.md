# Datos del cliente en Pulso

Pulso usa únicamente mensajes de texto entrantes con remitente cliente y sin asesor asociado. Identifica documentos y teléfonos por el contexto de la pregunta o por una etiqueta en el mensaje. También admite un correo escrito solo. Descarta señales de terceros, pedidos y datos contradictorios. Es una extracción conservadora y puede omitir datos válidos. No acredita la titularidad ni consulta un padrón.

## Flujo

- Al guardar una evaluación operativa se prioriza su conversación. Cada cinco segundos se atienden hasta 400 identificadores. Las consultas a OneLake se ejecutan independientemente.
- Al iniciar y cada 15 minutos se revisan los documentos vigentes en estado LISTO, incluso fuera de la muestra de evaluación. Solo se leen mensajes si faltan resultados o cambia el documento o la versión del extractor.
- La migración 014 guarda una fila por conversación y país en Pulso. Una fila con tres valores nulos indica que el documento ya se procesó sin datos utilizables. Cada campo presente incluye valor normalizado, método y mensaje de origen dentro del cifrado AES-256-GCM.
- Solo administración recibe los campos nuevos en el detalle y el Excel. Pulsar el valor lleva al mensaje. Los permisos existentes del historial de mensajes se mantienen. El Excel contiene datos personales legibles y se debe tratar como un archivo confidencial.
- El Excel conserva una fila por flag vigente detectado. Para contar clientes o conversaciones se debe deduplicar según el cruce correspondiente. Identidad y celular son texto. El celular conserva el prefijo internacional y el correo se pasa a minúsculas.

## Operación

El despliegue usa el secreto de repositorio PULSO_CUSTOMER_DATA_KEY de 32 bytes expresados en hexadecimal. La API lo lee desde api/.data/customer-data.key, fuera del control de versiones, o mediante PULSO_CUSTOMER_KEY_FILE. No sustituir la clave sin migrar antes los registros. El despliegue rechaza una clave diferente de la ya instalada.

Desde api, con las conexiones habituales de Pulso y Atom configuradas, se pueden ejecutar estos comandos. Las salidas solo incluyen conteos.

- `node scripts/customer-backfill.js --dry-run 2500` analiza una muestra sin escribir.
- `node scripts/customer-backfill.js --apply` procesa los documentos pendientes. Es reanudable y no invoca modelos ni cambia las evaluaciones.
- `node scripts/customer-backfill.js --verify` comprueba el descifrado y la cobertura del histórico vigente. Si falta alguna fila devuelve el código 2. Una carga nueva durante la verificación puede requerir repetir la sincronización.

Al cambiar las reglas de extracción hay que incrementar extractionVersion y volver a validar la cobertura.
