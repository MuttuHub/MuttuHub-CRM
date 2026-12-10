// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import {
  v01,
  v02,
  v03,
  v04,
  v05,
  v06,
  v07,
  v08,
  v09,
  v10,
  v11,
  v12,
  vH1,
  vH2,
  w01,
  w02,
  validarPlantilla,
  completarProyecto,
  type ContextoValidacion,
  type EstructuraExistente,
} from "./validate"
import { construirPlan } from "./mapear"
import { generarPlantilla } from "./generate"
import { parsePlantilla, type Celda, type Fila, type ParsedTemplate } from "./parse"
import { HOJAS, MAX_FILAS_HOJA, PLANTILLA_VERSION } from "./columns"
import { formatCOP, toCents } from "../money"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  fixtureConTransversal,
  fixtureContextoFX1,
  fixtureF_X1,
  plantillaFormatoAnterior,
  plantillaSinTipo,
} from "../__fixtures__/plantilla-cedetextil"

let bufferValido: Buffer
let bufferV12: Buffer

beforeAll(async () => {
  bufferValido = await generarPlantilla(fixtureF_X1("valido"))
  bufferV12 = await generarPlantilla(fixtureF_X1("v12"))
})

async function parsedValido(): Promise<ParsedTemplate> {
  return parsePlantilla(bufferValido)
}

function contexto(): ContextoValidacion {
  return fixtureContextoFX1()
}

/** A minimal parsed row keyed by its header text, for mutation-style tests. */
function fila(hoja: string, numero: number, celdas: Record<string, string | number | null>): Fila {
  const mapa: Record<string, Celda> = {}
  let columna = 0
  for (const [encabezado, valor] of Object.entries(celdas)) {
    columna += 1
    mapa[encabezado] = { hoja, fila: numero, columna: String.fromCharCode(64 + columna), valor }
  }
  return { fila: numero, celdas: mapa }
}

describe("V-01 structural", () => {
  it("accepts the generated F-X1", async () => {
    expect(v01(await parsedValido(), contexto())).toEqual([])
  })

  it("reports a missing sheet by name", async () => {
    const parsed = await parsedValido()
    parsed.hojasPresentes = parsed.hojasPresentes.filter((nombre) => nombre !== HOJAS.entregables)
    const errores = v01(parsed, contexto())
    expect(errores.some((e) => e.regla === "V-01" && e.hoja === HOJAS.entregables)).toBe(true)
  })

  it("accepts an activities sheet filled in with the layout before AJ-02 (trailing «Peso (opcional)»)", async () => {
    const parsed = await parsedValido()
    // That layout predates the «Tipo» column (T13.8).
    parsed.encabezados.actividades = [...parsed.encabezados.actividades.filter((h) => h !== "Tipo"), "Peso (opcional)"]
    expect(v01(parsed, contexto())).toEqual([])
  })

  it("rejects the «Tipo» column together with the «Peso (opcional)» one: no layout had both", async () => {
    const parsed = await parsedValido()
    parsed.encabezados.actividades = [...parsed.encabezados.actividades, "Peso (opcional)"]
    expect(v01(parsed, contexto())).toMatchObject([{ regla: "V-01", hoja: HOJAS.actividades, fila: 1, columna: "H" }])
  })

  it("reports a header mismatch with expected and found", async () => {
    const parsed = await parsedValido()
    parsed.encabezados.entregables = parsed.encabezados.entregables.map((h) =>
      h === "Cantidad" ? "Cant." : h,
    )
    const errores = v01(parsed, contexto())
    const error = errores.find((e) => e.regla === "V-01" && e.hoja === HOJAS.entregables && e.fila === 1)
    expect(error?.mensaje).toMatch(/Cantidad/)
    expect(error?.valor).toBe("cant.")
  })

  it("rejects an old PLANTILLA_VERSION", async () => {
    const parsed = await parsedValido()
    parsed.version = "2025.3"
    const errores = v01(parsed, contexto())
    expect(errores.some((e) => e.regla === "V-01" && e.hoja === HOJAS.instrucciones && e.fila === 2)).toBe(true)
  })

  it("A2: names the new layout when the template is the pre-T11 version 2026.1", async () => {
    const parsed = await parsedValido()
    parsed.version = "2026.1"
    const error = v01(parsed, contexto()).find((e) => e.hoja === HOJAS.instrucciones)
    expect(error).toMatchObject({ regla: "V-01", fila: 2, columna: "B", valor: "2026.1" })
    expect(error?.mensaje).toBe(
      `La versión de la plantilla debe ser ${PLANTILLA_VERSION}. Descarga la plantilla nueva (versión ${PLANTILLA_VERSION}): ` +
        "la hoja 7. Presupuesto lleva una fila por actividad y rubro, con las columnas Código de actividad, Rubro y Valor, " +
        "y la programación mensual ya no va en la plantilla: se edita en la web.",
    )
  })

  it("A2: rejects a rubro-only budget sheet with one finding that names the new layout", async () => {
    const parsed = await parsedValido()
    parsed.encabezados.presupuesto = ["Código rubro", "Rubro", "Valor asignado"]
    const errores = v01(parsed, contexto()).filter((e) => e.hoja === HOJAS.presupuesto)
    expect(errores).toHaveLength(1)
    expect(errores[0]).toMatchObject({ regla: "V-01", fila: 1, columna: null })
    expect(errores[0].mensaje).toMatch(/^La hoja 7\. Presupuesto tiene el formato anterior, por rubro\. Descarga la plantilla nueva/)
    expect(errores[0].mensaje).toContain("Código de actividad, Rubro y Valor")
    // The sheet's own rules stay silent behind the structural finding.
    expect(v11(parsed, contexto())).toEqual([])
  })

  it("A2: rejects a workbook that still carries the 8. Programación sheet", async () => {
    const parsed = await parsedValido()
    parsed.hojasObsoletas = ["8. Programación"]
    const error = v01(parsed, contexto()).find((e) => e.hoja === "8. Programación")
    expect(error).toMatchObject({ regla: "V-01", fila: null, columna: null })
    expect(error?.mensaje).toMatch(/^La hoja «8\. Programación» ya no hace parte de la plantilla\. Descarga la plantilla nueva/)
  })

  it("A2: a whole pre-T11 workbook is rejected by validarPlantilla", async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(bufferValido as never)
    workbook.getWorksheet(HOJAS.instrucciones)!.getCell("B2").value = "2026.1"
    const presupuesto = workbook.getWorksheet(HOJAS.presupuesto)!
    presupuesto.getRow(1).values = ["Código rubro", "Rubro", "Valor asignado"]
    workbook.addWorksheet("8. Programación").addRow(["Código rubro", "Rubro", "Mes 1 (2026-10)", "Total", "Control"])
    const { errores } = validarPlantilla(await parsePlantilla((await workbook.xlsx.writeBuffer()) as never), contexto())
    expect(errores.map((e) => `${e.regla}|${e.hoja}|${e.fila}`)).toEqual(
      expect.arrayContaining([
        `V-01|${HOJAS.instrucciones}|2`,
        `V-01|${HOJAS.presupuesto}|1`,
        "V-01|8. Programación|null",
      ]),
    )
  })
})

