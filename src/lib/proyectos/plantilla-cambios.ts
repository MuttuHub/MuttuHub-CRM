// 3.14 T1 (S1): the plan of a template uploaded to a project in execution. A pure translation of
// `diffSnapshots` (the only comparison) between the project as it is and the project as the template
// leaves it into explicit operations: create, update or remove one row of one element. The approval
// (T3) applies it; the UI and the request detail show it. Framework- and DB-free.

import {
  ELEMENTO_ORDEN,
  ELEMENTOS,
  buildSnapshot,
  diffSnapshots,
  texto,
  type Diferencia,
  type Fila,
  type Snapshot,
  type SnapshotV2,
} from "./versiones"

type AccionPlan = "crear" | "actualizar" | "quitar"

/** Field -> value as plain text (money and quantities as the snapshot's decimal text). */
type ValoresPlan = Record<string, string | null>

export type CambioPlan = {
  elemento: Diferencia["elemento"]
  clave: string
  accion: AccionPlan
  /** `crear`: null. `actualizar`: the changed fields before. `quitar`: the whole row removed. */
  antes: ValoresPlan | null
  /** `crear`: the whole row created. `actualizar`: the changed fields after. `quitar`: null. */
  despues: ValoresPlan | null
}

const ACCION_ORDEN: Record<AccionPlan, number> = { crear: 0, actualizar: 1, quitar: 2 }

const valores = (fila: Fila): ValoresPlan =>
  Object.fromEntries(Object.entries(fila).map(([campo, valor]) => [campo, texto(valor)]))

function filaDe(snapshot: Snapshot, elemento: Diferencia["elemento"], clave: string): Fila {
  const fila = ELEMENTOS.find((e) => e.elemento === elemento)?.filas(snapshot)?.get(clave)
  // diffSnapshots only reports existencia for a key one side holds, so this never fires.
  if (!fila) throw new Error(`La fila ${elemento} ${clave} no está en la versión.`)
  return fila
}

/**
 * The operations that take `antes` to `despues`, ordered by element, then crear < actualizar < quitar,
 * then key. An element only one of the snapshots recorded (v1 has no objetivos, líneas or
 * municipios) yields no operation, exactly as in `diffSnapshots`.
 */
export function planDeCambios(antes: Snapshot, despues: Snapshot): CambioPlan[] {
  const porFila = new Map<string, CambioPlan>()
  for (const d of diffSnapshots(antes, despues)) {
    const id = `${d.elemento}\u0000${d.clave}`
    if (d.campo === "existencia") {
      porFila.set(
        id,
        d.desde === null
          ? { elemento: d.elemento, clave: d.clave, accion: "crear", antes: null, despues: valores(filaDe(despues, d.elemento, d.clave)) }
          : { elemento: d.elemento, clave: d.clave, accion: "quitar", antes: valores(filaDe(antes, d.elemento, d.clave)), despues: null },
      )
      continue
    }
    const cambio = porFila.get(id) ?? { elemento: d.elemento, clave: d.clave, accion: "actualizar", antes: {}, despues: {} }
    cambio.antes![d.campo] = d.desde
    cambio.despues![d.campo] = d.hasta
    porFila.set(id, cambio)
  }
  return [...porFila.values()].sort(
    (x, y) =>
      ELEMENTO_ORDEN[x.elemento] - ELEMENTO_ORDEN[y.elemento] ||
      ACCION_ORDEN[x.accion] - ACCION_ORDEN[y.accion] ||
      (x.clave < y.clave ? -1 : x.clave > y.clave ? 1 : 0),
  )
}

// ---------------------------------------------------------------------------
// 3.14 T2: applying a plan. The shared core of the request (what the template leaves) and of the
// approval (T3: what the approval must produce). Pure: no database, no request concepts.
// ---------------------------------------------------------------------------

type SnapshotRows = Omit<SnapshotV2, "schema" | "proyecto">

/** Reads one field of a plan row back to its snapshot type; `previo` is the current value on an update. */
class LectorFila {
  constructor(
    private readonly elemento: Diferencia["elemento"],
    private readonly clave: string,
    private readonly valores: ValoresPlan,
  ) {}

  private crudo(campo: string, previo: string | number | boolean | null | undefined): string | null | undefined {
    if (Object.prototype.hasOwnProperty.call(this.valores, campo)) return this.valores[campo]
    if (previo === undefined) return undefined
    return texto(previo)
  }

