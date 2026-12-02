# Pulso dentro del chat — flags automáticos

El alcance de esta etapa es detectar flags automáticamente durante la conversación y mostrarlos en el chat. El backend de Pulso recibe los mensajes, programa su evaluación y publica cambios sin que el usuario tenga que solicitar el análisis. El otro repositorio implementa el envío de mensajes, el panel de consulta y la distribución de cambios a los navegadores.

Los flags manuales quedan fuera de esta entrega. La credencial generada no incluye `reviews:write`; el panel será de consulta y evidencia.

Esta integración usa `/pulsoAtom/api/integrations/v1/live`. **No depende de que Atom importe la conversación**: el backend del chat entrega directamente una instantánea completa y ordenada de sus mensajes. Los IDs son propios del chat consumidor. Las conversaciones en vivo están aisladas por integración y no se fusionan automáticamente con las conversaciones históricas de Atom ni se agregan a las pantallas históricas del portal.

Recursos para llevar al otro repositorio:

- [OpenAPI del chat en vivo](./openapi-pulso-live.json), importable en Postman/Swagger.
- [Cliente Node.js sin dependencias](./examples/pulso-live-client.mjs), para copiar al **backend**.
- [Tarea lista para ejecutar en el otro repositorio](./HANDOFF_PORTAL_CHAT.md).

## Qué está resuelto en Pulso

1. Recepción autenticada, persistente e idempotente de instantáneas, con revisión creciente por conversación.
2. Agrupación de mensajes: 3 segundos de espera, con un máximo de 15 segundos de espera por cambios continuos antes de ser elegible para análisis. La capacidad disponible y el tiempo del modelo se suman a esa espera.
3. Cola persistente con una conversación simultánea por defecto (configurable de 1 a 4). El lote histórico conserva el uso exclusivo de los modelos: mientras está ejecutándose, se reciben y guardan mensajes, pero su análisis espera. Entre trabajos puede avanzar el flujo en vivo. El cierre queda elegible inmediatamente, sujeto a esa capacidad.
4. Evaluación con los perfiles existentes `clef-local` y `gemma-local` mediante Gateway, el catálogo activo y los prompts por modelo/ítem guardados en el portal. Se respeta el orden de modelos y ejecución configurado. Una conversación abierta se analiza provisionalmente. Las variables antiguas de OpenAI/Gemini no activan llamadas a la nube.
5. Conservación del resultado anterior, identificado como pendiente de actualización cuando llegan mensajes nuevos; luego se analiza la revisión más reciente.
6. Flags automáticos con clasificación, evidencia por mensaje y estado de actualización, listos para mostrarse en el panel.
7. Feed persistente de cambios, con cursor, paginación y consulta HTTP de espera larga (*long polling*). El backend consumidor puede distribuir estas invalidaciones mediante su WebSocket/SSE existente.
8. Recuperación de reservas vencidas tras reinicios, reintentos limitados y protección para que un trabajador que perdió su reserva no publique resultados.

Un evento duplicado no crea otro trabajo. Una revisión nueva con idéntico contenido evaluable puede reutilizar un resultado actual. Las solicitudes al proveedor no tienen garantía de ejecución exactamente una vez ante una caída: una llamada en curso podría repetirse tras recuperar el trabajador; el control de reserva protege la publicación del resultado.

## Activación en el servidor de Pulso

Los cambios están preparados en el repositorio; las pruebas no aplican migraciones ni modifican credenciales de una instalación real. Esta versión requiere la migración `009_live_integration.sql`, incluso si inicialmente se deja el flujo en vivo deshabilitado, porque el almacén carga las nuevas tablas.

