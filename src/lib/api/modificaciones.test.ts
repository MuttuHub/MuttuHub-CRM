import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveF_V1 } from "@/lib/proyectos/__fixtures__/versiones";
import { RespuestaAbortada } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  loadLive: vi.fn(),
  parametros: { modificacion_bloquea_periodos_pasados: { valor: true, confirmado: false } },
}));

vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/api/versiones", () => ({ loadLiveProyecto: mocks.loadLive }));
vi.mock("@/lib/settings", () => ({ getSemaforoParametrosV2: vi.fn(async () => mocks.parametros) }));

import {
  MODIFICACION_SCHEMA,
  evaluarSolicitud,
  loadEjecutadoPorLinea,
  loadHistorialPlantilla,
  planDeSolicitud,
  rechazarModificacion,
  toSolicitudView,
  type SolicitudRow,
} from "./modificaciones";

const lineaDe = (codigo: string | null, actividad: string | null = null) => ({
  rubro: { codigo },
  actividad: actividad === null ? null : { codigo: actividad },
});
const gasto = (
  codigo: string | null,
  monto: string,
  actividad: string | null = null,
  repartos: { valor: string; linea: ReturnType<typeof lineaDe> }[] = [],
) => ({
  monto_cop: monto,
  linea: lineaDe(codigo, actividad),
  repartos,
});
const cliente = (gastos: unknown[], rubros: unknown[] = [], deshabilitados: unknown[] = []) =>
  ({
    gasto: { findMany: vi.fn(async () => gastos) },
    rubro: { findMany: vi.fn(async () => rubros) },
    // B6: the rubros disabled for the project, as `{ rubro: { codigo, nombre } }` rows.
    proyectoRubroDeshabilitado: { findMany: vi.fn(async () => deshabilitados) },
  }) as never;

beforeEach(() => {
  // The current month decides which cells are frozen: pin the clock.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-08T17:00:00.000Z"));
  mocks.loadLive.mockResolvedValue({ entrada: {}, live: liveF_V1() });
  mocks.parametros.modificacion_bloquea_periodos_pasados.valor = true;
});

afterEach(() => vi.useRealTimers());

describe("loadEjecutadoPorLinea", () => {
  it("sums the executed expenses per legacy line (its rubro code) and skips legacy rubros without a code", async () => {
    const total = await loadEjecutadoPorLinea(cliente([gasto("R12", "1000.50"), gasto("R12", "2000"), gasto("R01", "5"), gasto(null, "9")]), "pry-1");
    expect(Object.fromEntries(total)).toEqual({ R12: BigInt(300050), R01: BigInt(500) });
  });

  it("keys an activity line by ACT|RUBRO, so two lines of one rubro add up apart (T13 S5)", async () => {
    const total = await loadEjecutadoPorLinea(cliente([gasto("R12", "100", "1.1"), gasto("R12", "40", "1.2"), gasto("R12", "1", "1.1")]), "pry-1");
    expect(Object.fromEntries(total)).toEqual({ "1.1|R12": BigInt(10100), "1.2|R12": BigInt(4000) });
  });

  // T14 cross-lane debt: a split invoice is executed row by row, never whole on its header's line.
  it("puts each row of a split invoice on its own line and keeps a gasto without rows on its header (S9)", async () => {
    const repartida = gasto("R12", "1000000", "1.2", [
      { valor: "350000", linea: lineaDe("R12", "1.2") },
      { valor: "650000", linea: lineaDe("R12", "1.3") },
    ]);
    const total = await loadEjecutadoPorLinea(cliente([repartida, gasto("R12", "10", "1.2")]), "pry-1");
    expect(Object.fromEntries(total)).toEqual({ "1.2|R12": BigInt(35001000), "1.3|R12": BigInt(65000000) });
  });

  it("reads REGISTRADO and VALIDADO: a registered expense already counts as executed (AJ-08)", async () => {
    const findMany = vi.fn(async () => []);
    await loadEjecutadoPorLinea({ gasto: { findMany } } as never, "pry-1");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { proyecto_id: "pry-1", estado: { in: ["REGISTRADO", "VALIDADO"] } },
      }),
    );
  });
});

