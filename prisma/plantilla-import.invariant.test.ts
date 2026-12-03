// @vitest-environment node
// Live-DB coverage for the S7 template import (E-24 and the atomic writer).
// What a mocked client cannot prove, the local Postgres does:
//
//   - the valid F-X1 workbook merges into the draft by code (odd/tasks/reimportar-plantilla.md):
//     the exact counts, weights, budget lines (each on its activity, T11), the rows the
//     Excel does not name kept live, and ONE audit lote;
//   - a blocking V-11 failure (S7: the same activity + rubro twice) writes nothing;
//   - the PRODUCTION path is atomic: a late failure injected at the last audit
//     insert while the route wraps the writer in its own `db.$transaction`
//     leaves zero new rows, zero audit rows and the previous draft intact;
//   - the writer's own writes are undoable: a failure after the objectives and
//     activities were inserted can be rolled back with a savepoint (this proves
//     undoability, NOT that the route wraps the writer — see the test below);
//   - a re-import updates matched codes in place (same ids), creates new codes and
//     keeps what the Excel omits, without soft-deleted duplicates; each budget line
//     the template repeats keeps its id and programming rule (S4/S8: the template
//     carries no programming);
//   - a line the template leaves out is kept with its gasto and soporte (S1, S6);
//   - a non-BORRADOR project, or one that already has progress history (an
//     avance OR a medición), is 409.
//
// The REAL route handler and writer run against the LOCAL database; only auth is
// mocked. `auditoria_cambios` is append-only (its triggers reject DELETE), so a
// test that really committed could never clean up. The whole test therefore runs
// inside ONE ambient transaction that is always rolled back, and the route's own
// `db.$transaction` is emulated with a SAVEPOINT: `ROLLBACK TO SAVEPOINT` is the
// same Postgres rollback semantics a real transaction gives, with zero residue.
//
// `./require-local-db` must stay the FIRST import.
import "./require-local-db";

import { randomUUID } from "node:crypto";

import { Prisma, PrismaClient, type Usuario } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ tx: null as unknown, transacciones: 0 }));

vi.mock("@/lib/supabase/server", () => ({ requireApiUser: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: new Proxy({} as Record<string, unknown>, {
    get(_target, prop) {
      const source = holder.tx as Prisma.TransactionClient | null;
      if (!source) throw new Error(`db.${String(prop)} was used outside the test transaction`);
      if (prop === "$transaction") {
        return async (fn: (tx: unknown) => Promise<unknown>) => {
          holder.transacciones += 1;
          await source.$executeRawUnsafe("SAVEPOINT plantilla_sp");
          try {
            const result = await fn(source);
            await source.$executeRawUnsafe("RELEASE SAVEPOINT plantilla_sp");
            return result;
          } catch (error) {
            await source.$executeRawUnsafe("ROLLBACK TO SAVEPOINT plantilla_sp");
            throw error;
          }
        };
      }
      const value = (source as unknown as Record<string, unknown>)[prop as string];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(source) : value;
    },
  }),
}));

import { requireApiUser } from "@/lib/supabase/server";
import { RUBROS_V2 } from "@/lib/catalogs";
import { RespuestaAbortada } from "@/lib/api/presupuesto";
import { ESTRUCTURA_CAMBIO_MESSAGE, cargarExistente, huellaExistente, importarPlantilla } from "@/lib/api/plantilla-import";
import { POST } from "@/app/api/v1/projects/[id]/import/route";
import { generarPlantilla, type PlantillaInput } from "@/lib/proyectos/plantilla/generate";
import { parsePlantilla } from "@/lib/proyectos/plantilla/parse";
import { construirPlan } from "@/lib/proyectos/plantilla/mapear";
import { cargarContexto } from "@/lib/api/plantilla-import";
import {
  F_X1_LINEAS,
  fixtureConTransversal,
  fixtureF_X1,
  plantillaSinTipo,
} from "@/lib/proyectos/__fixtures__/plantilla-cedetextil";

const TX_OPTIONS = { timeout: 120_000, maxWait: 20_000 };
const MARKER = "sdd-invariant-plantilla";
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

type Tx = Prisma.TransactionClient;

class IntentionalRollback extends Error {}

async function runAndRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let captured: T | undefined;
  try {
    await prisma.$transaction(async (tx) => {
      holder.tx = tx;
      holder.transacciones = 0;
      captured = await fn(tx);
      throw new IntentionalRollback();
    }, TX_OPTIONS);
  } catch (error) {
    if (!(error instanceof IntentionalRollback)) throw error;
  } finally {
    holder.tx = null;
  }
  return captured as T;
}

afterAll(async () => {
  await prisma.$disconnect();
});

type Contexto = {
  tx: Tx;
  gerente: Usuario;
  proyecto: { id: string; codigo: string };
  input: () => PlantillaInput;
  antiguo: { objetivoId: string };
};