1. Detener los procesos de esta API durante el cambio de versión y conservar el respaldo habitual de la base propia.
2. Desde `api/`, ejecutar `npm run db:migrate`. La migración crea cinco tablas en la base de Pulso: `live_conversations`, `live_queue`, `live_receipts`, `live_reviews` y `live_changes`. No modifica las tablas de Atom.
3. Generar una credencial con `npm run integration:credentials -- call-center HN` —ajustar los países— o añadir `live:write` a la credencial existente. El cliente debe tener los scopes `catalog:read`, `flags:read`, `live:write` y `evaluations:write`. El generador entrega estos permisos y excluye `reviews:write`. Si se reutiliza una credencial anterior para esta integración, retirar `reviews:write` de su configuración. `live:write` autoriza a recibir contenido y programar análisis automático.
4. Guardar el hash del token en `PULSO_INTEGRATION_CLIENTS` de `api/.env`. Guardar el token original únicamente en el backend consumidor. El comando imprime ambos valores, no cambia archivos. Conservar los demás clientes al editar el arreglo.
5. Configurar en Pulso:

```dotenv
DEMO_MODE=false
PULSO_LIVE_ENABLED=true
PULSO_LIVE_DEBOUNCE_MS=3000
PULSO_LIVE_MAX_WAIT_MS=15000
PULSO_LIVE_CONCURRENCY=1
PULSO_LIVE_RETENTION_DAYS=7
```

6. Verificar la base propia y que ambos perfiles locales existentes estén habilitados en el portal. Se reutilizan `GATEWAY_BASE_URL`, `AGENT_SHARED_TOKEN`, herramientas, modelos y protocolos actuales (chat compatible o SystemOne para Clef). La configuración guardada tiene prioridad sobre los valores iniciales del entorno. Si falta cualquiera de los dos modelos, la cola muestra `blocked` y vuelve a comprobar la configuración; no cambia a un único modelo ni a la nube. No es necesario volver a configurar Clef/Gemma si ya están operativos.
7. Reiniciar la API. `server.js` inicia el trabajador en el mismo proceso. Un `GET /live/changes` autenticado debe devolver `200`. Los proxies deben permitir al menos 35 segundos para la consulta con `wait=25`.
8. Habilitar en Pulso los usuarios que verán los flags. El backend consumidor enviará su ID de usuario de Pulso, obtenido de su sesión autenticada.

Base para el otro backend:

```dotenv
PULSO_API_BASE_URL=https://<servidor>/pulsoAtom/api/integrations/v1
PULSO_API_TOKEN=<token-original>
```

No usar variables `VITE_*` ni enviar el token a React. Usar HTTPS en producción. Las llamadas son entre servidores; no reenviar cookies u `Origin` del navegador.

## Contrato de los endpoints

Todas las rutas de esta tabla son relativas a `/pulsoAtom/api/integrations/v1`. Todas requieren `Authorization: Bearer <token>`. Los POST requieren JSON e `Idempotency-Key: <UUID>`.

| Método y ruta | Permiso | Usuario humano |
| --- | --- | --- |
| `POST /live/conversations` | `live:write` | No |
| `GET /live/conversations/resolve?externalId=...` | `flags:read` | No |
| `GET /live/conversations/:id/flags` | `flags:read` | Sí |
| `POST /live/conversations/:id/evaluations` | `live:write` y `evaluations:write` | No |
| `GET /live/changes?after=...&wait=25&limit=100` | `flags:read` | No |

El catálogo se consulta en `GET /catalog`. El encabezado humano es `X-Pulso-User-Id`, por ejemplo `somos3c-person:123`. El backend lo deriva del usuario autenticado y Pulso revalida su acceso de administrador/supervisor y la cuenta de origen. El backend consumidor también valida el acceso al chat específico antes de consultar los resultados. La identidad del usuario autoriza la visualización; no implica que deba aprobar o iniciar cada análisis. El feed no contiene mensajes, evidencia, razones ni nombres de usuarios: puede consumirse sin representar a un humano.

### Enviar la conversación actualizada

`POST /live/conversations`:

