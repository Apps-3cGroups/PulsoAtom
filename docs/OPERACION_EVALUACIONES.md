# Operación de evaluaciones

## Flujo diario

La configuración reside en `portal_settings`, sin credenciales. `includeOpenConversations=true` incluye abiertas y cerradas; `refreshChangedConversations=true` detecta contenido nuevo mediante una huella SHA-256. Las abiertas son provisionales. El cierre modifica la huella aunque no haya mensajes nuevos.

El horario de esta instalación es 07:00, `America/Tegucigalpa`. Se conserva al renovar el histórico. La API debe permanecer encendida, con acceso al origen, a la base propia y al proveedor de IA. La programación ejecuta como máximo 100 casos por día; el portal permite lotes manuales de 20. El excedente queda pendiente. Los casos sin texto evaluable no se convierten en evaluaciones vacías.

Una importación idéntica no genera llamadas nuevas. Los fallos y las conversaciones modificadas durante la evaluación quedan pendientes. Se permite un reintento por fallo transitorio o respuesta inválida. Las versiones anteriores se conservan durante actualizaciones ordinarias. La evaluación vigente usa el contenido más reciente que se pudo evaluar; el portal avisa si Atom vuelve a cambiarlo.

Evaluar el 100% de conversaciones no significa que todas las variables tengan una conclusión: «No evaluado» conserva la falta de contexto y no equivale a cero. No se infiere contenido multimedia.

## Renovación autorizada del histórico

Estos comandos son de operación, no forman parte del despliegue. Ejecutar desde `api/`, con su `.env` real y una autorización explícita para borrar los resultados anteriores y procesar los casos seleccionados.

La renovación actual admite únicamente `gemma-local`, con política `single`, sin secundario ni respaldo. La programación diaria debe estar pausada. Clef se añadirá cuando su servicio esté disponible; no se invoca durante esta renovación.

1. Comprobar Gemma sin datos reales: `node scripts/check-gemma-contract.js`. Lee el checklist/configuración de Pulso y envía una conversación sintética; máximo dos solicitudes, sin guardar evaluaciones. Deben pasar el contrato y los tres casos conocidos. Esto no sustituye una revisión de calidad sobre casos reales.
2. Configurar Gemma como único modelo y mantener pausado el diario. Consultar sin modificar: `npm run eval:all -- --plan` y `npm run eval:reset`.
3. Revisar el universo, el total de evaluaciones y que no haya tareas en curso.
4. Iniciar usando `node scripts/start-gemma-renewal.js --start --from INICIO --to FIN --limit 20 --expected-evaluations TOTAL --expected-policy-version VERSION --expected-configuration-hash HASH_MODELO --expected-catalog-hash HASH_CATALOGO --expected-prompt-hash HASH_INSTRUCCIONES`, con los valores revisados. Este comando fija la selección, respalda y limpia los resultados anteriores, verifica la copia y lanza el trabajador. Conservar el `maintenanceId` y la ruta del respaldo devueltos.
5. El primer lote queda limitado a la muestra explícita. El trabajador exige su manifiesto: si falta, se detiene; nunca crea un universo más amplio.
6. Consultar avance sin modificar: `npm run eval:all -- --status --maintenance-id UUID`.
7. Continuar las conversaciones pendientes: `npm run eval:all -- --execute --maintenance-id UUID --resume`. Se puede conservar `--max-batches N` para limitar cada ventana operativa.

La limpieza toma el bloqueo de aplicación, crea un respaldo privado en `.data/backups/`, sincroniza sus archivos a disco, verifica SHA-256 y elimina solo entidades de evaluación y revisiones asociadas. Conserva Atom, usuarios, sesiones, catálogo y versiones. Pausa el horario y marca el mantenimiento para impedir lotes ordinarios mientras se renueva el histórico.