/** A BORRADOR project with dates, an old draft structure, one budget line and two marker municipios. */
async function fixture(tx: Tx, estado: "BORRADOR" | "EN_EJECUCION" = "BORRADOR"): Promise<Contexto> {
  const sufijo = randomUUID();
  const gerente = await tx.usuario.create({
    data: { email: `${MARKER}-ger-${sufijo}@example.test`, nombre: MARKER, rol: "GERENCIA" },
  });
  const ana = await tx.usuario.create({
    data: { email: `${MARKER}-ana-${sufijo}@example.test`, nombre: `${MARKER}-ana` },
  });
  const cliente = await tx.cliente.create({
    data: { nombre: `${MARKER}-cliente-${sufijo}`, tipo_cliente: "OTRO", responsable_id: gerente.id },
  });
  const codigo = `PRY-SDD-X-${sufijo}`;
  const proyecto = await tx.proyecto.create({
    data: {
      codigo,
      nombre: `${MARKER}-${sufijo}`,
      cliente_id: cliente.id,
      estado,
      fecha_inicio: new Date("2026-09-01T00:00:00Z"),
      fecha_fin: new Date("2026-12-31T00:00:00Z"),
      valor_total: new Prisma.Decimal("1000.00"),
    },
  });
  const municipios = [
    { nombre: `${MARKER}-mun-a-${sufijo}`, departamento: `${MARKER}-dep` },
    { nombre: `${MARKER}-mun-b-${sufijo}`, departamento: `${MARKER}-dep` },
  ];
  for (const municipio of municipios) {
    await tx.municipio.create({ data: { ...municipio, activo: true } });
  }

  // The previous draft: the import keeps the rows the Excel does not name (or, on failure, leaves all intact).
  const objetivo = await tx.objetivo.create({
    data: { proyecto_id: proyecto.id, codigo: "OLD1", descripcion: "Objetivo anterior" },
  });
  const actividad = await tx.actividad.create({
    data: {
      proyecto_id: proyecto.id,
      objetivo_id: objetivo.id,
      codigo: "OLD-A1",
      nombre: "Actividad anterior",
      semana_inicio: 1,
      semana_fin: 2,
    },
  });
  await tx.entregable.create({
    data: {
      proyecto_id: proyecto.id,
      actividad_id: actividad.id,
      codigo: "OLD-E1",
      descripcion: "Entregable anterior",
      cantidad_meta: new Prisma.Decimal("1"),
      unidad: "Informe",
      tipo_medio_exigido: "PDF",
    },
  });
  // A CI database only ran the migrations: the R01–R15 catalog comes from the seed, not from a
  // migration, so the fixture creates any missing rubro (idempotent: the whole test rolls back).
  await tx.rubro.createMany({
    data: RUBROS_V2.map((rubro) => ({
      codigo: rubro.codigo,
      nombre: rubro.nombre,
      orden: rubro.orden,
      activo: true,
    })),
    skipDuplicates: true,
  });
  const rubro = await tx.rubro.findFirst({ where: { codigo: "R02", activo: true } });
  if (!rubro) throw new Error("The fixture could not ensure an active rubro R02.");
  await tx.lineaPresupuestal.create({
    data: { proyecto_id: proyecto.id, rubro_id: rubro.id, monto_proyectado_cop: new Prisma.Decimal("5.00") },
  });

  const input = (): PlantillaInput => {
    const base = fixtureF_X1("valido");
    return {
      ...base,
      proyecto: {
        ...base.proyecto,
        codigo,
        municipios,
      },
      catalogo: { ...base.catalogo, municipios: municipios.map((m) => ({ ...m, codigoDane: null })) },
      estructura: {
        ...base.estructura,
        actividades: base.estructura.actividades.map((a) => ({ ...a, responsable: ana.email })),
      },
    };
  };

  return { tx, gerente, proyecto: { id: proyecto.id, codigo }, input, antiguo: { objetivoId: objetivo.id } };
}

async function snapshot(tx: Tx, proyectoId: string, loteId?: string) {
  const [objetivos, actividades, entregables, indicadores, lineas, celdas, auditoria, project, lineasCat, munis] =
    await Promise.all([
      tx.objetivo.findMany({ where: { proyecto_id: proyectoId }, orderBy: { id: "asc" } }),
      tx.actividad.findMany({ where: { proyecto_id: proyectoId }, orderBy: { id: "asc" } }),
      tx.entregable.findMany({ where: { proyecto_id: proyectoId }, orderBy: { id: "asc" } }),
      tx.indicador.findMany({ where: { proyecto_id: proyectoId }, orderBy: { id: "asc" } }),
      tx.lineaPresupuestal.findMany({ where: { proyecto_id: proyectoId }, orderBy: { id: "asc" } }),
      tx.programacionPeriodo.findMany({ where: { proyecto_id: proyectoId }, orderBy: { id: "asc" } }),
      tx.auditoriaCambio.count({ where: loteId ? { lote_id: loteId } : { proyecto_id: proyectoId } }),
      tx.proyecto.findUniqueOrThrow({ where: { id: proyectoId } }),
      tx.proyectoLinea.findMany({ where: { proyecto_id: proyectoId }, orderBy: { linea_id: "asc" } }),
      tx.proyectoMunicipio.findMany({ where: { proyecto_id: proyectoId }, orderBy: { municipio_id: "asc" } }),
    ]);
  return { objetivos, actividades, entregables, indicadores, lineas, celdas, auditoria, project, lineasCat, munis };
}

function peticion(proyectoId: string, contenido: Buffer, modo?: string): [Request, { params: Promise<{ id: string }> }] {
  const form = new FormData();
  form.set("archivo", new File([new Uint8Array(contenido)], "plantilla.xlsx", { type: XLSX_MIME }));
  if (modo) form.set("modo", modo);
  return [
    new Request(`http://localhost/api/v1/projects/${proyectoId}/import`, { method: "POST", body: form }),
    { params: Promise.resolve({ id: proyectoId }) },
  ];
}

function autenticar(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({ ok: true, usuario, supabaseUser: {} as never });
}

/**
 * Wraps the ambient client so the writer's single audit insert (its LAST write)
 * throws, leaving every other operation untouched. Used to drive a late failure
 * through the route's own `db.$transaction` with no test-side savepoint.
 */
function fallandoEnAuditoria(tx: Tx, mensaje: string): Tx {
  return new Proxy(tx, {
    get(objetivo, prop) {
      const valor = Reflect.get(objetivo, prop) as unknown;
      if (prop === "auditoriaCambio") {
        return new Proxy(valor as object, {
          get(delegado, metodo) {
            if (metodo === "createMany") {
              return async () => {
                throw new Error(mensaje);
              };
            }
            const fn = Reflect.get(delegado, metodo) as unknown;
            return typeof fn === "function" ? (fn as (...a: unknown[]) => unknown).bind(delegado) : fn;
          },
        });
      }
      return typeof valor === "function" ? (valor as (...a: unknown[]) => unknown).bind(objetivo) : valor;
    },
  }) as Tx;
}

beforeEach(() => {
  vi.clearAllMocks();
});

