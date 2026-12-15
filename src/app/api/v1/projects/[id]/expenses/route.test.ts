// GET/POST /api/v1/projects/:id/expenses (S6 U3): register an expense against a budget line
// with at least one support, duplicate and early-overspend alerts, and the list with the
// third-party identification / supports redacted for actors without access (RNF-03, RNF-04).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { Usuario } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  info: vi.fn(),
  create: vi.fn(),
  repartoCreate: vi.fn(),
  // S9/T14.2-B2: el aviso de sobregasto suma las filas del reparto; los casos de este archivo son gastos de una
  // sola fila, así que la suma de repartos se queda en 0 y los importes del test no cambian.
  repartoAggregate: vi.fn(),
  soporteCreate: vi.fn(),
  aggregate: vi.fn(),
  programadoAggregate: vi.fn(),
  gerentes: vi.fn(),
  notificar: vi.fn(),
  // 3.9a: el bloqueo del proyecto y la relectura de líneas y rubros que corre debajo de él.
  lock: vi.fn(),
  txLineas: vi.fn(),
  txDeshabilitados: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ requireApiUser: vi.fn(), isSupabaseConfigured: vi.fn(() => true) }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdmin: vi.fn(() => ({ storage: { from: () => ({ info: mocks.info }) } })),
}));
vi.mock("@/lib/api/audit-cambios", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/audit-cambios")>();
  return { ...actual, logChange: vi.fn(), logChanges: vi.fn() };
});
vi.mock("@/lib/permissions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/permissions")>();
  return { ...actual, canViewFinancialSupports: vi.fn(actual.canViewFinancialSupports) };
});
vi.mock("@/lib/db", () => ({
  db: {
    proyecto: { findFirst: vi.fn() },
    lineaPresupuestal: { findFirst: vi.fn(), findMany: vi.fn() },
    proyectoRubroDeshabilitado: { findUnique: vi.fn() },
    gasto: { findMany: vi.fn() },
    proyectoMiembro: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: mocks.lock,
        lineaPresupuestal: { findMany: mocks.txLineas },
        proyectoRubroDeshabilitado: { findMany: mocks.txDeshabilitados },
        gasto: { aggregate: mocks.aggregate, create: mocks.create },
        gastoReparto: { createMany: mocks.repartoCreate, aggregate: mocks.repartoAggregate },
        soporteProyecto: { create: mocks.soporteCreate },
        programacionPeriodo: { aggregate: mocks.programadoAggregate },
        usuario: { findMany: mocks.gerentes },
        notificacion: { createMany: mocks.notificar },
      }),
    ),
  },
}));

import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { logChange } from "@/lib/api/audit-cambios";
import { canViewFinancialSupports } from "@/lib/permissions";
import { GET, POST } from "./route";
import { LINEA_NO_DEL_RUBRO_MESSAGE } from "@/lib/api/gastos";

const gerencia = { id: "ger-1", rol: "GERENCIA" } as Usuario;
const coordinador = { id: "coord-1", rol: "COORDINADOR" } as Usuario;
const colaborador = { id: "col-1", rol: "COLABORADOR" } as Usuario;

const proyecto = (estado = "EN_EJECUCION", miembro = false) =>
  ({
    id: "pry-1",
    estado,
    fecha_inicio: new Date("2026-10-05"),
    fecha_fin: new Date("2027-01-29"),
    miembros: miembro ? [{ id: "m-1" }] : [],
  }) as never;
const ctx = { params: Promise.resolve({ id: "pry-1" }) };
const KEY = "proyectos/pry-1/soportes/6f1c_factura.pdf";
const archivo = { storage_path: KEY, nombre: "factura.pdf", tamano_bytes: 2048, tipo_mime: "application/pdf" };
const enlace = { url_externa: "https://drive.example.com/f/1", nombre: "Carpeta de soportes" };
const valido = {
  rubro_id: "rub-1",
  fecha_documento: "2026-10-15",
  tipo_soporte: "FACTURA_PROVEEDOR",
  tercero_nombre: "Proveedor SAS",
  tercero_tipo_id: "NIT",
  tercero_numero_id: "900.123.456-7",
  numero_documento: "FE-0123",
  descripcion: "Tiquetes del equipo",
  subtotal: "1500000.50",
  iva: "0",
  soportes: [archivo],
};
const linea = (asignado = "24000000") => ({
  id: "lin-1",
  actividad_id: "act-12",
  monto_proyectado_cop: new Prisma.Decimal(asignado),
  rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
});

/** The two budget lines of the S9 example: 1.2 (Transporte) and 1.3 (Alimentación). */
const lineas = (asignado12 = "10000000", asignado13 = "10000000") => [
  {
    id: "lin-12",
    actividad_id: "act-12",
    monto_proyectado_cop: new Prisma.Decimal(asignado12),
    rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
  },
  {
    id: "lin-13",
    actividad_id: "act-13",
    monto_proyectado_cop: new Prisma.Decimal(asignado13),
    rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" },
  },
];

/** The create body of a distributed invoice: no rubro and no line on the header, only its rows. */
const facturaRepartida = (repartos: unknown[], montos: Record<string, unknown> = { subtotal: "1000000", iva: "0" }) => {
  const { rubro_id: _r, ...sinRubro } = valido;
  void _r;
  return { ...sinRubro, ...montos, repartos };
};

