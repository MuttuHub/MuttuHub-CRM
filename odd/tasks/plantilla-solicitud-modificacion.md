# 3.14 — Subir la plantilla en un proyecto en ejecución arma una solicitud de modificación

Feature nueva (docs/pendientes.md:46). Hoy una plantilla solo se puede subir en BORRADOR y escribe directo (`src/app/api/v1/projects/[id]/import/route.ts`, PR #256). En ejecución la estructura está congelada: todo cambio posterior se pide como **solicitud de modificación**, se aprueba y produce una **versión nueva** (`docs/proceso-proyectos-desde-cero.md:85`).

## Specs

S1 — **Alcance: la plantilla no escribe, propone.** Subir una plantilla a un proyecto EN_EJECUCION no toca la estructura: arma una solicitud de modificación visible en el Historial y aprobable por la misma vía que las demás. Su diferencia **agrega y quita**: objetivos, actividades, entregables, indicadores y rubros pueden aparecer y desaparecer, además de cambiar valores. Fuente: L3 («Estructura completa (agregar y quitar)»).

S2 — **Reglas: se validan al aprobar, todas.** La solicitud no se aprueba si el resultado viola una regla RF-28 (mes pasado, asignación por debajo de lo ejecutado, semanas inválidas, fechas fuera de rango, traslado que cambia el total, programación descuadrada). Se revalidan bajo el lock con las funciones puras que ya existen y el error dice cuál regla falló y en qué clave. Fuente: L4 («Todas las reglas RF-28, validadas al aprobar»).

S3 — **Quién: la pide un miembro, la aprueba otro ADM/GER.** Cualquier miembro del proyecto (COORDINADOR o COLABORADOR activo) puede subir la plantilla y armar la solicitud. La decide un ADM/GER **distinto de quien la pidió**: nadie aprueba su propia solicitud. Fuente: L5.

S4 — **Aprobada ⇒ versión nueva con lo que la plantilla puede tocar.** Aprobar crea la versión `vigente + 1` con snapshot inmutable, como hoy. El snapshot de esta versión incluye lo que la plantilla crea y quita —objetivos, líneas estratégicas y municipios—, no solo los valores que ya congelaba v1. Fuente: L2 («diferencias validadas, aprobación, versión nueva»), L3.

S5 — **Las otras solicitudes no se tocan.** Al aprobar la versión de la plantilla, las demás solicitudes pendientes del proyecto siguen pendientes. Si alguien intenta aprobarlas después, el sistema avisa que la versión base cambió y que hay que rehacerlas (comportamiento actual de solicitud vencida). Fuente: L6.

S6 — **BORRADOR no cambia.** En un proyecto en BORRADOR la importación sigue escribiendo directo con la vista previa de PR #256; no arma solicitudes. El corte es el estado del proyecto, no el rol. Fuente: L2, `odd/tasks/reimportar-plantilla.md` S6.

## Tasks

| ID | Qué | Specs | Ruta | Commit |
| --- | --- | --- | --- | --- |
| T1 | Migración `TipoModificacion.PLANTILLA`; snapshot v2 (objetivos, líneas, municipios) con lectura compatible de v1; plan puro de cambios crear/actualizar/quitar con pruebas | S1, S4 | inline | `872bfe23` |
| T2 | `/import` en EN_EJECUCION arma la solicitud y no escribe (202 con la solicitud); BORRADOR intacto | S1, S6 | inline | `a0febcbb` |
| T3 | Aprobación: aplicar crear/quitar/actualizar bajo lock, revalidar RF-28, snapshot v2 y auditoría | S1, S2, S4 | inline | `dc0e1035` (reglas puras), `08f00841` (aprobación), `da49d5c6` (padre inexistente y regla de regresión) |
| T4 | UI: subir plantilla en ejecución, vista de diferencias por hoja, separación solicitante/aprobador, aviso de versión base cambiada | S3, S5 | inline | `59ec9d18` (UI), `ff00a2bc` (descarga en ejecución), `cbe586f1` (ida y vuelta sin cambios) |
| T5 | OpenAPI, guía de uso, proceso y bitácora (la fila de `docs/pendientes.md` se mueve al cerrar, después del merge) | S1–S6 | inline | `16277475` (guía, proceso y OpenAPI), `058a0ee0` (comparación con los tres elementos nuevos) |

## Log

L1 — 2026-12-09, usuario: «dale con las 3 en orden» (ítem 3 = siguiente feature; se toma 3.14, el primero de la lista).

L2 — Origen de la feature, `docs/pendientes.md:46`, verbatim: «Feature nueva: en un proyecto en ejecución, subir la plantilla arma una solicitud de modificación (diferencias validadas, aprobación, versión nueva) en vez de escribir directo. Decidido 2026-12-01 («dale esta bien»)».

L3 — 2026-12-09, respuesta 1: «Estructura completa (agregar y quitar)».

L4 — 2026-12-09, respuesta 2: «Todas las reglas RF-28, validadas al aprobar».

L5 — 2026-12-09, respuesta 3: «Miembros suben, aprueba otro ADM/GER externo al proyecto».

L6 — 2026-12-09, respuesta 4: «Siguen pendientes y avisan al aprobar».

L7 — 2026-12-09, mapa del código (exploración): las piezas de solicitud y versión ya existen — `SolicitudModificacion`, `VersionProyecto` y los enums en `prisma/schema.prisma:1476-1534`; gates en `src/lib/api/modificaciones.ts:86,120`; reglas puras y `CAMPOS_PERMITIDOS` en `src/lib/proyectos/modificaciones.ts:24-64` con D7 («nothing is added or removed»); snapshot v1 en `src/lib/proyectos/versiones.ts:8-32` (sin objetivos, líneas ni municipios); la importación exige BORRADOR en `src/lib/api/estructura.ts:52` y escribe con `importarPlantilla` (`src/lib/api/plantilla-import.ts`), incluidos `proyectoLinea`/`proyectoMunicipio` (:955-959). Lo que falta es la diferencia con alta y baja, el snapshot que la congele y la rama EN_EJECUCION de la ruta.

L8 — T1, snapshot con estructura: el snapshot pasa a v2 con objetivos, líneas estratégicas y municipios; una v1 guardada se lee con esas listas ausentes, para que una versión vieja no muestre altas falsas. La aprobación compara lo calculado con lo releído bajo el lock; para que esa invariante siga valiendo en las solicitudes manuales, `applyModificacion` lleva las tres listas sin tocarlas y ambos lados serializan igual.

L9 — T1, tipo `PLANTILLA`: la solicitud se arma con la diferencia del archivo, no con el formulario manual, así que `CAMPOS_PERMITIDOS.PLANTILLA` queda vacío y `POST /modifications` no acepta ese tipo; solo lo crea la subida de la plantilla.

L10 — T2, V-02 acepta dos estados: la ruta y V-02 leen la misma lista (`BORRADOR`, `EN_EJECUCION`) por `estadosAceptados`, en vez de pasarle al validador un contexto que dijera BORRADOR cuando el proyecto está en ejecución.

L11 — T2, el archivo es la estructura completa: en ejecución no se conserva nada que el archivo omita (a diferencia de la reimportación en BORRADOR); lo omitido se propone quitar (L3) y la validación corre sobre el Excel solo, sin `existente`. Nada se borra hasta aprobar.

L12 — T3c, `PADRE_INEXISTENTE` y regla de regresión: una revisión independiente encontró que una fila creada o movida podía colgar de un padre que no existe ni se crea, y que un plan era rechazado por defectos que el proyecto ya traía (semanas fuera de rango, total descuadrado). Se agregó `PADRE_INEXISTENTE`, y las reglas que juzgan un estado comparan antes contra después: bloquea solo el error que el plan introduce o cambia, no el heredado.

L13 — T3b, quien pide no aprueba (S3, L5): la aprobación de una solicitud `PLANTILLA` responde 403 si quien aprueba es quien la pidió; la UI oculta «Aprobar» y explica por qué. Los demás tipos conservan su regla.

L14 — T4b, decisión de la PO: la descarga de la plantilla se permite también en ejecución, porque quien propone necesita el archivo para editarlo. Se arma con la estructura viva, nunca con la foto de una versión.

L15 — T4c, filas inexpresables: descargar y volver a subir sin tocar proponía quitar líneas que el archivo no puede expresar (rubro deshabilitado o suspendido, línea sin actividad, línea de una actividad ya quitada). Esas líneas se llevan sin cambios al resultado, con su monto en el total, y la ruta descarta solo sus filas que vuelven intactas; una editada se sigue validando y rechazando. No deben convertirse en bajas: nadie puede conservarlas en un archivo.

L16 — Cierre: #266 mergeado como `8fc0a8ae` con el CI en verde (build, unit con las invariantes de base, e2e y Vercel). `docs/pendientes.md` mueve 3.14 a «Hecho» y el corte queda en `8fc0a8ae`. Queda abierto, para probar contra base real, que el snapshot releído salga idéntico byte a byte a `aplicarPlan` y la reutilización de una línea a $0 frente al índice único parcial; y sin prueba con un Excel real, donde un código como `1.10` puede volverse `1.1` y partir una línea en quitar más crear.
