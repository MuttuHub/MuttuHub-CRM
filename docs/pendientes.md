# Pendientes — MuttuHub CRM

**Corte:** 2026-12-30 · `main` en `9fbe1593`
**Única lista viva.** Reemplaza a `docs/archive/plan-trabajo-restante.md` y a la versión anterior de este archivo (corte 2026-11-18).
Se arma a partir de `docs/informe-pendientes-2026-11-27.md`, las respuestas de la PO del 2026-11-30 y los documentos de `odd/tasks/` que siguen abiertos.
Cada línea dice de dónde sale. Al cerrar un punto, se borra de aquí y se deja la evidencia (PR o commit) en el documento de origen.

---

## 1. Decisiones de la PO por implementar (respondidas el 2026-11-30)

| # | Qué | Estado en el código |
|---|---|---|
| 1.4 | Formato de fecha canónico en toda la app (L3 del plan de limpieza): «05 oct 2026» en pantalla, «5 de octubre de 2026» en impresos, septiembre «sep» | **Hecho**: formateador `src/lib/format/fechas.ts`, Proyectos (#258), CRM (#260), kanban/correo/impresión (#261) y la regla de ESLint con su guarda (#262). Detalle en `odd/tasks/formato-fechas.md` |
| 1.5 | Página imprimible del portafolio para guardar como PDF (desbloquea S9.3b) | **Hecho**: `/print/proyectos` imprime el portafolio del Tablero (resumen del corte y tabla con semáforos, línea, responsable y período) y el Tablero enlaza «Generar reporte» con los filtros activos (#264, `be13696e`). El PDF sale de «Imprimir» del navegador, sin motor en el servidor (decisión del 2026-11-30) |
| 1.6 | Tour guiado paso a paso, con «Omitir» y ayudas en cada paso; primero Clientes, después Proyectos | no existe; necesita su documento ODD |

Detalle de cada respuesta: `docs/informe-pendientes-2026-11-27.md` §7.

## 2. Producción y operación

| # | Qué | Origen |
|---|---|---|
| 2.1 | Confirmar los umbrales del semáforo (10/20 pp, 10 %, 70 %) y, en la misma pantalla, «Avance requiere medio» = Sí y «Modificación bloquea periodos pasados» = Sí (Q10 «si», Q11 «dale», 2026-12-01) en Administración. Lo hace un ADMINISTRADOR en producción | informe §7 |
| 2.2 | Prueba rápida en producción de posición propia y etiquetas. El e2e de #244 la cubre en local y en CI, no en producción | `docs/plan-trabajo-2026-11-28.md:9` |
| 2.4 | Probar una invitación real en producción (T0) | `odd/tasks/po-2026-11-10-proyectos.md:297` |
| 2.5 | EV-08: la Gestora vuelve a registrar el gasto de $938.000 | informe §3.1 |
| 2.6 | Revisar en producción el saludo del header («Jueves 06 ago»). Las fechas de entrega del panel de notificaciones, que mostraban el día anterior, se corrigieron en 4.6 | #262 |
| 2.7 | Cambiar en producción el responsable de los dos proyectos que pidió la PO el 2026-12-28. Lo hace un ADMINISTRADOR o GERENCIA en Resumen › Datos del proyecto › Editar. La persona entra sola al equipo; en el que está en Borrador, solo después de desplegar 3.22 (antes hay que agregarla en «Equipo») | mensaje de la PO del 2026-12-28; habilitado por #281 |
| 2.8 | Prueba manual en producción de #281: cambiar el responsable de un proyecto en ejecución, ver que entra al equipo y que el historial nombra al anterior y al nuevo. Solo se probó con tests y CI | #281 |
| 2.9 | Prueba manual en producción de lo que entró con #282 (Historial con «Cargar más», columna Estado en Documentos, «Ver el plan», actividad transversal a Normal, filtros en la URL) y avisar a la PO los dos rechazos nuevos: una tarea con una oportunidad que no es de su proyecto (#273) y registrar cantidad en una actividad terminada (#278) | #282 |

## 3. Proyectos

| # | Qué | Origen |
|---|---|---|
| 3.1 | Puntos de la ficha que esperan API: R5, F10, F11, D6, D7, H7, H9 (F4 sale por la decisión 7 de la PO) | **Hecho** en parte (#280, `c00ed0b8`, `0191e517`; ids de `docs/archive/ux-crm-2026-11/t10-diferencias-prototipo.md`): R5 (el avance sin soporte se titula «Avance del {fecha} · {código} {actividad}: sin soporte adjunto.», con la actividad cargada en la API de atención) y D7 (columna «Estado» en Documentos con «Gasto rechazado» y «Supera lo asignado»; `/supports` expone `gasto_estado` y `gasto_supera`). Resueltos: H9 con #278 («Ver el plan» y «Comparar con la original» en Versiones) y F11, obsoleto por AJ-08 (ya no existe paso de validación de gastos). D6 y H7 cierran en la fila 3.21. Queda abierto F10 (vista previa del soporte, compartida con 3.5) |
| 3.2 | «Ver el plan» de una versión; la API acepta «Registrar cantidad» en una actividad terminada | **Hecho** (#278, `9a87faf7`, `9a68f8f1`; aviso de `odd/tasks/proyectos-redisenio-ui.md` L4, :49): cada tarjeta de Versiones abre «Ver el plan» en un diálogo de solo lectura con la foto congelada (cronograma, actividades y entregables, presupuesto, indicadores; objetivos, líneas y municipios en esquema 2); y `POST /deliverables/[deliverableId]/progress` responde 409 INVALID_STATE cuando la actividad ya está finalizada (misma regla que la ficha, `estadoActividad` con el corte de hoy) |
| 3.3 | T15: ítems S/M sin hacer (R1, R3, R4, R7, R10, A1, A2, A5, A7, F1, F8, F9, F12, F13, H4, H5, H8, H10, H11) y revisar los diálogos de T9 a 390 px | `odd/tasks/proyectos-redisenio-ui.md:150-152` |
| 3.4 | Advertencias de revisión abiertas: fechaCorta-name-shadow, documentos-hint-overlay, R2-001, uploader-separator, doc-any-role | **Hecho** (#276, `2968af7d`, avisos de `odd/tasks/proyectos-redisenio-ui.md` L13): el `HelpHint` de Documentos usa el área de toque por defecto en vez de `after:-inset-3`; la explicación de grupos vacíos se arma en trozos con el enlace «Actividades › Indicadores», sin `indexOf`/`slice`; el « · » del móvil y la fecha solo salen si hay fecha. Superados: `fechaCorta` ya no existe y `gastos-por-validar.tsx` se borró con AJ-08 (se quitó además el campo huérfano `puedeValidar`) |
| 3.5 | Del log L4: vista previa del soporte, paginar más de 100 movimientos, recordar filtros en Actividades, cierre de Novedades guardado en servidor | **Hecho** en parte (#279, `b93cea1d`, `8c5a16b7`; nota L4 en `odd/tasks/proyectos-redisenio-ui.md:49`): el historial pagina más allá de 100 movimientos (`?cursor=` + «Cargar más») y Actividades recuerda vista y filtro en `?vista=`/`?filtro=`. Quedan abiertos: la vista previa del soporte (necesita URL firmada inline; su panel original lo borró AJ-08) y el cierre de Novedades guardado por usuario en el servidor (tabla nueva + migración, y respuesta de la PO) |
| 3.6 | Una actividad transversal no puede volver a Normal desde la interfaz | **Hecho** (#274, `66480397`): al editar una actividad transversal en «Gestión del proyecto» aparece el selector de Tipo y, al elegir Normal, uno de los objetivos del proyecto; el PATCH manda `{ tipo: "NORMAL", objetivo_id }` en el mismo parche y, sin objetivo elegido, avisa sin enviar. Crear en el grupo sigue siendo solo transversal |
| 3.7 | Restos de AJ-08: la etiqueta «Gasto por revisar» en `requiere-atencion.tsx`; código muerto `canValidateExpense` y `notificarGastoRechazado` | **Hecho** (#275, `d89cac1d`): la etiqueta del cliente y el título del servidor dicen «Gasto observado» (decisión del usuario 2026-12-15); se borraron `canValidateExpense` (`permissions.ts`) y `notificarGastoRechazado` (`notificaciones-proyecto.ts`) con sus tests. Los otros restos de «pendiente por revisión» (`gastos-kpis.tsx`, `ficha-resumen.tsx`) quedan fuera de esta fila |
| 3.8 | Carrera del congelamiento en members POST/DELETE | **Hecho** (#270, `4ca65013`): `members` POST y DELETE deciden el congelamiento con el estado leído bajo el bloqueo del proyecto, y el rechazo de una solicitud revalida el estado bajo el mismo bloqueo con el 409 de la decisión. `expense-validations/route.ts:52` queda registrado como obsoleto: la ruta no existe y `src/lib/openapi/document.test.ts:277` afirma que el path es `undefined`, sin reemplazo inventado. Detalle en `odd/tasks/carreras-gastos-members.md` |
| 3.9 | Advertencias de B6: carrera de 3 vías al crear un gasto; las celdas de programación no revisan rubros deshabilitados | **Hecho** (#270, `62f6cb9e`, `6d61f5ef`): alta, importación y corrección de gasto resuelven línea, rubro y estado dentro de la transacción después del bloqueo del proyecto, y un gasto tardío sobre un rubro recién deshabilitado se rechaza con el mensaje compartido (`62f6cb9e`). Una celda de programación mayor a $0 sobre un rubro deshabilitado se rechaza en el PUT de BORRADOR y en las solicitudes de modificación; el PUT revisa solo las celdas nuevas o cambiadas, porque el toggle no limpia la programación (`6d61f5ef`, decisión en `odd/tasks/carreras-gastos-members.md` L6) |
| 3.10 | Advertencia de V2: una tarea ligada solo al proyecto pierde el proyecto al cambiar de oportunidad | **Hecho** (#273, `c0cfebca`, decisión del usuario 2026-12-15 «El proyecto propio manda»): un PATCH que manda solo `oportunidad_id` conserva el `proyecto_id` propio de la tarea; si el proyecto vivo de la nueva oportunidad no es el suyo responde 400 «El proyecto no corresponde a la oportunidad de la tarea.», y quitar la oportunidad deja el proyecto como está. Una tarea sin proyecto sigue siguiendo a la oportunidad; solo un `proyecto_id` explícito (o `null`) reemplaza o quita el proyecto |
| 3.11 | Diseño v6 sin cerrar (espera diseño): relleno y línea de corte del Gantt, barras de Metas, curva S agregada del portafolio | `odd/tasks/v2-projects-v6-sections.md:155,175` |
| 3.12 | Ficha `[id]`: título y h1, caso amarillo/rojo en el seed, test con id no UUID (menor) | **Hecho** (#277, `b5673710`): título y h1 ya estaban resueltos (el shell oculta su h1 en `/proyectos/[id]` y la ficha tiene un solo h1, `ficha-titulo`); un id no UUID en `GET /projects/[id]` responde 404 NOT_FOUND sin consultar la base, con test directo de `proyectos/[id]/page.tsx` (`params`, `force-dynamic`, título) y paso e2e. Queda abierto el caso amarillo/rojo en el seed de demo: necesita datos nuevos y reset de la base local (D4 de S11) |
| 3.14 | Feature nueva: en un proyecto en ejecución, subir la plantilla arma una solicitud de modificación (diferencias validadas, aprobación, versión nueva) en vez de escribir directo. Decidido 2026-12-01 («dale esta bien») | **Hecho**: en ejecución la plantilla arma una solicitud que se ve, se revisa y la aprueba otro ADM/GER, y al aprobarse crea la versión nueva. Se descarga el plan vigente como archivo de trabajo, la diferencia agrega y quita estructura, las reglas se revalidan al aprobar y la versión congela objetivos, líneas y municipios (#266, `8fc0a8ae`). Detalle en `odd/tasks/plantilla-solicitud-modificacion.md` |
| 3.15 | Subejecución: ¿precio global o legalización del total (Q4, DP-03)? El usuario: «Debería ser la 2da opción», luego «dejemosla pendiente … para confirmar con laurina». Hoy «Ahorro» se muestra por actividad (`por-actividad.tsx:91`) y no existe «Saldo por devolver» del proyecto | `odd/tasks/v2-projects-sdd.md:3567` |
| 3.16 | Consultar a la PO: no hay forma de quitar un soporte de un gasto. Si se adjunta el archivo equivocado, la única salida es anular el gasto y registrarlo de nuevo (no existe ruta de borrado; `supports/[supportId]` no atiende soportes de gastos). Ya era así antes de #255 | verificador de #255, 2026-12-03 |
| 3.17 | Avisos de la revisión de #256 (reimportar la plantilla), no bloqueantes: la huella de concurrencia no cubre los campos de «2. Proyecto»; la vista previa lee fuera del bloqueo; un `catch` amplio puede mostrar un error inesperado como el 409; la suma de V-12/W-02 frente a una línea de una actividad borrada; rubro sin código; una línea o municipio suspendido bloquea la celda vacía de «2. Proyecto»; códigos con espacios al final | **Hecho** (#268, `6406b6db`): la huella cubre los campos de «2. Proyecto»; el `catch` amplio se reemplazó por una comprobación explícita de referencias; la vista previa toma la huella y responde 409 si la estructura cambió; la suma V-12/W-02 ve la línea de una actividad borrada y el rubro sin código; un vínculo existente con una línea o municipio suspendido se respeta; dos códigos vivos que colisionan al recortar se rechazan con un V-05 que los nombra. Queda fuera, por la decisión S1 de 3.14: en ejecución la plantilla se valida sola, así que una línea o municipio suspendido ya vinculado sigue bloqueando |
| 3.18 | Avisos no bloqueantes de la revisión de #270 (3.8 y 3.9): la importación sostiene el bloqueo del proyecto durante todo el lote; el sobregasto de la importación usa montos de línea leídos antes del bloqueo; corregir una factura repartida que solo cambia metadatos responde 400 si una de sus líneas quedó en $0; el `rubro_id` de la línea y el cierre de la actividad se siguen leyendo antes del bloqueo | **Hecho** (#272, `545c4616`, `82920118`): la importación decide el sobregasto con el monto releído bajo el bloqueo; una corrección solo de metadatos no exige monto asignado y sí lo sigue exigiendo un cambio de repartos, montos o rubro; el rubro deshabilitado, el rubro de cabecera y el cierre de la actividad se deciden bajo el bloqueo en alta, importación y corrección. Queda fuera, por decisión S4: la importación es una sola transacción todo-o-nada (tope de 200 filas) y sostiene el bloqueo durante el lote. Detalle en `odd/tasks/avisos-gastos-3-18.md`; aviso de la revisión de #270, linaje `review-79fa6b30a91e261f`, bitácora en `odd/tasks/carreras-gastos-members.md` L6 |
| 3.19 | Cambiar el responsable de un proyecto en ejecución. PO, 2026-12-28: «O me dices como lo hago. A mi no me deja, no sé si hay otro perfil que lo pueda hacer». Decisión del usuario, 2026-12-28: «Sí, habilítalo» | **Hecho** (#281, `87bb53c1`, desplegado en producción el 2026-12-28): ADM/GER lo cambian desde «Editar datos generales»; otro perfil recibe 403 y no se puede dejar vacío. La persona nueva entra al equipo en la misma transacción. El historial nombra al anterior y al nuevo, también si están inactivos (`nombres_usuarios` en `GET /projects/[id]/audit`). Borrador no cambia. 6088 tests en verde y CI completo (`unit`, `build`, `e2e`) |
| 3.20 | Integrar #273 a #280 sobre `main` con #281 | **Hecho** (#282, merge commit `93a78261`, desplegado en producción el 2026-12-28; cada PR se puede revertir por separado). El e2e destapó un bug anterior: el corte del reporte por etiqueta cerraba el día a medianoche UTC y dejaba fuera las oportunidades creadas después de las 7 p. m. en Bogotá. Corregido en `3c2ed81f` |
| 3.21 | D6 y H7 de la fila 3.1: origen de cada documento con enlace y enlaces del Historial | **Hecho**: D6 («De dónde viene» abre Actividades, Finanzas o Indicadores y nombra el entregable, el gasto con su monto o el indicador; `/supports` expone `actividad`, `entregable`, `gasto` e `indicador`, y los del gasto siguen limitados a quien ve soportes financieros) y H7 («Ver documento», «Ver versiones» y «Ver solicitudes» en el Historial). Al pasarlos a `main` se corrigieron dos fallas: la aprobación de una solicitud solo mostraba uno de sus dos enlaces, y un documento eliminado ofrecía «Ver documento» |
| 3.22 | Avisos no bloqueantes de la revisión de #281 | **Hecho** en parte: en Borrador, cuando ADM/GER cambia el responsable, la persona entra al equipo (un integrante que lo cambia por la API no suma a nadie: agregar personas es de ADM/GER); y el PATCH del proyecto calcula la auditoría y valida el rango de fechas con la fila leída bajo el bloqueo. **Queda abierto:** la guía, la API y la matriz de la PO (2026-10-19, `canEditProjectData` en `src/lib/permissions.ts`) dejan que un integrante edite los datos generales, pero la ficha solo muestra «Editar» a ADM/GER (`ficha-resumen.tsx`). Falta confirmar si se muestra también a los integrantes |
| 3.23 | Corte del día en UTC en los filtros `desde`/`hasta` del tablero y en la bitácora del reporte por etiqueta | **Hecho**: los filtros sobre `created_at` (oportunidades del embudo, gestiones y tareas por responsable, bitácora del reporte) usan `rangoDeInstantes` (`src/lib/dashboard.ts`), que toma días completos de Bogotá. Los filtros sobre `fecha_entrega` siguen con `rangoDeFechas`: es un día guardado a medianoche UTC y ese corte ya era correcto |

## 4. CRM

| # | Qué | Origen |
|---|---|---|
| 4.1 | C1b: reskin de Aliados (lista y detalle) | `odd/tasks/v7-alignment.md:21` |
| 4.2 | V8: avisos del verificador (a)–(f) de `odd/tasks/producto-pendientes-2026-11.md:98-104`. La regla 2 («30 días sin contacto») queda **encendida** en producción (decidido) | **Hecho** en parte: (a) la campana deja de mostrar los avisos si la regla se apaga o sube el número de días; (b) si el cliente cambia de responsable, el aviso sale de la campana del anterior y le llega al nuevo, sin reenviar los ya mandados; (c) una tarea recordada no se repite en «próximos» del mismo correo; (e) prueba de que ADMINISTRADOR e inactivos no reciben avisos. (d) ya no aplica: era la primera corrida en producción. **Queda abierto** (f): llave única por (usuario, tarea) en `notificaciones`; necesita migración y base local |
| 4.3 | V5: los renombres del catálogo de municipios no se propagan a los clientes; avisos A1–A4 | `odd/tasks/producto-pendientes-2026-11.md:143-150` |
| 4.4 | `aria-disabled` en la tarjeta del kanban (bloquea el e2e `permisos-colaborador`) | `src/components/kanban/task-card.tsx:271` |
| 4.5 | Backlog de UX de la reunión 2026-10-28 | `docs/archive/pendientes/mejoras-ux-reunion-2026-10-28.md` |
| 4.6 | Fecha de entrega de las tareas: se mostraba el día anterior (Clientes, kanban, tableros, impresos y notificaciones) y «vencida» tenía tres reglas distintas | **Hecho** (#287, `9fbe1593`): `fecha_entrega` es un día calendario guardado a medianoche UTC y ahora se muestra así. Una sola regla en `src/lib/entrega.ts`: la tarea vence al terminar su día de entrega en Bogotá. La usan kanban, Clientes, el filtro «vencidas», la campana, los avisos, el reporte y el tablero de tareas. El cumplimiento por persona ya cuenta como cumplida la tarea cerrada el mismo día de su entrega |
| 4.7 | «Nunca gestionado» en Actividad de clientes solo miraba la bitácora. Felipe, 2026-12-29: «que la pestaña también cuente las tareas completadas y los movimientos de oportunidades» | **Hecho** (#286, `9f9347cf`, en producción el 2026-12-30) |

## 5. Correo y notificaciones

| # | Qué | Origen |
|---|---|---|
| 5.1 | Decidido 2026-12-01: los correos siguen con el cron diario de las 8:00 (lo urgente ya es inmediato dentro de la app); el adaptador SMTP (D-M1) solo si el DNS de 8.1 sigue bloqueado | `docs/archive/plan-trabajo-restante.md:31` |
| 5.2 | Invariante del outbox contra la base local (U1) | `odd/archive/pendientes-2026-11-24.md:168` |

## 6. Calidad y tests

| # | Qué | Origen |
|---|---|---|
| 6.1 | Specs e2e fuera de CI: `crm-demo`, `proyectos-demo`, `change-password`, `permisos-colaborador` | `odd/tasks/e2e-proyectos-v2.md:391-395` |
| 6.2 | Invariantes con deadlock 40P01; la suite excede el timeout sobre la copia de producción | informe §4.4 |
| 6.3 | Correr `vitest run` completo ejecuta los tests de `prisma/` en paralelo contra la misma base y fallan (47 falsos rojos el 2026-11-30). Hoy se corren aparte con `--no-file-parallelism` | sesión 2026-11-30 |
| 6.4 | Sin asserts de geometría de la curva S | `odd/tasks/v2-projects-v6-sections.md:135` |
| 6.5 | Verificación manual de T1, T3–T8, AJ-07 (caso de 6,7 pp), AJ-09 y AJ-10 (parte la cubre el e2e) | versión anterior de esta lista, filas 51-52 |
| 6.6 | Borrar los clientes «sdd-invariant» de la base local | `odd/tasks/v2-ui-v6-base.md:207` |
| 6.7 | `src/test/guard-utils.test.ts` «componentSources…» se pasa del timeout de 5 s cuando se corre la suite completa sobre `/mnt/c` (12,9 s); en CI pasa | sesión 2026-12-01 |
| 6.8 | `e2e` no es un check requerido en `main` (la protección exige `unit` y `build`): un e2e rojo puede mergear, como pasó en #260. Decidir si se marca required | **Hecho** el 2026-12-10: `e2e` es check requerido junto a `unit` y `build`, con el mismo `app_id` (15368), `strict` sigue en `false` y los admins siguen incluidos. Verificado leyendo la protección después del cambio; #268 fue el primer PR que lo exigió |

## 7. Limpieza de código

| # | Qué | Origen |
|---|---|---|
| 7.1 | Plan de limpieza L4–L8: partir `hooks/projects.ts`, ordenar `components/proyectos`, convención de nombres, componentes de más de 500 líneas (L3 está en 1.4) | `docs/plan-limpieza-codigo.md:40-53` |
| 7.3 | L3 quedó a medias: la mitad de fechas cerró en 1.4, pero falta `src/lib/format/numeros.ts` (COP, porcentaje, entero) y migrar los montos; hoy el dinero se escribe con `formatCOP` y `src/lib/format/millones.ts` y no hay regla que lo unifique | `docs/plan-limpieza-codigo.md:40` |
| 7.2 | Mismo contenido en .md, .html y .pdf (`guia-uso-proyectos-v2`, `proceso-proyectos-desde-cero`); el .html de la guía v2 está desactualizado | informe §8.1 |

## 8. Bloqueado por terceros

| # | Qué | Depende de |
|---|---|---|
| 8.1 | A2: DNS de `muttu.co`, Resend y `EMAIL_FROM`. 2026-12-01: «lo revisamos despues, cuando el me de el acceso» (el jefe del usuario) | dueño del dominio |
| 8.2 | A4: respaldos automáticos | plan de Supabase |
| 8.3 | E4/E5: Railway | decisión de infraestructura |
| 8.4 | B2/B4: prueba de la PO con sus archivos reales | PO |

## 9. Por verificar (puede que ya esté hecho o superado)

- `registrado_por_nombre` en gastos: solo existe en los reportes de avance (`src/hooks/projects.ts:1381`).
- Pulido v6: contraste del texto secundario de las pills, offenders PENDING en `control-guards.test.ts:29-41`, Solicitudes y «Detalles» de Clientes a 390 px, columna de checkbox en Documentos, color del rail oscuro (`odd/tasks/v2-ui-v6-base.md:201-206`).
- Hallazgos F2 de las capturas (`docs/archive/ux-crm-2026-11/plan-mejoras-ui-proyectos.md:79-89`).
- Rubros REQ-CAT-02: el texto está en `project-presupuesto.tsx:338`; falta comprobar el 409.
- A3: humo con un Coordinador y un Colaborador reales.
- Notificaciones de semáforo rojo de proyecto (backlog futuro).
- Preguntas del §7.4 del SDD (`odd/tasks/v2-projects-sdd.md:3558-3604`). Respondidas el 2026-12-01: Q5 1:1 («por ahora solo sale de una oportunidad»), Q6 superada por AJ-02, Q7 excluir los no medidos («si»), Q8 mensual («mensual por ahora»), Q9 superada (producción usa `PRY-2026-001`), Q10 Sí, Q11 Sí, Q12 se mantienen («todos están bien»), Q13 catálogo completo cargado («están todos»). Q4 pasa a 3.15. Sin confirmar: Q20, Q21, Q23.
- S9.3b: sus criterios escritos (`odd/tasks/v2-projects-sdd.md:3187-3192`: PDF generado en la ruta de exportación, acotado a las fichas) ya no coinciden con la decisión de la PO del 2026-11-30 (página de impresión, sin motor en el servidor). Falta reescribir el criterio; la parte del portafolio quedó cerrada en 1.5 (`/print/proyectos`).