  private falta(campo: string): Error {
    return new Error(`Falta el campo «${campo}» de ${this.elemento} «${this.clave}» en el plan.`)
  }

  texto(campo: string, previo?: string): string {
    const valor = this.crudo(campo, previo)
    if (valor === undefined || valor === null) throw this.falta(campo)
    return valor
  }

  textoONulo(campo: string, previo?: string | null): string | null {
    const valor = this.crudo(campo, previo)
    if (valor === undefined) throw this.falta(campo)
    return valor
  }

  /** Optional on the row (a v1 budget line has no `codigo_linea`): absent stays absent. */
  textoOpcional(campo: string, previo?: string): string | undefined {
    const valor = this.crudo(campo, previo)
    return valor === null ? undefined : valor
  }

  entero(campo: string, previo?: number): number {
    const valor = this.enteroONulo(campo, previo)
    if (valor === null) throw this.falta(campo)
    return valor
  }

  enteroONulo(campo: string, previo?: number | null): number | null {
    const valor = this.crudo(campo, previo)
    if (valor === undefined) throw this.falta(campo)
    if (valor === null) return null
    if (!/^-?\d+$/.test(valor)) {
      throw new Error(`El campo «${campo}» de ${this.elemento} «${this.clave}» no es un número entero: «${valor}».`)
    }
    return Number(valor)
  }

  booleano(campo: string, previo?: boolean): boolean {
    const valor = this.booleanoOpcional(campo, previo)
    if (valor === undefined) throw this.falta(campo)
    return valor
  }

  booleanoOpcional(campo: string, previo?: boolean): boolean | undefined {
    const valor = this.crudo(campo, previo)
    if (valor === undefined || valor === null) return undefined
    if (valor !== "true" && valor !== "false") {
      throw new Error(`El campo «${campo}» de ${this.elemento} «${this.clave}» no es verdadero ni falso: «${valor}».`)
    }
    return valor === "true"
  }
}

/** One list of the snapshot: how a row is keyed, which fields it has, and how a plan row reads into it. */
type Tabla<T> = {
  campos: readonly string[]
  clave: (fila: T) => string
  leer: (lector: LectorFila, previa?: T) => T
}

const claveLineaPlan = (fila: { rubro_codigo: string; codigo_linea?: string }) => fila.codigo_linea ?? fila.rubro_codigo

