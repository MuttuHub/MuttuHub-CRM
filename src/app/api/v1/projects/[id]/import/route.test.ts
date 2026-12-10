// @vitest-environment node
// POST /api/v1/projects/:id/import (S7 U5, E-24): gate order, upload limits,
// dry run, apply-once and the validation report. The writer and the catalog
// loader are mocked; parsing and validation are the real ones over a generated
// F-X1 workbook.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";
import ExcelJS from "exceljs";

const mocks = vi.hoisted(() => ({
  proyectoFindFirst: vi.fn(),
  transaction: vi.fn(),
  cargarContexto: vi.fn(),
  cargarExistente: vi.fn(),
  contarFusion: vi.fn(),
  importarPlantilla: vi.fn(),
  // 3.14 T2: the executing-project path (a request, never a structure write).
  loadLive: vi.fn(),
  versionAggregate: vi.fn(),
  versionCreate: vi.fn(),
  solicitudCreate: vi.fn(),
  auditoriaCreate: vi.fn(),
  usuarioFindMany: vi.fn(),
  linea: { create: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), delete: vi.fn(), deleteMany: vi.fn() },
}));

vi.mock("@/lib/supabase/server", () => ({ requireApiUser: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    proyecto: { findFirst: mocks.proyectoFindFirst },
    $transaction: mocks.transaction,
    versionProyecto: { aggregate: mocks.versionAggregate, create: mocks.versionCreate },
    lineaPresupuestal: mocks.linea,
    solicitudModificacion: { create: mocks.solicitudCreate },
    usuario: { findMany: mocks.usuarioFindMany },
  },
}));
vi.mock("@/lib/api/versiones", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/versiones")>()),
  loadLiveProyecto: mocks.loadLive,
}));
vi.mock("@/lib/api/plantilla-import", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/plantilla-import")>();
  return {
    ...actual,
    cargarContexto: mocks.cargarContexto,
    cargarExistente: mocks.cargarExistente,
    contarFusion: mocks.contarFusion,
    importarPlantilla: mocks.importarPlantilla,
  };
});

import { apiError } from "@/lib/api/errors";
import { requireApiUser } from "@/lib/supabase/server";
import { RespuestaAbortada } from "@/lib/api/presupuesto";
import { IMPORT_MAX_BYTES } from "@/lib/proyectos/plantilla/columns";
import { generarPlantilla } from "@/lib/proyectos/plantilla/generate";
import {
  fixtureConTransversal,
  fixtureContextoFX1,
  fixtureF_X1,
  plantillaSinTipo,
} from "@/lib/proyectos/__fixtures__/plantilla-cedetextil";
import { ESTRUCTURA_CAMBIO_MESSAGE, huellaExistente } from "@/lib/api/plantilla-import";
import { liveF_V1 } from "@/lib/proyectos/__fixtures__/versiones";
import { aplicarPlan, resumenPlan, type CambioPlan } from "@/lib/proyectos/plantilla-cambios";
import { buildSnapshot, type LiveProyecto, type SnapshotV2 } from "@/lib/proyectos/versiones";
import { fromCents, toCents } from "@/lib/proyectos/money";
import { IMPORT_STATE_MESSAGE, POST } from "./route";

const admin = { id: "adm-1", rol: "ADMINISTRADOR" } as Usuario;
const gerencia = { id: "ger-1", rol: "GERENCIA" } as Usuario;
const coordinador = { id: "coord-1", rol: "COORDINADOR" } as Usuario;

const ctx = { params: Promise.resolve({ id: "pry-1" }) };
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

let valido: Buffer;
let v12: Buffer;
/** S7: activity 1.2 + R12 repeated on row 10 (first on row 5). */
let duplicada: Buffer;
/** A2: a template downloaded before T11 (version 2026.1, rubro-only budget, sheet 8). */
let anterior: Buffer;

beforeAll(async () => {
  valido = await generarPlantilla(fixtureF_X1("valido"));
  v12 = await generarPlantilla(fixtureF_X1("v12"));
  const input = fixtureF_X1("valido");
  input.presupuesto = [...input.presupuesto, { actividadCodigo: "1.2", rubroCodigo: "R12", valor: "8000000" }];
  duplicada = await generarPlantilla(input);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(valido as never);
  workbook.getWorksheet("1. Instrucciones")!.getCell("B2").value = "2026.1";
  workbook.getWorksheet("7. Presupuesto")!.getRow(1).values = ["Código rubro", "Rubro", "Valor asignado"];
  workbook.addWorksheet("8. Programación").addRow(["Código rubro", "Rubro", "Mes 1 (2026-10)", "Total", "Control"]);
  anterior = Buffer.from(await workbook.xlsx.writeBuffer());
});

