# Horarios de sucursales en la conversación

El indicador `asistente_dio_info_incorrecta` conserva la comparación de precios e incorpora horarios generales actuales. La consulta se ejecuta después del par operativo local; el resultado y cada intento quedan dentro del flag de la conversación. No requiere otro portal ni abrir una consulta remota al navegar.

## API

`GET /pulsoAtom/api/reference/branch-hours?country=HN&branchCode=FA21`

También acepta `query=Las%20Minitas`. `country` es obligatorio; los filtros adicionales son opcionales. Requiere una sesión de Pulso (administración o supervisión). No tiene operaciones de escritura ni permite enviar SQL. Responde con `Cache-Control: no-store`.

Cada respuesta contiene `source`, `reference=current_general`, `requestId`, `checkedAt`, país/unidad, `truncated` y `branches`. Cada sucursal incluye código, nombre, apertura/cierre originales, versión normalizada, `comparable`, motivo y explicación. Los datos personales, contactos, coordenadas y credenciales no se seleccionan ni exponen.

La fuente es MySQL `dbpqiygwlvvnhg.tblSucursales`, unida con `tblPaises.Codigo_Pais`. Usa la conexión de servidor ya configurada para Atom, con un pool separado de dos conexiones y la base indicada. No se modifican permisos ni datos del origen. El límite es de 200 registros por país; una respuesta truncada no permite conclusiones automáticas. La consulta tiene límites de 8 segundos en SQL y 10 segundos en el cliente.

| País | ID en tblPaises | Unidad |
|---|---:|---|
| HN | 4 | FA |
| SV | 5 | FE |
| GT | 3 | FG |
| PA | 8 | FP |
| NI | 6 | FV |
| CR | 7 | CR |
| MX | 2 | FM |
| DO | 9 | FD |

Se comprueban **ID y unidad juntos**. Estos IDs no se equiparan a los IDs de país de Atom. La fuente no se presenta como OneLake: la evidencia distingue el catálogo SQL de los precios de OneLake.

## Flujo y reglas

1. Una nueva evaluación operativa congela la versión del catálogo y la política de horarios. Al terminar ambos modelos locales, se inserta la tarea de verificación en la misma transacción de publicación existente.
2. El trabajador de referencias reutiliza la cola durable de precios. Reservas con token, renovación e idempotencia impiden duplicar o sobrescribir trabajos de otro trabajador. Los fallos técnicos tienen hasta tres intentos con esperas de 30 y 60 segundos.
3. Se extraen literalmente afirmaciones de apertura, cierre o rango horario del asistente humano o bot. Se admiten AM/PM explícitos, expresiones «de la mañana/tarde/noche» y formatos inequívocos de 24 horas. No se infieren horas PM ni se usan afirmaciones del cliente como incumplimiento.
4. Se identifica una única sucursal por código o nombre exacto normalizado dentro del país, en el mensaje o contexto inmediato. Nombres genéricos, múltiples ubicaciones o un nuevo turno sin ubicación reconocida quedan pendientes.
5. Una consulta acotada por país conserva sus filas permitidas en el historial del flag. El resultado operativo conserva únicamente las sucursales relevantes para mantener ligeros los resúmenes.
6. Solo se compara una sucursal activa, no administrativa, con código comercial y horario válido de una jornada diurna inequívoca. Cierre antes o igual que apertura, cierres de mañana, horarios nocturnos, medianoche, campos vacíos y registros de Informática, bodegas o Call Center quedan pendientes. Nunca se transforma `08:00` en `20:00`.
7. La diferencia es por minuto exacto en las horas expresamente mencionadas. Se usa la hora local escrita en el catálogo, sin convertirla como fecha UTC. La referencia es actual: no prueba el horario vigente al momento histórico de la conversación. La tabla no permite evaluar días de semana, fechas específicas, feriados ni 24 horas; esas afirmaciones quedan pendientes.
8. Una diferencia comprobada de precio **o** horario activa el flag. Un pendiente no se interpreta como coincidencia. Si todas las afirmaciones comparables coinciden, se conserva el resultado sin levantar incumplimiento.
9. **Conversación → Checklist → Dio información incorrecta** muestra coincidencias, diferencias, pendientes, datos originales, referencia y fecha de consulta, historial de intentos y enlace al mensaje. Las revisiones humanas existentes conservan la evidencia.

## Alcance del despliegue

La revisión del catálogo conserva versiones anteriores y no reactiva indicadores que un administrador haya inactivado. Se aplica a trabajos nuevos con la nueva versión; no reevalúa masivamente el histórico ni modifica trabajos ya congelados. No cambia cuotas, pausas ni horarios de automatización. Usa las tablas JSON y el historial de consultas ya desplegados; no necesita una migración SQL nueva.

`npm run check:business-hours --prefix api` hace consultas de lectura para los ocho países y publica solo cobertura agregada y referencias. El despliegue ejecuta esta comprobación desde el servidor de producción.

## Validación de la fuente, 8 de diciembre de 2026

El conector leyó 469 registros activos. Con las validaciones conservadoras iniciales, 257 tienen horario comparable: HN 29, SV 36, GT 33, PA 39, NI 33, CR 0, MX 45 y DO 42. Son cifras de esa consulta, no un catálogo fijo. Costa Rica queda pendiente por horarios ambiguos o incompletos. No se declararon incumplimientos reales a partir de casos de prueba.