```json
{
  "externalId": "chat-742",
  "revision": 1,
  "country": "HN",
  "startedAt": "2026-12-02T15:00:00.000Z",
  "completed": false,
  "closedAt": null,
  "channel": "whatsapp",
  "agent": { "id": "asesor-23", "name": "Asesor de ejemplo" },
  "messages": [
    {
      "id": "mensaje-001",
      "actor": "cliente",
      "text": "No me han resuelto la consulta.",
      "timestamp": "2026-12-02T15:00:00.000Z"
    }
  ]
}
```

Al llegar otro mensaje, enviar **todos los mensajes**, con sus mismos IDs, y `revision: 2`. Cada mensaje nuevo, corrección, eliminación, reapertura o cierre incrementa la revisión mediante un contador persistente por chat. No usar la hora del navegador como revisión. La entrega puede omitir revisiones intermedias si la instantánea más nueva conserva todo el contenido actual.

Reglas:

- `externalId`: ID estable de la conversación en el otro portal. Está aislado por cliente de integración y no requiere un ID de Atom.
- `revision`: entero positivo creciente, hasta `Number.MAX_SAFE_INTEGER`. Repetir la misma revisión y contenido es inocuo; cambiar el contenido sin aumentar la revisión es un conflicto.
- `country`: ISO de dos letras, autorizado para la credencial. No puede cambiar para el mismo `externalId`.
- `actor`: `cliente`, `humano`, `bot` o `desconocido`. Resolverlo a partir de metadatos del emisor.
- `messages`: entre 1 y 1000 mensajes, con IDs únicos, ordenados por fecha; texto de 1 a 16000 caracteres por mensaje. El cuerpo completo tiene el límite global de 1 MB. No recortar silenciosamente una conversación que exceda estos límites.
- Fechas ISO con zona, entre `startedAt` y `closedAt` cuando está cerrada. La API las normaliza a UTC.
- Al cerrar: `completed: true` y `closedAt` obligatorio. Mientras está abierta: `closedAt: null`.
- `agent` y `channel` son opcionales. No se aceptan datos arbitrarios adicionales, archivos binarios ni contenido multimedia no transcrito.

Respuesta `202` después de guardar y programar el análisis:

```json
{
  "conversation": {
    "id": "live-<identificador-asignado>",
    "externalId": "chat-742",
    "country": "HN",
    "revision": 1,
    "completed": false,
    "updatedAt": "2026-12-02T15:00:01.000Z"
  },
  "unchanged": false,
  "replayed": false
}
```

Guardar `conversation.id` como `pulsoConversationId` en el otro portal. Se puede recuperar con `/live/conversations/resolve?externalId=chat-742`. Un reintento idéntico o una revisión ya recibida devuelve `200`. Un `202` confirma persistencia, **no que el modelo ya terminó**.

`Idempotency-Key` identifica una operación lógica y debe guardarse junto con su cuerpo antes de enviarla. Las claves se conservan durante el plazo de retención configurado. Todos los POST en vivo comparten un espacio de claves por cliente: usar UUID distintos para la recepción de mensajes y las solicitudes de reintento de evaluación.

### Consultar el panel de flags

`GET /live/conversations/<pulsoConversationId>/flags` devuelve:

- `conversation`: identidad, revisión actual, país y estado de cierre.
- `analysis`: estado de la cola (`pending`, `running`, `idle`, `blocked`, `failed`), revisión objetivo, revisión analizada, indicador `stale`, `provisional` y `lastError`.
- `evaluation`: `null` o el ID del resultado, fecha, revisión analizada, `current`, `provisional`, `incomplete` y `models` con el estado de cada modelo.
- `flags`: variables evaluadas, con `variableId`, nombre, versión, clasificación, estado, evidencia y razón. Con la credencial automática, `allowedActions` es un arreglo vacío; no se construyen controles de edición.
- `counts`: críticos, normales, positivos y pendientes de conclusión.

La detección automática conserva el consenso del portal: `comparison.agreement=agree-positive` confirma el flag con ambos modelos; `agree-negative` indica que ambos lo descartan. `disagree`, `incomplete` y reglas compartidas sin consenso no se publican como detección automática; permanecen pendientes de conclusión en este panel. `comparison.cells` permite consultar el resultado y evidencia de cada modelo. Una falla o abstención no equivale a un voto negativo.

