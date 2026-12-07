import { expect, test } from "@playwright/test";
import { login, openCliente } from "./helpers";

// Guide §10 (what changed in Clientes).

test("sub-navigation lists «Oportunidades» with its board and «Mapa» with the allies map (V5)", async ({ page }) => {
  await login(page, "gerencia", "/clientes");
  const nav = page.getByRole("navigation", { name: "Secciones de clientes" });
  for (const s of ["Aliados", "Oportunidades", "Mapa", "Interacciones", "Relaciones", "Salud", "Automatizaciones"]) {
    await expect(nav.getByRole("link", { name: s, exact: true })).toBeVisible();
  }

  // V1: the board replaced the redirect, with the seven stages the PO agreed on.
  await nav.getByRole("link", { name: "Oportunidades", exact: true }).click();
  await expect(page).toHaveURL(/\/clientes\/oportunidades$/);
  for (const etapa of [
    "Revisión TDR",
    "En formulación",
    "Enviada · seguimiento",
    "En negociación",
    "Aceptada",
    "Rechazada",
    "En espera",
  ]) {
    await expect(page.getByText(etapa, { exact: true }).first()).toBeVisible();
  }

  // V5: Mapa is built, so its route no longer redirects to /clientes.
  await nav.getByRole("link", { name: "Mapa", exact: true }).click();
  await expect(page).toHaveURL(/\/clientes\/mapa$/);
  await expect(page.getByText("La cobertura de aliados por departamento.", { exact: false })).toBeVisible();
});

test("gerencia: first-contact date is human readable; «Crear proyecto» opens the stepper with the client preselected", async ({ page }) => {
  await login(page, "gerencia", "/clientes");
  const dialog = await openCliente(page, "Universidad Central del Valle");
  const general = dialog.getByRole("tabpanel", { name: "General" });
  const fecha = general.locator("dt", { hasText: "Fecha de primer contacto" }).locator("xpath=following-sibling::*[1]");
  const text = (await fecha.innerText()).trim();
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  // S1: the client sheet shows the canonical short date («01 ago 2026»), never ISO and never the ICU wording.
  expect(text).toMatch(/^\d{2} (ene|feb|mar|abr|may|jun|jul|ago|sep|oct|nov|dic) \d{4}$/u);

  await dialog.getByRole("link", { name: "Crear proyecto" }).click();
  await expect(page).toHaveURL(/\/proyectos\/nuevo\?cliente=/);
  await expect(page.getByRole("combobox", { name: "Cliente" })).toHaveValue("Universidad Central del Valle");
  await expect(page.getByLabel("Datos del cliente")).toBeVisible();
});

test("colaborador: reads any client, General tab shows values (not «—»), and may create a project", async ({ page }) => {
  await login(page, "colaborador", "/clientes");
  // A client the colaborador does NOT own (seed: responsable Laura Jiménez, EMPRESA_PRIVADA).
  const dialog = await openCliente(page, "Textiles del Caribe S.A.");
  const general = dialog.getByRole("tabpanel", { name: "General" });
  await expect(general.getByRole("combobox", { name: "Tipo de cliente" })).toBeDisabled();
  await expect(general.getByRole("combobox", { name: "Tipo de cliente" })).toContainText("Empresa privada");
  await expect(general.getByRole("combobox", { name: "Responsable interno" })).toContainText(
    "Laura Jiménez",
  );
  for (const label of ["Nombre", "Ubicación", "Canal de contacto inicial", "Fecha de primer contacto"]) {
    const dd = general.locator("dt", { hasText: label, }).first().locator("xpath=following-sibling::*[1]");
    const t = (await dd.innerText()).trim();
    expect(t, `${label} must show a value`).not.toBe("");
    expect(t, `${label} must not be «—»`).not.toBe("—");
  }
  await expect(dialog.getByRole("button", { name: "Editar" })).toHaveCount(0);
  // S1/S8: every role creates projects and reads every client.
  await expect(dialog.getByRole("link", { name: "Crear proyecto" })).toBeVisible();
  // The commercial cycle keeps its own gate.
  await expect(dialog.getByRole("tab", { name: "Oportunidades" })).toHaveCount(0);
});

test("coordinador sees «Crear proyecto» on a client ficha (S1)", async ({ page }) => {
  await login(page, "coordinador", "/clientes");
  const dialog = await openCliente(page, "Universidad Central del Valle");
  await expect(dialog.getByRole("link", { name: "Crear proyecto" })).toBeVisible();
});
