# Confusión de producto con OneLake

Fecha: 14 de diciembre de 2026. Implementación preparada en `codex/confusion-producto-onelake`; este documento no certifica despliegue ni una detección real en producción.

## Qué hace

`asistente_confundio_producto` compara el producto que solicitó el cliente con el que respondió el bot o asesor. Los dos modelos extraen independientemente los mensajes, nombres literales y si la respuesta es una alternativa. Solo los pares coincidentes pasan a una cola persistente después de completar la evaluación general.

El trabajador consulta `catalogo_productos` en OneLake y guarda identidad, diferencias, fecha, referencias e historial de cada intento. La evaluación de la conversación muestra todo dentro del flag, con enlaces a ambos mensajes. Abrir la conversación no ejecuta consultas nuevas a OneLake.

La decisión se confirma si ambos productos tienen una identidad única y activa del mismo país, códigos diferentes coherentes y diferencias verificables en nombre, principio activo, concentración o presentación. Una alternativa explícita no se considera confusión ni se certifica como equivalencia terapéutica. Consultas incompletas, errores, nombres ambiguos, desacuerdos, preguntas, negaciones, correcciones o listados que incluyen ambos productos quedan pendientes. Una conclusión global sin confusión requiere cobertura completa, conversación cerrada y sin multimedia pendiente de interpretar.

## Fuente y cobertura

Campos: `codigo_unidad_negocio`, `codigo_producto_regional`, `codigo_producto`, `nombre_producto`, `principio_activo`, `concentracion`, `presentacion`, `presentacion_publico`, `activo`. Referencia: catálogo actual; no reconstruye el catálogo histórico de la fecha de conversación.

| País | Unidad |
|---|---|
| Honduras | FA |
| El Salvador | FE |
| Guatemala | FG |
| Panamá | FP |
| Nicaragua | FV |
| Costa Rica | CR |
| México | FM |
| República Dominicana | FD |

Cada consulta limita la respuesta a 30 candidatos. No selecciona arbitrariamente el primer resultado. No requiere mapeo de asesor FA; usa la identidad de producto y el país. El mapeo de asesores continúa siendo necesario para verificar registros FAP.

## Persistencia y operación

- Migración SQL `013_product_confusion_verifications.sql`: cola, intentos, reserva y resultado. Se ejecuta con `npm run db:migrate`, incluido en el despliegue existente.
- Migración de catálogo al arrancar: activa y versiona el indicador una sola vez; conserva el historial y respeta inactivaciones posteriores.
- Contratos `clef-flash-schema-2`, `gemma-schema-2` y prompt `pulso-audit-v5-contract-3`. Los trabajos anteriores conservan su identidad; no se reanudan mezclando contratos. Nuevos lotes generan las extracciones requeridas.
- El protocolo chat con JSON Schema es compatible. El adaptador nativo SystemOne no extrae nombres: deja el indicador pendiente con motivo. Los dos lotes más recientes consultados en producción el 14/12 usan Clef Flash y Gemma mediante chat/JSON Schema.
- Inserción de cola en la misma transacción de la evaluación. Reserva renovable, cierre protegido por token y hasta tres intentos para fallos técnicos. Descartar trabajo obsoleto no publica un resultado.
- La lectura verifica fuente, documento, país, trabajo, ambas evaluaciones, versión del catálogo y política. No agrega votos de IA ni reemplaza dictámenes humanos.

## Corrección del disparo de verificaciones

`AtomHistoryStore.evaluationWorker()` transmitía la capacidad de faltantes, pero omitía precios y sustitutos. Por ello el guardado de evaluaciones desde ese trabajador no encolaba esas integraciones. Se transmiten ahora las capacidades y señales de precios/horarios, sustitutos y confusión. La prueba del trabajador real completa ambos modelos y comprueba tres colas; antes del segundo resultado no se encola ninguna.

Este cambio aplica a nuevas evaluaciones que cumplan sus condiciones. No recupera automáticamente las verificaciones omitidas de lotes anteriores. Precios y sustitutos pueden recuperarse con un reproceso acotado que conserve su evaluación válida; confusión necesita nuevas extracciones bajo el contrato actualizado.

## Validación y pasos de liberación

Pruebas sintéticas de ocho países, productos diferentes/idénticos, alternativas, listas de productos, ambigüedad, respuestas incompletas, fallos/reintentos, evidencia obsoleta, caché, contrato y transacción. Pruebas de interfaz abren casos positivos, negativos y pendientes desde la conversación y vuelven a ambos mensajes. Compilación web correcta.

Pendientes de ejecución en entorno real:

1. Merge y despliegue, incluida migración SQL 013 y activación auditada.
2. Probar OneLake real y un lote acotado con los dos modelos: acceso, columnas, coincidencias y tiempos. Las pruebas de esta rama usan un Gateway simulado; no hay credenciales del Gateway en el entorno local. No se ejecutó la consulta nueva contra producción.
3. Validar desde una conversación real el producto pedido, respondido, referencias de ambas consultas y estado final; incluir una alternativa explícita y un caso ambiguo.
4. Recuperar de forma acotada los casos anteriores de precios/horarios y sustitutos que no fueron encolados; reevaluar solo el conjunto acordado para incorporar confusión.
5. Comparar la evidencia con negocio/VNP antes de dar por aceptada la integración. Ver `QA_CONFUSION_PRODUCTO.md`.

## Otros indicadores todavía pendientes

Lectura del catálogo vigente de producción del 14/12/2026, excluyendo entradas retiradas. Inactivo no equivale por sí solo a un defecto; algunos indicadores necesitan una fuente o una definición de negocio.

| Grupo | Indicadores pendientes | Dependencia |
|---|---|---|
| Disponibilidad | Dijo agotado por error; dijo no manejado por error; productos no disponibles | Inventario y alcance temporal/sucursal para existencias; catálogo para manejo del producto. |
| Sustitutos | Sustituto con distinto principio activo | Comparación específica del principio activo; separado de la confusión y del sustituto declarado. |
| Recetas y controlados | Cliente pidió producto con receta/controlado; no siguió proceso de receta/controlado | Clasificación del producto y procedimiento aplicable por país. |
| Proceso comercial | Lealtad, tarjeta de marca propia, punto del guion omitido | Reglas de aplicabilidad aprobadas. |
| Seguridad y datos | Posible fraude del asistente; pidió datos innecesarios | Cuentas/canales oficiales y datos autorizados por trámite. |
| Multimedia | Cliente envió imagen, audio, enlace o hizo llamada | Activación y tratamiento explícito de contenido que la evaluación de texto no interpreta. |
| Clasificación | Etiqueta de interacción incorrecta | Etiqueta realmente registrada en Atom y regla de comparación. |
| Atención humana | Cliente pidió atención humana (fase 3) | Definir y habilitar el alcance de escalamiento. |
| Alcance aplazado | Promoción omitida; descuento omitido | Catálogos y reglas vigentes; promociones quedaron fuera del alcance solicitado. |

La integración actual de registro de faltantes no certifica existencias; los flags de sustitutos tampoco confirman disponibilidad de inventario. La validación de horarios depende de horarios utilizables en la fuente. Estas dependencias continúan separadas de esta entrega.