Estados por flag: `present`, `absent`, `refuted`, `not_evaluated`. Mostrar los flags con `effective: true`. En este flujo, las detecciones automáticas se identifican con `origin: system`. Los campos de compatibilidad con revisiones humanas no forman parte de la interfaz de esta etapa. `current: false` indica un resultado automático de una revisión anterior y `provisional: true` impide presentarlo como definitivo. Las detecciones anteriores permanecen visibles durante la actualización; las ausencias anteriores no se convierten en una afirmación de que los mensajes nuevos no tienen flags.

`idle` significa que la cola terminó su trabajo; no significa que todos los ítems tengan una conclusión. Usar también `evaluation.incomplete` y `counts.pending`. Si no existe evaluación, mostrar “Pendiente de análisis”. Mientras el chat está abierto, mostrar “Provisional”. Si `analysis.stale`, mostrar “Actualizando; analizado hasta la revisión N”. Renderizar `reason`, `comment` y `quote` como texto, no como HTML.

### Recibir actualizaciones continuamente

Usar **una consulta de cambios por backend**, compartida entre sus chats, no una por navegador:

1. Al arrancar por primera vez, `GET /live/changes` devuelve el cursor actual sin eventos históricos.
2. Guardar ese cursor y refrescar los chats que estén abiertos en la interfaz.
3. Solicitar `/live/changes?after=<cursor>&wait=25&limit=100` en un ciclo del backend. La respuesta llega al detectar cambios o al cumplirse la espera. No es un WebSocket ni un SSE.
4. Procesar todos los eventos; avisar a las salas autorizadas de esos chats que deben refrescar su panel.
5. Guardar `nextCursor` **después** de procesar la página. Si `hasMore=true`, continuar inmediatamente; si no, realizar otra consulta con espera.

```json
{
  "events": [
    {
      "sequence": 18,
      "conversationId": "live-<identificador>",
      "externalId": "chat-742",
      "revision": 2,
      "type": "flags.changed",
      "createdAt": "2026-12-02T15:00:08.000Z"
    }
  ],
  "nextCursor": 18,
  "hasMore": false
}
```

Tipos: `conversation.updated`, `analysis.requested`, `analysis.started`, `flags.changed`, `analysis.failed`, `analysis.interrupted`, `conversation.expired`. Son invalidaciones; el frontend consulta sus datos actualizados mediante su backend, que representa al usuario humano. Un evento puede corresponder al mismo chat varias veces: agrupar refrescos cercanos del panel.

El cursor es opaco desde el punto de vista de negocio; no se deriva del número de chats. Al reconectar, usar el último cursor guardado. Si devuelve `410 CURSOR_EXPIRED` o `409 CURSOR_INVALID`, tomar `error.details.resetCursor`, refrescar todos los chats abiertos y continuar desde ese cursor. Esa secuencia permite recuperar cambios durante la resincronización. Al abrir o reconectar un navegador, refrescar siempre sus flags aunque no haya un evento nuevo.

El timeout del consumidor debe superar los 25 segundos (`35 s` en el cliente adjunto). Se permiten hasta 4 consultas simultáneas por cliente/proceso para facilitar la reconexión. Si el feed se desconecta, los eventos conservados permiten reanudarlo.

### Reintentar una evaluación fallida

`POST /live/conversations/<id>/evaluations`, cuerpo `{}` y clave de operación nueva. Reencola el contenido actual de forma inmediata. No hace falta llamarlo después de cada mensaje: la recepción de instantáneas ya programa el análisis.

Los fallos transitorios se reintentan hasta tres trabajos por revisión, con espera progresiva; cada bloque del evaluador también tiene su reintento existente. Una negativa no técnica del proveedor no se reintenta automáticamente. Configuración ausente/revocada deja `blocked`, que se revisa periódicamente. Nuevos mensajes o un reintento explícito permiten volver a analizar. El panel debe mostrar el fallo o estado pendiente y conservar identificado el último resultado disponible.

