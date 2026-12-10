// @vitest-environment node
// Pure/server helpers of the S7 template routes: the zip guard, the plan summary
// and the project -> template input loader (with a fake client).
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";

// T6 advisory 2: the real merge, unless a test makes its next call fail unexpectedly.
const fusionFalla = vi.hoisted(() => ({ siguiente: null as Error | null }));
vi.mock("@/lib/proyectos/plantilla/fusion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/proyectos/plantilla/fusion")>();
  return {
    ...actual,
    fusionarEstructura: (...args: Parameters<typeof actual.fusionarEstructura>) => {
      const falla = fusionFalla.siguiente;
      fusionFalla.siguiente = null;
      if (falla) throw falla;
      return actual.fusionarEstructura(...args);
    },
  };
});
import type { Prisma } from "@prisma/client";
import { parsePlantilla } from "@/lib/proyectos/plantilla/parse";
import { generarPlantilla } from "@/lib/proyectos/plantilla/generate";
import { construirPlan } from "@/lib/proyectos/plantilla/mapear";
import {
  F_X1_LINEAS,
  fixtureConTransversal,
  fixtureContextoFX1,
  fixtureF_X1,
  plantillaSinTipo,
} from "@/lib/proyectos/__fixtures__/plantilla-cedetextil";
import { RespuestaAbortada } from "@/lib/api/presupuesto";
import { w02 } from "@/lib/proyectos/plantilla/validate";
import { formatCOP, toCents } from "@/lib/proyectos/money";
import {
  cargarContexto,
  cargarExistente,
  contarFusion,
  cargarPlantillaInput,
  ZIP_MAX_ENTRADAS,
  ZIP_MAX_DESCOMPRIMIDO,
  inspeccionarZip,
  resumenDePlan,
  importarPlantilla,
  huellaExistente,
  ESTRUCTURA_CAMBIO_MESSAGE,
} from "@/lib/api/plantilla-import";

async function zipDe(entradas: Record<string, Buffer | string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [nombre, contenido] of Object.entries(entradas)) zip.file(nombre, contenido);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

describe("inspeccionarZip", () => {
  it("accepts a generated template", async () => {
    const buffer = await generarPlantilla(fixtureF_X1("valido"));
    await expect(inspeccionarZip(buffer)).resolves.toBe(true);
  });

  it("rejects bytes that are not a zip", async () => {
    await expect(inspeccionarZip(Buffer.from("esto no es un zip"))).resolves.toBe(false);
  });

  it("rejects a zip bomb: tiny on disk, far above the uncompressed cap", async () => {
    const bomba = await zipDe({ "xl/sheet.xml": Buffer.alloc(ZIP_MAX_DESCOMPRIMIDO + 1, 0) });
    expect(bomba.length).toBeLessThan(1024 * 1024);
    await expect(inspeccionarZip(bomba)).resolves.toBe(false);
    // Compressing the bomb is CPU-bound and exceeds 5 s under a loaded run with coverage.
  }, 20_000);

  it("rejects a zip with too many entries", async () => {
    const entradas: Record<string, string> = {};
    for (let i = 0; i <= ZIP_MAX_ENTRADAS; i++) entradas[`f${i}.xml`] = "x";
    await expect(inspeccionarZip(await zipDe(entradas))).resolves.toBe(false);
  });
});

type LineaExistente = {
  id: string;
  rubro_id: string;
  actividad_id: string | null;
  monto_proyectado_cop: string;
  actividad: { codigo: string; deleted_at?: Date | null } | null;
  rubro: { codigo: string | null };
};

/** The project row both `cargarExistente` (findFirst) and the writer (findUniqueOrThrow) read. */
type FilaProyecto = Partial<{
  fecha_inicio: Date | null;
  fecha_fin: Date | null;
  beneficiarios_meta: number | null;
  lineas: { linea_id: string; principal: boolean; linea: { codigo: string } }[];
  municipios: { municipio_id: string; municipio: { nombre: string; departamento: string } }[];
}>;

/** Live structure rows the recorder answers per model (`actividad`, `objetivo`, …); empty by default. */
type Vivos = Partial<Record<"objetivo" | "actividad" | "entregable" | "indicador", Record<string, unknown>[]>>;

/**
 * A transaction that records every model call and answers like an empty draft, or like a draft that
 * already has live structure (`vivos`), `lineas` and `gastos`.
 */
