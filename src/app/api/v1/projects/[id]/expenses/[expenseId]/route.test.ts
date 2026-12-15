// GET/PATCH /api/v1/projects/:id/expenses/:expenseId (S6 U3): read one expense; the registrant
// edits a REGISTRADO or RECHAZADO one (a rejected expense returns to REGISTRADO).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import type { Usuario } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  updateMany: vi.fn(),
  repartoCreate: vi.fn(),
  repartoDelete: vi.fn(),
  // S9/T14.2-B2: el aviso de sobregasto suma las filas del reparto; los casos de este archivo son gastos de una
  // sola fila, así que la suma de repartos se queda en 0 y los importes del test no cambian.
  repartoAggregate: vi.fn(),
  reread: vi.fn(),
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
    // B6: asked only when a rubro is refused, to name a disabled rubro.
    proyectoRubroDeshabilitado: { findUnique: vi.fn() },
    gasto: { findFirst: vi.fn(), findMany: vi.fn() },
    proyectoMiembro: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: mocks.lock,
        lineaPresupuestal: { findMany: mocks.txLineas },
        proyectoRubroDeshabilitado: { findMany: mocks.txDeshabilitados },
        gasto: { aggregate: mocks.aggregate, updateMany: mocks.updateMany, findFirstOrThrow: mocks.reread },
        gastoReparto: { createMany: mocks.repartoCreate, deleteMany: mocks.repartoDelete, aggregate: mocks.repartoAggregate },
        programacionPeriodo: { aggregate: mocks.programadoAggregate },
        usuario: { findMany: mocks.gerentes },
        notificacion: { createMany: mocks.notificar },
      }),
    ),
  },
}));

import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { logChanges } from "@/lib/api/audit-cambios";
import { canViewFinancialSupports } from "@/lib/permissions";
import { GET, PATCH } from "./route";

const gerencia = { id: "ger-1", rol: "GERENCIA" } as Usuario;
const otraGerencia = { id: "ger-2", rol: "GERENCIA" } as Usuario;
const coordinador = { id: "coord-1", rol: "COORDINADOR" } as Usuario;

const proyecto = (estado = "EN_EJECUCION", miembro = false) =>
  ({
    id: "pry-1",
    estado,
    fecha_inicio: new Date("2026-10-05"),
    fecha_fin: new Date("2027-01-29"),
    miembros: miembro ? [{ id: "m-1" }] : [],
  }) as never;
const ctx = { params: Promise.resolve({ id: "pry-1", expenseId: "gas-1" }) };

const existente = (data: Record<string, unknown> = {}) => ({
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
  linea: { id: "lin-1", monto_proyectado_cop: new Prisma.Decimal("24000000"), rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" } },
  repartos: [repartoRow()],
  soportes: [],
  ...data,
});

/** One distribution row as `GASTO_INCLUDE` selects it. */
function repartoRow(data: Record<string, unknown> = {}) {
  return {
    linea_id: "lin-1",
    valor: new Prisma.Decimal("1500000.50"),
    linea: {
      id: "lin-1",
      actividad_id: "act-12",
      monto_proyectado_cop: new Prisma.Decimal("24000000"),
      rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
    },
    ...data,
  };
}

/** A split invoice: the header points at 1.2 and the rows add up to its total. */
function repartida() {
  return existente({
    linea_id: "lin-12",
    repartos: [
      repartoRow({ linea_id: "lin-12", valor: new Prisma.Decimal("1000000.50") }),
      repartoRow({
        linea_id: "lin-13",
        valor: new Prisma.Decimal("500000"),
        linea: {
          id: "lin-13",
          actividad_id: "act-13",
          monto_proyectado_cop: new Prisma.Decimal("5000000"),
          rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" },
        },
      }),
    ],
  });
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({ ok: true, usuario, supabaseUser: {} as never });
}
function patch(body: unknown): Request {
  return new Request("http://localhost/x/expenses/gas-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const get = () => new Request("http://localhost/x/expenses/gas-1");
const updatedData = () => mocks.updateMany.mock.calls[0][0].data as Record<string, unknown>;

let current = existente();

beforeEach(() => {
  current = existente();
  authAs(gerencia);
  vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto());
  vi.mocked(db.gasto.findFirst).mockImplementation((async () => current) as never);
  vi.mocked(db.gasto.findMany).mockResolvedValue([]);
  vi.mocked(db.proyectoMiembro.findMany).mockResolvedValue([]);
  vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValue({
    id: "lin-1",
    monto_proyectado_cop: new Prisma.Decimal("24000000"),
    rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
  } as never);
  vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue([
    {
      id: "lin-12",
      actividad_id: "act-12",
      monto_proyectado_cop: new Prisma.Decimal("10000000"),
      rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
    },
    {
      id: "lin-13",
      actividad_id: "act-13",
      monto_proyectado_cop: new Prisma.Decimal("10000000"),
      rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" },
    },
  ] as never);
  mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: null } });
  // 3.9a: debajo del bloqueo las líneas siguen con su monto y sin rubros deshabilitados.
  mocks.lock.mockResolvedValue([
    { estado: "EN_EJECUCION", valor_total: null, fecha_inicio: null, fecha_fin: null, beneficiarios_meta: null },
  ]);
  mocks.txLineas.mockImplementation(async (args: { where?: { id?: { in?: string[] } } } = {}) => {
    const ids = args?.where?.id?.in ?? [];
    // Modela «nada cambió» bajo el bloqueo: cada línea vale lo que el resolver previo vio, salvo que el caso
    // diga otra cosa con mockResolvedValueOnce.
    const fixture = [
      { id: "lin-1", monto_proyectado_cop: new Prisma.Decimal("24000000") },
      { id: "lin-12", monto_proyectado_cop: new Prisma.Decimal("10000000") },
      { id: "lin-13", monto_proyectado_cop: new Prisma.Decimal("10000000") },
    ];
    return ids.map((id) => fixture.find((fila) => fila.id === id) ?? {
      id,
      monto_proyectado_cop: new Prisma.Decimal("24000000"),
    });
  });
  mocks.txDeshabilitados.mockResolvedValue([]);
  mocks.repartoAggregate.mockResolvedValue({ _sum: { valor: null } });
  mocks.programadoAggregate.mockResolvedValue({ _sum: { valor: new Prisma.Decimal("24000000") } });
  mocks.gerentes.mockResolvedValue([{ id: "ger-1" }, { id: "ger-2" }]);
  mocks.notificar.mockResolvedValue({ count: 2 });
  mocks.updateMany.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    current = { ...current, ...data } as typeof current;
    return { count: 1 };
  });
  mocks.reread.mockImplementation(async () => current);
});
afterEach(() => vi.clearAllMocks());

