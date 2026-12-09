import { describe, expect, it } from "vitest"

import { toCents } from "./money"
import { planDeCambios, type CambioPlan } from "./plantilla-cambios"
import { operacionesDePlan, validarPlanPlantilla, type HistorialPlantilla } from "./plantilla-plan"
import { MENSAJE_RANGO_FECHAS } from "./rango-fechas"
import { buildSnapshot, type EstructuraV2, type LiveProyecto, type SnapshotV2 } from "./versiones"

type Vivo = LiveProyecto & EstructuraV2

/**
 * A project in execution: 2027-01-04..2027-03-26 (12 weeks), two objectives, three activities, one budget line per
 * funded activity (keyed `ACT|RUBRO`) and its monthly programming.
 */
const vivo = (): Vivo => ({
  proyecto: { valor_total: "1000", fecha_inicio: "2027-01-04", fecha_fin: "2027-03-26", beneficiarios_meta: 50 },
  objetivos: [
    { codigo: "OE1", descripcion: "Fortalecer" },
    { codigo: "OE2", descripcion: "Comercializar" },
  ],
  actividades: [
    { codigo: "1.1", objetivo_codigo: "OE1", nombre: "Diagnóstico", semana_inicio: 1, semana_fin: 4, peso: "4" },
    { codigo: "1.2", objetivo_codigo: "OE1", nombre: "Formación", semana_inicio: 5, semana_fin: 8, peso: "4" },
    { codigo: "2.1", objetivo_codigo: "OE2", nombre: "Feria", semana_inicio: 1, semana_fin: 2, peso: "2" },
  ],
  entregables: [
    { codigo: "1.1-E1", actividad_codigo: "1.1", descripcion: "Informe", cantidad_meta: "1", unidad: "Informe" },
    { codigo: "1.2-E1", actividad_codigo: "1.2", descripcion: "Certificados", cantidad_meta: "10", unidad: "Certificado" },
  ],
  indicadores: [
    { codigo: "IND-01", objetivo_codigo: "OE1", nombre: "Unidades", meta: "30", unidad: "Unidades", linea_base: "0" },
    { codigo: "IND-02", objetivo_codigo: "OE2", nombre: "Ventas", meta: "5", unidad: "Ventas", linea_base: null },
  ],
  presupuesto: [
    { rubro_codigo: "R01", codigo_linea: "1.1|R01", rubro_nombre: "Personal", asignado: "600" },
    { rubro_codigo: "R02", codigo_linea: "1.2|R02", rubro_nombre: "Transporte", asignado: "400" },
  ],
  programacion: [
    { rubro_codigo: "R01", codigo_linea: "1.1|R01", periodo: "2027-01", valor: "300" },
    { rubro_codigo: "R01", codigo_linea: "1.1|R01", periodo: "2027-02", valor: "300" },
    { rubro_codigo: "R02", codigo_linea: "1.2|R02", periodo: "2027-02", valor: "200" },
    { rubro_codigo: "R02", codigo_linea: "1.2|R02", periodo: "2027-03", valor: "200" },
  ],
  lineas: [{ codigo: "LE01", principal: true }],
  municipios: [{ nombre: "Manizales", departamento: "Caldas" }],
})

const antes = (): SnapshotV2 => buildSnapshot(vivo())

/** The plan a template that leaves the project as `cambiar` does would produce. */
const planDe = (cambiar: (p: Vivo) => void): CambioPlan[] => {
  const despues = vivo()
  cambiar(despues)
  return planDeCambios(antes(), buildSnapshot(despues))
}

const SIN_HISTORIAL: HistorialPlantilla = { ejecutado: new Map(), actividades: [], lineas: [], entregables: [], indicadores: [] }

const valida = (
  plan: readonly CambioPlan[],
  opts: { historial?: Partial<HistorialPlantilla>; periodoActual?: string; bloquea?: boolean } = {},
) =>
  validarPlanPlantilla({
    antes: antes(),
    plan,
    historial: { ...SIN_HISTORIAL, ...opts.historial },
    periodoActual: opts.periodoActual ?? "2027-02",
    params: { bloqueaPeriodosPasados: opts.bloquea ?? true },
  })