describe("evaluarSolicitud", () => {
  const traslado = [
    { elemento: "presupuesto" as const, clave: "R12", campo: "asignado", antes: "24000000", despues: "23000000" },
    { elemento: "presupuesto" as const, clave: "R13", campo: "asignado", antes: "12800000", despues: "13800000" },
    { elemento: "programacion" as const, clave: "R12|2027-01", campo: "valor", antes: "6000000", despues: "5000000" },
    { elemento: "programacion" as const, clave: "R13|2027-01", campo: "valor", antes: "3200000", despues: "4200000" },
  ];

  it("runs the rules with the executed E and the parameter of the settings", async () => {
    const { reglas } = await evaluarSolicitud(cliente([gasto("R12", "23500000")]), "pry-1", { tipo: "TRASLADO", detalle: traslado });
    expect(reglas.map((r) => r.codigo)).toEqual(["A_MENOR_QUE_EJECUTADO"]);
  });

  it("accepts a clean request", async () => {
    const { reglas } = await evaluarSolicitud(cliente([]), "pry-1", { tipo: "TRASLADO", detalle: traslado });
    expect(reglas).toEqual([]);
  });

  it("refuses a rubro that is not in the catalog (or is suspended) before the rules run", async () => {
    const detalle = [
      { elemento: "presupuesto" as const, clave: "R99", campo: "asignado", antes: "0", despues: "100" },
      { elemento: "programacion" as const, clave: "R99|2026-10", campo: "valor", antes: "0", despues: "100" },
    ];
    const { reglas } = await evaluarSolicitud(cliente([], []), "pry-1", { tipo: "ADICION", detalle });
    expect(reglas).toEqual([
      { codigo: "ELEMENTO_INEXISTENTE", clave: "R99", mensaje: "El rubro «R99» no existe o está suspendido." },
    ]);
  });

  it("reads an existing activity line by its line key, without looking it up in the catalog (T13 S5)", async () => {
    const live = liveF_V1();
    mocks.loadLive.mockResolvedValue({
      entrada: {},
      live: {
        ...live,
        presupuesto: live.presupuesto.map((r) => ({ ...r, codigo_linea: r.rubro_codigo === "R12" ? "1.2|R12" : r.rubro_codigo })),
        programacion: live.programacion.map((c) => ({ ...c, codigo_linea: c.rubro_codigo === "R12" ? "1.2|R12" : c.rubro_codigo })),
      },
    });
    const porLinea = traslado.map((i) => ({ ...i, clave: i.clave.replace(/^R12/, "1.2|R12") }));
    const rubro = vi.fn(async () => []);
    const { reglas } = await evaluarSolicitud(
      { gasto: { findMany: vi.fn(async () => []) }, rubro: { findMany: rubro }, proyectoRubroDeshabilitado: { findMany: vi.fn(async () => []) } } as never,
      "pry-1",
      { tipo: "TRASLADO", detalle: porLinea },
    );
    expect(reglas).toEqual([]);
    expect(rubro).not.toHaveBeenCalled();
  });

  // B6: a modification cannot put money on a rubro the project disabled.
  it("refuses to add money to a rubro disabled for the project, naming it", async () => {
    const detalle = [
      { elemento: "presupuesto" as const, clave: "R20", campo: "asignado", antes: "0", despues: "100" },
      { elemento: "programacion" as const, clave: "R20|2026-12", campo: "valor", antes: "0", despues: "100" },
    ];
    const c = cliente([], [{ codigo: "R20", nombre: "Imprevistos" }], [{ rubro: { codigo: "R20", nombre: "Imprevistos" } }]);
    const { reglas } = await evaluarSolicitud(c, "pry-1", { tipo: "ADICION", detalle });
    expect(reglas).toEqual([
      {
        codigo: "ELEMENTO_NO_PERMITIDO",
        clave: "R20",
        mensaje:
          "El rubro R20 Imprevistos está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.",
      },
    ]);
    expect((c as { proyectoRubroDeshabilitado: { findMany: ReturnType<typeof vi.fn> } }).proyectoRubroDeshabilitado.findMany).toHaveBeenCalledWith({
      where: { proyecto_id: "pry-1", rubro: { codigo: { in: ["R20"] } } },
      select: { rubro: { select: { codigo: true, nombre: true } } },
    });
  });

  // T4 (S2, S5): a programming cell above $0 on a disabled rubro is refused with the shared message; a $0 cell
  // (a delete) is not money and is still accepted.
  describe("programming cells on a rubro disabled for the project", () => {
    const celdaR13 = (periodo: string) => liveF_V1().programacion.find((c) => c.rubro_codigo === "R13" && c.periodo === periodo)!.valor;
    const nombreR13 = liveF_V1().presupuesto.find((r) => r.rubro_codigo === "R13")!.rubro_nombre;
    const r13Deshabilitado = [{ rubro: { codigo: "R13", nombre: nombreR13 } }];
    const findManyDe = (c: unknown) =>
      (c as { proyectoRubroDeshabilitado: { findMany: ReturnType<typeof vi.fn> } }).proyectoRubroDeshabilitado.findMany;

    it("refuses a programming item above $0 with the shared message, without a budget item", async () => {
      const detalle = [
        { elemento: "programacion" as const, clave: "R13|2026-12", campo: "valor", antes: celdaR13("2026-12"), despues: "0" },
        { elemento: "programacion" as const, clave: "R13|2027-01", campo: "valor", antes: celdaR13("2027-01"), despues: String(Number(celdaR13("2027-01")) + Number(celdaR13("2026-12"))) },
      ];
      const c = cliente([], [], r13Deshabilitado);
      const { reglas } = await evaluarSolicitud(c, "pry-1", { tipo: "REPROGRAMACION", detalle });
      expect(reglas).toEqual([
        {
          codigo: "ELEMENTO_NO_PERMITIDO",
          clave: "R13",
          mensaje:
            `El rubro R13 ${nombreR13} está deshabilitado para este proyecto. Habilítalo en el presupuesto antes de asignarle dinero o registrarle gastos.`,
        },
      ]);
      expect(findManyDe(c)).toHaveBeenCalledWith({
        where: { proyecto_id: "pry-1", rubro: { codigo: { in: ["R13"] } } },
        select: { rubro: { select: { codigo: true, nombre: true } } },
      });
    });

    it("accepts a $0 programming item on it: only the cells left with money are checked", async () => {
      const detalle = [
        { elemento: "programacion" as const, clave: "R13|2027-01", campo: "valor", antes: celdaR13("2027-01"), despues: "0" },
      ];
      const c = cliente([], [], r13Deshabilitado);
      const { reglas } = await evaluarSolicitud(c, "pry-1", { tipo: "REPROGRAMACION", detalle });
      expect(reglas.filter((r) => r.codigo === "ELEMENTO_NO_PERMITIDO")).toEqual([]);
      expect(findManyDe(c)).not.toHaveBeenCalled();
    });
  });

  it("brings a catalog rubro into the budget with its name", async () => {
    const detalle = [
      { elemento: "presupuesto" as const, clave: "R20", campo: "asignado", antes: "0", despues: "100" },
      { elemento: "programacion" as const, clave: "R20|2026-12", campo: "valor", antes: "0", despues: "100" },
    ];
    const { reglas, catalogo } = await evaluarSolicitud(cliente([], [{ codigo: "R20", nombre: "Imprevistos" }]), "pry-1", { tipo: "ADICION", detalle });
    expect(reglas).toEqual([]);
    expect(catalogo.get("R20")).toBe("Imprevistos");
  });
});

