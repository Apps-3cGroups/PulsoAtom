# Tarea para el portal de chat — flags automáticos

Integrar Pulso en las conversaciones en vivo del portal, conservando su autenticación, permisos, rutas y componentes. El alcance es la detección automática de flags mientras avanza la conversación. Pulso implementa recepción de instantáneas, evaluación automática mediante los perfiles existentes Clef y Gemma vía Gateway, cola persistente y feed de cambios. El flag automático requiere consenso de ambos; mostrar discrepancias y fallos como pendientes. Mientras el lote nocturno ocupa los modelos, el chat se guarda y su análisis espera; el panel debe mostrar esa espera. Los flags manuales quedan fuera de esta etapa; no agregar formularios de levantamiento, refutación ni reversión.

## Material que debe estar disponible

- `INTEGRACION_CHAT_EN_VIVO.md`: contrato y reglas completas.
- `openapi-pulso-live.json`: especificación importable.
- `examples/pulso-live-client.mjs`: cliente para el backend Node.js, sin dependencias.
- URL de Pulso desplegado, token de integración configurado en el entorno del backend y usuarios con acceso activo en Pulso. El token no debe pegarse en instrucciones ni versionarse.

## Instrucciones de implementación

1. Inspeccionar cómo se guardan los mensajes, identificadores, actores, cierres y correcciones del chat; cómo se autentica al usuario y cómo se distribuyen los cambios al navegador. Identificar el punto de integración con el código existente antes de editar.
2. Implementar un adaptador a `POST /live/conversations`. Enviar la conversación completa actualizada con revisión creciente y estable por chat. No depender de una importación histórica de Atom ni enviar solo el último mensaje.
3. Guardar la revisión y un outbox con UUID y cuerpo inmutable junto con el cambio del chat. Reintentar desde el outbox con el mismo UUID/cuerpo. Guardar `pulsoConversationId` al recibir la respuesta. Una falla de Pulso no debe impedir enviar o recibir mensajes del chat.
4. Copiar/adaptar el cliente al backend. Configurar `PULSO_API_BASE_URL` y `PULSO_API_TOKEN` como secretos del servidor. Resolver `X-Pulso-User-Id` a partir de la sesión, nunca de un campo libre del navegador.
5. Crear rutas protegidas del propio portal para consultar los flags automáticos. Verificar permisos sobre el chat y resolver la identidad de quien ve el panel. El análisis se inicia con los mensajes y no requiere una acción humana.
6. Consumir `/live/changes` con una consulta compartida por backend y un cursor persistido. Procesar cada página antes de guardar el siguiente cursor. Distribuir invalidaciones a las salas autorizadas del chat; el navegador consulta los flags actualizados mediante su backend. Manejar reconexiones y cursores expirados como indica la guía.
7. Añadir un panel o botón “Pulso” de consulta dentro del chat con contadores, flags automáticos y evidencia que navegue al mensaje. Mostrar “Provisional”, “Analizando”, “Actualizando”, fallos o pendientes según corresponda. No mostrar “sin flags” cuando falta evaluación o hay variables pendientes.
8. Incorporar el cierre y la reapertura al adaptador. El cierre debe enviar `completed=true` y `closedAt`, con una nueva revisión.
9. Probar el recorrido completo con un entorno de Pulso habilitado y datos de prueba. Cubrir duplicados, mensajes concurrentes, desconexión de red, detección sin intervención humana, corrección de mensajes, cierre y acceso entre usuarios/países.

## Entrega esperada

- Flujo funcional de mensaje → análisis automático de Pulso → actualización del panel con flags y evidencia.
- Outbox y cursor persistentes, con reintentos acotados y errores visibles.
- Configuración documentada, sin secretos en el frontend o repositorio.
- Evidencia de pruebas y cualquier requisito de despliegue del portal consumidor.

El lado Pulso debe tener aplicada la migración `009_live_integration.sql`, `PULSO_LIVE_ENABLED=true`, el token/scopes/países configurados y los modelos habilitados para la parte automática. La credencial de esta etapa incluye `catalog:read`, `flags:read`, `live:write` y `evaluations:write`, sin `reviews:write`.