El primer inicio fija conversaciones abiertas y cerradas, documentos de origen, huellas de contenido, checklist, instrucciones, reglas y perfil del modelo en `.data/backfills/UUID.json`. No copia transcripciones. Procesa primero las conversaciones de actividad más reciente: usa el último timestamp válido de mensajes cuando falta una fecha de actividad válida, y desempata por ID descendente. No ordena por fecha de depósito. Procesa lotes de 20, una conversación a la vez. Solo una tarea completa con resultado válido y equivalente cuenta como terminada; una respuesta parcial no lo hace. Las abstenciones legítimas se conservan sin transformarlas en ceros.

La reanudación conserva las tareas e IDs de ejecución y permite hasta tres rondas por tarea, cada una con el reintento limitado del evaluador. Los fallos persistentes o contenidos modificados permanecen identificados como pendientes. Un cambio de modelo, política, checklist o instrucciones detiene el proceso. Conservar manifiesto y respaldo fuera del repositorio, con permisos privados.

Al terminar todos los IDs fijados, se retira el mantenimiento y **la programación diaria sigue pausada**. Los registros nuevos posteriores al manifiesto no entran en esta renovación. Si queda algún caso pendiente, el mantenimiento continúa hasta resolverlo y reanudar el mismo comando.

**Nunca repetir la limpieza para reanudar un lote.** No iniciar dos procesos `eval:all` simultáneamente. El archivo `.lock` impide dos operadores sobre el mismo manifiesto. Si el proceso termina abruptamente, comprobar que su PID ya no existe antes de retirar manualmente ese bloqueo; no se elimina por antigüedad.

### Ampliar una muestra existente sin borrar

Con el trabajador anterior detenido y el mismo mantenimiento activo, `scripts/extend-gemma-renewal.js --extend --maintenance-id UUID --expected-total 20 --from 1970-01-01 --to FECHA_LOCAL --limit 500` amplía la selección a las últimas 500 por actividad, abiertas y cerradas. El total esperado es el número de conversaciones del manifiesto anterior, no el número de filas de evaluaciones: los reintentos pueden conservar varias versiones por conversación.

La ampliación exige que los casos anteriores sigan dentro de la selección y con contenido equivalente. Conserva sus resultados, tareas y límites de reintentos; solo añade los casos nuevos. Antes de actualizar el manifiesto, guarda una copia privada del anterior y la relación entre ambas revisiones. No invoca la limpieza ni cambia el catálogo, el modelo o la programación. El inicio destructivo sigue limitado a 100; esta ampliación permite hasta 500. Las conversaciones que lleguen después de fijar la selección quedan fuera del lote.

## Flags y segunda revisión

Cada evaluación de Gemma se guarda de forma independiente por conversación: modelo, fecha, versiones, resultados, motivos, evidencia e intentos. No necesita que Clef esté configurado, se ejecute o termine correctamente. Los reintentos conservan versiones anteriores y una referencia al resultado vigente. Los resultados originales de Gemma y las métricas quedan consultables en el detalle. Los flags automáticos permanecen ocultos mientras falte la coincidencia de un segundo modelo independiente. Ni una abstención ni un resultado calculado por código aportan un voto de IA.

La incorporación posterior de Clef requiere una ejecución explícita que vincule sus resultados con los de Gemma sobre el mismo contenido, versión de variable e instrucciones. El cambio de política por sí solo no completa las tareas de un lote individual anterior. Si Atom modifica el contenido, no se puede atribuir acuerdo con la evaluación antigua: hará falta evaluar el contenido nuevo.

## Operación desde GitHub Actions

El workflow existente tiene un selector explícito. `gemma-inspect` consulta conteos y política; `gemma-preflight` ejecuta únicamente la prueba sintética. Ninguna de esas opciones modifica evaluaciones. Sus archivos temporales y credenciales se eliminan al terminar.

`gemma-prepare` guarda Gemma individual y mantiene el diario pausado, usando la versión de política revisada. `gemma-start` requiere el conteo de evaluaciones, la nueva versión de política y las huellas de configuración, catálogo e instrucciones obtenidas en la comprobación. Comprueba otra vez esos valores bajo bloqueo, fija el universo antes de limpiar, verifica el respaldo y lanza un trabajador independiente de la conexión SSH. El workflow no espera que terminen todas las conversaciones. `gemma-status` consulta el avance usando el UUID del mantenimiento, sin ejecutar IA.

