# QA de sustitutos OneLake

Fecha: 8 de diciembre de 2026. Alcance: cuatro indicadores, cola automática, evidencia en conversación y contratos de activación del catálogo. Revisión con la skill `catalog-ui-qa-checklist`.

Evidencia: 851/851 pruebas de API; 196/196 pruebas web; compilación Vite correcta. Las cuatro pruebas web que abren puertos requirieron ejecución fuera del sandbox; pasaron al permitir servidores locales. Caso visual sintético `substitution-case`, en demostración aislada, sin alterar conversaciones ni catálogo de producción. Consultas reales de catálogo y referencias en `SUSTITUTOS_ONELAKE.md`.

## Checklist QA

### 1. Flujo completo

- Estado: cumple. Criticidad: critica.
  Hallazgo: evaluación dual, encolado transaccional, consulta, lectura de evidencia y revisión humana conectados.
  Evidencia: `api/test/substitution-review.test.js`, caso local con los cuatro flags y apertura desde Resumen.
  Comportamiento esperado: resultados de fuente actual y evaluación completa.
  Recomendación: conservar las comprobaciones de procedencia al extender la regla.

### 2. Botones y acciones

- Estado: cumple. Criticidad: critica.
  Hallazgo: Ver revisión abre el detalle; Ver mensaje cierra el detalle y vuelve a la conversación. Guardar, cancelar y cambios de estado respondieron.
  Evidencia: ejecución manual en Chrome y mensaje «Variable actualizada en la demostración».
  Comportamiento esperado: acción y resultado coherentes.
  Recomendación: ninguna corrección del flujo probado.

### 3. Links y navegación

- Estado: cumple. Criticidad: media.
  Hallazgo: Resumen → Conversación → revisión → mensaje; Catálogo accesible en navegación compartida.
  Evidencia: rutas locales bajo `/pulsoAtom`, pruebas de rutas y proxy incluidas en suite web.
  Comportamiento esperado: conservar subruta y posibilidad de regreso.
  Recomendación: mantener los enlaces existentes.

### 4. Catálogos y mantenimientos

- Estado: cumple. Criticidad: critica.
  Hallazgo: Agregar variable, editar, activar/inactivar y tabla conviven en Catálogo; cuatro indicadores habilitados con contratos correctos. Inactivación persistió tras recargar y fue reactivada.
  Evidencia: DOM y ejecución de Catálogo, `catalogAvailability.js`, prueba de migración y contratos.
  Comportamiento esperado: acciones compatibles con estado y habilitación de integraciones implementadas.
  Recomendación: no cambiar Calculado/Cálculo de las omisiones a Flag/IA.

- Estado: revisar. Criticidad: menor.
  Hallazgo: no se repitió manualmente el alta de una variable ajena a los cuatro registros existentes.
  Evidencia: botón observado; formulario y rutas de alta no modificados por este cambio.
  Comportamiento esperado: alta mediante el flujo existente.
  Recomendación: cubrirlo en la siguiente auditoría general del catálogo; no es parte de esta activación por migración.

### 5. Formularios

- Estado: cumple. Criticidad: media.
  Hallazgo: edición muestra campos obligatorios y código permanente; una condición de prueba se guardó con versión 5 y persistió en el archivo de la demostración, activa y con tipo Calculado.
  Evidencia: formulario manual, toast y lectura del fixture local tras recargar.
  Comportamiento esperado: versionar sin alterar resultados previos.
  Recomendación: conservar separación entre definición actual y evaluación histórica.

### 6. Ortografía, redacción y tildes

- Estado: cumple. Criticidad: menor.
  Hallazgo: nombres mantienen el catálogo solicitado; evidencia distingue sustituto declarado, marca propia y falta de confirmación.
  Evidencia: captura del detalle; `SubstitutionVerificationEvidence.jsx` y `substitution-policy.js`.
  Comportamiento esperado: explicar el motivo sin equiparar relación con inventario.
  Recomendación: mantener la advertencia visible sobre existencias.

### 7. Estados de carga, espera y feedback

- Estado: cumple. Criticidad: media.
  Hallazgo: estado sin evaluar visible con motivo; mensajes de éxito al editar/activar/inactivar. Consulta externa fuera de la apertura del portal.
  Evidencia: pruebas de pendientes/fallos y trabajador; ejecución manual de catálogo.
  Comportamiento esperado: fallo técnico no se transforma en omisión o ausencia.
  Recomendación: conservar reintentos limitados y lectura local.

### 8. Revisión visual y alineación con diseño