const gastoRow = (data: Record<string, unknown> = {}) => ({
  id: "gas-1",
  proyecto_id: "pry-1",
  linea_id: "lin-1",
  fecha_documento: new Date("2026-10-15"),
  periodo: "2026-10",
  tipo_soporte: "FACTURA_PROVEEDOR",
  tercero_nombre: "Proveedor SAS",
  tercero_tipo_id: "NIT",
  tercero_numero_id: "900.123.456-7",
  tercero_id_norm: "900123456",
  numero_documento: "FE-0123",
  numero_documento_norm: "FE0123",
  descripcion: "Tiquetes del equipo",
  subtotal_cop: new Prisma.Decimal("1500000.50"),
  iva_cop: new Prisma.Decimal("0"),
  monto_cop: new Prisma.Decimal("1500000.50"),
  estado: "REGISTRADO",
  alerta_sobregasto: false,
  registrado_por_id: "ger-1",
  created_at: new Date("2026-10-16T12:00:00.000Z"),
  updated_at: new Date("2026-10-16T12:00:00.000Z"),
  validado_por_id: null,
  validado_at: null,
  rechazado_por_id: null,
  rechazado_at: null,
  motivo_rechazo: null,
  anulado_por_id: null,
  anulado_at: null,
  motivo_anulacion: null,
  ...data,
});
const soporteRow = (data: Record<string, unknown> = {}) => ({
  id: "sop-1",
  proyecto_id: "pry-1",
  avance_id: null,
  gasto_id: "gas-1",
  nombre: "factura.pdf",
  storage_path: KEY,
  url_externa: null,
  tipo_mime: "application/pdf",
  tamano_bytes: 2048,
  subido_por_id: "ger-1",
  created_at: new Date("2026-10-16T12:00:00.000Z"),
  deleted_at: null,
  ...data,
});

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({ ok: true, usuario, supabaseUser: {} as never });
}
function post(body: unknown): Request {
  return new Request("http://localhost/x/expenses", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const get = () => new Request("http://localhost/x/expenses");
const createdData = () => mocks.create.mock.calls[0][0].data as Record<string, unknown>;

beforeEach(() => {
  authAs(gerencia);
  vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto());
  vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValue(linea() as never);
  vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue(lineas() as never);
  vi.mocked(db.gasto.findMany).mockResolvedValue([]);
  vi.mocked(db.proyectoMiembro.findMany).mockResolvedValue([]);
  mocks.info.mockResolvedValue({ data: { size: 2048 }, error: null });
  mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: null } });
  mocks.repartoAggregate.mockResolvedValue({ _sum: { valor: null } });
  // The fixture line has a full monthly programming, so only the tests that say so warn.
  mocks.programadoAggregate.mockResolvedValue({ _sum: { valor: new Prisma.Decimal("24000000") } });
  mocks.gerentes.mockResolvedValue([{ id: "ger-1" }]);
  mocks.notificar.mockResolvedValue({ count: 1 });
  // 3.9a: el bloqueo devuelve el proyecto vivo y, debajo de él, las líneas siguen con su monto y sin rubros
  // deshabilitados; cada caso de la ventana cambia solo lo que necesita.
  mocks.lock.mockResolvedValue([
    { estado: "EN_EJECUCION", valor_total: null, fecha_inicio: null, fecha_fin: null, beneficiarios_meta: null },
  ]);
  mocks.txLineas.mockImplementation(async (args: { where?: { id?: { in?: string[] } } } = {}) => {
    const ids = args?.where?.id?.in ?? [];
    // Modela «nada cambió» bajo el bloqueo: cada línea vale lo que el resolver previo vio, salvo que el caso
    // diga otra cosa con mockResolvedValueOnce. Las líneas del ejemplo S9 y `lin-2` son las de este archivo.
    const fixture = [linea(), ...lineas(), { ...linea("5000000"), id: "lin-2" }];
    return ids.map((id) => fixture.find((fila) => fila.id === id) ?? { ...linea(), id });
  });
  mocks.txDeshabilitados.mockResolvedValue([]);
  mocks.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => gastoRow(data));
  mocks.soporteCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => soporteRow(data));
});
afterEach(() => vi.clearAllMocks());

