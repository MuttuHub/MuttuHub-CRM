// 3.14 T2 (S1): a template uploaded to a project in execution does not write — it proposes. This module turns the
// validated template into the project it describes (`snapshotDePlantilla`) and that difference into the row of a
// modification request (`armarSolicitudPlantilla`). Pure and DB-free: the route reads and persists.
//
// Unlike the BORRADOR re-import (odd/tasks/reimportar-plantilla.md: «lo ausente se conserva»), here the template is
// the whole structure (L3, «agregar y quitar»): whatever the template no longer names is removed — except what the
// file cannot express at all (`lineasInexpresables`): those budget lines travel unchanged, so a download re-uploaded
// as it is proposes nothing.

import { aplicarPlan, planDeCambios, resumenPlan, type CambioPlan, type ResumenPlan } from "./plantilla-cambios"
import { fromCents, sumCents, toCents } from "./money"
import { pesoActividad } from "./actividad"
import { programacionDelPlan } from "./programacion-propuesta"
import { claveCodigo } from "./plantilla/fusion"
import type { PlanImportacion } from "./plantilla/mapear"
import type { ParsedTemplate } from "./plantilla/parse"
import { codigoRubroDe, decimalDeCelda, type ContextoValidacion } from "./plantilla/validate"
import { buildSnapshot, diffSnapshots, type LiveProyecto, type SnapshotV2 } from "./versiones"

export const PLANTILLA_SIN_CAMBIOS_MESSAGE = "La plantilla no cambia nada del proyecto: no hay modificación que solicitar."

/** The request limit (`MODIFICACION_SCHEMA.motivo`); a long file name is shortened to fit. */
const MOTIVO_MAX = 1000
const ARCHIVO_MAX = 200

/**
 * The context a template proposed in execution is validated with. Nothing is kept from the project (the template is
 * the whole structure), so the rules read the Excel alone — no `existente`. The estado is left as it is: the route
 * admits EN_EJECUCION through `estadosAceptados`.
 */
export function contextoDePropuesta(contexto: ContextoValidacion): ContextoValidacion {
  const { existente: _existente, ...resto } = contexto
  void _existente
  return resto
}

/** The project's spelling of a code the template may write in another case (codes match case-insensitively). */
function canonico(vivos: readonly { codigo: string }[]): (codigo: string) => string {
  const porClave = new Map(vivos.map((vivo) => [claveCodigo(vivo.codigo), vivo.codigo]))
  return (codigo) => porClave.get(claveCodigo(codigo)) ?? codigo.trim()
}

const claveLive = (fila: { rubro_codigo: string | null; codigo_linea?: string | null }) => fila.codigo_linea ?? fila.rubro_codigo ?? ""

/** Why a live budget line cannot travel through the template file. */
type MotivoInexpresable =
  /** B6: `cargarPlantillaInput` leaves a rubro disabled for the project out of the download. */
  | "rubro_deshabilitado"
  /** A legacy line (D9), keyed by the bare rubro: written with an empty activity, which V-06 refuses. */
  | "sin_actividad"
  /** A line still on an activity that is no longer live: written with a code no activity row names (V-06). */
  | "actividad_inexistente"
  /** A rubro suspended in the catalog: written, but V-11 refuses the row («no existe o está suspendido»). */
  | "rubro_suspendido"

export type LineaInexpresable = { clave: string; motivo: MotivoInexpresable }

/**
 * The live budget lines the template format cannot express, by line key. Nobody can keep them in a file, so nobody
 * can be asked to: `snapshotDePlantilla` carries them unchanged (row and cells) and the route drops their unchanged
 * rows from the upload before validating. Every other line is expressible, and a file that omits it removes it.
 */
export function lineasInexpresables(live: LiveProyecto, contexto: ContextoValidacion): LineaInexpresable[] {
  const actividades = new Set(live.actividades.map((a) => claveCodigo(a.codigo)))
  const rubros = new Map(contexto.rubros.map((rubro) => [rubro.codigo, rubro]))
  const lineas: LineaInexpresable[] = []
  for (const fila of live.presupuesto) {
    const clave = claveLive(fila)
    const separador = clave.lastIndexOf("|")
    const rubro = rubros.get(fila.rubro_codigo ?? "")
    const motivo: MotivoInexpresable | null = rubro?.deshabilitado
      ? "rubro_deshabilitado"
      : separador === -1
        ? "sin_actividad"
        : !actividades.has(claveCodigo(clave.slice(0, separador)))
          ? "actividad_inexistente"
          : !rubro?.activo
            ? "rubro_suspendido"
            : null
    if (motivo !== null) lineas.push({ clave, motivo })
  }
  return lineas.sort((a, b) => (a.clave < b.clave ? -1 : a.clave > b.clave ? 1 : 0))
}

/** The key a budget row of the file stands for: `ACT|RUBRO`, or the bare rubro when the activity cell is empty. */
function claveDeFila(fila: ParsedTemplate["presupuesto"][number]): string {
  const valor = fila.celdas["Código de actividad"]?.valor
  const actividad = valor === null || valor === undefined || valor instanceof Date ? "" : String(valor).trim()
  const rubro = codigoRubroDe(fila.celdas["Rubro"]?.valor)
  return actividad === "" ? rubro : `${actividad}|${rubro}`
}

