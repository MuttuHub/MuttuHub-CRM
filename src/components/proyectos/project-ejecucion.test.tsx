// S4 U6: sección "Ejecución técnica" de la ficha. Las queries son reales; solo
// se burla `fetch`, igual que en project-estructura.test.tsx.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, renderHook, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ProjectListRow } from "@/hooks/projects"
import { ProjectEjecucion, useProgresoEntregablesConCarga } from "./project-ejecucion"

const { replace, search } = vi.hoisted(() => ({
  replace: vi.fn(),
  search: { value: "" },
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    replace: (url: string, options?: unknown) => {
      replace(url, options)
      search.value = url.includes("?") ? url.slice(url.indexOf("?") + 1) : ""
    },
  }),
  usePathname: () => "/proyectos/p1",
  useSearchParams: () => new URLSearchParams(search.value),
}))

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  wrapper.displayName = "QueryClientTestWrapper"
  return wrapper
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

const PROYECTO: ProjectListRow = {
  id: "p1",
  codigo: "PRY-2026-001",
  nombre: "Fortalecimiento",
  estado: "EN_EJECUCION",
  origen: "INDEPENDIENTE",
  cliente: { id: "c1", nombre: "Alcaldía" },
  responsable: null,
  fecha_inicio: "2026-01-05",
  fecha_fin: "2026-03-29",
  duracion_semanas: 12,
  valor_total: null,
  diferencia_valor_oportunidad: null,
  alertas: [],
  beneficiarios_meta: null,
  lineas: [],
  municipios: [],
}

const STAMP = { created_at: "2026-10-08T00:00:00.000Z", updated_at: "2026-10-08T00:00:00.000Z" }

const ACTIVIDAD = {
  ...STAMP,
  id: "a1",
  proyecto_id: "p1",
  objetivo_id: "o1",
  codigo: "1.1",
  nombre: "Taller de formación",
  semana_inicio: 1,
  semana_fin: 3,
  fecha_inicio: "2026-10-05",
  fecha_fin: "2026-10-25",
  peso: 1,
  peso_manual: false,
  responsable_id: null,
  fuera_de_duracion: false,
}

const ENTREGABLE = {
  ...STAMP,
  id: "e1",
  proyecto_id: "p1",
  actividad_id: "a1",
  codigo: "ENT-1",
  descripcion: "Acta de asistencia",
  cantidad_meta: "2.00",
  unidad: "actas",
  tipo_medio_exigido: "PDF firmado",
}

const AVANCE = {
  id: "av1",
  proyecto_id: "p1",
  entregable_id: "e1",
  fecha: "2026-10-20",
  cantidad: "2.00",
  observacion: null,
  justificacion_exceso: null,
  registrado_por_id: "u1",
  created_at: "2026-10-20T00:00:00.000Z",
  anulado_at: null,
  anulado_por_id: null,
  motivo_anulacion: null,
  medios: 0,
  cuenta: false,
}

const TECNICO = {
  base: "vigente",
  corte: "2026-10-25",
  estado: "EN_EJECUCION",
  avance_real: 21.4,
  avance_programado: 57.1,
  desviacion_pp: 35.7,
  color: "rojo",
  actividades: [
    { id: "a1", codigo: "1.1", peso: 1, progreso: 100, estado: "EN_CURSO", fecha_cumplimiento: "2026-10-20" },
  ],
  umbrales: { umbral1: 10, umbral2: 20, confirmado: false },
}

const CURVA = {
  base: "vigente",
  corte: "2026-10",
  periodos: [
    { periodo: "2026-09", tecnico: { planeado: 40, ejecutado: 30 }, financiero: { planeado: 45, ejecutado: 35 } },
    { periodo: "2026-10", tecnico: { planeado: 70, ejecutado: 55 }, financiero: { planeado: 80, ejecutado: 60 } },
    { periodo: "2026-11", tecnico: { planeado: 100, ejecutado: null }, financiero: { planeado: 100, ejecutado: null } },
  ],
}

// V9: the plan of a project in execution, by budget line (activity + rubro) and month.
const LINEA_TALLER = {
  linea_id: "lt",
  actividad: { id: "a1", codigo: "1.1", nombre: "Taller de formación" },
  rubro_id: "r5",
  codigo: "R05",
  nombre: "Formación",
  asignado: "15000000.00",
  programado: "15000000.00",
  control: "0.00",
}
const PROGRAMACION = {
  estado: "EN_EJECUCION",
  periodos: ["2026-10", "2026-11", "2026-12"],
  filas: [
    { linea_id: "lt", rubro_id: "r5", periodo: "2026-10", valor: "5000000.00" },
    { linea_id: "lt", rubro_id: "r5", periodo: "2026-11", valor: "6000000.00" },
    { linea_id: "lt", rubro_id: "r5", periodo: "2026-12", valor: "4000000.00" },
  ],
  control_por_linea: [LINEA_TALLER],
  control_por_rubro: [{ rubro_id: "r5", codigo: "R05", nombre: "Formación", asignado: "15000000.00", programado: "15000000.00", control: "0.00" }],
  programacion_pendiente: false,
  programacion_confirmada: { at: "2026-10-01T00:00:00.000Z", por_id: "u1" },
}