const TABLAS: { [K in keyof SnapshotRows]: Tabla<SnapshotRows[K][number]> } = {
  presupuesto: {
    campos: ["rubro_codigo", "codigo_linea", "rubro_nombre", "asignado"],
    clave: claveLineaPlan,
    leer: (l, p) => {
      const codigoLinea = l.textoOpcional("codigo_linea", p?.codigo_linea)
      return {
        rubro_codigo: l.texto("rubro_codigo", p?.rubro_codigo),
        ...(codigoLinea === undefined ? {} : { codigo_linea: codigoLinea }),
        rubro_nombre: l.texto("rubro_nombre", p?.rubro_nombre),
        asignado: l.texto("asignado", p?.asignado),
      }
    },
  },
  programacion: {
    campos: ["rubro_codigo", "codigo_linea", "periodo", "valor"],
    clave: (c) => `${claveLineaPlan(c)}|${c.periodo}`,
    leer: (l, p) => {
      const codigoLinea = l.textoOpcional("codigo_linea", p?.codigo_linea)
      return {
        rubro_codigo: l.texto("rubro_codigo", p?.rubro_codigo),
        ...(codigoLinea === undefined ? {} : { codigo_linea: codigoLinea }),
        periodo: l.texto("periodo", p?.periodo),
        valor: l.texto("valor", p?.valor),
      }
    },
  },
  objetivos: {
    campos: ["codigo", "descripcion"],
    clave: (o) => o.codigo,
    leer: (l, p) => ({ codigo: l.texto("codigo", p?.codigo), descripcion: l.texto("descripcion", p?.descripcion) }),
  },
  actividades: {
    campos: ["codigo", "objetivo_codigo", "nombre", "semana_inicio", "semana_fin", "peso", "peso_manual"],
    clave: (a) => a.codigo,
    leer: (l, p) => {
      const pesoManual = l.booleanoOpcional("peso_manual", p?.peso_manual)
      return {
        codigo: l.texto("codigo", p?.codigo),
        objetivo_codigo: l.texto("objetivo_codigo", p?.objetivo_codigo),
        nombre: l.texto("nombre", p?.nombre),
        semana_inicio: l.entero("semana_inicio", p?.semana_inicio),
        semana_fin: l.entero("semana_fin", p?.semana_fin),
        peso: l.texto("peso", p?.peso),
        ...(pesoManual === undefined ? {} : { peso_manual: pesoManual }),
      }
    },
  },
  entregables: {
    campos: ["codigo", "actividad_codigo", "descripcion", "cantidad_meta", "unidad"],
    clave: (e) => e.codigo,
    leer: (l, p) => ({
      codigo: l.texto("codigo", p?.codigo),
      actividad_codigo: l.texto("actividad_codigo", p?.actividad_codigo),
      descripcion: l.texto("descripcion", p?.descripcion),
      cantidad_meta: l.texto("cantidad_meta", p?.cantidad_meta),
      unidad: l.texto("unidad", p?.unidad),
    }),
  },
  indicadores: {
    campos: ["codigo", "objetivo_codigo", "nombre", "meta", "unidad", "linea_base"],
    clave: (i) => i.codigo,
    leer: (l, p) => ({
      codigo: l.texto("codigo", p?.codigo),
      objetivo_codigo: l.texto("objetivo_codigo", p?.objetivo_codigo),
      nombre: l.texto("nombre", p?.nombre),
      meta: l.texto("meta", p?.meta),
      unidad: l.texto("unidad", p?.unidad),
      linea_base: l.textoONulo("linea_base", p === undefined ? undefined : p.linea_base),
    }),
  },
  lineas: {
    campos: ["codigo", "principal"],
    clave: (x) => x.codigo,
    leer: (l, p) => ({ codigo: l.texto("codigo", p?.codigo), principal: l.booleano("principal", p?.principal) }),
  },
  municipios: {
    campos: ["nombre", "departamento"],
    clave: (m) => `${m.nombre} (${m.departamento})`,
    leer: (l, p) => ({ nombre: l.texto("nombre", p?.nombre), departamento: l.texto("departamento", p?.departamento) }),
  },
}

const CAMPOS_PROYECTO = ["valor_total", "fecha_inicio", "fecha_fin", "beneficiarios_meta"] as const

function exigirCampos(cambio: CambioPlan, valores: ValoresPlan, campos: readonly string[]): void {
  for (const campo of Object.keys(valores)) {
    if (!campos.includes(campo)) throw new Error(`El campo «${campo}» no existe en ${cambio.elemento} «${cambio.clave}».`)
  }
}

function valoresDe(cambio: CambioPlan, cual: "antes" | "despues"): ValoresPlan {
  const valores = cambio[cual]
  if (valores === null) throw new Error(`El plan ${cambio.accion === "crear" ? "crea" : "actualiza"} ${cambio.elemento} «${cambio.clave}» sin valores.`)
  return valores
}

/** Applies the plan's operations on one list, keyed like the diff keys it, and returns the new list. */
function aplicarLista<T>(filas: readonly T[], tabla: Tabla<T>, cambios: readonly CambioPlan[]): T[] {
  const porClave = new Map(filas.map((fila) => [tabla.clave(fila), fila]))
  for (const cambio of cambios) {
    const actual = porClave.get(cambio.clave)
    if (cambio.accion === "crear") {
      if (actual !== undefined) throw new Error(`El plan crea ${cambio.elemento} «${cambio.clave}», que ya está en el proyecto.`)
      const valores = valoresDe(cambio, "despues")
      exigirCampos(cambio, valores, tabla.campos)
      porClave.set(cambio.clave, conClave(tabla, cambio, tabla.leer(new LectorFila(cambio.elemento, cambio.clave, valores))))
      continue
    }
    if (actual === undefined) {
      throw new Error(`El plan ${cambio.accion === "quitar" ? "quita" : "actualiza"} ${cambio.elemento} «${cambio.clave}», que no está en el proyecto.`)
    }
    if (cambio.accion === "quitar") {
      porClave.delete(cambio.clave)
      continue
    }
    const valores = valoresDe(cambio, "despues")
    exigirCampos(cambio, valores, tabla.campos)
    porClave.set(cambio.clave, conClave(tabla, cambio, tabla.leer(new LectorFila(cambio.elemento, cambio.clave, valores), actual)))
  }
  return [...porClave.values()]
}

