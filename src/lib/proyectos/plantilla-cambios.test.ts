import { describe, expect, it } from "vitest"
import { aplicarPlan, planDeCambios, resumenPlan, type CambioPlan } from "./plantilla-cambios"
import { buildSnapshot, type LiveProyecto, type SnapshotV2 } from "./versiones"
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

/** A v2 snapshot of a live model that carries the structure. */
const v2 = (l: LiveProyecto): SnapshotV2 => {
  const s = buildSnapshot(l)
  if (s.schema !== 2) throw new Error("fixture without structure")
  return s
}

/** The project before, the project as the change leaves it, and the plan between them. */
const caso = (cambiar: (l: LiveProyecto) => void) => {
  const despues = live()
  cambiar(despues)
  const antes = v2(live())
  const objetivo = v2(despues)
  return { antes, despues: objetivo, plan: planDeCambios(antes, objetivo) }
}

describe("aplicarPlan (3.14 T2)", () => {
  it("an empty plan returns the project as it is", () => {
    const antes = v2(live())
    expect(aplicarPlan(antes, [])).toEqual(antes)
  })

  it("crear: adds the row, typed and in snapshot order", () => {
    const { antes, despues, plan } = caso((l) => {
      l.actividades.push({ codigo: "1.0", objetivo_codigo: "OE1", nombre: "Feria", semana_inicio: 5, semana_fin: 6, peso: "2" })
    })
    const resultado = aplicarPlan(antes, plan)
    expect(resultado).toEqual(despues)
    expect(resultado.actividades[0]).toEqual({ codigo: "1.0", objetivo_codigo: "OE1", nombre: "Feria", semana_inicio: 5, semana_fin: 6, peso: "2" })
  })

  it("actualizar: changes only the named fields and keeps the rest of the row", () => {
    const { antes, despues, plan } = caso((l) => {
      const a = l.actividades.find((x) => x.codigo === "1.4")!
      a.semana_fin = 7
      a.nombre = "Entrega final"
      l.proyecto.beneficiarios_meta = null
      l.lineas![0]!.principal = false
    })
    const resultado = aplicarPlan(antes, plan)
    expect(resultado).toEqual(despues)
    expect(resultado.actividades.find((a) => a.codigo === "1.4")).toEqual({
      codigo: "1.4",
      objetivo_codigo: "OE1",
      nombre: "Entrega final",
      semana_inicio: 3,
      semana_fin: 7,
      peso: "4",
      peso_manual: false,
    })
    expect(resultado.proyecto.beneficiarios_meta).toBeNull()
    expect(resultado.lineas).toEqual([{ codigo: "LE01", principal: false }])
  })

  it("quitar: removes the row", () => {
    const { antes, despues, plan } = caso((l) => (l.entregables = l.entregables.filter((e) => e.codigo !== "1.3-E2")))
    const resultado = aplicarPlan(antes, plan)
    expect(resultado).toEqual(despues)
    expect(resultado.entregables.map((e) => e.codigo)).not.toContain("1.3-E2")
  })

  it("a chain that creates, updates and removes across every element yields exactly the template's project", () => {
    const { antes, despues, plan } = caso((l) => {
      l.proyecto.valor_total = "177361000"
      l.proyecto.fecha_fin = "2027-02-26"
      l.presupuesto.push({ rubro_codigo: "R14", codigo_linea: "1.1|R14", rubro_nombre: "Otros", asignado: "1000" })
      l.programacion.push({ rubro_codigo: "R14", codigo_linea: "1.1|R14", periodo: "2026-10", valor: "1000" })
      l.presupuesto = l.presupuesto.filter((r) => r.rubro_codigo !== "R01")
      l.programacion = l.programacion.filter((c) => c.rubro_codigo !== "R01")
      l.objetivos!.push({ codigo: "OE2", descripcion: "Comercializar" })
      l.objetivos![0]!.descripcion = "Otra descripción"
      l.actividades = l.actividades.filter((a) => a.codigo !== "1.1")
      l.entregables = l.entregables.filter((e) => !e.actividad_codigo.startsWith("1.1"))
      l.actividades.push({ codigo: "2.1", objetivo_codigo: "OE2", nombre: "Rueda de negocios", semana_inicio: 4, semana_fin: 5, peso: "2" })
      l.entregables.push({ codigo: "2.1-E1", actividad_codigo: "2.1", descripcion: "Acta", cantidad_meta: "1.50", unidad: "Acta" })
      l.indicadores.find((i) => i.codigo === "IND-02")!.meta = "61"
      l.indicadores.push({ codigo: "IND-03", objetivo_codigo: "OE2", nombre: "Ventas", meta: "10", unidad: "Ventas", linea_base: null })
      l.lineas = [{ codigo: "LE02", principal: true }]
      l.municipios = [{ nombre: "Villamaría", departamento: "Caldas" }]
    })
    expect(new Set(plan.map((c) => c.accion))).toEqual(new Set(["crear", "actualizar", "quitar"]))
    expect(aplicarPlan(antes, plan)).toEqual(despues)
  })

  it("does not mutate the project nor the plan it is given", () => {
    const { antes, plan } = caso((l) => {
      l.actividades = l.actividades.filter((a) => a.codigo !== "1.2")
      l.indicadores.find((i) => i.codigo === "IND-01")!.meta = "31"
      l.objetivos!.push({ codigo: "OE2", descripcion: "Nuevo" })
    })
    const copiaAntes = structuredClone(antes)
    const copiaPlan = structuredClone(plan)
    aplicarPlan(antes, plan)
    expect(antes).toEqual(copiaAntes)
    expect(plan).toEqual(copiaPlan)
  })

  it("is deterministic: the same plan applied twice gives the same JSON", () => {
    const { antes, plan } = caso((l) => l.municipios!.push({ nombre: "Aranzazu", departamento: "Caldas" }))
    expect(JSON.stringify(aplicarPlan(antes, plan))).toBe(JSON.stringify(aplicarPlan(antes, plan)))
  })

  describe("refuses an operation that does not fit the project", () => {
    const antes = () => v2(live())

    it("quitar of a key that is not there", () => {
      const plan: CambioPlan[] = [{ elemento: "actividad", clave: "9.9", accion: "quitar", antes: { codigo: "9.9" }, despues: null }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El plan quita actividad «9.9», que no está en el proyecto.")
    })

    it("actualizar of a key that is not there", () => {
      const plan: CambioPlan[] = [{ elemento: "indicador", clave: "IND-09", accion: "actualizar", antes: { meta: "1" }, despues: { meta: "2" } }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El plan actualiza indicador «IND-09», que no está en el proyecto.")
    })

    it("crear of a key that already exists", () => {
      const plan: CambioPlan[] = [
        { elemento: "objetivo", clave: "OE1", accion: "crear", antes: null, despues: { codigo: "OE1", descripcion: "Repetido" } },
      ]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El plan crea objetivo «OE1», que ya está en el proyecto.")
    })

    it("crear that misses a field of the row", () => {
      const plan: CambioPlan[] = [{ elemento: "objetivo", clave: "OE2", accion: "crear", antes: null, despues: { codigo: "OE2" } }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("Falta el campo «descripcion» de objetivo «OE2» en el plan.")
    })

    it("a field the row does not have", () => {
      const plan: CambioPlan[] = [{ elemento: "actividad", clave: "1.1", accion: "actualizar", antes: { color: "rojo" }, despues: { color: "azul" } }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El campo «color» no existe en actividad «1.1».")
    })

    it("a week that is not a whole number", () => {
      const plan: CambioPlan[] = [{ elemento: "actividad", clave: "1.1", accion: "actualizar", antes: { semana_fin: "1" }, despues: { semana_fin: "1.5" } }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El campo «semana_fin» de actividad «1.1» no es un número entero: «1.5».")
    })

    it("a row whose key would change", () => {
      const plan: CambioPlan[] = [{ elemento: "objetivo", clave: "OE1", accion: "actualizar", antes: { codigo: "OE1" }, despues: { codigo: "OE9" } }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El plan cambia la clave de objetivo «OE1» a «OE9».")
    })

    it("creating or removing the project header", () => {
      const plan: CambioPlan[] = [{ elemento: "proyecto", clave: "proyecto", accion: "quitar", antes: {}, despues: null }]
      expect(() => aplicarPlan(antes(), plan)).toThrow("El encabezado del proyecto solo se actualiza: el plan no puede crearlo ni quitarlo.")
    })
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
