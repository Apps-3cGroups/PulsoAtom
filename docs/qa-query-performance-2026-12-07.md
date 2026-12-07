# Consultas del portal — 7 de diciembre de 2026

Abrir una conversación usaba la lectura completa de Pulso y Atom: incluía otras conversaciones, evaluaciones, intentos y auditorías. El usuario midió 101 segundos al abrir la conversación 28523.

El detalle ahora lee exclusivamente el documento vigente y las evaluaciones, tareas, revisiones y verificaciones FA asociadas a ese identificador. Mantiene las evidencias completas y la auditoría de exposición. Cada apertura vuelve a comprobar el origen; no se introdujo una caché temporal de respuestas del detalle.

Histórico, Búsqueda y Activas utilizan proyecciones compactas. La búsqueda textual filtra mensajes en MySQL y conserva la normalización, el primer fragmento coincidente y la identificación de su autor. El comparativo usa fechas de ejecución para seleccionar las conversaciones necesarias y conserva los complementos históricos, países y opciones de modelos.

Catálogo, configuración local, directorio de modelos, seguimiento de evaluaciones e intentos por ejecución tienen lecturas específicas. Las respuestas de detalle y listados negocian gzip. La migración aditiva `009_portal_query_indexes.sql` crea índices de cobertura sin bloqueo de escrituras y mantiene una ruta compatible durante el despliegue.

## Medición contra las bases reales

Tiempos de lectura y construcción de vistas desde el entorno de desarrollo, sin iniciar evaluaciones ni registrar exposiciones. Primera y segunda consulta en el mismo proceso; no equivalen al tiempo total del navegador.

| Consulta | Primera | Segunda |
|---|---:|---:|
| Detalle 28523 | 1,565 s | 1,000 s |
| Inicio del portal | 0,957 s | 0,796 s |
| Catálogo | 0,264 s | 0,229 s |
| Directorio de modelos | 0,448 s | 0,278 s |
| Seguimiento de evaluaciones | 0,700 s | 0,535 s |
| Histórico PA, 02/12, 171 conversaciones | 2,144 s | 1,110 s |
| Búsqueda «Xirmen» en ese período | 1,041 s | 1,033 s |

El directorio sin el nuevo índice tardaba 31,133 s y recorría 14.183 evaluaciones; el índice conserva las cinco identidades distintas y su primer registro histórico. El monitor previo a los índices tardaba 9,314 s. La lectura antigua completa de diagnóstico se detuvo después de varios minutos para no seguir transfiriendo el histórico completo; no se usa ese intento como una medida final comparable.

## Verificación

- Igualdad exacta del detalle 28523 entre la lectura puntual y el contexto completo de su día, incluidos mensajes, modelos, flags y evidencia.
- Igualdad exacta de resultados y orden para las 171 conversaciones de Panamá del 02/12.
- Igualdad exacta de la búsqueda de Xirmen, incluido el mensaje coincidente.
- Pruebas de API: 801/801; pruebas específicas de consultas: 6/6, incluyendo un caso adicional del comparativo por fechas de ejecución.
- Índice de identidad comprobado en una tabla temporal real con 17 casos: valores ausentes, nulos, vacíos, mayúsculas, espacios y configuraciones diferentes.
- Índices aplicados en línea. No se modificaron conversaciones, respuestas de los modelos ni dictámenes humanos.

Reproducción con las variables habituales de conexión del API:

```sh
node api/scripts/benchmark-portal-queries.js --conversation=28523 --from=2026-12-02 --to=2026-12-02 --countries=PA --search=Xirmen
```

Las selecciones guardadas conservan la validación completa de su manifiesto. Las consultas a servicios externos (Gateway/OneLake) siguen dependiendo del tiempo de respuesta de esos servicios.