describe("POST expenses: registration", () => {
  it("creates a REGISTRADO expense with the RF-20 fields, the soporte and an audit row", async () => {
    const res = await POST(post(valido), ctx);
    const json = await res.json();
    expect(res.status).toBe(201);
    expect(json.gasto).toMatchObject({
      id: "gas-1",
      estado: "REGISTRADO",
      periodo: "2026-10",
      valor: "1500000.50",
      fecha_documento: "2026-10-15",
      tipo_soporte: "FACTURA_PROVEEDOR",
      tercero_nombre: "Proveedor SAS",
      tercero_tipo_id: "NIT",
      tercero_numero_id: "900.123.456-7",
      numero_documento: "FE-0123",
      datos_incompletos: false,
      alerta_sobregasto: false,
      rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
    });
    expect(json.gasto.soportes).toHaveLength(1);
    expect(json.gasto).not.toHaveProperty("tercero_id_norm");
    expect(json.alertas).toEqual([]);
    expect(createdData()).toMatchObject({
      proyecto_id: "pry-1",
      linea_id: "lin-1",
      tercero_id_norm: "900123456",
      numero_documento_norm: "FE0123",
      registrado_por_id: "ger-1",
    });
    expect(createdData()).not.toHaveProperty("estado");
    expect(mocks.soporteCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ proyecto_id: "pry-1", gasto_id: "gas-1", storage_path: KEY, tamano_bytes: 2048 }),
    });
    expect(logChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ accion: "CREAR", entidad: "gasto", entidad_id: "gas-1", proyecto_id: "pry-1" }),
    );
  });

  it("never writes the third-party number to the audit ledger (RNF-04)", async () => {
    await POST(post(valido), ctx);
    expect(JSON.stringify(vi.mocked(logChange).mock.calls)).not.toContain("900.123.456-7");
    expect(JSON.stringify(vi.mocked(logChange).mock.calls)).not.toContain("900123456");
  });

  it("defaults the periodo to the month of the document date", async () => {
    await POST(post({ ...valido, fecha_documento: "2026-11-30" }), ctx);
    expect(createdData().periodo).toBe("2026-11");
  });

  it("accepts a link-only soporte without touching storage", async () => {
    const res = await POST(post({ ...valido, soportes: [enlace] }), ctx);
    expect(res.status).toBe(201);
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it("rejects a link soporte that is not https (javascript:, data:, http:, ftp:) and stores nothing", async () => {
    for (const url_externa of ["javascript:alert(1)", "data:text/html,<b>x</b>", "http://example.com/x", "ftp://example.com/x", "no es una url"]) {
      const res = await POST(post({ ...valido, soportes: [{ ...enlace, url_externa }] }), ctx);
      expect(res.status, url_externa).toBe(400);
      expect((await res.json()).error).toContain("https");
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("answers 400 without a soporte", async () => {
    for (const soportes of [undefined, []]) {
      const res = await POST(post({ ...valido, soportes }), ctx);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("Adjunta al menos un soporte (archivo o enlace).");
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("allows at most five soportes", async () => {
    const res = await POST(post({ ...valido, soportes: Array.from({ length: 6 }, () => enlace) }), ctx);
    expect(res.status).toBe(400);
  });

  it("answers 400 for a rubro without a line or with a zero assigned amount", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce(null);
    expect((await POST(post(valido), ctx)).status).toBe(400);
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce(linea("0") as never);
    const res = await POST(post(valido), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Solo puedes registrar gastos en rubros con valor asignado.");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  // B6: a rubro disabled for the project names the reason instead of «sin valor asignado».
  it("refuses an expense on a rubro disabled for the project, with the reason, and writes nothing", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce(null);
    vi.mocked(db.proyectoRubroDeshabilitado.findUnique).mockResolvedValueOnce({ rubro: { codigo: "R12", nombre: "Transporte" } } as never);
    const res = await POST(post(valido), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R12 Transporte está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(db.proyectoRubroDeshabilitado.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { proyecto_id_rubro_id: { proyecto_id: "pry-1", rubro_id: "rub-1" } } }),
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses a distribution row on a $0 line of a disabled rubro, with the reason", async () => {
    vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue(lineas("0") as never);
    vi.mocked(db.proyectoRubroDeshabilitado.findUnique).mockResolvedValueOnce({ rubro: { codigo: "R12", nombre: "Transporte" } } as never);
    const res = await POST(post(facturaRepartida([{ linea_id: "lin-12", valor: "1000000" }])), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("El rubro R12 Transporte está deshabilitado para este proyecto.");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("fills the periodo 2026-10 for a document of 28/10/2026 and exposes no mark (S6)", async () => {
    const res = await POST(post({ ...valido, fecha_documento: "2026-10-28" }), ctx);
    expect(res.status).toBe(201);
    expect(createdData().periodo).toBe("2026-10");
    expect((await res.json()).gasto).toMatchObject({ periodo: "2026-10", periodo_modificado: false });
  });

  it("stores a chosen project month and marks the expense «periodo_modificado» (S6)", async () => {
    const res = await POST(post({ ...valido, fecha_documento: "2026-10-15", periodo: "2026-12" }), ctx);
    expect(res.status).toBe(201);
    expect(createdData().periodo).toBe("2026-12");
    expect((await res.json()).gasto).toMatchObject({ periodo: "2026-12", periodo_modificado: true });
  });

  it("answers 400 asking to choose the periodo when the document month is outside the project and none is sent (S5)", async () => {
    const res = await POST(post({ ...valido, fecha_documento: "2027-03-10" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("La fecha del documento está fuera de los meses del proyecto: elige el periodo.");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("accepts a document outside the project when a project month is chosen", async () => {
    const res = await POST(post({ ...valido, fecha_documento: "2027-03-10", periodo: "2027-01" }), ctx);
    expect(res.status).toBe(201);
    expect(createdData().periodo).toBe("2027-01");
  });

  it("answers 400 for a periodo outside the project months", async () => {
    const explicito = await POST(post({ ...valido, periodo: "2027-03" }), ctx);
    expect(explicito.status).toBe(400);
    expect((await explicito.json()).error).toBe("El periodo debe corresponder a un mes del proyecto.");
    expect((await POST(post({ ...valido, fecha_documento: "2027-03-10" }), ctx)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("answers 400 for a non-positive, float-noise or non-numeric subtotal", async () => {
    for (const subtotal of ["0", "-5", "abc", "10.001", 0.1 + 0.2, null]) {
      expect((await POST(post({ ...valido, subtotal }), ctx)).status).toBe(400);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("answers 400 for a negative, float-noise, non-numeric or missing IVA, and for the old valor field", async () => {
    for (const iva of ["-1", "abc", "10.001", 0.1 + 0.2, null, undefined]) {
      expect((await POST(post({ ...valido, iva }), ctx)).status, String(iva)).toBe(400);
    }
    const negativo = await POST(post({ ...valido, iva: "-1" }), ctx);
    expect((await negativo.json()).error).toBe("El IVA no puede ser negativo.");
    const sinMontos: Record<string, unknown> = { ...valido };
    delete sinMontos.subtotal;
    delete sinMontos.iva;
    expect((await POST(post({ ...sinMontos, valor: "1500000.50" }), ctx)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("stores Subtotal 1.000.000 + IVA 190.000 as a Total of 1.190.000 and shows the three amounts (S2)", async () => {
    const res = await POST(post({ ...valido, subtotal: "1000000", iva: "190000" }), ctx);
    const json = await res.json();
    expect(res.status).toBe(201);
    expect(createdData()).toMatchObject({
      subtotal_cop: new Prisma.Decimal("1000000"),
      iva_cop: new Prisma.Decimal("190000"),
      monto_cop: new Prisma.Decimal("1190000"),
    });
    expect(json.gasto).toMatchObject({ subtotal: "1000000.00", iva: "190000.00", valor: "1190000.00" });
    expect(vi.mocked(logChange).mock.calls[0][1]).toMatchObject({
      valor_nuevo: expect.objectContaining({ subtotal: "1000000.00", iva: "190000.00", valor: "1190000.00" }),
    });
  });

  it("accepts an IVA of 0 and stores the Total equal to the Subtotal (S1)", async () => {
    const res = await POST(post({ ...valido, subtotal: "250000", iva: 0 }), ctx);
    expect(res.status).toBe(201);
    expect(createdData()).toMatchObject({ iva_cop: new Prisma.Decimal("0"), monto_cop: new Prisma.Decimal("250000") });
  });

  it("rejects an unknown tipo_soporte and any attempt to choose the estado", async () => {
    expect((await POST(post({ ...valido, tipo_soporte: "RECIBO" }), ctx)).status).toBe(400);
    expect((await POST(post({ ...valido, estado: "VALIDADO" }), ctx)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("rejects a key of another project and a file missing from storage", async () => {
    const otro = { ...archivo, storage_path: "proyectos/pry-2/soportes/6f1c_factura.pdf" };
    expect((await POST(post({ ...valido, soportes: [otro] }), ctx)).status).toBe(400);
    mocks.info.mockResolvedValueOnce({ data: null, error: { message: "not found" } });
    expect((await POST(post(valido), ctx)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("answers 409 when the stored object already backs another soporte", async () => {
    mocks.soporteCreate.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "x",
        meta: { target: "soportes_proyecto_storage_path_key" },
      }),
    );
    expect((await POST(post(valido), ctx)).status).toBe(409);
  });
});

// S9 / T14.1: el gasto se guarda contra la línea exacta (actividad + rubro) que el formulario elige; un cuerpo
// con solo `rubro_id` (los llamadores anteriores) sigue funcionando.
describe("POST expenses: the exact budget line (S9)", () => {
  it("saves the expense against the linea_id the form sends, pinned to the project and the rubro", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValue({ ...linea("5000000"), id: "lin-2" } as never);
    const res = await POST(post({ ...valido, linea_id: "lin-2" }), ctx);

    expect(res.status).toBe(201);
    expect(db.lineaPresupuestal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "lin-2", proyecto_id: "pry-1", rubro_id: "rub-1" } }),
    );
    expect(createdData().linea_id).toBe("lin-2");
  });

  it("rejects a linea_id that is not a line of the project and the rubro, and writes nothing", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValue(null as never);
    const res = await POST(post({ ...valido, linea_id: "lin-ajena" }), ctx);
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toMatchObject({ code: "VALIDATION_ERROR", error: LINEA_NO_DEL_RUBRO_MESSAGE });
    expect(json.error).toBe("La línea elegida no corresponde al rubro de este proyecto.");
    expect(db.lineaPresupuestal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "lin-ajena", proyecto_id: "pry-1", rubro_id: "rub-1" } }),
    );
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.soporteCreate).not.toHaveBeenCalled();
    expect(logChange).not.toHaveBeenCalled();
  });

  it("keeps accepting a body with only rubro_id (existing callers) and resolves that rubro's line", async () => {
    const res = await POST(post(valido), ctx);

    expect(res.status).toBe(201);
    expect(db.lineaPresupuestal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { proyecto_id: "pry-1", rubro_id: "rub-1" } }),
    );
    expect(createdData().linea_id).toBe("lin-1");
  });
});

// S9 / T14.2-B1: una sola factura repartida en varias actividades y rubros. La suma de las líneas es
// exactamente el total de la factura y la cabecera guarda la línea del primer reparto.
describe("POST expenses: the distributed invoice (S9, T14.2-B1)", () => {
  it("does not save a distribution of 990.000 for a 1.000.000 invoice and writes nothing (S9)", async () => {
    const res = await POST(
      post(facturaRepartida([
        { linea_id: "lin-12", valor: "350000" },
        { linea_id: "lin-13", valor: "640000" },
      ])),
      ctx,
    );
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Las líneas de la distribución deben sumar exactamente el total de la factura.",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(mocks.soporteCreate).not.toHaveBeenCalled();
    expect(logChange).not.toHaveBeenCalled();
  });

  // Review of T14: two rows on one line would each pass their own overspend check while the line overspends.
  it("does not save an invoice with two rows on the same line and writes nothing (S9)", async () => {
    const res = await POST(
      post(facturaRepartida([
        { linea_id: "lin-12", valor: "600000" },
        { linea_id: "lin-12", valor: "400000" },
      ])),
      ctx,
    );
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(json).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Cada línea (actividad y rubro) puede aparecer una sola vez en la distribución de la factura.",
    });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(mocks.soporteCreate).not.toHaveBeenCalled();
    expect(logChange).not.toHaveBeenCalled();
  });

  // EV-05 (Propuesto, D4): «el IVA de cada línea se calcula en proporción a su subtotal y se puede corregir».
  it("stores each line's IVA in proportion when the request gives none, and keeps it when the user corrected it (EV-05)", async () => {
    const montos = { subtotal: "1000000", iva: "190000" };
    let res = await POST(post(facturaRepartida([{ linea_id: "lin-12", valor: "350000" }, { linea_id: "lin-13", valor: "840000" }], montos)), ctx);
    expect(res.status).toBe(201);
    expect(mocks.repartoCreate.mock.calls[0][0].data.map((fila: { iva: unknown }) => String(fila.iva))).toEqual(["55882.35", "134117.65"]);

    mocks.repartoCreate.mockClear();
    res = await POST(
      post(facturaRepartida([{ linea_id: "lin-12", valor: "350000", iva: "50000" }, { linea_id: "lin-13", valor: "840000", iva: "140000" }], montos)),
      ctx,
    );
    expect(res.status).toBe(201);
    expect(mocks.repartoCreate.mock.calls[0][0].data.map((fila: { iva: unknown }) => String(fila.iva))).toEqual(["50000", "140000"]);
  });

  it("refuses corrected line IVAs that do not add up to the invoice IVA, writing nothing (EV-05)", async () => {
    const res = await POST(
      post(
        facturaRepartida(
          [{ linea_id: "lin-12", valor: "350000", iva: "50000" }, { linea_id: "lin-13", valor: "840000", iva: "100000" }],
          { subtotal: "1000000", iva: "190000" },
        ),
      ),
      ctx,
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("El IVA de las líneas de la distribución debe sumar exactamente el IVA de la factura.");
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });

  it("saves 350.000 on activity 1.2 and 650.000 on 1.3 as one invoice, header on the first row's line (S9)", async () => {
    const res = await POST(
      post(facturaRepartida([
        { linea_id: "lin-12", valor: "350000" },
        { linea_id: "lin-13", valor: "650000" },
      ])),
      ctx,
    );
    const json = await res.json();

    expect(res.status).toBe(201);
    // One header, no rubro of its own: the line is the one of the first distribution row.
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(createdData()).toMatchObject({
      proyecto_id: "pry-1",
      linea_id: "lin-12",
      monto_cop: new Prisma.Decimal("1000000"),
    });
    expect(db.lineaPresupuestal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["lin-12", "lin-13"] }, proyecto_id: "pry-1" } }),
    );
    // Two distribution rows, in the order the client sent them.
    expect(mocks.repartoCreate).toHaveBeenCalledWith({
      data: [
        { proyecto_id: "pry-1", gasto_id: "gas-1", linea_id: "lin-12", valor: new Prisma.Decimal("350000"), iva: new Prisma.Decimal("0") },
        { proyecto_id: "pry-1", gasto_id: "gas-1", linea_id: "lin-13", valor: new Prisma.Decimal("650000"), iva: new Prisma.Decimal("0") },
      ],
    });
    expect(json.gasto.repartos).toEqual([
      {
        linea_id: "lin-12",
        actividad_id: "act-12",
        rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
        valor: "350000.00",
        iva: "0.00",
      },
      {
        linea_id: "lin-13",
        actividad_id: "act-13",
        rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" },
        valor: "650000.00",
        iva: "0.00",
      },
    ]);
  });

  it("sums the distribution against the invoice total (subtotal + IVA), not the subtotal (S9)", async () => {
    const conIva = (suma: string) =>
      facturaRepartida(
        [
          { linea_id: "lin-12", valor: "350000" },
          { linea_id: "lin-13", valor: suma },
        ],
        { subtotal: "1000000", iva: "190000" },
      );

    expect((await POST(post(conIva("650000")), ctx)).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();

    const res = await POST(post(conIva("840000")), ctx);
    expect(res.status).toBe(201);
    expect(createdData().monto_cop).toEqual(new Prisma.Decimal("1190000"));
  });

  it("rejects a body that mixes rubro_id or linea_id with repartos and writes nothing (S9)", async () => {
    const { rubro_id: _r, ...sinRubro } = valido;
    void _r;
    const repartos = [{ linea_id: "lin-12", valor: "1000000" }];

    for (const mezcla of [
      { ...valido, subtotal: "1000000", iva: "0", repartos },
      { ...sinRubro, subtotal: "1000000", iva: "0", linea_id: "lin-12", repartos },
    ]) {
      const res = await POST(post(mezcla), ctx);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        error: "Una factura distribuida no lleva rubro ni línea en la cabecera.",
      });
    }
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(db.lineaPresupuestal.findMany).not.toHaveBeenCalled();
  });

  it("rejects a row on a line of another project or without an assigned amount and writes nothing (S9)", async () => {
    const ajena = await POST(post(facturaRepartida([{ linea_id: "lin-ajena", valor: "1000000" }])), ctx);
    expect(ajena.status).toBe(400);
    expect(await ajena.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Cada línea de la distribución debe ser una línea del proyecto con valor asignado.",
    });

    vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue(lineas("0") as never);
    const sinAsignado = await POST(post(facturaRepartida([{ linea_id: "lin-12", valor: "1000000" }])), ctx);
    expect(sinAsignado.status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });

  it("keeps a legacy body without repartos on one row that sums its total, on the same line (S9)", async () => {
    const res = await POST(post(valido), ctx);
    const json = await res.json();

    expect(res.status).toBe(201);
    // S11/T14.5: the only `findMany` of a legacy write is the closure check of its line (one query, whatever the
    // number of lines); the line itself is still resolved with `findFirst`, so the S9 rule is untouched.
    expect(db.lineaPresupuestal.findMany).toHaveBeenCalledTimes(1);
    expect(db.lineaPresupuestal.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["lin-1"] } },
      select: { id: true, actividad: { select: { gastos_cerrados_at: true } } },
    });
    expect(createdData().linea_id).toBe("lin-1");
    expect(mocks.repartoCreate).toHaveBeenCalledWith({
      data: [
        { proyecto_id: "pry-1", gasto_id: "gas-1", linea_id: "lin-1", valor: new Prisma.Decimal("1500000.50"), iva: new Prisma.Decimal("0") },
      ],
    });
    expect(json.gasto.repartos).toEqual([
      {
        linea_id: "lin-1",
        actividad_id: "act-12",
        rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
        valor: "1500000.50",
        iva: "0.00",
      },
    ]);
  });

  it("checks the overspend against each row's own line and assigned amount (S9)", async () => {
    vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue(lineas("10000000", "700000") as never);
    // 1.2 has 9.7M spent, 1.3 nothing: only the 650.000 row of 1.3 passes its assigned amount.
    mocks.aggregate
      .mockResolvedValueOnce({ _sum: { monto_cop: new Prisma.Decimal("9700000") } })
      .mockResolvedValueOnce({ _sum: { monto_cop: null } });

    const res = await POST(
      post(facturaRepartida([
        { linea_id: "lin-12", valor: "350000" },
        { linea_id: "lin-13", valor: "650000" },
      ])),
      ctx,
    );
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(mocks.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ linea_id: "lin-12" }) }),
    );
    expect(mocks.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ linea_id: "lin-13" }) }),
    );
    expect(createdData().alerta_sobregasto).toBe(true);
    expect(json.alertas).toEqual([{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }]);
  });

  it("keeps the duplicate control on the invoice, not on its rows (S9)", async () => {
    vi.mocked(db.gasto.findMany).mockResolvedValue([
      { id: "gas-9", proyecto_id: "pry-2", proyecto: { codigo: "PRY-2026-002" } },
    ] as never);

    const json = await (
      await POST(
        post(facturaRepartida([
          { linea_id: "lin-12", valor: "350000" },
          { linea_id: "lin-13", valor: "650000" },
        ])),
        ctx,
      )
    ).json();

    // One lookup, one alert: the control reads the expense (one header), never its distribution rows.
    expect(db.gasto.findMany).toHaveBeenCalledTimes(1);
    expect(db.gasto.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tercero_id_norm: "900123456",
          numero_documento_norm: "FE0123",
          estado: { in: ["REGISTRADO", "VALIDADO"] },
          id: { not: "gas-1" },
        },
      }),
    );
    expect(json.alertas).toEqual([
      expect.objectContaining({ tipo: "DUPLICADO", gasto_id: "gas-9", proyecto_codigo: "PRY-2026-002" }),
    ]);
  });
});