function grabadora({
  lineas = [] as LineaExistente[],
  gastos = 0,
  deshabilitados = [] as string[],
  vivos = {} as Vivos,
  proyecto = {} as FilaProyecto,
} = {}) {
  const llamadas: { op: string; args: unknown }[] = [];
  const modelo = (nombre: string) =>
    new Proxy(
      {},
      {
        get: (_m, metodo: string) => async (args: unknown) => {
          llamadas.push({ op: `${nombre}.${metodo}`, args });
          if (metodo === "count") return nombre === "gasto" ? gastos : 0;
          if (metodo === "updateMany") return { count: 2 };
          if (metodo === "findUniqueOrThrow" || (metodo === "findFirst" && nombre === "proyecto")) {
            return {
              fecha_inicio: null,
              fecha_fin: null,
              valor_total: null,
              beneficiarios_meta: null,
              oportunidad: null,
              lineas: [],
              municipios: [],
              programacion_confirmada_at: null,
              ...proyecto,
            };
          }
          if (metodo === "findMany") {
            const rubros = (args as { where?: { codigo?: { in?: string[] } } }).where?.codigo?.in ?? [];
            if (nombre === "lineaPresupuestal") return lineas;
            if (nombre in vivos) return vivos[nombre as keyof Vivos];
            // B6: a rubro code listed in `deshabilitados` comes back disabled for the project.
            return nombre === "rubro"
              ? rubros.map((codigo) => ({
                  id: `id-${codigo}`,
                  codigo,
                  nombre: `Rubro ${codigo}`,
                  ...(deshabilitados.includes(codigo) ? { deshabilitado_en: [{ proyecto_id: "p1" }] } : {}),
                }))
              : [];
          }
          if (metodo === "create") return { id: `linea-${llamadas.length}` };
          return { count: 0 };
        },
      },
    );
  const tx = new Proxy({} as Record<string, unknown>, {
    get: (_t, nombre: string) =>
      nombre === "$queryRaw"
        ? async () => {
            llamadas.push({ op: "$queryRaw", args: null });
            return [{ estado: "BORRADOR", valor_total: null }];
          }
        : modelo(nombre),
  });
  return { tx: tx as unknown as Prisma.TransactionClient, llamadas };
}

const conteo = (crear: number, actualizar = 0, sin_cambios = 0, conservados = 0) => ({ crear, actualizar, sin_cambios, conservados });

describe("importarPlantilla", () => {
  it("keeps its write order and its audit lote: an upsert that never soft-deletes structure", async () => {
    const parsed = await parsePlantilla(await generarPlantilla(fixtureF_X1("valido")));
    const plan = construirPlan(parsed, fixtureContextoFX1());
    const { tx, llamadas } = grabadora();

    const resultado = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" });

    const fusion = {
      objetivos: conteo(1),
      actividades: conteo(4),
      entregables: conteo(7),
      indicadores: conteo(2),
      lineas: conteo(8),
    };
    expect(resultado).toEqual({ resumen: resumenDePlan(plan), fusion });
    const orden = llamadas.map((l) => l.op).filter((op, i, todas) => op !== todas[i - 1]);
    expect(orden).toEqual([
      "$queryRaw",
      "avanceEntregable.count",
      "medicionIndicador.count",
      "registroBeneficiario.count",
      "proyecto.findUniqueOrThrow",
      // odd/tasks/reimportar-plantilla.md S2: the live structure and lines, read under the lock.
      "objetivo.findMany",
      "actividad.findMany",
      "entregable.findMany",
      "indicador.findMany",
      "lineaPresupuestal.findMany",
      "proyecto.update",
      "proyectoLinea.deleteMany",
      "proyectoLinea.createMany",
      "proyectoMunicipio.deleteMany",
      "proyectoMunicipio.createMany",
      "objetivo.createMany",
      "actividad.createMany",
      "entregable.createMany",
      "indicador.createMany",
      "rubro.findMany",
      "lineaPresupuestal.create",
      // T13 S1: the proposal step reads the current cells and proposes each new line's (none to delete).
      "programacionPeriodo.findMany",
      "programacionPeriodo.create",
      // S8: valor_total is the sum of every line after the merge.
      "proyecto.update",
      // T13 (S7): whether there is a confirmation to reopen (none here, so nothing is written).
      "proyecto.findUniqueOrThrow",
      "auditoriaCambio.createMany",
    ]);
    expect(llamadas.some((l) => l.op.endsWith(".updateMany") || (l.op.endsWith(".deleteMany") && !l.op.startsWith("proyecto")))).toBe(false);
    // S4: the template carries no programming. Cells come only from the T13 proposal over the lines the import
    // leaves: one per proposed cell (the live invariant pins the values).
    expect(llamadas.filter((l) => l.op === "programacionPeriodo.create")).toHaveLength(resultado.resumen.celdas_programacion);

    const lote = (llamadas.at(-1)?.args as { data: { lote_id: string; accion: string; entidad: string; campo: string | null; valor_nuevo: unknown }[] }).data;
    expect(new Set(lote.map((c) => c.lote_id))).toEqual(new Set(["lote-1"]));
    expect(lote.every((c) => c.accion === "IMPORTAR")).toBe(true);
    const porEntidad = (entidad: string) => lote.filter((c) => c.entidad === entidad).length;
    expect([porEntidad("objetivo"), porEntidad("actividad"), porEntidad("entregable"), porEntidad("indicador")]).toEqual([1, 4, 7, 2]);
    expect(lote.at(-1)).toMatchObject({ entidad: "proyecto", campo: "actualizacion_plantilla", valor_nuevo: fusion });
  });

  it("S2, S10: a matched code keeps its id, takes the Excel's values and audits old -> new; a new code is created", async () => {
    const plan = construirPlan(await parsePlantilla(await generarPlantilla(fixtureF_X1("valido"))), fixtureContextoFX1());
    const { tx, llamadas } = grabadora({
      vivos: {
        objetivo: [{ id: "obj-1", codigo: "oe1", descripcion: "Descripción anterior", orden: 3 }],
        actividad: [
          { id: "act-9", codigo: "9.9", objetivo_id: "obj-1", tipo: "NORMAL", nombre: "Conservada", semana_inicio: 1, semana_fin: 2, responsable_id: null },
        ],
      },
    });

    const { fusion } = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" });

    expect(fusion.objetivos).toEqual(conteo(0, 1));
    expect(fusion.actividades).toEqual(conteo(4, 0, 0, 1));
    expect(llamadas.some((l) => l.op === "objetivo.createMany")).toBe(false);
    const update = llamadas.find((l) => l.op === "objetivo.update")?.args as { where: { id: string }; data: Record<string, unknown> };
    expect(update.where).toEqual({ id: "obj-1" });
    expect(update.data).toMatchObject({ codigo: "OE1", orden: 3 });
    // New activities hang from the matched objective's id; the kept one is never written.
    const actividades = datos<{ codigo: string; objetivo_id: string }[]>(llamadas, "actividad.createMany");
    expect(actividades.map((a) => a.objetivo_id)).toEqual(["obj-1", "obj-1", "obj-1", "obj-1"]);
    expect(llamadas.some((l) => l.op === "actividad.update")).toBe(false);

    const lote = datos<{ entidad: string; entidad_id: string; valor_anterior: unknown; valor_nuevo: unknown }[]>(llamadas, "auditoriaCambio.createMany");
    expect(lote.filter((c) => c.entidad === "objetivo")).toEqual([
      expect.objectContaining({
        entidad_id: "obj-1",
        valor_anterior: expect.objectContaining({ codigo: "oe1", descripcion: "Descripción anterior" }),
        valor_nuevo: expect.objectContaining({ codigo: "OE1", descripcion: update.data.descripcion }),
      }),
    ]);
  });
});