const sinFila = <T>(filas: T[], quitar: (fila: T) => boolean): T[] => filas.filter((fila) => !quitar(fila))
const conActividad = (p: Vivo, codigo: string, cambio: Partial<Vivo["actividades"][number]>) => {
  p.actividades = p.actividades.map((a) => (a.codigo === codigo ? { ...a, ...cambio } : a))
}
const celda = (p: Vivo, linea: string, periodo: string, valor: string) => {
  p.programacion = p.programacion.map((c) => (c.codigo_linea === linea && c.periodo === periodo ? { ...c, valor } : c))
}

/** Removes objective OE2 with everything that hangs from it (activity 2.1, indicator IND-02). */
const sinOE2 = (p: Vivo) => {
  p.objetivos = sinFila(p.objetivos, (o) => o.codigo === "OE2")
  p.actividades = sinFila(p.actividades, (a) => a.codigo === "2.1")
  p.indicadores = sinFila(p.indicadores, (i) => i.codigo === "IND-02")
}

describe("validarPlanPlantilla — planes limpios", () => {
  it("a plan that only changes values passes", () => {
    const plan = planDe((p) => {
      conActividad(p, "1.2", { nombre: "Formación técnica" })
      p.entregables = p.entregables.map((e) => (e.codigo === "1.2-E1" ? { ...e, cantidad_meta: "12" } : e))
      p.indicadores = p.indicadores.map((i) => (i.codigo === "IND-01" ? { ...i, meta: "40" } : i))
      celda(p, "1.2|R02", "2027-02", "250")
      celda(p, "1.2|R02", "2027-03", "150")
    })
    expect(plan.length).toBe(5)
    expect(valida(plan)).toEqual([])
  })

  it("a plan that removes rows without history passes", () => {
    const plan = planDe((p) => {
      p.entregables = sinFila(p.entregables, (e) => e.codigo === "1.1-E1")
      sinOE2(p)
    })
    expect(plan.map((c) => `${c.accion} ${c.elemento} ${c.clave}`)).toEqual([
      "quitar objetivo OE2",
      "quitar actividad 2.1",
      "quitar entregable 1.1-E1",
      "quitar indicador IND-02",
    ])
    expect(valida(plan)).toEqual([])
  })

  it("an empty plan is refused like an empty request", () => {
    expect(valida([])).toEqual([{ codigo: "DETALLE_VACIO", mensaje: "La solicitud debe incluir al menos un cambio." }])
  })
})

describe("validarPlanPlantilla — quitar lo que ya tiene historia (QUITAR_CON_HISTORIAL)", () => {
  it("refuses removing an activity with progress or expenses, naming it", () => {
    const plan = planDe((p) => (p.actividades = sinFila(p.actividades, (a) => a.codigo === "2.1")))
    expect(valida(plan)).toEqual([])
    expect(valida(plan, { historial: { actividades: ["2.1"] } })).toEqual([
      { codigo: "QUITAR_CON_HISTORIAL", clave: "2.1", mensaje: "No se puede quitar la actividad «2.1»: ya tiene avance o gastos registrados." },
    ])
  })

  it("refuses removing a budget line with expenses, naming it", () => {
    const plan = planDe((p) => {
      p.presupuesto = sinFila(p.presupuesto, (r) => r.codigo_linea === "1.2|R02")
      p.programacion = sinFila(p.programacion, (c) => c.codigo_linea === "1.2|R02")
      p.proyecto.valor_total = "600"
    })
    expect(valida(plan)).toEqual([])
    expect(valida(plan, { historial: { lineas: ["1.2|R02"] } })).toEqual([
      {
        codigo: "QUITAR_CON_HISTORIAL",
        clave: "1.2|R02",
        mensaje: "No se puede quitar la línea «1.2|R02» del presupuesto: ya tiene gastos registrados.",
      },
    ])
  })

  it("refuses removing a deliverable with reported quantities, naming it", () => {
    const plan = planDe((p) => (p.entregables = sinFila(p.entregables, (e) => e.codigo === "1.1-E1")))
    expect(valida(plan)).toEqual([])
    expect(valida(plan, { historial: { entregables: ["1.1-E1"] } })).toEqual([
      { codigo: "QUITAR_CON_HISTORIAL", clave: "1.1-E1", mensaje: "No se puede quitar el entregable «1.1-E1»: ya tiene cantidades reportadas." },
    ])
  })

  it("refuses removing an indicator with measurements, naming it", () => {
    const plan = planDe((p) => (p.indicadores = sinFila(p.indicadores, (i) => i.codigo === "IND-02")))
    expect(valida(plan)).toEqual([])
    expect(valida(plan, { historial: { indicadores: ["IND-02"] } })).toEqual([
      { codigo: "QUITAR_CON_HISTORIAL", clave: "IND-02", mensaje: "No se puede quitar el indicador «IND-02»: ya tiene mediciones registradas." },
    ])
  })

  it("history of rows the plan keeps never blocks it", () => {
    const plan = planDe((p) => conActividad(p, "1.2", { nombre: "Formación técnica" }))
    expect(valida(plan, { historial: { actividades: ["1.2"], lineas: ["1.2|R02"], entregables: ["1.2-E1"], indicadores: ["IND-01"] } })).toEqual([])
  })
})

