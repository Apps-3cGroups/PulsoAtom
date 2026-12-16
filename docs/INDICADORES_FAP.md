# Verificación inmediata de faltantes en FA Procesos

Cambio del 7 de diciembre de 2026: después de completar la evaluación operativa con Clef y Gemma, la conversación entra en la cola durable de FA. No se espera un plazo de 48 horas. La búsqueda abarca desde el mensaje del asesor hasta el instante de consulta.

## Decisiones

- **Registrado / 0**: nombre equivalente y detalles indicados coincidentes, dentro del período consultado. Si existen varios registros equivalentes, se conserva el primero por fecha e identificador y se muestran los candidatos en la evidencia. Todos los mensajes detectados deben estar resueltos para descartar la omisión.
- **Sin registro al consultar / 1**: ambos modelos coinciden en el faltante y mensaje, existe producto identificado y vínculo activo del autor, y la consulta trazable, completa y sin truncamiento no devuelve coincidencias. Es un resultado al corte de consulta sobre los datos disponibles en FA, no una certificación de cobertura de BI.
- **Pendiente / null**: falta identidad, producto, configuración regional o consenso; una descripción genérica como «el medicamento», «el medicamento que solicita» o «las tabletas de 20 mg» no identifica un producto; existe una coincidencia aproximada o ambigua; o falla la consulta o sus datos son incompletos.
- **Sin faltante / 0**: ambos modelos descartaron ese tipo de faltante.

Se conservan los dos indicadores del catálogo: `asistente_no_registro_faltante_agotado` y `asistente_no_registro_faltante_no_manejado`. El dato externo no se envía a los modelos para que adivinen el registro y no altera sus métricas de acuerdo.

La extracción y el trabajador rechazan referencias genéricas antes de consultar OneLake. Si el contexto cercano contiene un único nombre explícito extraído de la conversación, se usa ese nombre; en caso contrario se conserva el motivo `nombre_del_faltante_sin_identificar`. La consulta manual y el conector aplican la misma validación. Un código regional válido permite verificar por código.

Al leer decisiones históricas se vuelve a comprobar la identidad del producto: una decisión concluyente sustentada únicamente en una referencia genérica se presenta como pendiente en el checklist y la verificación de FA, y deja de sostener el flag de omisión en Resumen, filtros y Excel. El registro almacenado y su historial de consultas se conservan para auditoría. Esta corrección se aplica al desplegar la API, sin migración de datos; no convierte el caso en «registrado» ni elimina el flag de producto agotado/no manejado detectado en la conversación.

## Búsqueda por similitud en OneLake (16 de diciembre de 2026)

La consulta recupera los registros de `faltantes` del usuario FA verificado, unidad del país y período del caso, con sucursal opcional. La comparación de nombres se ejecuta en Pulso sobre esa respuesta de OneLake. No se restringe SQL a un nombre exacto ni se necesita el API de productos TD o una equivalencia de códigos.

- Acentos, mayúsculas, espacios, guiones, `+`/`Plus`, decimales equivalentes y abreviaturas conocidas se normalizan. Se conserva la asociación entre cantidades y unidades; las combinaciones y proporciones no se reordenan para confirmar un registro.
- Errores de escritura y transposiciones acotados, prefijos suficientemente largos y nombres con detalles faltantes producen candidatos para revisión. Un parecido por sí solo no confirma un registro ni produce una omisión. La selección manual vuelve a consultar y verifica que el candidato siga siendo compatible.
- Dosis distintas, cantidades de presentación distintas o formas incompatibles se descartan y quedan explicadas en la evidencia. No se infieren sustitutos ni equivalencias terapéuticas. Cambios de unidad sin una equivalencia textual clara se conservan como pendientes.
- Descripciones genéricas, fechas sin zona, datos requeridos ausentes, identidades ambiguas, errores y consultas truncadas impiden confirmar la ausencia. Se conserva el límite de 100 registros y el período de retención; no se busca en otros países ni asesores para compensar una falta de datos.
- Cada consulta guarda nombre original, cantidad de registros examinados, candidatos y motivos de comparación, descartes, referencia y resultado. La evidencia está dentro del flag de la conversación. La puntuación es un criterio de ordenación, no una probabilidad estadística.

