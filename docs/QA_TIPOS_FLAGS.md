# QA del catálogo de tipos de flags

Fecha: 10 de diciembre de 2026. Alcance: crear clasificaciones adicionales a Crítico, Menor y Positivo; administrar nombre, ícono, color y disponibilidad; asignarlas a variables y mostrarlas en Resumen, Activas y conversaciones.

La comprobación visual se realizó en una demostración local con datos sintéticos. No se crearon tipos ni evaluaciones de prueba en producción. No se proporcionó un mockup nuevo; se contrastó con el patrón existente de Ant Design del portal.

## Checklist QA

### 1. Flujo completo

- Estado: cumple
  Criticidad: critica
  Hallazgo: se completó crear → editar → inactivar → reactivar → asignar a un flag → visualizarlo en Resumen y en la conversación.
  Evidencia: navegador local, pestañas Variables y flags / Tipos de flags; tipo sintético “Oportunidad validada QA”, estrella morada. Filtro de mensajes y revisión del flag comprobados.
  Comportamiento esperado: la clasificación y su símbolo acompañan al flag hasta la conversación.
  Recomendacion: conservar este recorrido como prueba manual de aceptación.

### 2. Botones y acciones

- Estado: cumple
  Criticidad: critica
  Hallazgo: Agregar tipo, Editar, Guardar tipo, Activar e Inactivar ejecutan sus acciones; el estado resultante coincide con el botón siguiente.
  Evidencia: `web/src/pages/FlagTypes.jsx`; recorrido de navegador con mensajes de éxito y tabla actualizada.
  Comportamiento esperado: ninguna acción visible queda sin efecto y las mutaciones tienen feedback.
  Recomendacion: mantener los controles bloqueados mientras se guarda.

### 3. Links y navegación

- Estado: cumple
  Criticidad: media
  Hallazgo: la ruta `/pulsoAtom/catalogo?tab=tipos` abre el nuevo mantenimiento; las pestañas permiten regresar al catálogo de variables.
  Evidencia: `web/src/pages/Catalog.jsx` y navegación local.
  Comportamiento esperado: acceso desde el catálogo existente sin pantallas aisladas.
  Recomendacion: usar esta ruta para compartir el acceso directo.

### 4. Catálogos y mantenimientos

- Estado: cumple
  Criticidad: critica
  Hallazgo: listado, agregar, editar, activar e inactivar conviven en la misma pantalla. No hay borrado de tipos que comprometa referencias históricas.
  Evidencia: tabla y modal de Tipos de flags; pruebas de API de persistencia y reactivación.
  Comportamiento esperado: mantenimiento completo y coherente con el estado del registro.
  Recomendacion: inactivar los tipos que no deban utilizarse en nuevas asignaciones.

### 5. Formularios

- Estado: cumple
  Criticidad: media
  Hallazgo: nombre de 3–80 caracteres, unicidad sin distinguir mayúsculas/tildes, ícono y color permitidos, vista previa, y control de versión. El impacto en indicadores no puede cambiar después de crear el tipo.
  Evidencia: `api/src/flag-types.js`, `api/test/flag-types.test.js`, formulario local con estrella y color morado.
  Comportamiento esperado: rechazar duplicados, modificaciones concurrentes y valores inválidos sin perder el registro.
  Recomendacion: elegir Atención prioritaria, Atención normal o Resultado positivo al crear; crear otro tipo si se necesita otro impacto.

### 6. Ortografía, redacción y tildes

- Estado: cumple
  Criticidad: menor
  Hallazgo: nombres y textos en español; se distingue “tipo de variable” de “tipo de flag”. Se corrigió el encabezado de conversación que mantenía “Flag menor” para un tipo personalizado.
  Evidencia: `ConversationTranscript.jsx`; captura local con encabezado OPORTUNIDAD VALIDADA QA y etiqueta correspondiente.
  Comportamiento esperado: nombre uniforme entre catálogo, filtro, tarjeta y revisión.
  Recomendacion: conservar nombres breves para facilitar la lectura del dashboard.

### 7. Estados de carga, espera y feedback

- Estado: cumple
  Criticidad: media
  Hallazgo: carga de tabla, botones ocupados, mensajes de éxito, error y reintento; conflicto concurrente solicita reabrir el registro. Duplicados muestran su motivo propio.
  Evidencia: `FlagTypes.jsx`; éxitos observados en navegador; respuestas 409 y 422 comprobadas por API.
  Comportamiento esperado: evitar guardados dobles y explicar fallos recuperables.
  Recomendacion: mantener el control de versión en todas las mutaciones.

### 8. Revisión visual y alineación con diseño

