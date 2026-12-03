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
}));

vi.mock("@/lib/supabase/server", () => ({ requireApiUser: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    proyecto: { findFirst: mocks.proyectoFindFirst },
    $transaction: mocks.transaction,
  },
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
import { POST } from "./route";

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

  it("409 INVALID_STATE outside BORRADOR, before reading the body", async () => {
    mocks.proyectoFindFirst.mockResolvedValue(proyecto("EN_EJECUCION"));
    const response = await POST(subida(Buffer.alloc(IMPORT_MAX_BYTES + 10)), ctx);
    expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("INVALID_STATE");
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
    expect(mocks.contarFusion).toHaveBeenCalledWith(expect.anything(), "pry-1", expect.objectContaining({ actividades: expect.any(Array) }));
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
