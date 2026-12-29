// Historial › Registro de cambios (rediseño «Historial-propuesta» / «Interacciones-Historial»): las entradas se
// agrupan por día (hora de Bogotá), cada movimiento conocido se lee como una frase, con filtros por tipo y por
// persona y un pliegue de los días largos. Las queries son reales; solo se burla `fetch`.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectAuditEntry, ProjectListRow } from "@/hooks/projects"
import { ProjectHistorial } from "./project-historial"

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

let secuencia = 0
function fila(over: Partial<ProjectAuditEntry>): ProjectAuditEntry {
  secuencia += 1
  return {
    id: `h${secuencia}`,
    created_at: "2026-11-06T02:50:00.000Z", // Thursday 05 nov 2026, 9:50 p. m. in Bogotá
    usuario_id: "u-laura",
    usuario_nombre: "Laura Jiménez",
    accion: "CREAR",
    entidad: "proyecto",
    entidad_id: "x",
    campo: null,
    valor_anterior: null,
    valor_nuevo: null,
    lote_id: null,
    ...over,
  }
}

const AVANCE = fila({
  entidad: "reporte_actividad",
  entidad_id: "rep-1",
  valor_nuevo: { actividad_id: "act-13", fecha: "2026-11-05", porcentaje: "50.00", observacion: "Se realizaron las visitas técnicas a las unidades." },
})
const ANULACION = fila({
  created_at: "2026-11-06T02:31:00.000Z",
  accion: "ANULAR",
  entidad: "reporte_actividad",
  entidad_id: "rep-0",
  valor_anterior: { porcentaje: "30.00", fecha: "2026-11-02T00:00:00.000Z" },
  valor_nuevo: { anulado_at: "2026-11-06T02:31:00.000Z", motivo_anulacion: "Reporte de prueba anterior." },
})
const GASTO = fila({
  created_at: "2026-11-02T15:10:00.000Z", // Monday 02 nov 2026, 10:10 a. m.
  usuario_id: "u-mateo",
  usuario_nombre: "Mateo Salazar",
  entidad: "gasto",
  entidad_id: "g-1",
  valor_nuevo: {
    rubro_id: "r-11",
    periodo: "2026-10",
    tercero_nombre: "Papelería del Sinú",
    tercero_tipo_id: "NIT",
    tercero_numero_id: "****4321",
    numero_documento: "FV-4007",
    descripcion: "Material de oficina para las jornadas",
    subtotal: "450000.00",
    iva: "0.00",
    valor: "450000.00",
    estado: "REGISTRADO",
    soportes: 1,
  },
})
const EDICION = fila({
  created_at: "2026-11-02T14:00:00.000Z",
  accion: "EDITAR",
  entidad: "proyecto",
  entidad_id: "p1",
  campo: "nombre",
  valor_anterior: "Fortalecimiento",
  valor_nuevo: "Fortalecimiento textil",
})
const DOC_SUBIDO = fila({
  created_at: "2026-11-04T15:00:00.000Z",
  entidad: "proyecto",
  entidad_id: "p1",
  campo: "documento",
  valor_nuevo: { documento_id: "doc-1", nombre: "Convenio", tipo: "archivo" },
})
const DOC_BORRADO = fila({
  created_at: "2026-11-04T15:05:00.000Z",
  accion: "ANULAR",
  entidad: "proyecto",
  entidad_id: "p1",
  campo: "documento",
  valor_anterior: { documento_id: "doc-2", nombre: "Acta", tipo: "enlace" },
})
const VERSION = fila({
  created_at: "2026-11-04T15:10:00.000Z",
  accion: "APROBAR",
  entidad: "version",
  entidad_id: "v-2",
  valor_nuevo: { numero: 2, tipo: "MODIFICACION" },
})
const SOLICITUD = fila({
  created_at: "2026-11-04T15:15:00.000Z",
  accion: "SOLICITAR",
  entidad: "solicitud",
  entidad_id: "sol-1",
  valor_nuevo: { tipo: "TRASLADO", motivo: "Ajuste" },
})
const SOLICITUD_APROBADA = fila({
  created_at: "2026-11-04T15:20:00.000Z",
  accion: "APROBAR",
  entidad: "solicitud",
  entidad_id: "sol-1",
})
const SOLICITUD_RECHAZADA = fila({
  created_at: "2026-11-04T15:25:00.000Z",
  accion: "RECHAZAR",
  entidad: "solicitud",
  entidad_id: "sol-2",
})