/** What the re-import would do (odd/tasks/reimportar-plantilla.md L5), as the mocked counter answers it. */
const conteo = (crear: number, actualizar = 0, sin_cambios = 0, conservados = 0) => ({ crear, actualizar, sin_cambios, conservados });
const FUSION = {
  objetivos: conteo(0, 1, 0, 1),
  actividades: conteo(4, 0, 0, 1),
  entregables: conteo(7, 0, 0, 1),
  indicadores: conteo(2),
  lineas: conteo(8, 0, 0, 1),
};

function proyecto(estado = "BORRADOR") {
  return {
    id: "pry-1",
    estado,
    fecha_inicio: new Date("2026-10-05T00:00:00Z"),
    fecha_fin: new Date("2027-01-29T00:00:00Z"),
  };
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({ ok: true, usuario, supabaseUser: {} as never });
}

function subida(
  contenido: Buffer | string,
  opciones: { nombre?: string; tipo?: string; campo?: string; modo?: string; query?: string } = {},
): Request {
  const form = new FormData();
  form.set(
    opciones.campo ?? "archivo",
    new File([typeof contenido === "string" ? contenido : new Uint8Array(contenido)], opciones.nombre ?? "plantilla.xlsx", { type: opciones.tipo ?? XLSX_MIME }),
  );
  if (opciones.modo) form.set("modo", opciones.modo);
  return new Request(`http://localhost/api/v1/projects/pry-1/import${opciones.query ?? ""}`, {
    method: "POST",
    body: form,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  authAs(admin);
  mocks.proyectoFindFirst.mockResolvedValue(proyecto());
  mocks.cargarContexto.mockResolvedValue(fixtureContextoFX1());
  mocks.cargarExistente.mockResolvedValue(undefined);
  mocks.contarFusion.mockResolvedValue(FUSION);
  mocks.importarPlantilla.mockResolvedValue({
    resumen: { objetivos: 1, actividades: 4, entregables: 7, indicadores: 2, rubros: 8, celdas_programacion: 0 },
    fusion: FUSION,
  });
  mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn({ marca: "tx" }));
});

describe("POST /projects/:id/import — gate order", () => {
  it("404 when the project does not exist, before any other check", async () => {
    mocks.proyectoFindFirst.mockResolvedValue(null);
    authAs(coordinador);
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(404);
  });

  it("403 for a non-manager, even when the project is not a draft", async () => {
    authAs(coordinador);
    mocks.proyectoFindFirst.mockResolvedValue(proyecto("EN_EJECUCION"));
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(403);
  });

  // 3.14 T2: EN_EJECUCION now assembles a request; every other state outside BORRADOR still refuses.
  it.each(["SUSPENDIDO", "CERRADO", "CANCELADO", "PLANIFICACION"])("409 INVALID_STATE in %s, before reading the body", async (estado) => {
    mocks.proyectoFindFirst.mockResolvedValue(proyecto(estado));
    const response = await POST(subida(Buffer.alloc(IMPORT_MAX_BYTES + 10)), ctx);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "INVALID_STATE",
      error: "Solo se puede subir una plantilla en un proyecto en Borrador o en ejecución.",
    });
    expect(IMPORT_STATE_MESSAGE).toBe("Solo se puede subir una plantilla en un proyecto en Borrador o en ejecución.");
    expect(mocks.solicitudCreate).not.toHaveBeenCalled();
  });

  it("413 FILE_TOO_LARGE before any 400 (an oversized non-xlsx is 413, not a type error)", async () => {
    const response = await POST(subida(Buffer.alloc(IMPORT_MAX_BYTES + 1), { nombre: "grande.txt" }), ctx);
    expect(response.status).toBe(413);
    expect((await response.json()).code).toBe("FILE_TOO_LARGE");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("413 from the declared Content-Length without reading the body", async () => {
    const request = new Request("http://localhost/api/v1/projects/pry-1/import", {
      method: "POST",
      headers: { "content-length": String(IMPORT_MAX_BYTES * 3), "content-type": "multipart/form-data; boundary=x" },
      body: "x",
    });
    const response = await POST(request, ctx);
    expect(response.status).toBe(413);
  });

  it("400 when the multipart body is not parseable", async () => {
    const request = new Request("http://localhost/api/v1/projects/pry-1/import", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "hola",
    });
    const response = await POST(request, ctx);
    expect(response.status).toBe(400);
  });

  it("400 when the file field is missing", async () => {
    const form = new FormData();
    form.set("modo", "validar");
    const response = await POST(
      new Request("http://localhost/api/v1/projects/pry-1/import", { method: "POST", body: form }),
      ctx,
    );
    expect(response.status).toBe(400);
  });

  it("400 for a file that is not .xlsx", async () => {
    const response = await POST(subida(valido, { nombre: "plantilla.pdf", tipo: "application/pdf" }), ctx);
    expect(response.status).toBe(400);
  });

  it("400 for an .xlsx that is not a real workbook", async () => {
    const response = await POST(subida("no soy un zip"), ctx);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("El archivo no es una plantilla válida.");
  });
});

