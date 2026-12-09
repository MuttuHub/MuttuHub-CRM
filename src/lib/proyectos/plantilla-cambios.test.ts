import { describe, expect, it } from "vitest"
import { planDeCambios, resumenPlan, type CambioPlan } from "./plantilla-cambios"
import { buildSnapshot, type LiveProyecto } from "./versiones"
import { liveF_V1 } from "./__fixtures__/versiones"

/** The live project with the 3.14 structure (objetivos, líneas, municipios) the v2 snapshot freezes. */
const live = (): LiveProyecto => ({
  ...liveF_V1(),
  objetivos: [{ codigo: "OE1", descripcion: "Fortalecer las unidades productivas" }],
  lineas: [{ codigo: "LE01", principal: true }],
  municipios: [{ nombre: "Manizales", departamento: "Caldas" }],
})

const plan = (cambiar: (l: LiveProyecto) => void): CambioPlan[] => {
  const despues = live()
  cambiar(despues)
  return planDeCambios(buildSnapshot(live()), buildSnapshot(despues))
}

describe("planDeCambios", () => {
  it("returns no operations when the template leaves the project as it is", () => {
    expect(planDeCambios(buildSnapshot(live()), buildSnapshot(live()))).toEqual([])
  })

  it("crear: a new activity carries its whole row as despues and no antes", () => {
    expect(
      plan((l) => {
        l.actividades.push({ codigo: "1.5", objetivo_codigo: "OE1", nombre: "Feria", semana_inicio: 5, semana_fin: 6, peso: "2.00" })
      }),
    ).toEqual([
      {
        elemento: "actividad",
        clave: "1.5",
        accion: "crear",
        antes: null,
        despues: { codigo: "1.5", objetivo_codigo: "OE1", nombre: "Feria", semana_inicio: "5", semana_fin: "6", peso: "2" },
      },
    ])
  })

  it("actualizar: only the changed fields, before and after, as plain text", () => {
    expect(
      plan((l) => {
        const a = l.actividades.find((x) => x.codigo === "1.4")!
        a.semana_fin = 7
        a.nombre = "Entrega final"
      }),
    ).toEqual([
      {
        elemento: "actividad",
        clave: "1.4",
        accion: "actualizar",
        antes: { nombre: "Entrega de dotación y certificación", semana_fin: "6" },
        despues: { nombre: "Entrega final", semana_fin: "7" },
      },
    ])
  })

  it("quitar: a removed deliverable carries its whole row as antes and no despues", () => {
    expect(plan((l) => (l.entregables = l.entregables.filter((e) => e.codigo !== "1.3-E2")))).toEqual([
      {
        elemento: "entregable",
        clave: "1.3-E2",
        accion: "quitar",
        antes: { codigo: "1.3-E2", actividad_codigo: "1.3", descripcion: "Estatuto del emprendimiento", cantidad_meta: "1", unidad: "Estatuto" },
        despues: null,
      },
    ])
  })

  it("proyecto: a header change is one actualizar on the key proyecto, money as decimal text", () => {
    expect(
      plan((l) => {
        l.proyecto.valor_total = "177360001"
        l.proyecto.beneficiarios_meta = null
      }),
    ).toEqual([
      {
        elemento: "proyecto",
        clave: "proyecto",
        accion: "actualizar",
        antes: { valor_total: "177360000.00", beneficiarios_meta: "500" },
        despues: { valor_total: "177360001.00", beneficiarios_meta: null },
      },
    ])
  })

  it("presupuesto and programacion: a new rubro line and its cell are created, keyed by line and line|period", () => {
    expect(
      plan((l) => {
        l.presupuesto.push({ rubro_codigo: "R14", codigo_linea: "1.1|R14", rubro_nombre: "Otros", asignado: "1000" })
        l.programacion.push({ rubro_codigo: "R14", codigo_linea: "1.1|R14", periodo: "2026-10", valor: "1000" })
      }),
    ).toEqual([
      {
        elemento: "presupuesto",
        clave: "1.1|R14",
        accion: "crear",
        antes: null,
        despues: { rubro_codigo: "R14", codigo_linea: "1.1|R14", rubro_nombre: "Otros", asignado: "1000.00" },
      },
      {
        elemento: "programacion",
        clave: "1.1|R14|2026-10",
        accion: "crear",
        antes: null,
        despues: { rubro_codigo: "R14", codigo_linea: "1.1|R14", periodo: "2026-10", valor: "1000.00" },
      },
    ])
  })

  it("objetivo: created with its description", () => {
    expect(plan((l) => l.objetivos!.push({ codigo: "OE2", descripcion: "Comercializar" }))).toEqual([
      { elemento: "objetivo", clave: "OE2", accion: "crear", antes: null, despues: { codigo: "OE2", descripcion: "Comercializar" } },
    ])
  })

  it("indicador: a changed goal and baseline", () => {
    expect(
      plan((l) => {
        const i = l.indicadores.find((x) => x.codigo === "IND-01")!
        i.meta = "31.50"
        i.linea_base = null
      }),
    ).toEqual([
      {
        elemento: "indicador",
        clave: "IND-01",
        accion: "actualizar",
        antes: { meta: "30", linea_base: "0" },
        despues: { meta: "31.5", linea_base: null },
      },
    ])
  })

  it("linea: removed by its catalog code", () => {
    expect(plan((l) => (l.lineas = []))).toEqual([
      { elemento: "linea", clave: "LE01", accion: "quitar", antes: { codigo: "LE01", principal: "true" }, despues: null },
    ])
  })

  it("municipio: created by «Nombre (Departamento)»", () => {
    expect(plan((l) => l.municipios!.push({ nombre: "Villamaría", departamento: "Caldas" }))).toEqual([
      {
        elemento: "municipio",
        clave: "Villamaría (Caldas)",
        accion: "crear",
        antes: null,
        despues: { nombre: "Villamaría", departamento: "Caldas" },
      },
    ])
  })

  it("does not plan the creation of a list the older (v1) version never recorded", () => {
    expect(planDeCambios(buildSnapshot(liveF_V1()), buildSnapshot(live()))).toEqual([])
  })

  it("orders by element, then crear < actualizar < quitar, then key, whatever the input order", () => {
    const resultado = plan((l) => {
      l.municipios = [{ nombre: "Aranzazu", departamento: "Caldas" }]
      l.actividades = l.actividades.filter((a) => a.codigo !== "1.1")
      l.entregables = l.entregables.filter((e) => !e.actividad_codigo.startsWith("1.1"))
      l.actividades.find((a) => a.codigo === "1.3")!.nombre = "Otro"
      l.actividades.push({ codigo: "1.9", objetivo_codigo: "OE2", nombre: "B", semana_inicio: 1, semana_fin: 1, peso: "1" })
      l.actividades.push({ codigo: "1.0", objetivo_codigo: "OE2", nombre: "A", semana_inicio: 1, semana_fin: 1, peso: "1" })
      l.objetivos!.push({ codigo: "OE2", descripcion: "Nuevo" })
    })
    expect(resultado.map((c) => `${c.elemento}:${c.accion}:${c.clave}`)).toEqual([
      "objetivo:crear:OE2",
      "actividad:crear:1.0",
      "actividad:crear:1.9",
      "actividad:actualizar:1.3",
      "actividad:quitar:1.1",
      "entregable:quitar:1.1-E1",
      "entregable:quitar:1.1-E2",
      "municipio:crear:Aranzazu (Caldas)",
      "municipio:quitar:Manizales (Caldas)",
    ])
  })
})

