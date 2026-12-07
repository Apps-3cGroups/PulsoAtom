> Documento histórico de la política 1. El flujo vigente de evaluación y la validación del detalle usan la [política inmediata](INDICADORES_FAP.md). Las reglas de 48 horas de este documento se conservan para el script histórico del piloto.

# Piloto manual de faltantes en Honduras

## Consulta al terminar Clef y Gemma

Al guardar ambas evaluaciones operativas válidas de una conversación de Honduras, Pulso encola de inmediato una consulta para cada faltante detectado con mensaje humano. La consulta usa el usuario de FA vinculado al autor, el producto identificado en los resultados de los modelos y la ventana de 48 horas. La unidad es `FA` por defecto y se configura con `FAP_AUTOMATIC_HN_UNIT`.

El detalle muestra la hora de consulta y los registros encontrados. Pulso guarda **Registrado** cuando los modelos coinciden en el mensaje y un único registro coincide exactamente en nombre. Los casos con posibles coincidencias, sin registro o sin nombre identificable quedan pendientes. La consulta automática conserva la respuesta observada y reintenta fallas técnicas. La confirmación de una omisión continúa en el flujo manual con cobertura de BI.

Los lotes creados con la integración de catálogo (`fapChecklistVersion: 1`) consultan solamente los tipos cuyo indicador de omisión estaba activo en el catálogo congelado del lote. Los lotes anteriores conservan el comportamiento del piloto. Una activación o inactivación posterior afecta a nuevos lotes. Las verificaciones válidas se incorporan a Resumen, filtros y checklist cuando el indicador estaba habilitado en la evaluación; no se modifican las respuestas originales de Clef/Gemma. Véase [Indicadores FAP](INDICADORES_FAP.md).

## Desde el detalle de la conversación

En una conversación evaluada, abre **Verificación de faltantes en FA Procesos → Validar faltante** con una cuenta administradora. Pulso usa el mensaje detectado y el usuario de FA vinculado a quien lo escribió. Ingresa la unidad y el nombre del producto y pulsa **Buscar en OneLake**. La sucursal es opcional para consultar toda la unidad. La búsqueda compara el nombre con las descripciones de los registros del asesor dentro de las 48 horas, ignorando tildes y tolerando errores leves. Escoge el registro que corresponde a la presentación y pulsa **Verificar y guardar**. El estado y la evidencia aparecen en el mismo detalle.

Una búsqueda por nombre sin coincidencias queda pendiente. Si tienes el código regional exacto, elige **Código regional**. Adjunta fechas y referencia de BI cuando confirme la cobertura completa del alcance. Pulso marca la omisión si verifica las 48 horas con el código exacto y la cobertura certificada.

## Corridas por lote

Ejecutar los comandos desde `api/` con la configuración real de Pulso, Atom y GatewayAgents. Usar el ID de un administrador activo de Pulso para registrar quién ejecutó la revisión. La publicación requiere la migración incluida en el despliegue.

```sh
node scripts/run-fap-shortage-pilot.js discover --admin-id "$ADMIN_ID" --manifest "$MANIFIESTO" --out "$CANDIDATOS"
node scripts/run-fap-shortage-pilot.js run --admin-id "$ADMIN_ID" --manifest "$MANIFIESTO" --out "$RESULTADO"
```

Usar rutas privadas fuera de Git para el manifiesto y los resultados. Los archivos de salida se crean con permisos de lectura exclusivos para el operador y requieren una ruta nueva en cada ejecución. El modo `run --report-only` ejecuta la clasificación y devuelve el resumen sin publicar.

## Manifiesto

- `advisorMappingIds` admite de uno a tres UUID de vínculos activos de Honduras. `priority` acepta casos previos identificados por `conversationId`, `messageId` y `type`. Usar `agotado` o `no_manejado` como tipo.
- Ejecutar `discover` primero. Sus candidatos incluyen el autor del evento, la versión de la conversación, la versión del vínculo y los IDs de las evaluaciones que detectaron el faltante.
- En `cases`, registrar un objeto por `candidateId` de la salida de `discover`. Cada entrada de `scopes` identifica un producto con `unit`, `regionalProductCode`, `mappingVersion` y `reference`. La referencia identifica la validación del producto y el alcance de la unidad. Conservar ceros a la izquierda.
- Pulso consulta por `usuario_ingreso` del vínculo activo. Un mismo alias puede tener diferentes `key_codigo_usuario` en cada sucursal. Omitir `branch` para consultar todas las sucursales de la unidad. Incluirla únicamente cuando el caso corresponda a una sola sucursal.
- En `coverage`, registrar `unit`, `type`, `from`, `through` y `reference` por intervalo certificado por BI. Incluir `branch` si la certificación cubre una sucursal específica. Para confirmar una omisión en una búsqueda sin `branch`, la certificación debe cubrir toda la unidad. Usar fechas con zona explícita y confirmar que la vista incluye todos los registros aplicables, con alias y códigos de producto utilizables. Dejar la lista vacía mientras esa información esté pendiente. La fecha del último registro observado no certifica cobertura.

```json
{
  "advisorMappingIds": ["30000000-0000-4000-8000-000000000001"],
  "priority": [],
  "cases": [],
  "coverage": []
}
```

El detalle de la conversación muestra los resultados publicados para su versión actual. La salida de la corrida incluye el resultado por producto y el identificador de consulta de OneLake cuando está disponible. Repetir la corrida actualiza las verificaciones de esos mismos casos. El checklist de Gemma y Clef se configura de forma independiente.
