// S6 U6: sección "Gastos" de la ficha (lista, registro, validación). Las queries son
// reales; solo se burla `fetch`. La API es la autoridad: aquí se fija lo que se muestra y
// qué controles aparecen según rol, membresía, estado del proyecto y autoría del gasto.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectListRow } from "@/hooks/projects"
import { expectTouchTargets, mockViewport } from "@/test/viewport"
import { ProjectGastos } from "./project-gastos"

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

const gasto = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  proyecto_id: "p1",
  rubro: { id: "r12", codigo: "R12", nombre: "Transporte" },
  fecha_documento: "2026-10-15",
  periodo: "2026-10",
  tipo_soporte: "FACTURA_PROVEEDOR",
  tercero_nombre: "Proveedor SAS",
  tercero_tipo_id: "NIT",
  tercero_numero_id: "900123456",
  numero_documento: "FE-0123",
  descripcion: "Tiquetes del equipo",
  valor: "1500000.00",
  subtotal: "1500000.00",
  iva: "0.00",
  estado: "REGISTRADO",
  alerta_sobregasto: false,
  periodo_modificado: false,
  datos_incompletos: false,
  registrado_por_id: "otro",
  created_at: "2026-10-16T12:00:00.000Z",
  validado_por_id: null,
  validado_at: null,
  rechazado_por_id: null,
  rechazado_at: null,
  motivo_rechazo: null,
  anulado_por_id: null,
  anulado_at: null,
  motivo_anulacion: null,
  soportes: [
    { id: "s1", nombre: "factura.pdf", tipo: "archivo", url_externa: null, tipo_mime: "application/pdf", tamano_bytes: 100, subido_por_id: "otro", created_at: "2026-10-16T12:00:00.000Z" },
  ],
  soportes_count: 1,
  ...over,
})

/** Same reading the server makes: totals by estado plus the `resumen` block. */
function respuesta(gastos: ReturnType<typeof gasto>[]) {
  const totales = Object.fromEntries(
    ["REGISTRADO", "VALIDADO", "RECHAZADO", "ANULADO"].map((e) => {
      const delEstado = gastos.filter((g) => g.estado === e)
      return [e, { cantidad: delEstado.length, valor: delEstado.reduce((a, g) => a + Number(g.valor), 0).toFixed(2) }]
    }),
  )
  const vigentes = gastos.filter((g) => g.estado === "REGISTRADO" || g.estado === "VALIDADO")
  const observados = gastos.filter((g) => g.estado === "REGISTRADO" && (g.alerta_sobregasto || g.datos_incompletos))
  return {
    gastos,
    totales,
    resumen: {
      vigentes: vigentes.length,
      con_soporte: vigentes.filter((g) => (g.soportes_count ?? 0) > 0).length,
      observados: { cantidad: observados.length, valor: observados.reduce((a, g) => a + Number(g.valor), 0).toFixed(2) },
    },
  }
}

const BUDGET = {
  estado: "EN_EJECUCION",
  rubros: [
    { rubro_id: "r12", codigo: "R12", nombre: "Transporte", activo: true, linea_id: "l12", asignado: "24000000.00", heredado_pendiente: false },
    { rubro_id: "r99", codigo: "R99", nombre: "Sin asignar", activo: true, linea_id: null, asignado: "0.00", heredado_pendiente: false },
  ],
  suma: "24000000.00",
  valor_total: "83500000.00",
  diferencia: "59500000.00",
}

type Setup = {
  rol?: string
  usuarioId?: string
  miembro?: boolean
  proyecto?: Partial<ProjectListRow>
  gastos?: ReturnType<typeof gasto>[]
  conSoportes?: boolean
  /** S9/T14.1: líneas, actividades y objetivos del presupuesto (por defecto, un presupuesto sin líneas). */
  s9?: { lineas: unknown[]; actividades: unknown[]; objetivos: unknown[] }
}

