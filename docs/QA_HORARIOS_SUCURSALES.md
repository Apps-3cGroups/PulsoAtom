# Checklist QA

Revisión del 8 de diciembre de 2026. Alcance: API de lectura, procesamiento automático, indicador existente de información incorrecta y evidencia dentro de la conversación. Datos de conversaciones sintéticos; lectura real del catálogo por los ocho países, sin modificaciones del origen.

### 1. Flujo completo

- Estado: cumple
  Criticidad: critica
  Hallazgo: el par operativo local encola la verificación; el trabajador persiste la comparación y el detalle muestra su evidencia. No necesita otra pantalla de negocio.
  Evidencia: `business-hours.test.js`, `price-review.js`; navegador local, conversación sintética «diferencia».
  Comportamiento esperado: una diferencia comprobada aparece en «Dio información incorrecta» y remite al mensaje del asistente.
  Recomendacion: conservar las pruebas de flujo y de fuentes obsoletas.

### 2. Botones y acciones

- Estado: cumple
  Criticidad: critica
  Hallazgo: se corrigió la falta de una entrada directa al checklist para resultados sin marca. El botón Checklist permite consultar horarios coincidentes y pendientes.
  Evidencia: `Conversation.jsx`; pruebas de interacción para diferencia, coincidencia y pendiente; navegador local con coincidencia sin marcas publicadas.
  Comportamiento esperado: el resultado comprobado también es accesible cuando no existe incumplimiento.
  Recomendacion: mantener el acceso al checklist independiente del contador de marcas.

### 3. Links y navegación

- Estado: cumple
  Criticidad: media
  Hallazgo: «Ver mensaje del horario» cierra el detalle, resalta y desplaza al mensaje original. Volver al checklist y cerrar funcionan con los controles existentes.
  Evidencia: navegador local, mensaje `diferencia-2`; `conversation-flags-interaction.test.js` verifica los tres estados.
  Comportamiento esperado: conservar la relación entre evidencia y transcripción, sin consulta remota adicional.
  Recomendacion: conservar el identificador y cita original al persistir resultados.

### 4. Catálogo y mantenimiento

- Estado: cumple
  Criticidad: critica
  Hallazgo: agregar, editar, activar/inactivar, versiones y listado conviven en la pantalla de catálogo. Se comprobó inactivar, confirmar, ver «Inactiva», activar, confirmar y ver «Habilitada» en la demostración local.
  Evidencia: navegador local `/pulsoAtom/catalogo`, versión inicial 3; `portal.test.js`, `business-hours.test.js` y `catalog-presentation.js`.
  Comportamiento esperado: el contrato de fase 2/Flag/IA + código se conserva; migración única y versiones históricas intactas; una desactivación administrativa no se revierte al reiniciar.
  Recomendacion: mantener la migración versionada y validar futuros cambios de contrato.

### 5. Formularios

- Estado: cumple
  Criticidad: media
  Hallazgo: no se incorpora otro formulario. Los filtros de la API rechazan país, código y parámetros inválidos, incluidos nombres arbitrarios de campos SQL.
  Evidencia: pruebas de API autenticada en `business-hours.test.js`; formularios existentes cubiertos por `portal.test.js`.
  Comportamiento esperado: mensajes 422 claros y ninguna consulta de origen para filtros inválidos.
  Recomendacion: mantener el esquema estricto.

### 6. Copy y nomenclatura

- Estado: cumple
  Criticidad: media
  Hallazgo: la fuente SQL se distingue de OneLake. La interfaz muestra horario general actual, dato original, coincidencia, diferencia y motivo del pendiente.
  Evidencia: `BusinessHoursVerificationEvidence.jsx`, `OneLakeConsultations.jsx`, captura observada en Chrome local.
  Comportamiento esperado: no confundir una consulta completada con un incumplimiento confirmado ni un pendiente con cumplimiento.
  Recomendacion: conservar las advertencias de alcance del horario general.

### 7. Carga, espera y feedback

- Estado: cumple
  Criticidad: critica
  Hallazgo: errores del origen quedan pendientes y cada intento se conserva. Se reutilizan el estado de carga de la conversación y el feedback de guardado del catálogo; la apertura no depende de la base de horarios.
  Evidencia: `business-hours.test.js`, `onelake-flag-queries.test.js`, `conversation-flags-interaction.test.js`.
  Comportamiento esperado: reintentos acotados; una consulta fallida no levanta el flag.
  Recomendacion: revisar incidencias mediante las referencias del historial del flag.

### 8. Revisión visual

