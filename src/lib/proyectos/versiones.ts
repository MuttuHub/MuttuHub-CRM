// Pure model of a project version (S8): the immutable snapshot taken at baseline approval
// and at every approved modification, and the diff between two snapshots. Framework- and
// DB-free, like `ficha-financiera.ts`. Money goes through cents so equal amounts always
// serialize identically ("100.5" and "100.50" are the same snapshot value).

import { fromCents, toCents } from "./money"

export type SnapshotV1 = {
  schema: 1
  proyecto: { valor_total: string; fecha_inicio: string; fecha_fin: string; beneficiarios_meta: number | null }
  /** T10: `codigo_linea` es la clave nueva (`ACT|RUBRO`) y falta en las versiones guardadas antes de la Parte 2. */
  presupuesto: { rubro_codigo: string; codigo_linea?: string; rubro_nombre: string; asignado: string }[]
  programacion: { rubro_codigo: string; codigo_linea?: string; periodo: string; valor: string }[]
  actividades: {
    codigo: string
    objetivo_codigo: string
    nombre: string
    semana_inicio: number
    semana_fin: number
    peso: string
    peso_manual?: boolean
  }[]
  entregables: { codigo: string; actividad_codigo: string; descripcion: string; cantidad_meta: string; unidad: string }[]
  indicadores: {
    codigo: string
    objetivo_codigo: string
    nombre: string
    meta: string
    unidad: string
    linea_base: string | null
  }[]
}

/**
 * 3.14 T1: what a template can add or remove and v1 never froze. Every row is keyed by a stable
 * business value, never a uuid: the objective code, the strategic-line catalog code and, for a
 * municipality (whose DANE code is optional), «Nombre (Departamento)» as the template writes it.
 */
export type EstructuraV2 = {
  objetivos: { codigo: string; descripcion: string }[]
  lineas: { codigo: string; principal: boolean }[]
  municipios: { nombre: string; departamento: string }[]
}

/** 3.14 T1: v1 plus the structure a template creates and removes (S4). */
export type SnapshotV2 = Omit<SnapshotV1, "schema"> & { schema: 2 } & EstructuraV2

/** A stored snapshot: versions saved before 3.14 are v1 and stay readable. */
export type Snapshot = SnapshotV1 | SnapshotV2

/**
 * The live project as the loader reads it: plain strings and numbers, soft-deleted rows
 * already dropped. Rubro codes are nullable only because legacy rubros have none;
 * `buildSnapshot` refuses them.
 */
export type LiveProyecto = Omit<SnapshotV1, "schema" | "presupuesto" | "programacion"> & {
  /** `codigo_linea` es opcional: un proyecto heredado no la tiene y no hay que inventarla. */
  presupuesto: { rubro_codigo: string | null; codigo_linea?: string | null; rubro_nombre: string; asignado: string }[]
  programacion: { rubro_codigo: string | null; codigo_linea?: string | null; periodo: string; valor: string }[]
} & Partial<EstructuraV2>

const byKey = <T>(key: (row: T) => string) => (a: T, b: T) => {
  const ka = key(a)
  const kb = key(b)
  return ka < kb ? -1 : ka > kb ? 1 : 0
}

export const money = (value: string): string => fromCents(toCents(value))

/** Canonical plain-decimal text: no trailing fractional zeros ("2.00" -> "2", "10.50" -> "10.5"). */
export function decimal(value: string): string {
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value
}

/**
 * T10: la clave de una fila de presupuesto o programación, leída de las dos formas. Las versiones
 * guardadas antes de la Parte 2 sólo traen `rubro_codigo`; las nuevas traen también `codigo_linea`
 * (`ACT|RUBRO`). Leer con esto y escribir `codigo_linea` es la regla de compatibilidad de T10.
 */
function claveLinea(fila: { rubro_codigo: string | null; codigo_linea?: string | null }): string | null {
  return fila.codigo_linea ?? fila.rubro_codigo
}

function codigoRubro(codigo: string | null, donde: string): string {
  if (codigo === null) throw new Error(`Un rubro sin código no puede entrar en una versión (${donde}).`)
  return codigo
}

/** 3.14 T1: the key of a municipality in a snapshot and in a plan, as the template names it. */
const claveMunicipio = (m: { nombre: string; departamento: string }): string => `${m.nombre} (${m.departamento})`

/**
 * 3.14 T1: the structure lists are optional in `LiveProyecto` because a live model built by hand (or
 * by a writer that predates them) may not carry them; then the snapshot is v1 and says nothing about
 * them. The three travel together: carrying only some would freeze a partial structure.
 */