/** What the first F-X1 import does to the fixture draft (OLD1 / OLD-A1 / OLD-E1 and the legacy R02 line are kept). */
const PRIMERA_FUSION = {
  objetivos: { crear: 1, actualizar: 0, sin_cambios: 0, conservados: 1 },
  actividades: { crear: 4, actualizar: 0, sin_cambios: 0, conservados: 1 },
  entregables: { crear: 7, actualizar: 0, sin_cambios: 0, conservados: 1 },
  indicadores: { crear: 2, actualizar: 0, sin_cambios: 0, conservados: 0 },
  lineas: { crear: 8, actualizar: 0, sin_cambios: 0, conservados: 1 },
};

async function plantillas(ctx: Contexto) {
  const duplicada = ctx.input();
  duplicada.presupuesto = [...duplicada.presupuesto, { actividadCodigo: "1.2", rubroCodigo: "R12", valor: "8000000" }];
  return {
    valido: await generarPlantilla(ctx.input()),
    duplicada: await generarPlantilla(duplicada),
  };
}

/** Every budget line points at a LIVE activity of the project (a legacy line has none); returns «código|rubro» -> line. */
async function lineasPorActividad(tx: Tx, proyectoId: string) {
  const lineas = await tx.lineaPresupuestal.findMany({
    where: { proyecto_id: proyectoId },
    include: { actividad: true, rubro: true },
  });
  for (const linea of lineas) if (linea.actividad) expect(linea.actividad.deleted_at).toBeNull();
  return new Map(lineas.map((l) => [`${l.actividad?.codigo}|${l.rubro.codigo}`, l]));
}

