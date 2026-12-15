# Avisos de la revisión de #270 (3.18): importación, corrección y lecturas previas al bloqueo

`docs/pendientes.md` 3.18, fila 50. Cierra tres de los cuatro avisos no bloqueantes de la revisión nativa de #270 (linaje `review-79fa6b30a91e261f`, bitácora en `odd/tasks/carreras-gastos-members.md` L6); el cuarto, la importación sosteniendo el bloqueo durante el lote, se decide y queda documentado en S4.

## Specs

**S1** — Fila 3.18, literal: «el sobregasto de la importación usa montos de línea leídos antes del bloqueo».
El nivel de sobregasto que la importación calcula y guarda (`alerta_sobregasto`, `lote.critico`, `lote.nivel`) usa el monto asignado de la línea releído bajo el bloqueo del proyecto, no el que `cargarContextoImport` leyó antes (`gastos-import/server.ts:95`). Si la línea cambió de monto entre la lectura previa y el bloqueo, la importación decide con el monto nuevo.

**S2** — Fila 3.18, literal: «corregir una factura repartida que solo cambia metadatos responde 400 si una de sus líneas quedó en $0».
Una corrección de una factura repartida que no cambia sus repartos, montos ni rubro (solo metadatos: fecha, descripción, soporte, etc.) vuelve a aceptarse aunque una de sus líneas tenga monto asignado $0, como antes de #270. Una corrección que sí cambia repartos, montos o rubro sobre una línea en $0 sigue rechazándose con el mensaje de rubro sin asignar.

**S3** — Fila 3.18, literal: «el `rubro_id` de la línea y el cierre de la actividad se siguen leyendo antes del bloqueo».
Los tres escritores de gasto (alta, importación y corrección) deciden el rubro de la línea (para el rechazo por rubro deshabilitado y para la cabecera y el registro de auditoría) y si la actividad está cerrada (`rechazarGastosCerrados`) con datos releídos bajo el bloqueo del proyecto. Si el rubro o el cierre cambian entre la lectura previa y el bloqueo, manda lo leído bajo el bloqueo.

**S4** — Fila 3.18, literal: «la importación sostiene el bloqueo del proyecto durante todo el lote».
Se mantiene: la importación es una sola transacción todo-o-nada (contrato declarado en `import/route.ts:6-8`) con hasta `MAX_FILAS_GASTOS = 200` filas (`gastos-import/parse.ts:44`), así que el bloqueo del proyecto dura el lote. No se parte la transacción ni se agrega otro mecanismo; la decisión queda registrada y la fila 3.18 lo dice al cerrarse.

**S5** — Convención de la unidad anterior: el bloqueo es `lockProyecto` (`lockProyectoBorrador`/`bloqueoEjecucionWrite`), se toma primero, y las reglas de rubro deshabilitado y línea sin monto asignado siguen siendo `rechazoPorRubroDeshabilitado` y `RUBRO_SIN_ASIGNADO_MESSAGE` (`src/lib/api/gastos.ts:49`).

## Tasks

| ID | Spec | Ruta | Commit |
|---|---|---|---|
| T1 | S1, S5 | Importación: el sobregasto se decide con la línea releída bajo el bloqueo | — · `545c4616` |
| T2 | S2, S5 | Corrección: un cambio solo de metadatos no revalida montos asignados | — · `82920118` |
| T3 | S3, S5 | Alta, importación y corrección: rubro y cierre de actividad releídos bajo el bloqueo | — · `545c4616` (importación), `82920118` (alta y corrección) |
| T4 | S1–S4 | Chequeos, revisión y cierre de la fila 3.18 en `docs/pendientes.md` | inline · PR #272 · cierre en `docs/pendientes.md` |

## Log