function estructuraDe(live: LiveProyecto): EstructuraV2 | null {
  const { objetivos, lineas, municipios } = live
  if (objetivos === undefined && lineas === undefined && municipios === undefined) return null
  if (objetivos === undefined || lineas === undefined || municipios === undefined) {
    throw new Error("Una versión necesita la estructura completa: objetivos, líneas y municipios juntos.")
  }
  return {
    objetivos: objetivos.map((o) => ({ codigo: o.codigo, descripcion: o.descripcion })).sort(byKey((o) => o.codigo)),
    lineas: lineas.map((l) => ({ codigo: l.codigo, principal: l.principal })).sort(byKey((l) => l.codigo)),
    municipios: municipios
      .map((m) => ({ nombre: m.nombre, departamento: m.departamento }))
      .sort(byKey(claveMunicipio)),
  }
}

/**
 * Deterministic snapshot: every list sorted by its business key, money normalized. v2 when the live
 * model carries the 3.14 structure (the loader always does), v1 otherwise.
 */
export function buildSnapshot(live: LiveProyecto & EstructuraV2): SnapshotV2
export function buildSnapshot(live: LiveProyecto): Snapshot
export function buildSnapshot(live: LiveProyecto): Snapshot {
  const v1 = buildSnapshotV1(live)
  const estructura = estructuraDe(live)
  if (estructura === null) return v1
  // Overriding `schema` keeps it the first key, so the JSON reads like a v1 one plus the structure.
  return { ...v1, schema: 2, ...estructura }
}

function buildSnapshotV1(live: LiveProyecto): SnapshotV1 {
  return {
    schema: 1,
    proyecto: {
      valor_total: money(live.proyecto.valor_total),
      fecha_inicio: live.proyecto.fecha_inicio,
      fecha_fin: live.proyecto.fecha_fin,
      beneficiarios_meta: live.proyecto.beneficiarios_meta,
    },
    presupuesto: live.presupuesto
      .map((r) => ({
        rubro_codigo: codigoRubro(r.rubro_codigo, r.rubro_nombre),
        ...(r.codigo_linea === null ? {} : { codigo_linea: r.codigo_linea }),
        rubro_nombre: r.rubro_nombre,
        asignado: money(r.asignado),
      }))
      .sort(byKey((r) => claveLinea(r) ?? "")),
    programacion: live.programacion
      .map((c) => ({
        rubro_codigo: codigoRubro(c.rubro_codigo, c.periodo),
        ...(c.codigo_linea === null ? {} : { codigo_linea: c.codigo_linea }),
        periodo: c.periodo,
        valor: money(c.valor),
      }))
      .sort(byKey((c) => `${claveLinea(c) ?? ""}|${c.periodo}`)),
    actividades: live.actividades
      .map((a) => ({
        codigo: a.codigo,
        objetivo_codigo: a.objetivo_codigo,
        nombre: a.nombre,
        semana_inicio: a.semana_inicio,
        semana_fin: a.semana_fin,
        peso: decimal(a.peso),
        ...(a.peso_manual !== undefined ? { peso_manual: a.peso_manual } : {}),
      }))
      .sort(byKey((a) => a.codigo)),
    entregables: live.entregables
      .map((e) => ({
        codigo: e.codigo,
        actividad_codigo: e.actividad_codigo,
        descripcion: e.descripcion,
        cantidad_meta: decimal(e.cantidad_meta),
        unidad: e.unidad,
      }))
      .sort(byKey((e) => e.codigo)),
    indicadores: live.indicadores
      .map((i) => ({
        codigo: i.codigo,
        objetivo_codigo: i.objetivo_codigo,
        nombre: i.nombre,
        meta: decimal(i.meta),
        unidad: i.unidad,
        linea_base: i.linea_base === null ? null : decimal(i.linea_base),
      }))
      .sort(byKey((i) => i.codigo)),
  }
}

export type Diferencia = {
  elemento:
    | "proyecto"
    | "presupuesto"
    | "programacion"
    | "objetivo"
    | "actividad"
    | "entregable"
    | "indicador"
    | "linea"
    | "municipio"
  clave: string
  campo: string
  desde: string | null
  hasta: string | null
}

/** Element order of a diff. 3.14 T1 adds objetivo (before the activities that hang from it), linea and municipio. */
export const ELEMENTO_ORDEN: Record<Diferencia["elemento"], number> = {
  proyecto: 0,
  presupuesto: 1,
  programacion: 2,
  objetivo: 3,
  actividad: 4,
  entregable: 5,
  indicador: 6,
  linea: 7,
  municipio: 8,
}

