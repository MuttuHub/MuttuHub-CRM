// @vitest-environment node
// POST /api/v1/projects/:id/expenses/import — one workbook, one row per expense, no supports (S2):
// the gate of "Registrar gasto", file guards, the 400 for file-level errors, the validate-only preview
// (every row valid or invalid with its reason) and the apply (only the valid rows, one transaction,
// one shared audit batch). The database is mocked; parsing, rules and the writer are the real ones.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";
import { Prisma } from "@prisma/client";
import type { Usuario } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  proyectoFindFirst: vi.fn(),
  rubroFindMany: vi.fn(),
  lineaFindMany: vi.fn(),
  gastoFindMany: vi.fn(),
  proyectoMiembroFindMany: vi.fn(),
  aggregate: vi.fn(),
  programadoAggregate: vi.fn(),
  ejecutadoGroupBy: vi.fn(),
  programadoGroupBy: vi.fn(),
  gerentes: vi.fn(),
  notificar: vi.fn(),
  create: vi.fn(),
  soporteCreate: vi.fn(),
  // S9/T14.2-B2: el lote del importador suma las filas del reparto; estas filas de plantilla se escriben sin
  // reparto (el modelo es de la importación, T14.3), así que la lectura llega vacía y los importes no cambian.
  repartoFindMany: vi.fn(),
  // S9/T14.3: la importación escribe la cabecera y sus filas del reparto en la misma transacción.
  repartoCreateMany: vi.fn(),
  transaction: vi.fn(),
  // 3.9a: el bloqueo del proyecto y la comprobación de rubros que corre debajo de él, antes de aplicar el archivo.
  lock: vi.fn(),
  txDeshabilitados: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ requireApiUser: vi.fn() }));
