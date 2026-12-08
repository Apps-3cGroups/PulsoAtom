# Sustitutos declarados en OneLake

Implementación: 8 de diciembre de 2026. Política `substitutionPolicyVersion: 1`.

## Resultado de negocio

Al terminar una evaluación operacional con los dos modelos, Pulso verifica los productos pedidos por el cliente contra el catálogo actual de su país. Guarda la relación declarada, la clasificación del sustituto y la evidencia de la conversación. Los cuatro indicadores se habilitan mediante una migración auditada del catálogo:

| Indicador | Resultado 1 |
| --- | --- |
| `sustituto_aplicable` | Existe un sustituto declarado, único y activo del mismo país. |
| `sustituto_aplicable_no_ofrecido` | Existe ese sustituto y ambos modelos concluyen que no se ofreció ninguno, con contexto suficiente. |
| `sustituto_marca_propia_aplicable` | El sustituto declarado está clasificado como `Marca Propia`. |
| `sustituto_marca_propia_aplicable_no_ofrecido` | Existe ese sustituto y ambos modelos concluyen que no se ofreció sustituto general ni de marca propia, con contexto suficiente. |

Los dos indicadores de aplicabilidad conservan tipo Flag y método IA + código; los dos de omisión conservan tipo Calculado y método Cálculo. El resultado externo es calculado por código: no se presenta como dos votos de IA sobre la consulta.

## Fuente y relación comprobadas

Se consulta `catalogo_productos`, mediante la herramienta OneLake ya publicada en Gateway. La relación usa el código **local**, no el regional:

```sql
FROM catalogo_productos p
LEFT JOIN catalogo_productos s
  ON s.codigo_unidad_negocio = p.codigo_unidad_negocio
 AND s.codigo_producto = p.codigo_producto_sustituto
 AND TRY_CAST(p.codigo_producto_sustituto AS BIGINT) > 0
```

Campos del origen: `codigo_producto_sustituto`, `nombre_producto_sustituto`, `sustituido`. Campos del destino: código, nombre, `activo`, `marca_propia`, presentación y unidad. El campo `sustituto` del origen no significa que tenga un sustituto declarado: se observaron relaciones válidas con ese campo en cero. La tabla `sustitucion` contiene movimientos de ventas y no se usa como catálogo de equivalencias.

| País | Unidad |
| --- | --- |
| Honduras | FA |
| El Salvador | FE |
| Guatemala | FG |
| Panamá | FP |
| Nicaragua | FV |
| Costa Rica | CR |
| México | FM |
| República Dominicana | FD |

La relación no implica inventario en sucursal. No se infiere equivalencia por ingrediente, parecido del nombre, precio ni marca. La clasificación de marca propia se obtiene del **destino**: `Marca Propia` o `Otros`. Otro valor deja esa categoría sin evaluar.

## Flujo automático y evidencia

1. El lote congela las versiones activas del catálogo y la política de sustitutos.
2. Se completan ambos modelos sobre la misma versión de la conversación. Sus listas `productos_solicitados` deben coincidir en productos identificables y presentes en mensajes del cliente. Se reutilizan sus resultados de oferta; no se agrega otra llamada de IA.
3. La misma transacción que guarda la evaluación agrega una comprobación idempotente a `substitution_verifications` (migración SQL 011).
4. El trabajador independiente consulta OneLake, con un máximo de 20 productos por conversación y 50 filas por consulta. Se despierta al terminar la evaluación y revisa la cola cada 5 segundos. Reservas de 3 minutos, renovación por producto y token de reserva impiden que un trabajador vencido sobrescriba otro resultado. Los fallos técnicos tienen hasta 3 intentos, con espera de 30 y 60 segundos.
5. Guarda país, unidad, producto solicitado, relación completa, clasificación del destino, fecha, identificador de consulta, citas y referencias exactas de evaluación. Al leer se vuelve a validar la decisión contra esa evidencia guardada.
6. La conversación y sus contadores leen resultados locales. Abrir el portal no espera una nueva consulta OneLake. El detalle permite saltar al mensaje, ver la referencia de consulta y usar la revisión humana existente. Una refutación conserva la evidencia original.