describe("V-02 project identity and state", () => {
  it("accepts the generated F-X1", async () => {
    expect(v02(await parsedValido(), contexto())).toEqual([])
  })

  it("rejects a code of another project", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.codigo.valor = "PRY-2026-009"
    expect(v02(parsed, contexto()).some((e) => e.regla === "V-02" && e.fila === parsed.proyecto.codigo.fila)).toBe(true)
  })

  it("rejects a non-BORRADOR project", async () => {
    const ctx = contexto()
    ctx.proyecto.estado = "EN_EJECUCION"
    expect(v02(await parsedValido(), ctx).some((e) => e.regla === "V-02")).toBe(true)
  })

  // 3.14 T2: the accepted states are explicit; the default is BORRADOR only, as before.
  it("by default still refuses EN_EJECUCION with the Borrador message", async () => {
    const ctx = contexto()
    ctx.proyecto.estado = "EN_EJECUCION"
    expect(v02(await parsedValido(), ctx)).toEqual([
      {
        regla: "V-02",
        hoja: HOJAS.proyecto,
        fila: null,
        columna: null,
        valor: "EN_EJECUCION",
        mensaje: "Solo se puede importar la plantilla de un proyecto en Borrador.",
      },
    ])
  })

  it("the upload's list accepts BORRADOR and EN_EJECUCION", async () => {
    for (const estado of ["BORRADOR", "EN_EJECUCION"]) {
      const ctx = { ...contexto(), estadosAceptados: ["BORRADOR", "EN_EJECUCION"] }
      ctx.proyecto.estado = estado
      expect(v02(await parsedValido(), ctx)).toEqual([])
    }
  })

  it.each(["SUSPENDIDO", "CERRADO", "PLANIFICACION"])("the upload's list still refuses %s, naming both states", async (estado) => {
    const ctx = { ...contexto(), estadosAceptados: ["BORRADOR", "EN_EJECUCION"] }
    ctx.proyecto.estado = estado
    expect(v02(await parsedValido(), ctx)).toEqual([
      {
        regla: "V-02",
        hoja: HOJAS.proyecto,
        fila: null,
        columna: null,
        valor: estado,
        mensaje: "Solo se puede importar la plantilla de un proyecto en Borrador o en ejecución.",
      },
    ])
  })
})

describe("V-03 project dates, value and beneficiaries", () => {
  it("accepts the generated F-X1", async () => {
    expect(v03(await parsedValido(), contexto())).toEqual([])
  })

  it("rejects inicio >= fin", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.fechaInicio.valor = new Date(Date.UTC(2027, 1, 1))
    parsed.proyecto.fechaFin.valor = new Date(Date.UTC(2027, 0, 29))
    expect(v03(parsed, contexto()).some((e) => e.regla === "V-03")).toBe(true)
  })

  it("rejects a fractional meta and too many decimals in a typed total", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.metaBeneficiarios.valor = 12.5
    expect(v03(parsed, contexto()).some((e) => e.regla === "V-03" && e.fila === parsed.proyecto.metaBeneficiarios.fila)).toBe(true)

    const decimales = await parsedValido()
    decimales.proyecto.valorTotal.valor = 1773600.001
    expect(v03(decimales, contexto()).some((e) => e.regla === "V-03" && /decimales/.test(e.mensaje))).toBe(true)
  })
})

describe("V-03 the project total is the budget sum, never typed (EV-01)", () => {
  it("accepts a total left at 0, as the template of a new project comes", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.valorTotal.valor = 0
    expect(v03(parsed, contexto())).toEqual([])
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([])
  })

  it("accepts an empty total", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.valorTotal.valor = null
    expect(v03(parsed, contexto())).toEqual([])
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([])
  })

  it("still rejects a total that is not an amount", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.valorTotal.valor = "mucho"
    expect(v03(parsed, contexto()).some((e) => e.regla === "V-03" && /no es un monto válido/.test(e.mensaje))).toBe(true)
  })
})

describe("V-04 strategic lines and municipios", () => {
  it("accepts the generated F-X1", async () => {
    expect(v04(await parsedValido(), contexto())).toEqual([])
  })

  it("rejects unknown or suspended lines", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.lineas.valor = "LE99 - No existe"
    expect(v04(parsed, contexto()).some((e) => e.regla === "V-04" && e.valor === "LE99 - No existe")).toBe(true)

    const suspendida = contexto()
    suspendida.lineas = suspendida.lineas.map((l) => (l.codigo === "LE03" ? { ...l, activo: false } : l))
    expect(v04(await parsedValido(), suspendida).some((e) => e.regla === "V-04")).toBe(true)
  })

  it("rejects a suspended municipio", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.municipios.valor = "Montería (Córdoba)"
    const ctx = contexto()
    ctx.municipios = ctx.municipios.map((m) => (m.codigoDane === "23001" ? { ...m, activo: false } : m))
    expect(v04(parsed, ctx).some((e) => e.regla === "V-04")).toBe(true)
  })
})

describe("V-05 unique codes per sheet", () => {
  it("accepts the generated F-X1", async () => {
    expect(v05(await parsedValido(), contexto())).toEqual([])
  })

  it("reports repeated codes with all their rows", async () => {
    const parsed = await parsedValido()
    parsed.objetivos = [
      fila(HOJAS.objetivos, 2, { Código: "OE1", Descripción: "Primero" }),
      fila(HOJAS.objetivos, 4, { Código: "OE1", Descripción: "Repetido" }),
    ]
    const errores = v05(parsed, contexto()).filter((e) => e.regla === "V-05" && e.hoja === HOJAS.objetivos)
    expect(errores.map((e) => e.fila).sort()).toEqual([2, 4])
  })

  it("rejects a code longer than 50 characters", async () => {
    const parsed = await parsedValido()
    parsed.objetivos[0].celdas["Código"].valor = "x".repeat(51)
    const error = v05(parsed, contexto()).find((e) => e.regla === "V-05" && e.hoja === HOJAS.objetivos)
    expect(error?.mensaje).toMatch(/50 caracteres/)
  })
})

