# API de integración de flags — v1

Contrato para consumir Pulso desde el **backend** de otro portal. Base predeterminada:

**Para conversaciones en vivo**, usar [la guía del flujo continuo](./INTEGRACION_CHAT_EN_VIVO.md). Las rutas de esta guía corresponden a consultas y evaluaciones históricas de Atom; el flujo en vivo utiliza `/live` y recibe los mensajes directamente.

```text
https://<servidor>/pulsoAtom/api/integrations/v1
```

El prefijo cambia con `BASE_PATH`. Las rutas requieren un token Bearer propio de la integración; no usan la cookie de sesión del portal. La especificación importable está en [OpenAPI](./openapi-integracion-flags.json).

## Alcance

- Consulta el catálogo de flags y el resultado oficial, incluyendo revisiones humanas.
- Evalúa una conversación de Atom en segundo plano con la política de modelos vigente.
- Localiza una conversación por `IdExternoAtom` y país; el ID interno es `IdConversacion`, representado como texto.
- Permite levantar, refutar y deshacer flags con las reglas existentes de Pulso.
- Conserva versiones, evidencia, autor, integración e idempotencia. Esta versión del servidor también incluye el flujo en vivo y requiere aplicar la migración `009_live_integration.sql` antes de iniciar.

Las rutas históricas de esta guía **no ingieren transcripciones de otros sistemas**. Su conversación debe estar disponible en Atom, con su documento vigente en estado `LISTO`. Para enviar directamente el contenido del chat sin esperar la importación de Atom, usar `POST /live/conversations` según la guía de integración en vivo.

## Habilitación

La integración queda deshabilitada si `PULSO_INTEGRATION_CLIENTS=[]` o no se configura la variable. No se modifica el `.env` real al instalar este código.

Desde `api/`, el operador genera una credencial:

```sh
npm run integration:credentials -- call-center HN,GT
```

El comando imprime un token aleatorio para el backend consumidor y una configuración con su hash SHA-256 para Pulso. No modifica archivos ni carga el `.env`. Guardar el token en el gestor de secretos o entorno del backend consumidor, y la configuración en `api/.env` de Pulso. Evitar registrar esta salida en un log compartido. Reiniciar la API para aplicar los cambios.

Cada cliente configura:

| Campo | Significado |
| --- | --- |
| `id` | Identificador estable del portal, por ejemplo `call-center`. |
| `tokenHash` | SHA-256 hexadecimal del token; Pulso no necesita almacenar el secreto original. |
| `scopes` | Operaciones autorizadas. El comando genera permisos para la integración automática (`catalog:read`, `flags:read`, `evaluations:write`, `live:write`), sin `reviews:write`. Las rutas de revisión histórica requieren conceder ese permiso explícitamente cuando formen parte del alcance. |
| `countries` | Códigos ISO de países permitidos, por ejemplo `["HN","GT"]`. `["*"]` concede todos explícitamente. |

Se admiten hasta 20 clientes. Para revocar uno, quitarlo y reiniciar. Para rotar su token, generar otra credencial conservando el mismo `id`, actualizar su hash y el secreto del consumidor y reiniciar. Al editar el arreglo, conservar los otros clientes existentes. La configuración inválida impide iniciar la API y no imprime sus valores.

Las evaluaciones además requieren `DEMO_MODE=false`, Atom y la política de modelos configurados y habilitados. Esta integración no habilita proveedores por su cuenta. En modo demo se pueden probar catálogo, consulta y revisiones con usuarios demo; `POST /evaluations` devuelve `409 INTEGRATION_PENDING`.

## Autenticación y permisos

```http
Authorization: Bearer <PULSO_API_TOKEN>
Content-Type: application/json
```

Solo el backend consumidor conoce la clave. Debe usar HTTPS en producción y validar su propia sesión y el acceso del usuario a la conversación antes de llamar a Pulso. El token no se incluye en URLs, variables `VITE_*`, respuestas al navegador ni código frontend. No reenviar automáticamente las cookies o el encabezado `Origin` del navegador: estas llamadas son entre servidores.

Para consultar flags o registrar una revisión, también se requiere:

```http
X-Pulso-User-Id: somos3c-person:123
```

El ejemplo `123` se sustituye por el ID real. Con identidad `person-email`, Pulso usa `somos3c-person:<IdPersona>`; con `portal-user`, `somos3c:<id>`. Para cuentas locales, usar el `id` almacenado en Pulso. El backend deriva este valor de su sesión autenticada; no acepta un ID arbitrario enviado por el navegador. La credencial de integración autoriza al backend a representar a esos usuarios.

