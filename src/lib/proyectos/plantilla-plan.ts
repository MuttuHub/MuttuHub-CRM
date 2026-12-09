// 3.14 T3 (S1, S2): the domain half of approving a PLANTILLA request. `validarPlanPlantilla` decides, without a
// database, whether the stored plan may still be applied to the live project; `operacionesDePlan` turns an approved
// plan into the ordered writes it implies, as plain data. Pure and DB-free: the approval route (T3b) reads the live
// project and its history under the locks, calls these, and executes the operations inside its transaction.

import { claveCodigo } from "./plantilla/fusion"
import { aplicarPlan, type CambioPlan } from "./plantilla-cambios"
import {
  reglaEjecutado,
  reglaFechas,
  reglaPeriodosPasados,
  reglaPresupuesto,
  reglaSemanas,
  type ErrorRegla,
} from "./modificaciones"
import { sumCents, toCents, type Cents } from "./money"
import { rangoFechasValido } from "./rango-fechas"
import { ELEMENTOS, texto, type Diferencia, type SnapshotV2 } from "./versiones"
import { durationWeeks, projectPeriods, type Periodo } from "./weeks"

type Elemento = Diferencia["elemento"]
type ValoresPlan = NonNullable<CambioPlan["despues"]>

/** The manual path's error shape (`{ codigo, mensaje, clave? }`), plus the rules only a plan that adds and removes has. */
export type ErrorPlan =
  | ErrorRegla
  | {
      codigo: "QUITAR_CON_HISTORIAL" | "QUITAR_CON_DEPENDIENTES" | "CODIGO_EN_USO" | "PADRE_INEXISTENTE"
      mensaje: string
      clave: string
    }

/**
 * What the project has recorded so far, by business key: the caller reads it under the locks. A key listed here
 * cannot be removed by the plan, because removing it would orphan that history. Voided records count too (the row
 * survives the void and still points at the element). Read from `prisma/schema.prisma`:
 *
 * - `ejecutado`: executed total per line key (`ACT|RUBRO`, or the bare rubro of a legacy line), exactly the map the
 *   manual path takes (`validarModificacion`): `Gasto.monto_cop` / `GastoReparto.valor` that `cuentaComoEjecutado`.
 * - `actividades`: activity codes with a `ReporteActividad`, a `RegistroBeneficiario` (`actividad_id`), expenses on
 *   one of their lines (`Gasto` / `GastoReparto` through `LineaPresupuestal.actividad_id`) or closed expenses
 *   (`Actividad.gastos_cerrados_at`).
 * - `lineas`: line keys with any `Gasto` or `GastoReparto`. Supports (`SoporteProyecto.gasto_id`) hang from the
 *   expense, never from the line, so a line with supports is already a line with expenses.
 * - `entregables`: deliverable codes with an `AvanceEntregable` (reported quantities).
 * - `indicadores`: indicator codes with a `MedicionIndicador`.
 *
 * Elements without history of their own: an objective (nothing records against it; it is protected through its
 * activities and indicators, see QUITAR_CON_DEPENDIENTES), a programming cell (its history is `auditoria_cambios`,
 * and elapsed months are PERIODO_PASADO), and the strategic lines and municipalities (plain join rows).
 */
export type HistorialPlantilla = {
  ejecutado: ReadonlyMap<string, Cents>
  actividades: readonly string[]
  lineas: readonly string[]
  entregables: readonly string[]
  indicadores: readonly string[]
}

/** Elements whose code is unique per project ignoring case (`lower(codigo)` partial unique indexes). */
const CON_CODIGO: ReadonlySet<Elemento> = new Set<Elemento>(["objetivo", "actividad", "entregable", "indicador"])

const NOMBRE: Record<Elemento, string> = {
  proyecto: "El proyecto",
  presupuesto: "La línea",
  programacion: "La celda",
  objetivo: "El objetivo",
  actividad: "La actividad",
  entregable: "El entregable",
  indicador: "El indicador",
  linea: "La línea estratégica",
  municipio: "El municipio",
}

const minuscula = (nombre: string) => nombre.charAt(0).toLowerCase() + nombre.slice(1)

/** The project's rows of one element by key; a v2 snapshot records every element. */
function filasDe(snapshot: SnapshotV2, elemento: Elemento) {
  const filas = ELEMENTOS.find((e) => e.elemento === elemento)?.filas(snapshot)
  if (!filas) throw new Error(`La versión no registra ${elemento}.`)
  return filas
}