## Trabajo concreto en el otro repositorio

1. **Persistencia:** añadir `pulsoConversationId`, un contador de revisión por chat, un outbox con `operationId` UUID y cuerpo congelado, y el cursor del feed por integración/entorno.
2. **Publicación:** al guardar mensajes entrantes/salientes, correcciones y cierres, aumentar la revisión y registrar el evento en la misma transacción del chat. El trabajador del outbox envía el cuerpo guardado. Si no hay transacciones en el origen, implementar una reconciliación que repare eventos omitidos.
3. **Adaptador:** convertir roles/fechas/IDs al contrato, conservando todo el texto actual y el orden. El mismo `externalId` y los mismos IDs de mensajes deben permanecer estables.
4. **Cliente de Pulso:** copiar el módulo adjunto al backend y configurarlo desde variables del servidor. Los reintentos usan exactamente el mismo cuerpo/UUID. Nunca reconstruir un cuerpo distinto con una clave ya enviada.
5. **Autorización:** resolver el ID de persona/usuario desde la sesión y verificar acceso al chat. Crear las concesiones correspondientes en Pulso. El usuario no elige libremente `X-Pulso-User-Id`.
6. **Feed:** mantener el ciclo con cursor persistente y emitir invalidaciones a las salas WebSocket/SSE existentes. Si el portal no tiene ese canal, usar consulta periódica al propio backend para los chats visibles.
7. **Panel:** incorporar “Pulso” en el chat, con contadores, estados, flags automáticos y evidencia con salto al mensaje. Actualizarlo al recibir cambios y mostrar error/desconexión cuando corresponda.
8. **Pruebas:** detección automática sin intervención humana, duplicados, mensajes concurrentes, cierre, reintentos, aislamiento entre chats/países, desconexión del feed y reinicio del backend.

El cliente adjunto expone `sendSnapshot`, `resolve`, `flags`, `requestAnalysis`, `changes` y `watchChanges`. Ejemplo:

```js
import { createPulsoLiveClient } from './services/pulso-live-client.mjs';
const pulso = createPulsoLiveClient({
  baseUrl: process.env.PULSO_API_BASE_URL,
  token: process.env.PULSO_API_TOKEN,
});

// En el trabajador del outbox; payload y operationId ya están guardados.
const accepted = await pulso.sendSnapshot(outbox.payload, { idempotencyKey: outbox.operationId });
await savePulsoConversationId(outbox.chatId, accepted.conversation.id);

// En el proceso de actualizaciones del backend.
for await (const page of pulso.watchChanges({ cursor: await readSavedCursor(), signal: shutdown.signal })) {
  for (const event of page.events) await invalidateAuthorizedChatRoom(event.externalId);
  await saveCursor(page.nextCursor);
}

// En una ruta protegida del backend del portal.
const panel = await pulso.flags(chat.pulsoConversationId, { userId: authenticatedUser.pulsoUserId });
```

Las funciones de persistencia/sesión/salas del ejemplo representan las implementaciones propias del otro portal, no funciones incluidas en el cliente. Capturar los errores de cursor fuera del ciclo, ejecutar la resincronización descrita y reiniciar el ciclo. Si se agotan los reintentos de red del cliente, conservar el outbox/cursor y reanudar con espera progresiva; no descartar operaciones.

## Operación, límites y datos

