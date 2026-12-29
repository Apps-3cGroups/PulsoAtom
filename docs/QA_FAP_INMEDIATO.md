# QA de verificación inmediata y regional

## Corrección de referencias genéricas — 16 de diciembre de 2026

La defensa inicial rechazaba «el medicamento», pero aceptaba «el medicamento que solicita» porque trataba el verbo como parte del nombre. Se amplió la validación compartida con referencias, verbos y categorías genéricas, y se aplica también en el conector y la API manual antes de acceder al Gateway. La extracción conserva un nombre explícito del contexto cercano cuando es único; si no lo hay, el caso queda pendiente.

Las decisiones históricas se revalidan al leerlas: sin nombre identificado ni código regional válido no pueden sostener una omisión o un registro confirmado. El checklist, la verificación de FA, Resumen, filtros y Excel usan el resultado pendiente; los datos originales y las referencias de consulta permanecen intactos.

Validación de esta corrección:

- 88 pruebas aprobadas de FAP, rutas manuales, Excel y navegación. Incluyen el texto exacto, variaciones, recuperación del nombre del contexto, ausencia de llamadas al Gateway, decisiones históricas y exportación sin el flag inválido.
- Inventario de solo lectura: 4 de las 33 decisiones concluyentes guardadas no cumplen la identidad del producto. Conversaciones 32609, 34461 y 36748: «el medicamento que solicita»; 38373: «probiioticos».
- Comparación con datos reales de las conversaciones 32609, 34461, 36748 y 38373: la lógica anterior devuelve omisión/1; la corregida devuelve pendiente/null sin alterar la auditoría. Las conversaciones de control 38900 y 38304 conservan sus omisiones con producto identificado.
- Esta validación ejecuta la lógica corregida localmente sobre datos leídos de producción. No representa un despliegue ni una nueva consulta real a OneLake; tampoco acredita todavía un caso real de «sí registrado».

## Resumen ejecutivo

El código elimina la espera y admite todos los países con alcance confirmado y asesores vinculados. La referencia de negocio del 7 de diciembre confirma HN/FA, SV/FE, CR/CR, GT/FG, PA/FP, NI/FV, MX/FM y DO/FD. Se consultó OneLake desde Pulso con una sesión autenticada: Nicaragua devolvió siete registros en FV; El Salvador respondió sin registros para la muestra consultada. La versión regional se desplegó correctamente en la revisión 6d2cafbb2cb1360874b682365422a1a113d7ddb2 (GitHub Actions 47875539442). Se verificó el flag en la conversación regional 29960 y se reanudó la automatización. La validación detectó una descripción genérica en 30049: se corrigió a pendiente con respaldo de la decisión y se añadió una defensa en extracción, consulta y checklist.

## Estado general

| Área | Estado | Evidencia |
|---|---|---|
| Evaluación → cola → consulta | Aprobado en pruebas | Cola transaccional, par completo de Clef/Gemma, identidad y versión vigente |
| Decisiones inmediatas | Aprobado en pruebas | Presencia, ausencia, truncamiento, errores y fechas verificables |
| Ocho países configurados | Aprobado con códigos confirmados y cuentas sintéticas | Cada país llega al checklist usando su propia unidad; se exige vínculo activo |
| Identidad y datos | Aprobado en pruebas | Autor del mensaje, vínculo activo, país y versión; SQL escapado |
| Interfaz | Aprobado en pruebas de interacción | Consulta por nombre/código, selección y actualización de detalle |
| Compilación | Aprobado | Build web; advertencia existente sobre tamaño de bundle |
| Regresión API | Aprobado | 796/796 pruebas correctas después de incorporar el mapa y el rechazo de productos genéricos |
| Regresión web | Riesgo preexistente | 190/191; recovery-workflow.test.js falla igual con archivos de HEAD sin modificar |
| Recuperación en MySQL | Aprobado en lectura | Selector validado contra producción: 27 conversaciones candidatas; sin encolar ni modificar datos |
| Fuente regional real | Validada en muestras | NI/FV: siete registros del 3 de diciembre, consulta 262e7b46-7c87-4b47-bdb5-fd8ad604b5b1. SV/FE: cero registros el 3 de diciembre, consulta ff187d84-c561-42f3-b5eb-7a30f4ec9f52 |

## Bugs por categoría

| ID | Categoría | Severidad | Hallazgo | Evidencia | Recomendación |
|---|---|---|---|---|---|
| FAP-REG | Datos/integraciones | Resuelto | El supuesto FV/SV era incorrecto: FV/NI y FE/SV | Referencia de negocio y consultas reales | Mapa confirmado incluido por defecto; AP/APO excluido |
| FAP-NAME | Datos | Resuelto en código y dato | «el medicamento» no identifica un producto | Caso 30049 corregido a pendiente, con respaldo | Rechazo antes de consulta y al validar decisiones guardadas; regresión cubierta |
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
- [x] Publicar el cambio regional y verificar salud, cola, flag visible y reanudación.

## Criterio de salida

Confirmar país/unidad con evidencia real, completar las pruebas del alcance modificado, desplegar la revisión exacta y comprobar el procesamiento de una conversación regional. No se requiere una aprobación adicional para el cambio ya solicitado; sí acceso autenticado para consultar la fuente.

## Identificación por contexto y retroactivo de FAP

El proceso busca los nombres extraídos por los dos modelos en el texto disponible hasta el mensaje del faltante. La evidencia directa tiene prioridad. Para el contexto anterior se corta ante un archivo nuevo, cambio explícito de solicitud, bienvenida del bot o pausa superior a dos horas entre mensajes. Si hay varios productos se requiere una elección clara. Una posible abreviatura o variante ortográfica sin registro equivalente requiere revisión. El motor conserva el ID del mensaje de respaldo y el método en la comprobación.

Las reglas comunes de productos, agotado y producto no manejado se incluyen al preparar nuevos lotes. Una instrucción específica del portal conserva prioridad. Las decisiones previas de los modelos y sus instrucciones congeladas permanecen intactas.

Desde la carpeta `api`, con las conexiones de Pulso y Atom configuradas, ejecutar `node scripts/replay-pending-fap.js` para simular la recuperación. Revisar `queuedOrEligible` para conocer la cantidad elegible después de comprobar la referencia vigente. Para aplicar, ejecutar `node scripts/replay-pending-fap.js --apply`. Cada lote vuelve a verificar las condiciones al escribir. La ventana corresponde a los siete días de retención de FAP. Se excluyen revisiones manuales, conclusiones, trabajo en curso y casos ya actualizados por esta versión del retroactivo.

El comando actualiza únicamente la cola de FAP. El trabajador del servidor valida la fuente y los vínculos, guarda la revisión y registra cada consulta en el historial de OneLake. Comprobar el cierre de los elementos en `fap_automatic_checks`, las decisiones en `fap_shortage_reviews` y las consultas en `onelake_flag_queries`. Comparar las evaluaciones por ID y contenido antes y después de la ejecución. Si un producto no se puede atribuir, falta consenso o la consulta es incompleta, el resultado sigue pendiente.
