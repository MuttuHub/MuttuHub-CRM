import { describe, expect, it } from "vitest"

import { fusionarEstructura, type EstructuraViva } from "./fusion"
import type { PlanImportacion } from "./mapear"

// odd/tasks/reimportar-plantilla.md S2, S7: a re-import matches by code (trimmed, case-insensitive); a match keeps its id
// and takes the Excel's values, a new code is created, a live row absent from the Excel is kept.

const ids = (() => {
  let n = 0
  return () => `nuevo-${++n}`
})

const viva: EstructuraViva = {
  objetivos: [
    { id: "o1", codigo: "1", descripcion: "Fortalecer", orden: 1 },
    { id: "o2", codigo: "2", descripcion: "Ampliar", orden: 2 },
  ],
  actividades: [
    { id: "a11", codigo: "1.1", objetivoId: "o1", tipo: "NORMAL", nombre: "Talleres", semanaInicio: 1, semanaFin: 4, responsableId: null },
    { id: "a21", codigo: "2.1", objetivoId: "o2", tipo: "NORMAL", nombre: "Ferias", semanaInicio: 5, semanaFin: 8, responsableId: "u1" },
  ],
  entregables: [
    { id: "e111", codigo: "1.1.1", actividadId: "a11", descripcion: "Taller", cantidadMeta: "10", unidad: "talleres", tipoMedio: "Acta" },
    { id: "e211", codigo: "2.1.1", actividadId: "a21", descripcion: "Feria", cantidadMeta: "2", unidad: "ferias", tipoMedio: "Foto" },
  ],
  indicadores: [
    { id: "i1", codigo: "I1", objetivoId: "o1", nombre: "Empresas", meta: "20", unidad: "empresas", lineaBase: null },
  ],
}

function plan(over: Partial<PlanImportacion> = {}): PlanImportacion {
  return {
    proyecto: {
      fechaInicio: "2026-10-05",
      fechaFin: "2027-01-31",
      valorTotalCents: BigInt(0),
      beneficiariosMeta: 10,
      lineas: [],
      municipioIds: [],
    },
    objetivos: [],
    actividades: [],
    entregables: [],
    indicadores: [],
    presupuesto: [],
    ...over,
  }
}

