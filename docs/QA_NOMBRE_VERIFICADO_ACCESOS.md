# Checklist QA: nombre verificado en Accesos

Alcance: presentación del nombre de una cuenta existente cuyo correo confirmó el administrador. La identidad externa y sus restricciones siguen siendo la autoridad para autenticación. El campo interno `displayNameOverride` corrige únicamente la presentación y no se acepta en los formularios públicos de acceso.

## 1. Flujo completo y consistencia funcional

- Estado: cumple
  Criticidad: media
  Hallazgo: el nombre verificado permanece en ingreso, sesión y listado después de dos ingresos con nombres de origen distintos.
  Evidencia: regresión en `api/test/access-accounts.test.js`.
  Comportamiento esperado: encontrar la misma cuenta por su nombre confirmado y correo.
  Recomendación: usar correcciones únicamente después de confirmar identidad; conservar auditoría y respaldo.

## 2. Catálogo, botones, tablas y modales

- Estado: cumple
  Criticidad: media
  Hallazgo: Accesos mantiene agregar, editar, inactivar y tabla en la misma pantalla; la búsqueda filtra por nombre o correo. La cuenta activa de supervisor conserva Editar e Inactivar para el administrador.
  Evidencia: pantalla productiva `/pulsoAtom/accesos` y `web/src/pages/Access.jsx`; no se modifica el frontend.
  Comportamiento esperado: conservar acciones y estado del registro al corregir su etiqueta.
  Recomendación: recargar la pantalla después de una corrección administrativa externa.

## 3. Formularios, permisos y robustez

- Estado: cumple
  Criticidad: critica
  Hallazgo: la corrección de presentación conserva ID, proveedor Somos, rol, historial y comprobaciones de contraseña/estado de origen; un supervisor sigue sin acceso a administración.
  Evidencia: regresión con credencial incorrecta, origen inactivo, `/auth/me` y `/access/users`; 891 pruebas de API aprobadas.
  Comportamiento esperado: ninguna ampliación de permisos ni cambio de credenciales por corregir el nombre.
  Recomendación: no usar el nombre mostrado como identificador de autenticación.

## 4. Navegación, textos, estados y aspecto visual

- Estado: revisar
  Criticidad: menor
  Hallazgo: sin cambios de rutas, formularios, mensajes, estilos o navegación. Validación visual posterior al cambio de datos pendiente al redactar esta revisión.
  Evidencia: diff limitado a presentación de usuarios en la API y prueba de regresión.
  Comportamiento esperado: mismo diseño y acciones; únicamente cambia el nombre de la cuenta confirmada.
  Recomendación: verificar búsqueda y modal Editar en producción tras recargar. El resto de categorías visuales no se modifica en este alcance.

## Resumen ejecutivo

Las 891 pruebas de API pasan. La regresión cubre la persistencia del nombre visible al sincronizar Somos y la conservación de permisos.

## Hallazgos criticos

Sin hallazgos críticos confirmados en la corrección. La fuente puede seguir mostrando un nombre distinto, por lo que se conserva por separado la corrección confirmada.

## Riesgos funcionales

El nombre verificado requiere confirmación administrativa; nunca debe inferirse solo de una coincidencia de nombres. No modifica datos en Somos ni identifica otra cuenta.

## Desviaciones visuales

No se modifican componentes visuales. La comprobación posterior al cambio se realiza con búsqueda por nombre y correo.

## Recomendaciones prioritarias antes de liberar a produccion

Conservar respaldo de la cuenta y auditoría de la confirmación. Verificar el listado productivo después del despliegue; no cambiar el rol al corregir el nombre.
