# QA: inicio de sesión y estabilidad de Resumen

Fecha: 3 de diciembre de 2026. Base: `a096bb041b91fd89ffa3353111a8bcf6ae5b4d7c`.

## Resultado y alcance

El acceso con credenciales abre Resumen y limpia la ruta, filtros y fragmento del acceso anterior. Restaurar una sesión existente conserva el enlace solicitado. Se reserva el espacio de la barra de desplazamiento para evitar saltos horizontales. El mapa mensual mantiene filas de al menos 14 px y permite desplazarlas cuando no caben.

Revisión limitada al inicio de sesión y Resumen. Las pruebas de navegador usan 403 conversaciones sintéticas, seis países y respuestas HTTP interceptadas. No modifican datos ni trabajos de evaluación en producción.

## Hallazgos

| Prioridad | Hallazgo y evidencia | Corrección |
| --- | --- | --- |
| Alta | La grabación muestra un desplazamiento horizontal de aproximadamente 11–12 px del contenido centrado. En Chrome con barras visibles, un elemento flotante que excede la altura del documento reproduce un cambio de posición de 37 a 26 px. | `scrollbar-gutter: stable` en el documento. Con la corrección, la posición permanece en 26 px al agregar y retirar el desbordamiento. Los tooltips normales también se comprobaron sin desplazamiento del mapa. |
| Media | Al completar el formulario desde `/pulsoAtom/historico`, la aplicación conservaba esa ruta. | Navegación a `/` relativa al basename, reemplazando la entrada de historial, únicamente después de un acceso exitoso. |
| Media | A 390×844, con muchos asistentes y período de 30 días, las filas podían reducirse a 2 px. El botón de la fila siguiente interceptaba el puntero y las etiquetas se superponían. | Altura mínima de 14 px, desplazamiento interno y espacio estable para su barra. Se conserva la altura mayor configurada para texto ampliado. |

El desbordamiento controlado reproduce el mecanismo del salto observado; no se dispone de la sesión original del navegador de la grabación para confirmar el elemento exacto que generaba cada aparición de la barra.

## Verificación

- [x] Acceso exitoso desde Histórico: abre Resumen, elimina filtros antiguos y fragmento, y reemplaza la entrada del historial.
- [x] Acceso rechazado: conserva formulario y ruta, sin cargar el portal.
- [x] Sesión restaurada: conserva enlace de conversación y parámetros.
- [x] 18 escenarios de navegador: 1874×862, 1366×768 y 390×844; escala de texto 1 y 1.5; períodos de ayer, 3 y 30 días.
- [x] Posición y ancho de contenido, controles e indicadores estables ante desbordamiento temporal, hover y cambios de excepciones.
- [x] Selector de países operativo en los seis pares de resolución y escala.
- [x] En móvil, el mapa mensual permite llegar a la última conversación y abrir y cerrar el detalle de un grupo.
- [x] Sin desbordamiento horizontal del documento ni errores JavaScript en los 18 escenarios.
- [x] 37 pruebas dirigidas de autenticación, apariencia y Resumen aprobadas.
- [x] Compilación de producción completada; permanece el aviso existente de tamaño de algunos bundles.

La suite completa termina con **189 de 190 pruebas aprobadas**. El único fallo es `the workflow exposes deployment only, without recovery or model operations`, en `web/test/recovery-workflow.test.js`: espera que `workflow_dispatch` no tenga inputs, pero el workflow de la versión base ya incluye parámetros de automatización. Tanto el test como el workflow coinciden byte por byte con la base y no se modifican aquí.

## Pendiente independiente

Revisar la expectativa de `web/test/recovery-workflow.test.js` contra el contrato vigente del workflow y actualizar su cobertura conservando las comprobaciones de revisión, concurrencia y restricciones de despliegue. Esto requiere una revisión separada del flujo de automatización; no es un fallo de navegación o de Resumen.

La validación es local en Chrome. Falta la comprobación en producción después de publicar el cambio, y no se realizó una auditoría completa de backend, seguridad ni otros módulos.
