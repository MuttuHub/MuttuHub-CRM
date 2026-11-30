import { expect, test } from "@playwright/test";
import { login, pickOption } from "./helpers";

// Post-launch smoke of the S18 chain (#231–#242) on the local demo DB: a posición propia
// project with one ally, its project report, and a tag shared by the project, an
// opportunity and a bitácora entry of the ally, read back through the tag report.
// Creates one draft project, one bitácora entry and tags one opportunity per run.

const ALIADO = "Fundación Tejiendo Caribe";

// The dev server compiles each page and API route on its first request, which can exceed the defaults.
test.use({ actionTimeout: 180_000, navigationTimeout: 300_000 });

test("posición propia with an ally, project report and tag report with tagged opportunity and bitácora", async ({
  page,
}) => {
  await login(page, "gerencia", "/proyectos/nuevo");

  // Create form: «Tipo de proyecto» → posición propia, one initial ally, one tag.
  await page.getByRole("radio", { name: /posición propia/i }).check();
  await expect(page.getByRole("combobox", { name: "Cliente", exact: true })).toHaveCount(0);
  await pickOption(page, "Cliente aliado", ALIADO);
  await expect(page.getByLabel(`Aliado: ${ALIADO}`)).toBeVisible();

  const nombre = `E2E posición propia ${Date.now()}`;
  await page.getByRole("textbox", { name: "Nombre" }).fill(nombre);
  await pickOption(page, "Departamento", "Antioquia");
  await pickOption(page, "Municipio", "Medellín");
  await page.getByRole("textbox", { name: "Fecha de inicio" }).fill("2026-12-01");
  await page.getByRole("textbox", { name: "Fecha de fin" }).fill("2027-03-01");
  const chip = page.getByRole("group", { name: "Etiquetas" }).getByRole("button").first();
  const etiqueta = (await chip.textContent())!.trim();
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Crear proyecto y continuar" }).click();
  await page.waitForURL(/proyecto=[0-9a-f-]{36}/, { timeout: 60_000 });
  const proyectoId = new URL(page.url()).searchParams.get("proyecto")!;

  // The ally was created with the project, through the allies API.
  const alliesRes = await page.request.get(`/api/v1/projects/${proyectoId}/allies`);
  expect(alliesRes.ok()).toBe(true);
  const allies = JSON.stringify(await alliesRes.json());
  expect(allies).toContain(ALIADO);

  // Ficha: the «Aliados» tile lists the ally (its list loads after the heading).
  await page.goto(`/proyectos/${proyectoId}`);
  await expect(page.getByRole("heading", { name: nombre })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Aliados", level: 3 })).toBeVisible();
  await expect(page.getByText(ALIADO).first()).toBeVisible({ timeout: 60_000 });
  const clienteId = /"cliente":\{"id":"([^"]+)"/.exec(allies)?.[1] ?? /"cliente_id":"([^"]+)"/.exec(allies)?.[1];
  expect(clienteId).toBeTruthy();

  // Tag one of the ally's opportunities (S18, optional tags) and log a tagged bitácora entry.
  const oppsRes = await page.request.get(`/api/v1/clients/${clienteId}/opportunities`);
  expect(oppsRes.ok()).toBe(true);
  const { oportunidades } = (await oppsRes.json()) as {
    oportunidades: Array<{ id: string; nombre: string; estado: string }>;
  };
  const abierta = oportunidades.find((o) => !["GANADA", "PERDIDA"].includes(o.estado));
  if (abierta) {
    const patch = await page.request.patch(`/api/v1/clients/${clienteId}/opportunities/${abierta.id}`, {
      data: { etiquetas: [etiqueta] },
    });
    expect(patch.ok(), `PATCH ${patch.status()} ${await patch.text()}`).toBe(true);
  }
  const texto = `E2E nota etiquetada ${Date.now()}`;
  const log = await page.request.post(`/api/v1/clients/${clienteId}/log`, {
    data: { texto, etiquetas: [etiqueta] },
  });
  expect(log.status()).toBe(201);

  // Project report: the ally is there; its Excel downloads.
  const proyecto = await page.request.get(`/api/v1/reports/project?proyecto_id=${proyectoId}`);
  expect(proyecto.ok()).toBe(true);
  expect(JSON.stringify(await proyecto.json())).toContain(ALIADO);
  const proyectoXlsx = await page.request.get(`/api/v1/reports/project/export?proyecto_id=${proyectoId}&formato=xlsx`);
  expect(proyectoXlsx.ok()).toBe(true);
  expect(proyectoXlsx.headers()["content-type"]).toContain("spreadsheetml");

  // Tag report: the project, the tagged opportunity and the tagged bitácora entry.
  const tag = await page.request.get(`/api/v1/reports/tag?etiqueta=${encodeURIComponent(etiqueta)}`);
  expect(tag.ok()).toBe(true);
  const reporte = (await tag.json()) as {
    proyectos: Array<{ id: string }>;
    oportunidades: Array<{ id: string }> | null;
    bitacora: Array<{ texto: string }>;
  };
  expect(JSON.stringify(reporte.proyectos)).toContain(proyectoId);
  expect(reporte.bitacora.map((b) => b.texto)).toContain(texto);
  if (abierta) expect(reporte.oportunidades?.map((o) => o.id)).toContain(abierta.id);
  const tagXlsx = await page.request.get(
    `/api/v1/reports/tag/export?etiqueta=${encodeURIComponent(etiqueta)}&formato=xlsx`,
  );
  expect(tagXlsx.ok()).toBe(true);
  expect(tagXlsx.headers()["content-type"]).toContain("spreadsheetml");

  // Reportes page renders both new tabs.
  await page.goto("/reportes");
  for (const tab of [/etiqueta/i, /proyecto/i]) {
    await expect(page.getByRole("tab", { name: tab }).first()).toBeVisible({ timeout: 60_000 });
  }
});
