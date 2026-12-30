// Carril X · X5: pestaña "Documentos" de la ficha. Una sola lista de todos los soportes del proyecto,
// agrupada por origen, con filtro por origen y buscador por nombre. Las queries son reales; solo se
// burla `fetch`.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectListRow, ProjectSupport } from "@/hooks/projects"
import { FichaDocumentos } from "./ficha-documentos"

function createWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  wrapper.displayName = "QueryClientTestWrapper"
  return wrapper
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

const PROYECTO: ProjectListRow = {
  id: "p1",
  codigo: "PRY-2026-001",
  nombre: "Fortalecimiento",
  estado: "EN_EJECUCION",
  origen: "INDEPENDIENTE",
  cliente: { id: "c1", nombre: "Alcaldía" },
  responsable: null,
  fecha_inicio: "2026-10-05",
  fecha_fin: "2027-01-29",
  duracion_semanas: 17,
  valor_total: "83500000.00",
  diferencia_valor_oportunidad: null,
  alertas: [],
  beneficiarios_meta: null,
  lineas: [],
  municipios: [],
}

const soporte = (id: string, origen: ProjectSupport["origen"], nombre: string, over: Partial<ProjectSupport> = {}): ProjectSupport => ({
  id,
  nombre,
  tipo: "archivo",
  tipo_mime: "application/pdf",
  tamano_bytes: 100,
  origen,
  origen_id: `${origen}-1`,
  vinculo: null,
  url_externa: null,
  gasto_estado: null,
  gasto_supera: false,
  subido_por: "Ana",
  subido_por_id: "u-ana",
  created_at: "2026-10-16T12:00:00.000Z",
  ...over,
})

const SOPORTES: ProjectSupport[] = [
  soporte("s1", "avance", "acta-visita.pdf", {
    vinculo: "1.3-E1 · Acta de visita",
    actividad: { id: "a1", codigo: "1.3", nombre: "Acompañamiento" },
    entregable: { codigo: "1.3-E1", descripcion: "Acta de visita" },
  }),
  soporte("s2", "gasto", "factura-100.pdf", {
    vinculo: "Gasto FV-4007 · Material de oficina",
    gasto_estado: "REGISTRADO",
    gasto: { numero_documento: "FV-4007", descripcion: "Material de oficina", monto: "450000.00" },
  }),
  soporte("s3", "indicador", "medicion-octubre.xlsx", {
    tipo_mime: "application/vnd.ms-excel",
    vinculo: "I1 · Satisfacción",
    indicador: { codigo: "I1", nombre: "Satisfacción" },
  }),
  soporte("s4", "proyecto", "convenio-2026.pdf", {
    tipo: "enlace",
    origen_id: null,
    url_externa: "https://docs.example/convenio",
  }),
]