describe("PATCH expenses/:expenseId overspend check (AJ-08)", () => {
  it("leaves the edited expense out of the executed total, so it is not counted twice", async () => {
    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ linea_id: "lin-1", id: { not: "gas-1" } }) }),
    );
  });

  it("returns the critical alert with the exact message and notifies Gerencia when the edit leaves the rubro above its assigned amount", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("24000000") } });
    const res = await PATCH(patch({ subtotal: "2000000" }), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(updatedData().alerta_sobregasto).toBe(true);
    expect(json.alertas).toEqual([{ tipo: "SOBREGASTO", mensaje: "Solicita un traslado al Gerente" }]);
    expect(mocks.notificar).toHaveBeenCalledWith({
      data: [
        { usuario_id: "ger-1", tipo: "SOBREGASTO_RUBRO", proyecto_id: "pry-1", gasto_id: "gas-1" },
        { usuario_id: "ger-2", tipo: "SOBREGASTO_RUBRO", proyecto_id: "pry-1", gasto_id: "gas-1" },
      ],
      skipDuplicates: true,
    });
    expect(mocks.programadoAggregate).not.toHaveBeenCalled();
  });

  it("returns the programmed warning and does not notify when the edit only passes the period's program", async () => {
    mocks.aggregate.mockResolvedValue({ _sum: { monto_cop: new Prisma.Decimal("3000000") } });
    mocks.programadoAggregate.mockResolvedValue({ _sum: { valor: new Prisma.Decimal("2000000") } });
    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(updatedData().alerta_sobregasto).toBe(false);
    expect(json.alertas).toEqual([
      { tipo: "SOBREGASTO_PROGRAMADO", mensaje: "Este gasto supera lo programado del rubro hasta este periodo." },
    ]);
    expect(mocks.notificar).not.toHaveBeenCalled();
  });
});