Una comprobación solo corresponde a su conversación, documento, país, hash de contenido, lote, par exacto de evaluaciones, versión de catálogo y política. No reutiliza evidencia obsoleta. Los nuevos resultados invalidan el resumen en caché.

## Condiciones de decisión

- Un único producto origen activo y una relación inequívoca son obligatorios. Múltiples presentaciones, respuesta truncada, destino inactivo/duplicado, otro país, relación consigo mismo o código/nombre contradictorios dejan `No evaluado`.
- Ausencia declarada válida: código de sustituto `0`, nombre vacío, `sustituido = no` y ningún destino. Los cuatro resultados son cero para ese producto. Código cero con `sustituido = si` es inconsistente, no ausencia.
- Una oferta se verifica cuando ambos modelos la detectan y sus citas originales pertenecen al asistente después de la solicitud, identifican el sustituto declarado por nombre completo o código explícito y expresan una oferta afirmativa. Oferta ambigua o no coincidente queda sin evaluar; no se acusa automáticamente de ofrecer un producto incorrecto.
- Para confirmar omisión se requiere conversación cerrada, sin contenido multimedia no evaluado ni emisores desconocidos, acuerdo negativo de ambos modelos y ausencia de menciones parciales del destino. Una contradicción entre oferta general y oferta de marca propia tampoco confirma omisión.
- Una conversación con varios productos se marca si hay al menos un caso confirmado. Un resultado global cero requiere cobertura completa de los productos acordados. Las ofertas globales de los modelos no prueban por sí solas la omisión individual de otro producto.
- Consultas fallidas, país sin configurar, falta de acuerdo o falta de producto identificable conservan un motivo visible, sin generar una ausencia falsa.

## Evidencia de la exploración real

Consultas de solo lectura realizadas desde ManagerAgents el 8 de diciembre de 2026. No se enviaron conversaciones de clientes.

| Unidad | Productos activos | Con relación declarada | Destino único activo | De ellos, marca propia |
| --- | ---: | ---: | ---: | ---: |
| CR | 6,439 | 551 | 551 | 487 |
| FA | 10,017 | 1,269 | 1,269 | 1,231 |
| FD | 12,616 | 42 | 40 | 0 |
| FE | 7,386 | 959 | 926 | 741 |
| FG | 7,628 | 545 | 521 | 521 |
| FM | 8,643 | 469 | 466 | 0 |
| FP | 6,498 | 377 | 375 | 65 |
| FV | 5,224 | 763 | 759 | 697 |

Cobertura: solicitud `f6cab42a-a853-40ad-9791-fd5307f727b1` (4.818 s). Estas cifras comprueban la relación; no equivalen a casos evaluados ni a todos los requisitos de publicación del flag.

La consulta exacta de implementación, solicitud `d1fa188b-f781-40c7-9af7-5e1ea3c950dd` (4.398 s), encontró en FA el producto local 2325 y su destino declarado 25321, activo, clasificado `Marca Propia`. La búsqueda abreviada del mismo producto devolvió tres variantes (`43eb9665-b5c0-4f79-bd3d-ab4e5ad809ad`), demostrando por qué no debe seleccionarse el primer resultado.

La consulta `7fd917eb-a154-44fa-ba33-98c5979caad5` encontró 59,440 registros activos con ausencia declarada consistente y 36 con código cero, nombre vacío y `sustituido = si`. Estos últimos quedan sin evaluar hasta corregir la fuente.

## Activación y límites

La migración activa y versiona los cuatro registros una sola vez, conserva el historial y respeta posteriores inactivaciones manuales. Aplica a nuevos lotes creados con esta política; no modifica evaluaciones históricas ni inicia un reproceso masivo. Un lote ya iniciado mantiene su catálogo congelado.

La consulta usa catálogo actual, sin garantías históricas o de existencias por sucursal. El reconocimiento de oferta es conservador: abreviaturas, citas incompletas o contenido multimedia pueden requerir revisión humana. No se cambian horarios, cuotas ni pausas de automatización.