// T6 (S3, S5): the rejection decides the frozen state with the estado read under the project lock.
describe("rechazarModificacion", () => {
  const input = { proyectoId: "pry-1", solicitudId: "sol-1", usuarioId: "ger-1", comentario: "No hay presupuesto" };
  const txCon = (estado: string) => ({
    $queryRaw: vi.fn(async () => [{ estado, valor_total: "100.00" }]),
    solicitudModificacion: {
      findFirst: vi.fn(async () => ({ id: "sol-1" })),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    auditoriaCambio: { createMany: vi.fn(async () => ({ count: 1 })) },
  });

  it.each(["SUSPENDIDO", "CERRADO", "CANCELADO"])(
    "refuses with the decision gate's 409 when the project is %s under the lock, writing nothing",
    async (estado) => {
      const tx = txCon(estado);
      const error = await rechazarModificacion(tx as never, input).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(RespuestaAbortada);
      const res = (error as RespuestaAbortada).response;
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: "INVALID_STATE",
        error: "No se pueden aprobar o rechazar modificaciones de un proyecto suspendido, cerrado o cancelado.",
      });
      const sql = (tx.$queryRaw.mock.calls[0] as unknown[])[0] as readonly string[];
      expect(sql.join(" ")).toMatch(/FROM "proyectos"[\s\S]*FOR UPDATE/);
      expect(tx.solicitudModificacion.updateMany).not.toHaveBeenCalled();
      expect(tx.auditoriaCambio.createMany).not.toHaveBeenCalled();
    },
  );

  it("rejects a request of a live project as before, after taking the lock", async () => {
    const tx = txCon("EN_EJECUCION");
    await rechazarModificacion(tx as never, input);
    expect(tx.solicitudModificacion.updateMany).toHaveBeenCalledWith({
      where: { id: "sol-1", estado: "PENDIENTE" },
      data: expect.objectContaining({ estado: "RECHAZADA", decidido_por_id: "ger-1", comentario_decision: "No hay presupuesto" }),
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(tx.solicitudModificacion.updateMany.mock.invocationCallOrder[0]!);
    expect(tx.auditoriaCambio.createMany).toHaveBeenCalledTimes(1);
  });
});

// 3.14 T2: a PLANTILLA request is only assembled by the template upload; the manual form still cannot send one.
describe("MODIFICACION_SCHEMA", () => {
  it("rejects the PLANTILLA type with the manual-form message", () => {
    const resultado = MODIFICACION_SCHEMA.safeParse({
      tipo: "PLANTILLA",
      motivo: "Subo la plantilla",
      detalle: [{ elemento: "proyecto", clave: "proyecto", campo: "fecha_fin", antes: "2027-01-29", despues: "2027-02-26" }],
    });
    expect(resultado.success).toBe(false);
    expect(resultado.error?.issues[0]?.message).toBe("El tipo de modificación no es válido.");
  });
});

// 3.14 T3: what the approval of a PLANTILLA request reads besides the live project.
describe("loadHistorialPlantilla", () => {
  it("keys the recorded history by business code and reads E like the manual path", async () => {
    const lista = (filas: unknown[]) => ({ findMany: vi.fn(async () => filas) });
    const client = {
      gasto: lista([gasto("R01", "250", "1.1")]),
      actividad: lista([{ codigo: "1.1" }, { codigo: "2.1" }]),
      lineaPresupuestal: lista([lineaDe("R01", "1.1"), lineaDe("R09"), lineaDe(null, "1.1")]),
      entregable: lista([{ codigo: "1.1-E1" }]),
      indicador: lista([{ codigo: "IND-01" }]),
    };
    const historial = await loadHistorialPlantilla(client as never, "pry-1");
    expect(historial).toEqual({
      ejecutado: new Map([["1.1|R01", BigInt(25000)]]),
      actividades: ["1.1", "2.1"],
      lineas: ["1.1|R01", "R09"],
      entregables: ["1.1-E1"],
      indicadores: ["IND-01"],
    });
    // Voided records count too: no filter on their estado, only live structure rows.
    expect(client.actividad.findMany).toHaveBeenCalledWith({
      where: {
        proyecto_id: "pry-1",
        deleted_at: null,
        OR: [
          { gastos_cerrados_at: { not: null } },
          { reportes: { some: {} } },
          { beneficiarios: { some: {} } },
          { lineas: { some: { OR: [{ gastos: { some: {} } }, { repartos: { some: {} } }] } } },
        ],
      },
      select: { codigo: true },
    });
    expect(client.lineaPresupuestal.findMany).toHaveBeenCalledWith({
      where: { proyecto_id: "pry-1", OR: [{ gastos: { some: {} } }, { repartos: { some: {} } }] },
      select: { rubro: { select: { codigo: true } }, actividad: { select: { codigo: true } } },
    });
    expect(client.entregable.findMany).toHaveBeenCalledWith({
      where: { proyecto_id: "pry-1", deleted_at: null, avances: { some: {} } },
      select: { codigo: true },
    });
    expect(client.indicador.findMany).toHaveBeenCalledWith({
      where: { proyecto_id: "pry-1", deleted_at: null, mediciones: { some: {} } },
      select: { codigo: true },
    });
  });
});

describe("planDeSolicitud", () => {
  it("reads the stored detalle of a PLANTILLA request back as its plan", () => {
    const plan = [
      { elemento: "municipio", clave: "Chinchiná (Caldas)", accion: "crear", antes: null, despues: { nombre: "Chinchiná", departamento: "Caldas" } },
      { elemento: "proyecto", clave: "proyecto", accion: "actualizar", antes: { valor_total: "600" }, despues: { valor_total: "700" } },
    ];
    expect(planDeSolicitud(plan)).toEqual(plan);
  });

  it("fails loudly on a detalle that is not a plan (a manual item, an unknown element)", () => {
    expect(() => planDeSolicitud([{ elemento: "presupuesto", clave: "R01", campo: "asignado", antes: "1", despues: "2" }])).toThrow(
      "La solicitud de plantilla no trae un plan legible.",
    );
    expect(() => planDeSolicitud([{ elemento: "gasto", clave: "x", accion: "crear", antes: null, despues: {} }])).toThrow(
      "La solicitud de plantilla no trae un plan legible.",
    );
  });
});

// 3.14 T4: the view a PLANTILLA request answers with carries its plan, typed as such; a manual one keeps its items.
describe("toSolicitudView", () => {
  const fila = (tipo: SolicitudRow["tipo"], detalle: unknown): SolicitudRow =>
    ({
      id: "s1",
      tipo,
      motivo: "Motivo",
      detalle,
      version_base_numero: 2,
      estado: "PENDIENTE",
      solicitado_por_id: "u1",
      solicitado_at: new Date("2026-10-12T15:00:00.000Z"),
      decidido_por_id: null,
      decidido_at: null,
      comentario_decision: null,
      version: null,
    }) as SolicitudRow;
  const nombres = new Map([["u1", "Ana"]]);

  it("types the detalle of a PLANTILLA request as its plan", () => {
    const plan = [
      { elemento: "indicador", clave: "IND-09", accion: "quitar", antes: { codigo: "IND-09", nombre: "Ferias" }, despues: null },
    ];
    const vista = toSolicitudView(fila("PLANTILLA", plan), nombres);
    if (vista.tipo !== "PLANTILLA") throw new Error("expected a PLANTILLA view");
    expect(vista.detalle.map((cambio) => `${cambio.accion} ${cambio.elemento} ${cambio.clave}`)).toEqual(["quitar indicador IND-09"]);
    expect(vista.solicitado_por).toEqual({ id: "u1", nombre: "Ana" });
  });

  it("keeps the manual items of any other type", () => {
    const items = [{ elemento: "presupuesto", clave: "R12", campo: "asignado", antes: "1", despues: "2" }];
    const vista = toSolicitudView(fila("TRASLADO", items), nombres);
    if (vista.tipo === "PLANTILLA") throw new Error("expected a manual view");
    expect(vista.detalle.map((item) => `${item.clave} ${item.campo} ${item.antes}→${item.despues}`)).toEqual(["R12 asignado 1→2"]);
  });
});
