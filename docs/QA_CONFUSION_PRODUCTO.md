# QA — Confusión de producto

14 de diciembre de 2026. Alcance: extracción de ambos modelos, cola y consulta OneLake, evidencia en la conversación, integración del catálogo y reparación del disparo de verificaciones externas. Skill aplicada: `catalog-ui-qa-checklist`.

Validación final: 921/921 pruebas API, 217/217 pruebas web y compilación Vite correcta. Pruebas automatizadas con datos sintéticos; Gateway simulado. Lecturas de producción limitadas al catálogo y los perfiles de ejecución. No se modificó producción. No se realizó inspección visual manual en navegador ni consulta real con el adaptador nuevo. Los estados siguientes distinguen esas limitaciones.

## Checklist QA

### 1. Flujo completo

- Estado: cumple. Criticidad: critica.
  Hallazgo: el trabajador acotado real conserva las capacidades de todas las integraciones; solo encola tras completar los dos modelos. La nueva evidencia llega al resultado operativo.
  Evidencia: `api/test/local-model-runtime.test.js`, `api/test/product-confusion.test.js`.
  Comportamiento esperado: evaluación completa → cola → consulta → evidencia local.
  Recomendación: mantener esta prueba al modificar el alcance de lectura del trabajador.

- Estado: revisar. Criticidad: critica.
  Hallazgo: falta ejecutar el flujo con Gateway, OneLake y mensajes reales después de desplegar.
  Evidencia: adaptador probado con respuestas simuladas; no hay credenciales locales del Gateway.
  Comportamiento esperado: consultas reales válidas y resultados trazables dentro de la conversación.
  Recomendación: piloto acotado con caso diferente, alternativa y ambigüedad antes de aceptación funcional.

### 2. Botones y acciones

- Estado: cumple. Criticidad: critica.
  Hallazgo: abrir revisión y abrir el detalle del checklist muestran evidencia; cada botón vuelve al mensaje solicitado o respondido.
  Evidencia: tres casos de producto en `web/test/conversation-flags-interaction.test.js`, incluyendo pendiente y resultado negativo.
  Comportamiento esperado: la acción visible llega al mensaje correcto sin consultar nuevamente OneLake.
  Recomendación: conservar el enlace por ID de mensaje y el estado seleccionado.

### 3. Links y navegación

- Estado: cumple. Criticidad: media.
  Hallazgo: se conserva la ruta de conversación, subruta del portal y retorno desde el detalle.
  Evidencia: pruebas de conversación y rutas del servidor incluidas en la suite web.
  Comportamiento esperado: acceder a evidencia dentro del flujo habitual.
  Recomendación: no crear una pantalla externa para consultar estos resultados.

### 4. Catálogos y mantenimientos

- Estado: cumple. Criticidad: critica.
  Hallazgo: listado, agregar, editar y activar/inactivar conviven en `Catalog.jsx`. Se habilita el indicador existente con versión y auditoría; una inactivación posterior no se revierte al reiniciar.
  Evidencia: pruebas de rutas de catálogo en `api/test/portal.test.js`, migración nueva y `web/test/product-confusion-evidence.test.js`.
  Comportamiento esperado: contrato fase 2, Flag, IA + código; conservación de historial y permisos.
  Recomendación: conservar las validaciones compartidas; no cambiar el método del indicador integrado.

- Estado: revisar. Criticidad: media.
  Hallazgo: no se repitió manualmente el ciclo de edición/activación del nuevo registro en el portal desplegado.
  Evidencia: pruebas de contrato y endpoints; sin inspección manual de esta rama.
  Comportamiento esperado: estado persistido coherente con la fila y sus acciones.
  Recomendación: incluir guardar, recargar, inactivar y reactivar en el piloto.

### 5. Formularios

- Estado: cumple. Criticidad: media.
  Hallazgo: cambiar fase/tipo/método incompatible impide la activación; no se incorporan campos nuevos al formulario.
  Evidencia: `catalogAvailability.js`, `catalog-presentation.js` y pruebas de catálogo existentes/nuevas.
  Comportamiento esperado: definición editable dentro del contrato implementado.
  Recomendación: mantener la comprobación del servidor además del control visual.

### 6. Ortografía, redacción y tildes

- Estado: cumple. Criticidad: menor.
  Hallazgo: se distinguen producto solicitado/respondido, confusión confirmada, alternativa y pendiente. Los mensajes no afirman equivalencia terapéutica ni inventario.
  Evidencia: render de `ProductConfusionEvidence.jsx` y motivos en `product-confusion-policy.js`.
  Comportamiento esperado: explicar claramente qué prueba la comparación.
  Recomendación: conservar la referencia a catálogo actual.

### 7. Estados de carga, espera y feedback

