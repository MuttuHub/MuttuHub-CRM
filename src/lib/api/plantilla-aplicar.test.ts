// @vitest-environment node
// 3.14 T3 (S1): the executor of an approved PLANTILLA plan against a recording transaction client. Pins the write
// order (removals children first, creations parents first, then updates), the counts it reports, and that a created
// budget line reuses the project's $0 row or the one left on a soft-deleted activity of the same code, exactly as the
// BORRADOR import does (`fusionarLineas`), instead of inserting a duplicate.

import { describe, expect, it, vi } from "vitest";
import { planDeCambios } from "@/lib/proyectos/plantilla-cambios";
import { operacionesDePlan } from "@/lib/proyectos/plantilla-plan";
import { buildSnapshot, type EstructuraV2, type LiveProyecto } from "@/lib/proyectos/versiones";
import { aplicarOperacionesPlantilla } from "./plantilla-aplicar";

type Vivo = LiveProyecto & EstructuraV2;

const decimal = (valor: string) => ({ toString: () => valor });

/** The project's rows as the executor reads them: two objectives, two activities, one live line at $0. */
const FILAS = {
  objetivos: [
    { id: "o1", codigo: "OE1", descripcion: "Fortalecer", orden: 1 },
    { id: "o2", codigo: "OE2", descripcion: "Comercializar", orden: 2 },
  ],
  actividades: [
    { id: "a11", codigo: "1.1", objetivo_id: "o1", tipo: "NORMAL", nombre: "Diagnóstico", semana_inicio: 1, semana_fin: 4, responsable_id: null },
    { id: "a21", codigo: "2.1", objetivo_id: "o2", tipo: "NORMAL", nombre: "Feria", semana_inicio: 1, semana_fin: 2, responsable_id: null },
  ],
  entregables: [
    { id: "e11", codigo: "1.1-E1", actividad_id: "a11", descripcion: "Informe", cantidad_meta: decimal("1"), unidad: "Informe", tipo_medio_exigido: "PDF" },
  ],
  indicadores: [
    { id: "i2", codigo: "IND-02", objetivo_id: "o2", nombre: "Ventas", meta: decimal("5"), unidad: "Ventas", linea_base: null },
  ],
  lineas: [
    { id: "l-r01", actividad_id: "a11", monto_proyectado_cop: decimal("600"), actividad: { codigo: "1.1", deleted_at: null }, rubro: { codigo: "R01" } },
    // A $0 line the loader leaves out of the snapshot: a created 1.1|R03 must land here.
    { id: "l-r03-cero", actividad_id: "a11", monto_proyectado_cop: decimal("0"), actividad: { codigo: "1.1", deleted_at: null }, rubro: { codigo: "R03" } },
    // A line still on activity 1.2, soft-deleted long ago: a created 1.2|R02 must be re-pointed here.
    {
      id: "l-r02-borrada",
      actividad_id: "a12-vieja",
      monto_proyectado_cop: decimal("0"),
      actividad: { codigo: "1.2", deleted_at: new Date("2026-01-01T00:00:00.000Z") },
      rubro: { codigo: "R02" },
    },
  ],
};

const vivo = (): Vivo => ({
  proyecto: { valor_total: "600", fecha_inicio: "2027-01-04", fecha_fin: "2027-03-26", beneficiarios_meta: 50 },
  objetivos: [
    { codigo: "OE1", descripcion: "Fortalecer" },
    { codigo: "OE2", descripcion: "Comercializar" },
  ],
  actividades: [
    { codigo: "1.1", objetivo_codigo: "OE1", nombre: "Diagnóstico", semana_inicio: 1, semana_fin: 4, peso: "4" },
    { codigo: "2.1", objetivo_codigo: "OE2", nombre: "Feria", semana_inicio: 1, semana_fin: 2, peso: "2" },
  ],
  entregables: [{ codigo: "1.1-E1", actividad_codigo: "1.1", descripcion: "Informe", cantidad_meta: "1", unidad: "Informe" }],
  indicadores: [{ codigo: "IND-02", objetivo_codigo: "OE2", nombre: "Ventas", meta: "5", unidad: "Ventas", linea_base: null }],
  presupuesto: [{ rubro_codigo: "R01", codigo_linea: "1.1|R01", rubro_nombre: "Personal", asignado: "600" }],
  programacion: [{ rubro_codigo: "R01", codigo_linea: "1.1|R01", periodo: "2027-01", valor: "600" }],
  lineas: [{ codigo: "LE01", principal: true }],
  municipios: [{ nombre: "Manizales", departamento: "Caldas" }],
});

