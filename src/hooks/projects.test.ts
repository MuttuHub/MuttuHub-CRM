import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api/http"
import {
  downloadAvanceSoporte,
  downloadExpenseSoporte,
  downloadProjectDocument,
  projectQueryKeys,
  useCreateProject,
  useCreateProjectFromOpportunity,
  useEligibleOpportunities,
  useMunicipalities,
  useProject,
  useAddProjectMember,
  useAddProjectAlly,
  useProjectAllies,
  useProjectAudit,
  useProjectMembers,
  useRemoveProjectMember,
  useRemoveProjectAlly,
  useUpdateProjectAlly,
  useProjects,
  useStrategicLines,
  useMoveProgramming,
  type EligibleOpportunity,
  type ProjectAlly,
  type Municipality,
  type ProjectCreateInput,
  type ProjectListResponse,
  type ProjectListRow,
  type StrategicLine,
} from "./projects"

function createWrapperWithClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children)
  wrapper.displayName = "QueryClientTestWrapper"
  return { wrapper, queryClient }
}

function createWrapper() {
  return createWrapperWithClient().wrapper
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

// Los dos decimales llegan por HTTP como string ("180000000.00"), no como
// número: el DTO del cliente los declara así y nunca los convierte.
const PROYECTO: ProjectListRow = {
  id: "p1",
  codigo: "PRY-2026-001",
  nombre: "Fortalecimiento de capacidades locales",
  estado: "EN_EJECUCION",
  origen: "OPORTUNIDAD",
  cliente: { id: "c1", nombre: "Alcaldía de Barranquilla" },
  responsable: { id: "u1", nombre: "Ana Pérez" },
  fecha_inicio: "2026-01-05",
  fecha_fin: "2026-03-30",
  duracion_semanas: 12,
  valor_total: "180000000.00",
  diferencia_valor_oportunidad: "-5000000.00",
  alertas: [],
  beneficiarios_meta: 1200,
  lineas: [{ id: "l1", codigo: "LE-01", nombre: "Educación", principal: true }],
  municipios: [{ id: "m1", nombre: "Barranquilla", departamento: "Atlántico" }],
}

const LISTA: ProjectListResponse = { proyectos: [PROYECTO] }

describe("useProjects", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("serializes the five supported filters into the query string", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(LISTA)))

    const filters = {
      estado: "EN_EJECUCION",
      cliente_id: "c1",
      linea_id: "l1",
      municipio_id: "m1",
      responsable_id: "u1",
    }
    const { result } = renderHook(() => useProjects(filters), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual(LISTA))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/projects?estado=EN_EJECUCION&cliente_id=c1&linea_id=l1&municipio_id=m1&responsable_id=u1",
      expect.any(Object),
    )
  })

  it("omits absent and empty filters", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(LISTA)))

    const { result } = renderHook(() => useProjects({ estado: "", cliente_id: "c1" }), {
      wrapper: createWrapper(),
    })

    await waitFor(() => expect(result.current.data).toEqual(LISTA))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects?cliente_id=c1", expect.any(Object))

    fetchMock.mockClear()
    const sinFiltros = renderHook(() => useProjects({}), { wrapper: createWrapper() })
    await waitFor(() => expect(sinFiltros.result.current.data).toEqual(LISTA))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects?", expect.any(Object))
  })

  it("returns the server envelope untouched, decimals as strings", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse(LISTA)))

    const { result } = renderHook(() => useProjects({}), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data?.proyectos).toHaveLength(1))
    const fila = result.current.data!.proyectos[0]
    expect(fila.valor_total).toBe("180000000.00")
    expect(fila.diferencia_valor_oportunidad).toBe("-5000000.00")
    expect(fila.responsable).toEqual({ id: "u1", nombre: "Ana Pérez" })
  })

  it("surfaces the server envelope as an ApiError", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({ error: "No tienes permisos para ver proyectos.", code: "FORBIDDEN" }, 403),
      ),
    )

    const { result } = renderHook(() => useProjects({}), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toBeInstanceOf(ApiError)
    expect((result.current.error as ApiError).message).toBe("No tienes permisos para ver proyectos.")
    expect((result.current.error as ApiError).status).toBe(403)
    expect((result.current.error as ApiError).code).toBe("FORBIDDEN")
  })

  it("namespaces the list cache under `projects`", () => {
    const filters = { estado: "BORRADOR" }
    expect(projectQueryKeys.all).toEqual(["projects"])
    expect(projectQueryKeys.list(filters)).toEqual(["projects", "list", filters])
  })
})