- Estado: cumple
  Criticidad: menor
  Hallazgo: el detalle conserva Drawer, Alert, Tag, Descriptions, citas y enlaces del portal. La comparación se observó legible en Chrome, sin solapamientos en la ventana revisada.
  Evidencia: navegador local con diferencia y coincidencia; compilación de producción.
  Comportamiento esperado: jerarquía y estilos consistentes con precios y faltantes.
  Recomendacion: revisión visual adicional en otros tamaños si cambia la plantilla; no se recibió un mockup nuevo.

### 9. Tablas y listados

- Estado: cumple
  Criticidad: media
  Hallazgo: consulta limitada a 200 registros por país, tabla de catálogo coherente tras cambiar estado y evidencia de consultas expandible.
  Evidencia: `BranchHoursService`, pruebas de truncamiento y navegador del catálogo.
  Comportamiento esperado: una respuesta truncada queda pendiente y no confirma diferencias.
  Recomendacion: no elevar el límite sin revisar tamaño de respuesta y rendimiento.

### 10. Modales

- Estado: cumple
  Criticidad: media
  Hallazgo: los diálogos de activar/inactivar muestran nombre, impacto en futuras evaluaciones y botones de confirmación/cancelación. El Drawer de evidencia conserva salida al checklist y cierre.
  Evidencia: interacción real en la demostración y suite del portal.
  Comportamiento esperado: ninguna acción ambigua ni usuario atrapado en el detalle.
  Recomendacion: mantener estos patrones.

### 11. Consistencia funcional

- Estado: cumple
  Criticidad: critica
  Hallazgo: precios y horarios se agregan sin ocultar diferencias comprobadas ni convertir resultados pendientes en ceros. No se mezclan país, documento, conversación, trabajo ni versiones de evaluación.
  Evidencia: pruebas de manipulación de evidencia, mezcla de países, versión obsoleta y matriz de precio/horario en `business-hours.test.js`.
  Comportamiento esperado: resultado sustentado por una referencia actual y una afirmación literal inequívoca.
  Recomendacion: conservar las validaciones al hidratar el detalle.

### 12. Robustez

- Estado: cumple
  Criticidad: critica
  Hallazgo: origen solo de lectura, proyección permitida sin credenciales/personas, SQL parametrizado, límites de tiempo y pool acotado. La navegación usa resultados compactos guardados.
  Evidencia: prueba SQL y servicio real; 469 registros activos consultados, 257 comparables con reglas conservadoras, sin truncamiento.
  Comportamiento esperado: no exponer datos ajenos al horario ni bloquear la apertura de una conversación.
  Recomendacion: mantener consultas completas en el historial por conversación y resultados compactos para resúmenes.

### 13. Permisos y estándares adicionales

- Estado: cumple
  Criticidad: critica
  Hallazgo: la API exige sesión de Pulso; administradores y supervisores pueden leer. No existe endpoint de escritura de horarios. La migración conserva una desactivación previa del indicador.
  Evidencia: pruebas 401/422/200/404 y pruebas del catálogo.
  Comportamiento esperado: conservar las autorizaciones existentes sin conceder acceso nuevo al origen.
  Recomendacion: seguir usando credenciales exclusivamente del servidor.

## Resumen ejecutivo

879 pruebas de API y 205 del portal aprobadas; compilación correcta. Se verificaron los datos reales de los ocho países y el flujo visual local. El warning de tamaño del bundle principal permanece en el build y es anterior a este cambio.

## Hallazgos criticos

No quedan hallazgos críticos confirmados en el cambio. Se corrigió la navegación hacia resultados sin marca. Los datos ambiguos no se consideran una falla del asistente.

## Riesgos funcionales

La fuente carece de días de semana, vigencias y feriados. Costa Rica no tiene horarios comparables con la política inicial. Parte de Honduras usa cierres ambiguos. No se infiere PM ni se fabrica un horario de 24 horas. La extracción conservadora puede dejar mensajes pendientes; la revisión humana sigue disponible. Nuevos trabajos incorporan la política, sin recalificar masivamente el histórico.

## Desviaciones visuales

Ninguna confirmada en la ventana de Chrome revisada. No se introducen una pantalla CRUD de horarios ni formularios adicionales; se reutiliza el detalle del indicador y el catálogo existente.

## Recomendaciones prioritarias antes de liberar a produccion

Ejecutar la comprobación de lectura de horarios desde el servidor durante el despliegue y verificar salud de API/web. Para ampliar cobertura después de liberar, normalizar los campos AM/PM en el origen y publicar horarios por día y excepciones. No habilitar conclusiones sobre esos casos ambiguos mientras falte la referencia.