// S9 / T14.2-B1: la corrección reescribe el reparto entero dentro de la misma transacción y conserva lo que la
// auditoría ya registraba.
describe("PATCH expenses/:expenseId: the distributed invoice (S9, T14.2-B1)", () => {
  it("rewrites the distribution and the header's first line in one transaction, auditing the same fields (S9)", async () => {
    const res = await PATCH(
      patch({
        subtotal: "1000000",
        iva: "0",
        repartos: [
          { linea_id: "lin-12", valor: "350000" },
          { linea_id: "lin-13", valor: "650000" },
        ],
      }),
      ctx,
    );
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(mocks.repartoDelete).toHaveBeenCalledWith({ where: { gasto_id: "gas-1" } });
    expect(mocks.repartoCreate).toHaveBeenCalledWith({
      data: [
        { proyecto_id: "pry-1", gasto_id: "gas-1", linea_id: "lin-12", valor: new Prisma.Decimal("350000"), iva: new Prisma.Decimal("0") },
        { proyecto_id: "pry-1", gasto_id: "gas-1", linea_id: "lin-13", valor: new Prisma.Decimal("650000"), iva: new Prisma.Decimal("0") },
      ],
    });
    expect(updatedData()).toMatchObject({ linea_id: "lin-12", monto_cop: new Prisma.Decimal("1000000") });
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
    // The audit keeps recording the changed header fields, exactly as before.
    expect(vi.mocked(logChanges).mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accion: "EDITAR", campo: "valor", valor_nuevo: "1000000.00" }),
        expect.objectContaining({ accion: "EDITAR", campo: "subtotal", valor_nuevo: "1000000.00" }),
      ]),
    );
  });

  // Review of T14: money that moves between activities with the same total and first rubro must leave a trail.
  it("audits a re-split that keeps the total and the first rubro (S9)", async () => {
    current = repartida();
    const res = await PATCH(
      patch({
        repartos: [
          { linea_id: "lin-12", valor: "500000.50" },
          { linea_id: "lin-13", valor: "1000000" },
        ],
      }),
      ctx,
    );

    expect(res.status).toBe(200);
    expect(vi.mocked(logChanges).mock.calls[0][1]).toEqual([
      expect.objectContaining({
        accion: "EDITAR",
        entidad: "gasto",
        entidad_id: "gas-1",
        campo: "reparto",
        valor_anterior: "lin-12=1000000.50; lin-13=500000.00",
        valor_nuevo: "lin-12=500000.50; lin-13=1000000.00",
      }),
    ]);
  });

  it("adds no distribution audit row to an ordinary edit of a one-line invoice (S9, regression)", async () => {
    const res = await PATCH(patch({ subtotal: "2000000" }), ctx);

    expect(res.status).toBe(200);
    const campos = vi.mocked(logChanges).mock.calls[0][1].map((fila: { campo?: string | null }) => fila.campo);
    expect(campos).toEqual(expect.arrayContaining(["valor", "subtotal"]));
    expect(campos).not.toContain("reparto");
  });

  it("rejects a distribution that does not sum the new total and writes nothing (S9)", async () => {
    const res = await PATCH(
      patch({
        subtotal: "1000000",
        iva: "0",
        repartos: [
          { linea_id: "lin-12", valor: "350000" },
          { linea_id: "lin-13", valor: "640000" },
        ],
      }),
      ctx,
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Las líneas de la distribución deben sumar exactamente el total de la factura.",
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoDelete).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("rejects repartos next to rubro_id and writes nothing (S9)", async () => {
    const res = await PATCH(
      patch({ rubro_id: "rub-1", repartos: [{ linea_id: "lin-12", valor: "1500000.50" }] }),
      ctx,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Una factura distribuida no lleva rubro ni línea en la cabecera.",
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });

  it("rejects a distribution row on a line that is not of the project and writes nothing (S9)", async () => {
    vi.mocked(db.lineaPresupuestal.findMany).mockResolvedValue([]);
    const res = await PATCH(patch({ repartos: [{ linea_id: "lin-ajena", valor: "1500000.50" }] }), ctx);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Cada línea de la distribución debe ser una línea del proyecto con valor asignado.",
    });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });

  it("keeps a legacy single row in step with the corrected total (S9)", async () => {
    const res = await PATCH(patch({ subtotal: "2000000" }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.repartoDelete).toHaveBeenCalledWith({ where: { gasto_id: "gas-1" } });
    expect(mocks.repartoCreate).toHaveBeenCalledWith({
      data: [{ proyecto_id: "pry-1", gasto_id: "gas-1", linea_id: "lin-1", valor: new Prisma.Decimal("2000000"), iva: new Prisma.Decimal("0") }],
    });
    expect(updatedData().linea_id).toBe("lin-1");
  });

  it("refuses a bare total change on a split invoice and leaves its rows untouched (S9)", async () => {
    current = repartida();
    expect((await PATCH(patch({ subtotal: "3000000" }), ctx)).status).toBe(400);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoDelete).not.toHaveBeenCalled();

    // A correction that does not touch the amount keeps the split exactly as it is.
    const res = await PATCH(patch({ descripcion: "Tiquetes corregidos" }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.repartoDelete).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    const json = await res.json();
    expect(json.gasto).toMatchObject({ id: "gas-1", descripcion: "Tiquetes corregidos" });
  });
});

