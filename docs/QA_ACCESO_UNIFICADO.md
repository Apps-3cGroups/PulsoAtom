# Checklist QA

Fecha: 9 de diciembre de 2026. Rama: `codex/acceso-unificado-pulso`.
Alcance: ingreso único, Accesos, activación y recuperación. Datos y correos de prueba simulados; no se crearon usuarios ni se enviaron mensajes en producción. Resultado final: 890/890 pruebas de API y 207/207 pruebas web aprobadas; compilación web correcta (advertencia existente de tamaño del bundle).

### 1. Flujo completo

- Estado: cumple
  Criticidad: crítica
  Hallazgo: una cuenta nueva se crea pendiente, define contraseña y entra con el mismo formulario que Somos. Las cuentas existentes mantienen sus IDs y revisiones.
  Evidencia: `api/test/access-accounts.test.js`, `web/test/login-navigation.test.js`; ingreso local y llegada a Resumen observados en navegador IAB.
  Comportamiento esperado: no elegir proveedor al ingresar.
  Recomendación: conservar el flujo unificado.

### 2. Botones y acciones

- Estado: cumple
  Criticidad: crítica
  Hallazgo: agregar, editar, inactivar, activar y generar enlace tienen acciones conectadas; no se permite retirar el propio acceso administrativo.
  Evidencia: `web/test/access-interaction.test.js`, pruebas HTTP de acceso y modal Editar observado en navegador.
  Comportamiento esperado: cada acción actualiza el usuario correspondiente.
  Recomendación: mantener los controles de permisos en servidor.

### 3. Links y navegación

- Estado: cumple
  Criticidad: crítica
  Hallazgo: ingreso exitoso lleva a Resumen; recuperación y activación conservan `/pulsoAtom`; el token viaja en fragmento y POST, no en query string.
  Evidencia: `web/test/login-navigation.test.js`, `api/test/access-accounts.test.js`; recuperación observada en navegador.
  Comportamiento esperado: enlaces de un solo uso con regreso al ingreso.
  Recomendación: configurar `PUBLIC_ORIGIN` con el origen real HTTPS del portal.

### 4. Catálogo y mantenimiento

- Estado: cumple
  Criticidad: crítica
  Hallazgo: alta, edición, activación/inactivación y listado conviven en Accesos. La tabla diferencia cuenta, rol y estado pendiente/activo/inactivo.
  Evidencia: `web/src/pages/Access.jsx`, pruebas de interacción y revisión visual de la pantalla.
  Comportamiento esperado: persistir y mostrar el resultado sin recargar el historial.
  Recomendación: conservar el correo como identificador estable; no se edita desde esta pantalla.

### 5. Formularios

- Estado: cumple
  Criticidad: media
  Hallazgo: se validan nombre, correo, rol, longitud y confirmación de contraseña; los correos se normalizan y se rechazan duplicados y alias de la misma identidad.
  Evidencia: pruebas HTTP de colisiones/concurrencia; validaciones Zod y Ant Design; formularios con IDs diferenciados.
  Comportamiento esperado: no crear cuentas duplicadas ni mostrar contraseñas en respuestas.
  Recomendación: mantener las validaciones también en servidor.

### 6. Redacción

- Estado: cumple
  Criticidad: menor
  Hallazgo: el ingreso solo dice Correo electrónico y Contraseña. El tipo de cuenta se muestra únicamente al administrador.
  Evidencia: navegador y prueba de formulario único.
  Comportamiento esperado: ingreso sin decisiones técnicas para el usuario.
  Recomendación: conservar las instrucciones de recuperación de Somos cuando corresponda.

### 7. Carga, espera y feedback

- Estado: cumple
  Criticidad: media
  Hallazgo: cada operación bloquea su propio envío y conserva otras filas operables; los fallos de guardado mantienen el último valor confirmado. Fallo de correo ofrece copia del enlace al administrador.
  Evidencia: pruebas de interacción y SMTP simulado con resultado fallido.
  Comportamiento esperado: alta pendiente visible incluso cuando falla la entrega por correo.
  Recomendación: entregar el enlace únicamente a la persona correspondiente.

### 8. Revisión visual

- Estado: cumple
  Criticidad: media
  Hallazgo: ingreso, Accesos, modal de edición y recuperación conservan los componentes y estilo del portal en escritorio.
  Evidencia: inspección visual IAB sobre vista local con datos sintéticos.
  Comportamiento esperado: controles legibles y alineados.
  Recomendación: conservar los estilos y la adaptación del formulario en una columna bajo 800 px.