describe("validarPlanPlantilla — quitar un padre con hijos (QUITAR_CON_DEPENDIENTES)", () => {
  it("refuses removing an objective that still has activities or indicators", () => {
    const plan = planDe((p) => (p.objetivos = sinFila(p.objetivos, (o) => o.codigo === "OE2")))
    expect(valida(plan)).toEqual([
      {
        codigo: "QUITAR_CON_DEPENDIENTES",
        clave: "OE2",
        mensaje: "No se puede quitar el objetivo «OE2»: todavía tiene actividades o indicadores (2.1, IND-02).",
      },
    ])
    expect(valida(planDe(sinOE2))).toEqual([])
  })

  it("refuses removing an activity that still has deliverables or budget lines", () => {
    const plan = planDe((p) => (p.actividades = sinFila(p.actividades, (a) => a.codigo === "1.2")))
    expect(valida(plan)).toEqual([
      {
        codigo: "QUITAR_CON_DEPENDIENTES",
        clave: "1.2",
        mensaje: "No se puede quitar la actividad «1.2»: todavía tiene entregables o líneas de presupuesto (1.2-E1, 1.2|R02).",
      },
    ])
  })
})

describe("validarPlanPlantilla — RF-28 sobre el resultado", () => {
  it("PERIODO_PASADO: an elapsed month stays frozen when the parameter says so; the current one is editable", () => {
    const pasado = planDe((p) => {
      celda(p, "1.1|R01", "2027-01", "200")
      celda(p, "1.1|R01", "2027-02", "400")
    })
    expect(valida(pasado)).toEqual([
      { codigo: "PERIODO_PASADO", clave: "1.1|R01|2027-01", mensaje: "El periodo 2027-01 ya transcurrió: no se puede reprogramar." },
    ])
    expect(valida(pasado, { bloquea: false })).toEqual([])
    expect(valida(pasado, { periodoActual: "2027-01" })).toEqual([])
  })

  it("A_MENOR_QUE_EJECUTADO: a line never drops below what it already spent", () => {
    const plan = planDe((p) => {
      p.presupuesto = p.presupuesto.map((r) => (r.codigo_linea === "1.1|R01" ? { ...r, asignado: "500" } : r))
      celda(p, "1.1|R01", "2027-02", "200")
      p.proyecto.valor_total = "900"
    })
    expect(valida(plan, { historial: { ejecutado: new Map([["1.1|R01", toCents("500")]]) } })).toEqual([])
    expect(valida(plan, { historial: { ejecutado: new Map([["1.1|R01", toCents("550")]]) } })).toEqual([
      {
        codigo: "A_MENOR_QUE_EJECUTADO",
        clave: "1.1|R01",
        mensaje: "El valor asignado de «1.1|R01» no puede quedar por debajo de lo ya ejecutado ($ 550).",
      },
    ])
  })

  it("SEMANAS_INVALIDAS: every activity stays inside the project duration", () => {
    const plan = planDe((p) => conActividad(p, "1.2", { semana_fin: 13, peso: "9" }))
    expect(valida(plan)).toEqual([
      {
        codigo: "SEMANAS_INVALIDAS",
        clave: "1.2",
        mensaje: "Actividad 1.2: La semana final no puede superar la duración del proyecto (12 semanas).",
      },
    ])
    expect(valida(planDe((p) => conActividad(p, "1.2", { semana_fin: 12, peso: "8" })))).toEqual([])
  })

  it("FECHAS_INVALIDAS: the dates stay valid with the start before the end", () => {
    const plan = planDe((p) => (p.proyecto.fecha_fin = "2026-12-31"))
    expect(valida(plan)).toEqual([{ codigo: "FECHAS_INVALIDAS", clave: "proyecto", mensaje: MENSAJE_RANGO_FECHAS }])
  })

  it("PERIODO_FUERA_DE_RANGO: no programming outside the (new) project period", () => {
    const plan = planDe((p) => (p.proyecto.fecha_fin = "2027-02-26"))
    expect(valida(plan)).toEqual([
      { codigo: "PERIODO_FUERA_DE_RANGO", clave: "1.2|R02", mensaje: "El periodo 2027-03 está fuera del rango del proyecto." },
    ])
  })

  it("PROGRAMACION_DESCUADRADA: each line's programming adds up to its assigned amount", () => {
    const plan = planDe((p) => celda(p, "1.2|R02", "2027-03", "100"))
    expect(valida(plan)).toEqual([
      {
        codigo: "PROGRAMACION_DESCUADRADA",
        clave: "1.2|R02",
        mensaje: "La programación del rubro Transporte en la actividad 1.2 no coincide con lo asignado; control -$ 100.",
      },
    ])
  })

  it("TOTAL_DESCUADRADO: the project total equals the sum of its lines (the traslado rule, over a whole structure)", () => {
    const plan = planDe((p) => (p.proyecto.valor_total = "1100"))
    expect(valida(plan)).toEqual([
      {
        codigo: "TOTAL_DESCUADRADO",
        clave: "proyecto",
        mensaje: "La suma del presupuesto ($ 1.000) no es igual al valor total del proyecto ($ 1.100); diferencia -$ 100.",
      },
    ])
    // A new total is fine when the lines move with it.
    const adicion = planDe((p) => {
      p.proyecto.valor_total = "1100"
      p.presupuesto = p.presupuesto.map((r) => (r.codigo_linea === "1.2|R02" ? { ...r, asignado: "500" } : r))
      celda(p, "1.2|R02", "2027-03", "300")
    })
    expect(valida(adicion)).toEqual([])
  })
})