/**
 * The upload without the rows of inexpressible lines that the file brings back unchanged (same key, same amount):
 * the download writes them, the validator would refuse them, and they are carried anyway. An edited one stays, so the
 * validator still refuses it — the file cannot change such a line.
 */
export function sinFilasInexpresables(p: ParsedTemplate, live: LiveProyecto, inexpresables: readonly LineaInexpresable[]): ParsedTemplate {
  const claves = new Map(inexpresables.map((linea) => [claveCodigo(linea.clave), linea.clave]))
  const asignado = new Map(live.presupuesto.map((fila) => [claveLive(fila), toCents(fila.asignado)]))
  const sinCambio = (fila: ParsedTemplate["presupuesto"][number]) => {
    const clave = claves.get(claveCodigo(claveDeFila(fila)))
    if (clave === undefined) return false
    const dec = decimalDeCelda(fila.celdas["Valor"]?.valor)
    return dec !== null && /^-?\d+(?:\.\d{1,2})?$/.test(dec) && toCents(dec) === asignado.get(clave)
  }
  return { ...p, presupuesto: p.presupuesto.filter((fila) => !sinCambio(fila)) }
}

/**
 * The project as the validated template leaves it, as a v2 snapshot: the template's header, structure, budget
 * lines, strategic lines and municipalities, keyed like the live tables. A budget line whose live cells already
 * sum its new value keeps them (as the BORRADOR import does); any other line gets the T13 proposal. Lines at $0
 * stay out, as the loader leaves them out (D6).
 */
export function snapshotDePlantilla(live: LiveProyecto, plan: PlanImportacion, contexto: ContextoValidacion): SnapshotV2 {
  const { objetivos: objetivosVivos, lineas: lineasVivas, municipios: municipiosVivos } = live
  if (objetivosVivos === undefined || lineasVivas === undefined || municipiosVivos === undefined) {
    throw new Error("El proyecto no trae objetivos, líneas y municipios: no se puede comparar con la plantilla.")
  }

  const objetivo = canonico(objetivosVivos)
  const actividad = canonico(live.actividades)
  const entregable = canonico(live.entregables)
  const indicador = canonico(live.indicadores)

  const actividades = plan.actividades.map((a) => ({ ...a, codigo: actividad(a.codigo) }))
  const asignadoVivo = new Map(live.presupuesto.map((fila) => [claveLive(fila), toCents(fila.asignado)]))
  // A line at $0 stays out (D6) unless the project already holds it at $0 (its cells keep it in the version).
  const presupuesto = plan.presupuesto
    .map((linea) => ({ ...linea, actividadCodigo: actividad(linea.actividadCodigo) }))
    .filter((linea) => linea.cents > BigInt(0) || asignadoVivo.get(`${linea.actividadCodigo}|${linea.rubroCodigo}`) === linea.cents)

  const nombreRubro = (codigo: string) =>
    contexto.rubros.find((rubro) => rubro.codigo === codigo)?.nombre ??
    live.presupuesto.find((fila) => fila.rubro_codigo === codigo)?.rubro_nombre ??
    codigo

  const celdasVivas = (clave: string) => live.programacion.filter((celda) => claveLive(celda) === clave)
  const propuesta = programacionDelPlan({ proyecto: plan.proyecto, actividades, presupuesto })
  const programacion = presupuesto.flatMap((linea) => {
    const clave = `${linea.actividadCodigo}|${linea.rubroCodigo}`
    const propias = celdasVivas(clave)
    const fila = { rubro_codigo: linea.rubroCodigo, codigo_linea: clave }
    // The file carries no programming: a line whose amount it leaves as it is keeps its cells as they are, and so
    // does one whose cells already add up to its new amount (as the BORRADOR import does). Any other gets the proposal.
    if (
      propias.length > 0 &&
      (asignadoVivo.get(clave) === linea.cents || sumCents(propias.map((celda) => toCents(celda.valor))) === linea.cents)
    ) {
      return propias.map((celda) => ({ ...fila, periodo: celda.periodo, valor: celda.valor }))
    }
    return (propuesta.get(clave) ?? []).map((celda) => ({ ...fila, periodo: celda.periodo, valor: fromCents(celda.valor) }))
  })

  // Lines the file cannot express travel unchanged, with their cells and their share of the project value.
  const delArchivo = new Set(presupuesto.map((linea) => `${linea.actividadCodigo}|${linea.rubroCodigo}`))
  const llevadas = new Set(lineasInexpresables(live, contexto).map((linea) => linea.clave).filter((clave) => !delArchivo.has(clave)))
  const lineasLlevadas = live.presupuesto.filter((fila) => llevadas.has(claveLive(fila)))
  const celdasLlevadas = live.programacion.filter((celda) => llevadas.has(claveLive(celda)))
  const valorLlevado = sumCents(lineasLlevadas.map((fila) => toCents(fila.asignado)))

  const indicadoresVivos = new Map(live.indicadores.map((i) => [i.codigo, i]))

  return buildSnapshot({
    proyecto: {
      valor_total: fromCents(plan.proyecto.valorTotalCents + valorLlevado),
      fecha_inicio: plan.proyecto.fechaInicio,
      fecha_fin: plan.proyecto.fechaFin,
      beneficiarios_meta: plan.proyecto.beneficiariosMeta,
    },
    presupuesto: [
      ...presupuesto.map((linea) => ({
        rubro_codigo: linea.rubroCodigo,
        codigo_linea: `${linea.actividadCodigo}|${linea.rubroCodigo}`,
        rubro_nombre: nombreRubro(linea.rubroCodigo),
        asignado: fromCents(linea.cents),
      })),
      ...lineasLlevadas,
    ],
    programacion: [...programacion, ...celdasLlevadas],
    actividades: actividades.map((a) => ({
      codigo: a.codigo,
      // A Transversal activity has no objective; the loader reads it as "".
      objetivo_codigo: a.tipo === "TRANSVERSAL" || a.objetivoCodigo.trim() === "" ? "" : objetivo(a.objetivoCodigo),
      nombre: a.nombre,
      semana_inicio: a.semanaInicio,
      semana_fin: a.semanaFin,
      peso: String(pesoActividad({ semana_inicio: a.semanaInicio, semana_fin: a.semanaFin })),
    })),
    entregables: plan.entregables.map((e) => ({
      codigo: entregable(e.codigo),
      actividad_codigo: actividad(e.actividadCodigo),
      descripcion: e.descripcion,
      cantidad_meta: e.cantidadMeta,
      unidad: e.unidad,
    })),
    indicadores: plan.indicadores.map((i) => {
      const codigo = indicador(i.codigo)
      return {
        codigo,
        objetivo_codigo: objetivo(i.objetivoCodigo),
        nombre: i.nombre,
        meta: i.meta,
        // The template no longer carries the indicator's «Unidad»: an empty one keeps the project's (S7).
        unidad: i.unidad === "" ? (indicadoresVivos.get(codigo)?.unidad ?? "") : i.unidad,
        linea_base: i.lineaBase,
      }
    }),
    objetivos: plan.objetivos.map((o) => ({ codigo: objetivo(o.codigo), descripcion: o.descripcion })),
    lineas: plan.proyecto.lineas.map((linea) => {
      const catalogo = contexto.lineas.find((l) => l.id === linea.id)
      if (!catalogo) throw new Error(`La línea estratégica ${linea.id} de la plantilla no está en el catálogo.`)
      return { codigo: catalogo.codigo, principal: linea.principal }
    }),
    municipios: plan.proyecto.municipioIds.map((id) => {
      const municipio = contexto.municipios.find((m) => m.id === id)
      if (!municipio) throw new Error(`El municipio ${id} de la plantilla no está en el catálogo.`)
      return { nombre: municipio.nombre, departamento: municipio.departamento }
    }),
  })
}