`gemma-extend` ejecuta la ampliación sin borrado. Recibe `maintenance_id`, `from_date`, `to_date`, `conversation_limit` y reutiliza `expected_evaluations` como total de conversaciones esperado en el manifiesto anterior. Devuelve el total seleccionado, los casos conservados y los nuevos. No vuelve a ejecutar los casos completos equivalentes ni reinicia el límite de reintentos de los parciales.

Las operaciones sobre producción exigen que el commit desplegado coincida con el seleccionado al ejecutar el workflow. La opción `deploy` conserva su función de despliegue y nunca inicia por sí sola una limpieza o renovación.

Los archivos `UUID.operation.json` y `UUID.log` se guardan con permisos privados junto al manifiesto. Un proceso detenido se recupera de forma explícita con `eval:all --execute --resume`; nunca volviendo a seleccionar `gemma-start`. Consultar el checkpoint y las tareas actuales por separado: el checkpoint se actualiza al cerrar un lote y puede ir detrás de las conversaciones ya terminadas dentro de ese lote.

## Recuperación

`npm run eval:reset -- --restore /ruta/respaldo.json` valida la copia y muestra su contenido en forma de conteos. Añadir `--apply` restaura únicamente si las tablas de evaluación están vacías, la base coincide y el checksum es correcto. Nunca sobrescribe resultados nuevos. La copia contiene evidencia y auditoría privadas: no adjuntarla a GitHub ni imprimirla en logs.

## Despliegue y verificación

El código debe llegar al servidor para que la programación incluya abiertas y actualizaciones. Guardar los indicadores en la base no modifica por sí solo un servidor que siga ejecutando una versión anterior. El workflow de despliegue instala y reinicia API/web; no ejecuta estos comandos ni modifica el esquema.

Validación de esta entrega: 46 pruebas de API, 8 pruebas web y compilación de producción bajo `/pulsoAtom`. Incluye casos de nuevos mensajes, cierre, importación idéntica, cambios durante IA, mantenimiento, horario y concurrencia. La etiqueta provisional se comprobó visualmente en un caso sintético identificado como DEMO.

## Recuperación de Clef del 14 al 20 de diciembre de 2026

La migración 015 crea una cola vacía. El proceso solo lee las tareas seleccionadas previamente en Pulso y nunca agrega conversaciones por fecha. En producción la API toma una tarea a la vez con un bloqueo de MySQL compartido entre instancias. Al reiniciar, las tareas sin publicar siguen pendientes.

Con S3, el servidor inicia la recuperación de Clef y Gemma en el siguiente ciclo disponible al terminar la cola diaria, incluidos sus reintentos. Requiere una carga confirmada por cada país habilitado y sin pausa (un archivo vacío válido cuenta), cupos cubiertos según disponibilidad y ausencia de cargas activas o recientes. Respeta las pausas por país y el mantenimiento.

Desde las 07:03 de Honduras, o la hora configurada si es posterior, se exige una detección exitosa de la jornada en los últimos tres minutos. De medianoche a las 06:40 se usa el último corte validado en los tres minutos previos a medianoche. Si queda trabajo diario, este conserva la prioridad aunque termine de madrugada.

A las 06:40 se pausa el retroactivo. Cada solicitud al Gateway tiene como límite ese corte. Si una tarea queda a medias, se conserva la evaluación previa y se posterga sin consumir un intento. El servidor espera la siguiente carga y el fin de su cola antes de reanudar. El horario anterior de 02:00 a 17:40 solo se aplica en instalaciones sin S3.

Solo se solicita a Clef la variable pendiente de confusión de producto. El resultado parcial previo se conserva. El nuevo resultado y el cambio a `completed` se guardan en una sola transacción tras validar el par con la evaluación original de Gemma. Los cambios de contexto, asignación o documentos pasan a `review` para revisión sin sobrescribir la evaluación. Los errores transitorios tienen hasta tres intentos separados por al menos cinco minutos. Una postergación por prioridad diaria no consume intentos.

Consulta de avance sin exponer contenido de conversaciones

