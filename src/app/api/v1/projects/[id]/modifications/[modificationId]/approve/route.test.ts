// POST /api/v1/projects/:id/modifications/:modificationId/approve (S8 U4, E-26).
//
// Mocked db and writer: pins the order (404 -> 403 -> 404 -> 409), ADM/GER only and how the writer's
// aborts become responses. The atomic writer is proven live in prisma/modificaciones.invariant.test.ts.
//
// 3.14 T3: the PLANTILLA block runs the REAL writer (`aplicarModificacion`) over a mocked transaction, with the
// live loader and the executor mocked (the executor has its own suite, `plantilla-aplicar.test.ts`).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";
import { aplicarPlan, planDeCambios } from "@/lib/proyectos/plantilla-cambios";
import { operacionesDePlan } from "@/lib/proyectos/plantilla-plan";
import { buildSnapshot, type EstructuraV2, type LiveProyecto } from "@/lib/proyectos/versiones";

const mocks = vi.hoisted(() => ({
  proyectoFindFirst: vi.fn(),
  solicitudFindFirst: vi.fn(),
  solicitudFindFirstOrThrow: vi.fn(),
  usuarioFindMany: vi.fn(),
  aplicar: vi.fn(),
  tx: { marker: "tx" } as unknown,
  loadLive: vi.fn(),
  ejecutar: vi.fn(),
  parametros: { modificacion_bloquea_periodos_pasados: { valor: true, confirmado: false } },
}));

vi.mock("@/lib/supabase/server", () => ({ requireApiUser: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    proyecto: { findFirst: mocks.proyectoFindFirst },
    solicitudModificacion: { findFirst: mocks.solicitudFindFirst, findFirstOrThrow: mocks.solicitudFindFirstOrThrow },
    usuario: { findMany: mocks.usuarioFindMany },
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mocks.tx)),
  },
}));
vi.mock("@/lib/api/versiones", () => ({ loadLiveProyecto: mocks.loadLive }));
vi.mock("@/lib/settings", () => ({ getSemaforoParametrosV2: vi.fn(async () => mocks.parametros) }));
vi.mock("@/lib/api/plantilla-aplicar", () => ({ aplicarOperacionesPlantilla: mocks.ejecutar }));
const real = vi.hoisted(() => ({ aplicar: null as null | typeof import("@/lib/api/modificaciones").aplicarModificacion }));
vi.mock("@/lib/api/modificaciones", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/modificaciones")>();
  real.aplicar = actual.aplicarModificacion;
  return { ...actual, aplicarModificacion: mocks.aplicar };
});

import { requireApiUser } from "@/lib/supabase/server";
import { apiError, RespuestaAbortada } from "@/lib/api/errors";
import { POST } from "./route";

const gerencia = { id: "ger-1", rol: "GERENCIA" } as Usuario;
const coordinador = { id: "coord-1", rol: "COORDINADOR" } as Usuario;

const ctx = { params: Promise.resolve({ id: "pry-1", modificationId: "sol-1" }) };
const request = () => new Request("http://localhost/api/v1/projects/pry-1/modifications/sol-1/approve", { method: "POST" });

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({ ok: true, usuario, supabaseUser: {} as never });
}

beforeEach(() => {
  mocks.tx = { marker: "tx" };
  authAs(gerencia);
  mocks.proyectoFindFirst.mockResolvedValue({ id: "pry-1" });
  mocks.solicitudFindFirst.mockResolvedValue({ id: "sol-1", estado: "PENDIENTE" });
  mocks.solicitudFindFirstOrThrow.mockResolvedValue({
    id: "sol-1",
    tipo: "TRASLADO",
    motivo: "Mover",
    detalle: [],
    version_base_numero: 0,
    estado: "APROBADA",
    solicitado_por_id: "coord-1",
    solicitado_at: new Date("2026-10-08T12:00:00.000Z"),
    decidido_por_id: "ger-1",
    decidido_at: new Date("2026-10-08T13:00:00.000Z"),
    comentario_decision: null,
    version: { numero: 1 },
  });
  mocks.usuarioFindMany.mockResolvedValue([
    { id: "coord-1", nombre: "Carla" },
    { id: "ger-1", nombre: "Gina" },
  ]);
  mocks.aplicar.mockResolvedValue({ version: { id: "ver-1", numero: 1, aprobado_at: "2026-10-08T13:00:00.000Z" } });
});
afterEach(() => vi.clearAllMocks());

