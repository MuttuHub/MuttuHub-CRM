// 3.14 T1 (S1): the plan of a template uploaded to a project in execution. A pure translation of
// `diffSnapshots` (the only comparison) between the project as it is and the project as the template
// leaves it into explicit operations: create, update or remove one row of one element. The approval
// (T3) applies it; the UI and the request detail show it. Framework- and DB-free.

import { ELEMENTO_ORDEN, ELEMENTOS, diffSnapshots, texto, type Diferencia, type Fila, type Snapshot } from "./versiones"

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