describe("ProjectGastos", () => {
  const fetchMock = vi.fn()

  function setup({ rol = "GERENCIA", usuarioId = "yo", miembro = false, proyecto = {}, gastos = [], s9 }: Setup = {}) {
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? "GET"
      if (url.endsWith("/api/v1/auth/me")) return Promise.resolve(jsonResponse({ usuario: { id: usuarioId, nombre: "Yo", rol } }))
      if (url.endsWith("/members")) {
        return Promise.resolve(
          jsonResponse({ miembros: miembro ? [{ id: "m1", usuario: { id: usuarioId, nombre: "Yo", rol }, agregado_por_id: "x", created_at: "2026-10-07T13:00:00.000Z", removed_at: null }] : [] }),
        )
      }
      if (url.endsWith("/activities")) return Promise.resolve(jsonResponse({ actividades: s9?.actividades ?? [] }))
      if (url.endsWith("/objectives")) return Promise.resolve(jsonResponse({ objetivos: s9?.objetivos ?? [] }))
      if (url.endsWith("/budget")) return Promise.resolve(jsonResponse(s9 ? { ...BUDGET, lineas: s9.lineas } : BUDGET))
      if (url.endsWith("/expenses") && method === "GET") return Promise.resolve(jsonResponse(respuesta(gastos)))
      return Promise.resolve(jsonResponse({}))
    })
    return render(<ProjectGastos proyecto={{ ...PROYECTO, ...proyecto }} />, { wrapper: createWrapper() })
  }

  const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe("mobile capture", () => {
    afterEach(() => mockViewport(false))

    it("opens the expense form in a bottom sheet on phones, with 44 px controls", async () => {
      mockViewport(true)
      const user = userEvent.setup()
      setup({ rol: "GERENCIA" })
      await user.click(await screen.findByRole("button", { name: "Registrar gasto" }))
      const dialog = await screen.findByRole("dialog", { name: "Registrar gasto" })
      expectTouchTargets(dialog.querySelector("form") as HTMLElement)
    })

    it("keeps the expense form inline on desktop", async () => {
      const user = userEvent.setup()
      setup({ rol: "GERENCIA" })
      await user.click(await screen.findByRole("button", { name: "Registrar gasto" }))
      expect(screen.queryByRole("dialog")).toBeNull()
    })
  })

  describe("register control", () => {
    // S9 / T14.1: las líneas del presupuesto llegan al formulario; el objetivo filtra y el rubro sale de la
    // actividad elegida.
    it("passes the budget lines to the form: choose objetivo, then actividad, then rubro (S9)", async () => {
      const user = userEvent.setup()
      setup({
        rol: "GERENCIA",
        s9: {
          lineas: [
            { linea_id: "l-a1-r12", actividad_id: "a1", actividad_codigo: "1.1", actividad_nombre: "Talleres", rubro_id: "r12", rubro_codigo: "R12", rubro_nombre: "Transporte", valor: "10000000.00" },
            { linea_id: "l-a2-r12", actividad_id: "a2", actividad_codigo: "2.1", actividad_nombre: "Ferias", rubro_id: "r12", rubro_codigo: "R12", rubro_nombre: "Transporte", valor: "5000000.00" },
          ],
          actividades: [
            { id: "a1", proyecto_id: "p1", objetivo_id: "o1", tipo: "NORMAL", codigo: "1.1", nombre: "Talleres" },
            { id: "a2", proyecto_id: "p1", objetivo_id: "o2", tipo: "NORMAL", codigo: "2.1", nombre: "Ferias" },
          ],
          objetivos: [
            { id: "o1", proyecto_id: "p1", codigo: "1", descripcion: "Fortalecer capacidades", orden: 1 },
            { id: "o2", proyecto_id: "p1", codigo: "2", descripcion: "Ampliar cobertura", orden: 2 },
          ],
        },
      })

      await user.click(await screen.findByRole("button", { name: "Registrar gasto" }))
      const form = screen.getByRole("form", { name: "Registrar gasto" })
      const objetivo = within(form).getByLabelText("Objetivo")
      await waitFor(() =>
        expect(within(objetivo).getAllByRole("option").map((option) => option.textContent)).toContain(
          "Objetivo 2 · Ampliar cobertura",
        ),
      )

      await user.selectOptions(objetivo, "o2")
      const actividad = within(form).getByLabelText("Actividad")
      expect([...actividad.querySelectorAll("option")].map((option) => option.textContent)).toEqual(["Elige una actividad", "2.1 · Ferias"])
      await user.selectOptions(actividad, "a2")
      expect([...within(form).getByLabelText("Rubro").querySelectorAll("option")].map((option) => option.textContent)).toEqual([
        "Elige un rubro",
        "R12 · Transporte",
      ])
    })

    it("is shown to a manager on an EN_EJECUCION project", async () => {
      setup({ rol: "GERENCIA" })
      expect(await screen.findByRole("button", { name: "Registrar gasto" })).toBeInTheDocument()
    })

    it("is shown to a COORDINADOR who is an active member", async () => {
      setup({ rol: "COORDINADOR", miembro: true })
      expect(await screen.findByRole("button", { name: "Registrar gasto" })).toBeInTheDocument()
    })

    it("is hidden for a COORDINADOR who is not a member and for a COLABORADOR", async () => {
      for (const rol of ["COORDINADOR", "COLABORADOR"]) {
        const { unmount } = setup({ rol })
        await screen.findByTestId("gastos-lista")
        expect(screen.queryByRole("button", { name: "Registrar gasto" })).not.toBeInTheDocument()
        unmount()
      }
    })

    it("is hidden when the project is not EN_EJECUCION", async () => {
      for (const estado of ["BORRADOR", "SUSPENDIDO", "CERRADO"] as const) {
        const { unmount } = setup({ proyecto: { estado } })
        await screen.findByTestId("gastos-lista")
        expect(screen.queryByRole("button", { name: "Registrar gasto" })).not.toBeInTheDocument()
        unmount()
      }
    })

    it("explains why a viewer outside the team cannot register, instead of only hiding the button", async () => {
      setup({ rol: "COORDINADOR" })
      const aviso = await screen.findByTestId("aviso-solo-consulta")
      expect(aviso).toHaveTextContent("Estás viendo este proyecto en modo consulta")
      expect(aviso).toHaveTextContent("pide que te agreguen al equipo del proyecto")
    })

    it("shows no read-only notice to whoever can register, nor outside execution", async () => {
      const gestor = setup({ rol: "GERENCIA" })
      await screen.findByRole("button", { name: "Registrar gasto" })
      expect(screen.queryByTestId("aviso-solo-consulta")).not.toBeInTheDocument()
      gestor.unmount()

      setup({ rol: "COORDINADOR", proyecto: { estado: "CERRADO" } })
      await screen.findByTestId("gastos-lista")
      expect(screen.queryByTestId("aviso-solo-consulta")).not.toBeInTheDocument()
    })
  })

  describe("import control (B8)", () => {
    it("is shown next to Registrar gasto: managers and active members on an EN_EJECUCION project", async () => {
      for (const config of [{ rol: "GERENCIA" }, { rol: "ADMINISTRADOR" }, { rol: "COORDINADOR", miembro: true }]) {
        const { unmount } = setup(config)
        expect(await screen.findByRole("button", { name: "Importar gastos" })).toBeInTheDocument()
        expect(screen.getByRole("button", { name: "Registrar gasto" })).toBeInTheDocument()
        unmount()
      }
    })

    it("is hidden wherever Registrar gasto is hidden", async () => {
      for (const config of [{ rol: "COORDINADOR" }, { rol: "COLABORADOR" }, { proyecto: { estado: "CERRADO" as const } }, { proyecto: { estado: "SUSPENDIDO" as const } }]) {
        const { unmount } = setup(config)
        await screen.findByTestId("gastos-lista")
        expect(screen.queryByRole("button", { name: "Importar gastos" })).not.toBeInTheDocument()
        expect(screen.queryByRole("button", { name: "Registrar gasto" })).not.toBeInTheDocument()
        unmount()
      }
    })

    it("opens the import dialog and leaves Registrar gasto working as before", async () => {
      const user = userEvent.setup()
      setup({ rol: "GERENCIA" })
      await user.click(await screen.findByRole("button", { name: "Importar gastos" }))
      expect(await screen.findByRole("dialog", { name: "Importar gastos" })).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Cancelar" }))
      await user.click(screen.getByRole("button", { name: "Registrar gasto" }))
      expect(screen.getByRole("form", { name: "Registrar gasto" })).toBeInTheDocument()
    })
  })

  describe("list", () => {
    it("shows state chips, the amount and the red overspend flag", async () => {
      setup({
        gastos: [
          gasto("g1", { alerta_sobregasto: true }),
          gasto("g2", { estado: "VALIDADO", valor: "500000.00" }),
        ],
      })
      const lista = await screen.findByTestId("gastos-lista")
      const filas = await within(lista).findAllByTestId("gasto-fila")
      expect(filas).toHaveLength(2)
      expect(filas[0]).toHaveTextContent("Registrado")
      expect(filas[0]).toHaveTextContent("$ 1.500.000")
      expect(filas[0]).toHaveTextContent("Supera lo asignado")
      expect(within(filas[0]).getByRole("button", { name: "Ayuda: Supera lo asignado" })).toBeInTheDocument()
      // AJ-08: a legacy VALIDADO row reads «Registrado»; the approval estados are gone from the screen.
      expect(filas[1]).toHaveTextContent("Registrado")
      expect(filas[1]).not.toHaveTextContent("Validado")
      expect(filas[1]).not.toHaveTextContent("Supera lo asignado")
    })

    it("keeps the Total in bold and breaks it down as «subtotal + IVA», or «Sin IVA» when the IVA is 0 (S1, S2)", async () => {
      setup({ gastos: [gasto("g1", { valor: "1190000.00", subtotal: "1000000.00", iva: "190000.00" }), gasto("g2")] })
      const lista = await screen.findByTestId("gastos-lista")
      const filas = await within(lista).findAllByTestId("gasto-fila")
      const total = within(filas[0]).getByText("$ 1.190.000")
      expect(total.closest("td")?.className).toContain("text-right")
      expect(total.closest("td")?.className).toContain("font-semibold")
      expect(within(filas[0]).getByText("$ 1.000.000 + IVA $ 190.000")).toBeInTheDocument()
      expect(within(filas[0]).queryByText("Sin IVA")).not.toBeInTheDocument()
      expect(within(filas[1]).getByText("Sin IVA")).toBeInTheDocument()
      expect(within(filas[1]).queryByText("IVA $ 0")).not.toBeInTheDocument()
    })

    it("shows the period in its own column, plus «Periodo modificado» only when it was edited (S5, S6)", async () => {
      setup({ gastos: [gasto("g1", { periodo: "2026-12", periodo_modificado: true }), gasto("g2")] })
      const lista = await screen.findByTestId("gastos-lista")
      const filas = await within(lista).findAllByTestId("gasto-fila")
      expect(filas[0]).toHaveTextContent("FE-0123 · 15/10/26")
      const periodo = within(filas[0]).getByText("2026-12").closest("td") as HTMLElement
      const marca = within(periodo).getByText("Periodo modificado")
      expect(marca).toHaveAttribute("title", "Periodo 2026-12")
      expect(within(filas[1]).getByText("2026-10")).toBeInTheDocument()
      expect(within(filas[1]).queryByText("Periodo modificado")).not.toBeInTheDocument()
    })

    it("shows the period and the IVA breakdown on the phone cards too", async () => {
      mockViewport(true)
      try {
        setup({
          gastos: [
            gasto("g1", { valor: "1190000.00", subtotal: "1000000.00", iva: "190000.00", periodo: "2026-12", periodo_modificado: true }),
            gasto("g2"),
          ],
        })
        const tarjetas = await within(await screen.findByTestId("gastos-cards")).findAllByTestId("gasto-fila")
        expect(within(tarjetas[0]).getByText("$ 1.000.000 + IVA $ 190.000")).toBeInTheDocument()
        expect(tarjetas[0]).toHaveTextContent("Periodo 2026-12")
        expect(within(tarjetas[0]).getByText("Periodo modificado")).toBeInTheDocument()
        expect(within(tarjetas[1]).getByText("Sin IVA")).toBeInTheDocument()
        expect(tarjetas[1]).toHaveTextContent("Periodo 2026-10")
      } finally {
        mockViewport(false)
      }
    })

    it("shows the third-party number and the support control only when the API sent them", async () => {
      setup({ gastos: [gasto("g1")] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(fila).toHaveTextContent("900123456")
      expect(within(fila).getByRole("button", { name: "Ver soporte factura.pdf" })).toBeInTheDocument()
    })

    // PO decision (docs/informe-pendientes-2026-11-27.md §7, item 2): «Cualquier miembro del proyecto» attaches the
    // support of an expense someone else registered, while it is REGISTRADO or RECHAZADO.
    it("offers «Adjuntar archivo» to a member who did not register the expense", async () => {
      setup({ rol: "COORDINADOR", miembro: true, gastos: [gasto("g1", { registrado_por_id: "otro" })] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(within(fila).getByRole("button", { name: "Adjuntar archivo" })).toBeInTheDocument()
    })

    it("does not offer «Adjuntar archivo» to a non-member nor on a VALIDADO expense", async () => {
      setup({ rol: "COORDINADOR", miembro: false, gastos: [gasto("g1")] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(within(fila).queryByRole("button", { name: "Adjuntar archivo" })).not.toBeInTheDocument()
      cleanup()
      setup({ rol: "COORDINADOR", miembro: true, gastos: [gasto("g2", { estado: "VALIDADO" })] })
      const otra = await screen.findByTestId("gasto-fila")
      expect(within(otra).queryByRole("button", { name: "Adjuntar archivo" })).not.toBeInTheDocument()
    })

    it("renders no identification number and no support for an actor without access (RNF-03)", async () => {
      const sinAcceso = gasto("g1")
      delete (sinAcceso as Record<string, unknown>).tercero_numero_id
      delete (sinAcceso as Record<string, unknown>).soportes
      delete (sinAcceso as Record<string, unknown>).soportes_count
      setup({ rol: "COLABORADOR", gastos: [sinAcceso] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(fila).not.toHaveTextContent("900123456")
      expect(within(fila).queryByRole("button", { name: /Ver soporte/ })).not.toBeInTheDocument()
    })

    it("shows the empty state", async () => {
      setup({ gastos: [] })
      const vacio = await screen.findByText("Aún no hay gastos registrados.")
      expect(vacio.closest("[data-slot='empty-state']")).not.toBeNull()
    })

    it("shows the rejection motivo and the void motivo", async () => {
      setup({
        gastos: [
          gasto("g1", { estado: "RECHAZADO", motivo_rechazo: "Soporte ilegible" }),
          gasto("g2", { estado: "ANULADO", motivo_anulacion: "Factura duplicada" }),
        ],
      })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(filas[0]).toHaveTextContent("Soporte ilegible")
      expect(filas[1]).toHaveTextContent("Factura duplicada")
    })

    // S9 criterio: «La factura de $1.000.000 queda con $350.000 en la actividad 1.2 y $650.000 en la 1.3, y se
    // puede consultar como un solo documento.»
    it("muestra la factura repartida como un solo documento, con sus líneas y su total (S9)", async () => {
      setup({
        gastos: [
          gasto("g1", {
            valor: "1000000.00",
            subtotal: "1000000.00",
            iva: "0.00",
            repartos: [
              { linea_id: "l-12-r12", actividad_id: "a12", rubro: { id: "r12", codigo: "R12", nombre: "Transporte" }, valor: "350000.00" },
              { linea_id: "l-13-r01", actividad_id: "a13", rubro: { id: "r01", codigo: "R01", nombre: "Papelería" }, valor: "650000.00" },
            ],
          }),
        ],
      })
      const lista = await screen.findByTestId("gastos-lista")
      // Una factura es una fila de la lista, por muchas líneas que tenga su reparto.
      const filas = await within(lista).findAllByTestId("gasto-fila")
      expect(filas).toHaveLength(1)
      expect(within(filas[0]).getAllByText(/FE-0123/)).toHaveLength(1)
      expect(within(filas[0]).getByTestId("gasto-distribuido")).toHaveTextContent(
        "Distribuida en 2 líneas · $ 1.000.000",
      )
    })

    it("la factura repartida se consulta con cada línea: 1.2 con $ 350.000 y 1.3 con $ 650.000 (S9 / EV-05)", async () => {
      setup({
        gastos: [
          gasto("g1", {
            valor: "1000000.00",
            subtotal: "1000000.00",
            iva: "0.00",
            repartos: [
              { linea_id: "l-12-r12", actividad_id: "a12", rubro: { id: "r12", codigo: "R12", nombre: "Transporte" }, valor: "350000.00" },
              { linea_id: "l-13-r12", actividad_id: "a13", rubro: { id: "r12", codigo: "R12", nombre: "Transporte" }, valor: "650000.00" },
            ],
          }),
        ],
        s9: {
          lineas: [
            { linea_id: "l-12-r12", actividad_id: "a12", actividad_codigo: "1.2", actividad_nombre: "Talleres", rubro_id: "r12", rubro_codigo: "R12", rubro_nombre: "Transporte", valor: "8000000.00" },
            { linea_id: "l-13-r12", actividad_id: "a13", actividad_codigo: "1.3", actividad_nombre: "Visitas", rubro_id: "r12", rubro_codigo: "R12", rubro_nombre: "Transporte", valor: "5000000.00" },
          ],
          actividades: [],
          objetivos: [],
        },
      })
      const fila = await screen.findByTestId("gasto-fila")
      const lineas = await within(fila).findAllByTestId("gasto-reparto-linea")
      expect(lineas.map((linea) => linea.textContent)).toEqual([
        "1.2 · R12 Transporte · $ 350.000",
        "1.3 · R12 Transporte · $ 650.000",
      ])
    })

    it("names the IVA of each line when the invoice has IVA (EV-05)", async () => {
      setup({
        gastos: [
          gasto("g1", {
            valor: "1190000.00",
            subtotal: "1000000.00",
            iva: "190000.00",
            repartos: [
              { linea_id: "l-12-r12", actividad_id: "a12", rubro: { id: "r12", codigo: "R12", nombre: "Transporte" }, valor: "350000.00", iva: "50000.00" },
              { linea_id: "l-13-r12", actividad_id: "a13", rubro: { id: "r12", codigo: "R12", nombre: "Transporte" }, valor: "840000.00", iva: "140000.00" },
            ],
          }),
        ],
        s9: {
          lineas: [
            { linea_id: "l-12-r12", actividad_id: "a12", actividad_codigo: "1.2", actividad_nombre: "Talleres", rubro_id: "r12", rubro_codigo: "R12", rubro_nombre: "Transporte", valor: "8000000.00" },
            { linea_id: "l-13-r12", actividad_id: "a13", actividad_codigo: "1.3", actividad_nombre: "Visitas", rubro_id: "r12", rubro_codigo: "R12", rubro_nombre: "Transporte", valor: "5000000.00" },
          ],
          actividades: [],
          objetivos: [],
        },
      })
      const lineas = await within(await screen.findByTestId("gasto-fila")).findAllByTestId("gasto-reparto-linea")
      expect(lineas.map((linea) => linea.textContent)).toEqual([
        "1.2 · R12 Transporte · $ 350.000 · IVA $ 50.000",
        "1.3 · R12 Transporte · $ 840.000 · IVA $ 140.000",
      ])
    })

    it("una factura de una sola línea se pinta como siempre, sin la marca de distribuida (regresión, S9)", async () => {
      setup({
        gastos: [
          gasto("g1", {
            repartos: [
              { linea_id: "l12", actividad_id: "a1", rubro: { id: "r12", codigo: "R12", nombre: "Transporte" }, valor: "1500000.00" },
            ],
          }),
        ],
      })
      const fila = await screen.findByTestId("gasto-fila")
      expect(screen.getAllByTestId("gasto-fila")).toHaveLength(1)
      expect(screen.queryByTestId("gasto-distribuido")).not.toBeInTheDocument()
      expect(fila).not.toHaveTextContent("Distribuida en")
      expect(fila).toHaveTextContent("$ 1.500.000")
    })
  })

  describe("ledger table", () => {
    const MIXTO = () => [
      gasto("g1", { alerta_sobregasto: true, valor: "450000.00" }),
      gasto("g2", { estado: "VALIDADO", valor: "500000.00" }),
      gasto("g3", { datos_incompletos: true, tercero_numero_id: null, soportes: [], soportes_count: 0 }),
      gasto("g4", { estado: "RECHAZADO", motivo_rechazo: "Soporte ilegible" }),
      gasto("g5"),
    ]

    it("renders a table with the ledger columns and numeric amounts", async () => {
      setup({ gastos: MIXTO() })
      const lista = await screen.findByTestId("gastos-lista")
      const tabla = within(lista).getByRole("table")
      const cabeceras = within(tabla).getAllByRole("columnheader").map((th) => th.textContent)
      expect(cabeceras).toEqual(["Gasto", "Rubro", "Periodo", "Total", "Estado", "Soporte", "Acción"])
      const filas = within(tabla).getAllByTestId("gasto-fila")
      expect(filas).toHaveLength(5)
      expect(filas[0]).toHaveTextContent("R12 · Transporte")
      expect(filas[0]).toHaveTextContent("Proveedor SAS")
      expect(filas[0]).toHaveTextContent("FE-0123")
      const monto = within(filas[0]).getByText("$ 450.000").closest("td")
      expect(monto?.className).toContain("text-right")
    })

    it("does not push Acción out of view: no fixed minimum width and Anular as the only action (AJ-08)", async () => {
      setup({ gastos: MIXTO() })
      const tabla = within(await screen.findByTestId("gastos-lista")).getByRole("table")
      expect(tabla.className).not.toMatch(/min-w-\[/)
      const filas = within(tabla).getAllByTestId("gasto-fila")
      // No approval any more: no «Revisar», «Validar» or «Rechazar» anywhere.
      expect(within(tabla).queryByRole("button", { name: /^Revisar/ })).not.toBeInTheDocument()
      expect(within(tabla).queryByRole("button", { name: "Validar" })).not.toBeInTheDocument()
      expect(within(tabla).queryByRole("button", { name: "Rechazar" })).not.toBeInTheDocument()
      // Every expense that counts as executed can be annulled; a RECHAZADO one has nothing to annul.
      for (const i of [0, 1, 2, 4]) expect(within(filas[i]).getByRole("button", { name: "Anular" })).toBeInTheDocument()
      expect(within(filas[3]).queryByRole("button", { name: "Anular" })).not.toBeInTheDocument()
    })

    it("shows one compact summary line above the list, plus the filter counts", async () => {
      setup({ gastos: MIXTO() })
      await screen.findByTestId("gastos-lista")
      expect(screen.queryByTestId("gastos-kpis")).not.toBeInTheDocument()
      expect(screen.getByTestId("gastos-resumen")).toHaveTextContent(/^\d+ gastos?/)
      // Los conteos por estado del filtro se quedan: sirven para filtrar.
      expect(screen.getByRole("button", { name: /^Registrado/ })).toHaveTextContent("4")
    })

    it("marks the support column: a button per support, or 'Sin soporte' when the viewer has none", async () => {
      setup({ gastos: MIXTO() })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(within(filas[0]).getByRole("button", { name: "Ver soporte factura.pdf" })).toBeInTheDocument()
      expect(within(filas[2]).getByText("Sin soporte")).toBeInTheDocument()
      expect(within(filas[0]).queryByText("Sin soporte")).not.toBeInTheDocument()
    })

    it("does not say 'Sin soporte' when the API hid the supports (RNF-03)", async () => {
      const oculto = gasto("g1")
      delete (oculto as Record<string, unknown>).soportes
      delete (oculto as Record<string, unknown>).soportes_count
      setup({ rol: "COLABORADOR", gastos: [oculto] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(fila).not.toHaveTextContent("Sin soporte")
    })

    it("hides the actions column for someone who cannot validate", async () => {
      setup({ rol: "COORDINADOR", miembro: true, gastos: MIXTO() })
      const tabla = within(await screen.findByTestId("gastos-lista")).getByRole("table")
      expect(within(tabla).queryByRole("columnheader", { name: "Acciones" })).not.toBeInTheDocument()
    })
  })

  describe("filter chips", () => {
    const MIXTO = () => [
      gasto("g1", { alerta_sobregasto: true }),
      gasto("g2", { estado: "VALIDADO" }),
      gasto("g3", { datos_incompletos: true, tercero_numero_id: null }),
      gasto("g4", { estado: "RECHAZADO", motivo_rechazo: "Soporte ilegible" }),
      gasto("g5"),
    ]
    const chip = (nombre: RegExp) => screen.getByRole("button", { name: nombre })

    it("lists only Todos and Registrado, with their counts, and starts on Todos (AJ-08)", async () => {
      setup({ gastos: MIXTO() })
      await screen.findByTestId("gastos-lista")
      expect(chip(/^Todos/)).toHaveTextContent("5")
      // g2 is a legacy VALIDADO row: it counts as executed, so it belongs to «Registrado».
      expect(chip(/^Registrado/)).toHaveTextContent("4")
      expect(chip(/^Todos/)).toHaveAttribute("aria-pressed", "true")
      // T10 C10: the active chip is dark (ink), as in every filter of the ficha.
      expect(chip(/^Todos/).className).toMatch(/(^|\s)bg-ink-900(\s|$)/)
      expect(chip(/^Registrado/)).toHaveAttribute("aria-pressed", "false")
      for (const nombre of [/^Validado/, /^Rechazado/, /^Pendiente por revisión/, /^Anulado/]) {
        expect(screen.queryByRole("button", { name: nombre })).not.toBeInTheDocument()
      }
    })

    it("filters the loaded list by estado without calling the API again", async () => {
      const user = userEvent.setup()
      setup({ gastos: MIXTO() })
      await screen.findByTestId("gastos-lista")
      const antes = fetchMock.mock.calls.length
      await user.click(chip(/^Registrado/))
      expect(screen.getAllByTestId("gasto-fila")).toHaveLength(4)
      expect(chip(/^Registrado/)).toHaveAttribute("aria-pressed", "true")
      expect(chip(/^Todos/)).toHaveAttribute("aria-pressed", "false")
      expect(fetchMock.mock.calls.length).toBe(antes)
    })

    it("still marks a REGISTRADO expense with the overspend alert or incomplete data as observed (D5)", async () => {
      setup({ gastos: MIXTO() })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(filas[0]).toHaveAttribute("data-observado", "true")
      expect(filas[0]).toHaveTextContent("Supera lo asignado")
      expect(filas[2]).toHaveAttribute("data-observado", "true")
      expect(filas[2]).toHaveTextContent("Datos incompletos")
      expect(filas[1]).not.toHaveAttribute("data-observado")
    })

    it("shows the Anulado chip only when the list has voided expenses", async () => {
      setup({ gastos: [gasto("g1"), gasto("g2", { estado: "ANULADO", motivo_anulacion: "Duplicado" })] })
      await screen.findByTestId("gastos-lista")
      expect(chip(/^Anulado/)).toHaveTextContent("1")
    })

    it("says so when a filter has no expenses, and is reachable with the keyboard", async () => {
      setup({ gastos: [gasto("g1", { estado: "ANULADO", motivo_anulacion: "Duplicado" })] })
      await screen.findByTestId("gastos-lista")
      const registrado = chip(/^Registrado/)
      expect(registrado).toHaveTextContent("0")
      registrado.focus()
      expect(registrado).toHaveFocus()
      fireEvent.click(registrado)
      expect(screen.getByText("No hay gastos con este filtro.")).toBeInTheDocument()
      expect(screen.queryByTestId("gasto-fila")).not.toBeInTheDocument()
    })
  })

  describe("below md", () => {
    afterEach(() => mockViewport(false))

    it("renders cards instead of the table, with the same actions", async () => {
      mockViewport(true)
      setup({ gastos: [gasto("g1"), gasto("g2", { estado: "VALIDADO" })] })
      const lista = await screen.findByTestId("gastos-lista")
      await within(lista).findAllByTestId("gasto-fila")
      expect(within(lista).queryByRole("table")).not.toBeInTheDocument()
      expect(within(lista).getByTestId("gastos-cards")).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: /^Revisar/ })).not.toBeInTheDocument()
      // Both expenses count as executed, so both offer Anular.
      expect(screen.getAllByRole("button", { name: "Anular" })).toHaveLength(2)
    })
  })

  describe("void action (AJ-08)", () => {
    it("offers Anular on every expense that counts as executed, to managers only", async () => {
      setup({
        gastos: [
          gasto("g1"),
          gasto("g2", { estado: "VALIDADO" }),
          gasto("g3", { estado: "RECHAZADO", motivo_rechazo: "Soporte ilegible" }),
          gasto("g4", { estado: "ANULADO", motivo_anulacion: "Duplicado" }),
        ],
      })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(within(filas[0]).getByRole("button", { name: "Anular" })).toBeInTheDocument()
      expect(within(filas[1]).getByRole("button", { name: "Anular" })).toBeInTheDocument()
      expect(within(filas[2]).queryByRole("button", { name: "Anular" })).not.toBeInTheDocument()
      expect(within(filas[3]).queryByRole("button", { name: "Anular" })).not.toBeInTheDocument()
    })

    it("keeps Anular on a SUSPENDIDO project: a mistake stays correctable (B7)", async () => {
      setup({ proyecto: { estado: "SUSPENDIDO" }, gastos: [gasto("g1"), gasto("g2", { estado: "VALIDADO" })] })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(within(filas[0]).getByRole("button", { name: "Anular" })).toBeInTheDocument()
      expect(within(filas[1]).getByRole("button", { name: "Anular" })).toBeInTheDocument()
    })

    it("shows Anular to the project's Gestor, a COORDINADOR member (AJ-08 + D3), and never Revisar", async () => {
      setup({ rol: "COORDINADOR", miembro: true, gastos: [gasto("g1")] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(within(fila).getByRole("button", { name: "Anular" })).toBeInTheDocument()
      expect(within(fila).queryByRole("button", { name: /^Revisar/ })).not.toBeInTheDocument()
    })

    it("never shows Anular to a COORDINADOR outside the project's team", async () => {
      setup({ rol: "COORDINADOR", miembro: false, gastos: [gasto("g1")] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(within(fila).queryByRole("button", { name: "Anular" })).not.toBeInTheDocument()
    })

    it("voids a REGISTRADO expense with its motivo and refreshes the list", async () => {
      const user = userEvent.setup()
      setup({ gastos: [gasto("g1")] })
      const fila = await screen.findByTestId("gasto-fila")
      await user.click(within(fila).getByRole("button", { name: "Anular" }))
      const confirmar = within(fila).getByRole("button", { name: "Confirmar anulación" })
      expect(confirmar).toBeDisabled()
      await user.type(within(fila).getByLabelText("Motivo de anulación"), "Factura duplicada")
      await user.click(confirmar)
      await waitFor(() => {
        const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/g1/void"))
        expect(call).toBeDefined()
        expect(JSON.parse((call![1] as RequestInit).body as string)).toEqual({ motivo: "Factura duplicada" })
      })
    })

    it("downloads a support by fetching its signed URL, in the same tab (S4)", async () => {
      const user = userEvent.setup()
      const open = vi.fn()
      vi.stubGlobal("open", open)
      const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
      setup({ gastos: [gasto("g1")] })
      const base = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation((input: unknown, init?: RequestInit) =>
        String(input).includes("/attachments/s1/download")
          ? Promise.resolve(jsonResponse({ tipo: "archivo", url: "https://s.example/dl", expires_in: 60 }))
          : base(input, init),
      )
      await user.click(await screen.findByRole("button", { name: "Ver soporte factura.pdf" }))
      await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
      expect((click.mock.contexts[0] as HTMLAnchorElement).href).toBe("https://s.example/dl?download=")
      expect(open).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/expenses/g1/attachments/s1/download", expect.any(Object))
      expect(posts()).toHaveLength(0)
      click.mockRestore()
    })
  })

  describe("correction action (S2/T6)", () => {
    const patchBody = () => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) => String(url).endsWith("/expenses/g1") && (init as RequestInit | undefined)?.method === "PATCH",
      )
      return call ? JSON.parse((call[1] as RequestInit).body as string) : null
    }

    async function abrirCorreccion(user: ReturnType<typeof userEvent.setup>) {
      const fila = await screen.findByTestId("gasto-fila")
      await user.click(within(fila).getByRole("button", { name: "Corregir" }))
      return screen.findByRole("dialog", { name: "Corregir gasto" })
    }

    it("opens the dialog with the row's current values filled in", async () => {
      const user = userEvent.setup()
      setup({ gastos: [gasto("g1")] })
      const dialogo = await abrirCorreccion(user)

      expect(within(dialogo).getByLabelText("Rubro")).toHaveValue("r12")
      expect(within(dialogo).getByLabelText("Fecha del documento")).toHaveValue("2026-10-15")
      expect(within(dialogo).getByLabelText("Periodo")).toHaveValue("2026-10")
      expect(within(dialogo).getByLabelText("Tercero")).toHaveValue("Proveedor SAS")
      expect(within(dialogo).getByLabelText("Número de documento")).toHaveValue("FE-0123")
      expect(within(dialogo).getByLabelText("Descripción")).toHaveValue("Tiquetes del equipo")
      expect(within(dialogo).getByLabelText("Subtotal")).toHaveValue("1.500.000")
      expect(within(dialogo).getByLabelText("IVA")).toHaveValue("0")
      // S2/T6: los soportes no son parte de una corrección.
      expect(within(dialogo).queryByText("Soportes")).not.toBeInTheDocument()
    })

    it("saves with a PATCH, without soportes, and shows the updated row", async () => {
      const user = userEvent.setup()
      let actual = gasto("g1")
      setup({ gastos: [actual] })
      const base = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? "GET"
        if (url.endsWith("/expenses/g1") && method === "PATCH") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>
          actual = { ...actual, ...body } as ReturnType<typeof gasto>
          return Promise.resolve(jsonResponse({ gasto: actual, alertas: [] }))
        }
        if (url.endsWith("/expenses") && method === "GET") return Promise.resolve(jsonResponse(respuesta([actual])))
        return base(input, init)
      })

      const dialogo = await abrirCorreccion(user)
      const descripcion = within(dialogo).getByLabelText("Descripción")
      await user.clear(descripcion)
      await user.type(descripcion, "Tiquetes corregidos")
      await user.click(within(dialogo).getByRole("button", { name: "Guardar cambios" }))

      await waitFor(() => expect(patchBody()).not.toBeNull())
      expect(patchBody()).toMatchObject({ descripcion: "Tiquetes corregidos" })
      expect(patchBody()).not.toHaveProperty("soportes")
      expect(posts()).toHaveLength(0)

      const lista = await screen.findByTestId("gastos-lista")
      await waitFor(() => expect(within(lista).getByText("Tiquetes corregidos")).toBeInTheDocument())
    })

    it("sends the motive and shows the server's 400 inline", async () => {
      const user = userEvent.setup()
      setup({ gastos: [gasto("g1")] })
      const base = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation((input: unknown, init?: RequestInit) =>
        String(input).endsWith("/expenses/g1") && init?.method === "PATCH"
          ? Promise.resolve(jsonResponse({ error: "Escribe el motivo de la corrección.", code: "VALIDATION_ERROR" }, 400))
          : base(input, init),
      )

      const dialogo = await abrirCorreccion(user)
      await user.type(within(dialogo).getByLabelText("Motivo de la corrección"), "Corrijo el valor")
      await user.click(within(dialogo).getByRole("button", { name: "Guardar cambios" }))

      await waitFor(() => expect(patchBody()).not.toBeNull())
      expect(patchBody()).toMatchObject({ motivo: "Corrijo el valor" })
      expect(await within(dialogo).findByRole("alert")).toHaveTextContent("Escribe el motivo de la corrección.")
      expect(within(dialogo).getByRole("button", { name: "Guardar cambios" })).toBeInTheDocument()
    })

    it("offers Corregir on an ANULADO expense to a manager only, and never on a VALIDADO one", async () => {
      setup({
        gastos: [
          gasto("g1"),
          gasto("g2", { estado: "RECHAZADO", motivo_rechazo: "Soporte ilegible" }),
          gasto("g3", { estado: "VALIDADO" }),
          gasto("g4", { estado: "ANULADO", motivo_anulacion: "Duplicado" }),
        ],
      })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(within(filas[0]).getByRole("button", { name: "Corregir" })).toBeInTheDocument()
      expect(within(filas[1]).getByRole("button", { name: "Corregir" })).toBeInTheDocument()
      expect(within(filas[2]).queryByRole("button", { name: "Corregir" })).not.toBeInTheDocument()
      // D2: an annulled expense stays correctable, but only by a manager.
      expect(within(filas[3]).getByRole("button", { name: "Corregir" })).toBeInTheDocument()
    })

    it("shows Corregir to the project's Gestor, a team member, on any expense (AJ-08 + D3)", async () => {
      setup({
        rol: "COLABORADOR",
        miembro: true,
        usuarioId: "yo",
        gastos: [gasto("g1", { registrado_por_id: "yo" }), gasto("g2")],
      })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(within(filas[0]).getByRole("button", { name: "Corregir" })).toBeInTheDocument()
      expect(within(filas[1]).getByRole("button", { name: "Corregir" })).toBeInTheDocument()
      expect(within(await screen.findByTestId("gastos-lista")).getByRole("columnheader", { name: "Acción" })).toBeInTheDocument()
    })

    it("hides Corregir when the project is not EN_EJECUCION, as the API refuses it", async () => {
      setup({ proyecto: { estado: "SUSPENDIDO" }, gastos: [gasto("g1")] })
      const fila = await screen.findByTestId("gasto-fila")
      expect(within(fila).queryByRole("button", { name: "Corregir" })).not.toBeInTheDocument()
    })

    it("shows the alertas of a correction the same way the create flow does", async () => {
      const user = userEvent.setup()
      setup({ gastos: [gasto("g1")] })
      const base = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation((input: unknown, init?: RequestInit) =>
        String(input).endsWith("/expenses/g1") && init?.method === "PATCH"
          ? Promise.resolve(
              jsonResponse({
                gasto: gasto("g1", { alerta_sobregasto: true }),
                alertas: [{ tipo: "SOBREGASTO", mensaje: "Este gasto deja el rubro por encima de lo asignado." }],
              }),
            )
          : base(input, init),
      )

      const dialogo = await abrirCorreccion(user)
      await user.click(within(dialogo).getByRole("button", { name: "Guardar cambios" }))

      expect(await screen.findByText("Este gasto deja el rubro por encima de lo asignado.")).toBeInTheDocument()
      expect(screen.getByText("Gasto corregido, con avisos")).toBeInTheDocument()
      expect(screen.getByRole("dialog", { name: "Corregir gasto" })).toBeInTheDocument()
      await user.click(screen.getByRole("button", { name: "Entendido" }))
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument())
    })
  })

  describe("attach a support later (S2)", () => {
    const propio = (over: Record<string, unknown> = {}) => gasto("g1", { registrado_por_id: "yo", soportes: [], soportes_count: 0, ...over })

    it("offers Adjuntar archivo to the registrant on a REGISTRADO or RECHAZADO expense", async () => {
      setup({ usuarioId: "yo", gastos: [propio(), propio({ id: "g2", estado: "RECHAZADO", motivo_rechazo: "Falta el soporte" })] })
      const filas = await screen.findAllByTestId("gasto-fila")
      expect(within(filas[0]).getByRole("button", { name: "Adjuntar archivo" })).toBeInTheDocument()
      expect(within(filas[1]).getByRole("button", { name: "Adjuntar archivo" })).toBeInTheDocument()
    })

    it("keeps the support control also for a member COORDINADOR who registered the expense", async () => {
      setup({ rol: "COORDINADOR", miembro: true, usuarioId: "yo", gastos: [propio()] })
      expect(await screen.findByRole("button", { name: "Adjuntar archivo" })).toBeInTheDocument()
    })

    it("hides it on VALIDADO and ANULADO expenses and at 5 supports", async () => {
      const cinco = Array.from({ length: 5 }, (_, i) => ({
        id: `s${i}`, nombre: `f${i}.pdf`, tipo: "archivo", url_externa: null, tipo_mime: "application/pdf", tamano_bytes: 1, subido_por_id: "yo", created_at: "2026-10-16T12:00:00.000Z",
      }))
      setup({
        usuarioId: "yo",
        gastos: [
          propio({ id: "b", estado: "VALIDADO" }),
          propio({ id: "c", estado: "ANULADO" }),
          propio({ id: "d", soportes: cinco, soportes_count: 5 }),
        ],
      })
      await screen.findAllByTestId("gasto-fila")
      expect(screen.queryByRole("button", { name: "Adjuntar archivo" })).not.toBeInTheDocument()
    })

    it("hides it when the project is not EN_EJECUCION", async () => {
      setup({ usuarioId: "yo", proyecto: { estado: "CERRADO" }, gastos: [propio()] })
      await screen.findByTestId("gasto-fila")
      expect(screen.queryByRole("button", { name: "Adjuntar archivo" })).not.toBeInTheDocument()
    })

    it("attaches a link from the row and refreshes the list", async () => {
      const user = userEvent.setup()
      setup({ usuarioId: "yo", gastos: [propio()] })
      await user.click(await screen.findByRole("button", { name: "Adjuntar archivo" }))
      await user.click(screen.getByRole("radio", { name: "Enlace" }))
      await user.type(screen.getByLabelText("URL"), "https://drive.example.com/f/1")
      await user.type(screen.getByLabelText("Nombre del enlace"), "Carpeta")
      await user.click(screen.getByRole("button", { name: "Adjuntar" }))
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/expenses/g1/attachments", expect.objectContaining({ method: "POST" })),
      )
      await waitFor(() => expect(fetchMock.mock.calls.filter(([url, init]) => String(url).endsWith("/expenses") && (init as RequestInit | undefined)?.method !== "POST").length).toBeGreaterThan(1))
    })
  })
})