describe("POST /api/v1/projects/:id/modifications/:modificationId/approve", () => {
  it.each(["SUSPENDIDO", "CERRADO", "CANCELADO"])("answers 409 when the project is %s (frozen, B7)", async (estado) => {
    mocks.proyectoFindFirst.mockResolvedValue({ id: "pry-1", estado });
    const res = await POST(request(), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe(
      "No se pueden aprobar o rechazar modificaciones de un proyecto suspendido, cerrado o cancelado.",
    );
    expect(mocks.aplicar).not.toHaveBeenCalled();
  });

  it("answers 404 for a missing project before anything else", async () => {
    mocks.proyectoFindFirst.mockResolvedValue(null);
    authAs(coordinador);
    expect((await POST(request(), ctx)).status).toBe(404);
  });

  it("answers 403 for a COORDINADOR: only ADM/GER approve (A-01)", async () => {
    authAs(coordinador);
    expect((await POST(request(), ctx)).status).toBe(403);
    expect(mocks.aplicar).not.toHaveBeenCalled();
  });

  it("answers 404 for a request that is not of this project", async () => {
    mocks.solicitudFindFirst.mockResolvedValue(null);
    const res = await POST(request(), ctx);
    expect(res.status).toBe(404);
    expect(mocks.solicitudFindFirst.mock.calls[0]![0].where).toEqual({ id: "sol-1", proyecto_id: "pry-1" });
  });

  it("answers 409 for a request already decided", async () => {
    mocks.solicitudFindFirst.mockResolvedValue({ id: "sol-1", estado: "APROBADA" });
    const res = await POST(request(), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("La solicitud ya fue decidida.");
    expect(mocks.aplicar).not.toHaveBeenCalled();
  });

  it("returns the writer's 400 with every broken rule and its 409s", async () => {
    mocks.aplicar.mockRejectedValue(
      new RespuestaAbortada(
        apiError("El valor asignado de «R12» no puede quedar por debajo de lo ya ejecutado ($ 23.500.000).", 400, "VALIDATION_ERROR", {
          reglas: [{ codigo: "A_MENOR_QUE_EJECUTADO", clave: "R12", mensaje: "x" }],
        }),
      ),
    );
    const res = await POST(request(), ctx);
    expect(res.status).toBe(400);
    expect((await res.json()).reglas[0].codigo).toBe("A_MENOR_QUE_EJECUTADO");

    mocks.aplicar.mockRejectedValue(
      new RespuestaAbortada(apiError("La solicitud se basa en una versión anterior; vuelve a crearla.", 409, "INVALID_STATE")),
    );
    expect((await POST(request(), ctx)).status).toBe(409);
  });

  it("approves in one transaction and answers 200 with the new version and the request", async () => {
    const res = await POST(request(), ctx);
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.version).toEqual({ id: "ver-1", numero: 1, aprobado_at: "2026-10-08T13:00:00.000Z" });
    expect(json.solicitud).toMatchObject({ id: "sol-1", estado: "APROBADA", version_numero: 1, decidido_por: { id: "ger-1", nombre: "Gina" } });
    expect(mocks.aplicar).toHaveBeenCalledWith({ marker: "tx" }, { proyectoId: "pry-1", solicitudId: "sol-1", usuarioId: "ger-1" });
  });

  it("does not swallow an unexpected failure: 500 envelope", async () => {
    mocks.aplicar.mockRejectedValue(new Error("boom"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await POST(request(), ctx)).status).toBe(500);
    spy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// 3.14 T3: approving a PLANTILLA request (S1, S2, S3, S4, S5)
// ---------------------------------------------------------------------------

type Vivo = LiveProyecto & EstructuraV2;

/** A project in execution, 2027-01-04..2027-03-26: OE1 funds 1.1; OE2 has activity 2.1 and indicator IND-02. */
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
  programacion: [{ rubro_codigo: "R01", codigo_linea: "1.1|R01", periodo: "2027-03", valor: "600" }],
  lineas: [{ codigo: "LE01", principal: true }],
  municipios: [{ nombre: "Manizales", departamento: "Caldas" }],
});

/** The template: OE2 with everything under it removed, a deliverable renamed, Chinchiná added. */
const plantilla = (): Vivo => {
  const p = vivo();
  p.objetivos = p.objetivos.filter((o) => o.codigo !== "OE2");
  p.actividades = p.actividades.filter((a) => a.codigo !== "2.1");
  p.indicadores = [];
  p.entregables = [{ ...p.entregables[0]!, descripcion: "Informe final" }];
  p.municipios = [...p.municipios, { nombre: "Chinchiná", departamento: "Caldas" }];
  return p;
};

const PLAN = planDeCambios(buildSnapshot(vivo()), buildSnapshot(plantilla()));

const solicitudPlantilla = (cambios: Partial<Record<string, unknown>> = {}) => ({
  id: "sol-1",
  proyecto_id: "pry-1",
  tipo: "PLANTILLA",
  motivo: "Plantilla «p.xlsx»",
  detalle: PLAN,
  version_base_numero: 0,
  estado: "PENDIENTE",
  solicitado_por_id: "coord-1",
  ...cambios,
});

/** The transaction the real writer runs in: locks, request, versions, the history readers and the audit. */
function txPlantilla(opts: { solicitud?: ReturnType<typeof solicitudPlantilla>; vigente?: number; actividadesConHistoria?: string[] } = {}) {
  const vacio = vi.fn(async () => []);
  return {
    $queryRaw: vi.fn(async () => [{ estado: "EN_EJECUCION" }]),
    solicitudModificacion: {
      findFirst: vi.fn(async () => opts.solicitud ?? solicitudPlantilla()),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    versionProyecto: {
      aggregate: vi.fn(async () => ({ _max: { numero: opts.vigente ?? 0 } })),
      create: vi.fn(async (args: { data: { numero: number } }) => ({
        id: "ver-1",
        numero: args.data.numero,
        aprobado_at: new Date("2027-02-10T15:00:00.000Z"),
      })),
    },
    gasto: { findMany: vacio },
    actividad: { findMany: vi.fn(async () => (opts.actividadesConHistoria ?? []).map((codigo) => ({ codigo }))) },
    lineaPresupuestal: { findMany: vacio },
    entregable: { findMany: vacio },
    indicador: { findMany: vacio },
    proyectoRubroDeshabilitado: { findMany: vacio },
    auditoriaCambio: { createMany: vi.fn(async () => ({ count: 0 })) },
  };
}

describe("POST approve — PLANTILLA requests (3.14 T3)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-02-10T15:00:00.000Z"));
    mocks.aplicar.mockImplementation((tx, input) => real.aplicar!(tx, input));
    mocks.loadLive.mockReset();
    mocks.loadLive
      .mockResolvedValueOnce({ entrada: {}, live: vivo() })
      .mockResolvedValueOnce({ entrada: {}, live: plantilla() });
    mocks.ejecutar.mockReset();
    mocks.ejecutar.mockResolvedValue({
      conteo: { municipio: { crear: 1, actualizar: 0, quitar: 0 } },
      ids: {
        objetivo: new Map([["OE2", "o2"]]),
        actividad: new Map([["2.1", "a21"]]),
        entregable: new Map([["1.1-E1", "e11"]]),
        indicador: new Map([["IND-02", "i2"]]),
        linea: new Map(),
        lineaEstrategica: new Map(),
        municipio: new Map([["Chinchiná (Caldas)", "mun-chinchina"]]),
      },
    });
  });
  afterEach(() => vi.useRealTimers());

  it("applies the plan, creates version vigente + 1 with the v2 snapshot and audits every changed field", async () => {
    const tx = txPlantilla();
    mocks.tx = tx;
    const res = await POST(request(), ctx);
    expect(res.status).toBe(200);
    expect((await res.json()).version).toEqual({ id: "ver-1", numero: 1, aprobado_at: "2027-02-10T15:00:00.000Z" });

    // The plan reaches the executor as `operacionesDePlan` ordered it, in the same transaction.
    expect(mocks.ejecutar).toHaveBeenCalledWith(tx, "pry-1", operacionesDePlan(PLAN));
    const esperado = aplicarPlan(buildSnapshot(vivo()), PLAN);
    expect(tx.versionProyecto.create).toHaveBeenCalledWith({
      data: {
        proyecto_id: "pry-1",
        numero: 1,
        tipo: "MODIFICACION",
        solicitud_id: "sol-1",
        aprobado_por_id: "ger-1",
        snapshot: esperado,
      },
    });
    expect(esperado).toMatchObject({ schema: 2, municipios: [{ nombre: "Chinchiná" }, { nombre: "Manizales" }] });
    // S5: only this request is decided.
    expect(tx.solicitudModificacion.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.solicitudModificacion.updateMany).toHaveBeenCalledWith({
      where: { id: "sol-1", estado: "PENDIENTE" },
      data: { estado: "APROBADA", decidido_por_id: "ger-1", decidido_at: expect.any(Date) },
    });

    const filas = (tx.auditoriaCambio.createMany.mock.calls[0] as unknown as [{ data: Record<string, unknown>[] }])[0].data;
    const fila = (entidad: string, campo: string, entidad_id: string, valor_anterior: string | null, valor_nuevo: string | null) =>
      expect.objectContaining({ accion: "EDITAR", entidad, campo, entidad_id, valor_anterior, valor_nuevo, usuario_id: "ger-1", proyecto_id: "pry-1" });
    expect(filas).toEqual([
      expect.objectContaining({ accion: "APROBAR", entidad: "solicitud", entidad_id: "sol-1", campo: "estado" }),
      expect.objectContaining({ accion: "APROBAR", entidad: "version", entidad_id: "ver-1", valor_nuevo: { numero: 1, tipo: "MODIFICACION" } }),
      fila("objetivo", "existencia", "o2", "presente", null),
      fila("actividad", "existencia", "a21", "presente", null),
      fila("entregable", "descripcion", "e11", "Informe", "Informe final"),
      fila("indicador", "existencia", "i2", "presente", null),
      fila("municipio", "existencia", "mun-chinchina", null, "presente"),
      // The executor's counts, as written.
      expect.objectContaining({
        accion: "APROBAR",
        entidad: "proyecto",
        entidad_id: "pry-1",
        campo: "actualizacion_plantilla",
        valor_nuevo: { municipio: { crear: 1, actualizar: 0, quitar: 0 } },
      }),
    ]);
  });

  it("refuses (400, no write) a plan that removes an activity with recorded history", async () => {
    const tx = txPlantilla({ actividadesConHistoria: ["2.1"] });
    mocks.tx = tx;
    const res = await POST(request(), ctx);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("No se puede quitar la actividad «2.1»: ya tiene avance o gastos registrados.");
    expect(json.reglas).toEqual([
      { codigo: "QUITAR_CON_HISTORIAL", clave: "2.1", mensaje: "No se puede quitar la actividad «2.1»: ya tiene avance o gastos registrados." },
    ]);
    expect(mocks.ejecutar).not.toHaveBeenCalled();
    expect(tx.versionProyecto.create).not.toHaveBeenCalled();
    expect(tx.solicitudModificacion.updateMany).not.toHaveBeenCalled();
  });

  it("refuses (403) the approver who requested it: nobody approves their own template (S3)", async () => {
    const tx = txPlantilla({ solicitud: solicitudPlantilla({ solicitado_por_id: "ger-1" }) });
    mocks.tx = tx;
    const res = await POST(request(), ctx);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(
      "No puedes aprobar una solicitud de plantilla que tú mismo pediste: debe aprobarla otro administrador o gerente.",
    );
    expect(mocks.ejecutar).not.toHaveBeenCalled();
    expect(tx.versionProyecto.create).not.toHaveBeenCalled();
  });

  it("refuses (409) a request whose base version is no longer the vigente, writing nothing (S5)", async () => {
    const tx = txPlantilla({ vigente: 1 });
    mocks.tx = tx;
    const res = await POST(request(), ctx);
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("La solicitud se basa en una versión anterior; vuelve a crearla.");
    expect(mocks.ejecutar).not.toHaveBeenCalled();
    expect(tx.solicitudModificacion.updateMany).not.toHaveBeenCalled();
  });

  it("aborts when what was written does not reread as the expected snapshot", async () => {
    const tx = txPlantilla();
    mocks.tx = tx;
    mocks.loadLive.mockReset();
    mocks.loadLive.mockResolvedValueOnce({ entrada: {}, live: vivo() }).mockResolvedValueOnce({ entrada: {}, live: vivo() });
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await POST(request(), ctx)).status).toBe(500);
    spy.mockRestore();
    expect(tx.versionProyecto.create).not.toHaveBeenCalled();
  });

  it("keeps a manual type approvable by whoever requested it (the guard is PLANTILLA-only)", async () => {
    const tx = txPlantilla({ solicitud: solicitudPlantilla({ tipo: "TRASLADO", solicitado_por_id: "ger-1", detalle: [] }) });
    mocks.tx = tx;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await POST(request(), ctx);
    spy.mockRestore();
    // It reaches the manual rules (an empty request is refused there), not the S3 guard.
    expect(res.status).toBe(400);
    expect((await res.json()).reglas.map((r: { codigo: string }) => r.codigo)).toEqual(["DETALLE_VACIO"]);
  });
});