describe("fusionarEstructura", () => {
  it("keeps every live row when the Excel brings nothing", () => {
    const f = fusionarEstructura(plan(), viva, ids())
    expect(f.objetivos).toMatchObject({ crear: [], actualizar: [], sinCambios: 0, conservados: 2 })
    expect(f.actividades).toMatchObject({ crear: [], actualizar: [], sinCambios: 0, conservados: 2 })
    expect(f.entregables).toMatchObject({ crear: [], actualizar: [], sinCambios: 0, conservados: 2 })
    expect(f.indicadores).toMatchObject({ crear: [], actualizar: [], sinCambios: 0, conservados: 1 })
  })

  it("updates a matched objective in place (same id, case-insensitive code) and keeps its order", () => {
    const f = fusionarEstructura(
      plan({ objetivos: [{ codigo: " 1 ", descripcion: "Fortalecer capacidades", orden: 1 }] }),
      viva,
      ids(),
    )
    expect(f.objetivos.actualizar).toEqual([
      {
        id: "o1",
        antes: { codigo: "1", descripcion: "Fortalecer", orden: 1 },
        despues: { codigo: "1", descripcion: "Fortalecer capacidades", orden: 1 },
      },
    ])
    expect(f.objetivos).toMatchObject({ crear: [], sinCambios: 0, conservados: 1 })
  })

  it("counts a matched row with the same values as unchanged, not as an update", () => {
    const f = fusionarEstructura(plan({ objetivos: [{ codigo: "2", descripcion: "Ampliar", orden: 7 }] }), viva, ids())
    expect(f.objetivos).toMatchObject({ actualizar: [], sinCambios: 1, conservados: 1 })
  })

  it("creates a new objective after the last order and an activity under it", () => {
    const f = fusionarEstructura(
      plan({
        objetivos: [{ codigo: "3", descripcion: "Nuevo", orden: 1 }],
        actividades: [
          { codigo: "3.1", objetivoCodigo: "3", nombre: "Mentorías", semanaInicio: 2, semanaFin: 3, responsableId: null, tipo: "NORMAL" },
        ],
      }),
      viva,
      ids(),
    )
    expect(f.objetivos.crear).toEqual([{ id: "nuevo-1", codigo: "3", descripcion: "Nuevo", orden: 3 }])
    expect(f.actividades.crear).toEqual([
      { id: "nuevo-2", codigo: "3.1", objetivoId: "nuevo-1", tipo: "NORMAL", nombre: "Mentorías", semanaInicio: 2, semanaFin: 3, responsableId: null },
    ])
    expect(f.idsActividad.get("3.1")).toBe("nuevo-2")
  })

  it("resolves a reference to a code that exists only in the project (not in the Excel)", () => {
    const f = fusionarEstructura(
      plan({
        actividades: [
          { codigo: "2.2", objetivoCodigo: "2", nombre: "Ruedas", semanaInicio: 9, semanaFin: 10, responsableId: null, tipo: "NORMAL" },
        ],
        entregables: [
          { codigo: "1.1.2", actividadCodigo: "1.1", descripcion: "Guía", cantidadMeta: "1", unidad: "guía", tipoMedio: "" },
        ],
        indicadores: [{ codigo: "I2", objetivoCodigo: "2", nombre: "Ventas", meta: "5", unidad: "", lineaBase: null }],
      }),
      viva,
      ids(),
    )
    expect(f.actividades.crear[0]).toMatchObject({ codigo: "2.2", objetivoId: "o2" })
    expect(f.entregables.crear[0]).toMatchObject({ codigo: "1.1.2", actividadId: "a11", tipoMedio: "" })
    expect(f.indicadores.crear[0]).toMatchObject({ codigo: "I2", objetivoId: "o2" })
  })

  it("moves a matched activity to another objective and to Transversal (no objective)", () => {
    const f = fusionarEstructura(
      plan({
        actividades: [
          { codigo: "1.1", objetivoCodigo: "2", nombre: "Talleres", semanaInicio: 1, semanaFin: 4, responsableId: null, tipo: "NORMAL" },
          { codigo: "2.1", objetivoCodigo: "", nombre: "Ferias", semanaInicio: 5, semanaFin: 8, responsableId: "u1", tipo: "TRANSVERSAL" },
        ],
      }),
      viva,
      ids(),
    )
    expect(f.actividades.actualizar.map((a) => [a.id, a.despues.objetivoId, a.despues.tipo])).toEqual([
      ["a11", "o2", "NORMAL"],
      ["a21", null, "TRANSVERSAL"],
    ])
  })

  it("keeps the values the template no longer carries (entregable tipo de medio, indicador unidad) on a match (S7)", () => {
    const f = fusionarEstructura(
      plan({
        entregables: [
          { codigo: "1.1.1", actividadCodigo: "1.1", descripcion: "Taller práctico", cantidadMeta: "12", unidad: "talleres", tipoMedio: "" },
        ],
        indicadores: [{ codigo: "i1", objetivoCodigo: "1", nombre: "Empresas", meta: "25", unidad: "", lineaBase: "3" }],
      }),
      viva,
      ids(),
    )
    expect(f.entregables.actualizar[0].despues).toMatchObject({ descripcion: "Taller práctico", cantidadMeta: "12", tipoMedio: "Acta" })
    expect(f.indicadores.actualizar[0].despues).toMatchObject({ codigo: "i1", meta: "25", unidad: "empresas", lineaBase: "3" })
  })

  it("compares amounts as numbers: «10» and «10.00» are the same goal", () => {
    const f = fusionarEstructura(
      plan({
        entregables: [
          { codigo: "1.1.1", actividadCodigo: "1.1", descripcion: "Taller", cantidadMeta: "10.00", unidad: "talleres", tipoMedio: "" },
        ],
      }),
      viva,
      ids(),
    )
    expect(f.entregables).toMatchObject({ actualizar: [], sinCambios: 1, conservados: 1 })
  })
})
