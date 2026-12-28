# Lectura e importación de archivos de Atom

El conector se ejecuta en el servidor, desde el directorio `api`. El despliegue verifica el acceso si cambió el lector. La importación permanece desactivada hasta ejecutar el comando de escritura. La integración no sustituye el proceso anterior por sí sola.

## Validar la conexión

Configurar en el archivo privado `api/.env` las credenciales del lector, `ATOM_S3_BUCKET`, `ATOM_S3_READER_ARN` y la región `ATOM_S3_REGION=us-east-1`. El lector solo requiere listar las ocho carpetas específicas y leer sus archivos de mensajes. Conservar el archivo fuera de Git y bajo el usuario del servicio.

```sh
npm run check:atom-s3
npm run check:atom-s3 -- 2026-12-22
```

El diagnóstico lee el archivo en cada ejecución y comprueba la identidad con STS. Si el archivo no contiene credenciales, usa las variables `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` del proceso que ejecuta el diagnóstico. Si se utilizan credenciales temporales, incluir `AWS_SESSION_TOKEN` en la misma fuente. Un par incompleto detiene la prueba. Las variables privadas de otro proceso de PM2 no se heredan automáticamente. Comprueba el propietario del bucket, pagina los listados y descarga los objetos en memoria con el ETag observado. Sin fecha usa el corte más reciente encontrado entre los países. La falta de un archivo se informa aunque exista un corte anterior. Validar siempre la fecha esperada para detectar una entrega regional retrasada.

El diagnóstico no abre MySQL. La opción `--status-only` limita la salida pública a la verificación de identidad y el estado por país. El despliegue limita el diagnóstico a dos minutos. Una advertencia requiere revisar el resultado antes de habilitar la carga. El estado de salud de la API es independiente de S3.

## Comparar con el histórico

```sh
npm run import:atom-s3 -- --date 2026-12-22
npm run import:atom-s3 -- --date 2026-12-22 --countries SV,CR
```

El modo por defecto usa la conexión de lectura de Atom y establece la sesión MySQL en solo lectura. Cada hilo se identifica por el enlace de Atom. Los identificadores de bloque permiten detectar repeticiones. Los eventos se ordenan por hora y se conservan los que carecen de texto. El autor de un mensaje no determina la asignación actual del asesor ni el cierre de la conversación.

- `nuevos` indica hilos sin coincidencia por ID en la base consultada.
- `conActividadEnCorte` significa que el documento vigente contiene actividad durante el día. Puede haber diferencias de contenido.
- `anteriores` y `posteriores` clasifican la última actividad de los demás hilos.
- `conflictos` incluye discrepancias de país, identificador o documento vigente.
- `zonaConfirmada: false` indica una comparación provisional con la zona del país. Verificar la hora de origen con Atom y contrastar muestras con los eventos UTC de la base antes de escribir.
- Revisar los contadores de autores y canales sin identificar, las conversaciones con más de un asesor y los casos ambiguos. Las coincidencias por nombre deben ser únicas en los directorios activos.

Si el canal de Atom usa otro nombre, configurar `ATOM_S3_CHANNEL_ALIASES` con un objeto JSON por país, por ejemplo `{"SV":{"Canal de prueba":123}}`. Validar el ID en el catálogo activo y cotejar la equivalencia con el histórico. Los contadores `canalCoincide` y `canalDifiere` solo comparan hilos con canal conocido en ambos lados. Investigar diferencias antes de habilitar el país. Un alias contradictorio o inactivo interrumpe el corte. Estos alias no modifican el directorio ni la asignación del asesor.

Los resultados se informan por país. El código de salida 0 indica que el comando terminó en todos los países seleccionados. El código 2 indica al menos un país con un archivo ausente, vacío, inválido o con error de integración. El código 1 indica un fallo general. En una importación verificar además `integracion.estado` por país.

## Piloto de escritura

Ensayar primero en una base aislada compatible con la estructura de Atom. Verificar el índice único de lote en `IdExternoN8n`, las claves de conversaciones y versiones, tablas transaccionales, las zonas y los disparadores de fecha. Acordar el corte por país con Automatizaciones para evitar que dos procesos publiquen el mismo día. No activar una programación diaria mientras quede pendiente la conciliación.

Configurar explícitamente `ATOM_S3_WRITE_COUNTRIES`, por ejemplo `SV`, y `ATOM_S3_SOURCE_ZONES`, por ejemplo `{"SV":"America/El_Salvador"}`, solo tras verificar la zona. Usar `ATOM_S3_WRITER_USER` y `ATOM_S3_WRITER_PASSWORD` de un usuario de ingesta independiente con lectura de catálogos y tablas de Atom, inserción en lotes, conversaciones, documentos y eventos, y actualización de lotes y conversaciones. Mantener el lector de Pulso sin permisos de escritura.

```sh
npm run import:atom-s3 -- --date 2026-12-22 --countries SV --apply
```

Cada país y fecha se procesa en su propia transacción. Un lote idéntico devuelve `YA_CARGADO`. Una corrección del contenido requiere conciliación. Una conversación abierta con actividad estrictamente anterior se conserva como una versión anterior y se copia su historial a la versión nueva. Se rechazan solapamientos, hilos cerrados, emisores desconocidos, horas ambiguas, archivos múltiples sin cierre confirmado y conteos inconsistentes. Ante un fallo de escritura se revierte el país afectado. Revisar los demás países antes del reintento.

El importador no programa evaluaciones, no modifica resultados de modelos y no borra archivos. Al publicar documentos vigentes pueden entrar en la selección ordinaria de Pulso. Comprobar la asignación por asesor, el comportamiento de las evaluaciones y la evidencia histórica antes del cambio definitivo.
