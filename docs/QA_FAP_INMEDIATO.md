# QA de verificación inmediata y regional

## Resumen ejecutivo

El código elimina la espera y admite todos los países con alcance confirmado y asesores vinculados. La referencia de negocio del 7 de diciembre confirma HN/FA, SV/FE, CR/CR, GT/FG, PA/FP, NI/FV, MX/FM y DO/FD. Se consultó OneLake desde Pulso con una sesión autenticada: Nicaragua devolvió siete registros en FV; El Salvador respondió sin registros para la muestra consultada. Despliegue pendiente al redactar esta revisión.

## Estado general

| Área | Estado | Evidencia |
|---|---|---|
| Evaluación → cola → consulta | Aprobado en pruebas | Cola transaccional, par completo de Clef/Gemma, identidad y versión vigente |
| Decisiones inmediatas | Aprobado en pruebas | Presencia, ausencia, truncamiento, errores y fechas verificables |
| Ocho países configurados | Aprobado con códigos confirmados y cuentas sintéticas | Cada país llega al checklist usando su propia unidad; se exige vínculo activo |
| Identidad y datos | Aprobado en pruebas | Autor del mensaje, vínculo activo, país y versión; SQL escapado |
| Interfaz | Aprobado en pruebas de interacción | Consulta por nombre/código, selección y actualización de detalle |
| Compilación | Aprobado | Build web; advertencia existente sobre tamaño de bundle |
| Regresión API | Aprobado | 795/795 pruebas correctas después de incorporar el mapa, incluidas recuperación y alcance regional |
| Regresión web | Riesgo preexistente | 190/191; recovery-workflow.test.js falla igual con archivos de HEAD sin modificar |
| Recuperación en MySQL | Aprobado en lectura | Selector validado contra producción: 27 conversaciones candidatas; sin encolar ni modificar datos |
| Fuente regional real | Validada en muestras | NI/FV: siete registros del 3 de diciembre, consulta 262e7b46-7c87-4b47-bdb5-fd8ad604b5b1. SV/FE: cero registros el 3 de diciembre, consulta ff187d84-c561-42f3-b5eb-7a30f4ec9f52 |

## Bugs por categoría

| ID | Categoría | Severidad | Hallazgo | Evidencia | Recomendación |
|---|---|---|---|---|---|
| FAP-REG | Datos/integraciones | Resuelto | El supuesto FV/SV era incorrecto: FV/NI y FE/SV | Referencia de negocio y consultas reales | Mapa confirmado incluido por defecto; AP/APO excluido |
| BASE-WF | Ruteo/despliegue | Medio, preexistente | Una prueba espera workflow_dispatch sin inputs aunque el workflow existente tiene inputs | Test reproducido en copia aislada de HEAD | Corregir la prueba en el mantenimiento del workflow |

## Checklist

- [x] Separación web/api y subruta /pulsoAtom conservadas.
- [x] Sin nuevas dependencias ni credenciales en código o frontend.
- [x] API exige administrador para verificaciones manuales.
- [x] La ausencia requiere respuesta completa; un fallo técnico sigue pendiente.
- [x] El resultado conserva consulta, fecha, autor y versión de política.
- [x] La revisión nueva no reescribe respuestas de IA ni el catálogo congelado.
- [x] Pruebas de interfaz guardan y muestran la decisión en el detalle.
- [x] Configurar los ocho países de la referencia; normalizar PN/PA y RD/DO.
- [x] Confirmar FV/Nicaragua y consultar registros reales sin modificar datos.
- [ ] Publicar y verificar salud/cola después del despliegue.

## Criterio de salida

Confirmar país/unidad con evidencia real, completar las pruebas del alcance modificado, desplegar la revisión exacta y comprobar el procesamiento de una conversación regional. No se requiere una aprobación adicional para el cambio ya solicitado; sí acceso autenticado para consultar la fuente.
