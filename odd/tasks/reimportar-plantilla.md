# Reimportar la plantilla: actualizar por código

Objective: re-importing the project template on a BORRADOR project updates by code instead of replacing the structure (docs/pendientes.md 1.1).
Branch: `feat/reimportar-plantilla` (from main fceea8c4) · Delivery: ask-on-risk · Runner: vitest (unit), vitest on `.env.local` (live-DB invariants), Playwright e2e in CI.

## Specs

- **S1** — PO decision (docs/informe-pendientes-2026-11-27.md §7, row 1), verbatim: «si ya existe el proyecto y se sube una plantilla, me imagino que para actualizar, debe mantener toda la info y si existe alguna modificación, sobreescribir para actualizar»; lo que falta en el Excel «Se conserva tal cual». Se casa por código (OE1, A1.1, rubro, línea): lo que coincide se sobrescribe, lo nuevo se agrega, lo ausente se conserva y la vista previa lo avisa. Gastos, avances, soportes y bitácora nunca se tocan.
- **S2** — Row sheets (Objetivos, Actividades, Entregables, Indicadores, Presupuesto): matched by code (trimmed, case-insensitive; a budget line by activity code + rubro). A match keeps its row id and gets the Excel's values; a new code is created; a live row absent from the Excel is kept unchanged.
- **S3** — Sheet «2. Proyecto» (user 2026-12-03, «dale la recomendada?» to option A): a cell with a value overwrites the project's field (the municipios / líneas lists in the Excel become the project's lists); an empty cell keeps the current value.
- **S4** — Validation runs on the merged result: cross-sheet references resolve against the Excel plus the project's live rows; «every objective has an activity» and «every Normal activity has a deliverable» are checked on the merged structure.
- **S5** — The preview says what will happen instead of «Se reemplazará»: how many rows are updated, added and kept (not in the Excel), per entity.
- **S6** — Gastos, avances, soportes and bitácora are never touched (BORRADOR only, ADM/GER only — unchanged).
- **S7** — Values the current template no longer carries (entregable «Tipo de medio exigido», indicador «Unidad») are kept on matched rows, not blanked.
- **S8** — `valor_total` is the sum of all live budget lines after the merge (kept + updated + new).
- **S9** — The PO structure import (`src/lib/api/estructura-po-import.ts`) keeps its replace behavior; shared helpers are not changed for it.
- **S10** — Audit: one lote per import; overwritten fields record old → new; created rows record the new value; the summary row says updated / added / kept.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S2, S7 | inline | done | RED: module missing; GREEN fusion.test.ts 8/8 |
| T2 | S3, S4 | inline | done | RED 9/10 failed; GREEN validate-reimport 10/10, validate+mapear 112/112 |
| T3 | S2, S3, S6, S8, S9, S10 | delegated (writer A) | done | fdb44053 · RED unit+route 11/45, live DB 6/13 · GREEN 220/220, live DB 15/15 |
| T4 | S5 | delegated (writer B) | done | 953a5f22 · RED dialog 6/22 · GREEN 22/22, openapi+estructura 103/103 |
| T5 | S1, S2 | inline | written, CI to run | e2e/proyectos-v2/importar-plantilla.spec.ts |

T1: pure merge (plan × live rows → updates / creates / kept). T2: validation on the merged structure. T3: upsert writer + live-DB invariants. T4: preview API, dialog, OpenAPI, user guide. T5: e2e re-import round trip.

## Log

