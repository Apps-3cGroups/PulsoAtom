# Indicadores de registro de faltantes en FAP

Implementación del 3 de diciembre de 2026. Alcance inicial: Honduras.

El catálogo permite activar `asistente_no_registro_faltante_agotado` y `asistente_no_registro_faltante_no_manejado` conservando fase 2, tipo Flag y método IA + código. Las demás integraciones pendientes siguen bloqueadas. La IA detecta el faltante; la verificación de FA Procesos determina si existe registro.

## Resultados

| Estado | Valor | Condición |
|---|---:|---|
| Omisión confirmada en FAP | 1 | Código regional exacto, consulta trazable, 48 horas cumplidas y cobertura completa de BI certificada para el tipo, unidad y sucursal consultados. |
| Registro verificado en FAP | 0 | Todos los casos conocidos y mensajes detectados tienen registros verificados dentro de las 48 horas. |
| Sin faltante que verificar | 0 | Dos modelos de identidad verificada descartaron el tipo de faltante. |
| Pendiente de verificación en FAP | null | Falta producto, vínculo, evidencia, cobertura, plazo cumplido o una consulta válida; también fuera de Honduras. |

Una búsqueda por nombre sin coincidencias **no** confirma una omisión. La consulta automática solo confirma registro si ambos modelos coinciden y existe una coincidencia única y exacta; las omisiones requieren la validación manual existente. Las ventanas usan el mensaje que informa el faltante y las fechas originales de FAP, no la fecha de carga.

El resultado comprueba documento y huella de origen, mensaje humano y fecha, evaluaciones relacionadas, identidad y versión vigente del vínculo del autor. Cambiar o inactivar el vínculo invalida la evidencia previa hasta volver a verificar. Un registro de otra versión de la conversación no produce una marca actual.

## Comportamiento del portal

- Resumen, filtros y detalle usan la misma verificación guardada; las omisiones confirmadas cuentan como flags del catálogo.
- El origen se muestra como «Verificado en FA Procesos». No cuenta como coincidencia de ambos modelos ni altera las métricas de cobertura, acuerdo o abstención de IA.
- Los pendientes permanecen visibles en el checklist. El detalle informa la consulta y remite a «Validar faltante»; no ofrece la refutación de IA para estos indicadores.
- Resumen conserva únicamente la evidencia de los dos tipos de faltante y los mensajes humanos necesarios en conversaciones de Honduras con FAP habilitado. Las lecturas de verificaciones se agrupan en lotes de hasta 300 conversaciones. La caché se invalida al cambiar verificaciones o vínculos.
- El evaluador guarda un resultado pendiente sin pedir al modelo que adivine registros externos. Los originales, snapshots y auditoría se conservan; el estado externo se calcula al leer.
- Los lotes nuevos fijan `fapChecklistVersion: 1` y respetan los indicadores activos de su propio catálogo. Los lotes anteriores conservan la consulta del piloto. No se reevalúa el histórico automáticamente.

## Publicación y activación

Primero publicar la API y la web de esta versión por el flujo habitual de despliegue. **No activar los registros directamente en la base mientras siga instalada la API anterior:** esa versión rechaza los indicadores de fase 2. El despliegue reinicia servicios; coordinarlo con el estado de los lotes existentes.

Después, un administrador puede activar ambas filas desde Catálogo. Confirmar que `faltante_agotado`, `faltante_no_manejado` y `productos_solicitados` estén activos para obtener detección y producto. Alternativamente, desde `api/`, con su configuración habitual:

```sh
node scripts/activate-fap-indicators.js --actor-id ID_ADMINISTRADOR
node scripts/activate-fap-indicators.js --actor-id ID_ADMINISTRADOR --apply
```

El primer comando solo calcula el cambio. El segundo valida administrador y dependencias, modifica únicamente las dos filas inactivas bajo el bloqueo del catálogo y registra versiones y auditoría. Repetirlo no genera versiones adicionales si ya están activas. No imprime credenciales.

Comprobar tras publicar: catálogo activo, un nuevo lote con ambos indicadores y sus dependencias, verificación de una conversación de Honduras, coherencia entre Resumen y detalle, y actualización tras guardar una verificación. El resto de países debe continuar pendiente. Inactivar desde Catálogo detiene su inclusión en lotes futuros y conserva los resultados históricos.

## Límites y validación

No se importan usuarios ni se crean vínculos sin el listado FAP y la identificación correspondiente en Atom. No se presupone cobertura completa de BI a partir del último registro observado. La ausencia de estos datos deja el caso pendiente.

Las comprobaciones locales usan datos sintéticos y proveedores simulados. El catálogo se probó contra una API demo real; la visualización del detalle usa una respuesta sintética generada por el dominio. La proyección SQL se validó con un SELECT sintético en MySQL, sin lecturas ni escrituras de tablas. Esta entrega no activa el catálogo ni despliega servicios en producción. Véase [QA de la integración](QA_INDICADORES_FAP.md).
