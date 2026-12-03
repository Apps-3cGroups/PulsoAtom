# QA de indicadores FAP — 3 de diciembre de 2026

Alcance: dos indicadores de omisión de registro, catálogo, lectura operacional en Resumen y detalle, conservación de evaluaciones y compatibilidad de lotes. No se auditó todo el portal ni se desplegó esta versión en producción.

Evidencia: 780/780 pruebas API; 190/191 pruebas web; compilación web correcta. El fallo web existente corresponde a `web/test/recovery-workflow.test.js`: espera `workflow_dispatch` sin los parámetros que ya contiene el workflow de la rama base. Ambos archivos permanecen sin cambios. La compilación mantiene el aviso existente de tamaño de bundle.

Navegador: Chrome local a 1440×1000 y 390×844, API demo aislada, sin llamadas a modelos ni escrituras de producción. Catálogo con solicitudes HTTP reales; detalle FAP con una respuesta sintética generada por `api/test/fixtures/fap-state.js`. Se verificó la proyección de Resumen mediante un SELECT sintético en MySQL, sin leer ni escribir tablas.

## Checklist QA

### 1. Flujo completo

- Estado: cumple
  Criticidad: critica
  Hallazgo: los dos indicadores pueden activarse, inactivarse y reactivarse; persisten al recargar y su estado externo aparece en detalle y filtros.
  Evidencia: `api/test/catalog-fap-api.test.js`, `api/test/fap-checklist.test.js` y recorrido de navegador demo.
  Comportamiento esperado: completar el flujo y conservar la evidencia original.
  Recomendacion: repetir una comprobación acotada con un caso real de Honduras tras publicar.

### 2. Botones y acciones

- Estado: cumple
  Criticidad: critica
  Hallazgo: las acciones cambian según el estado; el detalle FAP no ofrece «Refutar flag» de IA.
  Evidencia: recorrido de activación/inactivación y `web/src/services/reviewPolicy.js`.
  Comportamiento esperado: administrar catálogo y revisar FAP por su flujo externo.
  Recomendacion: conservar la validación del backend `FAP_VERIFICATION_REQUIRED` aunque cambie la interfaz.

### 3. Links y navegación

- Estado: cumple
  Criticidad: media
  Hallazgo: las rutas locales bajo `/pulsoAtom` abren catálogo y conversación; el detalle mantiene regreso al checklist y mensajes vinculados.
  Evidencia: navegador y `web/src/components/ConversationChecklist.jsx`.
  Comportamiento esperado: mantener contexto y rutas existentes.
  Recomendacion: verificar el mismo recorrido bajo la subruta publicada.

### 4. Catálogos y mantenimientos

- Estado: cumple
  Criticidad: critica
  Hallazgo: agregar, editar, activar/inactivar y listado conviven en Catálogo. El navegador comprueba creación inactiva, guardado de edición, restauración y cambios de estado.
  Evidencia: `web/src/pages/Catalog.jsx`, prueba HTTP de persistencia/versionado y recorrido demo.
  Comportamiento esperado: tabla, estados y acciones coherentes después de guardar y recargar.
  Recomendacion: activar solamente las dos definiciones implementadas después de publicar la API.

### 5. Formularios

- Estado: cumple
  Criticidad: critica
  Hallazgo: FAP solo admite fase 2, tipo Flag y método IA + código; las ediciones incompatibles no permiten activación. Versiones obsoletas devuelven 409 sin aplicar parcialmente un lote.
  Evidencia: `api/test/fap-checklist.test.js`, `api/test/catalog-fap-api.test.js` y `web/test/catalog-availability.test.js`.
  Comportamiento esperado: validación consistente en formulario y API, con auditoría y conservación del histórico.
  Recomendacion: mantener la comprobación del contrato al agregar nuevas integraciones.

### 6. Ortografía, redacción y tildes

- Estado: cumple
  Criticidad: menor
  Hallazgo: los estados diferencian pendiente, registro verificado, omisión confirmada y ausencia del faltante; indican alcance Honduras y requisitos de BI.
  Evidencia: capturas de catálogo y detalle; `api/src/fap-indicators.js` y `web/src/components/ConversationChecklist.jsx`.
  Comportamiento esperado: no presentar una búsqueda vacía como una omisión comprobada.
  Recomendacion: mantener la nomenclatura FA Procesos/FAP y la explicación de evidencia pendiente.

### 7. Estados de carga, espera y feedback

- Estado: cumple
  Criticidad: media
  Hallazgo: las acciones conservan confirmación, estado ocupado y mensajes del catálogo; la tabla refleja la respuesta del servidor. Los pendientes FAP son visibles por defecto en el checklist habilitado.
  Evidencia: recorrido demo y `Catalog.jsx`/`ConversationChecklist.jsx`.
  Comportamiento esperado: evitar doble envío y comunicar resultados o falta de información.
  Recomendacion: conservar los controles actuales de carga y error.

### 8. Revisión visual y alineación con diseño

