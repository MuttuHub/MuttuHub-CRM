import { beforeAll, describe, expect, it } from "vitest"

import { fixtureContextoFX1, fixtureF_X1 } from "../__fixtures__/plantilla-cedetextil"
import { HOJAS } from "./columns"
import { generarPlantilla } from "./generate"
import { parsePlantilla, type ParsedTemplate } from "./parse"
import {
  completarProyecto,
  v06,
  v07,
  v08,
  v10,
  v12,
  validarPlantilla,
  w02,
  type ContextoValidacion,
  type EstructuraExistente,
} from "./validate"

// odd/tasks/reimportar-plantilla.md S3, S4: a re-import validates the Excel merged with the project's live structure.

let buffer: Buffer
beforeAll(async () => {
  buffer = await generarPlantilla(fixtureF_X1("valido"))
})

async function parsed(): Promise<ParsedTemplate> {
  return parsePlantilla(buffer)
}

/** The live project: objective OE2 with activity 2.1 (deliverable 2.1-E1, indicator IND-03) and a 5 M line. */
function existente(over: Partial<EstructuraExistente> = {}): EstructuraExistente {
  return {
    proyecto: {
      fechaInicio: "2026-10-05",
      fechaFin: "2027-01-29",
      beneficiariosMeta: 500,
      lineas: ["LE03"],
      municipios: ["Montería (Córdoba)"],
    },
    objetivos: [{ codigo: "OE1" }, { codigo: "OE2" }],
    actividades: [
      { codigo: "1.1", objetivoCodigo: "OE1", tipo: "NORMAL", semanaInicio: 1, semanaFin: 4 },
      { codigo: "2.1", objetivoCodigo: "OE2", tipo: "NORMAL", semanaInicio: 2, semanaFin: 6 },
    ],
    entregables: [
      { codigo: "1.1-E1", actividadCodigo: "1.1" },
      { codigo: "2.1-E1", actividadCodigo: "2.1" },
    ],
    indicadores: [{ codigo: "IND-03", objetivoCodigo: "OE2" }],
    lineas: [{ actividadCodigo: "2.1", rubroCodigo: "R01", cents: BigInt(500_000_000) }],
    ...over,
  }
}

/** `null` = a project without structure (a first import). */
function contexto(e: EstructuraExistente | null = existente()): ContextoValidacion {
  return { ...fixtureContextoFX1(), existente: e ?? undefined }
}

describe("re-import: references resolve against the Excel and the project (V-06)", () => {
  it("accepts an activity, a deliverable, an indicator and a budget line pointing at codes only the project has", async () => {
    const p = await parsed()
    p.actividades[0].celdas["Código objetivo"].valor = "OE2"
    p.entregables[0].celdas["Código actividad"].valor = "2.1"
    p.indicadores[0].celdas["Código objetivo"].valor = "OE2"
    p.presupuesto[0].celdas["Código de actividad"].valor = "2.1"
    expect(v06(p, contexto())).toEqual([])
  })

  it("still reports a code that is neither in the Excel nor in the project", async () => {
    const p = await parsed()
    p.entregables[0].celdas["Código actividad"].valor = "9.9"
    expect(v06(p, contexto()).map((e) => e.mensaje)).toEqual([
      `La actividad «9.9» no existe en la hoja ${HOJAS.actividades} ni en el proyecto.`,
    ])
  })

  it("keeps the first-import message when the project has no structure", async () => {
    const p = await parsed()
    p.entregables[0].celdas["Código actividad"].valor = "9.9"
    expect(v06(p, contexto(null))[0].mensaje).toBe(`La actividad «9.9» no existe en la hoja ${HOJAS.actividades}.`)
  })
})

describe("re-import: completeness is checked on the merged structure (V-08, V-10)", () => {
  it("accepts an Excel activity whose deliverables live only in the project", async () => {
    const p = await parsed()
    p.entregables = p.entregables.filter((f) => f.celdas["Código actividad"].valor !== "1.1")
    expect(v08(p, contexto())).toEqual([])
  })

  it("reports a kept activity left without deliverables because the Excel moved them away", async () => {
    const p = await parsed()
    p.entregables[0].celdas["Código"].valor = "2.1-E1"
    p.entregables[0].celdas["Código actividad"].valor = "1.1"
    expect(v08(p, contexto()).map((e) => [e.fila, e.valor])).toEqual([[null, "2.1"]])
  })

  it("accepts an Excel objective whose activities live only in the project, and reports a kept one left empty", async () => {
    const p = await parsed()
    const fila = structuredClone(p.objetivos[0])
    fila.fila = 99
    fila.celdas["Código"].valor = "OE2"
    p.objetivos.push(fila)
    expect(v10(p, contexto())).toEqual([])

    const q = await parsed()
    q.actividades[0].celdas["Código"].valor = "2.1"
    expect(v10(q, contexto()).map((e) => [e.fila, e.valor])).toEqual([[null, "OE2"]])
  })
})

describe("re-import: kept activities must fit the new dates (V-07)", () => {
  it("reports a kept activity that ends after the new last week", async () => {
    const p = await parsed()
    p.proyecto.fechaFin.valor = "2026-11-01"
    const errores = v07(p, contexto(existente({
      actividades: [{ codigo: "2.1", objetivoCodigo: "OE2", tipo: "NORMAL", semanaInicio: 2, semanaFin: 9 }],
    })))
    expect(errores.filter((e) => e.fila === null).map((e) => e.valor)).toEqual(["2.1"])
  })
})

describe("re-import: the budget counts the lines the Excel keeps (V-12, W-02)", () => {
  it("accepts an Excel with no budget lines when the project keeps some", async () => {
    const p = await parsed()
    p.presupuesto = []
    p.proyecto.valorTotal.valor = null
    expect(v12(p, contexto())).toEqual([])
  })

  it("adds the kept lines to the sum the typed total is compared with", async () => {
    const p = await parsed()
    // The Excel sums 177.360.000 and the project keeps a 5.000.000 line: 182.360.000 matches, no warning.
    p.proyecto.valorTotal.valor = 182_360_000
    expect(w02(p, contexto())).toEqual([])
  })
})

describe("re-import: an empty cell of «2. Proyecto» keeps the project's value (S3)", () => {
  it("fills empty dates, goal, lines and municipios from the project, and leaves typed cells alone", async () => {
    const p = await parsed()
    p.proyecto.fechaInicio.valor = null
    p.proyecto.metaBeneficiarios.valor = ""
    p.proyecto.lineas.valor = null
    p.proyecto.municipios.valor = " "
    const completo = completarProyecto(p, existente())
    expect(completo.proyecto.fechaInicio.valor).toBe("2026-10-05")
    expect(completo.proyecto.metaBeneficiarios.valor).toBe(500)
    expect(completo.proyecto.lineas.valor).toBe("LE03")
    expect(completo.proyecto.municipios.valor).toBe("Montería (Córdoba)")
    expect(completo.proyecto.fechaFin.valor).toEqual(p.proyecto.fechaFin.valor)
    expect(validarPlantilla(completo, contexto()).errores).toEqual([])
  })
})