/** The plan against the live project: created keys free, updated and removed keys present and unchanged. */
function revisarContraVivo(antes: SnapshotV2, plan: readonly CambioPlan[]): ErrorPlan[] {
  const errores: ErrorPlan[] = []
  const quitadas = new Set(plan.filter((c) => c.accion === "quitar").map((c) => `${c.elemento}\u0000${c.clave}`))
  for (const cambio of plan) {
    const filas = filasDe(antes, cambio.elemento)
    if (cambio.accion === "crear") {
      // BORRADOR (`fusionarEstructura`) matches codes ignoring case, and `snapshotDePlantilla` already folds a
      // template code onto the project's spelling. A created code that still collides with a row the project
      // keeps means the plan no longer fits it; a soft-deleted row is not live and never collides (the import
      // creates a new row next to it too). A row the same plan removes frees its code first (`operacionesDePlan`).
      const choca = [...filas.keys()].find(
        (clave) =>
          (clave === cambio.clave || (CON_CODIGO.has(cambio.elemento) && claveCodigo(clave) === claveCodigo(cambio.clave))) &&
          !quitadas.has(`${cambio.elemento}\u0000${clave}`),
      )
      if (choca !== undefined) {
        errores.push({
          codigo: "CODIGO_EN_USO",
          clave: cambio.clave,
          mensaje: `${NOMBRE[cambio.elemento]} «${cambio.clave}» usa el código de «${choca}», que sigue en el proyecto (los códigos no distinguen mayúsculas).`,
        })
      }
      continue
    }
    const fila = filas.get(cambio.clave)
    if (!fila) {
      errores.push({ codigo: "ELEMENTO_INEXISTENTE", clave: cambio.clave, mensaje: `El elemento «${cambio.clave}» no existe.` })
      continue
    }
    const vistos = Object.entries(cambio.antes ?? {})
    if (vistos.some(([campo, valor]) => (campo in fila ? texto(fila[campo] ?? null) : undefined) !== valor)) {
      errores.push({
        codigo: "ANTES_DESACTUALIZADO",
        clave: cambio.clave,
        mensaje: `El valor actual de «${cambio.clave}» cambió desde que se subió la plantilla; vuelve a subirla.`,
      })
    }
  }
  return errores
}

/** `aplicarPlan`, or the operation whose values do not read back to their fields. */
function aplicar(antes: SnapshotV2, plan: readonly CambioPlan[]): { despues: SnapshotV2 } | { error: ErrorPlan } {
  try {
    return { despues: aplicarPlan(antes, plan) }
  } catch (error) {
    for (const cambio of plan) {
      try {
        aplicarPlan(antes, [cambio])
      } catch (suyo) {
        return { error: { codigo: "VALOR_INVALIDO", clave: cambio.clave, mensaje: mensajeDe(suyo) } }
      }
    }
    return { error: { codigo: "VALOR_INVALIDO", mensaje: mensajeDe(error) } }
  }
}

const mensajeDe = (error: unknown) => (error instanceof Error ? error.message : String(error))

const HISTORIA: Partial<Record<Elemento, { de: keyof Omit<HistorialPlantilla, "ejecutado">; motivo: string }>> = {
  actividad: { de: "actividades", motivo: "ya tiene avance o gastos registrados" },
  presupuesto: { de: "lineas", motivo: "ya tiene gastos registrados" },
  entregable: { de: "entregables", motivo: "ya tiene cantidades reportadas" },
  indicador: { de: "indicadores", motivo: "ya tiene mediciones registradas" },
}

const quitarQue = (cambio: CambioPlan) =>
  cambio.elemento === "presupuesto"
    ? `la línea «${cambio.clave}» del presupuesto`
    : `${minuscula(NOMBRE[cambio.elemento])} «${cambio.clave}»`

/** QUITAR_CON_HISTORIAL: a removal that would orphan recorded work. */
function revisarHistoria(plan: readonly CambioPlan[], historial: HistorialPlantilla): ErrorPlan[] {
  return plan.flatMap((cambio): ErrorPlan[] => {
    const regla = HISTORIA[cambio.elemento]
    if (cambio.accion !== "quitar" || !regla || !historial[regla.de].includes(cambio.clave)) return []
    return [{ codigo: "QUITAR_CON_HISTORIAL", clave: cambio.clave, mensaje: `No se puede quitar ${quitarQue(cambio)}: ${regla.motivo}.` }]
  })
}

const actividadDeLinea = (fila: { rubro_codigo: string; codigo_linea?: string }): string | null => {
  const clave = fila.codigo_linea ?? fila.rubro_codigo
  return clave.includes("|") ? clave.slice(0, clave.lastIndexOf("|")) : null
}

