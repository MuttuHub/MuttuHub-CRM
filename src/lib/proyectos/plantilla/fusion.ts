// odd/tasks/reimportar-plantilla.md (S2, S7): how a template re-import merges into the project's live structure.
// PO decision: «Se casa por código (OE1, A1.1, rubro, línea): lo que coincide se sobrescribe, lo nuevo se agrega, lo
// ausente se conserva». Pure and DB-free: the writer (`importarPlantilla`) applies the result, the preview counts it.

import type { TipoActividad } from "../actividad"
import type { PlanImportacion } from "./mapear"

/** How a structure code is matched: trimmed, case-insensitive (the partial unique indexes use `lower(codigo)`). */
export const claveCodigo = (codigo: string) => codigo.trim().toLowerCase()

export type ObjetivoVivo = { id: string; codigo: string; descripcion: string; orden: number }
export type ActividadViva = {
  id: string
  codigo: string
  objetivoId: string | null
  tipo: TipoActividad
  nombre: string
  semanaInicio: number
  semanaFin: number
  responsableId: string | null
}
export type EntregableVivo = {
  id: string
  codigo: string
  actividadId: string
  descripcion: string
  cantidadMeta: string
  unidad: string
  tipoMedio: string
}
export type IndicadorVivo = {
  id: string
  codigo: string
  objetivoId: string
  nombre: string
  meta: string
  unidad: string
  lineaBase: string | null
}

/** The project's live (not soft-deleted) structure, as the writer reads it. Amounts are decimal strings. */
export type EstructuraViva = {
  objetivos: ObjetivoVivo[]
  actividades: ActividadViva[]
  entregables: EntregableVivo[]
  indicadores: IndicadorVivo[]
}

type SinId<T> = Omit<T, "id">

/** What a re-import does to one table. `actualizar` holds only matches whose values change. */
export type FusionTabla<T extends { id: string }> = {
  crear: T[]
  actualizar: { id: string; antes: SinId<T>; despues: SinId<T> }[]
  /** Matched by code with the same values. */
  sinCambios: number
  /** Live rows the Excel does not mention: kept as they are. */
  conservados: number
}

export type Fusion = {
  objetivos: FusionTabla<ObjetivoVivo>
  actividades: FusionTabla<ActividadViva>
  entregables: FusionTabla<EntregableVivo>
  indicadores: FusionTabla<IndicadorVivo>
  /** Code → id after the merge (live rows plus created ones), for the budget lines and the programming. */
  idsObjetivo: Map<string, string>
  idsActividad: Map<string, string>
}

/** Two decimal strings with the same value («10» and «10.00»). */
function mismoNumero(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b
  return Number(a) === Number(b)
}

type Comparador<T> = (antes: T, despues: T) => boolean

function fusionarTabla<V extends { id: string; codigo: string }>(
  vivos: readonly V[],
  pedidos: readonly SinId<V>[],
  nuevoId: () => string,
  igual: Comparador<SinId<V>>,
  ajustar: (vivo: V, pedido: SinId<V>) => SinId<V> = (_vivo, pedido) => pedido,
): FusionTabla<V> {
  const porCodigo = new Map(vivos.map((vivo) => [claveCodigo(vivo.codigo), vivo]))
  const tocados = new Set<string>()
  const resultado: FusionTabla<V> = { crear: [], actualizar: [], sinCambios: 0, conservados: 0 }
  for (const pedido of pedidos) {
    const vivo = porCodigo.get(claveCodigo(pedido.codigo))
    if (!vivo) {
      resultado.crear.push({ ...pedido, id: nuevoId() } as V)
      continue
    }
    tocados.add(vivo.id)
    const { id, ...antes } = vivo
    const despues = ajustar(vivo, pedido)
    if (igual(antes as SinId<V>, despues)) resultado.sinCambios += 1
    else resultado.actualizar.push({ id, antes: antes as SinId<V>, despues })
  }
  resultado.conservados = vivos.filter((vivo) => !tocados.has(vivo.id)).length
  return resultado
}

function mapaIds(vivos: readonly { id: string; codigo: string }[], creados: readonly { id: string; codigo: string }[]) {
  return new Map([...vivos, ...creados].map((fila) => [claveCodigo(fila.codigo), fila.id]))
}

function resolver(mapa: Map<string, string>, codigo: string, que: string): string {
  const id = mapa.get(claveCodigo(codigo))
  if (id === undefined) throw new Error(`La plantilla referencia ${que} "${codigo}" que no existe ni en el Excel ni en el proyecto.`)
  return id
}