Pulso verifica que el usuario tenga acceso activo de administrador o supervisor, y revalida su cuenta de origen cuando corresponde. Una cuenta externa sin conector de identidad disponible devuelve `503`. Ver un resultado registra la exposición humana para conservar las reglas de revisión ciega de Pulso. La evaluación automática se atribuye al cliente de integración y no exige un usuario humano.

La restricción de país se comprueba en cada operación sobre conversaciones. Un recurso inexistente o fuera del alcance del cliente devuelve el mismo `404`. Cada cliente solo puede consultar los trabajos de evaluación creados por él.

## Endpoints

| Método y ruta | Scope | Usuario humano |
| --- | --- | --- |
| `GET /catalog` | `catalog:read` | No |
| `GET /conversations/resolve?externalId=...&country=HN` | `flags:read` | No |
| `GET /conversations/:id/flags` | `flags:read` | Sí |
| `POST /evaluations` | `evaluations:write` | No |
| `GET /evaluations/:id` | `evaluations:write` | No |
| `POST /conversations/:id/reviews` | `reviews:write` | Sí |

Los cuerpos JSON son estrictos: los campos desconocidos se rechazan. Los únicos parámetros de consulta admitidos son los de `/conversations/resolve`. No hay selección de modelo desde esta API; se usa el resultado oficial.

### 1. Catálogo

`GET /catalog` devuelve `{ "items": [...] }`. Cada elemento contiene `id`, `name`, `family`, `definition`, `condition`, `version`, `active`, `classification` y `availability`. Incluye flags activos e inactivos del catálogo vigente; las variables retiradas permanecen únicamente en los resultados históricos que las referencian. Las clasificaciones son `critical`, `normal` y `positive`.

### 2. Resolver la conversación

`GET /conversations/resolve?externalId=atom-123&country=HN`

```json
{
  "conversation": { "id": "456", "externalId": "atom-123", "country": "HN" }
}
```

Usar `456` en las siguientes rutas. `country` es obligatorio. Si la combinación tiene más de una coincidencia, se devuelve `409 AMBIGUOUS_CONVERSATION` para resolver el vínculo de datos antes de continuar.

### 3. Solicitar evaluación

`POST /evaluations` requiere `Idempotency-Key: <UUID>`:

```json
{ "conversationId": "456", "includeOpen": false }
```

`includeOpen` es opcional y vale `false`. Si el chat sigue abierto, se rechaza con `422 CONVERSATION_OPEN`; enviarlo como `true` permite una evaluación provisional.

Una solicitud aceptada devuelve `202`, `Location` con la ruta de consulta, `Retry-After: 5` y:

```json
{
  "job": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "status": "running",
    "conversationId": "456",
    "total": 1,
    "completed": 0,
    "failed": 0,
    "partial": 0,
    "errors": [],
    "createdAt": "2026-12-02T15:00:00.000Z",
    "updatedAt": "2026-12-02T15:00:00.000Z",
    "finishedAt": null
  },
  "replayed": false
}
```

Los contadores del trabajo corresponden a evaluaciones por modelo: `total` puede ser 2 con política dual. No representan cantidad de flags.

**Idempotencia:** el consumidor genera un UUID por operación lógica, lo guarda y reutiliza exactamente el mismo cuerpo y UUID si pierde la respuesta o reintenta. Pulso devuelve el mismo trabajo; `replayed` es `true` y el HTTP es `202` mientras corre o `200` si terminó. Cambiar los datos conservando la clave devuelve `409 IDEMPOTENCY_CONFLICT`. Los reintentos concurrentes también se deduplican. La clave queda conservada con el trabajo, incluso después de reiniciar la API.

Cada UUID nuevo solicita una evaluación nueva, aunque no cambie el contenido. Para controlar consumo, el backend debe disparar una operación por cierre o versión de conversación y conservar su UUID. Una consulta `GET` nunca solicita IA.

### 4. Consultar el trabajo

`GET /evaluations/<job.id>` devuelve HTTP `200` con `{ "job": { ... } }` y el mismo formato. Mientras corre incluye `Retry-After: 5`.

| Estado | Acción del consumidor |
| --- | --- |
| `running` | Volver a consultar respetando `Retry-After`. |
| `completed` | Consultar los flags de la conversación. |
| `partial` | Consultar los resultados disponibles y señalar que hay ítems pendientes. Revisar `errors`. |
| `failed` | Mostrar que la evaluación falló; revisar `errors`. |
| `interrupted` | El trabajo dejó de actualizarse durante más de 10 minutos. Iniciar una nueva operación cuando corresponda. |

El endpoint de flags devuelve el resultado **oficial vigente**, que puede ser anterior si el trabajo falló, o posterior si otra evaluación ya lo reemplazó. El estado del trabajo y el estado del resultado deben interpretarse juntos.

