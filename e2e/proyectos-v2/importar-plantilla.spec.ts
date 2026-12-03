import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { fichaHref, login } from "./helpers";

// Guide §5 (borrador) + §2 «Importar plantilla». The fixture targets PRY-2026-002, a BORRADOR project the demo seed
// already filled with another structure. odd/tasks/reimportar-plantilla.md: an import UPDATES by code — the fixture's
// codes (O1..O3, A1.1..A3.3) are added or overwritten, the project's other rows are kept. Uploading the same file again
// changes nothing (S1, S2). Local demo DB only.
const FIXTURE = path.join(__dirname, "..", "fixtures", "plantilla-po-ejemplo-importable.xlsx");

/** Opens the import dialog, uploads the fixture and validates it; returns the dialog. */
async function validarFixture(page: Page) {
  await page.getByRole("button", { name: "Importar plantilla" }).click();
  const dialog = page.getByRole("dialog", { name: "Importar plantilla de proyecto" });
  await expect(dialog.getByRole("button", { name: "Validar plantilla" })).toBeDisabled();
  await dialog.locator('input[type="file"]').setInputFiles(FIXTURE);
  await dialog.getByRole("button", { name: "Validar plantilla" }).click();
  await expect(dialog.getByText("La plantilla es válida.")).toBeVisible({ timeout: 60_000 });
  await expect(dialog.getByTestId("import-errores")).toHaveCount(0);
  await expect(dialog.getByTestId("import-resumen")).toContainText(/3 objetivos/);
  return dialog;
}

test("PRY-2026-002: import the PO template by code, then re-import it with no changes; Gantt by week", async ({ page }) => {
  await login(page, "admin");
  await page.goto(await fichaHref(page, "PRY-2026-002"));
  await page.getByRole("tab", { name: "Actividades" }).click();

  const dialog = await validarFixture(page);
  await dialog.getByRole("button", { name: "Confirmar importación" }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });

  // The fixture's 3 objectives (O1..O3) and their 12 activities are there; the project's own rows are kept beside them.
  const lista = page.getByRole("tabpanel", { name: "Lista" });
  await expect(lista.getByText("Formalizar bajo la figura jurídica idónea").first()).toBeVisible({ timeout: 30_000 });
  expect(await lista.getByRole("button", { name: /^Editar objetivo / }).count()).toBeGreaterThanOrEqual(3);
  expect(await lista.getByRole("button", { name: /^Editar actividad / }).count()).toBeGreaterThanOrEqual(12);

  // S1/S2: the same file again matches every code — nothing is added, nothing is overwritten.
  const otra = await validarFixture(page);
  const fusion = otra.getByTestId("import-fusion");
  await expect(fusion).toContainText(/Sin cambios: 3 objetivos/);
  await expect(fusion).not.toContainText("Se agregan");
  await expect(fusion).not.toContainText("Se actualizan");
  await otra.getByRole("button", { name: "Confirmar importación" }).click();
  await expect(otra).toBeHidden({ timeout: 60_000 });

  // Cronograma (week Gantt)
  await page.getByRole("tab", { name: "Cronograma" }).click();
  const gantt = page.getByRole("tabpanel", { name: "Cronograma" });
  await expect(gantt.getByText(/S1\b/).first()).toBeVisible();
  await expect(gantt.getByText(/S17\b/).first()).toBeVisible();
  for (const code of ["O1", "O2", "O3", "A1.1", "A3.3"]) await expect(gantt.getByText(code, { exact: true })).toBeVisible();
});