- Estado: cumple
  Criticidad: media
  Hallazgo: capturas revisadas en escritorio y móvil, sin desbordamiento horizontal exterior; paneles y evidencia legibles dentro del patrón de Ant Design del portal.
  Evidencia: capturas de catálogo, editor y detalle a 1440 y 390 píxeles.
  Comportamiento esperado: acceso a controles y lectura de referencias en ambos tamaños.
  Recomendacion: validación visual parcial contra consistencia interna; no se proporcionó un mockup nuevo.

### 9. Tablas o listados

- Estado: cumple
  Criticidad: critica
  Hallazgo: búsqueda por código devuelve ambas filas y conserva acciones/estado tras recarga. Resumen incorpora la verificación sin contarlo como acuerdo de modelos.
  Evidencia: `catalog-fap-api.test.js`, recorrido demo y regresión de la consulta optimizada en `fap-checklist.test.js`.
  Comportamiento esperado: misma decisión en listado, filtro y detalle.
  Recomendacion: vigilar tiempos de respuesta con el volumen real después del despliegue.

### 10. Modales

- Estado: cumple
  Criticidad: media
  Hallazgo: las confirmaciones ejecutan la acción correspondiente; editor y panel de evidencia abren y cierran sin bloquear el regreso al flujo.
  Evidencia: recorrido demo y capturas después de completar las transiciones.
  Comportamiento esperado: títulos, acciones y estados coherentes.
  Recomendacion: mantener confirmación de activación/inactivación y cierre bloqueado durante guardado.

### 11. Consistencia funcional

- Estado: cumple
  Criticidad: critica
  Hallazgo: ausencia de datos, ventana abierta, consulta fallida/truncada, otra versión del origen y vínculo desactualizado producen pendiente. Se conservan respuestas de ambos modelos, snapshots y comportamiento de lotes previos.
  Evidencia: `fap-checklist.test.js`, `local-dual-evaluation.test.js`, `model-dashboard.test.js`.
  Comportamiento esperado: no inventar omisiones ni ceros; cambios del catálogo aplican a lotes futuros.
  Recomendacion: verificar el registro FAP y la cobertura BI antes de confirmar manualmente una omisión.

### 12. Robustez general

- Estado: cumple
  Criticidad: critica
  Hallazgo: permisos, concurrencia, atomicidad, persistencia, caché y lectura optimizada están cubiertos. No hubo errores JavaScript en los recorridos comprobados.
  Evidencia: 780 pruebas API, 190 pruebas web aprobadas, compilación y recorrido de navegador; SELECT sintético MySQL.
  Comportamiento esperado: incorporación aislada de FAP sin alterar evaluaciones existentes.
  Recomendacion: conservar el test de Resumen para evitar que futuras optimizaciones eliminen evidencia necesaria.

- Estado: no cumple
  Criticidad: media
  Hallazgo: la suite web completa mantiene un fallo previo en la expectativa de configuración del workflow.
  Evidencia: `web/test/recovery-workflow.test.js:10`; test y workflow idénticos a la rama base.
  Comportamiento esperado: una expectativa alineada con los parámetros de despliegue autorizados.
  Recomendacion: resolver por separado la discrepancia entre el contrato de despliegue y su prueba; no modificar operaciones de producción desde esta integración.

### 13. Estándares adicionales

- Estado: cumple
  Criticidad: critica
  Hallazgo: el supervisor no puede activar/inactivar por API; el administrador dispone de historial y confirmación. El script de activación exige administrador activo y empieza en modo de consulta.
  Evidencia: `catalog-fap-api.test.js`, `activate-fap-indicators.test.js` y controles visuales existentes.
  Comportamiento esperado: permisos efectivos en servidor y trazabilidad de las modificaciones.
  Recomendacion: usar un administrador identificado para la activación real.

## Resumen ejecutivo

Integración implementada y verificada localmente. Quedan publicación, activación y comprobación con datos reales. No se cambió el catálogo productivo ni se reiniciaron evaluaciones.

## Hallazgos críticos

No hay hallazgos críticos confirmados pendientes dentro del alcance implementado. Se corrigió durante QA la pérdida de evidencia FAP en la lectura abreviada de Resumen. Deben comprobarse manualmente, tras publicar, el recorrido real de verificación, los vínculos y la cobertura de BI.

## Riesgos funcionales

La activación sobre una API anterior rompe la validación del catálogo. Publicar primero. Los casos sin vínculo, producto o cobertura quedarán pendientes por diseño. Fuera de Honduras no hay verificación implementada. Las comprobaciones locales no certifican disponibilidad ni cobertura de OneLake en producción.

## Desviaciones visuales

No se observaron nuevas desviaciones bloqueantes. La revisión se limita a los tamaños comprobados y al patrón existente del portal.

## Recomendaciones prioritarias antes de liberar a producción

1. Revisar el cambio y coordinar publicación con los lotes en ejecución.
2. Publicar API/web antes de activar ambas filas; conservar activas las dependencias de detección y producto.
3. Comprobar un caso real en Resumen y detalle, y su actualización al guardar la verificación.
4. Completar los vínculos con el listado FAP cuando esté disponible; confirmar cobertura de BI antes de registrar omisiones.
5. Atender por separado la prueba preexistente del workflow de despliegue.