describe("V-06 cross-sheet references", () => {
  it("accepts the generated F-X1", async () => {
    expect(v06(await parsedValido(), contexto())).toEqual([])
  })

  it("reports dangling objective and activity references", async () => {
    const parsed = await parsedValido()
    parsed.actividades[0].celdas["Código objetivo"].valor = "OE9"
    expect(v06(parsed, contexto()).some((e) => e.regla === "V-06" && e.hoja === HOJAS.actividades)).toBe(true)

    const parsed2 = await parsedValido()
    parsed2.entregables[0].celdas["Código actividad"].valor = "1.9"
    expect(v06(parsed2, contexto()).some((e) => e.regla === "V-06" && e.hoja === HOJAS.entregables)).toBe(true)
  })

  it("S5: reports a budget line whose activity is not in the activities sheet, with row and column", async () => {
    const parsed = await parsedValido()
    parsed.presupuesto[2].celdas["Código de actividad"].valor = "1.9"
    const errores = v06(parsed, contexto()).filter((e) => e.hoja === HOJAS.presupuesto)
    expect(errores).toEqual([
      {
        regla: "V-06",
        hoja: HOJAS.presupuesto,
        fila: 4,
        columna: "A",
        valor: "1.9",
        mensaje: `La actividad «1.9» no existe en la hoja ${HOJAS.actividades}.`,
      },
    ])
  })

  it("S5: reports a budget line with no activity", async () => {
    const parsed = await parsedValido()
    parsed.presupuesto[0].celdas["Código de actividad"].valor = null
    expect(v06(parsed, contexto()).filter((e) => e.hoja === HOJAS.presupuesto)).toMatchObject([
      { regla: "V-06", fila: 2, columna: "A", valor: null },
    ])
  })
})

describe("T13.8 (S7): the activity type («Tipo» column of 4. Actividades)", () => {
  async function parsedTransversal(): Promise<ParsedTemplate> {
    return parsePlantilla(await generarPlantilla(fixtureConTransversal()))
  }

  it("accepts a Transversal row with an empty «Código objetivo»", async () => {
    const parsed = await parsedTransversal()
    expect(parsed.actividades.map((f) => f.celdas["Tipo"]?.valor)).toEqual(["Normal", "Normal", "Normal", "Normal", "Transversal"])
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([])
  })

  it("accepts the suggested «G.1 Gestión del proyecto» row a new project's template brings", async () => {
    const vacio = fixtureF_X1()
    vacio.estructura = { objetivos: [], actividades: [], entregables: [], indicadores: [] }
    vacio.presupuesto = []
    const sugerida = (await parsePlantilla(await generarPlantilla(vacio))).actividades
    expect(sugerida).toHaveLength(1)

    // The filled template keeps the suggested row in place of the fixture's own transversal.
    const parsed = await parsedTransversal()
    const fila = parsed.actividades[4].fila
    parsed.actividades[4] = {
      fila,
      celdas: Object.fromEntries(Object.entries(sugerida[0].celdas).map(([k, c]) => [k, { ...c, fila }])),
    }
    expect(parsed.actividades[4].celdas["Código"].valor).toBe("G.1")
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([])
  })

  it("rejects a Transversal row that names an objective, by row and column", async () => {
    const parsed = await parsedTransversal()
    parsed.actividades[4].celdas["Código objetivo"].valor = "OE1"
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([
      {
        regla: "V-06",
        hoja: HOJAS.actividades,
        fila: 6,
        columna: "B",
        valor: "OE1",
        mensaje: "Una actividad transversal no lleva objetivo: deja vacío el código objetivo (va en «Gestión del proyecto»).",
      },
    ])
  })

  it("still requires the objective of a Normal row", async () => {
    const parsed = await parsedTransversal()
    parsed.actividades[0].celdas["Código objetivo"].valor = null
    expect(v06(parsed, contexto())).toEqual([
      {
        regla: "V-06",
        hoja: HOJAS.actividades,
        fila: 2,
        columna: "B",
        valor: null,
        mensaje: `El objetivo «» no existe en la hoja ${HOJAS.objetivos}.`,
      },
    ])
  })

  it("rejects a type other than Normal or Transversal, by row and column", async () => {
    const parsed = await parsedTransversal()
    parsed.actividades[1].celdas["Tipo"].valor = "Transversl"
    expect(v06(parsed, contexto())).toEqual([
      {
        regla: "V-06",
        hoja: HOJAS.actividades,
        fila: 3,
        columna: "G",
        valor: "Transversl",
        mensaje: "El tipo «Transversl» no es válido: usa Normal o Transversal.",
      },
    ])
  })

  it("reads the type without minding case or spaces, and an empty type as Normal", async () => {
    const parsed = await parsedTransversal()
    parsed.actividades[4].celdas["Tipo"].valor = "  TRANSVERSAL "
    parsed.actividades[0].celdas["Tipo"].valor = null
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([])
  })

  it("keeps importing a 2026.2 workbook without the «Tipo» column, with no errors", async () => {
    const parsed = await parsePlantilla(await plantillaSinTipo(bufferValido))
    expect(parsed.version).toBe(PLANTILLA_VERSION)
    expect(parsed.encabezados.actividades).not.toContain("Tipo")
    expect(validarPlantilla(parsed, contexto()).errores).toEqual([])
  })

  it("a 2026.2 workbook without «Tipo» still requires every objective (its activities are Normal)", async () => {
    const parsed = await parsePlantilla(await plantillaSinTipo(bufferValido))
    parsed.actividades[0].celdas["Código objetivo"].valor = null
    expect(v06(parsed, contexto())).toMatchObject([{ regla: "V-06", fila: 2, columna: "B", valor: null }])
  })

  it("the e2e PO fixture (2026.2, no «Tipo») passes the structure and reference rules", async () => {
    const fixture = path.resolve(__dirname, "../../../../e2e/fixtures/plantilla-po-ejemplo-importable.xlsx")
    const parsed = await parsePlantilla(readFileSync(fixture))
    expect(parsed.encabezados.actividades).not.toContain("Tipo")
    expect(v01(parsed, contexto())).toEqual([])
    expect(v06(parsed, contexto())).toEqual([])
  })
})

