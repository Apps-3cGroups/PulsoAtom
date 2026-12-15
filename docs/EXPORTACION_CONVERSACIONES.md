# Exportación de conversaciones a Excel

Desde Histórico de conversaciones y Búsqueda, **Exportar a Excel** prepara un `.xlsx` con todas las conversaciones que coinciden con los filtros actuales, en el orden del listado. La página y el tamaño de página no limitan el archivo. Cambiar filtros mientras se prepara no cambia la selección de esa descarga.

## Contenido: una sola hoja plana

El libro contiene únicamente **Conversaciones**. Cada fila representa una combinación de conversación y flag detectado vigente; los datos de la conversación se repiten completos en cada una de sus filas. Una conversación con tres flags ocupa tres filas. Una conversación sin flags vigentes conserva una sola fila con todos los campos del flag vacíos, incluso si aún no se ha evaluado.

La primera fila contiene encabezados únicos, con filtros y fila congelada. Todas las siguientes son datos: no hay subtotales, filas de explicación, celdas combinadas ni hojas adicionales.

| Datos de conversación repetidos por fila | Datos propios del flag |
| --- | --- |
| ID, ID externo Atom, país, asesor asignado, cliente y canal | Código, nombre, familia, versión, tipo, clasificación y método |
| Fecha usada por el filtro, zona horaria, inicio y actividad locales y UTC | Estado efectivo, valor automático guardado, origen y motivo |
| Estado de conversación/evaluación, cobertura de modelos y fuente modificada | Evidencia, mensajes relacionados, revisión humana y autor |
| Evaluación, enlace a Pulso y fecha de exportación UTC | Integración, resultado y referencias de verificaciones guardadas |

El filtro de flag selecciona conversaciones; el archivo contiene todos sus flags detectados y vigentes, incluidos los positivos y los levantados por revisión humana. Los no detectados, pendientes, errores, resultados sin consenso, refutados e históricos no vigentes no se listan como flags. No se consulta una fuente adicional de clientes ni se calculan clusters. Tampoco se ejecutan evaluaciones, OneLake ni el API de horarios al exportar.

## Cruces y tablas dinámicas

- Para contar flags, cuenta los valores no vacíos de **Código flag**. Puedes agrupar por país, asesor, fecha, clasificación o nombre del flag.
- Para contar conversaciones, usa el **recuento distinto de ID conversación** dentro del grupo analizado. Contar todas las filas duplicaría las conversaciones con varios flags.
- Para cruzar datos, elige la clave apropiada (por ejemplo, ID conversación o código país + ID asesor asignado). Una relación de uno a varios puede multiplicar filas al combinarla con otra tabla.
- No se repiten totales por conversación ni porcentajes precalculados, para evitar sumarlos varias veces al pivotear.

## Interpretación

- El asesor es el asignado en Atom; no se atribuye automáticamente cada hallazgo al autor de un mensaje si participaron varias personas.
- El ID externo Atom identifica la conversación, no un cliente único.
- La columna Estado de evaluación permite distinguir una conversación sin hallazgos de otra aún pendiente. Tener una evaluación guardada no garantiza que ambos modelos hayan terminado: hay una columna específica de cobertura.
- El valor automático guardado puede ser cero aunque exista un flag vigente levantado por revisión humana; Estado del flag y Origen aclaran esta situación.
- Textos superiores a la capacidad de una celda se abrevian con una indicación explícita; el enlace conserva acceso al detalle en Pulso. Los identificadores se escriben como texto para conservar ceros iniciales y precisión.
- Las selecciones guardadas conservan su pertenencia, fecha y evaluación original. Los enlaces incluyen la selección o la vista de modelo cuando corresponde.

## Operación y permisos

La preparación corre en segundo plano con avance y cancelación. El detalle se lee en lotes de 200 conversaciones y se escribe progresivamente. Si una conversación cambia respecto de la selección inicial, el archivo falla de forma explícita y se solicita actualizar/exportar de nuevo, evitando entregar una mezcla silenciosa.

Se reutilizan los permisos actuales del listado. Consultar una vista de modelo sigue requiriendo administrador. Cada exportación pertenece al usuario que la solicitó: otro usuario no puede consultar, cancelar ni descargarla. La exposición de evaluaciones para revisión ciega se registra antes de entregar el archivo; si ese registro falla, la descarga se bloquea.

Los archivos se guardan con permisos privados en `api/.data/conversation-exports`, fuera del contenido web público, y se entregan únicamente mediante el endpoint autenticado. Caducan a los 30 minutos de solicitarse. Reiniciar el API invalida los trabajos pendientes; se debe solicitar otra descarga.

Límites: una generación a la vez por proceso; hasta tres trabajos activos en cola, uno activo por usuario; hasta 30 trabajos retenidos; 15 minutos de generación y 200 MiB por archivo. El máximo es de 1,048,575 filas de datos más la cabecera. Si se supera, se devuelve `EXPORT_ROW_LIMIT` y se pide reducir período o país; no se divide en otras hojas ni se entrega un archivo truncado. La cola corresponde al despliegue actual de un proceso API; múltiples réplicas requerirían almacenamiento y coordinación compartidos.

## Validación

Pruebas automatizadas cubren una única hoja, paridad de filtros y conversaciones, filas por flag, conversaciones sin flags, campos repetidos para cruces, conteos comparables con el portal, encabezados únicos, todas las páginas, búsqueda de texto, selecciones guardadas, lotes, límite de filas, identificadores, fechas, estados de flags, permisos, auditoría, cancelación, caducidad y entrega desde la carpeta privada `.data`. Las pruebas del frontend cubren el botón real, filtros enviados, descarga, repetición, cancelación, cero resultados y respuestas inválidas o sesión expirada. Se utilizan datos sintéticos.