El motor histórico admite una ejecución activa, compartida con la programación y el portal. Si está ocupado, `POST /evaluations` devuelve `409 EVALUATION_RUNNING` y `Retry-After: 5`; **esa solicitud no fue aceptada ni encolada**. Reintentar con la misma clave, espera progresiva y un plazo máximo definido por el consumidor. La cola persistente y el feed de cambios del chat en vivo están disponibles por separado bajo `/live`, con capacidad independiente.

### 5. Consultar flags

`GET /conversations/456/flags`, con `X-Pulso-User-Id`.

Devuelve `conversation`, `status`, `evaluation`, `counts`, `flags` y `demo`. No devuelve la transcripción completa ni los datos de contacto del cliente.

- `status`: `not_evaluated`, `stale`, `partial` o `ready`.
- `evaluation`: `null` o `{ id, createdAt, provisional, sourceChanged, incomplete }`.
- `counts`: cantidades `critical`, `normal`, `positive`, `refuted` y `pending`.
- `flags`: todas las variables de tipo flag habilitadas en el checklist evaluado, incluidas las que no se detectaron, para permitir revisiones. Si no existe evaluación, usa las variables activas del catálogo actual.

Ejemplo de un elemento de `flags`:

```json
{
  "variableId": "cliente_queja_servicio",
  "name": "Queja sobre el servicio",
  "version": 1,
  "classification": "normal",
  "state": "present",
  "effective": true,
  "origin": "system",
  "dualDetected": false,
  "resultStatus": "evaluado",
  "reason": "El cliente expresa una queja sobre la atención.",
  "evidence": [{ "messageId": "987", "quote": "No me han resuelto la consulta." }],
  "review": null,
  "expectedReviewId": null,
  "expectedVerdictId": null,
  "allowedActions": ["refutar"]
}
```

`state` puede ser `present`, `absent`, `refuted` o `not_evaluated`. Mostrar como flags vigentes los elementos con `effective: true`. `origin: human` indica un levantamiento manual. La evidencia usa `IdEvento` de Atom como `messageId`, no el identificador externo del mensaje del proveedor; el consumidor debe tener ese vínculo para saltar al mensaje o enviar evidencia manual. Los campos `quote` y `reason` son texto y deben renderizarse como texto, sin ejecutar HTML.

`not_evaluated` no equivale a ausencia de flags. Si `status=stale`, los resultados y conteos pertenecen a contenido anterior: el panel debe indicarlo, y `allowedActions` estará vacío. Si `evaluation.provisional=true`, señalar que el chat seguía abierto. `ready` con cero flags corresponde a una evaluación completa sin detecciones vigentes.

### 6. Levantar, refutar o deshacer

`POST /conversations/456/reviews`, con `X-Pulso-User-Id` e `Idempotency-Key: <UUID>`:

```json
{
  "variableId": "cliente_queja_servicio",
  "evaluationId": "<evaluation.id de la consulta>",
  "expectedReviewId": null,
  "expectedVerdictId": null,
  "action": "levantar",
  "reason": "omision_del_modelo",
  "comment": "El cliente presenta una queja explícita en este mensaje.",
  "messageId": "987"
}
```

Copiar siempre `evaluationId`, `expectedReviewId` y `expectedVerdictId` de la última consulta; no sustituir por `null` si ya tienen un valor. `comment` requiere entre 5 y 2000 caracteres. Las acciones admitidas están en `allowedActions`:

| Acción | Condición |
| --- | --- |
| `levantar` | Hay evaluación vigente y la variable fue evaluada con valor 0, sin revisión vigente. Requiere `messageId` de esa conversación. |
| `refutar` | Existe un flag de IA vigente, sin revisión humana aplicada. |
| `deshacer` | Existe una revisión humana vigente. La auditoría se conserva. |

Motivos: `falso_positivo`, `evidencia_mal_interpretada`, `falta_contexto`, `omision_del_modelo` u `otro`.

Respuesta `201`: `{ "review": { ... }, "replayed": false }`. Un reintento idéntico devuelve `200`, la misma revisión y `replayed: true`. Cambiar el cuerpo, la conversación o el autor conservando la clave devuelve conflicto. Las claves de revisiones y evaluaciones tienen espacios separados por cliente.

La revisión devuelve `id`, `conversationId`, `evaluationId`, `variableId`, `action`, `reason`, `comment`, `evidence`, `authorId`, `authorName` y `createdAt`. El autor y la cita de evidencia se resuelven en Pulso: no se aceptan nombres de autor o citas arbitrarias en el cuerpo.

En la consulta de flags, una revisión procedente de la validación comparativa de Pulso puede tener `reason: validacion_humana` y `evaluationId: null`: su dictamen se vincula al contenido y la versión del catálogo. Para realizar una acción nueva, usar siempre `evaluation.id` de la respuesta principal y los identificadores `expected*` del flag.