/** A created or updated row must still answer to the key the plan names (the key is not editable). */
function conClave<T>(tabla: Tabla<T>, cambio: CambioPlan, fila: T): T {
  if (tabla.clave(fila) !== cambio.clave) {
    throw new Error(`El plan cambia la clave de ${cambio.elemento} «${cambio.clave}» a «${tabla.clave(fila)}».`)
  }
  return fila
}

function aplicarProyecto(proyecto: SnapshotV2["proyecto"], cambios: readonly CambioPlan[]): SnapshotV2["proyecto"] {
  let resultado = proyecto
  for (const cambio of cambios) {
    if (cambio.accion !== "actualizar" || cambio.clave !== "proyecto") {
      throw new Error("El encabezado del proyecto solo se actualiza: el plan no puede crearlo ni quitarlo.")
    }
    const valores = valoresDe(cambio, "despues")
    exigirCampos(cambio, valores, CAMPOS_PROYECTO)
    const l = new LectorFila(cambio.elemento, cambio.clave, valores)
    resultado = {
      valor_total: l.texto("valor_total", resultado.valor_total),
      fecha_inicio: l.texto("fecha_inicio", resultado.fecha_inicio),
      fecha_fin: l.texto("fecha_fin", resultado.fecha_fin),
      beneficiarios_meta: l.enteroONulo("beneficiarios_meta", resultado.beneficiarios_meta),
    }
  }
  return resultado
}

/**
 * 3.14 T2: the project as `antes` is left by `plan`. Deterministic and pure: `antes` and `plan` are not
 * mutated, and the result goes through `buildSnapshot`, so it is ordered and normalized exactly like a
 * snapshot of the live tables (applying `planDeCambios(a, b)` to `a` yields `b`). Fails loudly when an
 * operation does not fit the project: removing or updating a key that is not there, creating one that
 * already is, or a value that does not read back to its field.
 */
export function aplicarPlan(antes: SnapshotV2, plan: readonly CambioPlan[]): SnapshotV2 {
  const de = (elemento: Diferencia["elemento"]) => plan.filter((cambio) => cambio.elemento === elemento)
  return buildSnapshot({
    proyecto: aplicarProyecto(antes.proyecto, de("proyecto")),
    presupuesto: aplicarLista(antes.presupuesto, TABLAS.presupuesto, de("presupuesto")),
    programacion: aplicarLista(antes.programacion, TABLAS.programacion, de("programacion")),
    actividades: aplicarLista(antes.actividades, TABLAS.actividades, de("actividad")),
    entregables: aplicarLista(antes.entregables, TABLAS.entregables, de("entregable")),
    indicadores: aplicarLista(antes.indicadores, TABLAS.indicadores, de("indicador")),
    objetivos: aplicarLista(antes.objetivos, TABLAS.objetivos, de("objetivo")),
    lineas: aplicarLista(antes.lineas, TABLAS.lineas, de("linea")),
    municipios: aplicarLista(antes.municipios, TABLAS.municipios, de("municipio")),
  })
}

type ConteoAcciones = Record<AccionPlan, number>

export type ResumenPlan = {
  total: number
  porAccion: ConteoAcciones
  /** Only the elements the plan touches, in plan order. */
  porElemento: ({ elemento: Diferencia["elemento"] } & ConteoAcciones)[]
}

/** Operation counts per action and per element, for the upload screen and the request detail. */
export function resumenPlan(plan: readonly CambioPlan[]): ResumenPlan {
  const porAccion: ConteoAcciones = { crear: 0, actualizar: 0, quitar: 0 }
  const porElemento = new Map<Diferencia["elemento"], { elemento: Diferencia["elemento"] } & ConteoAcciones>()
  for (const cambio of plan) {
    porAccion[cambio.accion] += 1
    const fila = porElemento.get(cambio.elemento) ?? { elemento: cambio.elemento, crear: 0, actualizar: 0, quitar: 0 }
    fila[cambio.accion] += 1
    porElemento.set(cambio.elemento, fila)
  }
  return {
    total: plan.length,
    porAccion,
    porElemento: [...porElemento.values()].sort((a, b) => ELEMENTO_ORDEN[a.elemento] - ELEMENTO_ORDEN[b.elemento]),
  }
}