describe("POST expenses: access and state", () => {
  it("allows ADM/GER and a member COORDINADOR; 403 for a non-member COORDINADOR and a COLABORADOR", async () => {
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", true));
    expect((await POST(post(valido), ctx)).status).toBe(201);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", false));
    expect((await POST(post(valido), ctx)).status).toBe(403);
    authAs(colaborador);
    expect((await POST(post(valido), ctx)).status).toBe(403);
  });

  it("answers 404 for a missing project and 409 outside EN_EJECUCION", async () => {
    vi.mocked(db.proyecto.findFirst).mockResolvedValueOnce(null);
    expect((await POST(post(valido), ctx)).status).toBe(404);
    for (const estado of ["BORRADOR", "SUSPENDIDO", "CERRADO"]) {
      vi.mocked(db.proyecto.findFirst).mockResolvedValueOnce(proyecto(estado));
      expect((await POST(post(valido), ctx)).status).toBe(409);
    }
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("POST expenses: alerts", () => {
  it("flags the critical overspend alert with the exact message and notifies Gerencia, without blocking", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("23500000") } });
    const res = await POST(post({ ...valido, subtotal: "1000000" }), ctx);
    const json = await res.json();
    expect(res.status).toBe(201);
    expect(createdData().alerta_sobregasto).toBe(true);
    expect(json.alertas).toEqual([{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }]);
    expect(mocks.notificar).toHaveBeenCalledWith({
      data: [{ usuario_id: "ger-1", tipo: "SOBREGASTO_RUBRO", proyecto_id: "pry-1", gasto_id: "gas-1" }],
      skipDuplicates: true,
    });
    // AJ-08: the warning compares against every expense that counts as executed, not only VALIDADO.
    // S9/T14.2-B2: the header aggregate leaves out the gastos that have distribution rows (they count by their
    // rows), which is the only change to this expectation; the amounts the test asserts are the same.
    expect(mocks.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { linea_id: "lin-1", estado: { in: ["REGISTRADO", "VALIDADO"] }, repartos: { none: {} } },
      }),
    );
  });

  it("warns about the programmed level when the period passes its program but the line keeps under its assigned amount", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("3000000") } });
    mocks.programadoAggregate.mockResolvedValue({ _sum: { valor: new Prisma.Decimal("2000000") } });
    const res = await POST(post(valido), ctx);
    const json = await res.json();
    expect(res.status).toBe(201);
    expect(createdData().alerta_sobregasto).toBe(false);
    expect(json.alertas).toEqual([
      { tipo: "SOBREGASTO_PROGRAMADO", mensaje: "Este gasto supera lo programado del rubro hasta este periodo." },
    ]);
    expect(mocks.programadoAggregate).toHaveBeenCalledWith({
      where: { linea_id: "lin-1", periodo: { lte: "2026-10" } },
      _sum: { valor: true },
    });
    expect(mocks.notificar).not.toHaveBeenCalled();
  });

  it("does not add the programmed warning when the critical alert applies", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("23500000") } });
    mocks.programadoAggregate.mockResolvedValue({ _sum: { valor: new Prisma.Decimal("1") } });
    const json = await (await POST(post({ ...valido, subtotal: "1000000" }), ctx)).json();
    expect(json.alertas).toEqual([{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }]);
    expect(mocks.programadoAggregate).not.toHaveBeenCalled();
  });

  it("checks the overspend with the Total, IVA included", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("23500000") } });
    const res = await POST(post({ ...valido, subtotal: "400000", iva: "100001" }), ctx);
    expect(res.status).toBe(201);
    expect(createdData().alerta_sobregasto).toBe(true);
  });

  it("does not flag when reaching the assigned amount exactly", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("23500000") } });
    const res = await POST(post({ ...valido, subtotal: "500000" }), ctx);
    expect(createdData().alerta_sobregasto).toBe(false);
    expect((await res.json()).alertas).toEqual([]);
  });

  it("reports a duplicate (same normalized id and document) with the project code for a manager", async () => {
    vi.mocked(db.gasto.findMany).mockResolvedValue([
      { id: "gas-9", proyecto_id: "pry-2", proyecto: { codigo: "PRY-2026-002" } },
    ] as never);
    const json = await (await POST(post(valido), ctx)).json();
    expect(json.alertas).toEqual([
      expect.objectContaining({ tipo: "DUPLICADO", gasto_id: "gas-9", proyecto_codigo: "PRY-2026-002" }),
    ]);
    expect(json.alertas[0].mensaje).toContain("PRY-2026-002");
    expect(db.gasto.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tercero_id_norm: "900123456",
          numero_documento_norm: "FE0123",
          estado: { in: ["REGISTRADO", "VALIDADO"] },
          id: { not: "gas-1" },
        },
      }),
    );
  });

  it("hides the project code of a duplicate the actor cannot read", async () => {
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", true));
    vi.mocked(db.gasto.findMany).mockResolvedValue([
      { id: "gas-9", proyecto_id: "pry-2", proyecto: { codigo: "PRY-2026-002" } },
    ] as never);
    const json = await (await POST(post(valido), ctx)).json();
    expect(json.alertas[0]).toMatchObject({ tipo: "DUPLICADO", gasto_id: null, proyecto_codigo: null });
    expect(json.alertas[0].mensaje).toContain("(en otro proyecto)");
    expect(JSON.stringify(json)).not.toContain("PRY-2026-002");
  });

  it("shows the code when the coordinator belongs to that project", async () => {
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", true));
    vi.mocked(db.gasto.findMany).mockResolvedValue([
      { id: "gas-9", proyecto_id: "pry-2", proyecto: { codigo: "PRY-2026-002" } },
    ] as never);
    vi.mocked(db.proyectoMiembro.findMany).mockResolvedValue([{ proyecto_id: "pry-2" }] as never);
    const json = await (await POST(post(valido), ctx)).json();
    expect(json.alertas[0]).toMatchObject({ gasto_id: "gas-9", proyecto_codigo: "PRY-2026-002" });
  });

  it("skips the duplicate lookup when the third-party number is missing", async () => {
    const { tercero_numero_id: _omit, ...sinNumero } = valido;
    void _omit;
    const res = await POST(post(sinNumero), ctx);
    expect(res.status).toBe(201);
    expect(createdData().tercero_id_norm).toBeNull();
    expect(db.gasto.findMany).not.toHaveBeenCalled();
  });
});