export type Fila = Record<string, string | number | boolean | null>

export const texto = (value: string | number | boolean | null): string | null => (value === null ? null : String(value))

const index = <T extends Fila>(rows: readonly T[], key: (row: T) => string) =>
  new Map<string, Fila>(rows.map((row) => [key(row), row]))

const estructura = (s: Snapshot): EstructuraV2 | null => (s.schema === 2 ? s : null)

/**
 * Every element of a snapshot as rows keyed by their business key, with the fields a diff compares.
 * `filas` is null when the snapshot did not record the element (a v1 snapshot has no objetivos,
 * líneas or municipios): such an element is not compared, so a v1 against a v2 never reads as an add.
 */
export const ELEMENTOS: readonly {
  elemento: Diferencia["elemento"]
  campos: readonly string[]
  filas: (s: Snapshot) => ReadonlyMap<string, Fila> | null
}[] = [
  {
    elemento: "proyecto",
    campos: ["valor_total", "fecha_inicio", "fecha_fin", "beneficiarios_meta"],
    filas: (s) => new Map<string, Fila>([["proyecto", s.proyecto]]),
  },
  // T11: one rubro can have a line per activity, so budget and programming are compared per line
  // (`ACT|RUBRO`); a version saved before T10 has no `codigo_linea` and keeps the rubro code.
  { elemento: "presupuesto", campos: ["rubro_nombre", "asignado"], filas: (s) => index(s.presupuesto, (r) => claveLinea(r) ?? "") },
  {
    elemento: "programacion",
    campos: ["valor"],
    filas: (s) => index(s.programacion, (c) => `${claveLinea(c) ?? ""}|${c.periodo}`),
  },
  { elemento: "objetivo", campos: ["descripcion"], filas: (s) => mapOrNull(estructura(s)?.objetivos, (o) => o.codigo) },
  {
    elemento: "actividad",
    campos: ["objetivo_codigo", "nombre", "semana_inicio", "semana_fin", "peso"],
    filas: (s) => index(s.actividades, (x) => x.codigo),
  },
  {
    elemento: "entregable",
    campos: ["actividad_codigo", "descripcion", "cantidad_meta", "unidad"],
    filas: (s) => index(s.entregables, (x) => x.codigo),
  },
  {
    elemento: "indicador",
    campos: ["objetivo_codigo", "nombre", "meta", "unidad", "linea_base"],
    filas: (s) => index(s.indicadores, (x) => x.codigo),
  },
  { elemento: "linea", campos: ["principal"], filas: (s) => mapOrNull(estructura(s)?.lineas, (l) => l.codigo) },
  { elemento: "municipio", campos: [], filas: (s) => mapOrNull(estructura(s)?.municipios, claveMunicipio) },
]

function mapOrNull<T extends Fila>(rows: readonly T[] | undefined, key: (row: T) => string) {
  return rows === undefined ? null : index(rows, key)
}

function compareRows(
  elemento: Diferencia["elemento"],
  campos: readonly string[],
  a: ReadonlyMap<string, Fila>,
  b: ReadonlyMap<string, Fila>,
): Diferencia[] {
  const out: Diferencia[] = []
  const claves = [...new Set([...a.keys(), ...b.keys()])].sort()
  for (const clave of claves) {
    const antes = a.get(clave)
    const despues = b.get(clave)
    if (!antes || !despues) {
      out.push({
        elemento,
        clave,
        campo: "existencia",
        desde: antes ? "presente" : null,
        hasta: despues ? "presente" : null,
      })
      continue
    }
    for (const campo of campos) {
      if (antes[campo] !== despues[campo]) {
        out.push({ elemento, clave, campo, desde: texto(antes[campo]), hasta: texto(despues[campo]) })
      }
    }
  }
  return out
}

/**
 * Differences from `a` to `b`, ordered by (elemento, clave, campo). Add/remove -> campo "existencia".
 * 3.14 T1: either side may be v1 or v2; an element only one of them recorded is not compared.
 */
export function diffSnapshots(a: Snapshot, b: Snapshot): Diferencia[] {
  // ELEMENTOS is already in ELEMENTO_ORDEN and each comparison is grouped per key.
  return ELEMENTOS.flatMap(({ elemento, campos, filas }) => {
    const antes = filas(a)
    const despues = filas(b)
    return antes === null || despues === null ? [] : compareRows(elemento, campos, antes, despues)
  })
}