/** QUITAR_CON_DEPENDIENTES: a removed objective or activity that rows of the result still point at. */
function revisarDependientes(plan: readonly CambioPlan[], despues: SnapshotV2): ErrorPlan[] {
  return plan.flatMap((cambio): ErrorPlan[] => {
    if (cambio.accion !== "quitar") return []
    let hijos: string[]
    let que: string
    if (cambio.elemento === "objetivo") {
      que = "actividades o indicadores"
      hijos = [
        ...despues.actividades.filter((a) => a.objetivo_codigo === cambio.clave).map((a) => a.codigo),
        ...despues.indicadores.filter((i) => i.objetivo_codigo === cambio.clave).map((i) => i.codigo),
      ]
    } else if (cambio.elemento === "actividad") {
      que = "entregables o líneas de presupuesto"
      hijos = [
        ...despues.entregables.filter((e) => e.actividad_codigo === cambio.clave).map((e) => e.codigo),
        ...despues.presupuesto.filter((r) => actividadDeLinea(r) === cambio.clave).map((r) => r.codigo_linea ?? r.rubro_codigo),
      ]
    } else {
      return []
    }
    if (hijos.length === 0) return []
    return [
      {
        codigo: "QUITAR_CON_DEPENDIENTES",
        clave: cambio.clave,
        mensaje: `No se puede quitar ${quitarQue(cambio)}: todavía tiene ${que} (${hijos.join(", ")}).`,
      },
    ]
  })
}

type Padre = { elemento: Elemento; clave: string }

/** The parent a row of the result points at; null when it has none (a Transversal activity, a legacy line). */
function padreDe(despues: SnapshotV2, elemento: Elemento, clave: string): Padre | null {
  switch (elemento) {
    case "actividad": {
      const objetivo = despues.actividades.find((a) => a.codigo === clave)?.objetivo_codigo ?? ""
      return objetivo === "" ? null : { elemento: "objetivo", clave: objetivo }
    }
    case "indicador": {
      const objetivo = despues.indicadores.find((i) => i.codigo === clave)?.objetivo_codigo
      return objetivo === undefined ? null : { elemento: "objetivo", clave: objetivo }
    }
    case "entregable": {
      const actividad = despues.entregables.find((e) => e.codigo === clave)?.actividad_codigo
      return actividad === undefined ? null : { elemento: "actividad", clave: actividad }
    }
    case "presupuesto": {
      const fila = despues.presupuesto.find((r) => (r.codigo_linea ?? r.rubro_codigo) === clave)
      const actividad = fila ? actividadDeLinea(fila) : null
      return actividad === null ? null : { elemento: "actividad", clave: actividad }
    }
    case "programacion":
      return { elemento: "presupuesto", clave: clave.slice(0, clave.lastIndexOf("|")) }
    default:
      return null
  }
}

const DEL_PADRE: Partial<Record<Elemento, string>> = { objetivo: "del objetivo", actividad: "de la actividad", presupuesto: "de la línea" }

/**
 * PADRE_INEXISTENTE: a row the plan creates or updates must hang from a parent the result holds. A parent the same
 * plan removes is reported once, by QUITAR_CON_DEPENDIENTES on the parent, not again here.
 */
function revisarPadres(plan: readonly CambioPlan[], despues: SnapshotV2): ErrorPlan[] {
  const quitadas = new Set(plan.filter((c) => c.accion === "quitar").map((c) => `${c.elemento}\u0000${c.clave}`))
  return plan.flatMap((cambio): ErrorPlan[] => {
    if (cambio.accion === "quitar") return []
    const padre = padreDe(despues, cambio.elemento, cambio.clave)
    if (padre === null || filasDe(despues, padre.elemento).has(padre.clave)) return []
    if (quitadas.has(`${padre.elemento}\u0000${padre.clave}`)) return []
    return [
      {
        codigo: "PADRE_INEXISTENTE",
        clave: cambio.clave,
        mensaje: `${NOMBRE[cambio.elemento]} «${cambio.clave}» depende ${DEL_PADRE[padre.elemento] ?? "de"} «${padre.clave}», que no está en el proyecto ni en el plan.`,
      },
    ]
  })
}

// ---------------------------------------------------------------------------
// Regression rule (S2). The rules that judge a STATE (dates, weeks, per-line balance, periods, total) run on the
// project as it is and on the result; only a failure the result has and the project did not have blocks. A
// failure is identified by its code, key, message and the exact values that violate the rule, so a plan that
// changes those values (making them worse, or better but still wrong) is judged as a new failure: the plan touched
// it, so it must leave it valid. The rules that judge a CHANGE (A below executed, elapsed months) already compare
// before and after and run once, unfiltered.
// ---------------------------------------------------------------------------