describe("V-07 weeks inside the project duration", () => {
  it("accepts a Transversal row with both weeks empty: it takes the project's dates (EV-02, Propuesto D4)", async () => {
    const parsed = await parsePlantilla(await generarPlantilla(fixtureConTransversal()))
    const transversal = parsed.actividades.find((f) => f.celdas["Tipo"]?.valor === "Transversal")!
    transversal.celdas["Semana inicio"].valor = null
    transversal.celdas["Semana fin"].valor = null
    expect(v07(parsed, contexto())).toEqual([])
    // A Normal row still needs its weeks.
    parsed.actividades[0].celdas["Semana inicio"].valor = null
    expect(v07(parsed, contexto()).map((e) => e.mensaje)).toEqual(["La semana inicial debe ser un número entero."])
  })

  it("accepts the generated F-X1", async () => {
    expect(v07(await parsedValido(), contexto())).toEqual([])
  })

  it("reports weeks outside 1..duración", async () => {
    const parsed = await parsedValido()
    parsed.actividades[3].celdas["Semana fin"].valor = 19
    const errores = v07(parsed, contexto()).filter((e) => e.regla === "V-07")
    expect(errores).toHaveLength(1)
    expect(errores[0].hoja).toBe(HOJAS.actividades)
    expect(errores[0].fila).toBe(parsed.actividades[3].fila)
  })
})

describe("V-H1 required text and DB limits", () => {
  it("accepts the generated F-X1", async () => {
    expect(vH1(await parsedValido(), contexto())).toEqual([])
  })

  it("reports empty required text cells", async () => {
    const parsed = await parsedValido()
    parsed.entregables[0].celdas["Unidad"].valor = null
    const error = vH1(parsed, contexto()).find((e) => e.regla === "V-H1" && e.hoja === HOJAS.entregables)
    expect(error?.fila).toBe(parsed.entregables[0].fila)
    expect(error?.mensaje).toMatch(/Unidad/)
  })

  it("reports text over the DB limit", async () => {
    const parsed = await parsedValido()
    parsed.actividades[0].celdas["Nombre"].valor = "x".repeat(301)
    expect(vH1(parsed, contexto()).some((e) => e.regla === "V-H1" && e.hoja === HOJAS.actividades)).toBe(true)
  })

  it("enforces the 2000-char Descripción limit", async () => {
    const limite = await parsedValido()
    limite.entregables[0].celdas["Descripción"].valor = "x".repeat(2000)
    expect(vH1(limite, contexto()).some((e) => e.regla === "V-H1" && /Descripción/.test(e.mensaje))).toBe(false)

    const excedido = await parsedValido()
    excedido.entregables[0].celdas["Descripción"].valor = "x".repeat(2001)
    expect(vH1(excedido, contexto()).some((e) => e.regla === "V-H1" && /Descripción.*2000/.test(e.mensaje))).toBe(true)
  })

  it("does not ask for Tipo de medio exigido nor the indicator Unidad (PO 2026-10-23)", async () => {
    const parsed = await parsedValido()
    expect(parsed.encabezados.entregables).not.toContain("Tipo de medio exigido")
    expect(parsed.encabezados.indicadores).not.toContain("Unidad")
    const vacios = await parsePlantilla(
      await plantillaFormatoAnterior(bufferValido, { tipoMedio: "", unidadIndicador: "" }),
    )
    expect(validarPlantilla(vacios, contexto()).errores).toEqual([])
  })

  it("accepts a template downloaded in the previous layout", async () => {
    const anterior = await parsePlantilla(await plantillaFormatoAnterior(bufferValido))
    expect(validarPlantilla(anterior, contexto()).errores).toEqual([])
  })

  it("enforces the 200-char Tipo de medio exigido limit of the previous layout", async () => {
    const limite = await parsePlantilla(await plantillaFormatoAnterior(bufferValido))
    limite.entregables[0].celdas["Tipo de medio exigido"].valor = "x".repeat(200)
    expect(vH1(limite, contexto()).some((e) => e.regla === "V-H1" && /Tipo de medio exigido/.test(e.mensaje))).toBe(false)

    const excedido = await parsePlantilla(await plantillaFormatoAnterior(bufferValido))
    excedido.entregables[0].celdas["Tipo de medio exigido"].valor = "x".repeat(201)
    expect(vH1(excedido, contexto()).some((e) => e.regla === "V-H1" && /Tipo de medio exigido.*200/.test(e.mensaje))).toBe(true)
  })
})

describe("V-08 activities without deliverables", () => {
  it("accepts the generated F-X1", async () => {
    expect(v08(await parsedValido(), contexto())).toEqual([])
  })

  it("reports activities without deliverables", async () => {
    const parsed = await parsedValido()
    parsed.entregables = parsed.entregables.filter((e) => e.celdas["Código actividad"].valor !== "1.2")
    const errores = v08(parsed, contexto()).filter((e) => e.regla === "V-08")
    expect(errores).toHaveLength(1)
    expect(errores[0].valor).toBe("1.2")
  })

  it("does not ask a Transversal activity for deliverables (EV-02: «no requiere entregables»)", async () => {
    const parsed = await parsePlantilla(await generarPlantilla(fixtureConTransversal()))
    const transversal = parsed.actividades.find((f) => f.celdas["Tipo"]?.valor === "Transversal")!
    const codigo = String(transversal.celdas["Código"].valor)
    parsed.entregables = parsed.entregables.filter((e) => String(e.celdas["Código actividad"].valor) !== codigo)
    expect(v08(parsed, contexto())).toEqual([])
    // A Normal activity without deliverables is still reported.
    const normal = String(parsed.actividades[0].celdas["Código"].valor)
    parsed.entregables = parsed.entregables.filter((e) => String(e.celdas["Código actividad"].valor) !== normal)
    expect(v08(parsed, contexto()).map((e) => e.valor)).toEqual([normal])
  })
})