/* ── Unidad 3: ficha de solo lectura (useProject) ──────────────────────── */

describe("useProject", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("requests the ficha endpoint and returns the detail DTO untouched", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ proyecto: PROYECTO })))

    const { result } = renderHook(() => useProject("p1"), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual(PROYECTO))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1", expect.any(Object))
    // Decimales como string, igual que en la lista.
    expect(result.current.data?.valor_total).toBe("180000000.00")
  })

  it("does not request anything while the id is empty", () => {
    const { result } = renderHook(() => useProject(""), { wrapper: createWrapper() })

    expect(result.current.fetchStatus).toBe("idle")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("surfaces a 403 envelope as an ApiError so the dialog can read it", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse(
          { error: "No tienes permisos sobre este proyecto.", code: "FORBIDDEN" },
          403,
        ),
      ),
    )

    const { result } = renderHook(() => useProject("p1"), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toBeInstanceOf(ApiError)
    expect((result.current.error as ApiError).message).toBe("No tienes permisos sobre este proyecto.")
    expect((result.current.error as ApiError).status).toBe(403)
  })
})

/* ── Historial de cambios (useProjectAudit) ────────────────────────────── */

const AUDITORIA = [
  {
    id: "aud-1",
    created_at: "2026-10-06T20:39:51.751Z",
    usuario_id: "u1",
    usuario_nombre: "Ana Pérez",
    accion: "CONVERTIR",
    entidad: "oportunidad",
    entidad_id: "op-1",
    campo: null,
    valor_anterior: { fase: "PROSPECCION", fecha_adjudicacion: null },
    valor_nuevo: { fase: "EJECUCION" },
    lote_id: "lote-1",
  },
  {
    id: "aud-2",
    created_at: "2026-10-06T20:39:51.751Z",
    usuario_id: "u1",
    usuario_nombre: "Ana Pérez",
    accion: "CREAR",
    entidad: "proyecto",
    entidad_id: "p1",
    campo: null,
    valor_anterior: null,
    valor_nuevo: { codigo: "PRY-2026-001" },
    lote_id: "lote-1",
  },
]

describe("useProjectAudit", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("requests the audit endpoint and returns the first page", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ historial: AUDITORIA, nextCursor: null })),
    )

    const { result } = renderHook(() => useProjectAudit("p1"), { wrapper: createWrapper() })

    await waitFor(() =>
      expect(result.current.data?.pages[0]).toEqual({ historial: AUDITORIA, nextCursor: null }),
    )
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/audit", expect.any(Object))
    expect(result.current.hasNextPage).toBe(false)
    // El nombre del actor y el lote viajan tal cual; el JSON no se reescribe.
    expect(result.current.data?.pages[0].historial[0].usuario_nombre).toBe("Ana Pérez")
    expect(result.current.data?.pages[0].historial[1].lote_id).toBe("lote-1")
  })

  it("fetches the next page with the server cursor and stops when nextCursor is null", async () => {
    fetchMock.mockImplementation((input: unknown) => {
      const url = String(input)
      if (url.includes("cursor=cursor-1")) {
        return Promise.resolve(jsonResponse({ historial: [AUDITORIA[1]], nextCursor: null }))
      }
      return Promise.resolve(jsonResponse({ historial: [AUDITORIA[0]], nextCursor: "cursor-1" }))
    })

    const { result } = renderHook(() => useProjectAudit("p1"), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1))
    expect(result.current.hasNextPage).toBe(true)

    await act(async () => {
      await result.current.fetchNextPage()
    })
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(2))

    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/projects/p1/audit?cursor=cursor-1",
      expect.any(Object),
    )
    expect(result.current.data?.pages.flatMap((page) => page.historial)).toEqual([
      AUDITORIA[0],
      AUDITORIA[1],
    ])
    expect(result.current.hasNextPage).toBe(false)
  })

  it("does not request anything while the id is empty", () => {
    const { result } = renderHook(() => useProjectAudit(""), { wrapper: createWrapper() })

    expect(result.current.fetchStatus).toBe("idle")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("namespaces the history under the same `projects` prefix", () => {
    expect(projectQueryKeys.audit("p1")).toEqual(["projects", "audit", "p1"])
  })
})