describe("ProjectHistorial (Registro de cambios)", () => {
  const fetchMock = vi.fn()

  function setup(
    historial: ProjectAuditEntry[] | null,
    {
      status = 200,
      onIrA,
      nextCursor = null,
      nextPage,
      onVerVersiones,
      onVerSolicitudes,
    }: {
      status?: number
      onIrA?: (destino: "actividades" | "finanzas" | "documentos") => void
      nextCursor?: string | null
      nextPage?: { historial: ProjectAuditEntry[]; nextCursor: string | null } | "pending"
      onVerVersiones?: () => void
      onVerSolicitudes?: () => void
    } = {},
  ) {
    fetchMock.mockImplementation((input: unknown) => {
      const url = String(input)
      if (url.includes("/audit?cursor=")) {
        if (nextPage === "pending") return new Promise(() => {})
        return Promise.resolve(jsonResponse(nextPage ?? { historial: [], nextCursor: null }))
      }
      if (url.endsWith("/audit")) {
        if (historial === null) return new Promise(() => {})
        return Promise.resolve(
          status === 200
            ? jsonResponse({ historial, nextCursor })
            : jsonResponse({ error: "Falló el servidor." }, status),
        )
      }
      if (url.endsWith("/activities")) return Promise.resolve(jsonResponse({ actividades: [{ id: "act-13", codigo: "1.3", nombre: "Acompañamiento" }] }))
      if (url.endsWith("/deliverables")) return Promise.resolve(jsonResponse({ entregables: [] }))
      if (url.endsWith("/indicators")) return Promise.resolve(jsonResponse({ indicadores: [] }))
      if (url.endsWith("/budget")) {
        return Promise.resolve(jsonResponse({ rubros: [{ rubro_id: "r-11", codigo: "R11", nombre: "Varios" }] }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    return render(
      <ProjectHistorial
        proyecto={PROYECTO}
        onIrA={onIrA}
        onVerVersiones={onVerVersiones}
        onVerSolicitudes={onVerSolicitudes}
      />,
      { wrapper: createWrapper() },
    )
  }

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("groups the movements by day, newest first, each with its time", async () => {
    setup([AVANCE, ANULACION, GASTO])

    await waitFor(() => expect(screen.getAllByTestId("historial-dia")).toHaveLength(2))
    const dias = screen.getAllByTestId("historial-dia")
    expect(within(dias[0]).getByRole("heading", { level: 4 })).toHaveTextContent("Jueves 05 nov 2026")
    expect(within(dias[1]).getByRole("heading", { level: 4 })).toHaveTextContent("Lunes 02 nov 2026")
    expect(within(dias[0]).getAllByTestId("historial-paso")).toHaveLength(2)
    expect(dias[0].querySelector("time")).toHaveTextContent(/9:50\sp\.\sm\./)
  })

  it("reads an avance as a sentence, with the activity code, the date and the observation", async () => {
    setup([AVANCE])

    const paso = await screen.findByTestId("historial-paso")
    await waitFor(() =>
      expect(paso).toHaveTextContent("Laura Jiménez registró 50 % en la actividad 1.3, con fecha 05 nov."),
    )
    expect(within(paso).getByText("Avance")).toBeInTheDocument()
    expect(paso).toHaveTextContent("«Se realizaron las visitas técnicas a las unidades.»")
  })

  it("reads a void with its motive, without struck text nor raw field names", async () => {
    const user = userEvent.setup()
    setup([ANULACION])

    const paso = await screen.findByTestId("historial-paso")
    expect(paso).toHaveTextContent("Laura Jiménez anuló el reporte de 30 % del 02 nov.")
    expect(paso).toHaveTextContent("Motivo: «Reporte de prueba anterior.» Ya no cuenta para el avance.")
    expect(paso).not.toHaveTextContent(/Anulado at|motivo_anulacion/i)
    expect(paso.querySelector(".line-through")).toBeNull()

    await user.click(within(paso).getByRole("button", { name: "Ayuda: Reporte anulado" }))
    expect(
      await screen.findByText("Un reporte anulado deja de contar para el avance, pero queda en el registro con su motivo."),
    ).toBeInTheDocument()
  })

  it("reads a gasto with its amount, its rubro and a summary without the third party's id", async () => {
    setup([GASTO])

    const paso = await screen.findByTestId("historial-paso")
    await waitFor(() =>
      expect(paso).toHaveTextContent("Mateo Salazar registró el gasto FV-4007 por $ 450.000 en el rubro Varios (R11)."),
    )
    expect(paso).toHaveTextContent(
      "Papelería del Sinú · Material de oficina para las jornadas · Octubre 2026 · Sin IVA · 1 soporte.",
    )
    expect(paso).not.toHaveTextContent("4321")
  })

  it("keeps the generic reading for other movements, with no struck text", async () => {
    setup([EDICION])

    const paso = await screen.findByTestId("historial-paso")
    expect(paso).toHaveTextContent("Laura Jiménez")
    expect(paso).toHaveTextContent("Nombre: Fortalecimiento → Fortalecimiento textil")
    expect(paso.querySelector(".line-through")).toBeNull()
  })

  it("names both sides of every responsable change (A -> B -> C)", async () => {
    const [a, b, c] = [1, 2, 3].map((n) => `00000000-0000-4000-8000-00000000000${n}`) as [string, string, string]
    const cambio = (anterior: string, nuevo: string, nombres: Record<string, string>) =>
      fila({ accion: "EDITAR", entidad_id: "p1", campo: "responsable_id", valor_anterior: anterior, valor_nuevo: nuevo, nombres_usuarios: nombres })
    setup([cambio(b, c, { [b]: "Berta", [c]: "Carla" }), cambio(a, b, { [a]: "Ana", [b]: "Berta" })])

    expect(await screen.findByText(/Ana/)).toBeInTheDocument()
    expect(screen.getAllByText(/Berta/).length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText(/Carla/)).toBeInTheDocument()
  })

  it("filters by type, one at a time, keeping the day grouping", async () => {
    const user = userEvent.setup()
    setup([AVANCE, ANULACION, GASTO, EDICION])

    await waitFor(() => expect(screen.getAllByTestId("historial-paso")).toHaveLength(4))
    const mostrar = screen.getByRole("group", { name: "Mostrar" })
    // T10 H3: «MOSTRAR:» as a small caps label, as in the prototype (the colon is decoration, not the name).
    expect(document.getElementById(mostrar.getAttribute("aria-labelledby")!)!.className).toMatch(/(^|\s)uppercase(\s|$)/)
    expect(within(mostrar).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Todo",
      "Avances",
      "Gastos",
      "Anulaciones",
      "Cambios del plan",
    ])
    expect(within(mostrar).getByRole("button", { name: "Todo" })).toHaveAttribute("aria-pressed", "true")
    // T10 C10: as in the prototype, the active chip is dark (ink), not the primary pink.
    expect(within(mostrar).getByRole("button", { name: "Todo" }).className).toMatch(/(^|\s)bg-ink-900(\s|$)/)

    await user.click(within(mostrar).getByRole("button", { name: "Gastos" }))
    expect(within(mostrar).getByRole("button", { name: "Gastos" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.getAllByTestId("historial-paso")).toHaveLength(1)
    expect(screen.getAllByTestId("historial-dia")).toHaveLength(1)
    expect(screen.getByTestId("historial-paso")).toHaveTextContent("FV-4007")

    await user.click(within(mostrar).getByRole("button", { name: "Anulaciones" }))
    expect(screen.getAllByTestId("historial-paso")).toHaveLength(1)
    expect(screen.getByTestId("historial-paso")).toHaveTextContent("anuló el reporte")

    await user.click(within(mostrar).getByRole("button", { name: "Avances" }))
    expect(screen.getAllByTestId("historial-paso")).toHaveLength(1)
    expect(screen.getByTestId("historial-paso")).toHaveTextContent("registró 50 %")
  })

  it("filters by person together with the type, and offers to clear both when nothing is left", async () => {
    const user = userEvent.setup()
    setup([AVANCE, ANULACION, GASTO])

    await waitFor(() => expect(screen.getAllByTestId("historial-paso")).toHaveLength(3))
    const persona = screen.getByRole("combobox", { name: "Persona" })
    expect(within(persona).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "todas",
      "Laura Jiménez",
      "Mateo Salazar",
    ])

    await user.selectOptions(persona, "Mateo Salazar")
    expect(screen.getAllByTestId("historial-paso")).toHaveLength(1)

    await user.click(screen.getByRole("button", { name: "Avances" }))
    expect(screen.queryByTestId("historial-paso")).not.toBeInTheDocument()
    expect(screen.getByText("No hay movimientos con estos filtros.")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Quitar filtros" }))
    expect(screen.getAllByTestId("historial-paso")).toHaveLength(3)
    expect(persona).toHaveValue("")
  })

  it("folds a long day behind «Ver N cambios más de este día» and moves the focus to the first one shown", async () => {
    const user = userEvent.setup()
    const dia = Array.from({ length: 7 }, (_, i) =>
      fila({
        created_at: `2026-11-05T1${i}:00:00.000Z`,
        entidad: "reporte_actividad",
        entidad_id: `rep-l${i}`,
        valor_nuevo: { actividad_id: "act-13", fecha: "2026-11-05", porcentaje: `${i + 1}.00`, observacion: "" },
      }),
    ).reverse()
    setup(dia)

    await waitFor(() => expect(screen.getAllByTestId("historial-paso")).toHaveLength(5))
    const mas = screen.getByRole("button", { name: "Ver 2 cambios más de este día" })
    expect(mas).toHaveAttribute("aria-expanded", "false")
    // T10 C12: underlined, as in the prototype.
    expect(mas.className).toMatch(/(^|\s)underline(\s|$)/)

    await user.click(mas)
    const pasos = screen.getAllByTestId("historial-paso")
    expect(pasos).toHaveLength(7)
    expect(pasos[5]).toHaveFocus()
    expect(screen.getByRole("button", { name: "Ver menos" })).toHaveAttribute("aria-expanded", "true")
  })

  it("links an avance to its activity and a gasto to Finanzas when the ficha can switch tabs", async () => {
    const user = userEvent.setup()
    const onIrA = vi.fn()
    setup([AVANCE, GASTO], { onIrA })

    const verActividad = await screen.findByRole("button", { name: "Ver actividad 1.3" })
    // T10 C12: both links underlined, as in the prototype.
    expect(verActividad.className).toMatch(/(^|\s)underline(\s|$)/)
    expect(screen.getByRole("button", { name: "Ver gasto FV-4007" }).className).toMatch(/(^|\s)underline(\s|$)/)
    await user.click(verActividad)
    expect(onIrA).toHaveBeenCalledWith("actividades")
    // T10 H6: the link reads «Ver gasto», as in the prototype; its name keeps the invoice number.
    expect(screen.getByRole("button", { name: "Ver gasto FV-4007" })).toHaveTextContent(/^Ver gasto$/)
    await user.click(screen.getByRole("button", { name: "Ver gasto FV-4007" }))
    expect(onIrA).toHaveBeenCalledWith("finanzas")
  })

  it("shows no link without a way to switch tabs, nor for an activity it cannot name", async () => {
    const { unmount } = setup([AVANCE, GASTO])
    await screen.findAllByTestId("historial-paso")
    expect(screen.queryByRole("button", { name: /^Ver (actividad|gasto)/ })).not.toBeInTheDocument()
    unmount()

    const huerfano = fila({
      entidad: "reporte_actividad",
      entidad_id: "rep-9",
      valor_nuevo: { actividad_id: "act-borrada", fecha: "2026-11-05", porcentaje: "10.00", observacion: "" },
    })
    setup([huerfano], { onIrA: vi.fn() })
    expect(await screen.findByTestId("historial-paso")).toHaveTextContent("registró 10 %, con fecha 05 nov.")
    expect(screen.queryByRole("button", { name: /^Ver actividad/ })).not.toBeInTheDocument()
  })

  it("shows «Ver documento» for an uploaded document, not for a deleted one (H7)", async () => {
    const user = userEvent.setup()
    const onIrA = vi.fn()
    setup([DOC_SUBIDO, DOC_BORRADO], { onIrA })

    const pasos = await screen.findAllByTestId("historial-paso")
    expect(pasos[1]).toHaveTextContent("subió el documento «Convenio».")
    expect(pasos[0]).toHaveTextContent("eliminó el documento «Acta» de la lista.")
    // Deleting a document is not anulled progress: no «Ya no cuenta para el avance.» note.
    expect(pasos[0]).not.toHaveTextContent("Ya no cuenta para el avance.")
    // The deleted document is no longer in Documentos, so there is nothing to open.
    expect(within(pasos[0]).queryByRole("button", { name: "Ver documento" })).not.toBeInTheDocument()
    await user.click(within(pasos[1]).getByRole("button", { name: "Ver documento" }))
    expect(onIrA).toHaveBeenCalledExactlyOnceWith("documentos")
  })

  it("omits «Ver documento» without a way to switch tabs (H7)", async () => {
    setup([DOC_SUBIDO, DOC_BORRADO])

    await screen.findAllByTestId("historial-paso")
    expect(screen.queryByRole("button", { name: "Ver documento" })).not.toBeInTheDocument()
  })

  it("shows «Ver versiones» for a version approval and switches Historial to Versiones (H7)", async () => {
    const user = userEvent.setup()
    const onVerVersiones = vi.fn()
    const onVerSolicitudes = vi.fn()
    setup([VERSION], { onVerVersiones, onVerSolicitudes })

    const verVersiones = await screen.findByRole("button", { name: "Ver versiones" })
    expect(verVersiones.className).toMatch(/(^|\s)underline(\s|$)/)
    expect(screen.queryByRole("button", { name: "Ver solicitudes" })).not.toBeInTheDocument()
    await user.click(verVersiones)
    expect(onVerVersiones).toHaveBeenCalledTimes(1)
    expect(onVerSolicitudes).not.toHaveBeenCalled()
  })

  it("shows «Ver solicitudes» for request, approval and rejection entries (H7)", async () => {
    const user = userEvent.setup()
    const onVerSolicitudes = vi.fn()
    setup([SOLICITUD, SOLICITUD_APROBADA, SOLICITUD_RECHAZADA], { onVerSolicitudes })

    const enlaces = await screen.findAllByRole("button", { name: "Ver solicitudes" })
    expect(enlaces).toHaveLength(3)
    await user.click(enlaces[0])
    expect(onVerSolicitudes).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole("button", { name: "Ver versiones" })).not.toBeInTheDocument()
  })

  it("shows both links when one approval writes the request and the version in the same batch (H7)", async () => {
    const user = userEvent.setup()
    const onVerVersiones = vi.fn()
    const onVerSolicitudes = vi.fn()
    const lote = { lote_id: "lote-aprobacion", created_at: "2026-11-04T15:20:00.000Z" }
    setup([{ ...SOLICITUD_APROBADA, ...lote }, { ...VERSION, ...lote }], { onVerVersiones, onVerSolicitudes })

    expect(await screen.findAllByTestId("historial-paso")).toHaveLength(1)
    await user.click(screen.getByRole("button", { name: "Ver versiones" }))
    await user.click(screen.getByRole("button", { name: "Ver solicitudes" }))
    expect(onVerVersiones).toHaveBeenCalledTimes(1)
    expect(onVerSolicitudes).toHaveBeenCalledTimes(1)
  })

  it("omits the segment links without callbacks (H7)", async () => {
    setup([VERSION, SOLICITUD, SOLICITUD_APROBADA, SOLICITUD_RECHAZADA])

    await screen.findAllByTestId("historial-paso")
    expect(screen.queryByRole("button", { name: "Ver versiones" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Ver solicitudes" })).not.toBeInTheDocument()
  })

  it("shows three skeleton blocks while loading, the error inline and the empty state", async () => {
    const { unmount } = setup(null)
    expect(screen.getAllByTestId("historial-cargando")).toHaveLength(3)
    unmount()

    const fallo = setup([], { status: 500 })
    expect(await screen.findByRole("alert")).toHaveTextContent("Falló el servidor.")
    fallo.unmount()

    setup([])
    expect(await screen.findByText("Sin movimientos registrados.")).toBeInTheDocument()
  })

  it("shows «Cargar más» only with a next page, requests the cursor and appends the loaded rows", async () => {
    const user = userEvent.setup()
    const { unmount } = setup([AVANCE], {
      nextCursor: "cursor-1",
      nextPage: { historial: [GASTO], nextCursor: null },
    })

    await screen.findByTestId("historial-paso")
    const mas = await screen.findByRole("button", { name: "Cargar más" })
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes("?cursor="))).toBe(false)

    await user.click(mas)
    await waitFor(() => expect(screen.getAllByTestId("historial-paso")).toHaveLength(2))
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/projects/p1/audit?cursor=cursor-1",
      expect.any(Object),
    )
    expect(screen.queryByRole("button", { name: "Cargar más" })).not.toBeInTheDocument()

    // The client-side filters keep working over every loaded row.
    await user.click(screen.getByRole("button", { name: "Gastos" }))
    expect(screen.getAllByTestId("historial-paso")).toHaveLength(1)
    expect(screen.getByTestId("historial-paso")).toHaveTextContent("FV-4007")

    unmount()
    setup([AVANCE], { nextCursor: null })
    await screen.findByTestId("historial-paso")
    expect(screen.queryByRole("button", { name: "Cargar más" })).not.toBeInTheDocument()
  })

  it("disables «Cargar más» while the next page is loading", async () => {
    const user = userEvent.setup()
    setup([AVANCE], { nextCursor: "cursor-1", nextPage: "pending" })

    await screen.findByTestId("historial-paso")
    const mas = await screen.findByRole("button", { name: "Cargar más" })
    await user.click(mas)
    await waitFor(() => expect(mas).toBeDisabled())
  })
})
