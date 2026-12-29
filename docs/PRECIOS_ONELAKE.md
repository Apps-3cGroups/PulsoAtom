# Comparación automática con el precio actual

## Alcance acordado

El indicador de fase 2 `asistente_dio_info_incorrecta` compara precios explícitos del asistente humano o bot contra el precio final calculado a partir de `catalogo_productos.precio_producto` de OneLake. Se usa la referencia actual del país para todas sus sucursales. La referencia puede haber cambiado desde la conversación. El módulo de horarios mantiene su propia evidencia para el mismo indicador.

OneLake entrega una base y dos indicadores, sin una tarifa explícita. Pulso conserva el valor original. Solo compara automáticamente estos casos cuando `admite_isv_tercera = 0`.

- Con `impuesto_obligatorio = 0`, se usa el precio publicado por OneLake sin recargo.
- Con `impuesto_obligatorio = 1`, solo Guatemala (FG) tiene una regla habilitada. Se calcula el IVA general del 12 % y se redondea una vez al centavo. Es un cálculo de Pulso. La tarifa se contrastó con la [SAT](https://portal.sat.gob.gt/portal/descarga/1817/orientacion-legal-y-derechos-de-contribuyentes/11584/regimen-del-pequeno-contribuyente.pdf#page=17) y la base y el total con [FarmaValue](https://www.farmavalue.com/gt/products/5082-postinor-15-mg-1-tableta).
- Los demás casos quedan sin evaluar hasta confirmar el precio final. Las promociones se excluyen. Las cifras de ventas y sustituciones no se usan como precios vigentes.

Desde la API, `node scripts/reconcile-final-prices.js --capture` consulta los códigos vigentes y guarda la referencia en la tabla privada de la migración 016. El retroactivo exige una referencia de menos de una hora. `node scripts/reconcile-final-prices.js <id>` simula el lote y devuelve su huella. Con `--apply <huella>` confirma el mismo lote en una transacción. Se conserva la decisión previa en `priceCorrection`. Los mensajes, referencias operativas, versiones de evaluación, evidencias originales y horarios se mantienen intactos.

Ambos importes se redondean a dos decimales con aritmética decimal. Una diferencia absoluta superior a 0.01 de la moneda local activa el flag; 0.01 exacto está dentro de tolerancia. No se recalculan precios por tableta, caja o frasco usando factores de fraccionamiento.

| País | Unidad OneLake | Moneda |
|---|---|---|
| Honduras | FA | HNL |
| El Salvador | FE | USD |
| Guatemala | FG | GTQ |
| Panamá | FP | USD |
| Nicaragua | FV | NIO |
| Costa Rica | CR | CRC |
| México | FM | MXN |
| República Dominicana | FD | DOP |

## Proceso

1. Una nueva evaluación operacional congela el catálogo y la versión de la política. Los dos modelos existentes identifican `productos_solicitados`; no se añade otra llamada a IA.
2. Al completarse el par local, una transacción guarda los resultados y una tarea única en `price_verifications`. Se exige la misma versión del contenido de Atom.
3. Un trabajador independiente recoge la tarea inmediatamente o en su siguiente ciclo de cinco segundos. Revalida conversación, evaluación, país y contenido antes de consultar.
4. Se extraen importes explícitos de mensajes del asistente. El nombre debe estar identificado por ambos modelos y respaldado por el texto. La consulta usa únicamente el catálogo activo de la unidad del país.
5. Solo una coincidencia inequívoca de producto, concentración, presentación y cantidad permite comparar. Ambigüedad, cero, ausencia, truncamiento o fallo técnico producen **No evaluado**, con explicación. Una conversación con al menos una diferencia demostrada activa el flag; un resultado sin diferencias requiere que todos los importes candidatos sean comprobables.
6. Se guarda evidencia: mensaje y cita, producto, presentación, precio informado, precio actual, diferencia, moneda, fecha y referencia de consulta. El checklist y los contadores leen esta evidencia local.
7. La evaluación permite consultar la evidencia, saltar al mensaje y realizar la revisión humana existente. Refutar el flag conserva la comparación original.

Abrir una conversación no consulta OneLake. El proceso no espera 48 horas ni depende de los vínculos de asesores FAP. La verificación de faltantes sigue funcionando por separado.

## Límites y recuperación

- Esta primera versión analiza texto explícito. No deduce importes de imágenes, audios, teléfonos, dosis, totales, envíos, descuentos ni alternativas.
- No usa coincidencias aproximadas para escoger entre productos. Nombres discordantes entre modelos, presentaciones desconocidas, múltiples opciones o cantidades no identificadas quedan sin evaluar.
- Hasta 30 importes candidatos por conversación; máximo 30 productos por consulta. Una respuesta truncada no permite un resultado concluyente.
- El trabajador procesa una conversación a la vez, reutiliza cada consulta de producto dentro de esa conversación y renueva su reserva antes de cada importe. La reserva dura tres minutos; su token evita que una ejecución vencida sobrescriba otra.
- Los fallos técnicos permiten hasta tres intentos con espera creciente. La cola persiste al reiniciar el servicio. Agotados los intentos, el resultado sigue sin evaluar.
- El catálogo se activa una vez mediante una migración auditada. Las inactivaciones posteriores se respetan y las evaluaciones previas conservan su versión.
- Aplica a trabajos creados después del despliegue con el flag activo. No se encola automáticamente el histórico ni se modifica un trabajo ya iniciado con el catálogo anterior.

## Operación

La migración SQL `010_price_verifications.sql` es aditiva. El arranque de la API activa el catálogo antes de iniciar los trabajadores y la programación. Se usan el gateway y las credenciales de servidor existentes; no hay credenciales nuevas en el navegador.

El estado de la cola puede consultarse agrupando `completed_at`, `attempts` y los campos `status`/`reason` del JSON `result`. Para desactivar futuras verificaciones se inactiva la variable desde Catálogo; una tarea ya creada conserva su contrato congelado. No se requiere una modificación del workflow de despliegue.