/** The data of the first call to `op`. */
function datos<T>(llamadas: { op: string; args: unknown }[], op: string): T {
  return (llamadas.find((l) => l.op === op)?.args as { data: T }).data;
}

describe("importarPlantilla budget lines (T11.3, reimportar-plantilla S2/S8)", () => {
  async function planValido() {
    return construirPlan(await parsePlantilla(await generarPlantilla(fixtureF_X1("valido"))), fixtureContextoFX1());
  }

  it("creates each line on the activity the import just created, and valor_total is the sum (S2, S3)", async () => {
    const plan = await planValido();
    const { tx, llamadas } = grabadora();

    await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" });

    const actividades = datos<{ id: string; codigo: string }[]>(llamadas, "actividad.createMany");
    const idDe = new Map(actividades.map((a) => [a.codigo, a.id]));
    const creadas = llamadas
      .filter((l) => l.op === "lineaPresupuestal.create")
      .map((l) => (l.args as { data: { proyecto_id: string; actividad_id: string; rubro_id: string; monto_proyectado_cop: { toString(): string } } }).data);
    expect(creadas.map((d) => [d.proyecto_id, d.actividad_id, d.rubro_id, d.monto_proyectado_cop.toString()])).toEqual(
      F_X1_LINEAS.map((l) => ["p1", idDe.get(l.actividadCodigo), `id-${l.rubroCodigo}`, l.valor]),
    );
    expect(valorTotal(llamadas)).toBe("177360000");
  });

  it("updates a line the template repeats (same activity code + rubro) in place and keeps every line it leaves out", async () => {
    const plan = await planValido();
    const { tx, llamadas } = grabadora({
      vivos: {
        actividad: [
          { id: "act-12", codigo: "1.2", objetivo_id: null, tipo: "NORMAL", nombre: "1.2", semana_inicio: 1, semana_fin: 1, responsable_id: null },
        ],
      },
      lineas: [
        // Matched: 1.2 + R08 is in the template with 45.000.000.
        { id: "l-keep", rubro_id: "id-R08", actividad_id: "act-12", monto_proyectado_cop: "40000000.00", actividad: { codigo: "1.2" }, rubro: { codigo: "R08" } },
        // Kept untouched: a legacy line (no activity) and a combination the template leaves out.
        { id: "l-legacy", rubro_id: "id-R02", actividad_id: null, monto_proyectado_cop: "500.00", actividad: null, rubro: { codigo: "R02" } },
        { id: "l-otra", rubro_id: "id-R02", actividad_id: "act-12", monto_proyectado_cop: "700.00", actividad: { codigo: "1.2" }, rubro: { codigo: "R02" } },
      ],
    });

    const { fusion } = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" });

    expect(fusion.lineas).toEqual(conteo(7, 1, 0, 2));
    const ops = llamadas.map((l) => l.op);
    // S1: nothing the Excel omits is deleted, so no expense check is needed either.
    expect(ops.filter((op) => /^(lineaPresupuestal|programacionPeriodo)\.deleteMany$|^gasto\./.test(op))).toEqual([]);
    const updates = llamadas.filter((l) => l.op === "lineaPresupuestal.update").map((l) => l.args as {
      where: { id: string };
      data: { actividad_id?: string; monto_proyectado_cop: { toString(): string } };
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.where).toEqual({ id: "l-keep" });
    expect(updates[0]!.data.monto_proyectado_cop.toString()).toBe("45000000");
    expect(ops.filter((op) => op === "lineaPresupuestal.create")).toHaveLength(7);
    // S8: the sum of every line after the merge (the template's 177.360.000 - 40M + 45M of l-keep already counted, + the two kept).
    expect(valorTotal(llamadas)).toBe("177361200");

    const lote = datos<{ accion: string; entidad: string; entidad_id: string; campo: string | null; valor_anterior: unknown; valor_nuevo: unknown }[]>(
      llamadas,
      "auditoriaCambio.createMany",
    );
    const presupuesto = lote.filter((c) => c.entidad === "presupuesto");
    expect(presupuesto.filter((c) => ["l-legacy", "l-otra"].includes(c.entidad_id))).toEqual([]);
    expect(presupuesto.filter((c) => c.entidad_id === "l-keep")).toEqual([
      expect.objectContaining({ accion: "IMPORTAR", campo: "asignado", valor_anterior: "40000000.00", valor_nuevo: "45000000.00" }),
    ]);
    expect(lote.find((c) => c.campo === "valor_total")).toMatchObject({ accion: "IMPORTAR", valor_anterior: null, valor_nuevo: "177361200.00" });
  });
});

/** The `valor_total` the writer stored (S8). */
function valorTotal(llamadas: { op: string; args: unknown }[]): string | undefined {
  const update = llamadas
    .filter((l) => l.op === "proyecto.update")
    .map((l) => (l.args as { data: { valor_total?: { toString(): string } } }).data)
    .find((d) => d.valor_total !== undefined);
  return update?.valor_total?.toString();
}

describe("importarPlantilla activity type (T13.8, S7)", () => {
  type ActividadCreada = { id: string; codigo: string; tipo: string; objetivo_id: string | null };

  async function importar(buffer: Buffer) {
    const plan = construirPlan(await parsePlantilla(buffer), fixtureContextoFX1());
    const { tx, llamadas } = grabadora();
    await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" });
    const objetivos = datos<{ id: string; codigo: string }[]>(llamadas, "objetivo.createMany");
    const actividades = datos<ActividadCreada[]>(llamadas, "actividad.createMany");
    const lote = (llamadas.at(-1)?.args as { data: { entidad: string; entidad_id: string; valor_nuevo: Record<string, unknown> }[] }).data;
    return { objetivos, actividades, lote };
  }

  it("writes the type, and no objective for a Transversal", async () => {
    const { objetivos, actividades, lote } = await importar(await generarPlantilla(fixtureConTransversal()));
    const oe1 = objetivos.find((o) => o.codigo === "OE1")!.id;

    expect(actividades.map((a) => [a.codigo, a.tipo, a.objetivo_id])).toEqual([
      ["1.1", "NORMAL", oe1],
      ["1.2", "NORMAL", oe1],
      ["1.3", "NORMAL", oe1],
      ["1.4", "NORMAL", oe1],
      ["G.1", "TRANSVERSAL", null],
    ]);
    const g1 = actividades.find((a) => a.codigo === "G.1")!;
    expect(lote.find((c) => c.entidad === "actividad" && c.entidad_id === g1.id)?.valor_nuevo).toMatchObject({
      tipo: "TRANSVERSAL",
      objetivo_id: null,
    });
  });

  it("writes every activity of a 2026.2 workbook without «Tipo» as Normal, on its objective", async () => {
    const { objetivos, actividades } = await importar(await plantillaSinTipo(await generarPlantilla(fixtureF_X1("valido"))));
    const oe1 = objetivos.find((o) => o.codigo === "OE1")!.id;
    expect(actividades.map((a) => [a.codigo, a.tipo, a.objetivo_id])).toEqual([
      ["1.1", "NORMAL", oe1],
      ["1.2", "NORMAL", oe1],
      ["1.3", "NORMAL", oe1],
      ["1.4", "NORMAL", oe1],
    ]);
  });
});

describe("cargarPlantillaInput activity type (export, T13.8)", () => {
  it("writes each activity's current type; a Transversal goes without objective", async () => {
    const actividad = (codigo: string, tipo: string, objetivo: string | null) => ({
      codigo,
      nombre: codigo,
      semana_inicio: 1,
      semana_fin: 2,
      tipo,
      objetivo: objetivo === null ? null : { codigo: objetivo },
      responsable: null,
    });
    const cliente = new Proxy({} as Record<string, unknown>, {
      get: (_c, nombre: string) => ({
        findFirst: async () => ({
          codigo: "PRY-1",
          fecha_inicio: new Date("2026-10-05T00:00:00.000Z"),
          fecha_fin: new Date("2027-01-29T00:00:00.000Z"),
          valor_total: null,
          beneficiarios_meta: null,
          cliente: { nombre: "Cliente" },
          lineas: [],
          municipios: [],
        }),
        findMany: async (args: { select?: Record<string, unknown> }) => {
          if (nombre !== "actividad") return [];
          expect(args.select).toMatchObject({ tipo: true });
          return [actividad("1.1", "NORMAL", "OE1"), actividad("G.1", "TRANSVERSAL", null)];
        },
      }),
    });

    const input = await cargarPlantillaInput(cliente as never, "p1");

    expect(input.estructura.actividades.map((a) => [a.codigo, a.objetivoCodigo, a.tipo])).toEqual([
      ["1.1", "OE1", "NORMAL"],
      ["G.1", "", "TRANSVERSAL"],
    ]);
  });
});

describe("cargarPlantillaInput client label (S12, T6b)", () => {
  const lector = (proyecto: object, selects: unknown[] = []) =>
    new Proxy({} as Record<string, unknown>, {
      get: () => ({
        findFirst: async (args: { select?: unknown }) => {
          selects.push(args.select);
          return {
            codigo: "PRY-1",
            fecha_inicio: new Date("2026-10-05T00:00:00.000Z"),
            fecha_fin: new Date("2027-01-29T00:00:00.000Z"),
            valor_total: null,
            beneficiarios_meta: null,
            lineas: [],
            municipios: [],
            ...proyecto,
          };
        },
        findMany: async () => [],
      }),
    });

  it("a posición propia project reads «Posición propia · N aliados», counting only allies that are not DESCARTADO", async () => {
    const selects: unknown[] = [];
    const input = await cargarPlantillaInput(lector({ cliente: null, _count: { aliados: 2 } }, selects) as never, "p1");
    expect(input.proyecto.cliente).toBe("Posición propia · 2 aliados");
    expect(selects[0]).toMatchObject({ _count: { select: { aliados: { where: { estado: { not: "DESCARTADO" }, cliente: { deleted_at: null } } } } } });
  });

  it("a project with a client still reads the client's name", async () => {
    const input = await cargarPlantillaInput(lector({ cliente: { nombre: "Cliente" }, _count: { aliados: 0 } }) as never, "p1");
    expect(input.proyecto.cliente).toBe("Cliente");
  });
});

// B6 (S1, decision L7 «Bloquear»): the template takes no money on a rubro the project disabled.
describe("importarPlantilla with a rubro disabled for the project (B6)", () => {
  it("refuses a line with money on a disabled rubro, naming it, and audits nothing", async () => {
    const plan = construirPlan(await parsePlantilla(await generarPlantilla(fixtureF_X1("valido"))), fixtureContextoFX1());
    const { tx, llamadas } = grabadora({ deshabilitados: ["R06"] });

    const error = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" }).catch((e) => e);

    expect(error).toBeInstanceOf(RespuestaAbortada);
    const respuesta = (error as RespuestaAbortada).response;
    expect(respuesta.status).toBe(400);
    expect(await respuesta.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error:
        "El rubro R06 Rubro R06 está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    });
    expect(llamadas.some((l) => l.op === "lineaPresupuestal.create")).toBe(false);
    expect(llamadas.some((l) => l.op === "auditoriaCambio.createMany")).toBe(false);
    const rubros = llamadas.find((l) => l.op === "rubro.findMany")?.args as { select: Record<string, unknown> };
    expect(rubros.select.deshabilitado_en).toEqual({ where: { proyecto_id: "p1" }, select: { proyecto_id: true } });
  });
});

describe("cargarPlantillaInput: rubros disabled for the project (B6)", () => {
  it("leaves the disabled rubros of THIS project out of the catalogue and the prefilled lines", async () => {
    const llamadas: { nombre: string; args: unknown }[] = [];
    const cliente = new Proxy({} as Record<string, unknown>, {
      get: (_c, nombre: string) => ({
        findFirst: async () => ({
          codigo: "PRY-1",
          fecha_inicio: new Date("2026-10-05T00:00:00.000Z"),
          fecha_fin: new Date("2027-01-29T00:00:00.000Z"),
          valor_total: null,
          beneficiarios_meta: null,
          cliente: { nombre: "Cliente" },
          lineas: [],
          municipios: [],
        }),
        findMany: async (args: unknown) => {
          llamadas.push({ nombre, args });
          return [];
        },
      }),
    });

    await cargarPlantillaInput(cliente as never, "p1");

    const where = (nombre: string) => (llamadas.find((l) => l.nombre === nombre)?.args as { where: Record<string, unknown> }).where;
    expect(where("rubro")).toMatchObject({ activo: true, deshabilitado_en: { none: { proyecto_id: "p1" } } });
    expect(where("lineaPresupuestal")).toEqual({ proyecto_id: "p1", rubro: { deshabilitado_en: { none: { proyecto_id: "p1" } } } });
  });
});

describe("cargarContexto: rubros disabled for the project (B6)", () => {
  it("reads THIS project's disabled rows and hands the validator each rubro's name and flag", async () => {
    const llamadas: { nombre: string; args: unknown }[] = [];
    const cliente = new Proxy({} as Record<string, unknown>, {
      get: (_c, nombre: string) => ({
        findFirst: async () => ({ codigo: "PRY-1", estado: "BORRADOR" }),
        findMany: async (args: unknown) => {
          llamadas.push({ nombre, args });
          return nombre === "rubro"
            ? [
                { codigo: "R01", nombre: "Personal", activo: true, deshabilitado_en: [] },
                { codigo: "R06", nombre: "Viáticos", activo: true, deshabilitado_en: [{ proyecto_id: "p1" }] },
              ]
            : [];
        },
      }),
    });

    const contexto = await cargarContexto(cliente as never, "p1");

    expect(contexto.rubros).toEqual([
      { codigo: "R01", nombre: "Personal", activo: true, deshabilitado: false },
      { codigo: "R06", nombre: "Viáticos", activo: true, deshabilitado: true },
    ]);
    const select = (llamadas.find((l) => l.nombre === "rubro")?.args as { select: Record<string, unknown> }).select;
    expect(select.deshabilitado_en).toEqual({ where: { proyecto_id: "p1" }, select: { proyecto_id: true } });
  });
});

describe("cargarPlantillaInput budget lines (export, S3)", () => {
  it("lists one line per activity + rubro, by activity code as numbers, legacy lines last without activity", async () => {
    const linea = (actividad: string | null, codigo: string, orden: number, monto: string) => ({
      monto_proyectado_cop: { toString: () => monto },
      actividad: actividad === null ? null : { codigo: actividad },
      rubro: { codigo, orden },
    });
    const cliente = new Proxy({} as Record<string, unknown>, {
      get: (_c, nombre: string) => ({
        findFirst: async () => ({
          codigo: "PRY-1",
          fecha_inicio: new Date("2026-10-05T00:00:00.000Z"),
          fecha_fin: new Date("2027-01-29T00:00:00.000Z"),
          valor_total: null,
          beneficiarios_meta: null,
          cliente: { nombre: "Cliente" },
          lineas: [],
          municipios: [],
        }),
        findMany: async () =>
          nombre === "lineaPresupuestal"
            ? [
                linea("1.10", "R01", 1, "10"),
                linea(null, "R04", 4, "20"),
                linea("1.2", "R12", 12, "30"),
                linea("1.2", "R08", 8, "40"),
              ]
            : [],
      }),
    });

    const input = await cargarPlantillaInput(cliente as never, "p1");

    expect(input.presupuesto).toEqual([
      { actividadCodigo: "1.2", rubroCodigo: "R08", valor: "40" },
      { actividadCodigo: "1.2", rubroCodigo: "R12", valor: "30" },
      { actividadCodigo: "1.10", rubroCodigo: "R01", valor: "10" },
      { actividadCodigo: null, rubroCodigo: "R04", valor: "20" },
    ]);
    expect(input).not.toHaveProperty("programacion");
  });
});

describe("resumenDePlan", () => {
  it("counts the F-X1 plan: 1 objective, 4 activities, 7 deliverables, 2 indicators, 8 funded lines, 10 proposed cells (T13)", async () => {
    const parsed = await parsePlantilla(await generarPlantilla(fixtureF_X1("valido")));
    const plan = construirPlan(parsed, fixtureContextoFX1());
    expect(resumenDePlan(plan)).toEqual({
      objetivos: 1,
      actividades: 4,
      entregables: 7,
      indicadores: 2,
      rubros: 8,
      celdas_programacion: 10,
    });
  });
});

// Verifier findings on T3 (odd/tasks/reimportar-plantilla.md): the writer never trusts a stale snapshot.
describe("importarPlantilla against a structure that changed after the validation", () => {
  const escrituras = (llamadas: { op: string }[]) =>
    llamadas.filter((l) => /\.(create|createMany|update|updateMany|delete|deleteMany)$/.test(l.op));

  async function planValido() {
    return construirPlan(await parsePlantilla(await generarPlantilla(fixtureF_X1("valido"))), fixtureContextoFX1());
  }

  it("answers 409 and writes nothing when the structure read under the lock is not the validated one", async () => {
    const plan = await planValido();
    // Validated on a project without structure; under the lock it has an activity.
    const { tx, llamadas } = grabadora({
      vivos: {
        actividad: [
          { id: "act-9", codigo: "9.9", objetivo_id: null, tipo: "TRANSVERSAL", nombre: "Nueva", semana_inicio: 1, semana_fin: 2, responsable_id: null },
        ],
      },
    });

    const error = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1", huella: huellaExistente(undefined) }).catch((e) => e);

    expect(error).toBeInstanceOf(RespuestaAbortada);
    const respuesta = (error as RespuestaAbortada).response;
    expect(respuesta.status).toBe(409);
    expect(await respuesta.json()).toMatchObject({ error: ESTRUCTURA_CAMBIO_MESSAGE, code: "CONFLICT" });
    expect(escrituras(llamadas)).toEqual([]);
  });

  it("goes ahead when the fingerprint matches", async () => {
    const plan = await planValido();
    const { tx } = grabadora();
    await expect(
      importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1", huella: huellaExistente(undefined) }),
    ).resolves.toMatchObject({ fusion: { actividades: { crear: 4 } } });
  });

  it("turns a reference that no longer resolves into the same 409, before any write (never a 500)", async () => {
    const plan = await planValido();
    // Activity 1.4 vanished between the validation and the write: its deliverables and lines point nowhere.
    plan.actividades = plan.actividades.filter((a) => a.codigo !== "1.4");
    const { tx, llamadas } = grabadora();

    const error = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" }).catch((e) => e);

    expect(error).toBeInstanceOf(RespuestaAbortada);
    expect((error as RespuestaAbortada).response.status).toBe(409);
    expect(escrituras(llamadas)).toEqual([]);
  });

  it("fingerprints a snapshot independently of row order", () => {
    const linea = (actividadCodigo: string, cents: number) => ({ actividadCodigo, rubroCodigo: "R01", cents: BigInt(cents) });
    const proyecto = { fechaInicio: "2026-10-05", fechaFin: "2027-01-29", beneficiariosMeta: 500, lineas: ["LE03"], municipios: ["Montería (Córdoba)"] };
    const base = { proyecto, objetivos: [{ codigo: "OE1" }, { codigo: "OE2" }], actividades: [], entregables: [], indicadores: [] };
    expect(huellaExistente({ ...base, lineas: [linea("1.1", 1), linea("1.2", 2)] })).toBe(
      huellaExistente({ ...base, objetivos: [...base.objetivos].reverse(), lineas: [linea("1.2", 2), linea("1.1", 1)] }),
    );
    expect(huellaExistente({ ...base, lineas: [linea("1.1", 1)] })).not.toBe(huellaExistente({ ...base, lineas: [linea("1.1", 2)] }));
  });
});

describe("importarPlantilla with two lines of the same activity code + rubro", () => {
  it("matches the line on the live activity, not the one left on a soft-deleted activity", async () => {
    const plan = construirPlan(await parsePlantilla(await generarPlantilla(fixtureF_X1("valido"))), fixtureContextoFX1());
    const { tx, llamadas } = grabadora({
      vivos: {
        actividad: [
          { id: "act-12", codigo: "1.2", objetivo_id: null, tipo: "NORMAL", nombre: "1.2", semana_inicio: 1, semana_fin: 1, responsable_id: null },
        ],
      },
      lineas: [
        { id: "a-muerta", rubro_id: "id-R08", actividad_id: "act-vieja", monto_proyectado_cop: "1.00", actividad: { codigo: "1.2", deleted_at: new Date() }, rubro: { codigo: "R08" } },
        { id: "b-viva", rubro_id: "id-R08", actividad_id: "act-12", monto_proyectado_cop: "40000000.00", actividad: { codigo: "1.2", deleted_at: null }, rubro: { codigo: "R08" } },
      ],
    });

    await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan, loteId: "lote-1" });

    const updates = llamadas.filter((l) => l.op === "lineaPresupuestal.update").map((l) => l.args as { where: { id: string }; data: Record<string, unknown> });
    expect(updates.map((u) => [u.where.id, Object.keys(u.data)])).toEqual([["b-viva", ["monto_proyectado_cop"]]]);
  });
});