describe("validarPlanPlantilla — el plan frente al proyecto vivo", () => {
  it("CODIGO_EN_USO: a created code may not collide, ignoring case, with a row the project keeps", () => {
    const plan = planDe((p) => p.objetivos.push({ codigo: "oe1", descripcion: "Otro" }))
    expect(valida(plan)).toEqual([
      {
        codigo: "CODIGO_EN_USO",
        clave: "oe1",
        mensaje: "El objetivo «oe1» usa el código de «OE1», que sigue en el proyecto (los códigos no distinguen mayúsculas).",
      },
    ])
    // Reusing the code of a row the same plan removes is allowed: the removal frees it first.
    const reuso = planDe((p) => {
      sinOE2(p)
      p.objetivos.push({ codigo: "oe2", descripcion: "Comercializar de nuevo" })
    })
    expect(valida(reuso)).toEqual([])
  })

  it("CODIGO_EN_USO: creating a key the project already has", () => {
    const crear: CambioPlan = {
      elemento: "entregable",
      clave: "1.1-E1",
      accion: "crear",
      antes: null,
      despues: { codigo: "1.1-E1", actividad_codigo: "1.1", descripcion: "Informe", cantidad_meta: "1", unidad: "Informe" },
    }
    expect(valida([crear])).toEqual([
      {
        codigo: "CODIGO_EN_USO",
        clave: "1.1-E1",
        mensaje: "El entregable «1.1-E1» usa el código de «1.1-E1», que sigue en el proyecto (los códigos no distinguen mayúsculas).",
      },
    ])
  })

  it("ELEMENTO_INEXISTENTE: updating or removing a key the project no longer has", () => {
    const quitar: CambioPlan = { elemento: "entregable", clave: "9.9-E1", accion: "quitar", antes: { codigo: "9.9-E1" }, despues: null }
    expect(valida([quitar])).toEqual([{ codigo: "ELEMENTO_INEXISTENTE", clave: "9.9-E1", mensaje: "El elemento «9.9-E1» no existe." }])
  })

  it("ANTES_DESACTUALIZADO: the values the plan was built from must still be the project's", () => {
    const plan = planDe((p) => conActividad(p, "1.2", { nombre: "Formación técnica" }))
    const viejo = plan.map((c) => ({ ...c, antes: { nombre: "Otra cosa" } }))
    expect(valida(viejo)).toEqual([
      {
        codigo: "ANTES_DESACTUALIZADO",
        clave: "1.2",
        mensaje: "El valor actual de «1.2» cambió desde que se subió la plantilla; vuelve a subirla.",
      },
    ])
  })

  it("VALOR_INVALIDO: a value that does not read back to its field", () => {
    const plan = planDe((p) => conActividad(p, "1.2", { nombre: "Formación técnica" }))
    const roto = plan.map((c) => ({ ...c, antes: { semana_fin: "8" }, despues: { semana_fin: "ocho" } }))
    expect(valida(roto)).toEqual([
      {
        codigo: "VALOR_INVALIDO",
        clave: "1.2",
        mensaje: "El campo «semana_fin» de actividad «1.2» no es un número entero: «ocho».",
      },
    ])
  })
})