```sql
SELECT state, reason, COUNT(*) AS total, MAX(finished_at) AS ultimo_cierre_utc
FROM clef_recovery_queue
GROUP BY state, reason;
```

## Recuperación tras la incidencia del Gateway de diciembre de 2026

La selección `gateway-20261228` abarca las jornadas de actividad del 23 al 27 de diciembre, evaluadas del 24 al 28. En la misma cola de recuperación, el estado inicial `gateway_wait` permite preparar las referencias sin que las consuma la versión anterior. Cada referencia corresponde a una tarea parcial de Clef o Gemma con error transitorio o respuesta inválida. La cola no selecciona conversaciones nuevas por sí sola.

El servidor usa la misma ventana y las mismas comprobaciones de prioridad que para Clef. Procesa un modelo por turno y solicita únicamente las variables sin resultado. Si los dos modelos fallaron, guarda la primera recuperación válida y espera a la segunda para considerar completo el par. Conserva los intentos anteriores. Si cambió la conversación, el contexto o la asignación, deriva la tarea a revisión.

Para consultar el avance por modelo sin mezclar la recuperación anterior

```sql
SELECT selection->>'$.model' AS modelo, state, reason,
       COUNT(*) AS tareas, COUNT(DISTINCT selection->>'$.cid') AS conversaciones
FROM clef_recovery_queue
WHERE selection->>'$.incident' = 'gateway-20261228'
GROUP BY 1, 2, 3;
```

Una conversación puede tener dos tareas. Para obtener el total de conversaciones, usar el recuento distinto de identificadores de toda la selección.

## Prueba de concurrencia de los modelos

El flujo de GitHub Actions `Run Pulso review selection` admite `queue-model-probe` y `model-probe-status`. Usar el mismo identificador `model-probe-AAAA-MM-DD` con la fecha de lanzamiento en Honduras. La primera acción solo pone en espera una prueba para esa jornada. La segunda lee su estado. Si expira la ventana, la prueba termina sin reprogramarse.

El piloto reserva el bloqueo del retroactivo cuando la cola diaria se libera. Usa una conversación sintética y el catálogo de IA activo. Ejecuta Clef y Gemma en serie y después simultáneamente, con una sola tarea por modelo. Devuelve tiempos en milisegundos y la cantidad de diferencias de decisión o evidencia por modelo. No modifica evaluaciones ni cambia la configuración diaria. La comparación de un solo caso mide compatibilidad básica y tiempos puntuales. Para ajustar la concurrencia de futuras jornadas hay que considerar también la capacidad sostenida del Gateway y revisar cualquier diferencia.

Las tareas diarias conservan el orden, los modelos, los prompts y los límites de su configuración original. Cada actualización obtiene el par de la conversación y un resumen de progreso de las demás. El índice opcional `ix_attempts_task` evita recorrer el historial de intentos por cada consulta. Durante su creación se conserva la búsqueda por el campo JSON original. La escritura sigue protegida por el bloqueo de aplicación y por la identidad del trabajador. Los procesos de recuperación utilizan su propia ruta de lectura.

### Adelantar la comparación en una pausa controlada

La acción `paused-model-probe` requiere el mismo identificador de la prueba en espera, una pausa de operaciones registrada como `pulso-ops-model-probe`, la cola sin llamadas, la ingesta libre y el bloqueo del retroactivo. Solo se admite una sustitución por fecha. El proceso anterior se identifica por su comando, directorio y archivo de salida antes de retirar la espera. La acción registra el resultado en el mismo archivo.

La prueba admite hasta 48 variables, una solicitud por modelo y ocho minutos en total. Ante un error del Gateway, una respuesta de más de 40 segundos o un cambio de versión de la pausa, se dejan de emitir llamadas. Las solicitudes en curso tienen un presupuesto de hasta 45 segundos más el margen de transporte. Los tiempos y errores del Gateway son señales indirectas. Consultar el monitor de la Mac para comprobar presión de memoria y uso de recursos. La acción no cambia la programación al terminar. Mantener la ejecución diaria en serie hasta validar el resultado.