describe("resumenPlan", () => {
  it("counts operations per action and per element, elements in plan order", () => {
    const resultado = plan((l) => {
      l.actividades = l.actividades.filter((a) => a.codigo !== "1.1")
      l.entregables = l.entregables.filter((e) => !e.actividad_codigo.startsWith("1.1"))
      l.actividades.find((a) => a.codigo === "1.3")!.nombre = "Otro"
      l.objetivos!.push({ codigo: "OE2", descripcion: "Nuevo" })
      l.municipios!.push({ nombre: "Aranzazu", departamento: "Caldas" })
    })
    expect(resumenPlan(resultado)).toEqual({
      total: 6,
      porAccion: { crear: 2, actualizar: 1, quitar: 3 },
      porElemento: [
        { elemento: "objetivo", crear: 1, actualizar: 0, quitar: 0 },
        { elemento: "actividad", crear: 0, actualizar: 1, quitar: 1 },
        { elemento: "entregable", crear: 0, actualizar: 0, quitar: 2 },
        { elemento: "municipio", crear: 1, actualizar: 0, quitar: 0 },
      ],
    })
  })

  it("an empty plan is all zeros with no elements", () => {
    expect(resumenPlan([])).toEqual({ total: 0, porAccion: { crear: 0, actualizar: 0, quitar: 0 }, porElemento: [] })
  })
})