vi.mock("@/lib/api/audit-cambios", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/audit-cambios")>();
  return { ...actual, logChange: vi.fn(), logChanges: vi.fn() };
});
vi.mock("@/lib/db", () => {
  const tx = {
    $queryRaw: mocks.lock,
    lineaPresupuestal: { findMany: mocks.lineaFindMany },
    proyectoRubroDeshabilitado: { findMany: mocks.txDeshabilitados },
    gasto: { aggregate: mocks.aggregate, groupBy: mocks.ejecutadoGroupBy, create: mocks.create },
    gastoReparto: { findMany: mocks.repartoFindMany, createMany: mocks.repartoCreateMany },
    soporteProyecto: { create: mocks.soporteCreate },
    programacionPeriodo: { aggregate: mocks.programadoAggregate, groupBy: mocks.programadoGroupBy },
    usuario: { findMany: mocks.gerentes },
    notificacion: { createMany: mocks.notificar },
  };
  return {
    db: {
      proyecto: { findFirst: mocks.proyectoFindFirst },
      rubro: { findMany: mocks.rubroFindMany },
      lineaPresupuestal: { findMany: mocks.lineaFindMany },
      gasto: { findMany: mocks.gastoFindMany, aggregate: mocks.aggregate, groupBy: mocks.ejecutadoGroupBy },
      gastoReparto: { findMany: mocks.repartoFindMany },
      programacionPeriodo: { aggregate: mocks.programadoAggregate, groupBy: mocks.programadoGroupBy },
      proyectoMiembro: { findMany: mocks.proyectoMiembroFindMany },
      $transaction: mocks.transaction.mockImplementation(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    },
  };
});

import { requireApiUser } from "@/lib/supabase/server";
import { logChanges } from "@/lib/api/audit-cambios";
import { RUBRO_SIN_ASIGNADO_MESSAGE, REPARTO_SUMA_MESSAGE } from "@/lib/api/gastos";
import { IMPORT_MAX_BYTES } from "@/lib/proyectos/plantilla/columns";
import { ENCABEZADOS_GASTOS, MAX_FILAS_GASTOS } from "@/lib/proyectos/gastos-import/parse";
import { POST } from "./route";

const gerencia = { id: "ger-1", rol: "GERENCIA" } as Usuario;
const coordinador = { id: "coord-1", rol: "COORDINADOR" } as Usuario;
const colaborador = { id: "colab-1", rol: "COLABORADOR" } as Usuario;

const ctx = { params: Promise.resolve({ id: "pry-1" }) };
const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const proyecto = (estado = "EN_EJECUCION", miembro = false) =>
  ({
    id: "pry-1",
    estado,
    fecha_inicio: new Date("2026-10-05"),
    fecha_fin: new Date("2027-01-29"),
    miembros: miembro ? [{ id: "m-1" }] : [],
  }) as never;

const rubroTransporte = { id: "rub-1", codigo: "R12", nombre: "Transporte" };
const rubroViaticos = { id: "rub-2", codigo: "R10", nombre: "Viáticos" };
const rubroSinAsignar = { id: "rub-3", codigo: "R99", nombre: "Sin asignar" };

type Celda = string | number | null;
const fila = (data: Partial<Record<(typeof ENCABEZADOS_GASTOS)[number], Celda>> = {}): Celda[] => {
  const base: Record<string, Celda> = {
    Rubro: "Transporte",
    "Fecha del documento": "2026-10-15",
    "Tipo de soporte": "Factura de proveedor",
    Tercero: "Proveedor SAS",
    "Tipo de identificación": "NIT",
    "Número de identificación": "900.123.456-7",
    "Número de documento": "FE-0123",
    Descripción: "Tiquetes del equipo",
    Subtotal: 1500000.5,
    IVA: 0,
    Total: null,
    Periodo: null,
    "Enlace del soporte": "https://drive.google.com/soporte",
    "Código de actividad": null,
    ...data,
  };
  return ENCABEZADOS_GASTOS.map((h) => base[h] ?? null);
};

async function libro(filas: Celda[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const hoja = workbook.addWorksheet("Gastos");
  hoja.addRow([...ENCABEZADOS_GASTOS]);
  for (const f of filas) hoja.addRow(f);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function subida(
  contenido: Buffer | string,
  opciones: { nombre?: string; tipo?: string; campo?: string; modo?: string; headers?: Record<string, string> } = {},
): Request {
  const form = new FormData();
  form.set(
    opciones.campo ?? "archivo",
    new File([typeof contenido === "string" ? contenido : new Uint8Array(contenido)], opciones.nombre ?? "gastos.xlsx", {
      type: opciones.tipo ?? XLSX_MIME,
    }),
  );
  if (opciones.modo) form.set("modo", opciones.modo);
  return new Request("http://localhost/api/v1/projects/pry-1/expenses/import", {
    method: "POST",
    body: form,
    headers: opciones.headers,
  });
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({ ok: true, usuario, supabaseUser: {} as never });
}

/**
 * Overspend queries of one request: the per-row aggregates of the previous shape plus the two grouped
 * loads of the batch. Counting both lets the same test fail on the N+1 shape (one pair per row) and
 * pass on the batch one (exactly two queries, whatever the number of rows).
 */
const consultasSobregasto = () =>
  mocks.aggregate.mock.calls.length +
  mocks.programadoAggregate.mock.calls.length +
  mocks.ejecutadoGroupBy.mock.calls.length +
  mocks.programadoGroupBy.mock.calls.length;

let creados = 0;
beforeEach(() => {
  creados = 0;
  authAs(gerencia);
  mocks.proyectoFindFirst.mockResolvedValue(proyecto());
  mocks.rubroFindMany.mockResolvedValue([rubroTransporte, rubroViaticos, rubroSinAsignar]);
  // 3.9a: el bloqueo devuelve el proyecto vivo y ningún rubro deshabilitado, salvo el caso que lo diga.
  mocks.lock.mockResolvedValue([
    { estado: "EN_EJECUCION", valor_total: null, fecha_inicio: null, fecha_fin: null, beneficiarios_meta: null },
  ]);
  mocks.txDeshabilitados.mockResolvedValue([]);
  mocks.lineaFindMany.mockResolvedValue([
    { id: "lin-1", monto_proyectado_cop: new Prisma.Decimal("24000000"), rubro: rubroTransporte },
    { id: "lin-2", monto_proyectado_cop: new Prisma.Decimal("5000000"), rubro: rubroViaticos },
    { id: "lin-3", monto_proyectado_cop: new Prisma.Decimal("0"), rubro: rubroSinAsignar },
  ]);
  mocks.repartoCreateMany.mockResolvedValue({ count: 1 });
  mocks.gastoFindMany.mockResolvedValue([]);
  mocks.repartoFindMany.mockResolvedValue([]);
  mocks.proyectoMiembroFindMany.mockResolvedValue([]);
  mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: null } });
  // The fixture lines have a full monthly programming, so only the tests that say so warn.
  mocks.programadoAggregate.mockResolvedValue({ _sum: { valor: new Prisma.Decimal("24000000") } });
  mocks.ejecutadoGroupBy.mockResolvedValue([]);
  mocks.programadoGroupBy.mockResolvedValue([
    { linea_id: "lin-1", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("24000000") } },
    { linea_id: "lin-2", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("5000000") } },
  ]);
  mocks.gerentes.mockResolvedValue([{ id: "ger-1" }]);
  mocks.notificar.mockResolvedValue({ count: 1 });
  mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: `gas-${++creados}`,
    estado: "REGISTRADO",
    created_at: new Date("2026-10-16T12:00:00.000Z"),
    ...data,
  }));
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("POST expenses/import — gate and file guards", () => {
  it("404 for an unknown project, 403 for a non-member COORDINADOR and a COLABORADOR", async () => {
    mocks.proyectoFindFirst.mockResolvedValue(null);
    expect((await POST(subida(await libro([fila()])), ctx)).status).toBe(404);
    mocks.proyectoFindFirst.mockResolvedValue(proyecto());
    authAs(coordinador);
    expect((await POST(subida(await libro([fila()])), ctx)).status).toBe(403);
    authAs(colaborador);
    expect((await POST(subida(await libro([fila()])), ctx)).status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("409 when the project is not EN_EJECUCION", async () => {
    mocks.proyectoFindFirst.mockResolvedValue(proyecto("BORRADOR"));
    const res = await POST(subida(await libro([fila()])), ctx);
    expect(res.status).toBe(409);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("lets a member COORDINADOR import", async () => {
    authAs(coordinador);
    mocks.proyectoFindFirst.mockResolvedValue(proyecto("EN_EJECUCION", true));
    expect((await POST(subida(await libro([fila()]), { modo: "validar" }), ctx)).status).toBe(200);
  });

  it("413 over the size cap (declared and real)", async () => {
    const declarada = await POST(
      subida(await libro([fila()]), { headers: { "content-length": String(IMPORT_MAX_BYTES + 1_000_000) } }),
      ctx,
    );
    expect(declarada.status).toBe(413);
    expect((await declarada.json()).code).toBe("FILE_TOO_LARGE");
    const real = await POST(subida(Buffer.alloc(IMPORT_MAX_BYTES + 1)), ctx);
    expect(real.status).toBe(413);
  });

  it("400 without the `archivo` field, with a non-xlsx name and with bytes that are not a zip", async () => {
    expect((await POST(subida(await libro([fila()]), { campo: "otro" }), ctx)).status).toBe(400);
    const csv = await POST(subida("a,b", { nombre: "gastos.csv", tipo: "text/csv" }), ctx);
    expect(csv.status).toBe(400);
    expect((await csv.json()).error).toContain(".xlsx");
    const falso = await POST(subida("no es un zip"), ctx);
    expect(falso.status).toBe(400);
    expect((await falso.json()).error).toBe("El archivo no es un Excel válido.");
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

describe("POST expenses/import — file-level errors reject the whole file (S5)", () => {
  it("400 with the report when the headers are missing", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Hoja1").addRow(["Rubro", "Subtotal"]);
    const res = await POST(subida(Buffer.from(await workbook.xlsx.writeBuffer())), ctx);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.reporte.errores).toEqual([{ fila: null, rubro: null, mensaje: expect.stringContaining("Fecha del documento") }]);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it("400 with the single old-template message when the file only has «Valor (COP)» (S4)", async () => {
    const workbook = new ExcelJS.Workbook();
    const hoja = workbook.addWorksheet("Gastos");
    hoja.addRow(["Rubro", "Fecha del documento", "Tipo de soporte", "Tercero", "Número de documento", "Descripción", "Valor (COP)"]);
    hoja.addRow(["Transporte", "2026-10-15", "Otro", "Proveedor SAS", "FE-1", "Tiquetes", 1190000]);
    const res = await POST(subida(Buffer.from(await workbook.xlsx.writeBuffer())), ctx);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.reporte.errores).toEqual([
      { fila: null, rubro: null, mensaje: "Esta plantilla es anterior: descarga la nueva, que separa Subtotal e IVA." },
    ]);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("400 when the file has no rows, and when it has more than the cap", async () => {
    const sinFilas = await POST(subida(await libro([])), ctx);
    expect(sinFilas.status).toBe(400);
    expect((await sinFilas.json()).reporte.errores).toHaveLength(1);
    const muchas = await POST(subida(await libro(Array.from({ length: MAX_FILAS_GASTOS + 1 }, () => fila()))), ctx);
    expect(muchas.status).toBe(400);
    expect((await muchas.json()).reporte.errores[0].mensaje).toContain(String(MAX_FILAS_GASTOS));
  });
});

describe("POST expenses/import — validate-only preview", () => {
  it("lists every row as valid or invalid with its reason and writes nothing", async () => {
    const libroMixto = await libro([
      fila(),
      fila({ Rubro: "Sin asignar", "Número de documento": "FE-2" }),
      fila({ Subtotal: 0, "Número de documento": "FE-3" }),
      fila({ Rubro: "Viáticos", "Número de documento": "FE-4", Subtotal: 200000 }),
    ]);
    const res = await POST(subida(libroMixto, { modo: "validar" }), ctx);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.importado).toBe(false);
    expect(body.resumen).toEqual({ total: 4, validas: 2, invalidas: 2, valor_validas: "1700000.50" });
    expect(body.filas.map((f: { fila: number; valida: boolean; mensaje: string | null }) => [f.fila, f.valida, f.mensaje])).toEqual([
      [2, true, null],
      [3, false, RUBRO_SIN_ASIGNADO_MESSAGE],
      [4, false, "«Subtotal»: El subtotal debe ser mayor que cero."],
      [5, true, null],
    ]);
    expect(body.filas[0]).toMatchObject({
      rubro: "Transporte",
      tercero: "Proveedor SAS",
      numero_documento: "FE-0123",
      valor: "1500000.50",
      periodo: "2026-10",
      alertas: [],
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  // B6: a rubro the project disabled is refused with the reason; the catalogue query reads only this project's row.
  it("refuses a row on a rubro disabled for the project, naming it, and writes nothing", async () => {
    mocks.rubroFindMany.mockResolvedValue([
      rubroTransporte,
      rubroViaticos,
      { ...rubroSinAsignar, deshabilitado_en: [{ proyecto_id: "pry-1" }] },
    ]);
    const res = await POST(
      subida(await libro([fila(), fila({ Rubro: "Sin asignar", "Número de documento": "FE-2" })]), { modo: "validar" }),
      ctx,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.filas[1]).toMatchObject({ valida: false });
    expect(body.filas[1].mensaje).toBe(
      "El rubro R99 Sin asignar está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(body.filas[0]).toMatchObject({ valida: true });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.rubroFindMany.mock.calls[0][0].select.deshabilitado_en).toEqual({
      where: { proyecto_id: "pry-1" },
      select: { proyecto_id: true },
    });
  });

  // S9/T14.3: dos filas del mismo documento son UNA factura distribuida, no un duplicado dentro del archivo.
  it("reads two rows of the same document as one invoice, not as an in-file duplicate (S9)", async () => {
    const res = await POST(
      subida(await libro([fila({ Total: 3000001 }), fila({ Total: 3000001 })]), { modo: "validar" }),
      ctx,
    );
    const body = await res.json();
    expect(body.filas.map((f: { valida: boolean; mensaje: string | null }) => [f.valida, f.mensaje])).toEqual([
      [true, null],
      [true, null],
    ]);
    expect(body.resumen).toMatchObject({ total: 2, validas: 2 });
  });

  // S9: el control de duplicados es de la factura completa, así que se consulta UNA vez por documento.
  it("checks the duplicate control once for the whole invoice, not once per row (S9)", async () => {
    mocks.gastoFindMany.mockResolvedValue([{ id: "gas-viejo", proyecto_id: "pry-1", proyecto: { codigo: "P-001" } }]);
    const body = await (
      await POST(subida(await libro([fila({ Total: 3000001 }), fila({ Total: 3000001 })]), { modo: "validar" }), ctx)
    ).json();
    expect(mocks.gastoFindMany).toHaveBeenCalledTimes(1);
    expect(body.filas[0].alertas).toEqual([expect.objectContaining({ tipo: "DUPLICADO", gasto_id: "gas-viejo" })]);
    expect(body.filas[1].alertas).toEqual([]);
  });

  it("rejects the whole invoice when its rows do not add up and writes nothing (S9)", async () => {
    const res = await POST(
      subida(
        await libro([fila({ Subtotal: 350000, Total: 1000000 }), fila({ Subtotal: 640000, Total: 1000000 })]),
      ),
      ctx,
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.reporte.errores.map((e: { fila: number; mensaje: string }) => [e.fila, e.mensaje])).toEqual([
      [2, REPARTO_SUMA_MESSAGE],
      [3, REPARTO_SUMA_MESSAGE],
    ]);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreateMany).not.toHaveBeenCalled();
  });

  it("adds a non-blocking DUPLICADO alert when a live expense already has the same id and document number", async () => {
    mocks.gastoFindMany.mockResolvedValue([{ id: "gas-viejo", proyecto_id: "pry-1", proyecto: { codigo: "P-001" } }]);
    const body = await (await POST(subida(await libro([fila()]), { modo: "validar" }), ctx)).json();
    expect(body.filas[0].valida).toBe(true);
    expect(body.filas[0].alertas).toEqual([expect.objectContaining({ tipo: "DUPLICADO", gasto_id: "gas-viejo" })]);
  });

  it("adds the critical SOBREGASTO alert like a single expense", async () => {
    mocks.ejecutadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { monto_cop: new Prisma.Decimal("23000000") } },
    ]);
    const body = await (await POST(subida(await libro([fila()]), { modo: "validar" }), ctx)).json();
    expect(body.filas[0].alertas).toEqual([{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }]);
    // One grouped load of the programming for the whole workbook, never one per row (R4-IMPORT-PREVIEW-NPLUS1).
    expect(mocks.programadoGroupBy).toHaveBeenCalledTimes(1);
  });

  it("keeps the same critical, programmed and clean alerts for a multi-row preview, writing and notifying nothing", async () => {
    mocks.ejecutadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { monto_cop: new Prisma.Decimal("3000000") } },
    ]);
    mocks.programadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("2000000") } },
      { linea_id: "lin-2", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("5000000") } },
    ]);
    const res = await POST(
      subida(
        await libro([
          fila({ "Número de documento": "PV-A", Subtotal: 1500000 }),
          fila({ "Número de documento": "PV-B", Subtotal: 21500000 }),
          fila({ Rubro: "Viáticos", "Número de documento": "PV-C", Subtotal: 100000 }),
        ]),
        { modo: "validar" },
      ),
      ctx,
    );
    const body = await res.json();
    expect(body.filas.map((f: { alertas: unknown[] }) => f.alertas)).toEqual([
      [{ tipo: "SOBREGASTO_PROGRAMADO", mensaje: "Este gasto supera lo programado del rubro hasta este periodo." }],
      [{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }],
      [],
    ]);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notificar).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("computes 3 and 6 valid rows with the same two overspend queries, not one pair per row (R4-IMPORT-PREVIEW-NPLUS1)", async () => {
    const filas = (n: number, prefijo: string) =>
      Array.from({ length: n }, (_, i) =>
        fila({ "Número de documento": `${prefijo}-${i}`, "Número de identificación": `${3000 + i}`, Subtotal: 100000 }),
      );
    const inicio = consultasSobregasto();
    expect((await POST(subida(await libro(filas(3, "P3")), { modo: "validar" }), ctx)).status).toBe(200);
    const conTres = consultasSobregasto() - inicio;
    const medio = consultasSobregasto();
    expect((await POST(subida(await libro(filas(6, "P6")), { modo: "validar" }), ctx)).status).toBe(200);
    const conSeis = consultasSobregasto() - medio;
    expect({ conTres, conSeis }).toEqual({ conTres: 2, conSeis: 2 });
  });

  it("adds the programmed warning when the row passes the program up to its period but not the assigned amount", async () => {
    mocks.ejecutadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { monto_cop: new Prisma.Decimal("3000000") } },
    ]);
    mocks.programadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("2000000") } },
    ]);
    const body = await (await POST(subida(await libro([fila()]), { modo: "validar" }), ctx)).json();
    expect(body.filas[0].alertas).toEqual([
      { tipo: "SOBREGASTO_PROGRAMADO", mensaje: "Este gasto supera lo programado del rubro hasta este periodo." },
    ]);
    expect(mocks.programadoGroupBy).toHaveBeenCalledTimes(1);
  });
});