/**
 * Merges a validated plan into the live structure. Objectives first (their ids feed activities and indicators),
 * then activities (their ids feed deliverables). A matched objective keeps its order; new ones go after the last.
 * The template no longer carries an entregable's «Tipo de medio exigido» nor an indicador's «Unidad» (they arrive
 * empty), so a match keeps the live value (S7).
 */
export function fusionarEstructura(
  plan: Pick<PlanImportacion, "objetivos" | "actividades" | "entregables" | "indicadores">,
  viva: EstructuraViva,
  nuevoId: () => string,
): Fusion {
  const ultimoOrden = Math.max(0, ...viva.objetivos.map((o) => o.orden))
  const nuevosObjetivos = plan.objetivos.filter(
    (o) => !viva.objetivos.some((vivo) => claveCodigo(vivo.codigo) === claveCodigo(o.codigo)),
  )
  const ordenNuevo = new Map(nuevosObjetivos.map((o, i) => [claveCodigo(o.codigo), ultimoOrden + i + 1]))
  const objetivos = fusionarTabla<ObjetivoVivo>(
    viva.objetivos,
    plan.objetivos.map((o) => ({
      codigo: o.codigo.trim(),
      descripcion: o.descripcion,
      orden: ordenNuevo.get(claveCodigo(o.codigo)) ?? 0,
    })),
    nuevoId,
    (a, b) => a.codigo === b.codigo && a.descripcion === b.descripcion,
    (vivo, pedido) => ({ ...pedido, orden: vivo.orden }),
  )
  const idsObjetivo = mapaIds(viva.objetivos, objetivos.crear)

  const actividades = fusionarTabla<ActividadViva>(
    viva.actividades,
    plan.actividades.map((a) => ({
      codigo: a.codigo.trim(),
      objetivoId: a.tipo === "TRANSVERSAL" ? null : resolver(idsObjetivo, a.objetivoCodigo, "el objetivo"),
      tipo: a.tipo,
      nombre: a.nombre,
      semanaInicio: a.semanaInicio,
      semanaFin: a.semanaFin,
      responsableId: a.responsableId,
    })),
    nuevoId,
    (a, b) =>
      a.codigo === b.codigo &&
      a.objetivoId === b.objetivoId &&
      a.tipo === b.tipo &&
      a.nombre === b.nombre &&
      a.semanaInicio === b.semanaInicio &&
      a.semanaFin === b.semanaFin &&
      a.responsableId === b.responsableId,
  )
  const idsActividad = mapaIds(viva.actividades, actividades.crear)

  const entregables = fusionarTabla<EntregableVivo>(
    viva.entregables,
    plan.entregables.map((e) => ({
      codigo: e.codigo.trim(),
      actividadId: resolver(idsActividad, e.actividadCodigo, "la actividad"),
      descripcion: e.descripcion,
      cantidadMeta: e.cantidadMeta,
      unidad: e.unidad,
      tipoMedio: e.tipoMedio,
    })),
    nuevoId,
    (a, b) =>
      a.codigo === b.codigo &&
      a.actividadId === b.actividadId &&
      a.descripcion === b.descripcion &&
      mismoNumero(a.cantidadMeta, b.cantidadMeta) &&
      a.unidad === b.unidad &&
      a.tipoMedio === b.tipoMedio,
    (vivo, pedido) => ({ ...pedido, tipoMedio: pedido.tipoMedio === "" ? vivo.tipoMedio : pedido.tipoMedio }),
  )

  const indicadores = fusionarTabla<IndicadorVivo>(
    viva.indicadores,
    plan.indicadores.map((i) => ({
      codigo: i.codigo.trim(),
      objetivoId: resolver(idsObjetivo, i.objetivoCodigo, "el objetivo"),
      nombre: i.nombre,
      meta: i.meta,
      unidad: i.unidad,
      lineaBase: i.lineaBase,
    })),
    nuevoId,
    (a, b) =>
      a.codigo === b.codigo &&
      a.objetivoId === b.objetivoId &&
      a.nombre === b.nombre &&
      mismoNumero(a.meta, b.meta) &&
      a.unidad === b.unidad &&
      mismoNumero(a.lineaBase, b.lineaBase),
    (vivo, pedido) => ({ ...pedido, unidad: pedido.unidad === "" ? vivo.unidad : pedido.unidad }),
  )

  return { objetivos, actividades, entregables, indicadores, idsObjetivo, idsActividad }
}
