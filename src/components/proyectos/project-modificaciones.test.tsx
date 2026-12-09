// S8 U6: sección "Modificaciones" (cola de solicitudes + decisión). Las queries y las mutaciones son reales;
// solo se burlan `fetch` y `sonner`. Los botones por rol son comodidad: la autoridad es la API (A-01).

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectListRow } from "@/hooks/projects"
import { ProjectModificaciones } from "./project-modificaciones"

const { toast } = vi.hoisted(() => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("sonner", () => ({ toast }))

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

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
  valor_total: "177360000.00",
  diferencia_valor_oportunidad: null,
  alertas: [],
  beneficiarios_meta: 500,
  lineas: [],
  municipios: [],
}

const solicitud = (over: object = {}) => ({
  id: "s1",
  tipo: "TRASLADO",
  motivo: "Mover transporte a dotación",
  detalle: [
    { elemento: "presupuesto", clave: "R12", campo: "asignado", antes: "24000000.00", despues: "23000000" },
    { elemento: "actividad", clave: "1.4", campo: "semana_fin", antes: "6", despues: "8" },
  ],
  version_base_numero: 0,
  estado: "PENDIENTE",
  solicitado_por: { id: "c1", nombre: "Carla Coordinadora" },
  solicitado_at: "2026-10-12T15:00:00.000Z",
  decidido_por: null,
  decidido_at: null,
  comentario_decision: null,
  version_numero: null,
  ...over,
})

const SOLICITUDES = [
  solicitud({ id: "s0", estado: "APROBADA", motivo: "Ya aplicada", solicitado_at: "2026-10-09T15:00:00.000Z", decidido_por: { id: "g1", nombre: "Gina Gerente" }, decidido_at: "2026-10-10T15:00:00.000Z", version_numero: 1 }),
  solicitud({ id: "s2", estado: "RECHAZADA", motivo: "Muy grande", solicitado_at: "2026-10-11T15:00:00.000Z", decidido_por: { id: "g1", nombre: "Gina Gerente" }, decidido_at: "2026-10-11T18:00:00.000Z", comentario_decision: "No hay presupuesto" }),
  solicitud({ id: "s1" }),
]