describe("POST expenses/import — apply", () => {
  // S9/T14.3: la factura de 1.000.000 con 350.000 en la 1.2 y 650.000 en la 1.3 se escribe como UN gasto con sus
  // dos filas del reparto, en la misma transacción, con la cabecera en la línea de la primera fila.
  it("writes a document of two rows as ONE invoice with its two distribution rows (S9)", async () => {
    mocks.lineaFindMany.mockResolvedValue([
      {
        id: "lin-12",
        monto_proyectado_cop: new Prisma.Decimal("24000000"),
        actividad: { codigo: "1.2", nombre: "Talleres" },
        rubro: rubroTransporte,
      },
      {
        id: "lin-13",
        monto_proyectado_cop: new Prisma.Decimal("10000000"),
        actividad: { codigo: "1.3", nombre: "Ferias" },
        rubro: rubroTransporte,
      },
    ]);
    mocks.programadoGroupBy.mockResolvedValue([
      { linea_id: "lin-12", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("24000000") } },
      { linea_id: "lin-13", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("10000000") } },
    ]);
    const res = await POST(
      subida(
        await libro([
          fila({ "Código de actividad": "1.2", Subtotal: 350000, Total: 1000000, "Enlace del soporte": "https://drive.google.com/a" }),
          fila({ "Código de actividad": "1.3", Subtotal: 650000, Total: 1000000, "Enlace del soporte": "https://drive.google.com/b" }),
        ]),
      ),
      ctx,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      importado: true,
      creados: 1,
      gastos: [{ fila: 2, id: "gas-1" }],
      valor_total: "1000000.00",
      rechazadas: [],
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    const data = mocks.create.mock.calls[0][0].data;
    expect([String(data.subtotal_cop), String(data.iva_cop), String(data.monto_cop)]).toEqual(["1000000", "0", "1000000"]);
    expect(data.linea_id).toBe("lin-12");
    const repartos = mocks.repartoCreateMany.mock.calls[0][0].data as { linea_id: string; valor: Prisma.Decimal }[];
    expect(repartos.map((fila) => [fila.linea_id, String(fila.valor)])).toEqual([
      ["lin-12", "350000"],
      ["lin-13", "650000"],
    ]);
    // Los dos soportes de la factura, una sola vez cada uno.
    expect(mocks.soporteCreate.mock.calls.map(([args]) => args.data.url_externa)).toEqual([
      "https://drive.google.com/a",
      "https://drive.google.com/b",
    ]);
    const auditoria = vi.mocked(logChanges).mock.calls[0][1];
    expect(auditoria).toHaveLength(1);
    expect(auditoria[0].valor_nuevo).toMatchObject({ valor: "1000000.00", soportes: 2 });
  });

  it("keeps the same document of another third party as a second invoice, not a duplicate (S9)", async () => {
    const body = await (
      await POST(
        subida(
          await libro([
            fila({ Total: 1500000.5 }),
            fila({ Total: 1500000.5, "Número de identificación": "800.000.001-1" }),
          ]),
        ),
        ctx,
      )
    ).json();
    expect(body.creados).toBe(2);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    expect(mocks.gastoFindMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ tercero_id_norm: null }) }),
    );
  });

  it("creates only the valid rows in one transaction, as REGISTRADO with one link support each, and returns the rejected ones", async () => {
    const res = await POST(
      subida(await libro([fila(), fila({ Rubro: "Inventado", "Número de documento": "FE-2" }), fila({ "Número de documento": "FE-3", Descripción: "Otro viaje" })])),
      ctx,
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      importado: true,
      creados: 2,
      gastos: [
        { fila: 2, id: "gas-1" },
        { fila: 4, id: "gas-2" },
      ],
      rechazadas: [{ fila: 3, rubro: "Inventado", mensaje: "No encontramos el rubro «Inventado» en el catálogo." }],
    });
    expect(mocks.transaction).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(2);
    // Cada fila válida es un documento de una fila: una cabecera con una fila del reparto por su total.
    expect(mocks.repartoCreateMany).toHaveBeenCalledTimes(2);
    expect(String(mocks.repartoCreateMany.mock.calls[0][0].data[0].valor)).toBe("1500000.5");
    // S2/T6: the template has no file column, so every imported row lands with its one link support.
    expect(mocks.soporteCreate).toHaveBeenCalledTimes(2);
    expect(mocks.create.mock.calls[0][0].data).toMatchObject({
      proyecto_id: "pry-1",
      linea_id: "lin-1",
      periodo: "2026-10",
      tipo_soporte: "FACTURA_PROVEEDOR",
      tercero_nombre: "Proveedor SAS",
      tercero_tipo_id: "NIT",
      tercero_numero_id: "900.123.456-7",
      tercero_id_norm: "900123456",
      numero_documento: "FE-0123",
      numero_documento_norm: "FE0123",
      descripcion: "Tiquetes del equipo",
      alerta_sobregasto: false,
      registrado_por_id: "ger-1",
    });
    expect(String(mocks.create.mock.calls[0][0].data.monto_cop)).toBe("1500000.5");
    expect(mocks.create.mock.calls[0][0].data.estado).toBeUndefined();
  });

  it("stores Subtotal 1.000.000 + IVA 190.000 as a Total of 1.190.000 and audits the three amounts (S2)", async () => {
    const res = await POST(subida(await libro([fila({ Subtotal: 1000000, IVA: 190000 })])), ctx);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.valor_total).toBe("1190000.00");
    const data = mocks.create.mock.calls[0][0].data;
    expect([String(data.subtotal_cop), String(data.iva_cop), String(data.monto_cop)]).toEqual(["1000000", "190000", "1190000"]);
    expect(vi.mocked(logChanges).mock.calls[0][1][0].valor_nuevo).toMatchObject({
      subtotal: "1000000.00",
      iva: "190000.00",
      valor: "1190000.00",
    });
  });

  it("rejects the row Subtotal 500.000, IVA 95.000, Total 600.000 with its row and column, and keeps the valid ones (S2)", async () => {
    const res = await POST(
      subida(await libro([fila(), fila({ "Número de documento": "FE-2", Subtotal: 500000, IVA: 95000, Total: 600000 })])),
      ctx,
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.creados).toBe(1);
    expect(body.rechazadas).toEqual([
      { fila: 3, rubro: "Transporte", mensaje: "«Total»: no coincide con Subtotal + IVA ($ 595.000). Corrígelo o deja la columna vacía." },
    ]);
  });

  it("logs one CREAR/gasto row per expense, all in ONE shared batch id that the response returns", async () => {
    const body = await (await POST(subida(await libro([fila(), fila({ "Número de documento": "FE-2" })])), ctx)).json();
    expect(logChanges).toHaveBeenCalledTimes(1);
    const filas = vi.mocked(logChanges).mock.calls[0][1];
    expect(filas).toHaveLength(2);
    expect(filas.map((f) => [f.usuario_id, f.accion, f.entidad, f.entidad_id, f.proyecto_id])).toEqual([
      ["ger-1", "CREAR", "gasto", "gas-1", "pry-1"],
      ["ger-1", "CREAR", "gasto", "gas-2", "pry-1"],
    ]);
    const lotes = new Set(filas.map((f) => f.lote_id));
    expect(lotes.size).toBe(1);
    expect([...lotes][0]).toBe(body.lote_id);
    expect(typeof body.lote_id).toBe("string");
    expect(filas[0].valor_nuevo).toMatchObject({
      rubro_id: "rub-1",
      tercero_numero_id: "***567",
      valor: "1500000.50",
      estado: "REGISTRADO",
      soportes: 1,
    });
  });

  it("keeps the same critical, programmed and clean alerts for a multi-row batch", async () => {
    mocks.ejecutadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { monto_cop: new Prisma.Decimal("3000000") } },
    ]);
    mocks.programadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("2000000") } },
      { linea_id: "lin-2", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("5000000") } },
    ]);
    const body = await (
      await POST(
        subida(
          await libro([
            fila({ "Número de documento": "LOTE-A", Subtotal: 1500000 }),
            fila({ "Número de documento": "LOTE-B", Subtotal: 21500000 }),
            fila({ Rubro: "Viáticos", "Número de documento": "LOTE-C", Subtotal: 100000 }),
          ]),
        ),
        ctx,
      )
    ).json();
    expect(mocks.create.mock.calls.map(([args]) => args.data.alerta_sobregasto)).toEqual([false, true, false]);
    expect(body.alertas).toEqual([
      {
        fila: 2,
        alertas: [{ tipo: "SOBREGASTO_PROGRAMADO", mensaje: "Este gasto supera lo programado del rubro hasta este periodo." }],
      },
      { fila: 3, alertas: [{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }] },
    ]);
  });

  it("counts the rows created earlier in the same batch for the following rows (rule 3)", async () => {
    mocks.lineaFindMany.mockResolvedValue([
      { id: "lin-1", monto_proyectado_cop: new Prisma.Decimal("10000000"), rubro: rubroTransporte },
    ]);
    mocks.programadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { valor: new Prisma.Decimal("5000000") } },
    ]);
    // The batch reads the line totals once; the rows this import writes are its own state from then on.
    const filasEscritas: { linea_id: string; periodo: string; monto_cop: Prisma.Decimal }[] = [];
    mocks.ejecutadoGroupBy.mockImplementation(async () => {
      const sumas = new Map<string, { linea_id: string; periodo: string; total: Prisma.Decimal }>();
      for (const row of filasEscritas) {
        const clave = `${row.linea_id}|${row.periodo}`;
        const actual = sumas.get(clave);
        sumas.set(clave, {
          linea_id: row.linea_id,
          periodo: row.periodo,
          total: actual ? actual.total.plus(row.monto_cop) : row.monto_cop,
        });
      }
      return [...sumas.values()].map((s) => ({
        linea_id: s.linea_id,
        periodo: s.periodo,
        _sum: { monto_cop: s.total },
      }));
    });
    mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      filasEscritas.push({
        linea_id: data.linea_id as string,
        periodo: data.periodo as string,
        monto_cop: data.monto_cop as Prisma.Decimal,
      });
      return { id: `gas-${++creados}`, estado: "REGISTRADO", created_at: new Date("2026-10-16T12:00:00.000Z"), ...data };
    });
    const body = await (
      await POST(
        subida(
          await libro([
            fila({ "Número de documento": "R3-A", Subtotal: 6000000 }),
            fila({ "Número de documento": "R3-B", Subtotal: 5000000 }),
          ]),
        ),
        ctx,
      )
    ).json();
    expect(mocks.create.mock.calls.map(([args]) => args.data.alerta_sobregasto)).toEqual([false, true]);
    expect(body.alertas).toEqual([
      {
        fila: 2,
        alertas: [{ tipo: "SOBREGASTO_PROGRAMADO", mensaje: "Este gasto supera lo programado del rubro hasta este periodo." }],
      },
      { fila: 3, alertas: [{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }] },
    ]);
    expect(mocks.notificar).toHaveBeenCalledWith({
      data: [{ usuario_id: "ger-1", tipo: "SOBREGASTO_RUBRO", proyecto_id: "pry-1", gasto_id: "gas-2" }],
      skipDuplicates: true,
    });
  });

  it("applies 3 and 6 rows with the same two overspend queries, not one pair per row (R4-IMPORT-APPLY-NPLUS1)", async () => {
    const filas = (n: number, prefijo: string) =>
      Array.from({ length: n }, (_, i) =>
        fila({ "Número de documento": `${prefijo}-${i}`, "Número de identificación": `${4000 + i}`, Subtotal: 100000 }),
      );
    const inicio = consultasSobregasto();
    expect((await POST(subida(await libro(filas(3, "A3"))), ctx)).status).toBe(200);
    const conTres = consultasSobregasto() - inicio;
    const medio = consultasSobregasto();
    expect((await POST(subida(await libro(filas(6, "A6"))), ctx)).status).toBe(200);
    const conSeis = consultasSobregasto() - medio;
    expect({ conTres, conSeis }).toEqual({ conTres: 2, conSeis: 2 });
  });

  it("computes alerta_sobregasto like a single create and returns the per-row alerts", async () => {
    mocks.ejecutadoGroupBy.mockResolvedValue([
      { linea_id: "lin-1", periodo: "2026-10", _sum: { monto_cop: new Prisma.Decimal("23000000") } },
    ]);
    mocks.gastoFindMany.mockResolvedValue([{ id: "gas-viejo", proyecto_id: "pry-1", proyecto: { codigo: "P-001" } }]);
    const body = await (await POST(subida(await libro([fila()])), ctx)).json();
    expect(mocks.create.mock.calls[0][0].data.alerta_sobregasto).toBe(true);
    expect(body.alertas).toEqual([
      {
        fila: 2,
        alertas: [{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }, expect.objectContaining({ tipo: "DUPLICADO", gasto_id: "gas-viejo" })],
      },
    ]);
    expect(mocks.notificar).toHaveBeenCalledWith({
      data: [{ usuario_id: "ger-1", tipo: "SOBREGASTO_RUBRO", proyecto_id: "pry-1", gasto_id: "gas-1" }],
      skipDuplicates: true,
    });
  });

  it("does not notify when no row exceeds the assigned amount", async () => {
    await POST(subida(await libro([fila()])), ctx);
    expect(mocks.soporteCreate).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.notificar).not.toHaveBeenCalled();
  });

  it("answers 400 with the row report and writes nothing when no row is valid", async () => {
    const res = await POST(subida(await libro([fila({ Rubro: "Inventado" }), fila({ Subtotal: 0, "Número de documento": "FE-2" })])), ctx);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.reporte.errores.map((e: { fila: number }) => e.fila)).toEqual([2, 3]);
    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("does not notify when no row exceeds the assigned amount", async () => {
    await POST(subida(await libro([fila()])), ctx);
    expect(mocks.soporteCreate).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.notificar).not.toHaveBeenCalled();
  });
});