- Las nuevas conversaciones se guardan en la base de Pulso para sostener el análisis y los reinicios; los mensajes históricos de Atom siguen siendo de solo lectura. El evaluador envía el texto a Clef y Gemma mediante el Gateway existente. Este flujo no dispara consultas OneLake ni consume cupos diarios de Atom; los IDs del chat externo tienen otro origen.
- Por defecto, se conservan los recibos idempotentes y el feed durante 7 días. El trabajador revisa la retención al arrancar y aproximadamente cada hora. Las transcripciones **cerradas** se vacían tras 7 días sin nuevas actualizaciones. Las abiertas se mantienen; el consumidor debe enviar el cierre.
- Se conservan evaluaciones, citas de evidencia y auditoría. La purga de la transcripción no equivale al borrado de toda la evidencia. Una conversación expirada devuelve `410 LIVE_EXPIRED`; solo una revisión superior con contenido completo la reactiva.
- Las instancias de API comparten reservas y cola mediante la base. Deben usar la misma configuración de concurrencia. La recuperación se produce al vencer la reserva de 90 segundos, renovada durante el trabajo; el reloj de los servidores debe estar sincronizado.
- Límites de integración: 600 solicitudes/minuto por cliente y 1800/minuto por IP, por proceso. Respetar `Retry-After` en `429`. Los límites de memoria no sustituyen un limitador compartido en un despliegue de múltiples instancias.
- Las consultas del trabajador y feed no leen las transcripciones de Atom ni sus evaluaciones históricas. Las operaciones de un chat usan sus propios resultados y transcripción; la admisión conserva la lista global de trabajos para arbitrar el uso de modelos. El feed, recibos y cola aún se consultan como colecciones: medir su crecimiento y la latencia con el volumen esperado antes de ampliar tráfico. Las pruebas sintéticas no establecen un SLA.
- El límite de 15 segundos controla solo la agrupación de mensajes; no incluye espera por el lote nocturno ni inferencia. Para garantizar respuesta rápida mientras un lote largo está activo se requiere reservar capacidad/instancias para el flujo en vivo y validar su rendimiento; esta entrega conserva la exclusividad actual.
- Cambiar prompts o perfiles guardados marca los resultados anteriores como pendientes de actualización. Un mensaje/revisión nueva o un reintento explícito toma la nueva configuración. El simple guardado de configuración no dispara evaluaciones de todos los chats.
- Para realizar mantenimiento que renueve evaluaciones, detener también el trabajador en vivo o activar el bloqueo de mantenimiento existente. Este bloqueo impide nuevas reservas. Los trabajos en curso deben terminar antes de alterar sus datos.

Errores específicos: `LIVE_DISABLED` (503), `OUT_OF_ORDER` / `REVISION_CONFLICT` / `COUNTRY_CONFLICT` / `IDEMPOTENCY_CONFLICT` (409), `VALIDATION_ERROR` (422), `LIVE_EXPIRED` / `CURSOR_EXPIRED` (410), `CURSOR_INVALID` (409), `LIVE_FEED_LIMIT` (429). Aplican además los errores de autenticación, permisos, JSON y base de datos de la API histórica. `409` requiere resolver el conflicto; no reintentar ciegamente con otro UUID.

## Criterios de aceptación para conectar ambos repositorios

- Guardar un mensaje crea una operación persistente que Pulso acepta y evalúa sin intervención del usuario.
- El hallazgo aparece automáticamente al completar el análisis y el panel se actualiza mediante el feed. La interfaz de esta etapa es de consulta, sin formularios para registrar flags.
- La recepción duplicada no repite la operación; una revisión vieja no sobrescribe mensajes nuevos.
- Durante una evaluación siguen entrando mensajes y después se evalúa la versión más reciente.
- El panel muestra revisión analizada, provisionalidad y fallos; nunca interpreta un pendiente como ausencia de flags.
- Al cerrar el chat se programa la evaluación final.
- Tras desconectar y reconectar el feed, el panel recupera los cambios pendientes o se resincroniza.
- Ni el token ni los mensajes/flags de otros usuarios o países llegan a un navegador sin autorización.

Pruebas locales desde `api/`: `node --test test/live-integration.test.js test/live-gateway.test.js test/live-store.test.js test/live-client.test.js` y `npm test`. Usan datos, almacenamiento y proveedores simulados; no envían conversaciones reales ni aplican migraciones a una base externa.
