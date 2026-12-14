# Exportación de conversaciones a Excel

Desde Histórico de conversaciones y Búsqueda, **Exportar a Excel** prepara un `.xlsx` con todas las conversaciones que coinciden con los filtros actuales, en el orden del listado. La página y el tamaño de página no limitan el archivo. Cambiar filtros mientras se prepara no cambia la selección de esa descarga.

## Contenido

| Hoja | Contenido |
| --- | --- |
| Resumen por asesor | Conversaciones, cobertura de evaluación, incidencias, positivos, refutaciones y pendientes, agrupados por país y asesor asignado. |
| Conversaciones | Una fila por conversación: identificadores, país, asesor, nombre del cliente, canal, fechas locales y UTC, estado, contadores, evaluación y enlace a Pulso. |
| Flags | Únicamente flags detectados y vigentes de cada conversación, con tipo, estado efectivo, valor automático, motivo, evidencia, revisión humana y referencias de verificaciones guardadas. |
| Criterios | Momento de generación, filtros, cantidades y definiciones para interpretar los datos. |

El filtro de flag selecciona conversaciones; la hoja Flags contiene solo sus flags detectados y vigentes, incluidos los positivos y los levantados por revisión humana. Los no detectados, pendientes, errores, resultados sin consenso, refutados e históricos no vigentes no generan filas. Una conversación sin flags vigentes permanece en Conversaciones y en el resumen, sin filas en Flags. No se consulta una fuente adicional de clientes ni se calculan clusters. Tampoco se ejecutan evaluaciones, OneLake ni el API de horarios al exportar.

## Interpretación

- El asesor es el asignado en Atom; no se atribuye automáticamente cada hallazgo al autor de un mensaje si participaron varias personas.
- El ID externo Atom identifica la conversación, no un cliente único.
- Sin evaluación, los contadores de la conversación quedan vacíos. Tener una evaluación guardada no garantiza que ambos modelos hayan terminado: hay una columna específica de cobertura.
- La hoja Flags distingue detecciones automáticas y flags levantados por revisión humana. El valor automático guardado puede diferir del resultado efectivo tras una revisión humana. Los contadores de cobertura, pendientes y refutaciones permanecen en las hojas de resumen y conversaciones como contexto, sin añadirlos al listado de flags detectados.
- El porcentaje de incidencias usa conversaciones con evaluación como denominador y queda vacío si no hay evaluaciones.
- Textos superiores a la capacidad de una celda se abrevian con una indicación explícita; el enlace conserva acceso al detalle en Pulso. Los identificadores se escriben como texto para conservar ceros iniciales y precisión.
- Las selecciones guardadas conservan su pertenencia, fecha y evaluación original. Los enlaces incluyen la selección o la vista de modelo cuando corresponde.

## Operación y permisos

La preparación corre en segundo plano con avance y cancelación. El detalle se lee en lotes de 200 conversaciones y se escribe progresivamente. Si una conversación cambia respecto de la selección inicial, el archivo falla de forma explícita y se solicita actualizar/exportar de nuevo, evitando entregar una mezcla silenciosa.

Se reutilizan los permisos actuales del listado. Consultar una vista de modelo sigue requiriendo administrador. Cada exportación pertenece al usuario que la solicitó: otro usuario no puede consultar, cancelar ni descargarla. La exposición de evaluaciones para revisión ciega se registra antes de entregar el archivo; si ese registro falla, la descarga se bloquea.

Los archivos se guardan con permisos privados en `api/.data/conversation-exports`, fuera del contenido web público, y se entregan únicamente mediante el endpoint autenticado. Caducan a los 30 minutos de solicitarse. Reiniciar el API invalida los trabajos pendientes; se debe solicitar otra descarga.

Límites: una generación a la vez por proceso; hasta tres trabajos activos en cola, uno activo por usuario; hasta 30 trabajos retenidos; 15 minutos de generación y 200 MiB por archivo. Superar un límite requiere reducir período o país; nunca se publica un archivo recortado silenciosamente. Las hojas de detalle se dividen al alcanzar el límite de filas de Excel. La cola corresponde al despliegue actual de un proceso API; múltiples réplicas requerirían almacenamiento y coordinación compartidos.

## Validación

Pruebas automatizadas cubren paridad de filtros, todas las páginas, búsqueda de texto, selecciones guardadas, lotes, límites de hojas, identificadores, fechas, estados de flags, permisos, auditoría, cancelación, caducidad y entrega desde la carpeta privada `.data`. Las pruebas del frontend cubren el botón real, filtros enviados, descarga, repetición, cancelación, cero resultados y respuestas inválidas o sesión expirada.

Prueba local en navegador con supervisor y datos sintéticos: 216 conversaciones preparadas desde Histórico, con confirmación de descarga en la pantalla. No se utilizaron datos de producción para esta prueba.