describe("V-09 positive quantities and metas (AJ-02 dropped the weight column)", () => {
  it("accepts the generated F-X1", async () => {
    expect(v09(await parsedValido(), contexto())).toEqual([])
  })

  it("rejects non-positive quantities and metas", async () => {
    const parsed = await parsedValido()
    parsed.entregables[0].celdas["Cantidad"].valor = 0
    parsed.indicadores[0].celdas["Meta"].valor = 0
    parsed.indicadores[1].celdas["Línea base"].valor = -1
    const errores = v09(parsed, contexto()).filter((e) => e.regla === "V-09")
    expect(errores.length).toBeGreaterThanOrEqual(3)
  })

  it("no longer reports anything for an activity sheet cell counted as a weight", async () => {
    const parsed = await parsedValido()
    parsed.actividades[0].celdas["Peso (opcional)"] = {
      hoja: HOJAS.actividades,
      fila: parsed.actividades[0].fila,
      columna: "G",
      valor: -1,
    }
    expect(v09(parsed, contexto()).filter((e) => e.regla === "V-09")).toEqual([])
  })
})

describe("V-10 objectives without activities", () => {
  it("accepts the generated F-X1", async () => {
    expect(v10(await parsedValido(), contexto())).toEqual([])
  })

  it("reports objectives without activities", async () => {
    const parsed = await parsedValido()
    parsed.objetivos = [...parsed.objetivos, fila(HOJAS.objetivos, 3, { Código: "OE2", Descripción: "Sin actividades" })]
    expect(v10(parsed, contexto()).some((e) => e.regla === "V-10" && e.valor === "OE2")).toBe(true)
  })
})

describe("V-11 budget rubros", () => {
  it("accepts the generated F-X1", async () => {
    expect(v11(await parsedValido(), contexto())).toEqual([])
  })

  it("S5: rejects an unknown or suspended rubro on the Rubro column", async () => {
    const desconocido = await parsedValido()
    desconocido.presupuesto[0].celdas["Rubro"].valor = "R16 - Otro"
    expect(v11(desconocido, contexto())).toEqual([
      { regla: "V-11", hoja: HOJAS.presupuesto, fila: 2, columna: "B", valor: "R16", mensaje: "El rubro «R16» no existe o está suspendido." },
    ])

    const ctx = contexto()
    ctx.rubros = ctx.rubros.map((r) => (r.codigo === "R01" ? { ...r, activo: false } : r))
    expect(v11(await parsedValido(), ctx)).toMatchObject([
      { regla: "V-11", fila: 2, columna: "B", valor: "R01", mensaje: "El rubro «R01» no existe o está suspendido." },
    ])

    const vacio = await parsedValido()
    vacio.presupuesto[0].celdas["Rubro"].valor = null
    expect(v11(vacio, contexto())).toMatchObject([{ fila: 2, columna: "B", mensaje: "El rubro no puede estar vacío." }])
  })

  // B6: a rubro disabled for the project takes no money from the template, with the apply path's message.
  it("B6: rejects money on a rubro disabled for the project, and accepts the same template when it is enabled", async () => {
    const ctx = contexto()
    ctx.rubros = ctx.rubros.map((r) => (r.codigo === "R06" ? { ...r, nombre: "Viáticos", deshabilitado: true } : r))
    const errores = v11(await parsedValido(), ctx)
    expect(errores).toHaveLength(1)
    expect(errores[0]).toMatchObject({ regla: "V-11", hoja: HOJAS.presupuesto, columna: "B", valor: "R06", mensaje: "El rubro R06 Viáticos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos." })

    const habilitado = contexto()
    habilitado.rubros = habilitado.rubros.map((r) => ({ ...r, nombre: r.codigo, deshabilitado: false }))
    expect(v11(await parsedValido(), habilitado)).toEqual([])
  })

  it("S7: «Una plantilla con la misma actividad y rubro en dos filas se rechaza con fila y columna.»", async () => {
    const parsed = await parsedValido()
    // Row 10 repeats activity 1.2 + R12 (Transporte), first written on row 5.
    parsed.presupuesto = [
      ...parsed.presupuesto,
      fila(HOJAS.presupuesto, 10, { "Código de actividad": "1.2", Rubro: "R12 - Transporte", Valor: 8000000 }),
    ]
    expect(v11(parsed, contexto())).toEqual([
      {
        regla: "V-11",
        hoja: HOJAS.presupuesto,
        fila: 10,
        columna: "B",
        valor: "R12",
        mensaje: "La actividad «1.2» ya tiene el rubro «R12» en la fila 5: cada combinación de actividad y rubro va en una sola fila.",
      },
    ])
    const { errores } = validarPlantilla(parsed, contexto())
    expect(errores.filter((e) => e.regla === "V-11").map((e) => [e.fila, e.columna])).toEqual([[10, "B"]])
  })

  it("S1: accepts one activity with several rubros and one rubro on several activities", async () => {
    const parsed = await parsedValido()
    parsed.presupuesto = [
      ...parsed.presupuesto,
      fila(HOJAS.presupuesto, 10, { "Código de actividad": "1.3", Rubro: "R12", Valor: 8000000 }),
    ]
    expect(v11(parsed, contexto())).toEqual([])
  })

  it("rejects a negative or missing value on the Valor column", async () => {
    const negativo = await parsedValido()
    negativo.presupuesto[0].celdas["Valor"].valor = -5
    expect(v11(negativo, contexto())).toMatchObject([
      { regla: "V-11", fila: 2, columna: "C", mensaje: "El valor no puede ser negativo." },
    ])

    const vacio = await parsedValido()
    vacio.presupuesto[0].celdas["Valor"].valor = null
    expect(v11(vacio, contexto())).toMatchObject([{ fila: 2, columna: "C", mensaje: "El valor es obligatorio." }])
  })
})

/** The parsed F-X1 with every budget "Valor" set to zero. */
async function parsedSinPresupuesto(): Promise<ParsedTemplate> {
  const parsed = await parsedValido()
  for (const filaPres of parsed.presupuesto) filaPres.celdas["Valor"].valor = 0
  return parsed
}

describe("V-12 an empty budget cannot back the project total", () => {
  it("accepts the generated F-X1", async () => {
    expect(v12(await parsedValido(), contexto())).toEqual([])
  })

  it("does not block a funded budget that differs from the total (PO feedback 2026-10-23)", async () => {
    expect(v12(await parsePlantilla(bufferV12), contexto())).toEqual([])
  })

  it("reports a budget that sums $0 against a positive total", async () => {
    const errores = v12(await parsedSinPresupuesto(), contexto())
    expect(errores).toHaveLength(1)
    expect(errores[0].regla).toBe("V-12")
    expect(errores[0].hoja).toBe(HOJAS.presupuesto)
    expect(errores[0].valor).toBe("177360000.00")
    expect(toCents(errores[0].valor ?? "0")).toBe(toCents("177360000"))
    expect(errores[0].mensaje).toContain("177.360.000")
  })
})