type Setup = {
  proyecto?: Partial<ProjectListRow>
  tecnico?: unknown
  tecnicoStatus?: number
  curva?: unknown
  actividades?: unknown[]
  actividadesStatus?: number
  entregables?: unknown[]
  /** HTTP status of the e1 progress read; the test may flip `progresoStatusActual` later to simulate a retry. */
  progresoStatus?: number
  rol?: string
  miembros?: unknown[]
  seguimiento?: boolean
  lista?: boolean
  enfocarId?: string | null
  objetivos?: unknown[]
  onSolicitarModificacion?: () => void
  /** GET /programming body (V9 «Nueva planeación»). */
  programacion?: unknown
  /** POST /programming/move answer. */
  move?: () => Response
}

describe("ProjectEjecucion", () => {
  const fetchMock = vi.fn()
  let progresoStatusActual = 200

  function setup({
    proyecto = {},
    tecnico = TECNICO,
    tecnicoStatus = 200,
    curva = CURVA,
    actividades = [ACTIVIDAD],
    actividadesStatus = 200,
    entregables = [ENTREGABLE],
    progresoStatus = 200,
    rol = "ADMINISTRADOR",
    miembros = [],
    seguimiento = false,
    lista = false,
    enfocarId = null,
    objetivos = [],
    onSolicitarModificacion,
    programacion = PROGRAMACION,
    move = () => jsonResponse(PROGRAMACION),
  }: Setup = {}) {
    progresoStatusActual = progresoStatus
    fetchMock.mockImplementation((input: unknown, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith("/programming/move") && init?.method === "POST") return Promise.resolve(move())
      if (url.endsWith("/programming")) return Promise.resolve(jsonResponse(programacion))
      if (url.endsWith("/api/v1/auth/me")) {
        return Promise.resolve(jsonResponse({ usuario: { id: "u1", nombre: "Ana", rol } }))
      }
      if (url.endsWith("/members")) return Promise.resolve(jsonResponse({ miembros }))
      if (url.split("?")[0].endsWith("/technical-status")) {
        const base = url.includes("base=original") ? "original" : "vigente"
        return Promise.resolve(jsonResponse(tecnicoStatus === 200 ? { ...(tecnico as object), base } : tecnico, tecnicoStatus))
      }
      if (url.split("?")[0].endsWith("/curve")) {
        const base = url.includes("base=original") ? "original" : "vigente"
        return Promise.resolve(jsonResponse({ ...(curva as object), base }))
      }
      if (url.endsWith("/activities")) {
        return Promise.resolve(
          actividadesStatus === 200
            ? jsonResponse({ actividades })
            : jsonResponse({ error: "No pudimos cargar las actividades.", code: "INTERNAL_ERROR" }, actividadesStatus),
        )
      }
      if (url.endsWith("/objectives")) return Promise.resolve(jsonResponse({ objetivos }))
      if (url.endsWith("/deliverables")) return Promise.resolve(jsonResponse({ entregables }))
      if (url.endsWith("/deliverables/e1/progress")) {
        if (progresoStatusActual !== 200) {
          return Promise.resolve(jsonResponse({ error: "Falló", code: "INTERNAL_ERROR" }, progresoStatusActual))
        }
        return Promise.resolve(jsonResponse({ estado: "EN_EJECUCION", meta: "2.00", avances: [AVANCE] }))
      }
      if (url.endsWith("/indicators")) return Promise.resolve(jsonResponse({ indicadores: [] }))
      if (url.endsWith("/beneficiaries")) {
        return Promise.resolve(jsonResponse({ estado: "EN_EJECUCION", registros: [], total: 0 }))
      }
      return Promise.resolve(jsonResponse({}))
    })
    return render(
      <ProjectEjecucion
        proyecto={{ ...PROYECTO, ...proyecto }}
        seguimiento={seguimiento}
        lista={lista}
        enfocarId={enfocarId}
        onSolicitarModificacion={onSolicitarModificacion}
      />,
      { wrapper: createWrapper() },
    )
  }

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
    replace.mockReset()
    search.value = ""
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("renders only a hint for a BORRADOR project, and does not read the semáforo", () => {
    setup({ proyecto: { estado: "BORRADOR" } })

    expect(screen.getByTestId("ejecucion")).toHaveTextContent("Ejecución técnica")
    expect(screen.getByText(/línea base aprobada/i)).toBeInTheDocument()
    expect(screen.queryByTestId("semaforo-tecnico")).not.toBeInTheDocument()
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).endsWith("/technical-status")),
    ).toBe(false)
  })

  it("reads the original (v0) from the semáforo base selector and keeps showing the section", async () => {
    const user = userEvent.setup()
    setup()

    const base = await screen.findByRole("combobox", { name: "Comparar con" })
    await user.selectOptions(base, "original")

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/technical-status?base=original"))).toBe(true),
    )
    expect(screen.getByRole("combobox", { name: "Comparar con" })).toHaveValue("original")
    expect(screen.getByTestId("semaforo-tecnico")).toBeInTheDocument()
  })

  it("renders the technical semáforo with the API color for an EN_EJECUCION project", async () => {
    setup()

    const semaforo = await screen.findByTestId("semaforo-tecnico")
    expect(semaforo).toHaveAttribute("data-color", "rojo")
    expect(semaforo).toHaveTextContent("21,4 %")
    expect(semaforo).toHaveTextContent("Umbrales sin confirmar")
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/technical-status", expect.any(Object)),
    )
  })

  it("shows the same real - plan deviation on the top card and on the 'Diferencia' side card", async () => {
    // Curve 2026-10: planeado 70 / ejecutado 55 -> side card -15; the top card must agree (behind = negative).
    setup({ seguimiento: true, tecnico: { ...TECNICO, avance_real: 55, avance_programado: 70, desviacion_pp: 15 } })

    const semaforo = await screen.findByTestId("semaforo-tecnico")
    expect(semaforo).toHaveTextContent("-15 puntos")
    const lateral = await screen.findByTestId("seguimiento-lateral")
    await waitFor(() => expect(lateral).toHaveTextContent("-15 puntos"))
  })

  it("titles the per-objective progress «Avance por objetivo», not «meta» (U2)", async () => {
    setup({
      seguimiento: true,
      tecnico: { ...TECNICO, objetivos: [{ codigo: "OBJ-1", programado: 60, ejecutado: 40, color: "amarillo" }] },
    })

    const seccion = await screen.findByTestId("avance-por-objetivo")
    expect(within(seccion).getByText("Avance por objetivo")).toBeInTheDocument()
    expect(within(seccion).getByRole("img", { name: /^OBJ-1: ejecutado/ })).toBeInTheDocument()
    expect(screen.queryByText("Avance por meta")).not.toBeInTheDocument()
  })

  it("uses plain words for the plan base, the date and the deviation (U5)", async () => {
    setup({ seguimiento: true, tecnico: { ...TECNICO, avance_real: 55, avance_programado: 70, desviacion_pp: 15 } })

    const semaforo = await screen.findByTestId("semaforo-tecnico")
    expect(semaforo).toHaveTextContent("-15 puntos")
    expect(semaforo).toHaveTextContent(/Datos al /)
    expect(within(semaforo).getByText("Umbrales sin confirmar")).toBeInTheDocument()
    expect(within(semaforo).getByRole("button", { name: "Ayuda: Umbrales sin confirmar" })).toBeInTheDocument()
    const base = within(semaforo).getByRole("combobox", { name: "Comparar con" })
    expect(within(base).getAllByRole("option").map((o) => o.textContent)).toEqual(["Plan actual", "Plan inicial"])
    expect(within(semaforo).getByRole("button", { name: "Ayuda: Comparar con" })).toBeInTheDocument()
    const lateral = await screen.findByTestId("seguimiento-lateral")
    await waitFor(() => expect(lateral).toHaveTextContent("-15 puntos"))
    expect(screen.getByTestId("ejecucion")).not.toHaveTextContent(/Corte|No confirmado|v0|\bpp\b|Vigente/)
  })

  it("mounts the S-curve with its monthly table in the Avance tab", async () => {
    setup()

    const curva = await screen.findByTestId("curve-s-chart")
    expect(curva).toHaveTextContent("Curva S")
    expect(curva).toHaveTextContent("Avance técnico")
    expect(curva).toHaveTextContent("Avance financiero")
    const tabla = within(curva).getByTestId("curve-s-tabla")
    expect(within(tabla).getByText("sep 2026")).toBeInTheDocument()
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/curve", expect.any(Object)),
    )
  })

  it("refetches the curve when the base selector changes", async () => {
    const user = userEvent.setup()
    setup()

    const base = await screen.findByRole("combobox", { name: "Comparar con" })
    await user.selectOptions(base, "original")

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/curve?base=original"))).toBe(true),
    )
  })

  it("lists each activity with its progress and pending-support counter", async () => {
    setup()

    const actividad = await screen.findByTestId("ejecucion-actividad")
    expect(actividad).toHaveTextContent("1.1")
    expect(actividad).toHaveTextContent("Taller de formación")
    // Its last day (25 oct) is the corte: overdue, so its entregables are open.
    const entregable = within(actividad).getByTestId("ejecucion-entregable")
    expect(entregable).toHaveTextContent("Acta de asistencia")
    expect(within(entregable).getAllByRole("cell")[2]).toHaveTextContent(/^Contado\s*0/)
    expect(entregable).toHaveTextContent("1 pendiente de soporte")
  })

  it("says an entregable's progress failed to load and retries it on «Reintentar»", async () => {
    const user = userEvent.setup()
    setup({ progresoStatus: 500 })

    const entregable = await screen.findByTestId("ejecucion-entregable")
    await within(entregable).findByText("No se pudo cargar.")
    expect(within(entregable).getAllByRole("cell")[2]).toHaveTextContent("—")

    progresoStatusActual = 200
    await user.click(within(entregable).getByRole("button", { name: "Reintentar" }))
    await waitFor(() => expect(within(entregable).getAllByRole("cell")[2]).toHaveTextContent(/^Contado\s*0/))
    expect(within(entregable).queryByText("No se pudo cargar.")).not.toBeInTheDocument()
  })

  it("keeps the semáforo visible and explains a failing activities read", async () => {
    setup({ actividadesStatus: 500 })

    expect(await screen.findByTestId("semaforo-tecnico")).toBeInTheDocument()
    const alerta = await screen.findByRole("alert")
    expect(alerta).toHaveTextContent("No pudimos cargar las actividades.")
  })

  it("shows a readable error when the technical status cannot be loaded", async () => {
    setup({ tecnicoStatus: 500, tecnico: { error: "No pudimos calcular el semáforo técnico.", code: "INTERNAL_ERROR" } })

    const alerta = await screen.findByRole("alert")
    expect(alerta).toHaveTextContent("No pudimos calcular el semáforo técnico.")
    expect(screen.queryByTestId("semaforo-tecnico")).not.toBeInTheDocument()
  })

  describe("write controls (decisión 3)", () => {
    const MIEMBRO_COORDINADOR = {
      id: "m1",
      usuario: { id: "u1", nombre: "Ana", rol: "COORDINADOR" },
      agregado_por_id: "u9",
      created_at: "2026-10-08T00:00:00.000Z",
      removed_at: null,
    }

    it("offers the avance control to a manager", async () => {
      setup({ rol: "ADMINISTRADOR" })

      expect(await screen.findByRole("button", { name: "Registrar cantidad ENT-1" })).toBeInTheDocument()
    })

    it("offers it to a COORDINADOR who is an active member", async () => {
      setup({ rol: "COORDINADOR", miembros: [MIEMBRO_COORDINADOR] })

      expect(await screen.findByRole("button", { name: "Registrar cantidad ENT-1" })).toBeInTheDocument()
    })

    it("hides it from a COORDINADOR who is not a member", async () => {
      setup({ rol: "COORDINADOR", miembros: [] })

      await screen.findByTestId("ejecucion-actividad")
      expect(screen.queryByRole("button", { name: "Registrar cantidad ENT-1" })).not.toBeInTheDocument()
    })

    it("hides it from a COLABORADOR", async () => {
      setup({ rol: "COLABORADOR", miembros: [] })

      await screen.findByTestId("ejecucion-actividad")
      expect(screen.queryByRole("button", { name: "Registrar cantidad ENT-1" })).not.toBeInTheDocument()
    })

    it("shows the void control only to a manager", async () => {
      const user = userEvent.setup()
      setup({ rol: "ADMINISTRADOR" })

      await screen.findByTestId("ejecucion-entregable")
      await user.click(await screen.findByRole("button", { name: "0 archivos" }))
      await screen.findByTestId("ejecucion-avance")
      // El entregable tiene un avance sin anular: el gestor puede anularlo.
      expect(screen.getByRole("button", { name: "Anular" })).toBeInTheDocument()
    })

    it("hides the void control from an active-member COORDINADOR", async () => {
      const user = userEvent.setup()
      setup({ rol: "COORDINADOR", miembros: [MIEMBRO_COORDINADOR] })

      await screen.findByTestId("ejecucion-entregable")
      await user.click(await screen.findByRole("button", { name: "0 archivos" }))
      expect(await screen.findByRole("button", { name: "Adjuntar archivo" })).toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Anular" })).not.toBeInTheDocument()
    })

    // AJ-01: "Registrar avance" a nivel ACTIVIDAD sigue el mismo eje que el resto de la
    // ejecución (`canWrite`: gestor o integrante del proyecto), no el responsable de la actividad.
    it("offers the activity-level avance action to the activity's own responsable", async () => {
      setup({
        rol: "COORDINADOR",
        miembros: [MIEMBRO_COORDINADOR],
        actividades: [{ ...ACTIVIDAD, responsable_id: "u1" }],
      })

      expect(await screen.findByRole("button", { name: "Registrar avance 1.1" })).toBeInTheDocument()
    })

    it("offers the activity-level avance action to a member who isn't the responsable", async () => {
      setup({
        rol: "COORDINADOR",
        miembros: [MIEMBRO_COORDINADOR],
        actividades: [{ ...ACTIVIDAD, responsable_id: "otro-usuario" }],
      })

      expect(await screen.findByRole("button", { name: "Registrar avance 1.1" })).toBeInTheDocument()
    })

    it("hides the activity-level avance action from a COORDINADOR who is not a member", async () => {
      setup({
        rol: "COORDINADOR",
        miembros: [],
        actividades: [{ ...ACTIVIDAD, responsable_id: "u1" }],
      })

      await screen.findByTestId("ejecucion-actividad")
      expect(screen.queryByRole("button", { name: "Registrar avance 1.1" })).not.toBeInTheDocument()
    })

    it("explains read-only access to a viewer outside the team, and says nothing to a member", async () => {
      const fuera = setup({ rol: "COORDINADOR", miembros: [] })
      const aviso = await screen.findByTestId("aviso-solo-consulta")
      expect(aviso).toHaveTextContent("Estás viendo este proyecto en modo consulta")
      fuera.unmount()

      setup({ rol: "COORDINADOR", miembros: [MIEMBRO_COORDINADOR] })
      await screen.findByRole("button", { name: "Registrar avance 1.1" })
      expect(screen.queryByTestId("aviso-solo-consulta")).not.toBeInTheDocument()
    })

    it("focuses no activity when the header did not ask", async () => {
      setup({ lista: true, actividades: [ACTIVIDAD, { ...ACTIVIDAD, id: "a2", codigo: "1.2" }], entregables: [] })

      await screen.findAllByTestId("ejecucion-actividad")
      expect(document.activeElement?.id ?? "").not.toMatch(/^actividad-/)
    })

    it("offers it to an ADMINISTRADOR even when they aren't the responsable", async () => {
      setup({
        rol: "ADMINISTRADOR",
        actividades: [{ ...ACTIVIDAD, responsable_id: "otro-usuario" }],
      })

      expect(await screen.findByRole("button", { name: "Registrar avance 1.1" })).toBeInTheDocument()
    })
  })

  describe("Lista filter and cards (redesign T2)", () => {
    const TRES = [ACTIVIDAD, { ...ACTIVIDAD, id: "a2", codigo: "1.2", nombre: "Visitas" }, { ...ACTIVIDAD, id: "a3", codigo: "1.3", nombre: "Cierre" }]
    const TECNICO_TRES = {
      ...TECNICO,
      actividades: [
        { id: "a1", codigo: "1.1", peso: 1, progreso: 100, estado: "FINALIZADA", fecha_cumplimiento: "2026-10-20" },
        { id: "a2", codigo: "1.2", peso: 1, progreso: 30, estado: "EN_CURSO", fecha_cumplimiento: null },
        { id: "a3", codigo: "1.3", peso: 1, progreso: 0, estado: "NO_INICIADA", fecha_cumplimiento: null },
      ],
    }
    const chip = (name: RegExp) => screen.getByRole("button", { name })
    const visibles = () => screen.getAllByTestId("ejecucion-actividad").map((fila) => fila.id)

    it("filters by «Por hacer» by default, with the count of each group", async () => {
      const user = userEvent.setup()
      setup({ lista: true, actividades: TRES, entregables: [], tecnico: TECNICO_TRES })

      await screen.findAllByTestId("ejecucion-actividad")
      const grupo = screen.getByRole("group", { name: "Filtrar actividades" })
      expect(within(grupo).getAllByRole("button").map((b) => b.textContent)).toEqual(["Por hacer · 2", "Finalizadas · 1", "Todas · 3"])
      expect(chip(/^Por hacer/)).toHaveAttribute("aria-pressed", "true")
      expect(visibles()).toEqual(["actividad-a2", "actividad-a3"])

      await user.click(chip(/^Finalizadas/))
      expect(chip(/^Finalizadas/)).toHaveAttribute("aria-pressed", "true")
      expect(chip(/^Por hacer/)).toHaveAttribute("aria-pressed", "false")
      expect(visibles()).toEqual(["actividad-a1"])

      await user.click(chip(/^Todas/))
      expect(visibles()).toEqual(["actividad-a1", "actividad-a2", "actividad-a3"])
    })

    it("explains an empty filter and offers «Ver todas»", async () => {
      const user = userEvent.setup()
      setup({ lista: true, entregables: [], tecnico: { ...TECNICO, actividades: [{ ...TECNICO.actividades[0], estado: "FINALIZADA" }] } })

      const vacio = await screen.findByTestId("actividades-filtro-vacio")
      expect(vacio).toHaveTextContent("No hay actividades por hacer. Cambia el filtro a «Todas» para ver el resto.")
      await user.click(within(vacio).getByRole("button", { name: "Ver todas" }))
      expect(chip(/^Todas/)).toHaveAttribute("aria-pressed", "true")
      expect(screen.getByTestId("ejecucion-actividad")).toBeInTheDocument()
    })

    it("shows «Todas» when the Tablero asks for an activity the filter hides", async () => {
      setup({ lista: true, actividades: TRES, entregables: [], tecnico: TECNICO_TRES, enfocarId: "a1" })

      await waitFor(() => expect(chip(/^Todas/)).toHaveAttribute("aria-pressed", "true"))
      await waitFor(() => expect(document.activeElement?.id).toBe("actividad-a1"))
    })

    it("reads the initial filter from ?filtro=finalizadas", async () => {
      search.value = "filtro=finalizadas"
      setup({ lista: true, actividades: TRES, entregables: [], tecnico: TECNICO_TRES })

      await screen.findAllByTestId("ejecucion-actividad")
      expect(chip(/^Finalizadas/)).toHaveAttribute("aria-pressed", "true")
      expect(visibles()).toEqual(["actividad-a1"])
      expect(replace).not.toHaveBeenCalled()
    })

    it("falls back to «Por hacer» for an unknown ?filtro value without rewriting the URL", async () => {
      search.value = "filtro=raro"
      setup({ lista: true, actividades: TRES, entregables: [], tecnico: TECNICO_TRES })

      await screen.findAllByTestId("ejecucion-actividad")
      expect(chip(/^Por hacer/)).toHaveAttribute("aria-pressed", "true")
      expect(visibles()).toEqual(["actividad-a2", "actividad-a3"])
      expect(replace).not.toHaveBeenCalled()
    })

    it("writes the chosen filter to the URL keeping other search params", async () => {
      const user = userEvent.setup()
      search.value = "vista=lista&otro=1"
      setup({ lista: true, actividades: TRES, entregables: [], tecnico: TECNICO_TRES })

      await screen.findAllByTestId("ejecucion-actividad")
      await user.click(chip(/^Finalizadas/))
      expect(replace).toHaveBeenCalledWith("/proyectos/p1?vista=lista&otro=1&filtro=finalizadas", { scroll: false })

      await user.click(chip(/^Todas/))
      expect(replace).toHaveBeenLastCalledWith("/proyectos/p1?vista=lista&otro=1&filtro=todas", { scroll: false })
    })

    it("persists «Todas» when the Tablero asks for an activity the remembered filter hides", async () => {
      search.value = "vista=lista&filtro=porhacer"
      setup({ lista: true, actividades: TRES, entregables: [], tecnico: TECNICO_TRES, enfocarId: "a1" })

      await waitFor(() => expect(chip(/^Todas/)).toHaveAttribute("aria-pressed", "true"))
      await waitFor(() => expect(document.activeElement?.id).toBe("actividad-a1"))
      expect(replace).toHaveBeenCalledWith("/proyectos/p1?vista=lista&filtro=todas", { scroll: false })
    })

    it("groups the activities under «Objetivo N.» and hides a goal with nothing visible", async () => {
      const objetivos = [
        { id: "o1", proyecto_id: "p1", codigo: "1", descripcion: "Fortalecer capacidades", orden: 1, ...STAMP },
        { id: "o2", proyecto_id: "p1", codigo: "2", descripcion: "Cerrar el proyecto", orden: 2, ...STAMP },
      ]
      setup({
        objetivos,
        lista: true,
        entregables: [],
        actividades: [ACTIVIDAD, { ...ACTIVIDAD, id: "a2", codigo: "2.1", objetivo_id: "o2" }],
        tecnico: { ...TECNICO, actividades: [TECNICO.actividades[0], { id: "a2", codigo: "2.1", peso: 1, progreso: 100, estado: "FINALIZADA", fecha_cumplimiento: null }] },
      })

      const grupo = await screen.findByTestId("ejecucion-objetivo-1")
      expect(within(grupo).getByRole("heading", { level: 4 })).toHaveTextContent("OE1 · Fortalecer capacidades")
      expect(screen.queryByTestId("ejecucion-objetivo-2")).not.toBeInTheDocument()
    })

    it("names the responsable from the team", async () => {
      setup({
        lista: true,
        entregables: [],
        actividades: [{ ...ACTIVIDAD, responsable_id: "u7" }],
        miembros: [{ id: "m7", usuario: { id: "u7", nombre: "Andrés Torres", rol: "COLABORADOR" }, agregado_por_id: "u9", created_at: STAMP.created_at, removed_at: null }],
      })
      await waitFor(() => expect(screen.getByTestId("ejecucion-actividad")).toHaveTextContent("Responsable: Andrés Torres"))
    })

    it("offers «Solicitar modificación» on a finished activity only to a writer of a project in execution", async () => {
      const user = userEvent.setup()
      const solicitar = vi.fn()
      const finalizada = { ...TECNICO, actividades: [{ ...TECNICO.actividades[0], progreso: 90, estado: "FINALIZADA" }] }
      const dentro = setup({ lista: true, entregables: [], tecnico: finalizada, onSolicitarModificacion: solicitar })
      await user.click(await screen.findByRole("button", { name: /^Finalizadas/ }))
      await user.click(await screen.findByRole("button", { name: "Solicitar modificación" }))
      expect(solicitar).toHaveBeenCalledTimes(1)
      dentro.unmount()

      setup({ lista: true, entregables: [], tecnico: finalizada, onSolicitarModificacion: solicitar, rol: "COLABORADOR" })
      await user.click(await screen.findByRole("button", { name: /^Finalizadas/ }))
      await screen.findByTestId("ejecucion-actividad")
      expect(screen.queryByRole("button", { name: "Solicitar modificación" })).not.toBeInTheDocument()
    })
  })
  // V9 (S5, decision L5 «Mover sin cambiar total»): the seguimiento view edits a month's plan by moving value between
  // months of one budget line, so the line total never changes, and the S-curve next to it reflects the move.
  describe("«Nueva planeación» (V9)", () => {
    // Today is 2026-11-14 in Bogota: October is closed, November is the current month, December is future.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(new Date("2026-11-14T15:00:00.000Z"))
    })
    afterEach(() => vi.useRealTimers())

    const curveReads = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).split("?")[0].endsWith("/curve")).length
    const moves = () =>
      fetchMock.mock.calls.filter(
        ([url, init]) => String(url).endsWith("/programming/move") && (init as RequestInit | undefined)?.method === "POST",
      )

    it("shows each line's monthly plan and its total next to the S-curve", async () => {
      setup({ seguimiento: true })

      const seccion = await screen.findByTestId("nueva-planeacion")
      expect(seccion).toHaveTextContent("Nueva planeación")
      const tabla = await within(seccion).findByTestId("nueva-planeacion-tabla")
      expect(within(tabla).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
        "Línea",
        "oct 2026",
        "nov 2026",
        "dic 2026",
        "Total",
      ])
      const fila = within(tabla).getByTestId("nueva-planeacion-fila")
      expect(fila).toHaveTextContent("1.1 R05 Formación")
      expect(within(fila).getAllByRole("cell").map((c) => c.textContent)).toEqual([
        "1.1 R05 Formación",
        "$ 5.000.000",
        "$ 6.000.000",
        "$ 4.000.000",
        "$ 15.000.000",
      ])
      // The table is not a free grid: no cell can be typed, so no edit can change a line total.
      expect(within(tabla).queryByRole("textbox")).not.toBeInTheDocument()
    })

    it("moves value with the endpoint's payload and refetches the S-curve", async () => {
      const user = userEvent.setup()
      const movida = {
        ...PROGRAMACION,
        filas: [
          { linea_id: "lt", rubro_id: "r5", periodo: "2026-10", valor: "5000000.00" },
          { linea_id: "lt", rubro_id: "r5", periodo: "2026-11", valor: "4000000.00" },
          { linea_id: "lt", rubro_id: "r5", periodo: "2026-12", valor: "6000000.00" },
        ],
      }
      setup({ seguimiento: true, move: () => jsonResponse(movida) })

      const seccion = await screen.findByTestId("nueva-planeacion")
      const form = await within(seccion).findByTestId("programacion-mover")
      await waitFor(() => expect(curveReads()).toBe(1))
      await user.selectOptions(within(form).getByRole("combobox", { name: "Línea" }), "lt")
      await user.selectOptions(within(form).getByRole("combobox", { name: "Mes de origen" }), "2026-11")
      await user.selectOptions(within(form).getByRole("combobox", { name: "Mes de destino" }), "2026-12")
      await user.type(within(form).getByLabelText("Valor a mover"), "2.000.000")
      await user.click(within(form).getByRole("button", { name: "Mover valor" }))

      await waitFor(() => expect(moves()).toHaveLength(1))
      expect(moves()[0]![0]).toBe("/api/v1/projects/p1/programming/move")
      expect(JSON.parse(String((moves()[0]![1] as RequestInit).body))).toEqual({
        linea_id: "lt",
        origen: "2026-11",
        destino: "2026-12",
        valor: "2000000.00",
      })
      await waitFor(() => expect(curveReads()).toBe(2))
    })

    it("shows the server's refusal of a move the line cannot afford, and the plan stays as it was", async () => {
      const user = userEvent.setup()
      const mensaje = "El mes 2026-11 solo tiene $ 6.000.000 programados en esta línea: no se pueden mover $ 7.000.000."
      setup({ seguimiento: true, move: () => jsonResponse({ error: mensaje, code: "VALIDATION_ERROR" }, 400) })

      const seccion = await screen.findByTestId("nueva-planeacion")
      const form = await within(seccion).findByTestId("programacion-mover")
      await user.selectOptions(within(form).getByRole("combobox", { name: "Línea" }), "lt")
      await user.selectOptions(within(form).getByRole("combobox", { name: "Mes de origen" }), "2026-11")
      await user.selectOptions(within(form).getByRole("combobox", { name: "Mes de destino" }), "2026-12")
      await user.type(within(form).getByLabelText("Valor a mover"), "7000000")
      await user.click(within(form).getByRole("button", { name: "Mover valor" }))

      expect(await within(form).findByRole("alert")).toHaveTextContent(mensaje)
      expect(within(screen.getByTestId("nueva-planeacion-fila")).getAllByRole("cell").at(-1)).toHaveTextContent(
        "$ 15.000.000",
      )
    })

    it("gives no editing to a role the move endpoint refuses, nor outside EN_EJECUCION", async () => {
      const ajeno = setup({ seguimiento: true, rol: "COLABORADOR" })
      await screen.findByTestId("nueva-planeacion-tabla")
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/members"))).toBe(true))
      expect(screen.queryByTestId("programacion-mover")).not.toBeInTheDocument()
      ajeno.unmount()

      setup({ seguimiento: true, proyecto: { estado: "SUSPENDIDO" } })
      await screen.findByTestId("nueva-planeacion-tabla")
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/auth/me"))).toBe(true))
      expect(screen.queryByTestId("programacion-mover")).not.toBeInTheDocument()
    })

    it("lives with the S-curve in the Lista's collapsed «Opciones avanzadas», read only when opened", async () => {
      const user = userEvent.setup()
      setup({ lista: true })

      await screen.findByTestId("ejecucion-actividad")
      expect(screen.queryByTestId("nueva-planeacion")).not.toBeInTheDocument()
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/programming"))).toBe(false)

      await user.click(screen.getByRole("button", { name: "Opciones avanzadas" }))
      expect(await screen.findByTestId("curve-s-chart")).toBeInTheDocument()
      expect(await screen.findByTestId("nueva-planeacion-tabla")).toBeInTheDocument()
      expect(await screen.findByTestId("programacion-mover")).toBeInTheDocument()
    })
  })
})

describe("useProgresoEntregablesConCarga", () => {
  afterEach(() => vi.unstubAllGlobals())

  // A disabled read never starts, so it must not hold the tope «loading» forever.
  it("is not loading when the progress reads are disabled (no project id)", () => {
    vi.stubGlobal("fetch", vi.fn())
    const { result } = renderHook(() => useProgresoEntregablesConCarga("", [{ id: "e1" }]), {
      wrapper: createWrapper(),
    })
    expect(result.current.cargando).toBe(false)
  })

  it("is loading while a read is in flight, and stops once it fails", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(jsonResponse({ error: "Falló" }, 500))))
    const { result } = renderHook(() => useProgresoEntregablesConCarga("p1", [{ id: "e1" }]), {
      wrapper: createWrapper(),
    })
    expect(result.current.cargando).toBe(true)
    await waitFor(() => expect(result.current.cargando).toBe(false))
    expect(result.current.progreso.has("e1")).toBe(false)
  })
})