Ejemplos de prueba: `Faptest 5mg` / `FAPTEST 5 mg` confirma; `Faptesst 5mg` o `Faptest` queda pendiente; `Faptest 50mg` se descarta para una solicitud explícita de `Faptest 5mg`. Son datos sintéticos, no registros reales de producción.

## Países e identidad

La cola, el lector de eventos, el checklist y Resumen admiten cualquier país ISO con vínculos activos. Se utiliza el autor del mensaje, no el responsable actual de la conversación.

El mapa predeterminado corresponde a la referencia de negocio compartida el 7 de diciembre de 2026. `FAP_COUNTRY_UNITS` permite sobrescribir asociaciones confirmadas; Honduras conserva por compatibilidad `FAP_AUTOMATIC_HN_UNIT`. Un país sin alcance confirmado queda pendiente y nunca hereda la unidad de Honduras. Un alias compartido por dos países en la misma unidad tampoco produce una decisión automática.

| País en Atom | Unidad FA |
|---|---|
| Honduras (HN) | FA |
| El Salvador (SV) | FE |
| Costa Rica (CR) | CR |
| Guatemala (GT) | FG |
| Panamá (PA) | FP |
| Nicaragua (NI) | FV |
| México (MX) | FM |
| República Dominicana (DO) | FD |

La referencia usa PN para Panamá y RD para República Dominicana; se normalizan a PA/DO. AP/APO no se configura como país. FV corresponde a Nicaragua, no a El Salvador. La consulta real de una cuenta vinculada de Nicaragua devolvió siete registros en FV el 3 de diciembre; FE respondió correctamente sin registros para la cuenta y fechas probadas. La ausencia de datos de esa muestra no demuestra cobertura de BI.

Al momento del cambio hay vínculos activos en HN, PA, GT, SV y NI. Configurar la unidad de CR, MX y DO no sustituye la validación del asesor: sus casos seguirán pendientes hasta tener vínculos activos.

## Persistencia y recuperación

El resultado de evaluación y la nueva tarea FA se guardan en la misma transacción. La clave de la tarea incluye el caso, las dos evaluaciones, la versión 2 de esta política y la versión 1 de similitud. Reintentos o recuperaciones no duplican una tarea equivalente. Al desplegar esta versión, la recuperación puede encolar una nueva comprobación de los casos recientes elegibles que antes se comprobaron con el comparador anterior, incluso si tenían una decisión automática concluyente; no vuelve a ejecutar los modelos. La decisión automática más reciente reemplaza la anterior para ese caso y conserva el historial de consultas. Las decisiones manuales mantienen su precedencia.

Al iniciar el trabajador se reabren comprobaciones pendientes dentro de la retención y se recuperan, en páginas de 100 conversaciones, evaluaciones operativas recientes que tenían los indicadores activos. No se vuelve a solicitar inferencia a los modelos. Se comprueban de nuevo la versión del documento y la huella del contenido antes de consultar FA. Una modificación del vínculo invalida la decisión hasta su nueva verificación.

Se conserva el límite de retención de siete días del conector. Un caso fuera de ese alcance no se convierte en omisión. La recuperación no cambia catálogos congelados ni activa indicadores en evaluaciones históricas que los tenían deshabilitados.

## Pantalla

Resumen, filtros y checklist consumen la misma decisión externa. Las verificaciones nuevas muestran «Verificación inmediata» y la hora de consulta; una ausencia aparece como «Sin registro al consultar». Desde «Validar faltante» se puede repetir la consulta por nombre o código, sin adjuntar cobertura de BI ni esperar 48 horas. La unidad se obtiene de la configuración del país.

Las decisiones históricas de la política 1 conservan su evidencia y sus reglas originales de 48 horas. La consulta histórica independiente del catálogo de asesores y el script de piloto conservan compatibilidad. Una verificación nueva del mismo caso sustituye su presentación histórica, sin borrar el registro de auditoría.