- Estado: cumple. Criticidad: menor.
  Hallazgo: evidencia utiliza Alert, Descriptions, Tag y panel existentes; campos y citas legibles en escritorio, sin solapamientos observados.
  Evidencia: captura de Chrome del detalle abierto y referencia del catálogo aportada por el usuario.
  Comportamiento esperado: coherencia con el portal actual.
  Recomendación: ninguna corrección visual confirmada.

- Estado: revisar. Criticidad: menor.
  Hallazgo: no se ejecutó una matriz manual de móviles ni hay mockup independiente del nuevo detalle.
  Evidencia: revisión visual limitada a escritorio; descripción de una columna en componente.
  Comportamiento esperado: adaptación al ancho disponible.
  Recomendación: incluir móviles en la auditoría visual general.

### 9. Tablas o listados

- Estado: cumple. Criticidad: media.
  Hallazgo: familia, fase 2, clasificación y Flag/Calculado se muestran consistentemente; acción cambia de Inactivar a Activar cuando corresponde.
  Evidencia: fila de `sustituto_aplicable_no_ofrecido` recargada como Inactiva; posterior estado Habilitada.
  Comportamiento esperado: estado persistido reflejado en la tabla.
  Recomendación: conservar contrato de catálogo compartido entre API y web.

### 10. Modales

- Estado: cumple. Criticidad: media.
  Hallazgo: activar e inactivar presentan confirmación; edición permite cancelar; detalle de evidencia permite cerrar o regresar.
  Evidencia: ejecución de diálogos «Inactivar variable», «Activar variable» y «Editar variable».
  Comportamiento esperado: confirmación explícita y salida disponible.
  Recomendación: ninguna corrección confirmada.

### 11. Consistencia funcional

- Estado: cumple. Criticidad: critica.
  Hallazgo: marca propia se toma del destino; resultados no simulan votos adicionales; versiones viejas o fuente modificada no publican evidencia actual.
  Evidencia: pruebas de ocho países, marcas, fuente/evaluación obsoleta, refutación humana y caché.
  Comportamiento esperado: no mezclar países, evaluaciones ni definiciones.
  Recomendación: mantener validación exacta de procedencia.

### 12. Robustez general

- Estado: cumple. Criticidad: critica.
  Hallazgo: ambigüedad, respuesta truncada, destino inactivo, marca desconocida, ofertas negadas, multimedia y desacuerdo producen abstención explicada.
  Evidencia: 25 pruebas nuevas de API y tres web; consultas reales de variantes e inconsistencias.
  Comportamiento esperado: no inventar equivalencias ni omisiones.
  Recomendación: ampliar cobertura solo con evidencia verificable de nombres/códigos.

### 13. Estándares adicionales

- Estado: cumple. Criticidad: media.
  Hallazgo: acciones conservan componentes e iconos existentes; migración auditada y reversible desde catálogo; sin nuevos permisos ni rutas de administración.
  Evidencia: diff, `substitution-catalog-migration.js`, suites existentes de autorización y catálogo.
  Comportamiento esperado: conservar controles de acceso y trazabilidad.
  Recomendación: verificar migración y estado activo tras desplegar.

## Resumen ejecutivo

Validación funcional y visual de escritorio satisfactoria dentro del alcance. Todas las pruebas y compilación pasaron. La conversación sintética demuestra presentación y navegación; las consultas reales demuestran disponibilidad y semántica de la fuente, no un flag de cliente en producción.

## Hallazgos críticos

No hay hallazgos críticos confirmados pendientes en el cambio. La revisión manual de alta genérica y dispositivos móviles queda fuera de la ejecución realizada, expresamente marcada como revisar.

## Riesgos funcionales

La fuente contiene 36 registros activos con código cero y declaración de sustitución afirmativa; se abstiene en esos casos. Ofertas abreviadas, múltiples productos, conversaciones abiertas y multimedia reducen cobertura. El catálogo es actual y no acredita existencias de sucursal. Lotes previos conservan su catálogo congelado.

## Desviaciones visuales

No se observaron desviaciones bloqueantes en escritorio. Validación de móviles y comparación contra un mockup independiente del detalle pendientes de una auditoría visual general.

## Recomendaciones prioritarias antes de liberar a producción

Comprobar ejecución de migración 011, política 1, cuatro registros activos, salud del portal y conservación de la configuración de automatización tras el despliegue. No iniciar un reproceso histórico implícito. Corregir inconsistencias en la fuente antes de relajar criterios de abstención.