describe("GET expenses/:expenseId", () => {
  it("returns the expense scoped to the project", async () => {
    const res = await GET(get(), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.gasto).toMatchObject({ id: "gas-1", valor: "1500000.50", tercero_numero_id: "900.123.456-7" });
    expect(db.gasto.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "gas-1", proyecto_id: "pry-1" } }),
    );
  });

  it("answers 404 for an expense of another project", async () => {
    vi.mocked(db.gasto.findFirst).mockResolvedValue(null as never);
    expect((await GET(get(), ctx)).status).toBe(404);
  });

  it("redacts the identification and supports without financial-support access", async () => {
    vi.mocked(canViewFinancialSupports).mockReturnValue(false);
    const json = await (await GET(get(), ctx)).json();
    expect(json.gasto).not.toHaveProperty("tercero_numero_id");
    expect(json.gasto).not.toHaveProperty("soportes");
  });
});

describe("PATCH expenses/:expenseId", () => {
  it("lets the registrant edit a REGISTRADO expense and audits the changed fields", async () => {
    const res = await PATCH(patch({ descripcion: "Tiquetes aéreos", subtotal: "2000000" }), ctx);
    expect(res.status).toBe(200);
    expect(updatedData()).toMatchObject({ descripcion: "Tiquetes aéreos", monto_cop: expect.anything() });
    // S2/T6: la corrección adelanta la marca, que es lo que hace que la siguiente no pise a esta.
    expect(updatedData().updated_at).toBeInstanceOf(Date);
    expect(mocks.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "gas-1", proyecto_id: "pry-1", estado: "REGISTRADO" } }),
    );
    const rows = vi.mocked(logChanges).mock.calls[0][1];
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accion: "EDITAR", entidad: "gasto", entidad_id: "gas-1", campo: "descripcion" }),
        expect.objectContaining({ accion: "EDITAR", campo: "valor", valor_nuevo: "2000000.00" }),
      ]),
    );
    // S2/T6: correcting your own expense needs no motive, so nothing like that reaches the audit.
    expect(rows).not.toEqual(expect.arrayContaining([expect.objectContaining({ campo: "motivo_correccion" })]));
  });

  it("lets the project's Gestor correct somebody else's expense when the motive is written, and audits it (S2)", async () => {
    current = existente({ registrado_por_id: "otro-1" });
    const res = await PATCH(patch({ descripcion: "Corregido por el Gestor", motivo: "El proveedor facturó mal" }), ctx);
    expect(res.status).toBe(200);
    expect(updatedData()).toMatchObject({ descripcion: "Corregido por el Gestor" });
    const rows = vi.mocked(logChanges).mock.calls[0][1];
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accion: "EDITAR", campo: "descripcion", valor_nuevo: "Corregido por el Gestor" }),
        expect.objectContaining({ accion: "EDITAR", campo: "motivo_correccion", valor_nuevo: "El proveedor facturó mal" }),
      ]),
    );
  });

  it("rejects the Gestor's correction of somebody else's expense without a motive and writes nothing (S2)", async () => {
    current = existente({ registrado_por_id: "otro-1" });
    const res = await PATCH(patch({ descripcion: "Sin motivo" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Escribe el motivo de la corrección.");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("still refuses somebody who is neither the author nor the Gestor, and refuses a body with only a motive", async () => {
    current = existente({ registrado_por_id: "otro-1" });
    authAs({ id: "coord-1", rol: "COORDINADOR" } as Usuario);
    expect((await PATCH(patch({ descripcion: "x", motivo: "porque sí" }), ctx)).status).toBe(403);

    current = existente();
    authAs(gerencia);
    expect((await PATCH(patch({ motivo: "sólo el motivo" }), ctx)).status).toBe(400);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("rejects every way of hiding the motive: blank, spaces, null and absent (S2/T6)", async () => {
    current = existente({ registrado_por_id: "otro-1" });
    for (const motivo of ["", "   ", null, undefined]) {
      const body = motivo === undefined ? { descripcion: "x" } : { descripcion: "x", motivo };
      expect((await PATCH(patch(body), ctx)).status).toBe(400);
    }
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("corrects an ANULADO expense with a motive, keeps it ANULADO, and still answers 404 for another project's (S2/T6, D2)", async () => {
    authAs(otraGerencia);
    current = existente({
      estado: "ANULADO",
      registrado_por_id: "otro-1",
      anulado_por_id: "ger-9",
      anulado_at: new Date("2026-10-20T12:00:00.000Z"),
      motivo_anulacion: "Duplicado",
    });
    const res = await PATCH(patch({ descripcion: "Corregida por el Gestor", motivo: "Estaba mal escrita" }), ctx);
    expect(res.status).toBe(200);
    // D2: the data is corrected, the annulment stands and the expense never counts again.
    const escrito = updatedData();
    expect(escrito).toMatchObject({ descripcion: "Corregida por el Gestor" });
    expect(escrito).not.toHaveProperty("estado");
    expect(escrito).not.toHaveProperty("anulado_at");
    vi.mocked(db.gasto.findFirst).mockResolvedValue(null as never);
    expect((await PATCH(patch({ descripcion: "x", motivo: "porque sí" }), ctx)).status).toBe(404);
  });

  it("refuses the registrant correcting their own ANULADO expense, and a stale updated_at answers 409 (S2/T6)", async () => {
    current = existente({ estado: "ANULADO", registrado_por_id: "ger-1", motivo_anulacion: "Duplicado" });
    authAs(coordinador);
    expect((await PATCH(patch({ descripcion: "x", motivo: "porque sí" }), ctx)).status).toBe(403);

    current = existente();
    authAs(gerencia);
    expect((await PATCH(patch({ descripcion: "x" }), ctx)).status).toBe(200);
    mocks.updateMany.mockResolvedValue({ count: 0 });
    const res = await PATCH(patch({ descripcion: "y", updated_at: "2026-10-16T12:00:00.000Z" }), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("El gasto cambió mientras lo corregías. Vuelve a abrirlo.");
  });

  it("recomputes the Total from the new Subtotal and IVA and audits both (S1, S2)", async () => {
    const res = await PATCH(patch({ subtotal: "1000000", iva: "190000" }), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(updatedData()).toMatchObject({
      subtotal_cop: new Prisma.Decimal("1000000"),
      iva_cop: new Prisma.Decimal("190000"),
      monto_cop: new Prisma.Decimal("1190000"),
    });
    expect(json.gasto).toMatchObject({ subtotal: "1000000.00", iva: "190000.00", valor: "1190000.00" });
    const rows = vi.mocked(logChanges).mock.calls[0][1];
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ campo: "subtotal", valor_anterior: "1500000.50", valor_nuevo: "1000000.00" }),
        expect.objectContaining({ campo: "iva", valor_anterior: "0.00", valor_nuevo: "190000.00" }),
        expect.objectContaining({ campo: "valor", valor_anterior: "1500000.50", valor_nuevo: "1190000.00" }),
      ]),
    );
  });

  it("keeps the stored IVA when only the Subtotal is sent, and the Subtotal when only the IVA is sent", async () => {
    current = existente({
      subtotal_cop: new Prisma.Decimal("1000000"),
      iva_cop: new Prisma.Decimal("190000"),
      monto_cop: new Prisma.Decimal("1190000"),
    });
    await PATCH(patch({ subtotal: "2000000" }), ctx);
    expect(updatedData()).toMatchObject({ iva_cop: new Prisma.Decimal("190000"), monto_cop: new Prisma.Decimal("2190000") });
    mocks.updateMany.mockClear();
    current = existente({
      subtotal_cop: new Prisma.Decimal("1000000"),
      iva_cop: new Prisma.Decimal("190000"),
      monto_cop: new Prisma.Decimal("1190000"),
    });
    await PATCH(patch({ iva: "0" }), ctx);
    expect(updatedData()).toMatchObject({ subtotal_cop: new Prisma.Decimal("1000000"), monto_cop: new Prisma.Decimal("1000000") });
  });

  it("audits a periodo change and marks the edited expense «periodo_modificado» (S5, S6)", async () => {
    const res = await PATCH(patch({ periodo: "2026-12" }), ctx);
    expect(res.status).toBe(200);
    expect(updatedData().periodo).toBe("2026-12");
    expect((await res.json()).gasto).toMatchObject({ periodo: "2026-12", periodo_modificado: true });
    expect(vi.mocked(logChanges).mock.calls[0][1]).toEqual([
      expect.objectContaining({ accion: "EDITAR", entidad: "gasto", campo: "periodo", valor_anterior: "2026-10", valor_nuevo: "2026-12" }),
    ]);
  });

  it("resets the periodo to the new document month when the date changes without a periodo (S5)", async () => {
    current = existente({ periodo: "2026-12" });
    const res = await PATCH(patch({ fecha_documento: "2026-11-20" }), ctx);
    expect(res.status).toBe(200);
    expect(updatedData().periodo).toBe("2026-11");
    expect((await res.json()).gasto.periodo_modificado).toBe(false);
  });

  it("asks to choose the periodo when the new date is outside the project months and none is sent (S5)", async () => {
    const res = await PATCH(patch({ fecha_documento: "2027-03-10" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("La fecha del documento está fuera de los meses del proyecto: elige el periodo.");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    const elegido = await PATCH(patch({ fecha_documento: "2027-03-10", periodo: "2027-01" }), ctx);
    expect(elegido.status).toBe(200);
    expect(updatedData().periodo).toBe("2027-01");
  });

  it("keeps the stored periodo when other fields change", async () => {
    current = existente({ periodo: "2026-12" });
    await PATCH(patch({ descripcion: "Otra" }), ctx);
    expect(updatedData().periodo).toBe("2026-12");
  });

  it("never audits the third-party number in clear (RNF-04)", async () => {
    await PATCH(patch({ tercero_numero_id: "800.555.111-2" }), ctx);
    const audit = JSON.stringify(vi.mocked(logChanges).mock.calls);
    expect(audit).not.toContain("800.555.111");
    expect(audit).not.toContain("900.123.456");
    expect(updatedData()).toMatchObject({ tercero_numero_id: "800.555.111-2", tercero_id_norm: "800555111" });
  });

  it("lets Gerencia correct an expense it did not register, but only with the motive written (S2)", async () => {
    authAs(otraGerencia);
    expect((await PATCH(patch({ descripcion: "x" }), ctx)).status).toBe(400);
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect((await PATCH(patch({ descripcion: "x", motivo: "Corrección de Gerencia" }), ctx)).status).toBe(200);
  });

  it("lets the project's Gestor, a member COORDINADOR, correct an expense they did not register, with a motivo (AJ-08 + D3)", async () => {
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", true));
    const sinMotivo = await PATCH(patch({ descripcion: "x" }), ctx);
    expect(sinMotivo.status).toBe(400);
    expect((await sinMotivo.json()).error).toBe("Escribe el motivo de la corrección.");
    expect((await PATCH(patch({ descripcion: "x", motivo: "Corregir la descripción" }), ctx)).status).toBe(200);
  });

  it("answers 403 to a COORDINADOR outside the team who did not register it", async () => {
    authAs(coordinador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("EN_EJECUCION", false));
    expect((await PATCH(patch({ descripcion: "x", motivo: "m" }), ctx)).status).toBe(403);
  });

  it("answers 409 for a VALIDADO expense and never updates", async () => {
    current = existente({ estado: "VALIDADO", validado_por_id: "ger-2", validado_at: new Date() });
    const res = await PATCH(patch({ descripcion: "x" }), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("Un gasto validado no se puede editar.");
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("returns a RECHAZADO expense to REGISTRADO and clears the rejection", async () => {
    current = existente({
      estado: "RECHAZADO",
      rechazado_por_id: "ger-2",
      rechazado_at: new Date(),
      motivo_rechazo: "Falta el soporte",
    });
    const res = await PATCH(patch({ descripcion: "Con soporte completo" }), ctx);
    expect(res.status).toBe(200);
    expect(updatedData()).toMatchObject({
      estado: "REGISTRADO",
      motivo_rechazo: null,
      rechazado_por_id: null,
      rechazado_at: null,
    });
    expect((await res.json()).gasto.estado).toBe("REGISTRADO");
    expect(vi.mocked(logChanges).mock.calls[0][1]).toEqual(
      expect.arrayContaining([expect.objectContaining({ campo: "estado", valor_anterior: "RECHAZADO", valor_nuevo: "REGISTRADO" })]),
    );
  });

  it("answers 409 when a racer moved the expense out of the editable estados", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await PATCH(patch({ descripcion: "x" }), ctx)).status).toBe(409);
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("re-resolves the line when the rubro changes and rejects a rubro without assigned amount", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce(null);
    expect((await PATCH(patch({ rubro_id: "rub-9" }), ctx)).status).toBe(400);
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce({
      id: "lin-9",
      monto_proyectado_cop: new Prisma.Decimal("5000000"),
      rubro: { id: "rub-9", codigo: "R09", nombre: "Equipos" },
    } as never);
    expect((await PATCH(patch({ rubro_id: "rub-9" }), ctx)).status).toBe(200);
    expect(updatedData().linea_id).toBe("lin-9");
  });

  // B6: moving an expense onto a rubro the project disabled names the reason.
  it("refuses a correction onto a rubro disabled for the project, with the reason", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce(null);
    vi.mocked(db.proyectoRubroDeshabilitado.findUnique).mockResolvedValueOnce({ rubro: { codigo: "R09", nombre: "Equipos" } } as never);
    const res = await PATCH(patch({ rubro_id: "rub-9" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R09 Equipos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
  });

  // S9 / T14.1: the expense keeps the exact line it already has when the correction does not change the
  // rubro (the form always re-sends it), even when that rubro is budgeted in more than one activity.
  it("keeps the expense on its own line when the correction re-sends the same rubro", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockImplementation((async ({ where }: { where: { id?: string } }) =>
      where.id === "lin-1"
        ? {
            id: "lin-1",
            monto_proyectado_cop: new Prisma.Decimal("24000000"),
            rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
          }
        : {
            id: "lin-otra",
            monto_proyectado_cop: new Prisma.Decimal("1000000"),
            rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
          }) as never);

    const res = await PATCH(patch({ rubro_id: "rub-1", descripcion: "Tiquetes corregidos" }), ctx);

    expect(res.status).toBe(200);
    expect(db.lineaPresupuestal.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "lin-1", proyecto_id: "pry-1", rubro_id: "rub-1" } }),
    );
    expect(updatedData().linea_id).toBe("lin-1");
  });

  it("validates the periodo, the subtotal, the IVA and an empty body", async () => {
    expect((await PATCH(patch({ periodo: "2027-05" }), ctx)).status).toBe(400);
    expect((await PATCH(patch({ subtotal: "0" }), ctx)).status).toBe(400);
    expect((await PATCH(patch({ iva: "-1" }), ctx)).status).toBe(400);
    expect((await PATCH(patch({ valor: "1" }), ctx)).status).toBe(400);
    expect((await PATCH(patch({ estado: "VALIDADO" }), ctx)).status).toBe(400);
    expect((await PATCH(patch({}), ctx)).status).toBe(400);
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("answers 404 for a missing expense and 409 outside EN_EJECUCION", async () => {
    vi.mocked(db.gasto.findFirst).mockResolvedValue(null as never);
    expect((await PATCH(patch({ descripcion: "x" }), ctx)).status).toBe(404);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto("SUSPENDIDO"));
    expect((await PATCH(patch({ descripcion: "x" }), ctx)).status).toBe(409);
  });
});

describe("PATCH expenses/:expenseId: the activity's expenses are closed (S11, T14.5)", () => {
  const CERRADA_AT = new Date("2026-11-16T15:00:00.000Z");
  const CERRADOS = "Esta actividad tiene los gastos cerrados: no admite gastos nuevos. Reábrela con un motivo para registrar más.";

  it("refuses a correction that moves the expense into a closed activity and writes nothing (S11)", async () => {
    vi.mocked(db.lineaPresupuestal.findMany)
      .mockResolvedValueOnce([
        {
          id: "lin-13",
          actividad_id: "act-13",
          monto_proyectado_cop: new Prisma.Decimal("5000000"),
          rubro: { id: "rub-2", codigo: "R13", nombre: "Alimentación" },
        },
      ] as never)
      .mockResolvedValueOnce([{ id: "lin-13", actividad: { gastos_cerrados_at: CERRADA_AT } }] as never);

    const res = await PATCH(patch({ repartos: [{ linea_id: "lin-13", valor: "1500000.50" }] }), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: CERRADOS, code: "INVALID_STATE" });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  // The rule is «no recibe gastos nuevos»: an expense that already sits in the activity is still correctable,
  // or closing would freeze every historical row.
  it("still corrects in place an expense that already belongs to a closed activity (S11)", async () => {
    const res = await PATCH(patch({ descripcion: "Tiquetes corregidos" }), ctx);

    expect(res.status).toBe(200);
    expect(mocks.updateMany).toHaveBeenCalledTimes(1);
    expect(db.lineaPresupuestal.findMany).not.toHaveBeenCalled();
  });
});

// S2: una corrección que solo cambia metadatos de una factura repartida no revalida los montos asignados; si
// cambia repartos, montos o rubro sobre una línea en $0 sigue rechazándose.
describe("PATCH expenses/:expenseId: metadata-only correction of a split invoice (S2)", () => {
  it("accepts a metadata-only correction even when a locked line is at $0", async () => {
    current = repartida();
    mocks.txLineas.mockResolvedValueOnce([
      { id: "lin-12", monto_proyectado_cop: new Prisma.Decimal("1000000.50"), rubro_id: "rub-1" },
      { id: "lin-13", monto_proyectado_cop: new Prisma.Decimal("0"), rubro_id: "rub-2" },
    ]);

    const res = await PATCH(patch({ descripcion: "Tiquetes corregidos" }), ctx);

    expect(res.status).toBe(200);
    expect(updatedData()).toMatchObject({ descripcion: "Tiquetes corregidos" });
    expect(mocks.repartoDelete).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });

  it("still refuses a reparto change on a line whose locked amount is $0", async () => {
    current = repartida();
    mocks.txLineas.mockResolvedValueOnce([
      { id: "lin-12", monto_proyectado_cop: new Prisma.Decimal("0"), rubro_id: "rub-1" },
      { id: "lin-13", monto_proyectado_cop: new Prisma.Decimal("10000000"), rubro_id: "rub-2" },
    ]);

    const res = await PATCH(
      patch({
        repartos: [
          { linea_id: "lin-12", valor: "500000.50" },
          { linea_id: "lin-13", valor: "1000000" },
        ],
      }),
      ctx,
    );

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Solo puedes registrar gastos en rubros con valor asignado.");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });
});

// 3.9a: la corrección decide sobre la línea y el rubro debajo del bloqueo del proyecto.
describe("PATCH expenses/:expenseId: the line is checked under the project row lock (3.9a)", () => {
  it("locks the project row FOR UPDATE before writing and checks the lines under it", async () => {
    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.lock).toHaveBeenCalledTimes(1);
    expect((mocks.lock.mock.calls[0]![0] as readonly string[]).join(" ")).toMatch(/FROM "proyectos"[\s\S]*FOR UPDATE/);
    expect(mocks.txDeshabilitados).toHaveBeenCalledTimes(1);
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(mocks.updateMany.mock.invocationCallOrder[0]!);
  });

  it("refuses the correction when the rubro was disabled after the pre-lock read", async () => {
    mocks.txDeshabilitados.mockResolvedValueOnce([
      { rubro_id: "rub-1", rubro: { codigo: "R12", nombre: "Transporte" } },
    ]);
    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R12 Transporte está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("answers 409 and writes nothing when a suspension won the race", async () => {
    mocks.lock.mockResolvedValueOnce([
      { estado: "SUSPENDIDO", valor_total: null, fecha_inicio: null, fecha_fin: null, beneficiarios_meta: null },
    ]);
    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("INVALID_STATE");
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
  });
});

// S3: la corrección también decide el rubro de la línea y el cierre de la actividad bajo el bloqueo.
describe("PATCH expenses/:expenseId: rubro and activity closure decided under the lock (S3)", () => {
  const CERRADA_AT = new Date("2026-11-16T15:00:00.000Z");
  const CERRADOS =
    "Esta actividad tiene los gastos cerrados: no admite gastos nuevos. Reábrela con un motivo para registrar más.";
  const lineaBloqueada = (id: string, data: Record<string, unknown> = {}) => ({
    id,
    monto_proyectado_cop: new Prisma.Decimal("10000000"),
    rubro_id: "rub-1",
    rubro: { id: "rub-1", codigo: "R12", nombre: "Transporte" },
    ...data,
  });

  it("refuses the correction when a line that enters has its activity closed under the lock (S3)", async () => {
    vi.mocked(db.lineaPresupuestal.findFirst).mockResolvedValueOnce({
      id: "lin-9",
      monto_proyectado_cop: new Prisma.Decimal("5000000"),
      rubro: { id: "rub-9", codigo: "R09", nombre: "Equipos" },
    } as never);
    mocks.txLineas.mockImplementation((async (args: {
      where?: { id?: { in?: string[] } };
      select?: { actividad?: { select?: Record<string, unknown> } };
    } = {}) => {
      if (args?.select?.actividad?.select?.["gastos_cerrados_at"]) {
        return [{ id: "lin-9", actividad: { gastos_cerrados_at: CERRADA_AT } }];
      }
      const ids = args?.where?.id?.in ?? [];
      return ids.map((id) =>
        id === "lin-9"
          ? lineaBloqueada("lin-9", {
              monto_proyectado_cop: new Prisma.Decimal("5000000"),
              rubro_id: "rub-9",
              rubro: { id: "rub-9", codigo: "R09", nombre: "Equipos" },
            })
          : lineaBloqueada(id),
      );
    }) as never);

    const res = await PATCH(patch({ rubro_id: "rub-9" }), ctx);

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: CERRADOS, code: "INVALID_STATE" });
    expect(mocks.updateMany).not.toHaveBeenCalled();
    expect(mocks.repartoCreate).not.toHaveBeenCalled();
    expect(logChanges).not.toHaveBeenCalled();
  });

  it("refuses the correction when the line moved to a disabled rubro under the lock (S3)", async () => {
    mocks.txLineas.mockResolvedValue([
      lineaBloqueada("lin-1", {
        monto_proyectado_cop: new Prisma.Decimal("24000000"),
        rubro_id: "rub-2",
        rubro: { id: "rub-2", codigo: "R10", nombre: "Viáticos" },
      }),
    ]);
    mocks.txDeshabilitados.mockResolvedValueOnce([
      { rubro_id: "rub-2", rubro: { codigo: "R10", nombre: "Viáticos" } },
    ]);

    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      "El rubro R10 Viáticos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
    );
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("audits the locked line's rubro when it changed under the lock (S3)", async () => {
    mocks.txLineas.mockResolvedValue([
      lineaBloqueada("lin-1", {
        monto_proyectado_cop: new Prisma.Decimal("24000000"),
        rubro_id: "rub-2",
        rubro: { id: "rub-2", codigo: "R10", nombre: "Viáticos" },
      }),
    ]);

    const res = await PATCH(patch({ descripcion: "Peajes del recorrido" }), ctx);

    expect(res.status).toBe(200);
    expect(vi.mocked(logChanges).mock.calls[0][1]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ campo: "rubro_id", valor_anterior: "rub-1", valor_nuevo: "rub-2" }),
      ]),
    );
  });
});