describe("POST /projects/:id/import — validation report", () => {
  it("S7: the same activity and rubro on two rows is rejected with row and column, and nothing is written", async () => {
    const response = await POST(subida(duplicada), ctx);
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.reporte.errores).toEqual([
      {
        regla: "V-11",
        hoja: "7. Presupuesto",
        fila: 10,
        columna: "B",
        valor: "R12",
        mensaje: "La actividad «1.2» ya tiene el rubro «R12» en la fila 5: cada combinación de actividad y rubro va en una sola fila.",
      },
    ]);
    expect(body.reporte.truncado).toBe(false);
    expect(body.reporte.resumen["V-11"]).toBe(1);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.importarPlantilla).not.toHaveBeenCalled();
  });

  it("A2: a pre-T11 template is rejected with findings that name the new layout", async () => {
    const response = await POST(subida(anterior), ctx);
    expect(response.status).toBe(400);
    const { reporte } = await response.json();
    const v01 = reporte.errores.filter((e: { regla: string }) => e.regla === "V-01");
    expect(v01.map((e: { hoja: string }) => e.hoja)).toEqual(["8. Programación", "1. Instrucciones", "7. Presupuesto"]);
    for (const e of v01) expect(e.mensaje).toContain("Código de actividad, Rubro y Valor");
    expect(mocks.importarPlantilla).not.toHaveBeenCalled();
  });

  it("applies the same report to a dry run", async () => {
    const response = await POST(subida(duplicada, { modo: "validar" }), ctx);
    expect(response.status).toBe(400);
    expect((await response.json()).reporte.errores.length).toBeGreaterThan(0);
  });
});

describe("POST /projects/:id/import — budget that differs from the total (PO feedback 2026-10-23)", () => {
  it("the dry run is valid and reports only the W-02 warning", async () => {
    const response = await POST(subida(v12, { modo: "validar" }), ctx);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.valido).toBe(true);
    expect(body.importado).toBe(false);
    expect(body.advertencias.map((a: { regla: string }) => a.regla)).toEqual(["W-02"]);
    expect(mocks.importarPlantilla).not.toHaveBeenCalled();
  });

  it("imports with the budget sum as the project total", async () => {
    const response = await POST(subida(v12), ctx);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.importado).toBe(true);
    expect(body.advertencias.map((a: { regla: string }) => a.regla)).toEqual(["W-02"]);
    expect(mocks.importarPlantilla).toHaveBeenCalledTimes(1);
    const [, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, { plan: { proyecto: { valorTotalCents: bigint } } }];
    expect(args.plan.proyecto.valorTotalCents).toBe(BigInt(17_736_000_000));
  });
});

describe("POST /projects/:id/import — activity type (T13.8, S7)", () => {
  it("a Transversal row that names an objective is rejected with row and column, and nothing is written", async () => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load((await generarPlantilla(fixtureConTransversal())) as never);
    workbook.getWorksheet("4. Actividades")!.getCell("B6").value = "OE1";
    const response = await POST(subida(Buffer.from(await workbook.xlsx.writeBuffer())), ctx);

    expect(response.status).toBe(400);
    expect((await response.json()).reporte.errores).toEqual([
      {
        regla: "V-06",
        hoja: "4. Actividades",
        fila: 6,
        columna: "B",
        valor: "OE1",
        mensaje: "Una actividad transversal no lleva objetivo: deja vacío el código objetivo (va en «Gestión del proyecto»).",
      },
    ]);
    expect(mocks.importarPlantilla).not.toHaveBeenCalled();
  });

  it("imports a Transversal activity with its type, no objective and a proposal of one cell per month", async () => {
    const validar = await POST(subida(await generarPlantilla(fixtureConTransversal()), { modo: "validar" }), ctx);
    expect(validar.status).toBe(200);
    // The ten F-X1 cells plus G.1's four months (October to January).
    expect((await validar.json()).resumen).toMatchObject({ actividades: 5, celdas_programacion: 14 });

    const response = await POST(subida(await generarPlantilla(fixtureConTransversal())), ctx);
    expect(response.status).toBe(200);
    const [, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, { plan: { actividades: { codigo: string; tipo: string; objetivoCodigo: string }[] } }];
    expect(args.plan.actividades.find((a) => a.codigo === "G.1")).toMatchObject({ tipo: "TRANSVERSAL", objetivoCodigo: "" });
  });

  it("a 2026.2 workbook without «Tipo» validates and imports as before, every activity Normal", async () => {
    const sinTipo = await plantillaSinTipo(valido);
    const validar = await POST(subida(sinTipo, { modo: "validar" }), ctx);
    expect(validar.status).toBe(200);
    expect((await validar.json()).resumen).toEqual({
      objetivos: 1,
      actividades: 4,
      entregables: 7,
      indicadores: 2,
      rubros: 8,
      celdas_programacion: 10,
    });

    const response = await POST(subida(sinTipo), ctx);
    expect(response.status).toBe(200);
    const [, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, { plan: { actividades: { tipo: string }[] } }];
    expect(args.plan.actividades.map((a) => a.tipo)).toEqual(["NORMAL", "NORMAL", "NORMAL", "NORMAL"]);
  });
});