describe("modo (X2)", () => {
  it("rejects an unknown modo with 400 and writes nothing", async () => {
    const res = await POST(subida(await libro([fila()]), { modo: "aplicarr" }), ctx);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "El modo debe ser «validar» o «aplicar».",
    });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

// S11/T14.5: an activity with its expenses closed receives no new expenses, and the import is a writer of
// expenses. `cargarContextoImport` asks the budget lines of the project; the closure check asks the same table
// for the `actividad` of each named line, so the two calls are told apart by their `select`.
describe("the activity's expenses are closed (S11, T14.5)", () => {
  const CERRADA_AT = new Date("2026-11-16T15:00:00.000Z");
  const CERRADOS =
    "Esta actividad tiene los gastos cerrados: no admite gastos nuevos. Reábrela con un motivo para registrar más.";

  // `cargarContextoImport` asks the budget lines with their `actividad` (codigo + nombre); the closure check asks
  // the same table for `actividad.gastos_cerrados_at`, so the two calls are told apart by that select.
  const conCierre = (closed: string[]) =>
    mocks.lineaFindMany.mockImplementation((async (args: {
      where?: { id?: { in?: string[] } };
      select?: { actividad?: { select?: Record<string, unknown> } };
    }) =>
      args?.select?.actividad?.select?.["gastos_cerrados_at"]
        ? closed
            .filter((id) => !args.where?.id?.in || args.where.id.in.includes(id))
            .map((id) => ({ id, actividad: { gastos_cerrados_at: CERRADA_AT } }))
        : [
            { id: "lin-1", monto_proyectado_cop: new Prisma.Decimal("24000000"), rubro: rubroTransporte },
            { id: "lin-2", monto_proyectado_cop: new Prisma.Decimal("5000000"), rubro: rubroViaticos },
          ]) as never);

  it("rejects the invoice of a closed activity, imports the rest and writes nothing of the closed one (S11)", async () => {
    conCierre(["lin-2"]);

    const res = await POST(
      subida(
        await libro([
          fila({ "Número de documento": "FE-1" }),
          fila({ Rubro: "Viáticos", "Número de documento": "FE-2" }),
        ]),
      ),
      ctx,
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creados).toBe(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0][0].data.numero_documento).toBe("FE-1");
    expect(body.rechazadas).toEqual([{ fila: 3, rubro: "Viáticos", mensaje: CERRADOS }]);
  });

  it("names the closure in the preview and counts the row as invalid, without writing (S11)", async () => {
    conCierre(["lin-2"]);

    const body = await (
      await POST(
        subida(
          await libro([
            fila({ "Número de documento": "FE-1" }),
            fila({ Rubro: "Viáticos", "Número de documento": "FE-2" }),
          ]),
          { modo: "validar" },
        ),
        ctx,
      )
    ).json();

    expect(body.importado).toBe(false);
    expect(body.filas.map((f: { fila: number; valida: boolean; mensaje: string | null }) => [f.fila, f.valida, f.mensaje])).toEqual([
      [2, true, null],
      [3, false, CERRADOS],
    ]);
    expect(body.resumen).toMatchObject({ total: 2, validas: 1, invalidas: 1 });
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
});

// 3.9a: el contexto del archivo se lee antes de la transacción. Debajo del bloqueo del proyecto se comprueba que
// las líneas que el archivo escribe sigan tomando dinero.
describe("POST expenses/import: the file's lines are checked under the project row lock (3.9a)", () => {
  const archivo = () => subida(bookPromise);

  let bookPromise: Buffer;
  beforeEach(async () => {
    bookPromise = await libro([fila()]);
  });

  it("locks the project row FOR UPDATE before writing and checks the lines under it", async () => {
    const res = await POST(archivo(), ctx);
    expect(res.status).toBe(200);
    expect(mocks.lock).toHaveBeenCalledTimes(1);
    expect((mocks.lock.mock.calls[0]![0] as readonly string[]).join(" ")).toMatch(/FROM "proyectos"[\s\S]*FOR UPDATE/);
    expect(mocks.txDeshabilitados).toHaveBeenCalledTimes(1);
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(mocks.create.mock.invocationCallOrder[0]!);
  });

  it("answers 400 with the reason and writes nothing when a rubro was disabled after the pre-lock read", async () => {
    mocks.txDeshabilitados.mockResolvedValueOnce([
      { rubro_id: rubroTransporte.id, rubro: { codigo: rubroTransporte.codigo, nombre: rubroTransporte.nombre } },
    ]);
    const res = await POST(archivo(), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("está deshabilitado para este proyecto");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("answers 409 and writes nothing when a suspension won the race", async () => {
    mocks.lock.mockResolvedValueOnce([
      { estado: "SUSPENDIDO", valor_total: null, fecha_inicio: null, fecha_fin: null, beneficiarios_meta: null },
    ]);
    const res = await POST(archivo(), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("INVALID_STATE");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

// S1: el sobregasto de la importación se decide con el monto de la línea releído bajo el bloqueo, no con el que
// `cargarContextoImport` leyó antes.
describe("POST expenses/import: overspend uses the line reread under the lock (S1)", () => {
  it("stores the critical alert against the locked amount when it dropped after the pre-lock read", async () => {
    const lineaBloqueada = {
      id: "lin-1",
      monto_proyectado_cop: new Prisma.Decimal("50000"),
      rubro_id: "rub-1",
      rubro: rubroTransporte,
    };
    const lineaPrevia = {
      id: "lin-1",
      monto_proyectado_cop: new Prisma.Decimal("100000"),
      rubro: rubroTransporte,
    };
    mocks.lineaFindMany.mockImplementation((async (args: { select?: { actividad?: { select?: Record<string, unknown> }; rubro_id?: unknown; rubro?: unknown } } = {}) => {
      const select = args?.select ?? {};
      if (select.actividad?.select?.["gastos_cerrados_at"]) return [];
      if (select.rubro_id) return [lineaBloqueada];
      if (select.actividad || select.rubro) return [lineaPrevia];
      return [lineaBloqueada];
    }) as never);

    const res = await POST(subida(await libro([fila({ Subtotal: 75000 })])), ctx);
    expect(res.status).toBe(200);
    expect(mocks.create.mock.calls[0][0].data.alerta_sobregasto).toBe(true);
    const body = await res.json();
    expect(body.alertas).toEqual([
      { fila: 2, alertas: [{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }] },
    ]);
    expect(mocks.notificar).toHaveBeenCalled();
  });
});

// S3: en la importación el rubro de la línea y el cierre de la actividad también se deciden bajo el bloqueo.
describe("POST expenses/import: rubro and activity closure decided under the lock (S3)", () => {
  const CERRADA_AT = new Date("2026-11-16T15:00:00.000Z");
  const CERRADOS =
    "Esta actividad tiene los gastos cerrados: no admite gastos nuevos. Reábrela con un motivo para registrar más.";
  const lineaPrevia = () => ({
    id: "lin-1",
    monto_proyectado_cop: new Prisma.Decimal("24000000"),
    rubro: rubroTransporte,
  });
  const lineaBloqueada = (data: Record<string, unknown> = {}) => ({
    id: "lin-1",
    monto_proyectado_cop: new Prisma.Decimal("24000000"),
    rubro_id: "rub-1",
    rubro: rubroTransporte,
    ...data,
  });

  it("refuses the file with 409 when the activity closed after the pre-lock read (S3)", async () => {
    let cierres = 0;
    mocks.lineaFindMany.mockImplementation((async (args: { select?: { actividad?: { select?: Record<string, unknown> }; rubro_id?: unknown; rubro?: unknown } } = {}) => {
      const select = args?.select ?? {};
      if (select.actividad?.select?.["gastos_cerrados_at"]) {
        cierres += 1;
        return cierres === 1
          ? []
          : [{ id: "lin-1", actividad: { gastos_cerrados_at: CERRADA_AT } }];
      }
      if (select.rubro_id) return [lineaBloqueada()];
      return [lineaPrevia()];
    }) as never);

    const res = await POST(subida(await libro([fila()])), ctx);

    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(CERRADOS);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreateMany).not.toHaveBeenCalled();
  });

  it("refuses the file with 400 when the line moved to a disabled rubro under the lock (S3)", async () => {
    mocks.lineaFindMany.mockImplementation((async (args: { select?: { actividad?: { select?: Record<string, unknown> }; rubro_id?: unknown; rubro?: unknown } } = {}) => {
      const select = args?.select ?? {};
      if (select.actividad?.select?.["gastos_cerrados_at"]) return [];
      if (select.rubro_id) {
        return [
          lineaBloqueada({
            rubro_id: "rub-2",
            rubro: { id: "rub-2", codigo: "R10", nombre: "Viáticos" },
          }),
        ];
      }
      return [lineaPrevia()];
    }) as never);
    mocks.txDeshabilitados.mockResolvedValueOnce([
      { rubro_id: "rub-2", rubro: { codigo: "R10", nombre: "Viáticos" } },
    ]);

    const res = await POST(subida(await libro([fila()])), ctx);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R10 Viáticos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("audits the locked line's rubro when it changed under the lock (S3)", async () => {
    mocks.lineaFindMany.mockImplementation((async (args: { select?: { actividad?: { select?: Record<string, unknown> }; rubro_id?: unknown; rubro?: unknown } } = {}) => {
      const select = args?.select ?? {};
      if (select.actividad?.select?.["gastos_cerrados_at"]) return [];
      if (select.rubro_id) {
        return [
          lineaBloqueada({
            rubro_id: "rub-2",
            rubro: { id: "rub-2", codigo: "R10", nombre: "Viáticos" },
          }),
        ];
      }
      return [lineaPrevia()];
    }) as never);

    const res = await POST(subida(await libro([fila()])), ctx);

    expect(res.status).toBe(200);
    expect(vi.mocked(logChanges).mock.calls[0][1][0].valor_nuevo).toMatchObject({ rubro_id: "rub-2" });
  });
});
