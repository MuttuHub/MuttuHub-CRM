// El portafolio se guarda como PDF con «Imprimir» del navegador, no con un motor en el servidor (decisión de la
// PO, 2026-11-30). Este módulo arma el enlace a esa página de impresión y lee sus filtros de la URL, para que el
// tablero y la hoja imprimible nombren los parámetros una sola vez.

import type { PortfolioFilters } from "@/hooks/projects"

/** Las claves de `PortfolioFilters`, en el orden en que viajan a la hoja imprimible. */
const CLAVES = ["corte", "estado", "cliente_id", "linea_id", "municipio_id", "responsable_id"] as const

/** `/print/proyectos?…` con solo los filtros activos: un filtro vacío no viaja. */
export function portafolioPrintHref(filters: PortfolioFilters): string {
  const params = new URLSearchParams()
  for (const clave of CLAVES) {
    const valor = filters[clave]
    if (valor) params.set(clave, valor)
  }
  const query = params.toString()
  return query ? `/print/proyectos?${query}` : "/print/proyectos"
}

/** Los filtros que trae la URL de la hoja imprimible; un parámetro ausente o en blanco no se envía. */
export function portafolioFiltrosDe(searchParams: { get(clave: string): string | null }): PortfolioFilters {
  const filtros: PortfolioFilters = {}
  for (const clave of CLAVES) {
    const valor = searchParams.get(clave)?.trim()
    if (valor) filtros[clave] = valor
  }
  return filtros
}