/** Objective OE3 with its activity, deliverable, indicator and funded line; OE2 and 1.1-E1 removed; two updates. */
const planMixto = (): CambioPlan[] =>
  planDe((p) => {
    sinOE2(p)
    p.entregables = sinFila(p.entregables, (e) => e.codigo === "1.1-E1")
    p.objetivos.push({ codigo: "OE3", descripcion: "Exportar" })
    p.actividades.push({ codigo: "3.1", objetivo_codigo: "OE3", nombre: "Rueda de negocios", semana_inicio: 9, semana_fin: 10, peso: "2" })
    p.entregables.push({ codigo: "3.1-E1", actividad_codigo: "3.1", descripcion: "Acta", cantidad_meta: "1", unidad: "Acta" })
    p.indicadores.push({ codigo: "IND-03", objetivo_codigo: "OE3", nombre: "Contactos", meta: "8", unidad: "Contactos", linea_base: null })
    p.presupuesto.push({ rubro_codigo: "R03", codigo_linea: "3.1|R03", rubro_nombre: "Materiales", asignado: "100" })
    p.programacion.push({ rubro_codigo: "R03", codigo_linea: "3.1|R03", periodo: "2027-03", valor: "100" })
    p.lineas.push({ codigo: "LE02", principal: false })
    p.proyecto.valor_total = "1100"
    conActividad(p, "1.2", { nombre: "Formación técnica" })
  })