- Estado: revisar
  Criticidad: menor
  Hallazgo: no se realizó inspección visual móvil en esta entrega.
  Evidencia: el recorrido visual se ejecutó en escritorio; CSS incluye adaptación móvil y scroll interno de tabla.
  Comportamiento esperado: controles accesibles también en pantallas pequeñas.
  Recomendación: revisar en un dispositivo móvil real.

### 9. Listados

- Estado: cumple
  Criticidad: media
  Hallazgo: búsqueda por nombre/correo, paginación y actualización inmediata muestran el nuevo usuario; el estado vacío ofrece una acción comprensible.
  Evidencia: prueba de alta con 11 usuarios existentes y revisión del listado.
  Comportamiento esperado: el usuario agregado queda visible.
  Recomendación: no releer conversaciones para administrar cuentas.

### 10. Modales

- Estado: cumple
  Criticidad: media
  Hallazgo: edición conserva errores y valores, permite cancelar y bloquea cierre durante envío. La inactivación y regeneración de enlace requieren confirmación.
  Evidencia: pruebas de interacción y modal inspeccionado.
  Comportamiento esperado: guardar/cancelar con feedback y sin envíos duplicados.
  Recomendación: conservar el enlace anterior invalidado al generar uno nuevo.

### 11. Consistencia funcional

- Estado: cumple
  Criticidad: crítica
  Hallazgo: cuentas inactivas no ingresan; reactivar no revive sesiones antiguas. Cambiar contraseña invalida sesiones solo al completar. Las restricciones de Somos siguen vigentes.
  Evidencia: pruebas HTTP de acceso, bloqueo, reactivación, reset y protección del administrador.
  Comportamiento esperado: permisos y estado coherentes entre servidor y pantalla.
  Recomendación: mantener la resolución de proveedor por cuenta, sin fallback por contraseña incorrecta.

### 12. Robustez general

- Estado: cumple
  Criticidad: crítica
  Hallazgo: tokens se guardan hasheados, vencen y se consumen dentro de la transacción; concurrencia no duplica altas ni reutiliza enlaces. Un cookie antiguo de Somos no impide iniciar una cuenta local si Somos falla.
  Evidencia: `api/test/access-accounts.test.js`; límite de intentos no cuenta ingresos correctos de usuarios que comparten red.
  Comportamiento esperado: sesión propia independiente de Somos y recuperación sin revelar cuentas.
  Recomendación: preservar el bloqueo transaccional de autenticación y las respuestas públicas genéricas.

### 13. Estándares adicionales

- Estado: revisar
  Criticidad: media
  Hallazgo: la entrega SMTP real depende de la configuración TD del entorno; las pruebas usaron correo simulado y validaron la alternativa de enlace manual.
  Evidencia: `api/src/services/tdMailService.js`, pruebas de éxito/fallo del envío.
  Comportamiento esperado: enviar activación por correo o informar al administrador y permitir copiar el enlace.
  Recomendación: comprobar la recepción real al dar de alta el primer usuario autorizado después del despliegue.

## Resumen ejecutivo

Implementado acceso único y administración de cuentas propias con coexistencia de Somos. No requiere nuevas tablas ni migraciones. Las cuentas locales no consultan Somos al iniciar sesión ni durante el uso. El alta verifica Somos cuando está configurado para evitar duplicar identidades.

## Hallazgos críticos

No hay hallazgos críticos confirmados pendientes. Se corrigió el bloqueo por cookies antiguas de Somos durante el ingreso local y la colisión con correos internos reservados.

## Riesgos funcionales

La comprobación de identidad durante el alta requiere disponibilidad de Somos. El correo real depende de TD; existe entrega manual del enlace. Los correos de concesiones antiguas se muestran tras su próximo ingreso, sin cambiar IDs ni autores históricos.

## Desviaciones visuales

No se detectaron desviaciones en los nuevos formularios de escritorio. La validación móvil queda pendiente.

## Recomendaciones prioritarias antes de liberar a producción

Confirmar `PUBLIC_ORIGIN` HTTPS y `COOKIE_SECURE=true`, variables existentes del portal. Integrar mediante PR y el despliegue existente. Validar recepción de correo con el primer alta autorizada; no usar cuentas compartidas. El rollback al código anterior deshabilita el ingreso de cuentas locales mientras Somos esté configurado, pero conserva sus datos.