- Estado: cumple
  Criticidad: menor
  Hallazgo: tabla, modal, filtros, etiquetas y botones siguen el portal. Ícono y color se muestran en vista previa, listado, dashboard y conversación. Se inspeccionó el viewport móvil disponible; sin errores de consola durante la verificación final.
  Evidencia: navegador local y `FlagTypeIcon.jsx` / `FlagTypeIcon.css`.
  Comportamiento esperado: presentación consistente y símbolos accesibles por nombre.
  Recomendacion: validación visual parcial respecto a un diseño externo, porque no se entregó un mockup específico. El mapa compacto tiene prueba de símbolos y estilos; su legibilidad con grandes volúmenes reales debe observarse en uso.

### 9. Tablas o listados

- Estado: cumple
  Criticidad: media
  Hallazgo: columnas de tipo, impacto, cantidad de variables, estado y acciones; búsqueda por nombre, filtro por estado, paginación y desplazamiento horizontal.
  Evidencia: `FlagTypes.jsx`, tabla local actualizada después de cada mutación.
  Comportamiento esperado: encontrar registros y consultar su utilización.
  Recomendacion: mantener el límite validado de 100 tipos.

### 10. Modales

- Estado: cumple
  Criticidad: media
  Hallazgo: creación y edición muestran vista previa, Guardar y Cancelar; el cambio de estado por fila muestra confirmación y explica el efecto de inactivar.
  Evidencia: recorrido de navegador y `TypeEditor` / `changeStatus`.
  Comportamiento esperado: formulario reversible antes de guardar y feedback al terminar.
  Recomendacion: conservar el mismo formulario para crear y editar.

### 11. Consistencia funcional

- Estado: cumple
  Criticidad: critica
  Hallazgo: un tipo inactivo no admite nuevas asignaciones; las asignaciones existentes y su evidencia siguen visibles. Tipo e impacto quedan versionados con la variable; nombre/ícono/color actuales se aplican al actualizar el portal. Convertir un flag a descriptor limpia su referencia de clasificación.
  Evidencia: pruebas API de asignación/histórico/conversión y pruebas web de filtros, snapshots y agrupación por tipo.
  Comportamiento esperado: cambios visuales sin reescribir evaluaciones ni alterar sus resultados.
  Recomendacion: conservar la separación entre clasificación personalizable e impacto estable en indicadores.

### 12. Robustez general

- Estado: cumple
  Criticidad: critica
  Hallazgo: API autenticada, mutaciones solo para administradores, rechazo de íconos/colores arbitrarios, auditoría antes/después con actor y fecha, persistencia transaccional. Los tipos personalizados se distinguen aunque compartan impacto normal.
  Evidencia: pruebas de permisos 401/403, duplicados, concurrencia, persistencia y filtros; `catalogTransaction` conserva las demás tablas y la configuración actual dentro del bloqueo existente.
  Comportamiento esperado: sin colisiones de identificadores ni pérdida del trabajo de evaluación concurrente.
  Recomendacion: mantener los SVG locales permitidos y no aceptar HTML ni URLs como íconos.

### 13. Estándares adicionales

- Estado: cumple
  Criticidad: media
  Hallazgo: supervisores tienen acceso de consulta; administradores editan. Íconos con etiqueta accesible, confirmación al cambiar estado por fila y estilos comunes con el catálogo de variables.
  Evidencia: condiciones de rol en UI y pruebas de autorización del servidor.
  Comportamiento esperado: permisos consistentes en pantalla y API.
  Recomendacion: no ampliar roles para usar el catálogo.

## Resumen ejecutivo

Mantenimiento implementado y recorrido sintético completado. Validación automatizada: 893 pruebas de API y 211 de web sin fallos; tras añadir la propagación del filtro al Histórico, su archivo de interacción pasó 9 pruebas (incluida una nueva). Compilación de producción final exitosa. La asignación se integra con las versiones existentes; no requiere migración de esquema ni reevaluación masiva.

## Hallazgos criticos

No quedan hallazgos críticos confirmados. Se corrigieron durante QA la agrupación con nombre antiguo dentro de la conversación y la limpieza de referencias al convertir una variable a descriptor.

## Riesgos funcionales

Los indicadores conservan tres comportamientos operativos: prioritario, normal y positivo. Los nuevos tipos son clasificaciones distinguibles que seleccionan uno de esos comportamientos. Los tipos inactivos siguen apareciendo en consultas históricas cuando ya estaban asignados. La vista de otros usuarios adopta cambios cosméticos al actualizar el portal.

## Desviaciones visuales

No se detectaron desviaciones bloqueantes frente al patrón existente. No hay un diseño externo para comparar. Vite mantiene el aviso de tamaño de bundle; la compilación termina correctamente.

## Recomendaciones prioritarias antes de liberar a produccion

Confirmar pruebas y build del commit final; desplegar mediante el flujo habitual y comprobar salud de API/web. No trasladar datos sintéticos a producción. Verificar posteriormente con el primer tipo real elegido por administración.