- Estado: cumple. Criticidad: media.
  Hallazgo: pendientes y fallos conservan el motivo; cada intento permanece en el historial. La apertura del detalle usa datos ya guardados.
  Evidencia: prueba de fallo/reintento e historial; interfaz sin solicitudes de integración al abrir.
  Comportamiento esperado: un fallo técnico no debe convertirse en ausencia de confusión.
  Recomendación: monitorear las tres tentativas y atender pendientes agotados.

### 8. Revisión visual y alineación con diseño

- Estado: revisar. Criticidad: menor.
  Hallazgo: se reutilizan Alert, Tag, Descriptions y estilos de sustitutos; no se capturó una prueba visual manual de escritorio/móvil.
  Evidencia: JSX, render estático e interacción DOM; no hay mockup específico.
  Comportamiento esperado: texto, códigos largos y múltiples casos legibles sin desbordamiento.
  Recomendación: verificar visualmente escritorio y móvil en el piloto.

### 9. Tablas o listados

- Estado: cumple. Criticidad: media.
  Hallazgo: el indicador pendiente sigue visible en el checklist; resultados confirmados invalidan la caché del resumen.
  Evidencia: prueba de navegación/caché y tres estados del checklist.
  Comportamiento esperado: no esconder el pendiente ni conservar un contador desactualizado.
  Recomendación: mantener el resultado externo dentro de la clave de caché.

### 10. Modales

- Estado: cumple. Criticidad: media.
  Hallazgo: el detalle abre y cierra al regresar a los mensajes; se conserva el drawer existente.
  Evidencia: `conversation-flags-interaction.test.js`.
  Comportamiento esperado: el usuario puede salir de la evidencia sin perder la conversación.
  Recomendación: conservar las acciones existentes de revisión humana.

### 11. Consistencia funcional

- Estado: cumple. Criticidad: critica.
  Hallazgo: un voto binario de IA no publica el flag. La comparación exige productos/mensajes acordados, país, fuente, evaluación y versión vigentes; no cuenta como voto adicional de modelo.
  Evidencia: pruebas de extracción, procedencia y resultado operativo; suites de revisión humana y dashboard.
  Comportamiento esperado: no mezclar consultas de otra conversación, país o ejecución.
  Recomendación: mantener las comprobaciones al ampliar el alcance.

### 12. Robustez general

- Estado: cumple. Criticidad: critica.
  Hallazgo: productos múltiples/inactivos, códigos inconsistentes, respuestas truncadas, negaciones, listas, correcciones y fallos dejan la decisión pendiente. Cola transaccional, reservas renovables y cierre protegido.
  Evidencia: `product-confusion.test.js`, pruebas de consulta, almacenamiento y trabajador.
  Comportamiento esperado: evitar falsos positivos y resultados guardados por un trabajador obsoleto.
  Recomendación: ampliar normalización solamente con casos reales validados.

### 13. Estándares adicionales

- Estado: cumple. Criticidad: media.
  Hallazgo: sin permisos nuevos, credenciales en respuestas ni SQL expuesto en el flag. Contratos de modelos versionados, migración aditiva, pruebas y compilación web correctas.
  Evidencia: registro de consultas por lista permitida de campos; pruebas API de autorización existentes y versiones de esquema.
  Comportamiento esperado: trazabilidad operativa sin exponer secretos.
  Recomendación: ejecutar migración 013 antes del reinicio de la API, como hace el despliegue existente.

## Resumen ejecutivo

Implementación y reparación del encolado verificadas automáticamente. Las pruebas no sustituyen la aceptación de negocio con OneLake real. No se certifica despliegue.

## Hallazgos criticos

Se corrigió la omisión de capacidades de precios y sustitutos en el trabajador acotado. No quedan fallos críticos confirmados en las pruebas ejecutadas. Permanece pendiente la validación integral real de la nueva consulta.

## Riesgos funcionales

Catálogo actual, no histórico; extracción conservadora puede abstenerse ante variantes de nombres o desacuerdo. SystemOne nativo no extrae productos. Los trabajos históricos no adquieren automáticamente el contrato nuevo ni se reencolan por este despliegue. Las tareas abiertas con contratos anteriores deben terminarse antes del reinicio o tratarse como ejecuciones anteriores, sin mezclar modelos.

## Desviaciones visuales

Ninguna desviación confirmada por las pruebas DOM; la revisión visual de navegador y móvil queda pendiente. La compilación conserva la advertencia de tamaño de chunks del portal.

## Recomendaciones prioritarias antes de liberar a produccion

Aplicar SQL 013 y la versión de código juntas; comprobar acceso y forma real de datos OneLake; ejecutar y revisar un piloto acotado; comprobar el ciclo de catálogo y visualización; posteriormente recuperar verificaciones omitidas con un alcance explícito. Ver `CONFUSION_PRODUCTO_ONELAKE.md` para criterios y otros pendientes del catálogo.
