# QA de verificación inmediata y regional

## Resumen ejecutivo

El código elimina la espera y admite todos los países con alcance confirmado y asesores vinculados. La activación regional real sigue pendiente de validar los códigos de OneLake, incluido FV como candidato para El Salvador. Esta revisión no afirma un despliegue ni una consulta real de FV.

## Estado general

| Área | Estado | Evidencia |
|---|---|---|
| Evaluación → cola → consulta | Aprobado en pruebas | Cola transaccional, par completo de Clef/Gemma, identidad y versión vigente |
| Decisiones inmediatas | Aprobado en pruebas | Presencia, ausencia, truncamiento, errores y fechas verificables |
| Países HN/PA/GT/SV/NI | Aprobado con unidades sintéticas | Cada país llega al checklist; no se usa FA como respaldo regional |
| Identidad y datos | Aprobado en pruebas | Autor del mensaje, vínculo activo, país y versión; SQL escapado |
| Interfaz | Aprobado en pruebas de interacción | Consulta por nombre/código, selección y actualización de detalle |
| Compilación | Aprobado | Build web; advertencia existente sobre tamaño de bundle |
| Regresión API | Aprobado | 792 pruebas correctas en la versión final, incluida recuperación |
| Regresión web | Riesgo preexistente | 190/191; recovery-workflow.test.js falla igual con archivos de HEAD sin modificar |
| Recuperación en MySQL | Aprobado en lectura | Selector validado contra producción: 27 conversaciones candidatas; sin encolar ni modificar datos |
| Fuente regional real | Pendiente | FV no está confirmado; no hay sesión autenticada de Pulso en el navegador |

## Bugs por categoría

| ID | Categoría | Severidad | Hallazgo | Evidencia | Recomendación |
|---|---|---|---|---|---|
| FAP-REG | Datos/integraciones | Alto para publicación regional | Faltan correspondencias reales país/unidad | Configuración y acceso a OneLake | Probar códigos con cuentas confirmadas y validar catálogo de fuente |
| BASE-WF | Ruteo/despliegue | Medio, preexistente | Una prueba espera workflow_dispatch sin inputs aunque el workflow existente tiene inputs | Test reproducido en copia aislada de HEAD | Corregir la prueba en el mantenimiento del workflow |

## Checklist

- [x] Separación web/api y subruta /pulsoAtom conservadas.
- [x] Sin nuevas dependencias ni credenciales en código o frontend.
- [x] API exige administrador para verificaciones manuales.
- [x] La ausencia requiere respuesta completa; un fallo técnico sigue pendiente.
- [x] El resultado conserva consulta, fecha, autor y versión de política.
- [x] La revisión nueva no reescribe respuestas de IA ni el catálogo congelado.
- [x] Pruebas de interfaz guardan y muestran la decisión en el detalle.
- [ ] Validar fuente real y configuración de todos los países solicitados.
- [ ] Confirmar FV y ejecutar una consulta real sin modificar datos.
- [ ] Publicar y verificar salud/cola después del despliegue.

## Criterio de salida

Confirmar país/unidad con evidencia real, completar las pruebas del alcance modificado, desplegar la revisión exacta y comprobar el procesamiento de una conversación regional. No se requiere una aprobación adicional para el cambio ya solicitado; sí acceso autenticado para consultar la fuente.
