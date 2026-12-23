# QA intensivo - Pulso · Ingreso con código

## Resumen ejecutivo

El acceso principal usa un código de correo y conserva **Usar contraseña**. La compilación y las pruebas locales cubren cuentas propias y cuentas de Somos3C sin contraseña. La verificación del directorio real fue de solo lectura. No se inició sesión con cuentas reales ni se enviaron códigos a sus titulares.

## Estado general

| Área | Estado | Comentario |
|---|---|---|
| API y permisos | Aprobado | Se valida el origen, el correo, la autorización y el consumo único. El código vence en cinco minutos. |
| Interfaz | Aprobado | Chrome a 1366, 390 y 320 px. Se probaron la entrada a Resumen y la recarga de sesión. |
| Datos | Aprobado | Se verificó el correo de las 23 cuentas activas del 23 de diciembre de 2026. Las 15 de Somos tenían correo institucional único. |
| Correo | Pendiente de recepción real | TD confirmó la conexión SMTP. Se simularon aceptación, rechazo, excepción y respuesta tardía del envío. |
| Compilación | Aprobado | Vite conserva el aviso de tamaño de paquete. No se agregaron dependencias. |

## Bugs por categoría

| ID | Categoría | Severidad | Hallazgo | Impacto | Evidencia | Recomendación |
|---|---|---|---|---|---|---|
| OTP-01 | Funcionalidad | Alta, corregida | Una cuenta activa de Somos sin clave no podía usar la recuperación local. | Bloqueaba el ingreso. | `api/test/otp-login.test.js` | Usar el correo institucional para entrar con código. |
| OTP-02 | Interfaz móvil | Media, corregida | El texto inicial ocupaba casi toda la pantalla y unía dos palabras. | Las acciones quedaban debajo del primer pliegue. | Prueba en Chrome a 320 y 390 px. | Se priorizó el formulario en pantallas pequeñas. |
| OTP-03 | Rutas | Media, corregida | Express rechazaba el archivo de entrada en una carpeta local oculta. | Impedía abrir rutas internas en ese entorno. | `web/test/server.test.js` | Se sirve el archivo fijo desde la raíz de la compilación. |

## QA checklist

- [x] Compilar con `npm --prefix web run build`. Ejecutar las pruebas de `api` y `web`.
- [x] Verificar la respuesta uniforme para correos desconocidos, alias, cuentas inactivas, permisos ausentes y reenvíos inmediatos.
- [x] Comprobar el vencimiento, los cinco intentos, la sustitución del código, el rechazo de solicitudes simultáneas duplicadas y la revocación del permiso.
- [x] Simular un código con cero inicial. Comprobar que solo viaje en el cuerpo de la solicitud y que no aparezca en la URL o en Accesos.
- [x] Probar con Chrome la aplicación compilada, el proxy web y la API local en `/pulsoAtom`. Usar un correo de prueba en memoria, fallar un intento, reenviar después de un minuto con reloj simulado, iniciar sesión y recargar Resumen.
- [x] Probar la alternativa con contraseña, el regreso desde la recuperación y el estado de envío para administradores.
- [ ] Confirmar después de publicar que el titular de una cuenta de prueba autorizada recibe el código y entra a Pulso.

## Prompts para corregir con Codex

Si se reporta una incidencia de entrega, usar esta instrucción de diagnóstico.

> Revisa el último estado de envío del código en Accesos y la hora del intento. Comprueba la disponibilidad de TD y la coincidencia del correo con la identidad habilitada. Distingue una solicitud sin envío, un fallo del servicio y una aceptación sin recepción confirmada. Preserva la respuesta pública genérica. No consultes ni registres el código. Mantén las rutas bajo /pulsoAtom y comprueba las pruebas de acceso antes de proponer cambios.

## Criterio de salida

El código debe pasar la compilación y las suites de API y web. En el entorno publicado, validar la recepción con una cuenta autorizada. **Aceptado por el servicio de correo** indica que TD aceptó la petición. La recepción solo queda confirmada cuando el titular obtiene el mensaje. Si falla, revisar el estado y la hora en **Accesos** y mantener la entrada con contraseña para quienes ya la tengan.