/** Removes OE2 with its activity and indicator; creates activity 1.2, two lines and their cells; edits the rest. */
const plantilla = (): Vivo => {
  const p = vivo();
  p.proyecto = { ...p.proyecto, valor_total: "1000" };
  p.objetivos = p.objetivos.filter((o) => o.codigo !== "OE2");
  p.actividades = [
    ...p.actividades.filter((a) => a.codigo !== "2.1"),
    { codigo: "1.2", objetivo_codigo: "OE1", nombre: "Formación", semana_inicio: 5, semana_fin: 8, peso: "4" },
  ];
  p.entregables = [{ ...p.entregables[0]!, descripcion: "Informe final" }];
  p.indicadores = [];
  p.presupuesto = [
    { rubro_codigo: "R01", codigo_linea: "1.1|R01", rubro_nombre: "Personal", asignado: "500" },
    { rubro_codigo: "R03", codigo_linea: "1.1|R03", rubro_nombre: "Materiales", asignado: "100" },
    { rubro_codigo: "R02", codigo_linea: "1.2|R02", rubro_nombre: "Transporte", asignado: "400" },
  ];
  p.programacion = [
    { rubro_codigo: "R01", codigo_linea: "1.1|R01", periodo: "2027-01", valor: "500" },
    { rubro_codigo: "R03", codigo_linea: "1.1|R03", periodo: "2027-02", valor: "100" },
    { rubro_codigo: "R02", codigo_linea: "1.2|R02", periodo: "2027-02", valor: "400" },
  ];
  p.lineas = [
    { codigo: "LE01", principal: true },
    { codigo: "LE02", principal: false },
  ];
  p.municipios = [{ nombre: "Chinchiná", departamento: "Caldas" }];
  return p;
};

/** A transaction client that records every write, in order, as `modelo.metodo` plus its arguments. */
function clienteGrabador() {
  const escrituras: { op: string; args: unknown }[] = [];
  const escribe =
    <T>(op: string, resultado: (args: never) => T) =>
    vi.fn(async (args: never) => {
      escrituras.push({ op, args });
      return resultado(args);
    });
  const uno = () => ({ count: 1 });
  let siguiente = 0;
  const creado = () => ({ id: `nuevo-${++siguiente}` });
  const tx = {
    objetivo: { findMany: vi.fn(async () => FILAS.objetivos), create: escribe("objetivo.create", creado), update: escribe("objetivo.update", creado), updateMany: escribe("objetivo.updateMany", uno) },
    actividad: { findMany: vi.fn(async () => FILAS.actividades), create: escribe("actividad.create", creado), update: escribe("actividad.update", creado), updateMany: escribe("actividad.updateMany", uno) },
    entregable: { findMany: vi.fn(async () => FILAS.entregables), create: escribe("entregable.create", creado), update: escribe("entregable.update", creado), updateMany: escribe("entregable.updateMany", uno) },
    indicador: { findMany: vi.fn(async () => FILAS.indicadores), create: escribe("indicador.create", creado), update: escribe("indicador.update", creado), updateMany: escribe("indicador.updateMany", uno) },
    lineaPresupuestal: {
      findMany: vi.fn(async () => FILAS.lineas),
      create: escribe("lineaPresupuestal.create", creado),
      update: escribe("lineaPresupuestal.update", creado),
    },
    programacionPeriodo: {
      deleteMany: escribe("programacionPeriodo.deleteMany", uno),
      upsert: escribe("programacionPeriodo.upsert", creado),
      updateMany: escribe("programacionPeriodo.updateMany", uno),
    },
    proyecto: {
      findUniqueOrThrow: vi.fn(async () => ({
        lineas: [{ linea_id: "le01", principal: true, linea: { codigo: "LE01" } }],
        municipios: [{ municipio_id: "mun-manizales", municipio: { nombre: "Manizales", departamento: "Caldas" } }],
      })),
      update: escribe("proyecto.update", creado),
    },
    proyectoLinea: { create: escribe("proyectoLinea.create", uno), deleteMany: escribe("proyectoLinea.deleteMany", uno), updateMany: escribe("proyectoLinea.updateMany", uno) },
    proyectoMunicipio: { create: escribe("proyectoMunicipio.create", uno), deleteMany: escribe("proyectoMunicipio.deleteMany", uno) },
    rubro: {
      findMany: vi.fn(async () => [
        { id: "rub-01", codigo: "R01" },
        { id: "rub-02", codigo: "R02" },
        { id: "rub-03", codigo: "R03" },
      ]),
    },
    lineaEstrategicaCatalogo: { findMany: vi.fn(async () => [{ id: "le02", codigo: "LE02" }]) },
    municipio: { findMany: vi.fn(async () => [{ id: "mun-chinchina", nombre: "Chinchiná", departamento: "Caldas" }]) },
  };
  return { tx, escrituras };
}