describe("ProjectModificaciones", () => {
  const fetchMock = vi.fn()
  let queryClient: QueryClient

  function wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client: queryClient }, children)
  }

  type Setup = {
    rol?: string
    miembros?: { usuario: { id: string } }[]
    proyecto?: Partial<ProjectListRow>
    solicitudes?: unknown[]
    decide?: (url: string) => Response
  }

  function setup({ rol = "GERENCIA", miembros = [], proyecto = {}, solicitudes = SOLICITUDES, decide }: Setup = {}) {
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith("/api/v1/auth/me")) return Promise.resolve(jsonResponse({ usuario: { id: "u1", nombre: "Ana", rol } }))
      if (url.endsWith("/members")) return Promise.resolve(jsonResponse({ miembros }))
      if (init?.method === "POST" && decide) return Promise.resolve(decide(url))
      if (url.endsWith("/modifications")) return Promise.resolve(jsonResponse({ solicitudes }))
      return Promise.resolve(jsonResponse({}))
    })
    return render(<ProjectModificaciones proyecto={{ ...PROYECTO, ...proyecto }} />, { wrapper })
  }

  const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST") as [string, RequestInit][]

  beforeEach(() => {
    fetchMock.mockReset()
    toast.error.mockReset()
    toast.success.mockReset()
    vi.stubGlobal("fetch", fetchMock)
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it("only explains itself for a BORRADOR project, and reads nothing", () => {
    setup({ proyecto: { estado: "BORRADOR" } })
    expect(screen.getByTestId("modificaciones")).toBeInTheDocument()
    expect(screen.getByText(/línea base esté aprobada/i)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("does not repeat the 'Modificaciones' heading: the Historial segment already names it", async () => {
    setup()
    await screen.findAllByTestId("solicitud")
    expect(screen.queryByRole("heading", { name: "Modificaciones" })).not.toBeInTheDocument()
  })

  it("lists the pending queue first, then the decided requests with their outcome", async () => {
    setup()

    const tarjetas = await screen.findAllByTestId("solicitud")
    expect(tarjetas.map((t) => t.getAttribute("data-estado"))).toEqual(["PENDIENTE", "RECHAZADA", "APROBADA"])
    expect(tarjetas[0]).toHaveTextContent("Mover transporte a dotación")
    expect(tarjetas[0]).toHaveTextContent("Traslado entre rubros")
    expect(tarjetas[0]).toHaveTextContent("Carla Coordinadora · 12 oct 2026, 10:00 a. m.")
    expect(tarjetas[0]).toHaveTextContent("R12")
    expect(tarjetas[0]).toHaveTextContent("$ 24.000.000")
    expect(tarjetas[0]).toHaveTextContent("$ 23.000.000")
    expect(tarjetas[0]).toHaveTextContent("Semana final")
    expect(tarjetas[1]).toHaveTextContent("No hay presupuesto")
    expect(tarjetas[1]).toHaveTextContent("Gina Gerente")
    expect(tarjetas[2]).toHaveTextContent("Aprobada por Gina Gerente · 10 oct 2026, 10:00 a. m. · Versión 1")
  })

  it("T13: separates every part of a line key, not only the first one", async () => {
    setup({
      solicitudes: [
        solicitud({
          detalle: [{ elemento: "programacion", clave: "1.1|R12|2026-11", campo: "valor", antes: "100", despues: "50" }],
        }),
      ],
    })
    const [tarjeta] = await screen.findAllByTestId("solicitud")
    expect(tarjeta).toHaveTextContent("1.1 · R12 · 2026-11")
  })

  it("shows the empty state with its title, what appears here and the request button inside it", async () => {
    setup({ solicitudes: [] })
    const titulo = await screen.findByText("Aún no hay solicitudes de modificación")
    const vacio = titulo.closest("[data-slot='empty-state']") as HTMLElement
    expect(vacio).not.toBeNull()
    expect(vacio).toHaveTextContent(
      "Aquí aparecen los cambios de presupuesto, cronograma o entregables que pide el equipo.",
    )
    expect(await within(vacio).findByRole("button", { name: "Solicitar modificación" })).toBeInTheDocument()
    // Only once: no second button above the empty state.
    expect(screen.getAllByRole("button", { name: "Solicitar modificación" })).toHaveLength(1)
  })

  it("shows the empty state without the button to who cannot request", async () => {
    setup({ rol: "VISUALIZADOR", solicitudes: [] })
    const titulo = await screen.findByText("Aún no hay solicitudes de modificación")
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/v1/auth/me"))).toBe(true))
    expect(within(titulo.closest("[data-slot='empty-state']") as HTMLElement).queryByRole("button")).not.toBeInTheDocument()
  })

  it("explains the order of the list above it", async () => {
    setup()
    await screen.findAllByTestId("solicitud")
    expect(screen.getByText("Pendientes primero; luego las decididas, la más reciente arriba.")).toBeInTheDocument()
  })

  it("gives a manager the request button and Aprobar/Rechazar on the pending request only", async () => {
    setup()

    expect(await screen.findByRole("button", { name: "Solicitar modificación" })).toBeInTheDocument()
    const tarjetas = await screen.findAllByTestId("solicitud")
    expect(within(tarjetas[0]!).getByRole("button", { name: "Aprobar" })).toBeInTheDocument()
    expect(within(tarjetas[0]!).getByRole("button", { name: "Rechazar" })).toBeInTheDocument()
    expect(within(tarjetas[1]!).queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument()
    expect(within(tarjetas[2]!).queryByRole("button", { name: "Rechazar" })).not.toBeInTheDocument()
  })

  it("lets a member COORDINADOR request but not decide (A-01)", async () => {
    setup({ rol: "COORDINADOR", miembros: [{ usuario: { id: "u1" } }] })

    expect(await screen.findByRole("button", { name: "Solicitar modificación" })).toBeInTheDocument()
    await screen.findAllByTestId("solicitud")
    expect(screen.queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Rechazar" })).not.toBeInTheDocument()
  })

  it("lets a member COLABORADOR (the Gestor of AJ-09) request but not decide", async () => {
    setup({ rol: "COLABORADOR", miembros: [{ usuario: { id: "u1" } }] })

    expect(await screen.findByRole("button", { name: "Solicitar modificación" })).toBeInTheDocument()
    await screen.findAllByTestId("solicitud")
    expect(screen.queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Rechazar" })).not.toBeInTheDocument()
  })

  it("offers nothing to a COORDINADOR who is not a member, nor to a VISUALIZADOR", async () => {
    for (const rol of ["COORDINADOR", "VISUALIZADOR", "COLABORADOR"]) {
      queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
      const { unmount } = setup({ rol })
      await screen.findAllByTestId("solicitud")
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/api/v1/auth/me"))).toBe(true))
      expect(screen.queryByRole("button", { name: "Solicitar modificación" }), rol).not.toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Aprobar" }), rol).not.toBeInTheDocument()
      unmount()
      fetchMock.mockReset()
    }
  })

  it("does not offer a new request once the project is no longer EN_EJECUCION", async () => {
    setup({ proyecto: { estado: "CERRADO" } })
    await screen.findAllByTestId("solicitud")
    expect(screen.queryByRole("button", { name: "Solicitar modificación" })).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument()
  })

  it("approves in one click and toasts", async () => {
    const user = userEvent.setup()
    setup({ decide: () => jsonResponse({ version: { id: "v1", numero: 1, aprobado_at: "x" }, solicitud: solicitud({ estado: "APROBADA" }) }) })

    const [pendiente] = await screen.findAllByTestId("solicitud")
    await user.click(within(pendiente!).getByRole("button", { name: "Aprobar" }))

    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]![0]).toBe("/api/v1/projects/p1/modifications/s1/approve")
    expect(toast.success).toHaveBeenCalledWith("Modificación aprobada.")
  })

  it("shows the rules that no longer hold when the approval is refused, inline", async () => {
    const user = userEvent.setup()
    setup({
      decide: () =>
        jsonResponse(
          {
            error: "El valor asignado de «R12» no puede quedar por debajo de lo ya ejecutado ($ 23.500.000).",
            code: "VALIDATION_ERROR",
            reglas: [{ codigo: "A_MENOR_QUE_EJECUTADO", mensaje: "El valor asignado de «R12» no puede quedar por debajo de lo ya ejecutado ($ 23.500.000)." }],
          },
          400,
        ),
    })

    const [pendiente] = await screen.findAllByTestId("solicitud")
    await user.click(within(pendiente!).getByRole("button", { name: "Aprobar" }))

    const reglas = await within(pendiente!).findByTestId("solicitud-reglas")
    expect(reglas).toHaveTextContent("«R12»")
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("shows a stale request (409) inline", async () => {
    const user = userEvent.setup()
    setup({ decide: () => jsonResponse({ error: "La solicitud se basa en una versión anterior; vuelve a crearla.", code: "INVALID_STATE" }, 409) })

    const [pendiente] = await screen.findAllByTestId("solicitud")
    await user.click(within(pendiente!).getByRole("button", { name: "Aprobar" }))
    expect(await within(pendiente!).findByText("La solicitud se basa en una versión anterior; vuelve a crearla.")).toBeInTheDocument()
  })

  it("asks for a comment before rejecting", async () => {
    const user = userEvent.setup()
    setup({ decide: () => jsonResponse({ solicitud: solicitud({ estado: "RECHAZADA" }) }) })

    const [pendiente] = await screen.findAllByTestId("solicitud")
    await user.click(within(pendiente!).getByRole("button", { name: "Rechazar" }))
    const confirmar = within(pendiente!).getByRole("button", { name: "Confirmar rechazo" })
    expect(confirmar).toBeDisabled()
    expect(posts()).toHaveLength(0)
    // The field's name is a visible label, not only an aria-label.
    expect(within(pendiente!).getByText("Comentario del rechazo").tagName).toBe("SPAN")

    await user.type(within(pendiente!).getByLabelText("Comentario del rechazo"), "No hay presupuesto")
    await user.click(confirmar)

    await waitFor(() => expect(posts()).toHaveLength(1))
    expect(posts()[0]![0]).toBe("/api/v1/projects/p1/modifications/s1/reject")
    expect(JSON.parse(String(posts()[0]![1].body))).toEqual({ comentario: "No hay presupuesto" })
    expect(toast.success).toHaveBeenCalledWith("Solicitud rechazada.")
  })

  // 3.14 T4: a request assembled from the template (S1, S3, S5).
  describe("a PLANTILLA request", () => {
    const PLAN = [
      { elemento: "objetivo", clave: "OE3", accion: "crear", antes: null, despues: { codigo: "OE3", descripcion: "Fortalecer la red" } },
      { elemento: "actividad", clave: "1.4", accion: "actualizar", antes: { semana_fin: "6" }, despues: { semana_fin: "8" } },
      {
        elemento: "indicador",
        clave: "IND-09",
        accion: "quitar",
        antes: { codigo: "IND-09", objetivo_codigo: "OE1", nombre: "Ferias", meta: "3", unidad: "Ferias", linea_base: null },
        despues: null,
      },
    ]
    const plantilla = (over: object = {}) =>
      solicitud({
        id: "s9",
        tipo: "PLANTILLA",
        motivo: "Plantilla «plantilla.xlsx»: 1 por crear, 1 por actualizar y 1 por quitar.",
        detalle: PLAN,
        solicitado_por: { id: "c1", nombre: "Carla Coordinadora" },
        ...over,
      })

    it("shows its plan grouped by sheet with the removals visible, not the manual field list", async () => {
      setup({ solicitudes: [plantilla()] })

      const [tarjeta] = await screen.findAllByTestId("solicitud")
      expect(tarjeta).toHaveTextContent("Plantilla")
      const plan = within(tarjeta!).getByTestId("plan-plantilla")
      expect(within(plan).getAllByTestId("plan-grupo").map((g) => g.getAttribute("data-elemento"))).toEqual([
        "objetivo",
        "actividad",
        "indicador",
      ])
      expect(plan).toHaveTextContent("Fortalecer la red")
      expect(plan).toHaveTextContent("Semana final: 6 → 8")
      const quitar = within(plan).getByTestId("plan-quitar")
      expect(within(quitar).getByRole("heading", { name: "Se quitan (1)" })).toBeInTheDocument()
      expect(quitar).toHaveTextContent("IND-09")
      expect(quitar).toHaveTextContent("Ferias")
      expect(within(tarjeta!).getByTestId("plan-aviso-quitar")).toHaveTextContent("Esta plantilla quita 1 fila del proyecto.")
    })

    it("S3: hides Aprobar from the manager who requested it and says why, but still lets them reject it", async () => {
      setup({ solicitudes: [plantilla({ solicitado_por: { id: "u1", nombre: "Ana" } })] })

      const [tarjeta] = await screen.findAllByTestId("solicitud")
      expect(await within(tarjeta!).findByText(
        "Tú pediste esta solicitud: debe aprobarla otro administrador o gerente.",
      )).toBeInTheDocument()
      expect(within(tarjeta!).queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument()
      expect(within(tarjeta!).getByRole("button", { name: "Rechazar" })).toBeInTheDocument()
    })

    it("S3: offers Aprobar to another manager", async () => {
      setup({ solicitudes: [plantilla()] })

      const [tarjeta] = await screen.findAllByTestId("solicitud")
      expect(await within(tarjeta!).findByRole("button", { name: "Aprobar" })).toBeInTheDocument()
      expect(tarjeta).not.toHaveTextContent("Tú pediste esta solicitud")
    })

    it("S3: a manual request of the same manager keeps its Aprobar", async () => {
      setup({ solicitudes: [solicitud({ solicitado_por: { id: "u1", nombre: "Ana" } })] })

      const [tarjeta] = await screen.findAllByTestId("solicitud")
      expect(await within(tarjeta!).findByRole("button", { name: "Aprobar" })).toBeInTheDocument()
    })
  })

  it("S5: a refusal because the plan version moved reads as a notice with what to do, not as a raw error", async () => {
    const user = userEvent.setup()
    setup({ decide: () => jsonResponse({ error: "La solicitud se basa en una versión anterior; vuelve a crearla.", code: "INVALID_STATE" }, 409) })

    const [pendiente] = await screen.findAllByTestId("solicitud")
    await user.click(within(pendiente!).getByRole("button", { name: "Aprobar" }))

    const aviso = await within(pendiente!).findByTestId("solicitud-version-cambio")
    expect(aviso).toHaveAttribute("role", "status")
    expect(aviso).toHaveTextContent("El plan cambió desde que se pidió esta solicitud")
    expect(aviso).toHaveTextContent("Recházala y pide que la vuelvan a crear sobre la versión vigente.")
    expect(within(pendiente!).queryByRole("alert")).not.toBeInTheDocument()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it("keeps any other 409 as an inline error", async () => {
    const user = userEvent.setup()
    setup({ decide: () => jsonResponse({ error: "La solicitud ya fue decidida.", code: "INVALID_STATE" }, 409) })

    const [pendiente] = await screen.findAllByTestId("solicitud")
    await user.click(within(pendiente!).getByRole("button", { name: "Aprobar" }))

    expect(await within(pendiente!).findByRole("alert")).toHaveTextContent("La solicitud ya fue decidida.")
    expect(within(pendiente!).queryByTestId("solicitud-version-cambio")).not.toBeInTheDocument()
  })

  it("shows the API error when the requests cannot be read", async () => {
    fetchMock.mockImplementation((input: unknown) =>
      Promise.resolve(
        String(input).endsWith("/modifications")
          ? jsonResponse({ error: "No tienes permisos sobre este proyecto.", code: "FORBIDDEN" }, 403)
          : jsonResponse({ usuario: { id: "u1", nombre: "Ana", rol: "COORDINADOR" }, miembros: [] }),
      ),
    )
    render(<ProjectModificaciones proyecto={PROYECTO} />, { wrapper })
    expect(await screen.findByRole("alert")).toHaveTextContent("No tienes permisos sobre este proyecto.")
  })
})