describe("POST expenses: the activity's expenses are closed (S11, T14.5)", () => {
  const CERRADA_AT = new Date("2026-11-16T15:00:00.000Z");
  const CERRADOS = "Esta actividad tiene los gastos cerrados: no admite gastos nuevos. Reábrela con un motivo para registrar más.";

  it("refuses an expense whose budget line belongs to a closed activity and writes nothing (S11)", async () => {
    vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue([
      { id: "lin-1", actividad: { gastos_cerrados_at: CERRADA_AT } },
    ] as never);

    const res = await POST(post(valido), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: CERRADOS, code: "INVALID_STATE" });
    expect(db.lineaPresupuestal.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["lin-1"] } },
      select: { id: true, actividad: { select: { gastos_cerrados_at: true } } },
    });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(mocks.soporteCreate).not.toHaveBeenCalled();
  });

  it("refuses a distributed invoice that touches a closed activity, before any write (S11)", async () => {
    vi.mocked(db.lineaPresupuestal.findMany)
      .mockResolvedValueOnce(lineas() as never)
      .mockResolvedValueOnce([{ id: "lin-13", actividad: { gastos_cerrados_at: CERRADA_AT } }] as never);

    const res = await POST(
      post(
        facturaRepartida([
          { linea_id: "lin-12", valor: "400000" },
          { linea_id: "lin-13", valor: "600000" },
        ]),
      ),
      ctx,
    );

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: CERRADOS, code: "INVALID_STATE" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });

  it("accepts the expense again once the activity is reopened (S11)", async () => {
    vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue([
      { id: "lin-1", actividad: { gastos_cerrados_at: null } },
    ] as never);

    const res = await POST(post(valido), ctx);

    expect(res.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});

describe("GET expenses", () => {
  const filas = () => [
    {
      ...gastoRow({ id: "g1", estado: "REGISTRADO", monto_cop: new Prisma.Decimal("100.00") }),
      linea: { rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
      repartos: [],
      soportes: [soporteRow()],
    },
    {
      ...gastoRow({ id: "g2", estado: "VALIDADO", monto_cop: new Prisma.Decimal("200.50") }),
      linea: { rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
      repartos: [],
      soportes: [],
    },
    {
      ...gastoRow({ id: "g3", estado: "VALIDADO", monto_cop: new Prisma.Decimal("50") }),
      linea: { rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
      repartos: [],
      soportes: [],
    },
  ];

  beforeEach(() => {
    vi.mocked(db.gasto.findMany).mockResolvedValue(filas() as never);
  });

  it("lists the expenses newest first with totals by estado", async () => {
    const res = await GET(get(), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.gastos).toHaveLength(3);
    expect(json.totales).toMatchObject({
      REGISTRADO: { cantidad: 1, valor: "100.00" },
      VALIDADO: { cantidad: 2, valor: "250.50" },
      RECHAZADO: { cantidad: 0, valor: "0.00" },
      ANULADO: { cantidad: 0, valor: "0.00" },
    });
    expect(db.gasto.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { proyecto_id: "pry-1" }, orderBy: [{ created_at: "desc" }, { id: "desc" }] }),
    );
    expect(json.gastos[0].tercero_numero_id).toBe("900.123.456-7");
    expect(json.gastos[0].soportes).toHaveLength(1);
  });

  it("shows a distributed invoice as one document with its two rows, each in its activity (S9)", async () => {
    vi.mocked(db.gasto.findMany).mockResolvedValue([
      {
        ...gastoRow({
          id: "g1",
          linea_id: "lin-12",
          monto_cop: new Prisma.Decimal("1000000"),
          subtotal_cop: new Prisma.Decimal("1000000"),
          iva_cop: new Prisma.Decimal("0"),
        }),
        linea: { rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
        repartos: [
          {
            linea_id: "lin-13",
            valor: new Prisma.Decimal("650000"),
            linea: { actividad_id: "act-13", rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" } },
          },
          {
            linea_id: "lin-12",
            valor: new Prisma.Decimal("350000"),
            linea: { actividad_id: "act-12", rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
          },
        ],
        soportes: [],
      },
    ] as never);

    const json = await (await GET(get(), ctx)).json();

    // One document: one header, one expense in the list, its total counted once.
    expect(json.gastos).toHaveLength(1);
    expect(json.totales.REGISTRADO).toEqual({ cantidad: 1, valor: "1000000.00" });
    expect(json.gastos[0]).toMatchObject({ id: "g1", valor: "1000000.00" });
    expect(json.gastos[0].repartos).toEqual([
      {
        linea_id: "lin-12",
        actividad_id: "act-12",
        rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
        valor: "350000.00",
        iva: "0.00",
      },
      {
        linea_id: "lin-13",
        actividad_id: "act-13",
        rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" },
        valor: "650000.00",
        iva: "0.00",
      },
    ]);
  });

  it("reports the live support count of each expense", async () => {
    const json = await (await GET(get(), ctx)).json();
    expect(json.gastos.map((gasto: { soportes_count: number }) => gasto.soportes_count)).toEqual([1, 0, 0]);
  });

  it("summarizes live expenses, those with a live support and the observados (REGISTRADO with alert or incomplete data)", async () => {
    const fila = (data: Record<string, unknown>, soportes: unknown[]) => ({
      ...gastoRow(data),
      linea: { rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
      soportes,
    });
    vi.mocked(db.gasto.findMany).mockResolvedValue([
      fila({ id: "a", estado: "REGISTRADO", monto_cop: new Prisma.Decimal("100"), alerta_sobregasto: true }, [soporteRow()]),
      fila({ id: "b", estado: "REGISTRADO", monto_cop: new Prisma.Decimal("40.50"), tercero_numero_id: null }, []),
      fila({ id: "c", estado: "REGISTRADO", monto_cop: new Prisma.Decimal("10") }, [soporteRow()]),
      fila({ id: "d", estado: "VALIDADO", monto_cop: new Prisma.Decimal("200"), alerta_sobregasto: true }, [soporteRow()]),
      fila({ id: "e", estado: "RECHAZADO", monto_cop: new Prisma.Decimal("5") }, [soporteRow()]),
      fila({ id: "f", estado: "ANULADO", monto_cop: new Prisma.Decimal("7") }, []),
    ] as never);
    const json = await (await GET(get(), ctx)).json();
    expect(json.resumen).toEqual({
      vigentes: 4,
      con_soporte: 3,
      observados: { cantidad: 2, valor: "140.50" },
    });
  });

  it("omits the with-support count (and the per-expense count) without financial-support access", async () => {
    vi.mocked(canViewFinancialSupports).mockReturnValue(false);
    const json = await (await GET(get(), ctx)).json();
    expect(json.resumen).not.toHaveProperty("con_soporte");
    expect(json.resumen.vigentes).toBe(3);
    for (const gasto of json.gastos) expect(gasto).not.toHaveProperty("soportes_count");
    vi.mocked(canViewFinancialSupports).mockReturnValue(true);
  });

  it("is readable in any estado and by a member COORDINADOR", async () => {
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("CERRADO", true));
    const json = await (await GET(get(), ctx)).json();
    expect(json.gastos[0].tercero_numero_id).toBe("900.123.456-7");
  });

  it("omits the third-party number and the supports for an actor without financial-support access", async () => {
    vi.mocked(canViewFinancialSupports).mockReturnValue(false);
    const json = await (await GET(get(), ctx)).json();
    for (const gasto of json.gastos) {
      expect(gasto).not.toHaveProperty("tercero_numero_id");
      expect(gasto).not.toHaveProperty("soportes");
      expect(gasto).not.toHaveProperty("tercero_id_norm");
    }
    expect(JSON.stringify(json)).not.toContain("900.123.456-7");
  });

  it("answers 404 for a missing project and 403 for a COLABORADOR or a non-member COORDINADOR", async () => {
    vi.mocked(db.proyecto.findFirst).mockResolvedValueOnce(null);
    expect((await GET(get(), ctx)).status).toBe(404);
    authAs(colaborador);
    expect((await GET(get(), ctx)).status).toBe(403);
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", false));
    expect((await GET(get(), ctx)).status).toBe(403);
  });
});

// 3.9a: la alta de gasto decide debajo del bloqueo del proyecto. Sin él, «aprobar a $0 → deshabilitar el rubro →
// commit del gasto» dejaba un gasto sobre un rubro deshabilitado.
describe("POST expenses: the rubro is checked under the project row lock (3.9a)", () => {
  const lockSql = () => (mocks.lock.mock.calls[0]![0] as readonly string[]).join(" ");

  it("locks the project row FOR UPDATE before writing and re-reads lines and rubros under it", async () => {
    const res = await POST(post(valido), ctx);
    expect(res.status).toBe(201);
    expect(mocks.lock).toHaveBeenCalledTimes(1);
    expect(lockSql()).toMatch(/FROM "proyectos"[\s\S]*FOR UPDATE/);
    // S3: bajo el bloqueo se releen las líneas (monto y rubro) y también el cierre de su actividad.
    expect(mocks.txLineas).toHaveBeenCalledTimes(2);
    expect(mocks.txDeshabilitados).toHaveBeenCalledTimes(1);
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(mocks.create.mock.invocationCallOrder[0]!);
    for (const llamada of mocks.txLineas.mock.invocationCallOrder) {
      expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(llamada);
    }
    expect(mocks.txDeshabilitados.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.create.mock.invocationCallOrder[0]!,
    );
  });

  it("answers 409 and writes nothing when a suspension won the race", async () => {
    mocks.lock.mockResolvedValueOnce([
      { estado: "SUSPENDIDO", valor_total: null, fecha_inicio: null, fecha_fin: null, beneficiarios_meta: null },
    ]);
    const res = await POST(post(valido), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("INVALID_STATE");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses the expense when the rubro was disabled after the pre-lock read", async () => {
    // La lectura previa al bloqueo vio la línea con dinero; el toggle entró en el medio.
    mocks.txDeshabilitados.mockResolvedValueOnce([
      { rubro_id: "rub-1", rubro: { codigo: "R12", nombre: "Transporte" } },
    ]);
    const res = await POST(post(valido), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R12 Transporte está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("refuses the expense when the line lost its assigned amount after the pre-lock read", async () => {
    mocks.txLineas.mockResolvedValueOnce([
      { id: "lin-1", monto_proyectado_cop: new Prisma.Decimal("0"), rubro: { id: "rub-1" } },
    ]);
    const res = await POST(post(valido), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Solo puedes registrar gastos en rubros con valor asignado.");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

// S3: el rubro de la línea y el cierre de la actividad se deciden con lo releído bajo el bloqueo.
describe("POST expenses: rubro and activity closure decided under the lock (S3)", () => {
  const CERRADA_AT = new Date("2026-11-16T15:00:00.000Z");
  const CERRADOS =
    "Esta actividad tiene los gastos cerrados: no admite gastos nuevos. Reábrela con un motivo para registrar más.";
  const lineaBloqueada = (data: Record<string, unknown> = {}) => ({
    id: "lin-1",
    monto_proyectado_cop: new Prisma.Decimal("24000000"),
    rubro_id: "rub-1",
    rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
    ...data,
  });

  it("refuses the expense when the activity closed after the pre-lock read (S3)", async () => {
    mocks.txLineas.mockImplementation((async (args: {
      select?: { actividad?: { select?: Record<string, unknown> } };
    } = {}) => {
      if (args?.select?.actividad?.select?.["gastos_cerrados_at"]) {
        return [{ id: "lin-1", actividad: { gastos_cerrados_at: CERRADA_AT } }];
      }
      return [lineaBloqueada()];
    }) as never);

    const res = await POST(post(valido), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: CERRADOS, code: "INVALID_STATE" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(mocks.soporteCreate).not.toHaveBeenCalled();
  });

  it("refuses the expense when the line moved to a disabled rubro under the lock (S3)", async () => {
    mocks.txLineas.mockResolvedValue([
      lineaBloqueada({
        rubro_id: "rub-2",
        rubro: { id: "rub-2", codigo: "R10", nombre: "Viáticos" },
      }),
    ]);
    mocks.txDeshabilitados.mockResolvedValueOnce([
      { rubro_id: "rub-2", rubro: { codigo: "R10", nombre: "Viáticos" } },
    ]);

    const res = await POST(post(valido), ctx);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R10 Viáticos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("writes the header and audit rubro from the locked line when it changed under the lock (S3)", async () => {
    mocks.txLineas.mockResolvedValue([
      lineaBloqueada({
        rubro_id: "rub-2",
        rubro: { id: "rub-2", codigo: "R10", nombre: "Viáticos" },
      }),
    ]);

    const res = await POST(post(valido), ctx);
    const json = await res.json();

    expect(res.status).toBe(201);
    expect(json.gasto.rubro).toEqual({ id: "rub-2", codigo: "R10", nombre: "Viáticos" });
    expect(vi.mocked(logChange).mock.calls[0][1].valor_nuevo).toMatchObject({ rubro_id: "rub-2" });
  });
});