const operaciones = () => operacionesDePlan(planDeCambios(buildSnapshot(vivo()), buildSnapshot(plantilla())));

describe("aplicarOperacionesPlantilla", () => {
  it("writes removals children first, then creations parents first, then updates", async () => {
    const { tx, escrituras } = clienteGrabador();
    await aplicarOperacionesPlantilla(tx as never, "pry-1", operaciones());

    expect(escrituras.map((e) => e.op)).toEqual([
      // quitar: the indicator and the activity before their objective, the join row last.
      "indicador.updateMany",
      "actividad.updateMany",
      "objetivo.updateMany",
      "proyectoMunicipio.deleteMany",
      // crear: the activity before its line, the line before its cell; then the catalog join rows.
      "actividad.create",
      "lineaPresupuestal.update",
      "lineaPresupuestal.update",
      "programacionPeriodo.upsert",
      "programacionPeriodo.upsert",
      "proyectoLinea.create",
      "proyectoMunicipio.create",
      // actualizar: header, deliverable, line and its cell.
      "proyecto.update",
      "entregable.update",
      "lineaPresupuestal.update",
      "programacionPeriodo.upsert",
    ]);
    const soloUnaVez = (op: string) => escrituras.find((e) => e.op === op)!.args;
    expect(soloUnaVez("indicador.updateMany")).toEqual({
      where: { id: "i2", proyecto_id: "pry-1", deleted_at: null },
      data: { deleted_at: expect.any(Date) },
    });
    expect(soloUnaVez("actividad.create")).toEqual({
      data: {
        proyecto_id: "pry-1",
        codigo: "1.2",
        nombre: "Formación",
        semana_inicio: 5,
        semana_fin: 8,
        tipo: "NORMAL",
        objetivo_id: "o1",
      },
      select: { id: true },
    });
    expect(soloUnaVez("proyectoMunicipio.deleteMany")).toEqual({ where: { proyecto_id: "pry-1", municipio_id: "mun-manizales" } });
    expect(soloUnaVez("proyectoMunicipio.create")).toEqual({ data: { proyecto_id: "pry-1", municipio_id: "mun-chinchina" } });
    expect(soloUnaVez("proyectoLinea.create")).toEqual({ data: { proyecto_id: "pry-1", linea_id: "le02", principal: false } });
  });

  it("reuses the $0 row and the row on a soft-deleted activity of the same code instead of inserting a line", async () => {
    const { tx, escrituras } = clienteGrabador();
    await aplicarOperacionesPlantilla(tx as never, "pry-1", operaciones());

    expect(tx.lineaPresupuestal.create).not.toHaveBeenCalled();
    const lineas = escrituras.filter((e) => e.op === "lineaPresupuestal.update").map((e) => e.args);
    expect(lineas).toEqual([
      // 1.1|R03 on the live $0 row: only the amount moves.
      { where: { id: "l-r03-cero" }, data: { monto_proyectado_cop: expect.objectContaining({}) } },
      // 1.2|R02 on the row of the old 1.2: re-pointed at the new activity, with its amount.
      { where: { id: "l-r02-borrada" }, data: { actividad_id: "nuevo-1", monto_proyectado_cop: expect.objectContaining({}) } },
      { where: { id: "l-r01" }, data: { monto_proyectado_cop: expect.objectContaining({}) } },
    ]);
    const montos = lineas.map((args) => String((args as { data: { monto_proyectado_cop: unknown } }).data.monto_proyectado_cop));
    expect(montos).toEqual(["100", "400", "500"]);
    const celdas = escrituras.filter((e) => e.op === "programacionPeriodo.upsert").map((e) => e.args);
    expect(celdas[1]).toEqual({
      where: { linea_id_periodo: { linea_id: "l-r02-borrada", periodo: "2027-02" } },
      create: { proyecto_id: "pry-1", linea_id: "l-r02-borrada", periodo: "2027-02", valor: expect.objectContaining({}) },
      update: { valor: expect.objectContaining({}) },
    });
  });

  it("returns the counts it wrote and the ids of every row it touched", async () => {
    const { tx } = clienteGrabador();
    const { conteo, ids } = await aplicarOperacionesPlantilla(tx as never, "pry-1", operaciones());

    expect(conteo).toEqual({
      proyecto: { crear: 0, actualizar: 1, quitar: 0 },
      presupuesto: { crear: 2, actualizar: 1, quitar: 0 },
      programacion: { crear: 2, actualizar: 1, quitar: 0 },
      objetivo: { crear: 0, actualizar: 0, quitar: 1 },
      actividad: { crear: 1, actualizar: 0, quitar: 1 },
      entregable: { crear: 0, actualizar: 1, quitar: 0 },
      indicador: { crear: 0, actualizar: 0, quitar: 1 },
      linea: { crear: 1, actualizar: 0, quitar: 0 },
      municipio: { crear: 1, actualizar: 0, quitar: 1 },
    });
    expect(Object.fromEntries(ids.objetivo)).toEqual({ OE2: "o2" });
    expect(Object.fromEntries(ids.actividad)).toEqual({ "1.2": "nuevo-1", "2.1": "a21" });
    expect(Object.fromEntries(ids.linea)).toEqual({ "1.1|R01": "l-r01", "1.1|R03": "l-r03-cero", "1.2|R02": "l-r02-borrada" });
    expect(Object.fromEntries(ids.lineaEstrategica)).toEqual({ LE02: "le02" });
    expect(Object.fromEntries(ids.municipio)).toEqual({ "Chinchiná (Caldas)": "mun-chinchina", "Manizales (Caldas)": "mun-manizales" });
  });

  it("fails loudly when a removal finds nothing to write, so the caller rolls back", async () => {
    const { tx } = clienteGrabador();
    tx.indicador.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(aplicarOperacionesPlantilla(tx as never, "pry-1", operaciones())).rejects.toThrow(/IND-02/);
  });

  // A removed line is zeroed, never deleted: the (project, activity, rubro) index would refuse a second row.
  it("reuses the zeroed row when the plan removes and creates the same line key", async () => {
    const { tx, escrituras } = clienteGrabador();
    await aplicarOperacionesPlantilla(tx as never, "pry-1", [
      { accion: "quitar", elemento: "presupuesto", clave: "1.1|R01", antes: { asignado: "600" }, baja: "monto_cero" },
      {
        accion: "crear",
        elemento: "presupuesto",
        clave: "1.1|R01",
        valores: { rubro_codigo: "R01", codigo_linea: "1.1|R01", rubro_nombre: "Personal", asignado: "300" },
      },
    ]);
    expect(tx.lineaPresupuestal.create).not.toHaveBeenCalled();
    expect(escrituras.map((e) => [e.op, (e.args as { where: { id: string } }).where.id])).toEqual([
      ["lineaPresupuestal.update", "l-r01"],
      ["lineaPresupuestal.update", "l-r01"],
    ]);
  });

  it("aborts a created activity whose objective resolves to nothing, never inserting it as Transversal", async () => {
    const { tx } = clienteGrabador();
    await expect(
      aplicarOperacionesPlantilla(tx as never, "pry-1", [
        {
          accion: "crear",
          elemento: "actividad",
          clave: "9.1",
          valores: { codigo: "9.1", objetivo_codigo: "OE9", nombre: "Nueva", semana_inicio: "1", semana_fin: "2", peso: "2" },
        },
      ]),
    ).rejects.toThrow("«OE9» no está en el proyecto: no se puede aplicar crear de actividad «9.1».");
    expect(tx.actividad.create).not.toHaveBeenCalled();
  });

  it("aborts a created deliverable whose activity resolves to nothing", async () => {
    const { tx } = clienteGrabador();
    await expect(
      aplicarOperacionesPlantilla(tx as never, "pry-1", [
        {
          accion: "crear",
          elemento: "entregable",
          clave: "9.1-E1",
          valores: { codigo: "9.1-E1", actividad_codigo: "9.1", descripcion: "X", cantidad_meta: "1", unidad: "U" },
        },
      ]),
    ).rejects.toThrow("«9.1» no está en el proyecto: no se puede aplicar crear de entregable «9.1-E1».");
    expect(tx.entregable.create).not.toHaveBeenCalled();
  });

  it("refuses a municipality that is not in the catalog before writing it", async () => {
    const { tx, escrituras } = clienteGrabador();
    tx.municipio.findMany.mockResolvedValueOnce([]);
    await expect(aplicarOperacionesPlantilla(tx as never, "pry-1", operaciones())).rejects.toThrow("El municipio «Chinchiná (Caldas)» no está en el catálogo.");
    expect(escrituras).toEqual([]);
  });
});
