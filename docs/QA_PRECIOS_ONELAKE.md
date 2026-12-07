# QA de precios actuales — 7 de diciembre de 2026

## Resumen ejecutivo

Validación de la integración OneLake, el indicador de catálogo y su evidencia en la evaluación de la conversación. Las pruebas usan datos sintéticos salvo una consulta de lectura del catálogo real. No se atribuye un error de precio a una conversación real usando estos casos de prueba.

Resultado de regresión: **826/826 pruebas API**, **193/193 pruebas web** y compilación web correctas. `git diff --check` sin errores.

## Checklist funcional, visual y UX

| Categoría | Estado | Evidencia y resultado esperado |
|---|---|---|
| Catálogo / listado | Cumple | En navegador local, el indicador figura en fase 2, IA + código, con estado Habilitada y acciones de edición, inactivación e historial. |
| Catálogo / agregar | Cumple en regresión | Se conserva el flujo existente y sus validaciones. No se crea una variable duplicada: se versiona la existente. |
| Catálogo / editar | Cumple | Formulario abierto en navegador: definición, condición y alcance de precio actual visibles. Pruebas impiden convertir el contrato implementado a otra fase, tipo o método. |
| Catálogo / activar e inactivar | Cumple | Inactivación confirmada en demo; después de recargar persiste Inactiva. Reactivación confirmada y listado vuelve a Habilitada. |
| Versiones y auditoría | Cumple | Migración de una sola ejecución; conserva instantánea previa y respeta inactivaciones posteriores. |
| Regla decimal | Cumple | Pruebas de redondeo y diferencias ±0.01/±0.02, sin errores de resta binaria. |
| Productos y presentaciones | Cumple | Cero, múltiples resultados, truncamiento, cantidades distintas y concentraciones incompatibles no generan flags. Un paquete de diez no se compara con una tableta sin identificar. |
| Fuente regional | Cumple en pruebas | Ocho países verifican su propia unidad y moneda; la consulta rechaza productos de otra unidad. |
| Integración real | Cumple en muestra HN | Consulta de solo lectura `29e45458-c00c-4e0c-8460-277c9d4914dd`, HTTP 200, 3 presentaciones de Xirmen, respuesta completa. Latencia observada 15.4 s: justifica ejecución en segundo plano. |
| Cola y recuperación | Cumple | Inserción transaccional, identidad determinista, token de reserva, reanudación y reintentos limitados cubiertos por pruebas. |
| Evidencia | Cumple | Navegador: diferencia HNL 0.02 levanta flag; HNL 0.01 queda dentro de tolerancia; dos frascos ambiguos quedan No evaluado. |
| Importes y moneda | Cumple | Precio informado, actual, diferencia y tolerancia muestran código monetario explícito; pruebas para las siete monedas y valores cero/ausentes. |
| Revisión humana | Cumple | Prueba de refutación conserva evidencia; botón de revisión visible. En navegador, Ver mensaje cierra el detalle y vuelve a la conversación. |
| Consistencia de contadores | Cumple | Evidencia nueva invalida resumen de navegación; una regla externa no cuenta como voto de IA. |
| Permisos y seguridad | Cumple en alcance | Rutas de administración existentes; SQL con términos normalizados y literales escapados; no se exponen credenciales al frontend ni se amplía acceso de OneLake. |
| Rendimiento | Cumple en arquitectura | Apertura lee resultados persistidos y consulta indexada por conversación. OneLake se ejecuta fuera de la petición del usuario. |
| Presentación visual | Cumple en escritorio | Drawer legible, sin desbordamiento observado, con estados, importes y referencia temporal visibles. |
| Accesibilidad | Cumple en alcance | Botones con nombres accesibles, estados expresados en texto y no solo color, sección de evidencia etiquetada. |
| Responsive | Revisar | No se hizo una nueva inspección móvil manual de este drawer; se conserva la estructura adaptable existente y una sola columna de importes. |

## Hallazgos críticos

No quedan hallazgos críticos abiertos en el alcance revisado. Se corrigieron durante la implementación dos riesgos de falsos positivos: comparar unidades distintas y aceptar una concentración incompatible cuando el nombre acordado era general.

## Riesgos funcionales

- **Medio, cobertura:** la identificación es conservadora; productos ambiguos y formatos no soportados quedan No evaluado. Esperado: no declarar un precio incorrecto sin evidencia suficiente. Recomendación: revisar los motivos guardados antes de ampliar el reconocimiento.
- **Medio, interpretación:** el catálogo es actual, no histórico. Esperado: el usuario ve la advertencia en cada revisión. Recomendación: considerar esa diferencia temporal al confirmar o refutar.
- **Bajo, dependencia:** un fallo de OneLake deja el caso sin evaluar tras los intentos previstos. Esperado: no se transforma en ausencia ni en precio correcto.
- **Bajo, regresión previa resuelta:** la prueba del workflow esperaba un dispatch vacío aunque el workflow ya tenía tres parámetros. Se ajustó la prueba a la lista exacta existente; el workflow no se modificó.

## Desviaciones visuales

No se observaron desviaciones nuevas en escritorio. La compilación conserva la advertencia previa sobre un bundle superior a 500 kB; no bloquea la entrega y no procede de una nueva dependencia.

## Recomendaciones prioritarias antes de liberar

Completar las suites API/web y la compilación, verificar migración aditiva, despliegue y salud del portal. Después de publicar, comprobar la activación auditada del catálogo y la disponibilidad de la tabla de cola. No ejecutar un reproceso histórico implícito.