describe("operacionesDePlan", () => {
  it("the mixed plan is valid and yields the exact ordered operations", () => {
    expect(valida(planMixto())).toEqual([])
    expect(operacionesDePlan(planMixto())).toEqual([
      { accion: "quitar", elemento: "entregable", clave: "1.1-E1", baja: "borrado_logico", antes: { codigo: "1.1-E1", actividad_codigo: "1.1", descripcion: "Informe", cantidad_meta: "1", unidad: "Informe" } },
      { accion: "quitar", elemento: "indicador", clave: "IND-02", baja: "borrado_logico", antes: { codigo: "IND-02", objetivo_codigo: "OE2", nombre: "Ventas", meta: "5", unidad: "Ventas", linea_base: null } },
      { accion: "quitar", elemento: "actividad", clave: "2.1", baja: "borrado_logico", antes: { codigo: "2.1", objetivo_codigo: "OE2", nombre: "Feria", semana_inicio: "1", semana_fin: "2", peso: "2" } },
      { accion: "quitar", elemento: "objetivo", clave: "OE2", baja: "borrado_logico", antes: { codigo: "OE2", descripcion: "Comercializar" } },
      { accion: "crear", elemento: "objetivo", clave: "OE3", valores: { codigo: "OE3", descripcion: "Exportar" } },
      { accion: "crear", elemento: "actividad", clave: "3.1", valores: { codigo: "3.1", objetivo_codigo: "OE3", nombre: "Rueda de negocios", semana_inicio: "9", semana_fin: "10", peso: "2" } },
      { accion: "crear", elemento: "entregable", clave: "3.1-E1", valores: { codigo: "3.1-E1", actividad_codigo: "3.1", descripcion: "Acta", cantidad_meta: "1", unidad: "Acta" } },
      { accion: "crear", elemento: "indicador", clave: "IND-03", valores: { codigo: "IND-03", objetivo_codigo: "OE3", nombre: "Contactos", meta: "8", unidad: "Contactos", linea_base: null } },
      { accion: "crear", elemento: "presupuesto", clave: "3.1|R03", valores: { rubro_codigo: "R03", codigo_linea: "3.1|R03", rubro_nombre: "Materiales", asignado: "100.00" } },
      { accion: "crear", elemento: "programacion", clave: "3.1|R03|2027-03", valores: { rubro_codigo: "R03", codigo_linea: "3.1|R03", periodo: "2027-03", valor: "100.00" } },
      { accion: "crear", elemento: "linea", clave: "LE02", valores: { codigo: "LE02", principal: "false" } },
      { accion: "actualizar", elemento: "proyecto", clave: "proyecto", antes: { valor_total: "1000.00" }, valores: { valor_total: "1100.00" } },
      { accion: "actualizar", elemento: "actividad", clave: "1.2", antes: { nombre: "Formación" }, valores: { nombre: "Formación técnica" } },
    ])
  })

  it("creates parents before children and removes children before parents, whatever the input order", () => {
    const ops = operacionesDePlan([...planMixto()].reverse())
    const indice = (accion: string, elemento: string) => ops.findIndex((o) => o.accion === accion && o.elemento === elemento)
    for (const [padre, hijo] of [
      ["objetivo", "actividad"],
      ["objetivo", "indicador"],
      ["actividad", "entregable"],
      ["actividad", "presupuesto"],
      ["presupuesto", "programacion"],
    ]) {
      expect(indice("crear", padre)).toBeLessThan(indice("crear", hijo))
    }
    expect(indice("quitar", "entregable")).toBeLessThan(indice("quitar", "actividad"))
    expect(indice("quitar", "indicador")).toBeLessThan(indice("quitar", "objetivo"))
    expect(indice("quitar", "actividad")).toBeLessThan(indice("quitar", "objetivo"))
    // Deterministic: the same operations whatever order the plan arrives in.
    expect(ops).toEqual(operacionesDePlan(planMixto()))
  })

  it("a removed budget line goes to $0 and its cells are deleted, children first; links are unlinked", () => {
    const ops = operacionesDePlan(
      planDe((p) => {
        p.presupuesto = sinFila(p.presupuesto, (r) => r.codigo_linea === "1.2|R02")
        p.programacion = sinFila(p.programacion, (c) => c.codigo_linea === "1.2|R02")
        p.municipios = []
        p.proyecto.valor_total = "600"
      }),
    )
    expect(ops.map((o) => (o.accion === "quitar" ? `${o.elemento} ${o.clave} ${o.baja}` : `${o.accion} ${o.elemento}`))).toEqual([
      "programacion 1.2|R02|2027-02 borrado",
      "programacion 1.2|R02|2027-03 borrado",
      "presupuesto 1.2|R02 monto_cero",
      "municipio Manizales (Caldas) desvincular",
      "actualizar proyecto",
    ])
  })
})