- **L1** (2026-12-03) user: «bueno dale» (start 1.1 from block 1); «dale la recomendada?» (option A for the Proyecto sheet: a cell with a value overwrites, an empty cell keeps).
- **L2** (2026-12-03) map: the writer is `importarPlantilla` (`src/lib/api/plantilla-import.ts:540-776`); replace = `borrarEstructura` soft-delete (:563-564) + `crearEstructura`; budget lines matched by `activityCode|rubro_id`, absent ones hard-deleted (409 if they have gastos); preview `contarReemplazo` (:155-164); dialog `src/components/proyectos/import-dialog.tsx` («Se reemplazará…»). V-06/V-08/V-10 (`validate.ts:616,837,916`) assume the workbook is the whole structure. The template no longer exports entregable tipo de medio / indicador unidad (`columns.ts:77-79`). Tests pinning replace: `plantilla-import.test.ts:124,203`, `prisma/plantilla-import.invariant.test.ts:597`, `import-dialog.test.tsx:259`. BORRADOR cannot have gastos/avances (execution writes need EN_EJECUCION). Risk: item 1 (rewrites how stored structure rows change on import).
- **L3** (2026-12-03) T1: `src/lib/proyectos/plantilla/fusion.ts` `fusionarEstructura(plan, viva, nuevoId)` → per table `crear` / `actualizar` (only real changes, with antes/despues) / `sinCambios` / `conservados`, plus merged code→id maps. A matched objective keeps its order, new ones go after the last; amounts compared as numbers; empty «tipo de medio» / indicador «unidad» keep the live value (S7). S8 moves to T3 (the writer sums the final lines).
- **L4** (2026-12-03) T2: `ContextoValidacion.existente?: EstructuraExistente` (absent on a first import: every rule unchanged). V-06 resolves against Excel ∪ project codes («… ni en el proyecto»); V-07 checks kept activities against the dates; V-08/V-10 count kept rows and report a kept activity/objective left empty (fila null); V-12/W-02 add the kept lines (and legacy lines) to the sum. S3 via `completarProyecto(parsed, existente)`: empty Proyecto cells are filled from the project before the rules and the plan run.
- **L5** (2026-12-03) Contract shared by T3 (server) and T4 (preview UI), fixed before both start:
  - Preview (`modo=validar`): `{ importado: false, valido: true, resumen, fusion, advertencias }`. `fusion` replaces `reemplaza`.
  - Apply: `{ importado: true, lote_id, resumen, fusion, advertencias }`.
  - `fusion = { objetivos, actividades, entregables, indicadores, lineas }`, each `{ crear: number, actualizar: number, sin_cambios: number, conservados: number }` (counts; `conservados` = live rows the Excel does not mention, kept as they are). Lines are matched by activity code + rubro; legacy lines (no activity) are always `conservados`.
  - Audit: the final summary row is `entidad: "proyecto", campo: "actualizacion_plantilla"`, `valor_nuevo` = the `fusion` counts (replaces `campo: "reemplazo"` for this import only; the PO structure import keeps «reemplazo»). UI label: «Actualización de plantilla».
  - Route: `existente` is loaded only when the project already has live structure or budget lines; then `completarProyecto` runs before validation and the plan; without it the import behaves like a first import.
  - Routes: T3 and T4 delegated in parallel (writer reason (a): two independent units with disjoint edit surfaces, each several files and 100+ lines; plus the context backstop).
- **L6** (2026-12-03) Seam check by the parent: both writers stayed inside their surfaces. Combined unit run 14 files 331/331; live DB (plantilla-import, estructura-po-import, clientes-municipio) 25/25; lint clean. `tsc` on a temp config without `.next` found one break outside both surfaces — `scripts/import-plantilla-demo.test.ts` mocked the old return shape — fixed (9/9), then 0 errors. OpenAPI: the history 409 sentence restored (`exigirSinHistorial` is still there). Sheet name corrected to «2. Proyecto» (S3).
- **L7** (2026-12-03) T5: `e2e/proyectos-v2/importar-plantilla.spec.ts` runs in CI and asserted exactly 3 objectives after importing onto PRY-2026-002, which the demo seed already filled with the CedeTextil structure: under S2 those rows are kept. Rewritten: after the first import O1..O3 and their activities are present (≥ 3 / ≥ 12); a second upload of the same file previews «Sin cambios: 3 objetivos…» with no «Se agregan» / «Se actualizan». Not run locally (needs the seeded stack); CI runs it.
- **L8** (2026-12-03) Independent verifier (high-risk item 1): no blockers; S2–S10 PASS, S1 PARTIAL until CI runs the e2e. One correction batch by writer A: (M1) a fingerprint of the validated snapshot (`huellaExistente`) is checked under the lock — a structure that changed in between, or a reference that no longer resolves, answers 409 «La estructura del proyecto cambió mientras importabas. Vuelve a validar la plantilla.» before any write; (M2) `diferencia_valor_oportunidad` is recomputed from the final total and the opportunity's current estimate even when the total does not change; (L1) with two lines of the same activity code + rubro the one on the live activity wins. Plus a live test: preview `fusion` deep-equals apply `fusion` (Transversal switch + moved deliverable). RED on HEAD: unit+route 7/52, live DB 3/17; GREEN 236/236 and 19/19 (parent re-ran live DB: 19/19). Not fixed (rare / old data, recorded): rubro without code left out of V-12/W-02 sum; a suspended línea or inactive municipio already on the project blocks an empty «2. Proyecto» cell (V-04); live codes differing only by trailing spaces.