/* ── Unidad 2: elegibles, catálogos y creación ─────────────────────────── */

const OPORTUNIDAD: EligibleOpportunity = {
  id: "op-1",
  nombre: "Consultoría línea base",
  cliente_id: "cli-1",
  cliente_nombre: "Alcaldía de Barranquilla",
  valor_estimado_cop: "180000000.00",
}

const INPUT: ProjectCreateInput = {
  nombre: "Proyecto nuevo",
  cliente_id: "cli-1",
  responsable_id: "u1",
  lineas: [{ id: "l1", principal: true }],
  municipio_ids: ["m1"],
  fecha_inicio: "2026-01-05",
  fecha_fin: "2026-04-05",
}

describe("unidad 2: creación y catálogos", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("loads the eligible opportunities and keeps the estimate as a decimal string", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ oportunidades: [OPORTUNIDAD] })),
    )

    const { result } = renderHook(() => useEligibleOpportunities(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual([OPORTUNIDAD]))
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/projects/eligible-opportunities",
      expect.any(Object),
    )
    expect(result.current.data?.[0].valor_estimado_cop).toBe("180000000.00")
  })

  it("loads the strategic lines catalog", async () => {
    const lineas: StrategicLine[] = [
      { id: "l1", codigo: "LE-01", nombre: "Educación", activo: true, fecha_suspension: null, orden: 0, created_at: "", updated_at: "" },
    ]
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ lineas })))

    const { result } = renderHook(() => useStrategicLines(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual(lineas))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/strategic-lines", expect.any(Object))
  })

  it("loads the municipalities catalog", async () => {
    const municipios: Municipality[] = [
      { id: "m1", nombre: "Barranquilla", departamento: "Atlántico", codigo_dane: "08001", activo: true, fecha_suspension: null, orden: 0, created_at: "", updated_at: "" },
    ]
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ municipios })))

    const { result } = renderHook(() => useMunicipalities(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual(municipios))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/municipalities", expect.any(Object))
  })

  it("posts the independent body and invalidates the project queries on success", async () => {
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries")
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ proyecto: PROYECTO }, 201)))

    const { result } = renderHook(() => useCreateProject(), { wrapper })
    await act(async () => {
      await result.current.mutateAsync(INPUT)
    })

    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/projects")
    const init = fetchMock.mock.calls[0][1] as RequestInit
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body as string)).toEqual(INPUT)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["projects"] })
  })

  it("posts to the client/opportunity URL without cliente_id", async () => {
    const { wrapper } = createWrapperWithClient()
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ proyecto: PROYECTO }, 201)))

    const sinCliente = { ...INPUT }
    delete (sinCliente as { cliente_id?: string }).cliente_id
    const { result } = renderHook(() => useCreateProjectFromOpportunity("cli-1", "op-1"), {
      wrapper,
    })
    await act(async () => {
      await result.current.mutateAsync(sinCliente)
    })

    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/clients/cli-1/opportunities/op-1/project")
    const init = fetchMock.mock.calls[0][1] as RequestInit
    const body = JSON.parse(init.body as string)
    expect(body).not.toHaveProperty("cliente_id")
    expect(body).not.toHaveProperty("oportunidad_id")
  })

  it("re-throws the server envelope so callers can branch", async () => {
    const { wrapper } = createWrapperWithClient()
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ error: "Esta oportunidad ya tiene un proyecto.", code: "CONFLICT" }, 409)),
    )

    const { result } = renderHook(() => useCreateProjectFromOpportunity("cli-1", "op-1"), {
      wrapper,
    })
    let error: unknown
    await act(async () => {
      try {
        await result.current.mutateAsync(INPUT)
      } catch (err) {
        error = err
      }
    })

    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).message).toBe("Esta oportunidad ya tiene un proyecto.")
    expect((error as ApiError).status).toBe(409)
  })

  it("namespaces the catalog and eligible-opportunity keys outside the list", () => {
    expect(projectQueryKeys.detail("p1")).toEqual(["projects", "detail", "p1"])
    expect(projectQueryKeys.eligibleOpportunities).toEqual(["projects", "eligible-opportunities"])
    expect(projectQueryKeys.strategicLines).toEqual(["catalogs", "strategic-lines"])
    expect(projectQueryKeys.municipalities).toEqual(["catalogs", "municipalities"])
  })
})