describe("POST /projects/:id/import — dry run", () => {
  it("modo=validar answers the summary and writes nothing", async () => {
    const response = await POST(subida(valido, { modo: "validar" }), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      importado: false,
      valido: true,
      resumen: { objetivos: 1, actividades: 4, entregables: 7, indicadores: 2, rubros: 8, celdas_programacion: 10 },
      fusion: FUSION,
      advertencias: [],
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.importarPlantilla).not.toHaveBeenCalled();
    // T6 advisory 3: the counts are taken on the snapshot the preview validated (its fingerprint).
    expect(mocks.contarFusion).toHaveBeenCalledWith(
      expect.anything(),
      "pry-1",
      expect.objectContaining({ actividades: expect.any(Array) }),
      huellaExistente(undefined),
    );
  });

  it("T6 advisory 3: answers the apply's 409 when the structure changed between the preview's validation and its counts", async () => {
    mocks.contarFusion.mockRejectedValue(new RespuestaAbortada(apiError(ESTRUCTURA_CAMBIO_MESSAGE, 409, "CONFLICT")));
    const response = await POST(subida(valido, { modo: "validar" }), ctx);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: ESTRUCTURA_CAMBIO_MESSAGE, code: "CONFLICT" });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("T6 advisory 6: a suspended línea and an inactive municipio already on the project neither block nor drop out of the plan", async () => {
    const contexto = fixtureContextoFX1();
    contexto.lineas = contexto.lineas.map((l) => (l.codigo === "LE03" ? { ...l, activo: false } : l));
    contexto.municipios = contexto.municipios.map((m) => (m.nombre === "Montería" ? { ...m, activo: false } : m));
    mocks.cargarContexto.mockResolvedValue(contexto);
    mocks.cargarExistente.mockResolvedValue({
      proyecto: {
        fechaInicio: "2026-10-05",
        fechaFin: "2027-01-29",
        beneficiariosMeta: 500,
        lineas: ["LE03", "LE02"],
        municipios: ["Montería (Córdoba)", "Cereté (Córdoba)"],
      },
      objetivos: [{ codigo: "OE1" }],
      actividades: [],
      entregables: [],
      indicadores: [],
      lineas: [],
    });

    const response = await POST(subida(valido), ctx);

    expect(response.status).toBe(200);
    const [, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, { plan: { proyecto: { lineas: unknown; municipioIds: unknown } } }];
    expect(args.plan.proyecto.lineas).toEqual([
      { id: "linea-LE03", principal: true },
      { id: "linea-LE02", principal: false },
    ]);
    expect(args.plan.proyecto.municipioIds).toEqual(["municipio-23001", "municipio-23162"]);
  });

  // odd/tasks/reimportar-plantilla.md S3: an empty «2. Proyecto» cell keeps the project's value.
  it("on a project with structure, an empty Proyecto cell is completed from the project before validating", async () => {
    mocks.cargarExistente.mockResolvedValue({
      proyecto: { fechaInicio: "2026-10-05", fechaFin: "2027-01-29", beneficiariosMeta: 321, lineas: ["LE03"], municipios: ["Montería (Córdoba)"] },
      objetivos: [{ codigo: "OE1" }],
      actividades: [],
      entregables: [],
      indicadores: [],
      lineas: [],
    });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(valido as never);
    const hoja = workbook.getWorksheet("2. Proyecto")!;
    hoja.eachRow((fila) => {
      if (fila.getCell(1).value === "Meta de beneficiarios") fila.getCell(2).value = null;
    });
    const sinMeta = Buffer.from(await workbook.xlsx.writeBuffer());

    const response = await POST(subida(sinMeta), ctx);

    expect(response.status).toBe(200);
    expect(mocks.cargarExistente).toHaveBeenCalledWith(expect.anything(), "pry-1");
    const [, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, { plan: { proyecto: { beneficiariosMeta: number } } }];
    expect(args.plan.proyecto.beneficiariosMeta).toBe(321);
    expect((await response.json()).fusion).toEqual(FUSION);
  });

  // B6: the dry run reports money on a disabled rubro, so «válida» is never followed by a failed apply.
  it("modo=validar reports money on a rubro disabled for the project, with the apply message, and writes nothing", async () => {
    const contexto = fixtureContextoFX1();
    contexto.rubros = contexto.rubros.map((r) => (r.codigo === "R06" ? { ...r, nombre: "Viáticos", deshabilitado: true } : r));
    mocks.cargarContexto.mockResolvedValue(contexto);
    const response = await POST(subida(valido, { modo: "validar" }), ctx);
    expect(response.status).toBe(400);
    const { reporte } = await response.json();
    expect(reporte.errores).toEqual([
      expect.objectContaining({ regla: "V-11", hoja: "7. Presupuesto", columna: "B", valor: "R06", mensaje: "El rubro R06 Viáticos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos." }),
    ]);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("modo=validar of a valid template is unchanged when no rubro is disabled", async () => {
    const contexto = fixtureContextoFX1();
    contexto.rubros = contexto.rubros.map((r) => ({ ...r, nombre: r.codigo, deshabilitado: false }));
    mocks.cargarContexto.mockResolvedValue(contexto);
    const response = await POST(subida(valido, { modo: "validar" }), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      importado: false,
      valido: true,
      resumen: { objetivos: 1, actividades: 4, entregables: 7, indicadores: 2, rubros: 8, celdas_programacion: 10 },
      fusion: FUSION,
      advertencias: [],
    });
  });

  it("?dry_run=1 is the same dry run", async () => {
    const response = await POST(subida(valido, { query: "?dry_run=1" }), ctx);
    expect(response.status).toBe(200);
    expect((await response.json()).importado).toBe(false);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("POST /projects/:id/import — apply", () => {
  it("runs the writer exactly once in one transaction and returns the lote", async () => {
    authAs(gerencia);
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.importado).toBe(true);
    expect(body.lote_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.resumen.actividades).toBe(4);
    expect(body.advertencias).toEqual([]);

    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.transaction.mock.calls[0]?.[1]).toEqual({ timeout: 60_000, maxWait: 10_000 });
    expect(mocks.importarPlantilla).toHaveBeenCalledTimes(1);
    const [tx, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(tx).toEqual({ marca: "tx" });
    expect(args.proyectoId).toBe("pry-1");
    expect(args.usuarioId).toBe("ger-1");
    expect(args.loteId).toBe(body.lote_id);
    expect((args.plan as { actividades: unknown[] }).actividades).toHaveLength(4);
  });

  // Verifier finding: the writer checks under the lock that the structure is still the validated one.
  it("hands the writer the fingerprint of the snapshot it validated", async () => {
    const existente = {
      proyecto: { fechaInicio: "2026-10-05", fechaFin: "2027-01-29", beneficiariosMeta: 500, lineas: ["LE03"], municipios: ["Montería (Córdoba)"] },
      objetivos: [{ codigo: "OE1" }],
      actividades: [],
      entregables: [],
      indicadores: [],
      lineas: [],
    };
    mocks.cargarExistente.mockResolvedValue(existente);
    expect((await POST(subida(valido), ctx)).status).toBe(200);
    const [, args] = mocks.importarPlantilla.mock.calls[0] as [unknown, { huella: string }];
    expect(args.huella).toBe(huellaExistente(existente));
    expect(args.huella).not.toBe(huellaExistente(undefined));
  });

  it("answers the writer's 409 when the structure changed after the validation", async () => {
    mocks.importarPlantilla.mockRejectedValue(new RespuestaAbortada(apiError(ESTRUCTURA_CAMBIO_MESSAGE, 409, "CONFLICT")));
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: ESTRUCTURA_CAMBIO_MESSAGE, code: "CONFLICT" });
  });

  it("accepts the legacy `file` field name", async () => {
    const response = await POST(subida(valido, { campo: "file" }), ctx);
    expect(response.status).toBe(200);
  });

  it("maps an abort raised inside the writer to its own response", async () => {
    mocks.importarPlantilla.mockRejectedValue(
      new RespuestaAbortada(apiError("Solo se puede editar.", 409, "INVALID_STATE")),
    );
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(409);
  });

  it("answers the 500 envelope when the writer fails unexpectedly", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.importarPlantilla.mockRejectedValue(new Error("boom"));
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(500);
    expect((await response.json()).code).toBe("INTERNAL_ERROR");
  });
});

describe("modo (X2)", () => {
  it("rejects an unknown modo with 400 and writes nothing", async () => {
    const res = await POST(subida(valido, { modo: "aplicarr" }), ctx);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "El modo debe ser «validar» o «aplicar».",
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

// 3.14 T2 (S1, S6): in execution the template does not write — it assembles ONE modification request.
describe("POST /projects/:id/import — project in execution (3.14 T2)", () => {
  /** The executing project: F-V1 plus the structure the v2 snapshot freezes. */
  const vivo = (): LiveProyecto => ({
    ...liveF_V1(),
    objetivos: [{ codigo: "OE1", descripcion: "Fortalecer las capacidades productivas de las unidades textiles del municipio." }],
    lineas: [
      { codigo: "LE03", principal: true },
      { codigo: "LE02", principal: false },
    ],
    municipios: [{ nombre: "Montería", departamento: "Córdoba" }],
  });
  const snapshotVivo = (): SnapshotV2 => {
    const s = buildSnapshot(vivo());
    if (s.schema !== 2) throw new Error("fixture without structure");
    return s;
  };
  const coordinadorMiembro = { id: "coord-1", rol: "COORDINADOR" } as Usuario;
  const tx = {
    solicitudModificacion: { create: mocks.solicitudCreate },
    auditoriaCambio: { create: mocks.auditoriaCreate },
    versionProyecto: { create: mocks.versionCreate },
    lineaPresupuestal: mocks.linea,
  };

  beforeEach(() => {
    mocks.proyectoFindFirst.mockResolvedValue(proyecto("EN_EJECUCION"));
    const contexto = fixtureContextoFX1();
    contexto.proyecto.estado = "EN_EJECUCION";
    mocks.cargarContexto.mockResolvedValue(contexto);
    mocks.loadLive.mockResolvedValue({ entrada: {}, live: vivo() });
    mocks.versionAggregate.mockResolvedValue({ _max: { numero: 3 } });
    mocks.usuarioFindMany.mockImplementation(async () => [{ id: "adm-1", nombre: "Ada Admin" }]);
    mocks.transaction.mockImplementation(async (fn: (cliente: unknown) => Promise<unknown>) => fn(tx));
    mocks.solicitudCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "sol-1",
      tipo: data.tipo,
      motivo: data.motivo,
      detalle: data.detalle,
      version_base_numero: data.version_base_numero,
      estado: "PENDIENTE",
      solicitado_por_id: data.solicitado_por_id,
      solicitado_at: new Date("2026-12-09T15:00:00.000Z"),
      decidido_por_id: null,
      decidido_at: null,
      comentario_decision: null,
      version: null,
    }));
  });

  const sinEscrituras = () => {
    expect(mocks.importarPlantilla).not.toHaveBeenCalled();
    expect(mocks.contarFusion).not.toHaveBeenCalled();
    expect(mocks.versionCreate).not.toHaveBeenCalled();
    for (const escritura of Object.values(mocks.linea)) expect(escritura).not.toHaveBeenCalled();
  };

  it("202: a valid template creates ONE PENDIENTE PLANTILLA request on the vigente version and writes no structure", async () => {
    const response = await POST(subida(valido), ctx);

    expect(response.status).toBe(202);
    const body = await response.json();
    sinEscrituras();
    expect(mocks.solicitudCreate).toHaveBeenCalledTimes(1);
    const [{ data }] = mocks.solicitudCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
    expect(data).toMatchObject({
      proyecto_id: "pry-1",
      tipo: "PLANTILLA",
      estado: "PENDIENTE",
      version_base_numero: 3,
      solicitado_por_id: "adm-1",
    });
    const detalle = data.detalle as CambioPlan[];
    // The plan, applied to the live project, is exactly the project the template describes.
    expect(detalle.length).toBeGreaterThan(0);
    expect(detalle).toContainEqual({
      elemento: "municipio",
      clave: "Cereté (Córdoba)",
      accion: "crear",
      antes: null,
      despues: { nombre: "Cereté", departamento: "Córdoba" },
    });
    expect(() => aplicarPlan(snapshotVivo(), detalle)).not.toThrow();
    const resumen = resumenPlan(detalle);
    expect(data.motivo).toBe(
      `Plantilla «plantilla.xlsx»: ${resumen.porAccion.crear} por crear, ${resumen.porAccion.actualizar} por actualizar y ${resumen.porAccion.quitar} por quitar.`,
    );

    expect(body).toEqual({
      importado: false,
      solicitud: {
        id: "sol-1",
        tipo: "PLANTILLA",
        motivo: data.motivo,
        detalle,
        version_base_numero: 3,
        estado: "PENDIENTE",
        solicitado_por: { id: "adm-1", nombre: "Ada Admin" },
        solicitado_at: "2026-12-09T15:00:00.000Z",
        decidido_por: null,
        decidido_at: null,
        comentario_decision: null,
        version_numero: null,
      },
      resumen,
      advertencias: [],
    });

    // Audited the way every request creation is: one SOLICITAR row, never an import summary.
    expect(mocks.auditoriaCreate).toHaveBeenCalledTimes(1);
    const [{ data: auditoria }] = mocks.auditoriaCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
    expect(auditoria).toMatchObject({ accion: "SOLICITAR", entidad: "solicitud", entidad_id: "sol-1", proyecto_id: "pry-1" });
    expect(JSON.stringify(auditoria)).not.toContain("actualizacion_plantilla");
  });

  // Decision pinned (L3, «agregar y quitar»): in execution the template is the WHOLE structure. A row the project has
  // and the template does not name is planned as `quitar` and counted, unlike the BORRADOR re-import, which keeps it.
  it("a row of the project that the template does not name is planned as quitar and counted in resumen", async () => {
    const conExtra = vivo();
    conExtra.entregables.push({ codigo: "1.4-E9", actividad_codigo: "1.4", descripcion: "Registro fotográfico", cantidad_meta: "2", unidad: "Registro" });
    conExtra.indicadores.push({ codigo: "IND-09", objetivo_codigo: "OE1", nombre: "Ferias", meta: "3", unidad: "Ferias", linea_base: null });
    mocks.loadLive.mockResolvedValue({ entrada: {}, live: conExtra });

    const response = await POST(subida(valido), ctx);

    expect(response.status).toBe(202);
    const body = await response.json();
    const detalle = body.solicitud.detalle as CambioPlan[];
    expect(detalle).toContainEqual({
      elemento: "entregable",
      clave: "1.4-E9",
      accion: "quitar",
      antes: { codigo: "1.4-E9", actividad_codigo: "1.4", descripcion: "Registro fotográfico", cantidad_meta: "2", unidad: "Registro" },
      despues: null,
    });
    expect(detalle).toContainEqual({
      elemento: "indicador",
      clave: "IND-09",
      accion: "quitar",
      antes: { codigo: "IND-09", objetivo_codigo: "OE1", nombre: "Ferias", meta: "3", unidad: "Ferias", linea_base: null },
      despues: null,
    });
    const quitados = detalle.filter((c) => c.accion === "quitar");
    expect(body.resumen.porAccion.quitar).toBe(quitados.length);
    expect(body.resumen.porElemento).toContainEqual(expect.objectContaining({ elemento: "entregable", quitar: 1 }));
    expect(body.resumen.porElemento).toContainEqual(expect.objectContaining({ elemento: "indicador", quitar: 1 }));
    expect(quitados.map((c) => c.clave)).toEqual(expect.arrayContaining(["1.4-E9", "IND-09"]));
    sinEscrituras();
  });

  it("a member of the team (COORDINADOR) may assemble the request (S3)", async () => {
    authAs(coordinadorMiembro);
    mocks.proyectoFindFirst.mockResolvedValue({ ...proyecto("EN_EJECUCION"), miembros: [{ id: "m-1" }] });
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(202);
    const [{ data }] = mocks.solicitudCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
    expect(data.solicitado_por_id).toBe("coord-1");
  });

  it("modo=validar answers 200 with what would change and creates nothing", async () => {
    const response = await POST(subida(valido, { modo: "validar" }), ctx);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.importado).toBe(false);
    expect(body.valido).toBe(true);
    expect(body.advertencias).toEqual([]);
    expect(body.resumen).toEqual(resumenPlan(body.cambios));
    expect(body.cambios).toContainEqual(expect.objectContaining({ elemento: "municipio", clave: "Cereté (Córdoba)", accion: "crear" }));
    expect(mocks.solicitudCreate).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.auditoriaCreate).not.toHaveBeenCalled();
    sinEscrituras();
  });

  it("an invalid template answers the same 400 report and creates nothing", async () => {
    const response = await POST(subida(duplicada), ctx);
    expect(response.status).toBe(400);
    expect((await response.json()).reporte.errores.map((e: { regla: string }) => e.regla)).toEqual(["V-11"]);
    expect(mocks.solicitudCreate).not.toHaveBeenCalled();
    sinEscrituras();
  });

  it("a template that changes nothing answers 400 and creates nothing", async () => {
    // The project the template describes, as the live tables would read it once the request is approved.
    const validar = await POST(subida(valido, { modo: "validar" }), ctx);
    const { cambios } = (await validar.json()) as { cambios: CambioPlan[] };
    const igual: LiveProyecto = aplicarPlan(snapshotVivo(), cambios);
    mocks.loadLive.mockResolvedValue({ entrada: {}, live: igual });

    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "La plantilla no cambia nada del proyecto: no hay modificación que solicitar.",
    });
    expect(mocks.solicitudCreate).not.toHaveBeenCalled();
  });

  // Download -> re-upload without changes must propose nothing, also for the budget lines the file cannot express.
  describe("an unchanged download re-uploaded", () => {
    const SIN_CAMBIOS = { code: "VALIDATION_ERROR", error: "La plantilla no cambia nada del proyecto: no hay modificación que solicitar." };

    /** The live project exactly as the F-X1 template describes it (what the tables hold once it is approved). */
    const proyectoDeLaPlantilla = async (): Promise<LiveProyecto> => {
      const validar = await POST(subida(valido, { modo: "validar" }), ctx);
      const { cambios } = (await validar.json()) as { cambios: CambioPlan[] };
      mocks.solicitudCreate.mockClear();
      return aplicarPlan(snapshotVivo(), cambios);
    };

    it("answers the empty-change 400 and creates no request", async () => {
      mocks.loadLive.mockResolvedValue({ entrada: {}, live: await proyectoDeLaPlantilla() });
      const response = await POST(subida(valido), ctx);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(SIN_CAMBIOS);
      expect(mocks.solicitudCreate).not.toHaveBeenCalled();
      sinEscrituras();
    });

    it("the same with a budget line of a rubro disabled for the project (the download leaves it out)", async () => {
      const live = await proyectoDeLaPlantilla();
      // B6: disabled at $0, still in the version through a programming cell it kept.
      live.presupuesto.push({ rubro_codigo: "R14", codigo_linea: "1.1|R14", rubro_nombre: "Oficina", asignado: "0.00" });
      live.programacion.push({ rubro_codigo: "R14", codigo_linea: "1.1|R14", periodo: "2026-10", valor: "50000.00" });
      mocks.loadLive.mockResolvedValue({ entrada: {}, live });
      const contexto = fixtureContextoFX1();
      contexto.proyecto.estado = "EN_EJECUCION";
      contexto.rubros = contexto.rubros.map((r) => (r.codigo === "R14" ? { ...r, nombre: "Oficina", deshabilitado: true } : r));
      mocks.cargarContexto.mockResolvedValue(contexto);

      const response = await POST(subida(valido), ctx);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(SIN_CAMBIOS);
      expect(mocks.solicitudCreate).not.toHaveBeenCalled();
    });

    /** F-X1 plus the legacy line R05 as the download writes it: an empty activity cell. */
    const conLegada = (valor: string) => {
      const input = fixtureF_X1("valido");
      input.presupuesto = [...input.presupuesto, { actividadCodigo: null, rubroCodigo: "R05", valor }];
      return generarPlantilla(input);
    };
    const liveConLegada = async () => {
      const live = await proyectoDeLaPlantilla();
      live.proyecto.valor_total = fromCents(toCents(live.proyecto.valor_total) + toCents("500000"));
      live.presupuesto.push({ rubro_codigo: "R05", codigo_linea: "R05", rubro_nombre: "Alistamiento", asignado: "500000.00" });
      live.programacion.push({ rubro_codigo: "R05", codigo_linea: "R05", periodo: "2026-10", valor: "500000.00" });
      return live;
    };

    it("the same with a legacy line keyed by rubro only, written back with an empty activity", async () => {
      mocks.loadLive.mockResolvedValue({ entrada: {}, live: await liveConLegada() });
      const response = await POST(subida(await conLegada("500000")), ctx);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual(SIN_CAMBIOS);
      expect(mocks.solicitudCreate).not.toHaveBeenCalled();
    });

    it("a legacy line whose amount was edited is still refused by the validator (the file cannot change it)", async () => {
      mocks.loadLive.mockResolvedValue({ entrada: {}, live: await liveConLegada() });
      const response = await POST(subida(await conLegada("600000")), ctx);
      expect(response.status).toBe(400);
      const { reporte } = await response.json();
      expect(reporte.errores).toEqual([expect.objectContaining({ regla: "V-06", hoja: "7. Presupuesto", valor: null })]);
      expect(mocks.solicitudCreate).not.toHaveBeenCalled();
    });

    it("a file that genuinely removes a line the project can express still plans the removal", async () => {
      mocks.loadLive.mockResolvedValue({ entrada: {}, live: await proyectoDeLaPlantilla() });
      const input = fixtureF_X1("valido");
      input.presupuesto = input.presupuesto.filter((l) => !(l.actividadCodigo === "1.4" && l.rubroCodigo === "R15"));

      const response = await POST(subida(await generarPlantilla(input)), ctx);

      expect(response.status).toBe(202);
      const body = await response.json();
      const detalle = body.solicitud.detalle as CambioPlan[];
      const quitados = detalle.filter((c) => c.accion === "quitar");
      expect(quitados[0]).toEqual({
        elemento: "presupuesto",
        clave: "1.4|R15",
        accion: "quitar",
        antes: { rubro_codigo: "R15", codigo_linea: "1.4|R15", rubro_nombre: "Dotación", asignado: "320000.00" },
        despues: null,
      });
      expect(quitados.slice(1).every((c) => c.elemento === "programacion" && c.clave.startsWith("1.4|R15|"))).toBe(true);
      expect(body.resumen.porAccion.quitar).toBe(quitados.length);
      // Nothing else is removed: the lines the file cannot express (F-V1's legacy ones) stay.
      expect(detalle.some((c) => c.accion === "quitar" && !c.clave.startsWith("1.4|R15"))).toBe(false);
    });
  });

  it("409 when the project has no approved version to base the request on", async () => {
    mocks.versionAggregate.mockResolvedValue({ _max: { numero: null } });
    const response = await POST(subida(valido), ctx);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: "INVALID_STATE", error: "El proyecto no tiene línea base aprobada." });
    expect(mocks.solicitudCreate).not.toHaveBeenCalled();
  });
});
