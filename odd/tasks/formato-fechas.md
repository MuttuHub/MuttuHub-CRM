# Formato de fecha canónico

Objective: one date formatter for the whole app (docs/pendientes.md 1.4; cleanup plan L3 in `docs/plan-limpieza-codigo.md:40`).
Branch: `feat/formato-fechas` (from main 765c7b39) · Delivery: one PR per module (plan L3) · Runner: vitest.

## Specs

- **S1** — PO decision (docs/informe-pendientes-2026-11-27.md §7, row 4), verbatim: «05 oct 2026» en toda la interfaz; «5 de octubre de 2026» en impresos y PDF; en Excel, fecha real.
- **S2** — User (2026-12-03), September abbreviation: «recomendada» → «sep». The twelve short months are three letters: ene feb mar abr may jun jul ago sep oct nov dic.
- **S3** — The output never depends on the runtime's ICU data: the formatter builds the text from its own month names (`toLocaleDateString("es-CO")` gives «05 oct.», «05 de oct. de» or «sept» depending on the version).
- **S4** — Calendar dates (`YYYY-MM-DD`, `@db.Date`) never shift a day: read in UTC. Real instants (`created_at`, `updated_at`, `fecha_entrega` that holds an instant) are shown in Bogotá time (America/Bogota).
- **S5** — Plan L3 acceptance: no `Intl.*Format` / `toLocale*String` for dates outside `src/lib/format`; an ESLint `no-restricted-syntax` rule prevents it.
- **S6** — Excel keeps writing real dates (no change: exceljs cells already hold `Date`).
- Assumption (A1): date + time reads «05 oct 2026, 2:30 p. m.» (12-hour, the Colombian convention the app shows today through es-CO); not decided by the PO.

## Tasks

| ID | Specs | Route | Status | Commit |
|---|---|---|---|---|
| T1 | S1–S4, A1 | inline | done | d11ffaef → #258 · RED: module missing; GREEN 22/22 |
| T2 | S1, S4 | delegated (context backstop) | done | c9e9b5d4, c99c5699, 1c9af801 → #258 · RED 9/109 · GREEN 1922/1922 |
| T3 | S1, S4 | inline | done (PR pending) | branch `feat/formato-fechas-crm` · RED 6/50 + 1/23 · GREEN 74/74; suite 5696 (2 more CRM expectations updated; guard-utils timeout = pendientes 6.7, passes alone) |
| T4 | S1, S4 | inline | pending | |
| T5 | S5 | inline | pending | |

T1: `src/lib/format/fechas.ts` + tests. T2: migrate Proyectos. T3: migrate CRM. T4: kanban, email, print. T5: ESLint rule + leftovers. One PR per task from T2 on (plan L3).

## Log

- **L1** (2026-12-03) user: «dale» (start 1.4 after the docs PR #257); «recomendada» (September = «sep»).
- **L2** (2026-12-03) map: 19 files call `toLocaleDateString` / `Intl.DateTimeFormat` directly; 8 helpers: `formatFechaCalendario`, `formatFechaHora` (`src/components/proyectos/project-display.ts:137,172`), `fechaCorta` (`ficha/actividades/formato.ts:12`, «25 oct», own months with «sept»), `fechaCorta`/`fechaDia` (`ficha/historial/fechas.ts`, built from parts in Bogotá/UTC), `formatFecha`/`formatFechaDia`/`formatFechaHora` (`src/hooks/crm.ts:1125-1170`), `fechaCorta` (`src/lib/email.ts:29`, ISO for the engine — not a display date). Risk: item 6 only where a module has no test on its dates; visible text changes are requested (S1).
- **L3** (2026-12-03) T1: `src/lib/format/fechas.ts` — `fechaCalendario` («05 oct 2026», UTC), `fechaInstante` (Bogotá), `fechaHora` («05 oct 2026, 2:30 p. m.»), `diaMes` («25 oct»), `mesAnio` («oct 2026»), `fechaLarga` («5 de octubre de 2026», calendario or instante). Month names are our own; `Intl` only gives numeric Bogotá parts. Impossible days and bad input show «—».
- **L4** (2026-12-03) T2 (writer, context backstop): Proyectos migrated, 42 files under `src/components/proyectos` and `src/lib/proyectos`. Calendar → `fechaCalendario`/`diaMes`; instants → `fechaInstante`/`fechaHora` (now Bogotá time instead of the browser's zone, S4); periods → `mesAnio`; `components/proyectos/print/project-print-sheet.tsx` → `fechaLarga` (printed sheet, S1). Deleted `formatFechaHora` (project-display), `actividades/formato.fechaCorta` («sept»), `historial/fechas` `fechaCorta`/`fechaDia`/`diaMes`. Kept `formatFechaCalendario` as a wrapper for `src/components/reportes/*` (3 importers, later task). Left as deliberate: the expense table's compact «15/10/26» (open question to the user), full-month headings («octubre 2026») in the S-curve and the change ledger, `historial/fechas.hora` (`toLocaleTimeString`, T5). GREEN: vitest 123 files 1922/1922; tsc 0; eslint 0 errors.
- **L5** (2026-12-03) user «recomendada» (Incógnita 24): the expense table row shows «15 oct 2026» instead of the compact «15/10/26» (S1 applies there too). RED 1/56 → GREEN 56/56.
- **L6** (2026-12-03) PR #258 CI: 6 tests in `src/components/reportes` expected the ICU wording «01 de oct de 2026» through the `formatFechaCalendario` wrapper (the CI runtime's ICU wrote it that way): updated to «01 oct 2026» (52/52). Printed reports move to the long form in T4.
- **L7** (2026-12-03) PR #258 merged (b5b2418b; T1 + T2 + report tests), Vercel production deploy success; #257 merged. Next: T3 CRM (`src/hooks/crm.ts` `formatFecha`/`formatFechaDia`/`formatFechaHora` and CRM components), T4 kanban/correo/impresión (printed reports → `fechaLarga`, retire the `formatFechaCalendario` wrapper), T5 ESLint rule + `historial/fechas.hora`. A1 (12-hour time) still to confirm with the PO.
- **L8** (2026-12-04) T3 (inline): retired `formatFecha`/`formatFechaDia`/`formatFechaHora` (`src/hooks/crm.ts`) and `formatVersionFecha` (`src/hooks/documents.ts`); their importers (CRM, admin, dashboard, documents, and — mechanically — kanban and print files) now call `fechaInstante`/`fechaCalendario`/`fechaHora`. Real instants (`fecha_entrega`, `updated_at`, `created_at`, `fecha_envio_propuesta`, `fecha_adjudicacion`) → `fechaInstante`; date-input days (`fecha_primer_contacto`, `fecha_ultima_gestion`) → `fechaCalendario`. Admin `solicitudes`/`users-table` and the client-list date chip («12/08» → «12 ago 2026», S1) migrated; document activity uses `fechaHora`. Formatter: `fechaCalendario` now also reads a full UTC ISO instant by its UTC day (CRM date-input columns are `DateTime`, older rows carry a time; the Date branch already did this), impossible days still «—». Left for T4: printed pages to `fechaLarga` (`print-ficha`, `print-list`, `print-dashboard`, kanban print/report), the «today» stamps of the print pages; for T5: `shell/header` (weekday greeting), `shell/notification-panel` (`fechaCorta`), `historial/fechas.hora`, the `en-CA` ISO keys (`weeks.ts`, cron test — not display dates).