/* ── Equipo del proyecto (E-07) ────────────────────────────────────────── */

const MIEMBRO = {
  id: "m1",
  usuario: { id: "u9", nombre: "Carla Ruiz", rol: "COORDINADOR" },
  agregado_por_id: "u1",
  created_at: "2026-10-07T13:00:00.000Z",
  removed_at: null,
}

describe("project team hooks", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("useProjectMembers requests the members endpoint and returns the miembros array", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ miembros: [MIEMBRO] })))

    const { result } = renderHook(() => useProjectMembers("p1"), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual([MIEMBRO]))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/members", expect.any(Object))
  })

  it("useProjectMembers does not fetch with an empty id", () => {
    renderHook(() => useProjectMembers(""), { wrapper: createWrapper() })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("useAddProjectMember posts {usuario_id} and refreshes the team", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ miembro: MIEMBRO }, 201)),
    )
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    const { result } = renderHook(() => useAddProjectMember("p1"), { wrapper })
    await act(async () => {
      await result.current.mutateAsync("u9")
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/v1/projects/p1/members")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({ usuario_id: "u9" })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.members("p1") })
  })

  it("useAddProjectMember surfaces the 409 envelope as an ApiError", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        jsonResponse({ error: "El usuario ya es integrante del proyecto.", code: "CONFLICT" }, 409),
      ),
    )

    const { result } = renderHook(() => useAddProjectMember("p1"), { wrapper: createWrapper() })
    let caught: unknown
    await act(async () => {
      caught = await result.current.mutateAsync("u9").catch((e: unknown) => e)
    })

    expect(caught).toBeInstanceOf(ApiError)
    expect((caught as ApiError).status).toBe(409)
  })

  it("useRemoveProjectMember issues DELETE on the member and refreshes the team", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ miembro: MIEMBRO })))
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    const { result } = renderHook(() => useRemoveProjectMember("p1"), { wrapper })
    await act(async () => {
      await result.current.mutateAsync("u9")
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/v1/projects/p1/members/u9")
    expect(init.method).toBe("DELETE")
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.members("p1") })
  })
})

// S9: allies of a posición propia project. Every mutation refreshes the allies list.
describe("project allies hooks", () => {
  const fetchMock = vi.fn()
  const ALIADO: ProjectAlly = {
    id: "a1",
    cliente: { id: "c7", nombre: "Gobernación" },
    rol: "FINANCIADOR",
    estado: "EN_GESTION",
    aporte_cop: 1500000,
    created_at: "2026-11-27T10:00:00.000Z",
    updated_at: "2026-11-27T10:00:00.000Z",
  }

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("useProjectAllies requests the allies endpoint and returns the aliados array", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ aliados: [ALIADO] })))

    const { result } = renderHook(() => useProjectAllies("p1"), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data).toEqual([ALIADO]))
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/projects/p1/allies", expect.any(Object))
  })

  it("useAddProjectAlly posts the ally and refreshes the allies list", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ aliado: ALIADO }, 201)))
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    const { result } = renderHook(() => useAddProjectAlly("p1"), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ cliente_id: "c7", rol: "FINANCIADOR", estado: "EN_GESTION", aporte_cop: 1500000 })
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/v1/projects/p1/allies")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({ cliente_id: "c7", rol: "FINANCIADOR", estado: "EN_GESTION", aporte_cop: 1500000 })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.allies("p1") })
  })

  it("useUpdateProjectAlly patches only the given fields and refreshes the allies list", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ aliado: { ...ALIADO, estado: "COMPROMETIDO" } })))
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    const { result } = renderHook(() => useUpdateProjectAlly("p1"), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ allyId: "a1", patch: { estado: "COMPROMETIDO" } })
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/v1/projects/p1/allies/a1")
    expect(init.method).toBe("PATCH")
    expect(JSON.parse(init.body)).toEqual({ estado: "COMPROMETIDO" })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.allies("p1") })
  })

  it("useRemoveProjectAlly issues DELETE on the ally, accepts the 204 and refreshes the allies list", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })))
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    const { result } = renderHook(() => useRemoveProjectAlly("p1"), { wrapper })
    await act(async () => {
      await result.current.mutateAsync("a1")
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/v1/projects/p1/allies/a1")
    expect(init.method).toBe("DELETE")
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.allies("p1") })
  })

  it("useAddProjectAlly surfaces the 409 envelope as an ApiError", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ error: "El cliente ya es aliado del proyecto.", code: "CONFLICT" }, 409)),
    )

    const { result } = renderHook(() => useAddProjectAlly("p1"), { wrapper: createWrapper() })
    let caught: unknown
    await act(async () => {
      caught = await result.current.mutateAsync({ cliente_id: "c7", rol: "ALIADO" }).catch((e: unknown) => e)
    })

    expect(caught).toBeInstanceOf(ApiError)
    expect((caught as ApiError).status).toBe(409)
  })
})

