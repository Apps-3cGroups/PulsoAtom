# Flags automáticos directamente en el portal de chat

El backend del chat llama a Gemini, conserva los resultados en su propia base y actualiza su interfaz mediante su canal de eventos existente. Pulso mantiene su evaluación histórica con Clef y Gemma. No se intercambian mensajes, resultados ni identidades mediante las antiguas APIs de integración.

## Orden de trabajo

1. Fusionar el PR que retira la integración por API de Pulso y esperar el despliegue. Se eliminan recepción, consultas externas, feed, autenticación entre portales y trabajador en vivo. Las APIs internas del portal y las integraciones TD existentes se conservan.
2. Quitar de la configuración de Pulso `PULSO_INTEGRATION_CLIENTS` y todas las variables `PULSO_LIVE_*`; del backend del chat, quitar `PULSO_API_TOKEN` y `PULSO_API_BASE_URL`. Hasta desplegar la retirada, se puede desactivar con `PULSO_LIVE_ENABLED=false` y `PULSO_INTEGRATION_CLIENTS=[]`, aplicando el reinicio habitual.
3. Incorporar al repositorio del chat el módulo de Gemini y el catálogo versionado del paquete `gemini-flags-directo.zip`. La clave de Gemini se configura únicamente en su backend.
4. Implementar allí la cola, persistencia por revisión, permisos del propio chat y panel de flags. Las instrucciones del paquete detallan el contrato y las pruebas.
5. Tras confirmar la retirada desplegada, respaldar y eliminar las cinco tablas `live_*` de Pulso con el script de mantenimiento adjunto. No hacerlo antes: la versión anterior todavía las lee. No borrar las evaluaciones históricas ni el registro de migraciones aplicadas.

## Configuración del otro backend

```dotenv
GEMINI_API_KEY=<clave administrada en el entorno del servidor>
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta
GEMINI_TIMEOUT_MS=120000
```

El modelo indicado corresponde a la configuración probada el 2 de diciembre de 2026. Es configurable. Una prueba real con cuatro mensajes ficticios y los 62 ítems activos del catálogo detectó falta de respeto con evidencia válida, sin respuestas inválidas. Duró 7.2 segundos; es una observación aislada, no una garantía de latencia ni una validación de calidad de todos los ítems. Siete flags quedaron pendientes por contexto insuficiente.

No hacen falta credenciales de Pulso ni usuarios adicionales en Pulso para el panel del chat. El consumidor aplica sus propios permisos. Las definiciones se distribuyen como un catálogo exportado con fecha, versión por ítem y huella; cualquier cambio requiere actualizar deliberadamente ese catálogo. Así se evita modificar las reglas de manera independiente sin trazabilidad.

## Criterios de aceptación

- Un mensaje guardado programa análisis sin bloquear el envío ni requerir un botón del usuario.
- Una revisión vieja no sobrescribe el resultado de mensajes más recientes.
- Flags positivos citan mensajes existentes. Fallos, abstenciones y contexto insuficiente permanecen pendientes.
- Las reglas de conteos y tiempos se ejecutan mediante código; no se delegan innecesariamente a Gemini.
- Al cerrar se analiza la versión final. Mientras el chat está abierto, el resultado se identifica como provisional.
- Reintentos y trabajos sobreviven reinicios; se limita concurrencia y se agrupan ráfagas para controlar llamadas.
- Los flags y citas solo se entregan a usuarios autorizados para ver ese chat.
- Ninguna prueba ni ejecución de este módulo llama a Clef, Gemma o Gateway ni escribe en la base de Pulso.
