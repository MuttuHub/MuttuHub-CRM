# Importar gastos desde Excel (B8)

Objective: register a project's expenses from one Excel file instead of one by one. Branch `feat/importar-gastos` from
`main` (`8e7c6ab`). Delivery: one PR (`ask-on-risk`, forecast ~900 authored lines). Test runner: `npx vitest run`.

## Specs

- **S1 — File and template.** One `.xlsx` with one row per expense. A downloadable template from the Gastos tab.
  Columns (assumption, mirrors the single-expense form): `Rubro`, `Fecha del documento`, `Tipo de soporte`
  (Factura de proveedor / Cuenta de cobro persona natural / Otro), `Tercero`, `Tipo de identificación` (optional:
  NIT / CC / CE), `Número de identificación` (optional), `Número de documento`, `Descripción`, `Valor (COP)`,
  `Periodo` (optional, `AAAA-MM`; defaults to the month of the document date). Rubros match by normalized name or
  code like B2. Same file guards as B2 (`.xlsx` only, `IMPORT_MAX_BYTES`, zip inspection, never stored). At most
  200 data rows.
- **S2 — Supports come separately.** User, 2026-10-26: "en el excel se subiria el gasto pero el adjunto viene aparte".
  The file carries no support; imported expenses are created as `REGISTRADO` with zero supports. A support can be
  attached afterwards to an existing `REGISTRADO` (or `RECHAZADO`, if editable today) expense from the Gastos tab,
  through the existing upload flow (sign → upload → confirm, or https link), max 5 per expense.
- **S3 — No validation without support.** An expense with zero live supports cannot be validated: the validate
  endpoint answers 409 with a clear message and the UI disables the action with that reason. Single-expense
  creation keeps requiring 1–5 supports (unchanged).
- **S4 — Same rules as a single expense.** Each row goes through the existing rules: `parseValorGasto` (> 0, max 2
  decimals), `resolverLinea` (rubro with assigned value > 0), `resolverPeriodo` (a month of the project), text
  limits of `GASTO_CREATE_SCHEMA`. Same gate as `POST /expenses` (`gateEjecucionWrite`: project `EN_EJECUCION`,
  admin/gerencia or active coordinator member) and the UI shows the import only where "Registrar gasto" shows.