- **L1** (2026-12-15) — Pedido del usuario, literal: «dale, y sigue con los demás pendientes por prioridad», después de mergear #271 (fila 3.18). Prioridad heredada del 2026-12-10: primero lo que produce datos equivocados. El aviso del 400 en la corrección de metadatos es además una regresión de #270.
- **L2** (2026-12-15) — Mapa del código en `main` `d8fd939c` (explorador, evidencia `path:line`). S1: `cargarContextoImport` (`import/route.ts:103`, `gastos-import/server.ts:53-97`) guarda `asignado` en `:95`; bajo el bloqueo (`import/route.ts:186`) `rechazoLineasBajoBloqueo` (`gastos.ts:499-506`) descarta el monto releído; `aplicarGastosImport` (`server.ts:172`) calcula `lote.critico` (`:180`), `lote.nivel` (`:238`), `alerta_sobregasto` (`:203`) y `cargarSobregastos` (`gastos.ts:728`) con el `asignado` viejo. S2: el PATCH (`[expenseId]/route.ts`) pasa por la rama de reparto (`:168-179`), con cambio solo de metadatos `repartos = null` y `efectivos = repartosActuales` (`:137-145`), y la transacción llama `revalidarGastosBajoBloqueo` (`:229`) sin condición; el 400 sale de `leerLineasBajoBloqueo` (`gastos.ts:490-493`) cuando `tieneAsignado` (`:356-357`) es falso. S3: `leerLineasBajoBloqueo` (`gastos.ts:466-496`) lee bajo el bloqueo solo `{ id, monto_proyectado_cop }` (`:481-485`) y el rubro deshabilitado se consulta con el rubro leído antes (`:487-489`); alta comprueba cierre antes (`expenses/route.ts:135`) y usa `cabecera.id` y `cabecera.rubro.id` previos después (`:170`, `:216`, `:242`); importación lee el cierre antes (`import/route.ts:117`) y usa el rubro previo (`server.ts:252`); corrección lee `rubroActual` (`:136`), los resolvers (`:151-165`) y `rechazarGastosCerrados` (`:188-193`) antes, y la auditoría usa lo previo (`:183`, `:284`, `:287`). S4: el lote es una sola transacción (`import/route.ts:183-201`) con tope 200 filas (`parse.ts:44`, `:663-664`).
- **L3** (2026-12-15) — T1–T3 implementados por un escritor delegado (contexto al tope). `gastos.ts`: `leerLineasBajoBloqueo` devuelve monto y rubro leídos bajo el bloqueo (`LineaBloqueada`), gana `exigirAsignado`, y `rechazoLineasBajoBloqueo` se reemplaza por `revalidarLineasBajoBloqueo`, que devuelve las líneas refrescadas que la importación pasa a `aplicarGastosImport` (S1). `[expenseId]/route.ts`: `soloMetadatos` (sin repartos pedidos, mismo valor, subtotal, IVA y rubro) llama a la revalidación con `exigirAsignado: false` (S2). Las tres rutas llaman `rechazarGastosCerrados(..., tx)` bajo el bloqueo y usan el rubro bloqueado para el rechazo, la cabecera, la auditoría y la vista (S3). 373 tests verdes en 15 archivos; `tsc` con tsconfig de scratch, ESLint y `knip` limpios (se dejó de exportar `LineaBloqueada`).
- **L4** (2026-12-15) — Verificador independiente: S1–S5 PASS con 11 sondas propias en copias descartables (acumulación de dos facturas contra el monto bajo bloqueo, la consulta de deshabilitados usa el rubro bloqueado, cierre bajo bloqueo, orden del bloqueo, IVA/monto con línea en $0). Avisos: una factura repartida cuya línea ya estaba en $0 antes del resolutor recibe `REPARTO_LINEA_MESSAGE` (igual que en `main`); un estado cerrado o deshabilitado obsoleto puede rechazar de más, nunca escribir de más. Revisión nativa `review-d2fc174cc9e6db23` (nivel medium, lentes risk, resilience y reliability, presupuesto de corrección 200): aprobada y acusada, tres revisores, sin hallazgos bloqueantes. Commits `545c4616` y `82920118`; PR #272.