/** What the `SolicitudModificacion` row needs, plus the counts the response shows. */
export type SolicitudPlantilla = {
  tipo: "PLANTILLA"
  estado: "PENDIENTE"
  motivo: string
  /** The plan, as the array the request stores in `detalle`. */
  detalle: CambioPlan[]
  version_base_numero: number
  solicitado_por_id: string
  resumen: ResumenPlan
}

function motivoDe(archivo: string, resumen: ResumenPlan): string {
  const { crear, actualizar, quitar } = resumen.porAccion
  const nombre = archivo.length > ARCHIVO_MAX ? `${archivo.slice(0, ARCHIVO_MAX - 1)}…` : archivo
  return `Plantilla «${nombre}»: ${crear} por crear, ${actualizar} por actualizar y ${quitar} por quitar.`.slice(0, MOTIVO_MAX)
}

/**
 * The request a template proposes: PLANTILLA, PENDIENTE, on `versionBaseNumero` (the vigente when the live project
 * was read), with the plan from the live project to the template's as `detalle`. Refuses a template that changes
 * nothing, and checks that the plan applied to `antes` yields `despues` field for field — the guarantee the approval (T3)
 * relies on when it reapplies the stored plan.
 */
export function armarSolicitudPlantilla(input: {
  antes: SnapshotV2
  despues: SnapshotV2
  versionBaseNumero: number
  archivo: string
  usuarioId: string
}): SolicitudPlantilla {
  const detalle = planDeCambios(input.antes, input.despues)
  if (detalle.length === 0) throw new Error(PLANTILLA_SIN_CAMBIOS_MESSAGE)
  // Compared as the diff compares (every field a version tracks), so a field no plan carries (`peso_manual`) is not
  // mistaken for a difference.
  if (diffSnapshots(aplicarPlan(input.antes, detalle), input.despues).length > 0) {
    throw new Error("El plan de la plantilla no reproduce el proyecto que describe.")
  }
  const resumen = resumenPlan(detalle)
  return {
    tipo: "PLANTILLA",
    estado: "PENDIENTE",
    motivo: motivoDe(input.archivo, resumen),
    detalle,
    version_base_numero: input.versionBaseNumero,
    solicitado_por_id: input.usuarioId,
    resumen,
  }
}