describe("V-12 with the total not typed (EV-01)", () => {
  it("still reports an empty budget when the total is 0", async () => {
    const parsed = await parsedSinPresupuesto()
    parsed.proyecto.valorTotal.valor = 0
    const errores = v12(parsed, contexto())
    expect(errores).toHaveLength(1)
    expect(errores[0].regla).toBe("V-12")
    expect(errores[0].hoja).toBe(HOJAS.presupuesto)
    expect(errores[0].mensaje).toMatch(/presupuesto está vacío/)
  })
})

describe("W-02 the budget sum replaces a different project total", () => {
  it("is silent when the budget equals the total", async () => {
    expect(w02(await parsedValido(), contexto())).toEqual([])
  })

  it("is silent when the total is not typed: 0 or empty means the budget sum (EV-01)", async () => {
    for (const valor of [0, null]) {
      const parsed = await parsedValido()
      parsed.proyecto.valorTotal.valor = valor
      expect(w02(parsed, contexto())).toEqual([])
    }
  })

  it("is silent for an empty budget (V-12 reports it)", async () => {
    expect(w02(await parsedSinPresupuesto(), contexto())).toEqual([])
  })

  it("warns that the CedeTextil budget becomes the total, with the difference to the cent", async () => {
    const advertencias = w02(await parsePlantilla(bufferV12), contexto())
    expect(advertencias).toHaveLength(1)
    expect(advertencias[0].regla).toBe("W-02")
    expect(advertencias[0].hoja).toBe(HOJAS.proyecto)
    expect(advertencias[0].columna).toBe("B")
    expect(advertencias[0].valor).toBe("177410000.00")
    expect(advertencias[0].mensaje).toContain("diferencia")
    expect(advertencias[0].mensaje).toContain("50.000")
    expect(advertencias[0].mensaje).toMatch(/Se importará .*177\.360\.000 como valor total del proyecto\.$/)
  })
})

describe("W-01 responsable emails", () => {
  it("accepts a known responsable without warnings", async () => {
    expect(w01(await parsedValido(), contexto())).toEqual([])
  })

  it("warns on unknown responsable emails without blocking", async () => {
    const parsed = await parsedValido()
    parsed.actividades[0].celdas["Responsable (correo)"].valor = "nadie@muttu.co"
    const advertencias = w01(parsed, contexto()).filter((e) => e.regla === "W-01")
    expect(advertencias).toHaveLength(1)
    expect(advertencias[0].hoja).toBe(HOJAS.actividades)
  })
})

describe("F1 — scientific-notation and non-finite cells never throw", () => {
  it("reports 1e21 in Valor total instead of throwing", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.valorTotal.valor = 1e21
    expect(() => validarPlantilla(parsed, contexto())).not.toThrow()
    expect(v03(parsed, contexto()).some((e) => e.regla === "V-03" && /no es un monto válido/.test(e.mensaje))).toBe(true)
  })

  it("reports 1e-7 in Cantidad and does not throw on an activity weight cell", async () => {
    const parsed = await parsedValido()
    parsed.entregables[0].celdas["Cantidad"].valor = 1e-7
    parsed.actividades[0].celdas["Peso (opcional)"] = {
      hoja: HOJAS.actividades,
      fila: parsed.actividades[0].fila,
      columna: "G",
      valor: 1e21,
    }
    expect(() => validarPlantilla(parsed, contexto())).not.toThrow()
    const errores = v09(parsed, contexto()).filter((e) => e.regla === "V-09")
    expect(errores.some((e) => /cantidad no es un número válido/.test(e.mensaje))).toBe(true)
  })
})

describe("F2 — V-H2 workbook limits and Excel error cells", () => {
  it("reports the rows an oversized sheet dropped", async () => {
    const workbook = new ExcelJS.Workbook()
    const hoja = workbook.addWorksheet(HOJAS.objetivos)
    hoja.addRow(["Código", "Descripción"])
    for (let i = 0; i < MAX_FILAS_HOJA + 5; i++) hoja.addRow([`OE${i}`, "x"])
    const parsed = await parsePlantilla((await workbook.xlsx.writeBuffer()) as never)
    const error = vH2(parsed, contexto()).find((e) => e.regla === "V-H2" && e.hoja === HOJAS.objetivos)
    expect(error?.valor).toBe("5")
  })

  it("is wired into validarPlantilla", async () => {
    const workbook = new ExcelJS.Workbook()
    const hoja = workbook.addWorksheet(HOJAS.objetivos)
    hoja.addRow(["Código", "Descripción"])
    for (let i = 0; i < MAX_FILAS_HOJA + 1; i++) hoja.addRow([`OE${i}`, "x"])
    const parsed = await parsePlantilla((await workbook.xlsx.writeBuffer()) as never)
    expect(validarPlantilla(parsed, contexto()).errores.some((e) => e.regla === "V-H2")).toBe(true)
  })

  it("reports #REF! in a text input cell as valor no válido", async () => {
    const parsed = await parsedValido()
    parsed.entregables[0].celdas["Descripción"].valor = "#REF!"
    const error = vH2(parsed, contexto()).find(
      (e) => e.regla === "V-H2" && e.hoja === HOJAS.entregables && e.fila === parsed.entregables[0].fila,
    )
    expect(error?.valor).toBe("#REF!")
    expect(error?.mensaje).toMatch(/valor no válido/)
  })

  it("reports #DIV/0! in a numeric cell that would otherwise parse as 0", async () => {
    const parsed = await parsedValido()
    parsed.entregables[0].celdas["Cantidad"].valor = "#DIV/0!"
    expect(vH2(parsed, contexto()).some((e) => e.regla === "V-H2" && e.valor === "#DIV/0!")).toBe(true)
  })
})

describe("F3 — V-01 gates the project sheet", () => {
  it("treats a missing required label row as structural and suppresses V-03", async () => {
    const parsed = await parsedValido()
    parsed.proyecto.valorTotal.fila = 0
    parsed.proyecto.valorTotal.valor = null
    expect(
      v01(parsed, contexto()).some((e) => e.regla === "V-01" && e.hoja === HOJAS.proyecto && /Valor total/.test(e.mensaje)),
    ).toBe(true)
    expect(v03(parsed, contexto())).toEqual([])
    expect(validarPlantilla(parsed, contexto()).errores.some((e) => e.regla === "V-03")).toBe(false)
  })
})