- **S5 — Valid rows import, invalid rows are listed** (v7 plan: "importa filas válidas, rechaza las inválidas con
  motivo"). A validate-only preview lists every row as valid or invalid with its reason (`fila`, `mensaje`);
  confirming imports only the valid rows in one transaction and returns the rejected ones. File-level errors
  (wrong format, missing headers, no rows) reject the whole file.
- **S6 — Duplicates.** Two rows of the same file with the same normalized tercero id + document number: the second
  is invalid ("Duplicado dentro del archivo"). A match against an existing live expense is a non-blocking alert per
  row, using the existing `buscarDuplicados`.
- **S7 — Audit and overspend.** One shared `lote_id` for the whole import (`logChanges`), `registrado_por_id` = the
  importer, `alerta_sobregasto` computed like a single create. No notifications on import.
- **S8 — Docs.** OpenAPI paths, the user guide (`docs/guia-uso-proyectos-v2.md`: remove "no está en esta versión"),
  and the plan row B8.

## Tasks

| ID | Specs | Route | Status | Evidence |
|---|---|---|---|---|
| T1 | S1, S4, S6 | delegated (context backstop) | done | 5496102 |
| T2 | S5, S7 | delegated | done | 527c4be |
| T3 | S2, S3 | delegated | done | 26be04b |
| T4 | S1, S5, S8 | delegated | done | see git log (unit 4) |

## Log

- **L1 (2026-10-26, user):** "Con esto ya claro comienza b8 y e1"
- **L2 (2026-10-26, user, on supports):** "en el excel se subiria el gasto pero el adjunto viene aparte"
- **L3:** Mapping done (B2 as reference: `src/lib/proyectos/presupuesto-po/*`, `budget/import` and `budget/template`
  routes, `presupuesto-import-dialog.tsx`). Single-expense rules live in `src/lib/api/gastos.ts`. Route: one writer
  because the parent context passed the ~150k backstop.
- **L4 (T1, 5496102):** Pure helpers extracted in `src/lib/api/gastos.ts` so the import reuses the single-expense rules
  without HTTP: `evaluarValorGasto`, `evaluarPeriodo`, `tieneAsignado`, `GASTO_FILA_SCHEMA` (create schema without
  supports); `parseValorGasto`, `resolverPeriodo`, `resolverLinea` delegate to them (route tests unchanged and green).
  Assumptions: the rubro catalog a file may name is the ACTIVE catalog plus the project's own lines; a rubro without
  assigned value gets `RUBRO_SIN_ASIGNADO_MESSAGE`; accepted dates are Excel dates, `AAAA-MM-DD` and `DD/MM/AAAA`;
  the in-file duplicate message is `Duplicado dentro del archivo (ya aparece en la fila N).` and only applies when the
  third-party id is present (same as `buscarDuplicados`). The template route is gated like the expenses read
  (404 -> 403) and lists the project's rubros with an assigned value.
- **L5 (T2):** `POST expenses/import`. Assumptions: the preview is 200 `{importado:false, resumen, filas[]}` even
  with invalid rows; applying with zero valid rows is a 400 `VALIDATION_ERROR` with the row report and writes nothing;
  the response carries `lote_id`, `gastos[{fila,id}]`, `rechazadas[]` and per-row `alertas[]`. Lines are read in one
  query and filtered with the shared `tieneAsignado` predicate (instead of one `resolverLinea` call per row).
- **L6 (T3):** `POST expenses/[expenseId]/attachments` attaches one support (same body and `validarSoporte` as an
  item of `soportes[]`; sign route reused as is). Assumptions: only the registrant may attach (same rule as PATCH),
  while the expense is REGISTRADO or RECHAZADO and the project EN_EJECUCION; the 5-support limit answers 400 like the
  create schema and is re-checked under the transaction; audit is one `EDITAR`/`gasto` row on field `soportes`
  (count before -> after). Validate answers 409 `Adjunta al menos un soporte al gasto antes de validarlo.` with no live
  support (checked in the route from `GASTO_INCLUDE`; supports are never removed from an expense, so no lock re-check).
  The existing validate fixtures now carry one support (single creation always has 1-5). UI: `Validar` disabled with the
  reason in the Gastos tab; `AdjuntarSoporte` in the Soporte cell. Gap: the cross-project validation queue
  (`expense-validation-queue.tsx`, `/expense-validations`) is outside the allowed surfaces, so its Validar stays enabled
  and shows the API 409 inline.
- **L7 (T4):** `GastosImportDialog` (Importar gastos: template, validate preview per row, import valid rows, result with
  rejected rows and the attach-support reminder) mounted next to "Registrar gasto" with the same visibility; hooks
  `useImportExpenses` / `downloadExpensesTemplate`; OpenAPI paths for import, template and attachments (validate 409
  documented); guide (limits entry removed, new paragraph) in `.md` and `.html` (the `.pdf` is not regenerated) and plan row B8.
- **L8 (2026-10-26, parent):** Closed the L6 gap: the cross-project validation queue reports `sin_soporte` and disables
  Validar with the reason (`92cc23a`). Independent verification (item 2, permissions/guards): no blockers, S1–S8 pass.
  Its probes are committed as regression tests (`attachments/route.guard.test.ts`, `validate/route.soporte.test.ts`,
  `import/route.rules.test.ts`, 83 tests). Advisories kept for later: `modo` other than `validar` applies the import
  (same as B2); the 5-support re-check has no row lock (same as progress attachments); a member COLABORADOR may
  import, like POST /expenses (`canAccessProject`); attach is registrant-only (L6 assumption, a possible product question).
- **L9 (2026-10-26, close):** Guards-only RDD review (`26be04b` + `92cc23a`, lenses risk + reliability) approved and
  acknowledged. Merged as #95 (`29a5082`) after one e2e rerun; the failing spec (`clientes.spec.ts:21`) was an
  unrelated race in the clients search debounce, fixed in #96 (`51c957a`). Feature closed; follow-ups live in
  `docs/archive/plan-trabajo-restante.md` §10.