// odd/tasks/reimportar-plantilla.md T6: the non-blocking advisories of the #256 reviews (L8, L9).
describe("T6 — re-import advisories of #256", () => {
  const escrituras = (llamadas: { op: string }[]) =>
    llamadas.filter((l) => /\.(create|createMany|update|updateMany|delete|deleteMany)$/.test(l.op));
  async function planValido() {
    return construirPlan(await parsePlantilla(await generarPlantilla(fixtureF_X1("valido"))), fixtureContextoFX1());
  }
  /** A project with one live objective (so `cargarExistente` returns a snapshot) and its «2. Proyecto» fields. */
  const vivos: Vivos = { objetivo: [{ id: "obj-1", codigo: "OE1", descripcion: "Descripción", orden: 1 }] };
  const filaProyecto = (cambio: FilaProyecto = {}): FilaProyecto => ({
    fecha_inicio: new Date("2026-10-05T00:00:00.000Z"),
    fecha_fin: new Date("2027-01-29T00:00:00.000Z"),
    beneficiarios_meta: 500,
    lineas: [
      { linea_id: "linea-LE03", principal: true, linea: { codigo: "LE03" } },
      { linea_id: "linea-LE02", principal: false, linea: { codigo: "LE02" } },
    ],
    municipios: [{ municipio_id: "municipio-23001", municipio: { nombre: "Montería", departamento: "Córdoba" } }],
    ...cambio,
  });
  const huellaValidada = async () => huellaExistente(await cargarExistente(grabadora({ vivos, proyecto: filaProyecto() }).tx, "p1"));

  describe("advisory 1 (L9): the fingerprint covers the «2. Proyecto» fields", () => {
    it.each<[string, FilaProyecto]>([
      ["the start date", { fecha_inicio: new Date("2026-10-12T00:00:00.000Z") }],
      ["the end date", { fecha_fin: new Date("2027-02-26T00:00:00.000Z") }],
      ["the beneficiaries", { beneficiarios_meta: 600 }],
      ["the principal línea", { lineas: [{ linea_id: "linea-LE02", principal: true, linea: { codigo: "LE02" } }, { linea_id: "linea-LE03", principal: false, linea: { codigo: "LE03" } }] }],
      ["the municipios", { municipios: [{ municipio_id: "municipio-23162", municipio: { nombre: "Cereté", departamento: "Córdoba" } }] }],
    ])("answers the same 409 and writes nothing when %s changed between the validation and the apply", async (_que, cambio) => {
      const huella = await huellaValidada();
      const { tx, llamadas } = grabadora({ vivos, proyecto: filaProyecto(cambio) });

      const error = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan: await planValido(), loteId: "lote-1", huella }).catch((e) => e);

      expect(error).toBeInstanceOf(RespuestaAbortada);
      const respuesta = (error as RespuestaAbortada).response;
      expect(respuesta.status).toBe(409);
      expect(await respuesta.json()).toMatchObject({ error: ESTRUCTURA_CAMBIO_MESSAGE, code: "CONFLICT" });
      expect(escrituras(llamadas)).toEqual([]);
    });

    it("goes ahead when the project fields are the validated ones (the writer reads them like cargarExistente)", async () => {
      const huella = await huellaValidada();
      const { tx } = grabadora({ vivos, proyecto: filaProyecto() });
      await expect(
        importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan: await planValido(), loteId: "lote-1", huella }),
      ).resolves.toMatchObject({ fusion: { objetivos: { actualizar: 1 } } });
    });
  });

  describe("advisory 2 (L9): only a real structure change is the 409", () => {
    it("lets an unexpected failure inside the merge surface as itself, before any write", async () => {
      const inesperado = new TypeError("fallo inesperado");
      fusionFalla.siguiente = inesperado;
      const { tx, llamadas } = grabadora();

      const error = await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan: await planValido(), loteId: "lote-1" }).catch((e) => e);

      expect(error).toBe(inesperado);
      expect(escrituras(llamadas)).toEqual([]);
    });
  });

  describe("advisory 3 (L9): the preview counts on the snapshot it validated", () => {
    it("answers the apply's 409 when the structure read for the counts is not the validated one", async () => {
      const { tx, llamadas } = grabadora({
        vivos: {
          actividad: [
            { id: "act-9", codigo: "9.9", objetivo_id: null, tipo: "TRANSVERSAL", nombre: "Nueva", semana_inicio: 1, semana_fin: 2, responsable_id: null },
          ],
        },
      });

      const error = await contarFusion(tx, "p1", await planValido(), huellaExistente(undefined)).catch((e) => e);

      expect(error).toBeInstanceOf(RespuestaAbortada);
      expect((error as RespuestaAbortada).response.status).toBe(409);
      expect(await (error as RespuestaAbortada).response.json()).toMatchObject({ error: ESTRUCTURA_CAMBIO_MESSAGE, code: "CONFLICT" });
      expect(escrituras(llamadas)).toEqual([]);
    });

    it("counts when the fingerprint matches, also for the project fields", async () => {
      const huella = await huellaValidada();
      const { tx } = grabadora({ vivos, proyecto: filaProyecto() });
      await expect(contarFusion(tx, "p1", await planValido(), huella)).resolves.toMatchObject({
        objetivos: { actualizar: 1 },
        actividades: { crear: 4 },
      });
    });
  });

  describe("advisories 4 and 5: the validator's sum is the writer's S8 total", () => {
    const lineas: LineaExistente[] = [
      // A line left on a soft-deleted activity 1.2: the writer keeps it (the live 1.2 + R08 is the one updated).
      { id: "a-muerta", rubro_id: "id-R08", actividad_id: "act-vieja", monto_proyectado_cop: "1000000.00", actividad: { codigo: "1.2", deleted_at: new Date() }, rubro: { codigo: "R08" } },
      { id: "b-viva", rubro_id: "id-R08", actividad_id: "act-12", monto_proyectado_cop: "40000000.00", actividad: { codigo: "1.2", deleted_at: null }, rubro: { codigo: "R08" } },
      // A line whose rubro has no code: the Excel can never name it, the writer keeps it.
      { id: "c-sin-codigo", rubro_id: "id-x", actividad_id: "act-12", monto_proyectado_cop: "2000000.00", actividad: { codigo: "1.2", deleted_at: null }, rubro: { codigo: null } },
    ];
    const conActividad: Vivos = {
      actividad: [
        { id: "act-12", codigo: "1.2", objetivo_id: null, tipo: "NORMAL", nombre: "1.2", semana_inicio: 1, semana_fin: 1, responsable_id: null },
      ],
    };

    it("cargarExistente hands the validator every line the writer counts, with whether its activity is live", async () => {
      const existente = await cargarExistente(grabadora({ vivos: conActividad, lineas }).tx, "p1");
      expect(existente?.lineas).toEqual([
        { actividadCodigo: "1.2", rubroCodigo: "R08", cents: toCents("1000000"), actividadViva: false },
        { actividadCodigo: "1.2", rubroCodigo: "R08", cents: toCents("40000000"), actividadViva: true },
        { actividadCodigo: "1.2", rubroCodigo: null, cents: toCents("2000000"), actividadViva: true },
      ]);
    });

    it("W-02 announces exactly the valor_total the writer stores", async () => {
      const parsed = await parsePlantilla(await generarPlantilla(fixtureF_X1("valido")));
      const existente = await cargarExistente(grabadora({ vivos: conActividad, lineas }).tx, "p1");
      const { tx, llamadas } = grabadora({ vivos: conActividad, lineas });

      await importarPlantilla(tx, { proyectoId: "p1", usuarioId: "u1", plan: construirPlan(parsed, fixtureContextoFX1()), loteId: "lote-1" });

      // F-X1's 177.360.000 (its 1.2 + R08 replaces the live 40M) + the dead line's 1M + the codeless 2M.
      expect(valorTotal(llamadas)).toBe("180360000");
      const [aviso] = w02(parsed, { ...fixtureContextoFX1(), existente });
      expect(aviso?.mensaje).toContain(`Se importará ${formatCOP(toCents("180360000"))} como valor total del proyecto.`);
    });
  });
});