describe("F6 — column ordering past Z", () => {
  it("orders Z before AA by Excel column index", async () => {
    const parsed = await parsedValido()
    const filaPres = parsed.presupuesto[0]
    filaPres.celdas.AA = { hoja: HOJAS.presupuesto, fila: filaPres.fila, columna: "AA", valor: "#REF!" }
    filaPres.celdas.Z = { hoja: HOJAS.presupuesto, fila: filaPres.fila, columna: "Z", valor: "#REF!" }
    const enFila = validarPlantilla(parsed, contexto()).errores.filter((e) => e.fila === filaPres.fila)
    expect(enFila.map((e) => e.columna)).toEqual(["Z", "AA"])
  })
})

describe("validarPlantilla", () => {
  it("accepts the generated F-X1 with no findings", async () => {
    const resultado = validarPlantilla(await parsedValido(), contexto())
    expect(resultado.errores).toEqual([])
    expect(resultado.advertencias).toEqual([])
    expect(resultado.truncado).toBe(false)
  })

  it("returns all errors sorted by sheet and row", async () => {
    const parsed = await parsedValido()
    parsed.actividades[3].celdas["Semana fin"].valor = 19
    parsed.presupuesto[3].celdas["Valor"].valor = -1

    const { errores } = validarPlantilla(parsed, contexto())
    expect(errores.some((e) => e.regla === "V-07")).toBe(true)
    expect(errores.some((e) => e.regla === "V-11")).toBe(true)

    const hojas: string[] = Object.values(HOJAS)
    const indices = errores.map((e) => hojas.indexOf(e.hoja))
    expect(indices).toEqual([...indices].sort((a, b) => a - b))
    for (let i = 1; i < errores.length; i++) {
      if (errores[i].hoja === errores[i - 1].hoja && errores[i].fila !== null && errores[i - 1].fila !== null) {
        expect((errores[i].fila ?? 0)).toBeGreaterThanOrEqual(errores[i - 1].fila ?? 0)
      }
    }
  })

  it("keeps W-01 out of errores and counts it in advertencias", async () => {
    const parsed = await parsedValido()
    parsed.actividades[0].celdas["Responsable (correo)"].valor = "nadie@muttu.co"
    const resultado = validarPlantilla(parsed, contexto())
    expect(resultado.errores.some((e) => e.regla === "W-01")).toBe(false)
    expect(resultado.advertencias.some((e) => e.regla === "W-01")).toBe(true)
  })

  it("lets a budget that differs from the total through with only the W-02 warning", async () => {
    const resultado = validarPlantilla(await parsePlantilla(bufferV12), contexto())
    expect(resultado.errores).toEqual([])
    expect(resultado.advertencias.map((e) => e.regla)).toEqual(["W-02"])
    expect(resultado.resumen).toEqual({ "W-02": 1 })
  })

  it("caps the report at 500 errors and sets truncado", async () => {
    const parsed = await parsedValido()
    parsed.entregables = Array.from({ length: 501 }, (_, i) =>
      fila(HOJAS.entregables, i + 2, {
        Código: `E${i + 1}`,
        "Código actividad": "NOPE",
        Descripción: "x",
        Cantidad: 1,
        Unidad: "Informe",
      }),
    )
    const resultado = validarPlantilla(parsed, contexto())
    expect(resultado.errores).toHaveLength(500)
    expect(resultado.truncado).toBe(true)
    expect(resultado.resumen["V-06"]).toBe(501)
  })

  it("counts every finding in resumen before the cap and flips truncado at 501", async () => {
    const conMalos = async (n: number): Promise<ParsedTemplate> => {
      const parsed = await parsedValido()
      parsed.entregables = Array.from({ length: n }, (_, i) =>
        fila(HOJAS.entregables, i + 2, {
          Código: `E${i + 1}`,
          "Código actividad": "NOPE",
          Descripción: "x",
          Cantidad: 1,
          Unidad: "Informe",
        }),
      )
      return parsed
    }

    // 496 bad rows + the 4 V-08 (activities left without deliverables) = 500.
    const limite = validarPlantilla(await conMalos(496), contexto())
    expect(limite.truncado).toBe(false)
    expect(limite.errores).toHaveLength(500)
    expect(limite.resumen["V-06"]).toBe(496)
    expect(limite.resumen["V-08"]).toBe(4)

    // One more row crosses the cap: resumen still counts all 497 V-06.
    const truncado = validarPlantilla(await conMalos(497), contexto())
    expect(truncado.truncado).toBe(true)
    expect(truncado.errores).toHaveLength(500)
    expect(truncado.resumen["V-06"]).toBe(497)
    expect(truncado.resumen["V-08"]).toBe(4)
  })

  it("orders findings by sheet, then row, then column index", async () => {
    const parsed = await parsedValido()
    parsed.objetivos[0].celdas["Descripción"].valor = ""
    parsed.actividades[3].celdas["Semana fin"].valor = 19
    parsed.presupuesto[3].celdas["Valor"].valor = -1
    parsed.presupuesto[3].celdas["Código de actividad"].valor = "9.9"

    const { errores } = validarPlantilla(parsed, contexto())
    expect(errores.map((e) => `${e.hoja}|${e.fila}|${e.columna}`)).toEqual([
      `${HOJAS.objetivos}|2|B`,
      `${HOJAS.actividades}|${parsed.actividades[3].fila}|E`,
      `${HOJAS.presupuesto}|5|A`,
      `${HOJAS.presupuesto}|5|C`,
    ])
  })
})

