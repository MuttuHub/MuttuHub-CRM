import { describe, expect, it } from "vitest"
import { aplicarPlan, planDeCambios, resumenPlan } from "./plantilla-cambios"
import { armarSolicitudPlantilla, contextoDePropuesta, lineasInexpresables, snapshotDePlantilla } from "./plantilla-solicitud"
import { buildSnapshot, type LiveProyecto, type SnapshotV2 } from "./versiones"
import type { PlanImportacion } from "./plantilla/mapear"
import type { ContextoValidacion } from "./plantilla/validate"

/** An executing project: 8 weeks (2026-10-05 .. 2026-11-27), one activity with one funded line. */
const live = (): LiveProyecto => ({
  proyecto: { valor_total: "1000.00", fecha_inicio: "2026-10-05", fecha_fin: "2026-11-27", beneficiarios_meta: 50 },
  presupuesto: [{ rubro_codigo: "R12", codigo_linea: "1.1|R12", rubro_nombre: "Transporte", asignado: "1000.00" }],
  programacion: [
    { rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-10", valor: "600.00" },
    { rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-11", valor: "400.00" },
  ],
  actividades: [{ codigo: "1.1", objetivo_codigo: "OE1", nombre: "Diagnóstico", semana_inicio: 1, semana_fin: 2, peso: "2" }],
  entregables: [{ codigo: "1.1-E1", actividad_codigo: "1.1", descripcion: "Informe", cantidad_meta: "1.00", unidad: "Informe" }],
  indicadores: [{ codigo: "IND-01", objetivo_codigo: "OE1", nombre: "Unidades", meta: "10.00", unidad: "Unidades", linea_base: null }],
  objetivos: [{ codigo: "OE1", descripcion: "Fortalecer" }],
  lineas: [{ codigo: "LE03", principal: true }],
  municipios: [{ nombre: "Montería", departamento: "Córdoba" }],
})

const contexto = (): ContextoValidacion => ({
  proyecto: { codigo: "PRY-1", estado: "EN_EJECUCION" },
  rubros: [
    { codigo: "R12", activo: true, nombre: "Transporte" },
    { codigo: "R01", activo: true, nombre: "Personal" },
  ],
  lineas: [
    { id: "linea-LE03", codigo: "LE03", nombre: "Productividad", activo: true },
    { id: "linea-LE02", codigo: "LE02", nombre: "Emprendimiento", activo: true },
  ],
  municipios: [
    { id: "mun-monteria", nombre: "Montería", departamento: "Córdoba", codigoDane: "23001", activo: true },
    { id: "mun-cerete", nombre: "Cereté", departamento: "Córdoba", codigoDane: "23162", activo: true },
  ],
  usuarios: [],
})

/** The template that leaves the project exactly as it is. */
const planIgual = (): PlanImportacion => ({
  proyecto: {
    fechaInicio: "2026-10-05",
    fechaFin: "2026-11-27",
    valorTotalCents: BigInt(100_000),
    beneficiariosMeta: 50,
    lineas: [{ id: "linea-LE03", principal: true }],
    municipioIds: ["mun-monteria"],
  },
  objetivos: [{ codigo: "OE1", descripcion: "Fortalecer", orden: 1 }],
  actividades: [
    { codigo: "1.1", objetivoCodigo: "OE1", nombre: "Diagnóstico", semanaInicio: 1, semanaFin: 2, responsableId: null, tipo: "NORMAL" },
  ],
  entregables: [{ codigo: "1.1-E1", actividadCodigo: "1.1", descripcion: "Informe", cantidadMeta: "1.00", unidad: "Informe", tipoMedio: "" }],
  indicadores: [{ codigo: "IND-01", objetivoCodigo: "OE1", nombre: "Unidades", meta: "10.00", unidad: "Unidades", lineaBase: null }],
  presupuesto: [{ actividadCodigo: "1.1", rubroCodigo: "R12", cents: BigInt(100_000) }],
})

const v2 = (l: LiveProyecto): SnapshotV2 => {
  const s = buildSnapshot(l)
  if (s.schema !== 2) throw new Error("fixture without structure")
  return s
}

describe("snapshotDePlantilla", () => {
  it("a template that repeats the project yields the project's own snapshot (kept cells included)", () => {
    expect(snapshotDePlantilla(live(), planIgual(), contexto())).toEqual(v2(live()))
  })

  it("adds what the template adds: a new activity, its line with the proposed programming, a line and a municipality", () => {
    const plan = planIgual()
    plan.actividades.push({ codigo: "1.2", objetivoCodigo: "OE1", nombre: "Feria", semanaInicio: 5, semanaFin: 6, responsableId: null, tipo: "NORMAL" })
    plan.presupuesto.push({ actividadCodigo: "1.2", rubroCodigo: "R01", cents: BigInt(50_000) })
    plan.proyecto.valorTotalCents = BigInt(150_000)
    plan.proyecto.lineas = [{ id: "linea-LE03", principal: true }, { id: "linea-LE02", principal: false }]
    plan.proyecto.municipioIds = ["mun-monteria", "mun-cerete"]

    const despues = snapshotDePlantilla(live(), plan, contexto())

    expect(despues.proyecto.valor_total).toBe("1500.00")
    expect(despues.actividades).toContainEqual({ codigo: "1.2", objetivo_codigo: "OE1", nombre: "Feria", semana_inicio: 5, semana_fin: 6, peso: "2" })
    expect(despues.presupuesto).toEqual([
      { rubro_codigo: "R12", codigo_linea: "1.1|R12", rubro_nombre: "Transporte", asignado: "1000.00" },
      { rubro_codigo: "R01", codigo_linea: "1.2|R01", rubro_nombre: "Personal", asignado: "500.00" },
    ])
    // Weeks 5-6 run 2026-11-02 .. 2026-11-15: the whole line falls in November.
    expect(despues.programacion).toEqual([
      { rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-10", valor: "600.00" },
      { rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-11", valor: "400.00" },
      { rubro_codigo: "R01", codigo_linea: "1.2|R01", periodo: "2026-11", valor: "500.00" },
    ])
    expect(despues.lineas).toEqual([
      { codigo: "LE02", principal: false },
      { codigo: "LE03", principal: true },
    ])
    expect(despues.municipios).toEqual([
      { nombre: "Cereté", departamento: "Córdoba" },
      { nombre: "Montería", departamento: "Córdoba" },
    ])
  })

  it("removes what the template no longer names (S1: the template adds and removes)", () => {
    const plan = planIgual()
    plan.entregables = []
    plan.indicadores = []
    plan.proyecto.municipioIds = []
    const despues = snapshotDePlantilla(live(), plan, contexto())
    expect(despues.entregables).toEqual([])
    expect(despues.indicadores).toEqual([])
    expect(despues.municipios).toEqual([])
  })

  it("a line whose value changes gets the proposal instead of its old cells", () => {
    const plan = planIgual()
    plan.presupuesto = [{ actividadCodigo: "1.1", rubroCodigo: "R12", cents: BigInt(120_000) }]
    const despues = snapshotDePlantilla(live(), plan, contexto())
    // Weeks 1-2 run 2026-10-05 .. 2026-10-18: the proposal puts the whole line in October.
    expect(despues.programacion).toEqual([{ rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-10", valor: "1200.00" }])
  })

  it("keeps the project's spelling of a code the template writes in another case, and the indicator's unit it left empty", () => {
    const plan = planIgual()
    plan.objetivos = [{ codigo: "oe1", descripcion: "Fortalecer", orden: 1 }]
    plan.actividades = plan.actividades.map((a) => ({ ...a, objetivoCodigo: "oe1" }))
    plan.indicadores = [{ codigo: "ind-01", objetivoCodigo: "oe1", nombre: "Unidades", meta: "10.00", unidad: "", lineaBase: null }]
    expect(snapshotDePlantilla(live(), plan, contexto())).toEqual(v2(live()))
  })

  it("a Transversal activity has no objective and its line is proposed evenly by month", () => {
    const plan = planIgual()
    plan.actividades.push({ codigo: "G.1", objetivoCodigo: "", nombre: "Gestión", semanaInicio: 1, semanaFin: 8, responsableId: null, tipo: "TRANSVERSAL" })
    plan.presupuesto.push({ actividadCodigo: "G.1", rubroCodigo: "R01", cents: BigInt(20_000) })
    plan.proyecto.valorTotalCents = BigInt(120_000)
    const despues = snapshotDePlantilla(live(), plan, contexto())
    expect(despues.actividades).toContainEqual({ codigo: "G.1", objetivo_codigo: "", nombre: "Gestión", semana_inicio: 1, semana_fin: 8, peso: "8" })
    expect(despues.programacion.filter((c) => c.codigo_linea === "G.1|R01")).toEqual([
      { rubro_codigo: "R01", codigo_linea: "G.1|R01", periodo: "2026-10", valor: "100.00" },
      { rubro_codigo: "R01", codigo_linea: "G.1|R01", periodo: "2026-11", valor: "100.00" },
    ])
  })

  it("refuses a live model without the 3.14 structure", () => {
    const { objetivos: _o, lineas: _l, municipios: _m, ...sinEstructura } = live()
    void _o
    void _l
    void _m
    expect(() => snapshotDePlantilla(sinEstructura, planIgual(), contexto())).toThrow(
      "El proyecto no trae objetivos, líneas y municipios: no se puede comparar con la plantilla.",
    )
  })
})

// Download -> re-upload without changes must propose nothing. Some live budget lines cannot travel through the file
// (`cargarPlantillaInput` leaves them out, or the validator refuses the row it writes); they are carried unchanged.
describe("lines the template cannot express", () => {
  /** The executing project plus one line of every kind the file cannot express, and their cells. */
  const conInexpresables = (): LiveProyecto => {
    const l = live()
    l.proyecto.valor_total = "1600.00"
    l.presupuesto.push(
      // Legacy (D9): keyed by the bare rubro, no activity. The download writes it with an empty activity cell.
      { rubro_codigo: "R05", codigo_linea: "R05", rubro_nombre: "Alistamiento", asignado: "300.00" },
      // On an activity that is no longer live: the download writes «9.9», which no activity row names.
      { rubro_codigo: "R06", codigo_linea: "9.9|R06", rubro_nombre: "Caracterización", asignado: "200.00" },
      // Rubro disabled for the project (B6): at $0, kept in the version by its old programming; never downloaded.
      { rubro_codigo: "R14", codigo_linea: "1.1|R14", rubro_nombre: "Oficina", asignado: "0.00" },
      // Rubro suspended in the catalog: downloaded, but V-11 refuses the row.
      { rubro_codigo: "R30", codigo_linea: "1.1|R30", rubro_nombre: "Rubro retirado", asignado: "100.00" },
    )
    l.programacion.push(
      { rubro_codigo: "R05", codigo_linea: "R05", periodo: "2026-10", valor: "300.00" },
      { rubro_codigo: "R06", codigo_linea: "9.9|R06", periodo: "2026-11", valor: "200.00" },
      { rubro_codigo: "R14", codigo_linea: "1.1|R14", periodo: "2026-10", valor: "50.00" },
      { rubro_codigo: "R30", codigo_linea: "1.1|R30", periodo: "2026-11", valor: "100.00" },
    )
    return l
  }
  const contextoInexpresable = (): ContextoValidacion => {
    const c = contexto()
    c.rubros.push(
      { codigo: "R05", activo: true, nombre: "Alistamiento" },
      { codigo: "R06", activo: true, nombre: "Caracterización" },
      { codigo: "R14", activo: true, nombre: "Oficina", deshabilitado: true },
      { codigo: "R30", activo: false, nombre: "Rubro retirado" },
    )
    return c
  }

  it("pins the list: a legacy line, a line on an activity that is gone, a disabled rubro and a suspended rubro", () => {
    expect(lineasInexpresables(conInexpresables(), contextoInexpresable())).toEqual([
      { clave: "1.1|R14", motivo: "rubro_deshabilitado" },
      { clave: "1.1|R30", motivo: "rubro_suspendido" },
      { clave: "9.9|R06", motivo: "actividad_inexistente" },
      { clave: "R05", motivo: "sin_actividad" },
    ])
    // A line on a live activity with an active, enabled rubro is expressible.
    expect(lineasInexpresables(live(), contexto())).toEqual([])
  })

  it("carries them unchanged (row and cells) into the project the template describes, so nothing is planned", () => {
    const l = conInexpresables()
    const despues = snapshotDePlantilla(l, planIgual(), contextoInexpresable())
    expect(despues).toEqual(v2(l))
    expect(planDeCambios(v2(l), despues)).toEqual([])
  })

  it("a template that removes a line the file CAN express still plans its removal; the inexpressible ones stay", () => {
    const l = conInexpresables()
    const plan = planIgual()
    plan.presupuesto = []
    plan.proyecto.valorTotalCents = BigInt(0)
    const cambios = planDeCambios(v2(l), snapshotDePlantilla(l, plan, contextoInexpresable()))
    expect(cambios.filter((c) => c.accion === "quitar").map((c) => `${c.elemento}:${c.clave}`)).toEqual([
      "presupuesto:1.1|R12",
      "programacion:1.1|R12|2026-10",
      "programacion:1.1|R12|2026-11",
    ])
    expect(cambios).toContainEqual(
      expect.objectContaining({ elemento: "proyecto", accion: "actualizar", antes: { valor_total: "1600.00" }, despues: { valor_total: "600.00" } }),
    )
  })

  it("a line whose amount the file leaves as it is keeps its cells, even when they do not add up to it (no programming in the file)", () => {
    const l = live()
    l.programacion = [
      { rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-10", valor: "600.00" },
      { rubro_codigo: "R12", codigo_linea: "1.1|R12", periodo: "2026-11", valor: "300.00" },
    ]
    expect(snapshotDePlantilla(l, planIgual(), contexto())).toEqual(v2(l))
  })
})

describe("contextoDePropuesta", () => {
  it("validates the template alone (nothing is kept from the project) and never touches the estado", () => {
    const original = { ...contexto(), existente: { proyecto: { fechaInicio: null, fechaFin: null, beneficiariosMeta: null, lineas: [], municipios: [] }, objetivos: [], actividades: [], entregables: [], indicadores: [], lineas: [] } }
    const propuesta = contextoDePropuesta(original)
    expect(propuesta.existente).toBeUndefined()
    // The real estado reaches V-02; the route admits EN_EJECUCION through `estadosAceptados`, not a fake state.
    expect(propuesta.proyecto).toEqual({ codigo: "PRY-1", estado: "EN_EJECUCION" })
    expect(original.existente).toBeDefined()
  })
})

describe("armarSolicitudPlantilla", () => {
  const cambio = () => {
    const despues = live()
    despues.actividades.push({ codigo: "1.2", objetivo_codigo: "OE1", nombre: "Feria", semana_inicio: 5, semana_fin: 6, peso: "2" })
    despues.indicadores[0]!.meta = "12"
    despues.entregables = []
    return { antes: v2(live()), despues: v2(despues) }
  }

  it("builds a PENDIENTE PLANTILLA request on the base version, with the plan as detalle and a counts summary", () => {
    const { antes, despues } = cambio()
    const plan = planDeCambios(antes, despues)
    const solicitud = armarSolicitudPlantilla({ antes, despues, versionBaseNumero: 3, archivo: "plantilla.xlsx", usuarioId: "usr-1" })
    expect(solicitud).toEqual({
      tipo: "PLANTILLA",
      estado: "PENDIENTE",
      motivo: "Plantilla «plantilla.xlsx»: 1 por crear, 1 por actualizar y 1 por quitar.",
      detalle: plan,
      version_base_numero: 3,
      solicitado_por_id: "usr-1",
      resumen: resumenPlan(plan),
    })
    expect(aplicarPlan(antes, solicitud.detalle)).toEqual(despues)
  })

  it("does not mutate the snapshots it is given", () => {
    const { antes, despues } = cambio()
    const [a, d] = [structuredClone(antes), structuredClone(despues)]
    armarSolicitudPlantilla({ antes, despues, versionBaseNumero: 0, archivo: "p.xlsx", usuarioId: "usr-1" })
    expect([antes, despues]).toEqual([a, d])
  })

  it("keeps the motivo within the request limit for a very long file name", () => {
    const { antes, despues } = cambio()
    const { motivo } = armarSolicitudPlantilla({ antes, despues, versionBaseNumero: 0, archivo: `${"x".repeat(2000)}.xlsx`, usuarioId: "usr-1" })
    expect(motivo.length).toBeLessThanOrEqual(1000)
    expect(motivo).toMatch(/…»: 1 por crear, 1 por actualizar y 1 por quitar\.$/)
  })

  it("refuses a template that changes nothing", () => {
    const antes = v2(live())
    expect(() => armarSolicitudPlantilla({ antes, despues: antes, versionBaseNumero: 0, archivo: "p.xlsx", usuarioId: "usr-1" })).toThrow(
      "La plantilla no cambia nada del proyecto: no hay modificación que solicitar.",
    )
  })
})