describe("FichaDocumentos", () => {
  const fetchMock = vi.fn()

  function setup({
    soportes = SOPORTES,
    status = 200,
    pendiente = false,
    onVerActividades,
    onVerFinanzas,
    onVerIndicadores,
  }: {
    soportes?: ProjectSupport[] | null
    status?: number
    pendiente?: boolean
    onVerActividades?: () => void
    onVerFinanzas?: () => void
    onVerIndicadores?: () => void
  } = {}) {
    fetchMock.mockImplementation((input: unknown) => {
      const url = String(input)
      if (url.endsWith("/supports")) {
        if (pendiente) return new Promise(() => {})
        return Promise.resolve(
          status === 200 ? jsonResponse({ soportes }) : jsonResponse({ error: "Falló el servidor." }, status),
        )
      }
      if (url.includes("/attachments/")) {
        return Promise.resolve(jsonResponse({ tipo: "archivo", url: "https://s.example/dl", expires_in: 60 }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    return render(
      <FichaDocumentos
        proyecto={PROYECTO}
        onVerActividades={onVerActividades}
        onVerFinanzas={onVerFinanzas}
        onVerIndicadores={onVerIndicadores}
      />,
      { wrapper: createWrapper() },
    )
  }

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  // Z3-2: `created_at` is a full ISO timestamp; the row used a calendar-day parser and always showed "—".
  it("shows who uploaded each document and the day, apart from where it comes from", async () => {
    setup()

    const lista = await screen.findByTestId("documentos-lista")
    const fila = within(lista).getAllByTestId("documento-fila")[0]
    const subio = within(fila).getByTestId("documento-subio")
    expect(subio).toHaveTextContent(/^Ana · 16 oct 2026$/)
    // T11 D8: on desktop the name and the day are two lines, as in the prototype.
    expect(within(subio).getByText("Ana").className).toMatch(/(^|\s)md:block(\s|$)/)
    expect(within(subio).getByText("16 oct 2026").className).toMatch(/(^|\s)md:block(\s|$)/)
    // T11 D4: a file icon before the name.
    expect(within(fila).getByTestId("documento-icono")).toHaveAttribute("aria-hidden", "true")
    const origen = within(fila).getByTestId("documento-origen")
    expect(within(origen).getByText("1.3 · Acompañamiento")).toBeInTheDocument()
    expect(within(origen).getByText("Entregable E1 · Acta de visita")).toBeInTheDocument()
    // The format label («PDF», «Enlace») is gone from the row.
    expect(fila).not.toHaveTextContent("PDF")
  })

  it("leaves the mobile separator out when the upload date is missing (R3-uploader-separator-without-date)", async () => {
    setup({ soportes: [soporte("s1", "avance", "acta.pdf", { subido_por: "Ana", created_at: "" })] })

    const lista = await screen.findByTestId("documentos-lista")
    const fila = within(lista).getAllByTestId("documento-fila")[0]
    expect(within(fila).getByTestId("documento-subio")).toHaveTextContent(/^Ana$/)
  })

  it("gives the documents help hint the default touch area instead of a custom overlay (R3-documentos-hint-overlay)", async () => {
    setup()

    const ayuda = await screen.findByRole("button", { name: "Ayuda: Qué documentos aparecen aquí" })
    expect(ayuda.className).not.toMatch(/after:-inset-3/)
    expect(ayuda.className).toMatch(/after:-inset-2/)
  })

  it("titles the tab «Documentos del proyecto» and explains it behind an ⓘ", async () => {
    const user = userEvent.setup()
    setup()

    expect(await screen.findByRole("heading", { name: "Documentos del proyecto" })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Ayuda: Qué documentos aparecen aquí" }))
    expect(await screen.findByText(/Cada uno se sube desde donde nace/)).toBeInTheDocument()
  })

  it("groups every support by origin, entregables first, with the count of each group", async () => {
    setup()

    await screen.findByTestId("documentos-lista")
    const grupos = screen.getAllByRole("heading", { level: 4 }).map((h) => h.textContent)
    expect(grupos).toEqual([
      "Soportes de entregables · 1",
      "Soportes de gastos · 1",
      "Soportes de indicadores · 1",
      "Documentos del proyecto · 1",
    ])

    const entregables = screen.getByTestId("documentos-grupo-avance")
    expect(within(entregables).getByText("acta-visita.pdf")).toBeInTheDocument()
    expect(within(screen.getByTestId("documentos-grupo-gasto")).getByText("factura-100.pdf")).toBeInTheDocument()
    expect(within(screen.getByTestId("documentos-grupo-indicador")).getByText("medicion-octubre.xlsx")).toBeInTheDocument()
    expect(within(screen.getByTestId("documentos-grupo-proyecto")).getByText("convenio-2026.pdf")).toBeInTheDocument()
    expect(screen.getAllByTestId("documento-fila")).toHaveLength(4)
  })

  // T11 D9: a project document says where it comes from, as in the prototype.
  it("says «Del proyecto» and how a project document was added", async () => {
    setup({
      soportes: [
        soporte("p1", "proyecto", "convenio.pdf", { origen_id: null }),
        soporte("p2", "proyecto", "acta.pdf", { tipo: "enlace", origen_id: null, url_externa: "https://x.example/a" }),
      ],
    })

    const [archivo, enlace] = await screen.findAllByTestId("documento-origen")
    expect(archivo).toHaveTextContent("Del proyectoArchivo subido con «Subir documento»")
    expect(enlace).toHaveTextContent("Del proyectoEnlace subido con «Subir documento»")
  })

  it("splits a gasto origin into its number and amount, and its description (D6)", async () => {
    setup()

    const grupo = await screen.findByTestId("documentos-grupo-gasto")
    const origen = within(grupo).getByTestId("documento-origen")
    expect(within(origen).getByText("Gasto FV-4007 · $ 450.000")).toBeInTheDocument()
    expect(within(origen).getByText("Material de oficina")).toBeInTheDocument()
  })

  it("renders each origin as a link to its tab with a second line (D6)", async () => {
    const user = userEvent.setup()
    const onVerActividades = vi.fn()
    const onVerFinanzas = vi.fn()
    const onVerIndicadores = vi.fn()
    setup({ onVerActividades, onVerFinanzas, onVerIndicadores })

    const entregables = await screen.findByTestId("documentos-grupo-avance")
    const origenAvance = within(entregables).getByTestId("documento-origen")
    const enlaceActividad = within(origenAvance).getByRole("button", { name: "1.3 · Acompañamiento" })
    expect(enlaceActividad.className).toMatch(/(^|\s)underline(\s|$)/)
    expect(within(origenAvance).getByText("Entregable E1 · Acta de visita")).toBeInTheDocument()
    await user.click(enlaceActividad)
    expect(onVerActividades).toHaveBeenCalledTimes(1)

    const gastos = screen.getByTestId("documentos-grupo-gasto")
    const origenGasto = within(gastos).getByTestId("documento-origen")
    const enlaceGasto = within(origenGasto).getByRole("button", { name: "Gasto FV-4007 · $ 450.000" })
    expect(within(origenGasto).getByText("Material de oficina")).toBeInTheDocument()
    await user.click(enlaceGasto)
    expect(onVerFinanzas).toHaveBeenCalledTimes(1)

    const indicadores = screen.getByTestId("documentos-grupo-indicador")
    const origenIndicador = within(indicadores).getByTestId("documento-origen")
    const enlaceIndicador = within(origenIndicador).getByRole("button", { name: "Indicador I1" })
    expect(within(origenIndicador).getByText("Satisfacción")).toBeInTheDocument()
    await user.click(enlaceIndicador)
    expect(onVerIndicadores).toHaveBeenCalledTimes(1)
  })

  it("keeps the origin first lines as plain text when the ficha cannot switch tabs (D6)", async () => {
    setup()

    const lista = await screen.findByTestId("documentos-lista")
    const orígenes = within(lista).getAllByTestId("documento-origen")
    for (const origen of orígenes) expect(within(origen).queryByRole("button")).not.toBeInTheDocument()
    expect(within(orígenes[0]).getByText("1.3 · Acompañamiento")).toBeInTheDocument()
    expect(within(orígenes[0]).getByText("Entregable E1 · Acta de visita")).toBeInTheDocument()
    expect(orígenes[3]).toHaveTextContent("Del proyectoEnlace subido con «Subir documento»")
  })

  it("shows «La actividad ya no existe.» with the deliverable ref when the activity is gone (D6)", async () => {
    setup({
      soportes: [
        soporte("a1", "avance", "acta.pdf", {
          vinculo: "1.3-E1 · Acta de visita",
          actividad: null,
          entregable: { codigo: "1.3-E1", descripcion: "Acta de visita" },
        }),
      ],
      onVerActividades: vi.fn(),
    })

    const origen = await screen.findByTestId("documento-origen")
    expect(within(origen).getByText("Entregable 1.3-E1")).toBeInTheDocument()
    expect(within(origen).getByText("La actividad ya no existe.")).toBeInTheDocument()
    expect(within(origen).queryByRole("button")).not.toBeInTheDocument()
  })

  it("shows «El gasto ya no existe.» when the expense is gone (D6)", async () => {
    setup({
      soportes: [soporte("g1", "gasto", "factura.pdf", { vinculo: "Gasto FV-4007 · Material", gasto: null })],
      onVerFinanzas: vi.fn(),
    })

    const origen = await screen.findByTestId("documento-origen")
    expect(within(origen).getByText("Gasto FV-4007")).toBeInTheDocument()
    expect(within(origen).getByText("El gasto ya no existe.")).toBeInTheDocument()
    expect(within(origen).queryByRole("button")).not.toBeInTheDocument()
  })

  it("falls back to «Medición del indicador» when the indicator has no name (D6)", async () => {
    setup({
      soportes: [soporte("i1", "indicador", "medicion.xlsx", { indicador: { codigo: "I1", nombre: "" } })],
      onVerIndicadores: vi.fn(),
    })

    const origen = await screen.findByTestId("documento-origen")
    expect(within(origen).getByRole("button", { name: "Indicador I1" })).toBeInTheDocument()
    expect(within(origen).getByText("Medición del indicador")).toBeInTheDocument()
  })

  // D7: the prototype's «Estado» column, for expense supports only.
  it("adds the «Estado» column to the list header", async () => {
    setup()

    await screen.findByTestId("documentos-lista")
    const cabecera = screen.getAllByText("Documento")[0].parentElement!
    expect(within(cabecera).getByText("Estado")).toBeInTheDocument()
  })

  it("shows «Gasto rechazado» for a rejected expense support, even when it also exceeds", async () => {
    setup({
      soportes: [
        soporte("g1", "gasto", "factura-rechazada.pdf", {
          vinculo: "Gasto FV-1 · Material",
          gasto_estado: "RECHAZADO",
          gasto_supera: true,
        }),
      ],
    })

    const fila = (await screen.findByText("factura-rechazada.pdf")).closest("li")!
    expect(within(fila).getByText("Gasto rechazado")).toBeInTheDocument()
    expect(within(fila).queryByText("Supera lo asignado")).not.toBeInTheDocument()
  })

  it("shows «Supera lo asignado» for an expense support that exceeds its assignment", async () => {
    setup({
      soportes: [
        soporte("g2", "gasto", "factura-excedida.pdf", {
          vinculo: "Gasto FV-2 · Material",
          gasto_estado: "REGISTRADO",
          gasto_supera: true,
        }),
      ],
    })

    const fila = (await screen.findByText("factura-excedida.pdf")).closest("li")!
    expect(within(fila).getByText("Supera lo asignado")).toBeInTheDocument()
    expect(within(fila).queryByText("Gasto rechazado")).not.toBeInTheDocument()
  })

  it("shows neither pill for a normal expense support nor for non-expense supports", async () => {
    setup({
      soportes: [
        soporte("g3", "gasto", "factura-normal.pdf", { vinculo: "Gasto FV-3 · Material", gasto_estado: "REGISTRADO" }),
        soporte("a2", "avance", "acta.pdf"),
        soporte("i2", "indicador", "medicion.xlsx"),
        soporte("p2", "proyecto", "convenio.pdf", { origen_id: null }),
      ],
    })

    await screen.findByTestId("documentos-lista")
    expect(screen.queryByText("Gasto rechazado")).not.toBeInTheDocument()
    expect(screen.queryByText("Supera lo asignado")).not.toBeInTheDocument()
  })

  it("counts each origin on its filter, filters by origin and hides the groups left empty", async () => {
    const user = userEvent.setup()
    setup()

    await screen.findByTestId("documentos-lista")
    const filtros = within(screen.getByRole("group", { name: "Filtrar por origen" }))
      .getAllByRole("button")
      .map((b) => b.textContent)
    expect(filtros).toEqual(["Todos · 4", "Entregables · 1", "Gastos · 1", "Indicadores · 1", "Del proyecto · 1"])

    await user.click(screen.getByRole("button", { name: "Gastos · 1" }))

    expect(screen.getByText("factura-100.pdf")).toBeInTheDocument()
    expect(screen.queryByText("acta-visita.pdf")).not.toBeInTheDocument()
    expect(screen.queryByTestId("documentos-grupo-avance")).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Gastos · 1" })).toHaveAttribute("aria-pressed", "true")
    // T10 C10: the active chip is dark (ink), as in the prototype.
    expect(screen.getByRole("button", { name: "Gastos · 1" }).className).toMatch(/(^|\s)bg-ink-900(\s|$)/)

    await user.click(screen.getByRole("button", { name: "Todos · 4" }))
    expect(screen.getAllByTestId("documento-fila")).toHaveLength(4)
  })

  // T11 D2: the prototype shows «Filtrar por origen» as a visible label that names the chip group.
  it("labels the origin chips with a visible «Filtrar por origen»", async () => {
    setup()

    await screen.findByTestId("documentos-lista")
    const etiqueta = screen.getByText("Filtrar por origen")
    const grupo = screen.getByRole("group", { name: "Filtrar por origen" })
    expect(grupo).toHaveAttribute("aria-labelledby", etiqueta.id)
  })

  it("searches by name or by code, ignoring case", async () => {
    const user = userEvent.setup()
    setup()

    await screen.findByTestId("documentos-lista")
    await user.type(screen.getByLabelText("Buscar por nombre o código"), "FACTURA")

    expect(screen.getAllByTestId("documento-fila")).toHaveLength(1)
    expect(screen.getByText("factura-100.pdf")).toBeInTheDocument()
    expect(screen.queryByTestId("documentos-grupo-avance")).not.toBeInTheDocument()

    await user.clear(screen.getByLabelText("Buscar por nombre o código"))
    await user.type(screen.getByLabelText("Buscar por nombre o código"), "fv-4007")
    expect(screen.getAllByTestId("documento-fila")).toHaveLength(1)
    expect(screen.getByText("factura-100.pdf")).toBeInTheDocument()

    await user.clear(screen.getByLabelText("Buscar por nombre o código"))
    await user.type(screen.getByLabelText("Buscar por nombre o código"), "e1")
    expect(screen.getAllByTestId("documento-fila")).toHaveLength(1)
    expect(screen.getByText("acta-visita.pdf")).toBeInTheDocument()
  })

  it("says so when the search or the filter leaves nothing", async () => {
    const user = userEvent.setup()
    setup()

    await screen.findByTestId("documentos-lista")
    await user.type(screen.getByLabelText("Buscar por nombre o código"), "no-existe")

    expect(screen.getByText("No hay documentos con este filtro.")).toBeInTheDocument()
    expect(screen.queryByTestId("documento-fila")).not.toBeInTheDocument()
    // T11 D12: as in the prototype, it names the search and offers to clear it.
    expect(screen.getByText("Ningún documento coincide con «no-existe».")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Limpiar búsqueda" }))
    expect(screen.getByLabelText("Buscar por nombre o código")).toHaveValue("")
    expect(screen.getAllByTestId("documento-fila")).toHaveLength(4)
  })

  it("explains the empty groups at the end of the list, and lets a filter at 0 be chosen", async () => {
    const user = userEvent.setup()
    setup({ soportes: SOPORTES.filter((s) => s.origen === "avance" || s.origen === "gasto") })

    const explicacion = await screen.findByTestId("documentos-vacios")
    expect(explicacion).toHaveTextContent(
      "Indicadores y Del proyecto no tienen documentos. Los soportes de las mediciones se adjuntan desde Actividades › Indicadores; los del proyecto (convenio, actas de inicio) los sube el equipo del proyecto.",
    )
    // T11 D11: the first sentence is bold, as in the prototype.
    expect(within(explicacion).getByText("Indicadores y Del proyecto no tienen documentos.").tagName).toBe("B")
    // Without permission to upload, «Subir documento» is not mentioned.
    expect(explicacion).not.toHaveTextContent("Subir documento")

    await user.click(screen.getByRole("button", { name: "Indicadores · 0" }))
    expect(screen.getByRole("button", { name: "Indicadores · 0" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.queryByTestId("documento-fila")).not.toBeInTheDocument()
    expect(screen.getByTestId("documentos-vacios")).toHaveTextContent(
      "Indicadores no tiene documentos. Los soportes de las mediciones se adjuntan desde Actividades › Indicadores.",
    )
  })

  // T11 D11: «Actividades › Indicadores» is a link to the Actividades tab, as in the prototype.
  it("links «Actividades › Indicadores» in the explanation to the Actividades tab", async () => {
    const user = userEvent.setup()
    const onVerIndicadores = vi.fn()
    fetchMock.mockImplementation((input: unknown) =>
      Promise.resolve(
        String(input).endsWith("/supports") ? jsonResponse({ soportes: [SOPORTES[0]] }) : jsonResponse({}),
      ),
    )
    render(<FichaDocumentos proyecto={PROYECTO} onVerIndicadores={onVerIndicadores} />, { wrapper: createWrapper() })

    const explicacion = await screen.findByTestId("documentos-vacios")
    await user.click(within(explicacion).getByRole("button", { name: "Actividades › Indicadores" }))
    expect(onVerIndicadores).toHaveBeenCalledTimes(1)
  })

  it("shows no explanation when no group is empty", async () => {
    setup()

    await screen.findByTestId("documentos-lista")
    expect(screen.queryByTestId("documentos-vacios")).not.toBeInTheDocument()
  })

  it("shows the empty state when the project has no supports", async () => {
    setup({ soportes: [] })

    expect(await screen.findByText("Este proyecto todavía no tiene documentos.")).toBeInTheDocument()
    // T11 D13: the prototype adds where supports come from.
    expect(screen.getByText("Los soportes aparecen aquí cuando se registran avances, gastos o mediciones.")).toBeInTheDocument()
    expect(screen.queryByTestId("documentos-lista")).not.toBeInTheDocument()
  })

  it("shows the API error inline and a skeleton while loading", async () => {
    const { unmount } = setup({ status: 500 })
    expect(await screen.findByRole("alert")).toHaveTextContent("Falló el servidor.")
    unmount()

    setup({ pendiente: true })
    expect(screen.getByTestId("documentos-cargando")).toBeInTheDocument()
  })

  it("downloads an expense support through its signed URL in the same tab and opens an external link apart", async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    vi.stubGlobal("open", open)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    setup()

    await screen.findByTestId("documentos-lista")

    const factura = within(screen.getByTestId("documentos-grupo-gasto")).getByText("factura-100.pdf").closest("li")!
    await user.click(within(factura).getByRole("button", { name: /^Abrir / }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/expenses/gasto-1/attachments/s2/download", expect.any(Object)),
    )
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect((click.mock.contexts[0] as HTMLAnchorElement).href).toBe("https://s.example/dl?download=")
    expect(open).not.toHaveBeenCalled()

    const convenio = within(screen.getByTestId("documentos-grupo-proyecto")).getByText("convenio-2026.pdf").closest("li")!
    await user.click(within(convenio).getByRole("button", { name: /^Abrir / }))
    expect(open).toHaveBeenCalledWith("https://docs.example/convenio", "_blank", "noopener,noreferrer")
    click.mockRestore()
  })

  it("disables Abrir for an indicator without a link (enough to read its metadata)", async () => {
    setup()

    const grupo = await screen.findByTestId("documentos-grupo-indicador")
    expect(within(grupo).getByRole("button", { name: /^Abrir / })).toBeDisabled()
  })

  it.each([
    ["proyecto", { tipo: "enlace", origen_id: null, url_externa: null }],
    ["avance", { origen_id: null, url_externa: null }],
    ["gasto", { origen_id: null, url_externa: null }],
  ] as const)("disables Abrir for a %s support with nothing to open", async (origen, over) => {
    setup({ soportes: [soporte("x1", origen, "sin-nada.pdf", over)] })

    const fila = (await screen.findByText("sin-nada.pdf")).closest("li")!
    expect(within(fila).getByRole("button", { name: /^Abrir / })).toBeDisabled()
  })
})

describe("FichaDocumentos: project documents (upload, open, delete)", () => {
  const fetchMock = vi.fn()

  type Usuario = { id: string; rol: string }
  const GERENTE: Usuario = { id: "u-ger", rol: "GERENCIA" }
  const COORDINADORA: Usuario = { id: "u-coord", rol: "COORDINADOR" }
  const COLABORADOR: Usuario = { id: "u-col", rol: "COLABORADOR" }

  const PROPIOS: ProjectSupport[] = [
    soporte("a1", "avance", "acta-visita.pdf", { subido_por_id: "u-coord" }),
    soporte("d1", "proyecto", "contrato.pdf", { origen_id: null, subido_por_id: "u-coord" }),
    soporte("d2", "proyecto", "convenio.pdf", { origen_id: null, subido_por_id: "u-ger" }),
  ]

  function setup({
    usuario = GERENTE,
    miembro = false,
    estado = "EN_EJECUCION",
    soportes = PROPIOS,
  }: { usuario?: Usuario; miembro?: boolean; estado?: string; soportes?: ProjectSupport[] } = {}) {
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/v1/auth/me") return Promise.resolve(jsonResponse({ usuario: { ...usuario, nombre: "Yo" } }))
      if (url.endsWith("/members")) {
        const miembros = miembro
          ? [{ id: "m1", usuario: { id: usuario.id, nombre: "Yo", rol: usuario.rol }, agregado_por_id: "x", created_at: "", removed_at: null }]
          : []
        return Promise.resolve(jsonResponse({ miembros }))
      }
      if (url.endsWith("/supports")) return Promise.resolve(jsonResponse({ soportes }))
      if (url.endsWith("/download")) {
        return Promise.resolve(jsonResponse({ tipo: "archivo", url: "https://s.example/doc", expires_in: 60 }))
      }
      if (init?.method === "DELETE") return Promise.resolve(jsonResponse({ soporte: { id: "d1" } }))
      return Promise.resolve(jsonResponse({}))
    })
    return render(<FichaDocumentos proyecto={{ ...PROYECTO, estado } as ProjectListRow} />, { wrapper: createWrapper() })
  }

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("offers «Subir documento» to a manager in an editable estado, also when the list is empty", async () => {
    setup({ soportes: [] })
    // T11 D13: besides the header one, the empty state carries its own «Subir documento», as in the prototype.
    expect(await screen.findAllByRole("button", { name: "Subir documento" })).toHaveLength(2)
    expect(screen.getByText("Este proyecto todavía no tiene documentos.")).toBeInTheDocument()
  })

  it("mentions «Subir documento» in the empty-group explanation only to who can use it", async () => {
    setup({ soportes: [PROPIOS[0]] })

    const explicacion = await screen.findByTestId("documentos-vacios")
    await waitFor(() =>
      expect(explicacion).toHaveTextContent(
        "Gastos, Indicadores y Del proyecto no tienen documentos. Los soportes de gastos se adjuntan al registrar el gasto en Finanzas; los de las mediciones, desde Actividades › Indicadores; los del proyecto (convenio, actas de inicio), con «Subir documento».",
      ),
    )
  })

  it("names each Abrir button after its document", async () => {
    setup()

    const fila = (await screen.findByText("contrato.pdf")).closest("li")!
    expect(within(fila).getByRole("button", { name: "Abrir contrato.pdf" })).toBeInTheDocument()
  })

  it("opens the upload dialog", async () => {
    const user = userEvent.setup()
    setup()
    await user.click(await screen.findByRole("button", { name: "Subir documento" }))
    expect(await screen.findByRole("dialog")).toHaveTextContent("Subir documento")
  })

  it.each([
    ["a COLABORADOR", { usuario: COLABORADOR }],
    ["a COORDINADOR who is not a member", { usuario: COORDINADORA }],
    ["a manager on a SUSPENDIDO project (frozen, B7)", { estado: "SUSPENDIDO" }],
    ["a manager on a CERRADO project", { estado: "CERRADO" }],
    ["a manager on a CANCELADO project", { estado: "CANCELADO" }],
  ] as const)("hides «Subir documento» and Eliminar from %s", async (_caso, opciones) => {
    setup(opciones)
    await screen.findByTestId("documentos-lista")
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/v1/auth/me", expect.any(Object)))
    expect(screen.queryByRole("button", { name: "Subir documento" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /^Eliminar/ })).not.toBeInTheDocument()
  })

  it("downloads a project file through its own download route, in the same tab (S4)", async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    vi.stubGlobal("open", open)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    setup()

    const fila = (await screen.findByText("contrato.pdf")).closest("li")!
    await user.click(within(fila).getByRole("button", { name: /^Abrir / }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/supports/d1/download", expect.any(Object)),
    )
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect((click.mock.contexts[0] as HTMLAnchorElement).href).toBe("https://s.example/doc?download=")
    expect(open).not.toHaveBeenCalled()
    click.mockRestore()
  })

  it("lets a manager delete any project document, after confirming, and never other origins", async () => {
    const user = userEvent.setup()
    setup()

    const grupo = await screen.findByTestId("documentos-grupo-proyecto")
    await waitFor(() => expect(within(grupo).getAllByRole("button", { name: /^Eliminar/ })).toHaveLength(2))
    expect(within(screen.getByTestId("documentos-grupo-avance")).queryByRole("button", { name: /^Eliminar/ })).not.toBeInTheDocument()

    await user.click(within(grupo).getByRole("button", { name: "Eliminar contrato.pdf" }))
    const dialogo = await screen.findByRole("dialog")
    expect(dialogo).toHaveTextContent("Eliminar documento")
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/projects/p1/supports/d1", expect.anything())
    await user.click(within(dialogo).getByRole("button", { name: "Eliminar" }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/projects/p1/supports/d1",
        expect.objectContaining({ method: "DELETE" }),
      ),
    )
  })

  it("locks Cancelar while the delete is in flight", async () => {
    const user = userEvent.setup()
    setup()
    const responder = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) =>
      init?.method === "DELETE" ? new Promise(() => {}) : responder(input, init),
    )

    const grupo = await screen.findByTestId("documentos-grupo-proyecto")
    await user.click(await within(grupo).findByRole("button", { name: "Eliminar contrato.pdf" }))
    const dialogo = await screen.findByRole("dialog")
    await user.click(within(dialogo).getByRole("button", { name: "Eliminar" }))

    expect(await within(dialogo).findByRole("button", { name: "Eliminando…" })).toBeDisabled()
    expect(within(dialogo).getByRole("button", { name: "Cancelar" })).toBeDisabled()
  })

  it("lets a member COORDINADOR delete only their own uploads", async () => {
    setup({ usuario: COORDINADORA, miembro: true })

    const grupo = await screen.findByTestId("documentos-grupo-proyecto")
    expect(await within(grupo).findByRole("button", { name: "Eliminar contrato.pdf" })).toBeInTheDocument()
    expect(within(grupo).queryByRole("button", { name: "Eliminar convenio.pdf" })).not.toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Subir documento" })).toBeInTheDocument()
  })
})