// odd/tasks/reimportar-plantilla.md T6: the non-blocking advisories of the #256 reviews (L8, L9).
describe("T6 — re-import advisories of #256", () => {
  /** The live project the F-X1 template merges into: OE1 with activity 1.1 and its deliverable, no lines. */
  function existente(over: Partial<EstructuraExistente> = {}): EstructuraExistente {
    return {
      proyecto: {
        fechaInicio: "2026-10-05",
        fechaFin: "2027-01-29",
        beneficiariosMeta: 500,
        lineas: ["LE03"],
        municipios: ["Montería (Córdoba)"],
      },
      objetivos: [{ codigo: "OE1" }],
      actividades: [{ codigo: "1.1", objetivoCodigo: "OE1", tipo: "NORMAL", semanaInicio: 1, semanaFin: 4 }],
      entregables: [],
      indicadores: [],
      lineas: [],
      ...over,
    }
  }
  const conExistente = (e: EstructuraExistente): ContextoValidacion => ({ ...contexto(), existente: e })
  const sumaImportada = (p: ParsedTemplate, c: ContextoValidacion) => {
    const [aviso] = w02(p, c)
    return /Se importará (.*) como valor total del proyecto\.$/.exec(aviso?.mensaje ?? "")?.[1] ?? null
  }

  describe("advisory 4 (L9): a line on a soft-deleted activity is in the V-12/W-02 sum", () => {
    it("counts the dead line the writer keeps when a live line of the same activity + rubro is the one the Excel updates", async () => {
      const e = existente({
        lineas: [
          { actividadCodigo: "1.2", rubroCodigo: "R08", cents: toCents("1000000"), actividadViva: false },
          { actividadCodigo: "1.2", rubroCodigo: "R08", cents: toCents("40000000"), actividadViva: true },
        ],
      })
      // The Excel's 1.2|R08 replaces the live line; the dead one stays and keeps its $1.000.000 (fusionarLineas).
      expect(sumaImportada(await parsedValido(), conExistente(e))).toBe(formatCOP(toCents("178360000")))
    })

    it("does not count twice a dead line the Excel names when it is the only one (it is re-pointed and replaced)", async () => {
      const e = existente({ lineas: [{ actividadCodigo: "1.2", rubroCodigo: "R08", cents: toCents("1000000"), actividadViva: false }] })
      expect(w02(await parsedValido(), conExistente(e))).toEqual([])
    })
  })

  describe("advisory 5 (L8): a line whose rubro has no code is in the V-12/W-02 sum", () => {
    it("counts it as a kept line (the Excel can never name it, the writer keeps it in valor_total)", async () => {
      const e = existente({ lineas: [{ actividadCodigo: "1.1", rubroCodigo: null, cents: toCents("2000000") }] })
      expect(sumaImportada(await parsedValido(), conExistente(e))).toBe(formatCOP(toCents("179360000")))
    })

    it("keeps an empty budget from passing V-12 when only such a line backs it", async () => {
      const p = await parsedSinPresupuesto()
      const e = existente({ lineas: [{ actividadCodigo: null, rubroCodigo: null, cents: toCents("177360000") }] })
      expect(v12(p, conExistente(e))).toEqual([])
    })
  })

  describe("advisory 6 (L8): a suspended línea or inactive municipio already on the project", () => {
    function contextoSuspendido(e: EstructuraExistente): ContextoValidacion {
      const c = conExistente(e)
      c.lineas = c.lineas.map((l) => (l.codigo === "LE03" ? { ...l, activo: false } : l))
      c.municipios = c.municipios.map((m) => (m.nombre === "Montería" ? { ...m, activo: false } : m))
      return c
    }
    async function proyectoVacio(): Promise<ParsedTemplate> {
      const p = await parsedValido()
      p.proyecto.lineas.valor = null
      p.proyecto.municipios.valor = null
      return p
    }

    it("does not block an empty «2. Proyecto» cell: the project's own links pass V-04 and reach the plan", async () => {
      const e = existente()
      const c = contextoSuspendido(e)
      const p = completarProyecto(await proyectoVacio(), e)
      expect(v04(p, c)).toEqual([])
      const plan = construirPlan(p, c)
      expect(plan.proyecto.lineas).toEqual([{ id: "linea-LE03", principal: true }])
      expect(plan.proyecto.municipioIds).toEqual(["municipio-23001"])
    })

    it("does not block the untouched download either (the cell names the linked línea and municipio)", async () => {
      const e = existente({ proyecto: { ...existente().proyecto, lineas: ["LE03", "LE02"], municipios: ["Montería (Córdoba)", "Cereté (Córdoba)"] } })
      expect(v04(await parsedValido(), contextoSuspendido(e))).toEqual([])
    })

    it("still refuses a suspended línea or inactive municipio the project does not have yet", async () => {
      const e = existente({ proyecto: { ...existente().proyecto, lineas: ["LE02"], municipios: ["Cereté (Córdoba)"] } })
      expect(v04(await parsedValido(), contextoSuspendido(e)).map((x) => x.mensaje)).toEqual([
        "La línea estratégica «LE03 - Productividad» no existe o está suspendida.",
        "El municipio «Montería (Córdoba)» no existe o está suspendido.",
      ])
    })

    it("a first import (no project structure) refuses them as before", async () => {
      const c = contextoSuspendido(existente())
      delete c.existente
      expect(v04(await parsedValido(), c).map((x) => x.regla)).toEqual(["V-04", "V-04"])
    })
  })

  describe("advisory 7 (L8): live codes that differ only by trailing spaces (or case)", () => {
    it("normalizes one live code with a trailing space: it is the Excel's row, not a kept one", async () => {
      const e = existente({
        actividades: [{ codigo: "1.1 ", objetivoCodigo: "OE1", tipo: "NORMAL", semanaInicio: 1, semanaFin: 4 }],
      })
      expect(validarPlantilla(await parsedValido(), conExistente(e)).errores).toEqual([])
    })

    it("refuses two live codes that collide once trimmed, naming the sheet and both spellings", async () => {
      const e = existente({
        actividades: [
          { codigo: "1.1", objetivoCodigo: "OE1", tipo: "NORMAL", semanaInicio: 1, semanaFin: 4 },
          { codigo: "1.1 ", objetivoCodigo: "OE1", tipo: "NORMAL", semanaInicio: 1, semanaFin: 4 },
        ],
        objetivos: [{ codigo: "OE1" }, { codigo: "oe1" }],
      })
      expect(v05(await parsedValido(), conExistente(e))).toEqual([
        {
          regla: "V-05",
          hoja: HOJAS.objetivos,
          fila: null,
          columna: null,
          valor: "OE1",
          mensaje:
            "El proyecto tiene 2 objetivos con el código «OE1» escrito de formas que solo difieren en espacios o mayúsculas («OE1», «oe1»): deja uno solo en el proyecto antes de subir la plantilla.",
        },
        {
          regla: "V-05",
          hoja: HOJAS.actividades,
          fila: null,
          columna: null,
          valor: "1.1",
          mensaje:
            "El proyecto tiene 2 actividades con el código «1.1» escrito de formas que solo difieren en espacios o mayúsculas («1.1», «1.1 »): deja uno solo en el proyecto antes de subir la plantilla.",
        },
      ])
    })
  })
})