const claveLinea = (fila: { rubro_codigo: string; codigo_linea?: string }) => fila.codigo_linea ?? fila.rubro_codigo

/** A line's assigned amount and its cells, as the snapshot holds them. */
const estadoLinea = (s: SnapshotV2, clave: string) => [
  s.presupuesto.find((r) => claveLinea(r) === clave)?.asignado ?? null,
  s.programacion.filter((c) => claveLinea(c) === clave).map((c) => [c.periodo, c.valor]),
]

/** The values that make a state failure what it is; an unchanged identity means the plan left it alone. */
function identidad(error: ErrorRegla, s: SnapshotV2): string {
  const { fecha_inicio: inicio, fecha_fin: fin, valor_total: total } = s.proyecto
  let valores: unknown
  switch (error.codigo) {
    case "FECHAS_INVALIDAS":
      valores = [inicio, fin]
      break
    case "SEMANAS_INVALIDAS": {
      const a = s.actividades.find((x) => x.codigo === error.clave)
      valores = [durationWeeks(inicio, fin), a?.semana_inicio ?? null, a?.semana_fin ?? null]
      break
    }
    case "PERIODO_FUERA_DE_RANGO": {
      const periodos = projectPeriods(inicio, fin)
      valores = [periodos[0], periodos[periodos.length - 1], estadoLinea(s, error.clave ?? "")]
      break
    }
    case "PROGRAMACION_DESCUADRADA":
      valores = estadoLinea(s, error.clave ?? "")
      break
    case "TOTAL_DESCUADRADO":
      valores = [total, sumCents(s.presupuesto.map((r) => toCents(r.asignado))).toString()]
      break
    default:
      valores = null
  }
  return JSON.stringify([error.codigo, error.clave ?? null, error.mensaje, valores])
}

/** RF-28 rules over a state: dates, and with valid dates the weeks and the budget (per line, periods, total). */
function reglasDeEstado(s: SnapshotV2): { fechas: ErrorRegla[]; resto: ErrorRegla[] } {
  const fechas = reglaFechas(s)
  if (!rangoFechasValido(s.proyecto.fecha_inicio, s.proyecto.fecha_fin)) return { fechas, resto: [] }
  return { fechas, resto: [...reglaSemanas(s), ...reglaPresupuesto(s, toCents(s.proyecto.valor_total))] }
}

/**
 * S2: every rule a PLANTILLA plan must pass at approval, over the live project `antes` (a v2 snapshot read under the
 * locks). Structural failures (empty plan, created code in use, updated or removed key gone, stale `antes`, value
 * that does not read back) are returned alone, like the manual path. Otherwise the plan is applied and judged as a
 * whole: removals that would orphan history or children and rows under a missing parent (properties of the plan,
 * always blocking), then RF-28 with the same functions the manual path uses. `reglaEjecutado` and
 * `reglaPeriodosPasados` judge the change itself; `reglaFechas`, `reglaSemanas` and `reglaPresupuesto` judge a
 * state and go through the regression rule above, so a defect the project already had does not block an unrelated
 * plan. The traslado rule (the total must not change) becomes, for a whole structure, TOTAL_DESCUADRADO: the
 * resulting `valor_total` must equal the sum of the resulting lines. Returns every failure; empty means it may be
 * applied.
 */
export function validarPlanPlantilla(input: {
  antes: SnapshotV2
  plan: readonly CambioPlan[]
  historial: HistorialPlantilla
  periodoActual: Periodo
  params: { bloqueaPeriodosPasados: boolean }
}): ErrorPlan[] {
  const { antes, plan, historial, periodoActual, params } = input
  if (plan.length === 0) return [{ codigo: "DETALLE_VACIO", mensaje: "La solicitud debe incluir al menos un cambio." }]
  const estructurales = revisarContraVivo(antes, plan)
  if (estructurales.length > 0) return estructurales
  const aplicado = aplicar(antes, plan)
  if ("error" in aplicado) return [aplicado.error]
  const { despues } = aplicado

  const errores: ErrorPlan[] = [
    ...revisarHistoria(plan, historial),
    ...revisarDependientes(plan, despues),
    ...revisarPadres(plan, despues),
  ]
  const previo = reglasDeEstado(antes)
  const yaEstaban = new Set([...previo.fechas, ...previo.resto].map((e) => identidad(e, antes)))
  const nuevas = (lista: ErrorRegla[]) => lista.filter((e) => !yaEstaban.has(identidad(e, despues)))
  const posterior = reglasDeEstado(despues)

  errores.push(...nuevas(posterior.fechas), ...reglaEjecutado(antes, despues, historial.ejecutado))
  if (params.bloqueaPeriodosPasados) errores.push(...reglaPeriodosPasados(antes, despues, periodoActual))
  errores.push(...nuevas(posterior.resto))
  return errores
}