## Errores y reintentos

```json
{ "error": { "code": "VERSION_CONFLICT", "message": "La evaluación cambió. Recarga la conversación." } }
```

| HTTP / código | Tratamiento |
| --- | --- |
| `401 INVALID_INTEGRATION_TOKEN` | Revisar el secreto configurado en el backend. |
| `401 INTEGRATION_USER_REQUIRED` | Falta el usuario humano para esa operación. |
| `403 INTEGRATION_SCOPE_REQUIRED` | Falta permiso en la credencial. |
| `403 PULSO_ACCESS_REQUIRED` / `SOURCE_ACCOUNT_BLOCKED` | Revisar el acceso o estado del usuario. |
| `404 NOT_FOUND` | Recurso ausente, no importado aún o fuera del alcance. |
| `409 EVALUATION_RUNNING` | Reintentar según `Retry-After`, con la misma clave. |
| `409 IDEMPOTENCY_CONFLICT` | Se reutilizó una clave con datos distintos; corregir la lógica del consumidor. |
| `409 VERSION_CONFLICT` | Recargar antes de permitir una nueva revisión. |
| `409 SOURCE_CHANGED` | Cambió la conversación. Solicitar evaluación actualizada. |
| `409 INTEGRATION_PENDING` / `AI_CONFIGURATION` | Completar la configuración de origen/modelos. |
| `409 EVALUATION_MAINTENANCE` | Hay mantenimiento de evaluaciones; esperar antes de solicitar otra. |
| `422 VALIDATION_ERROR` / `CONVERSATION_OPEN` / `EMPTY_CONVERSATION` | Corregir los datos o las condiciones de la solicitud. |
| `422 REQUEST_ERROR` | Una acción de revisión no cumple las reglas de negocio. |
| `429 RATE_LIMIT` | Respetar `Retry-After`. Límite de 600 solicitudes/minuto por cliente y 1800/minuto por IP. |
| `503 INTEGRATION_DISABLED` / `IDENTITY_UNAVAILABLE` / `AI_NOT_CONFIGURED` | Habilitar o completar la configuración correspondiente. |
| `503 DATABASE_UNAVAILABLE` | Origen o persistencia no disponibles; reintentar con un plazo limitado. |

Los límites de frecuencia están en memoria y se aplican por proceso de API. Para múltiples instancias debe incorporarse un almacén compartido. Las lecturas de flags y resolución solicitan información fresca del adaptador de Atom; el adaptador actual carga el histórico completo, por lo que esta versión está pensada para consulta bajo demanda y evaluación al cierre, no para consultar cada conversación cada segundo.

## Ejemplo Node.js para el backend consumidor

El entorno del otro portal contiene `PULSO_API_BASE_URL` y `PULSO_API_TOKEN`. `PULSO_API_BASE_URL` incluye `/pulsoAtom/api/integrations/v1`.

```js
async function pulso(path, { method = 'GET', body, userId, idempotencyKey } = {}) {
  const response = await fetch(`${process.env.PULSO_API_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.PULSO_API_TOKEN}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(userId ? { 'X-Pulso-User-Id': userId } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error?.message || 'Error de Pulso');
    error.status = response.status;
    error.code = result.error?.code;
    error.retryAfter = Number(response.headers.get('Retry-After')) || null;
    throw error;
  }
  return result;
}

// Validar primero la sesión y el acceso al chat en el portal consumidor.
const query = new URLSearchParams({ externalId: chat.atomId, country: chat.country });
const { conversation } = await pulso(`/conversations/resolve?${query}`);

// operation.uuid es un UUID guardado por el backend para este cierre/versión.
const { job } = await pulso('/evaluations', {
  method: 'POST', body: { conversationId: conversation.id },
  idempotencyKey: operation.uuid,
});

// Consultar con espera y plazo máximo; no usar un bucle sin pausa.
const progress = await pulso(`/evaluations/${encodeURIComponent(job.id)}`);
if (['completed', 'partial'].includes(progress.job.status)) {
  const flags = await pulso(`/conversations/${encodeURIComponent(conversation.id)}/flags`, {
    userId: authenticatedUser.pulsoUserId,
  });
  // Entregar al frontend únicamente los datos permitidos para este usuario.
}
```

## Verificación local

Desde `api/`:

```sh
node --test test/integration-routes.test.js
npm test
```

Las pruebas usan conversaciones sintéticas, un origen simulado y un evaluador local. No realizan llamadas a bases de datos reales ni a proveedores de IA. Cubren credenciales, scopes, país, identidad humana, resolución de IDs, resultados, idempotencia concurrente, conflictos, revisiones, exposición, fallos y conversaciones modificadas.