describe("template import (live DB)", () => {
  it("imports the valid F-X1 workbook: counts, weights, budget lines, project fields and one audit lote", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido));
      expect(respuesta.status).toBe(200);
      const cuerpo = await respuesta.json();
      expect(cuerpo.importado).toBe(true);
      expect(cuerpo.resumen).toEqual({
        objetivos: 1,
        actividades: 4,
        entregables: 7,
        indicadores: 2,
        rubros: 8,
        // T13 S1: one proposed cell per month each activity occupies (1.1–1.3 one month, 1.4 two).
        celdas_programacion: 10,
      });
      expect(holder.transacciones).toBe(1);

      const despues = await snapshot(tx, ctx.proyecto.id, cuerpo.lote_id);
      const vivos = <T extends { deleted_at: Date | null }>(filas: T[]) => filas.filter((f) => f.deleted_at === null);

      // odd/tasks/reimportar-plantilla.md S1: the Excel's rows are added, the draft's rows it does not name are kept.
      expect(vivos(despues.objetivos).map((o) => o.codigo).sort()).toEqual(["OE1", "OLD1"]);
      expect(vivos(despues.actividades)).toHaveLength(5);
      expect(vivos(despues.entregables)).toHaveLength(8);
      expect(vivos(despues.indicadores)).toHaveLength(2);
      // Nothing is soft-deleted: every row is live.
      expect([despues.objetivos, despues.actividades, despues.entregables].map((f) => f.length)).toEqual([2, 5, 8]);
      expect(despues.objetivos.find((o) => o.codigo === "OLD1")).toMatchObject({ deleted_at: null, descripcion: "Objetivo anterior" });
      expect(despues.actividades.find((a) => a.codigo === "OLD-A1")).toMatchObject({ deleted_at: null, nombre: "Actividad anterior" });
      expect(despues.entregables.find((e) => e.codigo === "OLD-E1")).toMatchObject({ deleted_at: null, tipo_medio_exigido: "PDF" });

      // Weights 1/1/1/4: derived from duration (semana_fin - semana_inicio + 1).
      const pesos = vivos(despues.actividades)
        .filter((a) => a.codigo !== "OLD-A1")
        .sort((a, b) => a.codigo.localeCompare(b.codigo))
        .map((a) => [a.codigo, a.semana_fin - a.semana_inicio + 1]);
      expect(pesos).toEqual([
        ["1.1", 1],
        ["1.2", 1],
        ["1.3", 1],
        ["1.4", 4],
      ]);
      expect(vivos(despues.actividades).filter((a) => a.codigo !== "OLD-A1").every((a) => a.responsable_id !== null)).toBe(true);

      // Project fields, lines (first = principal) and municipios.
      // S8: the sum of every line after the merge: the template's 177.360.000 plus the kept legacy 5.
      expect(despues.project.valor_total?.toString()).toBe("177360005");
      expect(despues.project.fecha_inicio?.toISOString().slice(0, 10)).toBe("2026-10-05");
      expect(despues.project.fecha_fin?.toISOString().slice(0, 10)).toBe("2027-01-29");
      expect(despues.project.beneficiarios_meta).toBe(500);
      expect(despues.lineasCat).toHaveLength(2);
      expect(despues.lineasCat.filter((l) => l.principal)).toHaveLength(1);
      expect(despues.munis).toHaveLength(2);

      // S3: eight lines, each on its live activity; the old legacy R02 line (no activity) is kept as it was.
      const lineas = await lineasPorActividad(tx, ctx.proyecto.id);
      expect([...lineas.entries()].map(([k, l]) => [k, l.monto_proyectado_cop.toString()]).sort()).toEqual(
        [...F_X1_LINEAS.map((l) => [`${l.actividadCodigo}|${l.rubroCodigo}`, l.valor]), ["undefined|R02", "5"]].sort(),
      );
      expect(despues.lineas).toHaveLength(9);
      // T13 S1: «Al importar la plantilla, todas las líneas tienen una programación propuesta que suma su valor.»
      expect(despues.celdas).toHaveLength(10);
      for (const linea of [...lineas.values()].filter((l) => l.actividad !== null)) {
        const suma = despues.celdas.filter((c) => c.linea_id === linea.id).reduce((t, c) => t.add(c.valor), new Prisma.Decimal(0));
        expect(suma.toString()).toBe(linea.monto_proyectado_cop.toString());
      }
      // 1.4 runs 2026-10-19..2026-11-15: 13 days in October and 15 in November (the PO example's split).
      const r13 = lineas.get("1.4|R13")!;
      expect(
        despues.celdas.filter((c) => c.linea_id === r13.id).map((c) => [c.periodo, c.valor.toString()]).sort(),
      ).toEqual([
        ["2026-10", "5942857"],
        ["2026-11", "6857143"],
      ]);

      // One lote, only IMPORTAR rows, including the `actualizacion_plantilla` summary row.
      const filas = await tx.auditoriaCambio.findMany({ where: { lote_id: cuerpo.lote_id } });
      // S4: no programming sheet; `programacion` = the proposed cells, `presupuesto` = the 8 new lines (the legacy R02 is kept).
      const porEntidad = Object.fromEntries(
        [...new Set(filas.map((f) => f.entidad))].map((e) => [e, filas.filter((f) => f.entidad === e).length]),
      );
      expect(porEntidad).toEqual({
        actividad: 4,
        entregable: 7,
        indicador: 2,
        objetivo: 1,
        presupuesto: 8,
        programacion: 10,
        proyecto: 9,
      });
      expect(new Set(filas.map((f) => f.lote_id))).toEqual(new Set([cuerpo.lote_id]));
      expect(new Set(filas.map((f) => f.accion))).toEqual(new Set(["IMPORTAR"]));
      // S10 / L5: the summary row carries the merge counts, the same the response returns.
      const resumenFusion = filas.find((f) => f.entidad === "proyecto" && f.campo === "actualizacion_plantilla");
      expect(resumenFusion?.valor_nuevo).toEqual(PRIMERA_FUSION);
      expect(cuerpo.fusion).toEqual(PRIMERA_FUSION);
      expect(filas.some((f) => f.campo === "reemplazo")).toBe(false);
      expect(filas.filter((f) => f.entidad === "actividad")).toHaveLength(4);
      expect(await tx.auditoriaCambio.count({ where: { proyecto_id: ctx.proyecto.id, lote_id: { not: cuerpo.lote_id } } })).toBe(0);
    });
  });

  // T13.8 (S7): the «Tipo» column. «En las transversales la propuesta sale pareja por mes, y el Gestor la ajusta.»
  it("imports a Transversal activity with no objective and a proposal even by month; Normal ones keep their objective", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const input = ctx.input();
      const transversal = fixtureConTransversal();
      input.estructura.actividades.push({ ...transversal.estructura.actividades.at(-1)!, responsable: null });
      input.estructura.entregables.push(transversal.estructura.entregables.at(-1)!);
      input.presupuesto.push(transversal.presupuesto.at(-1)!);

      const respuesta = await POST(...peticion(ctx.proyecto.id, await generarPlantilla(input)));
      expect(respuesta.status).toBe(200);

      const actividades = await tx.actividad.findMany({
        where: { proyecto_id: ctx.proyecto.id, deleted_at: null },
        include: { objetivo: true },
        orderBy: { codigo: "asc" },
      });
      expect(actividades.map((a) => [a.codigo, a.tipo, a.objetivo?.codigo ?? null])).toEqual([
        ["1.1", "NORMAL", "OE1"],
        ["1.2", "NORMAL", "OE1"],
        ["1.3", "NORMAL", "OE1"],
        ["1.4", "NORMAL", "OE1"],
        ["G.1", "TRANSVERSAL", null],
        ["OLD-A1", "NORMAL", "OLD1"],
      ]);

      const g1 = (await lineasPorActividad(tx, ctx.proyecto.id)).get("G.1|R01")!;
      const celdas = await tx.programacionPeriodo.findMany({ where: { linea_id: g1.id }, orderBy: { periodo: "asc" } });
      expect(celdas.map((c) => [c.periodo, c.valor.toString()])).toEqual([
        ["2026-10", "1000000"],
        ["2026-11", "1000000"],
        ["2026-12", "1000000"],
        ["2027-01", "1000000"],
      ]);
    });
  });

  it("imports a 2026.2 workbook without «Tipo» exactly as before: every activity Normal on its objective", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);

      const respuesta = await POST(...peticion(ctx.proyecto.id, await plantillaSinTipo(valido)));
      expect(respuesta.status).toBe(200);
      expect((await respuesta.json()).resumen).toEqual({
        objetivos: 1,
        actividades: 4,
        entregables: 7,
        indicadores: 2,
        rubros: 8,
        celdas_programacion: 10,
      });
      const actividades = await tx.actividad.findMany({
        where: { proyecto_id: ctx.proyecto.id, deleted_at: null },
        include: { objetivo: true },
        orderBy: { codigo: "asc" },
      });
      expect(actividades.map((a) => [a.codigo, a.tipo, a.objetivo?.codigo ?? null])).toEqual([
        ["1.1", "NORMAL", "OE1"],
        ["1.2", "NORMAL", "OE1"],
        ["1.3", "NORMAL", "OE1"],
        ["1.4", "NORMAL", "OE1"],
        ["OLD-A1", "NORMAL", "OLD1"],
      ]);
    });
  });

  // S7: «Una plantilla con la misma actividad y rubro en dos filas se rechaza con fila y columna.»
  it("a repeated activity + rubro answers 400 with row and column and writes nothing", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { duplicada } = await plantillas(ctx);
      const antes = await snapshot(tx, ctx.proyecto.id);

      const respuesta = await POST(...peticion(ctx.proyecto.id, duplicada));
      expect(respuesta.status).toBe(400);
      const cuerpo = await respuesta.json();
      expect(cuerpo.reporte.errores).toMatchObject([{ regla: "V-11", hoja: "7. Presupuesto", fila: 10, columna: "B" }]);

      expect(holder.transacciones).toBe(0);
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
    });
  });

  it("a dry run validates and writes nothing", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      const antes = await snapshot(tx, ctx.proyecto.id);

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido, "validar"));
      expect(respuesta.status).toBe(200);
      const cuerpo = await respuesta.json();
      expect(cuerpo.importado).toBe(false);
      // odd/tasks/reimportar-plantilla.md S5 / L5: what the apply would do, per entity.
      expect(cuerpo.fusion).toEqual(PRIMERA_FUSION);
      expect(cuerpo).not.toHaveProperty("reemplaza");

      expect(holder.transacciones).toBe(0);
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
    });
  });

  // Proves the writer's writes are UNDOABLE, not that the route wraps them: it
  // calls `importarPlantilla` directly and owns the SAVEPOINT. The atomicity of
  // the production path is proven by the route test right below.
  it("the writer's own writes are undoable: a savepoint rolls back an error injected after the first inserts", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      const { valido } = await plantillas(ctx);
      const parsed = await parsePlantilla(valido);
      const plan = construirPlan(parsed, await cargarContexto(tx, ctx.proyecto.id));
      const antes = await snapshot(tx, ctx.proyecto.id);

      const pasos: string[] = [];
      const fallando = (cliente: Tx): Tx =>
        new Proxy(cliente, {
          get(objetivo, prop) {
            const valor = Reflect.get(objetivo, prop) as unknown;
            if (prop === "objetivo" || prop === "actividad" || prop === "entregable") {
              return new Proxy(valor as object, {
                get(delegado, metodo) {
                  const fn = Reflect.get(delegado, metodo) as unknown;
                  if (metodo === "createMany") {
                    return async (...args: unknown[]) => {
                      pasos.push(`${String(prop)}.createMany`);
                      if (prop === "entregable") throw new Error("fallo inyectado");
                      return (fn as (...a: unknown[]) => unknown).apply(delegado, args);
                    };
                  }
                  return typeof fn === "function" ? (fn as (...a: unknown[]) => unknown).bind(delegado) : fn;
                },
              });
            }
            return typeof valor === "function" ? (valor as (...a: unknown[]) => unknown).bind(objetivo) : valor;
          },
        });

      const loteId = randomUUID();
      await expect(
        (async () => {
          await tx.$executeRawUnsafe("SAVEPOINT inyectado");
          try {
            await importarPlantilla(fallando(tx), { proyectoId: ctx.proyecto.id, usuarioId: ctx.gerente.id, plan, loteId });
          } catch (error) {
            await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT inyectado");
            throw error;
          }
        })(),
      ).rejects.toThrow("fallo inyectado");

      // The failure came AFTER earlier inserts, so the rollback is a real one.
      expect(pasos).toEqual(["objetivo.createMany", "actividad.createMany", "entregable.createMany"]);

      const despues = await snapshot(tx, ctx.proyecto.id, loteId);
      expect(despues.auditoria).toBe(0);
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
      const antiguo = await tx.objetivo.findUniqueOrThrow({ where: { id: ctx.antiguo.objetivoId } });
      expect(antiguo.deleted_at).toBeNull();
      expect(
        await tx.objetivo.count({ where: { proyecto_id: ctx.proyecto.id, deleted_at: null, codigo: "OE1" } }),
      ).toBe(0);
    });
  });

  it("is atomic through the route's own db.$transaction: a late writer failure rolls everything back", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      const antes = await snapshot(tx, ctx.proyecto.id);

      // Fail at the writer's LAST write (the audit lote) through the real route.
      holder.tx = fallandoEnAuditoria(tx, "late-fail-through-real-tx");
      const respuesta = await POST(...peticion(ctx.proyecto.id, valido)).finally(() => {
        holder.tx = tx;
      });

      expect(respuesta.status).toBe(500);

      // Zero new rows, zero audit rows for the project, the previous draft live.
      const despues = await snapshot(tx, ctx.proyecto.id);
      expect(despues.auditoria).toBe(0);
      expect(despues).toEqual(antes);
      const antiguo = await tx.objetivo.findUniqueOrThrow({ where: { id: ctx.antiguo.objetivoId } });
      expect(antiguo.deleted_at).toBeNull();
      expect(
        await tx.objetivo.count({ where: { proyecto_id: ctx.proyecto.id, deleted_at: null, codigo: "OE1" } }),
      ).toBe(0);
      // The route wrapped the writer exactly once in `db.$transaction`.
      expect(holder.transacciones).toBe(1);
    });
  });

  // odd/tasks/reimportar-plantilla.md S1, S2, S8, S10: «lo que coincide se sobrescribe, lo nuevo se agrega, lo ausente
  // se conserva».
  it("a re-import updates matched codes in place, adds new codes and keeps what the Excel omits", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);

      expect((await POST(...peticion(ctx.proyecto.id, valido))).status).toBe(200);
      const primera = await snapshot(tx, ctx.proyecto.id);
      // S8: programming is adjusted on the web between imports. 1.3 + R04 moves all of its $34.000.000 to
      // November (still sums its value: T13 keeps it); 1.2 + R08 is left at $40.000.000 of $45.000.000 (does
      // not sum: T13 replaces it with the proposal).
      const lineasAntes = await lineasPorActividad(tx, ctx.proyecto.id);
      const r08 = lineasAntes.get("1.2|R08")!;
      const ajustada = lineasAntes.get("1.3|R04")!;
      await tx.programacionPeriodo.deleteMany({ where: { linea_id: { in: [r08.id, ajustada.id] } } });
      await tx.programacionPeriodo.createMany({
        data: [
          { proyecto_id: ctx.proyecto.id, linea_id: r08.id, periodo: "2026-10", valor: new Prisma.Decimal("40000000") },
          { proyecto_id: ctx.proyecto.id, linea_id: ajustada.id, periodo: "2026-11", valor: new Prisma.Decimal("34000000") },
        ],
      });
      // T13 (S7): the Gestor had confirmed the programming; a re-import reopens it.
      await tx.proyecto.update({
        where: { id: ctx.proyecto.id },
        data: { programacion_confirmada_at: new Date(), programacion_confirmada_por_id: ctx.gerente.id },
      });
      const celdasAntes = await tx.programacionPeriodo.findMany({ where: { proyecto_id: ctx.proyecto.id } });

      // The second workbook: OE1 and 1.1 change, activity 1.4 (with its deliverables and lines) is left out,
      // 1.2 + R08 goes to $50.000.000 and a new indicator IND-03 appears.
      const segunda = ctx.input();
      segunda.estructura.objetivos = segunda.estructura.objetivos.map((o) => ({ ...o, descripcion: "Objetivo actualizado" }));
      segunda.estructura.actividades = segunda.estructura.actividades
        .filter((a) => a.codigo !== "1.4")
        .map((a) => (a.codigo === "1.1" ? { ...a, nombre: "Caracterización actualizada" } : a));
      segunda.estructura.entregables = segunda.estructura.entregables.filter((e) => e.actividadCodigo !== "1.4");
      segunda.estructura.indicadores = [
        ...segunda.estructura.indicadores,
        { codigo: "IND-03", objetivoCodigo: "OE1", nombre: "Ferias realizadas", meta: "2", lineaBase: null },
      ];
      segunda.presupuesto = segunda.presupuesto
        .filter((l) => l.actividadCodigo !== "1.4")
        .map((l) => (l.actividadCodigo === "1.2" && l.rubroCodigo === "R08" ? { ...l, valor: "50000000" } : l));

      const segundo = await POST(...peticion(ctx.proyecto.id, await generarPlantilla(segunda)));
      expect(segundo.status).toBe(200);
      const cuerpo = await segundo.json();
      const fusion = {
        objetivos: { crear: 0, actualizar: 1, sin_cambios: 0, conservados: 1 },
        actividades: { crear: 0, actualizar: 1, sin_cambios: 2, conservados: 2 },
        entregables: { crear: 0, actualizar: 0, sin_cambios: 5, conservados: 3 },
        indicadores: { crear: 1, actualizar: 0, sin_cambios: 2, conservados: 0 },
        lineas: { crear: 0, actualizar: 1, sin_cambios: 5, conservados: 3 },
      };
      expect(cuerpo.fusion).toEqual(fusion);

      const filas = await snapshot(tx, ctx.proyecto.id);
      // No soft-deleted duplicates: every row is live, matched rows kept their ids.
      expect([filas.objetivos, filas.actividades, filas.entregables, filas.indicadores].map((f) => f.length)).toEqual([2, 5, 8, 3]);
      for (const tabla of [filas.objetivos, filas.actividades, filas.entregables, filas.indicadores]) {
        expect(tabla.every((f) => f.deleted_at === null)).toBe(true);
      }
      const porCodigo = <T extends { codigo: string }>(f: T[], codigo: string) => f.find((x) => x.codigo === codigo)!;
      expect(porCodigo(filas.objetivos, "OE1")).toMatchObject({
        id: porCodigo(primera.objetivos, "OE1").id,
        descripcion: "Objetivo actualizado",
      });
      expect(porCodigo(filas.actividades, "1.1")).toMatchObject({
        id: porCodigo(primera.actividades, "1.1").id,
        nombre: "Caracterización actualizada",
      });
      expect(porCodigo(filas.indicadores, "IND-03")).toMatchObject({ nombre: "Ferias realizadas", deleted_at: null });
      // What the Excel omits stays live and unchanged, with its lines.
      expect(porCodigo(filas.actividades, "1.4")).toEqual(porCodigo(primera.actividades, "1.4"));
      for (const codigo of ["1.4-E1", "1.4-E2", "OLD-E1"]) {
        expect(porCodigo(filas.entregables, codigo)).toEqual(porCodigo(primera.entregables, codigo));
      }
      const lineas = await lineasPorActividad(tx, ctx.proyecto.id);
      expect(filas.lineas).toHaveLength(9);
      for (const k of ["1.4|R13", "1.4|R15", "undefined|R02"]) {
        expect(lineas.get(k)).toEqual(lineasAntes.get(k));
      }
      // A matched line keeps its id and takes the new amount; valor_total is the sum of every line (S8).
      expect(lineas.get("1.2|R08")).toMatchObject({ id: r08.id, actividad_id: r08.actividad_id });
      expect(lineas.get("1.2|R08")!.monto_proyectado_cop.toString()).toBe("50000000");
      expect(filas.project.valor_total?.toString()).toBe("182360005");

      // T13: a programming that sums its line is the Gestor's and stays; one that does not is re-proposed; a kept
      // line's cells are untouched.
      const celdasDe = (lineaId: string) =>
        filas.celdas.filter((c) => c.linea_id === lineaId).map((c) => [c.periodo, c.valor.toString()]).sort();
      expect(celdasDe(ajustada.id)).toEqual([["2026-11", "34000000"]]);
      expect(celdasDe(r08.id)).toEqual([["2026-10", "50000000"]]);
      const r13 = lineas.get("1.4|R13")!.id;
      expect(filas.celdas.filter((c) => c.linea_id === r13)).toEqual(celdasAntes.filter((c) => c.linea_id === r13).sort((x, y) => x.id.localeCompare(y.id)));
      expect(filas.celdas).toHaveLength(10);
      expect(filas.project.programacion_confirmada_at).toBeNull();
      expect(filas.project.programacion_confirmada_por_id).toBeNull();
      expect(filas.lineasCat).toHaveLength(2);
      expect(filas.munis).toHaveLength(2);

      // S10: one lote; updated rows record old -> new, created rows the new value, and the summary the counts.
      const auditoria = await tx.auditoriaCambio.findMany({ where: { lote_id: cuerpo.lote_id } });
      expect(new Set(auditoria.map((f) => f.accion))).toEqual(new Set(["IMPORTAR"]));
      expect(auditoria.find((f) => f.campo === "programacion_confirmada_at")?.valor_nuevo).toBeNull();
      expect(auditoria.find((f) => f.entidad === "objetivo")).toMatchObject({
        entidad_id: porCodigo(primera.objetivos, "OE1").id,
        valor_anterior: expect.objectContaining({ descripcion: porCodigo(primera.objetivos, "OE1").descripcion }),
        valor_nuevo: expect.objectContaining({ descripcion: "Objetivo actualizado" }),
      });
      expect(auditoria.filter((f) => f.entidad === "actividad").map((f) => f.entidad_id)).toEqual([porCodigo(primera.actividades, "1.1").id]);
      expect(auditoria.find((f) => f.entidad === "indicador")).toMatchObject({
        valor_anterior: null,
        valor_nuevo: expect.objectContaining({ codigo: "IND-03" }),
      });
      expect(auditoria.filter((f) => f.entidad === "presupuesto")).toEqual([
        expect.objectContaining({ entidad_id: r08.id, campo: "asignado", valor_anterior: "45000000.00", valor_nuevo: "50000000.00" }),
      ]);
      expect(auditoria.find((f) => f.campo === "actualizacion_plantilla")?.valor_nuevo).toEqual(fusion);
    });
  });

  it("answers 409 outside BORRADOR and writes nothing", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx, "EN_EJECUCION");
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      const antes = await snapshot(tx, ctx.proyecto.id);

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido));
      expect(respuesta.status).toBe(409);
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
    });
  });

  it("refuses to orphan progress history: a project with an avance answers 409 and keeps its draft", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      const entregable = await tx.entregable.findFirstOrThrow({ where: { proyecto_id: ctx.proyecto.id } });
      await tx.avanceEntregable.create({
        data: {
          proyecto_id: ctx.proyecto.id,
          entregable_id: entregable.id,
          fecha: new Date("2026-09-15T00:00:00Z"),
          cantidad: new Prisma.Decimal("1"),
          registrado_por_id: ctx.gerente.id,
        },
      });
      const antes = await snapshot(tx, ctx.proyecto.id);

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido));
      expect(respuesta.status).toBe(409);
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
    });
  });

  it("refuses to orphan progress history: a project with a medición answers 409 and keeps its draft", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      const indicador = await tx.indicador.create({
        data: {
          proyecto_id: ctx.proyecto.id,
          objetivo_id: ctx.antiguo.objetivoId,
          codigo: "IND-OLD",
          nombre: "Indicador anterior",
          meta: new Prisma.Decimal("10"),
          unidad: "Unidades",
        },
      });
      await tx.medicionIndicador.create({
        data: {
          proyecto_id: ctx.proyecto.id,
          indicador_id: indicador.id,
          fecha: new Date("2026-09-15T00:00:00Z"),
          valor: new Prisma.Decimal("1"),
          registrado_por_id: ctx.gerente.id,
        },
      });
      const antes = await snapshot(tx, ctx.proyecto.id);

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido));
      expect(respuesta.status).toBe(409);
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
    });
  });

  it("A3 / S6: a line the template leaves out keeps its gasto and soporte, and the import succeeds", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      const linea = await tx.lineaPresupuestal.findFirstOrThrow({ where: { proyecto_id: ctx.proyecto.id } });
      const gasto = await tx.gasto.create({
        data: {
          proyecto_id: ctx.proyecto.id,
          linea_id: linea.id,
          fecha_documento: new Date("2026-10-15T00:00:00Z"),
          periodo: "2026-10",
          tipo_soporte: "FACTURA_PROVEEDOR" as const,
          tercero_nombre: "Proveedor SAS",
          numero_documento: "FE-0123",
          numero_documento_norm: "FE0123",
          descripcion: "Tiquetes",
          monto_cop: new Prisma.Decimal("100"),
          subtotal_cop: new Prisma.Decimal("100"),
          iva_cop: new Prisma.Decimal("0"),
          registrado_por_id: ctx.gerente.id,
        },
      });
      const soporte = await tx.soporteProyecto.create({
        data: {
          proyecto_id: ctx.proyecto.id,
          gasto_id: gasto.id,
          nombre: "soporte.pdf",
          url_externa: "https://example.test/soporte.pdf",
          subido_por_id: ctx.gerente.id,
        },
      });

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido));
      expect(respuesta.status).toBe(200);

      expect(await tx.lineaPresupuestal.findUniqueOrThrow({ where: { id: linea.id } })).toEqual(linea);
      expect(await tx.gasto.findUniqueOrThrow({ where: { id: gasto.id } })).toEqual(gasto);
      expect((await tx.gasto.findUniqueOrThrow({ where: { id: gasto.id } })).linea_id).toBe(linea.id);
      const soporteDespues = await tx.soporteProyecto.findUniqueOrThrow({ where: { id: soporte.id } });
      expect(soporteDespues.gasto_id).toBe(gasto.id);
      expect(soporteDespues.deleted_at).toBeNull();
    });
  });

  it("the writer aborts with RespuestaAbortada when the project left BORRADOR under the lock", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx, "EN_EJECUCION");
      const { valido } = await plantillas(ctx);
      const plan = construirPlan(await parsePlantilla(valido), await cargarContexto(tx, ctx.proyecto.id));
      await expect(
        importarPlantilla(tx, { proyectoId: ctx.proyecto.id, usuarioId: ctx.gerente.id, plan, loteId: randomUUID() }),
      ).rejects.toBeInstanceOf(RespuestaAbortada);
    });
  });

  // Verifier findings on T3: what the mocked writer cannot prove.
  it("refuses (409) and writes nothing when the structure changed between the validation and the apply", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      expect((await POST(...peticion(ctx.proyecto.id, valido))).status).toBe(200);

      // The route validated this snapshot …
      const huella = huellaExistente(await cargarExistente(tx, ctx.proyecto.id));
      const plan = construirPlan(await parsePlantilla(valido), await cargarContexto(tx, ctx.proyecto.id));
      // … and someone soft-deleted activity 1.4 before the apply took the lock.
      await tx.actividad.updateMany({ where: { proyecto_id: ctx.proyecto.id, codigo: "1.4" }, data: { deleted_at: new Date() } });
      const antes = await snapshot(tx, ctx.proyecto.id);

      const error = await importarPlantilla(tx, {
        proyectoId: ctx.proyecto.id,
        usuarioId: ctx.gerente.id,
        plan,
        loteId: randomUUID(),
        huella,
      }).catch((e) => e);

      expect(error).toBeInstanceOf(RespuestaAbortada);
      expect((error as RespuestaAbortada).response.status).toBe(409);
      expect(await (error as RespuestaAbortada).response.json()).toMatchObject({ error: ESTRUCTURA_CAMBIO_MESSAGE, code: "CONFLICT" });
      expect(await snapshot(tx, ctx.proyecto.id)).toEqual(antes);
    });
  });

  it("refreshes the opportunity difference on a re-import even when the total does not change", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { cliente_id } = await tx.proyecto.findUniqueOrThrow({ where: { id: ctx.proyecto.id } });
      const oportunidad = await tx.oportunidad.create({
        data: { cliente_id: cliente_id!, nombre: `${MARKER}-op`, valor_estimado_cop: new Prisma.Decimal("177360000") },
      });
      await tx.proyecto.update({ where: { id: ctx.proyecto.id }, data: { oportunidad_id: oportunidad.id, origen: "OPORTUNIDAD" } });
      const { valido } = await plantillas(ctx);

      expect((await POST(...peticion(ctx.proyecto.id, valido))).status).toBe(200);
      expect((await tx.proyecto.findUniqueOrThrow({ where: { id: ctx.proyecto.id } })).diferencia_valor_oportunidad?.toString()).toBe("5");

      // The commercial estimate moves; the same workbook keeps the total at 177.360.005.
      await tx.oportunidad.update({ where: { id: oportunidad.id }, data: { valor_estimado_cop: new Prisma.Decimal("100000000") } });
      const segundo = await POST(...peticion(ctx.proyecto.id, valido));
      expect(segundo.status).toBe(200);

      const proyecto = await tx.proyecto.findUniqueOrThrow({ where: { id: ctx.proyecto.id } });
      expect(proyecto.valor_total?.toString()).toBe("177360005");
      expect(proyecto.diferencia_valor_oportunidad?.toString()).toBe("77360005");
      const auditoria = await tx.auditoriaCambio.findMany({ where: { lote_id: (await segundo.json()).lote_id, campo: "diferencia_valor_oportunidad" } });
      expect(auditoria.map((a) => [a.accion, a.valor_anterior, a.valor_nuevo])).toEqual([["IMPORTAR", "5.00", "77360005.00"]]);
    });
  });

  it("matches the line on the live activity when an older line of the same code + rubro sits on a soft-deleted one", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      expect((await POST(...peticion(ctx.proyecto.id, valido))).status).toBe(200);

      const viva = (await lineasPorActividad(tx, ctx.proyecto.id)).get("1.2|R08")!;
      // A soft-deleted «1.2» (an older import) still carrying its own R08 line, sorted first by id.
      const muerta = await tx.actividad.create({
        data: {
          id: "00000000-0000-4000-8000-000000000001",
          proyecto_id: ctx.proyecto.id,
          objetivo_id: ctx.antiguo.objetivoId,
          codigo: "1.2",
          nombre: "1.2 anterior",
          semana_inicio: 2,
          semana_fin: 2,
          deleted_at: new Date(),
        },
      });
      const vieja = await tx.lineaPresupuestal.create({
        data: {
          id: "00000000-0000-4000-8000-000000000002",
          proyecto_id: ctx.proyecto.id,
          actividad_id: muerta.id,
          rubro_id: viva.rubro_id,
          monto_proyectado_cop: new Prisma.Decimal("1.00"),
        },
      });
      // The live line moves (its tuple goes after the old one in the heap), so the import has a change to apply.
      await tx.lineaPresupuestal.update({ where: { id: viva.id }, data: { monto_proyectado_cop: new Prisma.Decimal("44000000") } });

      const respuesta = await POST(...peticion(ctx.proyecto.id, valido));
      expect(respuesta.status).toBe(200);

      expect(await tx.lineaPresupuestal.findUniqueOrThrow({ where: { id: viva.id } })).toMatchObject({
        actividad_id: viva.actividad_id,
        monto_proyectado_cop: new Prisma.Decimal("45000000"),
      });
      expect(await tx.lineaPresupuestal.findUniqueOrThrow({ where: { id: vieja.id } })).toEqual(vieja);
    });
  });

  it("the preview announces exactly what the apply then does (a Transversal switch and a moved deliverable)", async () => {
    await runAndRollback(async (tx) => {
      const ctx = await fixture(tx);
      autenticar(ctx.gerente);
      const { valido } = await plantillas(ctx);
      expect((await POST(...peticion(ctx.proyecto.id, valido))).status).toBe(200);

      const segunda = ctx.input();
      const ana = segunda.estructura.actividades[0]!.responsable;
      segunda.estructura.actividades = [
        ...segunda.estructura.actividades.map((a) =>
          a.codigo === "1.3" ? { ...a, tipo: "TRANSVERSAL" as const, objetivoCodigo: "" } : a,
        ),
        { codigo: "1.5", objetivoCodigo: "OE1", nombre: "Feria de cierre", semanaInicio: 5, semanaFin: 6, responsable: ana, tipo: "NORMAL" as const },
      ];
      segunda.estructura.entregables = segunda.estructura.entregables.map((e) =>
        e.codigo === "1.3-E2" ? { ...e, actividadCodigo: "1.5" } : e,
      );
      const libro = await generarPlantilla(segunda);

      const preview = await POST(...peticion(ctx.proyecto.id, libro, "validar"));
      expect(preview.status).toBe(200);
      const fusionPreview = (await preview.json()).fusion;
      const apply = await POST(...peticion(ctx.proyecto.id, libro));
      expect(apply.status).toBe(200);

      expect((await apply.json()).fusion).toEqual(fusionPreview);
      expect(fusionPreview.actividades).toEqual({ crear: 1, actualizar: 1, sin_cambios: 3, conservados: 1 });
      expect(fusionPreview.entregables).toEqual({ crear: 0, actualizar: 1, sin_cambios: 6, conservados: 1 });
      const actividades = await tx.actividad.findMany({ where: { proyecto_id: ctx.proyecto.id, deleted_at: null, codigo: "1.3" } });
      expect(actividades.map((a) => [a.tipo, a.objetivo_id])).toEqual([["TRANSVERSAL", null]]);
    });
  });
});