/**
 * How a removal is written: a structure row is soft-deleted (`deleted_at`); a budget line is never deleted, it goes
 * to $0 (D6, `LineaPresupuestal` has no `deleted_at`); a programming cell is deleted, as BORRADOR does with a $0 cell;
 * a strategic line or municipality is unlinked (its `ProyectoLinea` / `ProyectoMunicipio` row is deleted).
 */
type Baja = "borrado_logico" | "monto_cero" | "borrado" | "desvincular"

const BAJA: Record<Exclude<Elemento, "proyecto">, Baja> = {
  objetivo: "borrado_logico",
  actividad: "borrado_logico",
  entregable: "borrado_logico",
  indicador: "borrado_logico",
  presupuesto: "monto_cero",
  programacion: "borrado",
  linea: "desvincular",
  municipio: "desvincular",
}

/** One write of an approved plan. `antes` is what the audit records as the old value. */
export type OperacionPlan =
  | { accion: "crear"; elemento: Elemento; clave: string; valores: ValoresPlan }
  | { accion: "actualizar"; elemento: Elemento; clave: string; antes: ValoresPlan; valores: ValoresPlan }
  | { accion: "quitar"; elemento: Exclude<Elemento, "proyecto">; clave: string; antes: ValoresPlan; baja: Baja }

/** Parents before children: objective → activity → deliverable / indicator / budget line → programming cell. */
const PADRES_PRIMERO: readonly Elemento[] = [
  "proyecto",
  "objetivo",
  "actividad",
  "entregable",
  "indicador",
  "presupuesto",
  "programacion",
  "linea",
  "municipio",
]
/** Children before parents: the reverse chain; the join rows, which have no children, last. */
const HIJOS_PRIMERO: readonly Elemento[] = [
  "programacion",
  "presupuesto",
  "entregable",
  "indicador",
  "actividad",
  "objetivo",
  "linea",
  "municipio",
]

const FASE: Record<CambioPlan["accion"], { fase: number; orden: readonly Elemento[] }> = {
  // Removals first. A soft-deleted structure row leaves the live rows, so its code (`lower(codigo)` among live rows)
  // is free for a create that reuses it; a deleted cell or join row frees its key too. A removed budget line does
  // NOT: it is only set to $0 and keeps its row (and its activity + rubro key).
  quitar: { fase: 0, orden: HIJOS_PRIMERO },
  crear: { fase: 1, orden: PADRES_PRIMERO },
  actualizar: { fase: 2, orden: PADRES_PRIMERO },
}

/**
 * The ordered writes of an approved plan (one that passed `validarPlanPlantilla`): every removal children before
 * parents, then every creation parents before children, then the updates (which only need the rows they point at to
 * exist). Within an element, by key. Deterministic: the same plan in any order yields the same list.
 */
export function operacionesDePlan(plan: readonly CambioPlan[]): OperacionPlan[] {
  const posicion = (cambio: CambioPlan) => {
    const { fase, orden } = FASE[cambio.accion]
    return fase * PADRES_PRIMERO.length + orden.indexOf(cambio.elemento)
  }
  const ordenado = [...plan].sort(
    (x, y) => posicion(x) - posicion(y) || (x.clave < y.clave ? -1 : x.clave > y.clave ? 1 : 0),
  )
  return ordenado.map((cambio): OperacionPlan => {
    const { elemento, clave } = cambio
    const falta = () => new Error(`La operación ${cambio.accion} de ${elemento} «${clave}» no trae valores.`)
    if (cambio.accion === "crear") {
      if (cambio.despues === null) throw falta()
      return { accion: "crear", elemento, clave, valores: cambio.despues }
    }
    if (cambio.antes === null) throw falta()
    if (cambio.accion === "actualizar") {
      if (cambio.despues === null) throw falta()
      return { accion: "actualizar", elemento, clave, antes: cambio.antes, valores: cambio.despues }
    }
    if (elemento === "proyecto") throw new Error("El encabezado del proyecto no se puede quitar.")
    return { accion: "quitar", elemento, clave, antes: cambio.antes, baja: BAJA[elemento] }
  })
}
