// /print/proyectos (1.5): la versión imprimible del portafolio, para guardar como PDF con «Imprimir» del
// navegador. Se abre en la misma pestaña (como el resto de /print/*), así que la barra trae «Volver»
// (respaldo: el tablero) junto a «Imprimir», y las fechas van en forma larga («15 de marzo de 2026»).

import { render, screen, within } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { ProjectsPortfolio } from "@/hooks/projects"

const useProjectsPortfolio = vi.fn()
vi.mock("@/hooks/projects", () => ({
  useProjectsPortfolio: (filters: unknown) => useProjectsPortfolio(filters),
}))
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("estado=EN_EJECUCION&corte=2026-03-15"),
}))

import PrintPortafolioPage from "./page"

afterEach(() => vi.clearAllMocks())

const PORTAFOLIO = {
  base: "vigente",
  corte: "2026-03-15",
  confirmado: false,
  proyectos: [
    {
      id: "p1",
      codigo: "PRY-0001",
      nombre: "Escuela rural",
      estado: "EN_EJECUCION",
      cliente: { id: "c1", nombre: "Alcaldía de Malambo" },
      aliados_count: 0,
      responsable: { id: "u1", nombre: "Ana Pérez" },
      linea_principal: { id: "l1", codigo: "LE01", nombre: "Educación" },
      fecha_inicio: "2026-01-05",
      fecha_fin: "2026-12-20",
      semaforo_tecnico: "verde",
      semaforo_financiero: "amarillo",
      alerta_retraso: true,
      atrasadas: 2,
      kpis: { tecnico: { avance_real: 42.5 }, financiero: { ea: 31 } },
    },
  ],
  agregado: {
    corte: "2026-03-15",
    tecnico: { proyectos: 1, avance_real: 42.5, avance_programado: 50 },
    financiero: {
      proyectos: 1,
      asignado: "100000000",
      programado: "90000000",
      ejecutado: "31000000",
      ea: 31,
      ep: 34.4,
    },
    atrasadas: 2,
    beneficiarios: { total: 120 },
    por_linea: [],
    por_color_tecnico: { verde: 1, amarillo: 0, rojo: 0 },
    por_color_financiero: { verde: 0, amarillo: 1, rojo: 0 },
  },
  por_estado: { EN_EJECUCION: 1 },
} as unknown as ProjectsPortfolio

const CARGADO = { data: PORTAFOLIO, isLoading: false, isError: false, error: null }

describe("/print/proyectos", () => {
  it("prints the portfolio with the filters from the URL and Volver falling back to the tablero", () => {
    useProjectsPortfolio.mockReturnValue(CARGADO)
    vi.spyOn(window, "print").mockImplementation(() => undefined)
    render(<PrintPortafolioPage />)

    expect(useProjectsPortfolio).toHaveBeenCalledWith({ estado: "EN_EJECUCION", corte: "2026-03-15" })
    const volver = screen.getByRole("link", { name: "Volver" })
    expect(volver).toHaveAttribute("href", "/proyectos?vista=tablero")
    expect(volver).not.toHaveAttribute("target")
    expect(screen.getByRole("button", { name: "Imprimir" })).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Portafolio de proyectos" })).toBeInTheDocument()
  })

  it("writes the dates in their printed form and shows each project's serie", () => {
    useProjectsPortfolio.mockReturnValue(CARGADO)
    render(<PrintPortafolioPage />)

    expect(screen.getByText("Corte al 15 de marzo de 2026 · 1 proyecto")).toBeInTheDocument()
    const fila = screen.getByRole("region", { name: "Proyectos" })
    expect(within(fila).getByText("PRY-0001")).toBeInTheDocument()
    expect(within(fila).getByText("Escuela rural")).toBeInTheDocument()
    expect(within(fila).getByText("Alcaldía de Malambo")).toBeInTheDocument()
    expect(within(fila).getByText("42,5 %")).toBeInTheDocument()
  })

  it("explains a failed load instead of printing an empty sheet", () => {
    useProjectsPortfolio.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("No tienes permisos para ver el portafolio."),
    })
    render(<PrintPortafolioPage />)
    expect(screen.getByRole("alert")).toHaveTextContent("No tienes permisos para ver el portafolio.")
  })

  it("says there is nothing to print when the filters match no project", () => {
    useProjectsPortfolio.mockReturnValue({
      data: { ...PORTAFOLIO, proyectos: [], por_estado: {} },
      isLoading: false,
      isError: false,
      error: null,
    })
    render(<PrintPortafolioPage />)
    expect(screen.getByText("No hay proyectos con estos filtros.")).toBeInTheDocument()
  })
})