// V9 (S5): a move changes the live programming, which the S-curve («vigente») plots, so the curve is refreshed too.
describe("useMoveProgramming", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("posts the move and refreshes the programming and every base of the S-curve", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonResponse({ estado: "EN_EJECUCION" })))
    const { wrapper, queryClient } = createWrapperWithClient()
    const invalidate = vi.spyOn(queryClient, "invalidateQueries")

    const { result } = renderHook(() => useMoveProgramming("p1"), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ linea_id: "lt", origen: "2026-11", destino: "2026-12", valor: "2000000.00" })
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/v1/projects/p1/programming/move")
    expect(init.method).toBe("POST")
    expect(JSON.parse(init.body)).toEqual({ linea_id: "lt", origen: "2026-11", destino: "2026-12", valor: "2000000.00" })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectQueryKeys.programming("p1") })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["projects", "curve", "p1"] })
  })
})

// S4 (sin pestañas nuevas): un soporte en Storage se descarga directo, sin abrir otra pestaña; un enlace externo
// (Drive, etc.) sí sigue abriéndose aparte (A4). La URL firmada lleva `download`, lo mismo que añade
// `createSignedUrl(..., { download: true })`, para que Storage responda con Content-Disposition: attachment.
describe("descarga de soportes (S4)", () => {
  const fetchMock = vi.fn()
  const openMock = vi.fn()
  let clicked: HTMLAnchorElement[]

  beforeEach(() => {
    fetchMock.mockReset()
    openMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
    vi.stubGlobal("open", openMock)
    clicked = []
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const casos = [
    ["un documento del proyecto", () => downloadProjectDocument("p1", "d1"), "/api/v1/projects/p1/supports/d1/download"],
    ["el soporte de un gasto", () => downloadExpenseSoporte("p1", "g1", "s1"), "/api/v1/projects/p1/expenses/g1/attachments/s1/download"],
    ["el soporte de un avance", () => downloadAvanceSoporte("p1", "a1", "s1"), "/api/v1/projects/p1/progress/a1/attachments/s1/download"],
  ] as const

  it.each(casos)("descarga %s en la misma pestaña, sin window.open", async (_caso, descargar, ruta) => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ tipo: "archivo", url: "https://s.example/dl?token=abc", expires_in: 60 })),
    )

    await descargar()

    expect(String(fetchMock.mock.calls[0][0])).toBe(ruta)
    expect(openMock).not.toHaveBeenCalled()
    expect(clicked).toHaveLength(1)
    const enlace = new URL(clicked[0].href)
    expect(`${enlace.origin}${enlace.pathname}`).toBe("https://s.example/dl")
    expect(enlace.searchParams.get("token")).toBe("abc")
    expect(enlace.searchParams.get("download")).toBe("")
    expect(clicked[0].hasAttribute("download")).toBe(true)
    expect(clicked[0].getAttribute("target")).toBeNull()
    // El ancla temporal no queda colgando del documento.
    expect(clicked[0].isConnected).toBe(false)
  })

  it.each(casos)("sigue abriendo en otra pestaña %s cuando es un enlace externo (A4)", async (_caso, descargar) => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(jsonResponse({ tipo: "enlace", url: "https://drive.example/f/1", expires_in: null })),
    )

    await descargar()

    expect(openMock).toHaveBeenCalledWith("https://drive.example/f/1", "_blank", "noopener,noreferrer")
    expect(clicked).toHaveLength(0)
  })
})
