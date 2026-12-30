import { afterEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";

vi.mock("@/lib/supabase/server", () => ({
  requireApiUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    oportunidad: {
      findMany: vi.fn(),
    },
    // S11 regression: present only so a future read of projects is caught, never expected to be called.
    proyecto: {
      findMany: vi.fn(),
      aggregate: vi.fn(),
    },
  },
}));

import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { GET } from "./route";

const colaborador = {
  id: "colab-1",
  rol: "COLABORADOR",
  gestiona_oportunidades: true,
} as Usuario;

const colaboradorSinFlag = {
  id: "colab-2",
  rol: "COLABORADOR",
  gestiona_oportunidades: false,
} as Usuario;

const coordinador = {
  id: "coord-1",
  rol: "COORDINADOR",
} as Usuario;

function mockAuth(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({
    ok: true,
    usuario,
    supabaseUser: {} as never,
  });
}

function get(qs = ""): Request {
  return new Request(`http://localhost/api/v1/dashboard/pipeline${qs}`);
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/dashboard/pipeline", () => {
  it("returns 401 when unauthenticated", async () => {
    vi.mocked(requireApiUser).mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ error: "x", code: "UNAUTHORIZED" }), {
        status: 401,
      }),
    });

    const res = await GET(get());

    expect(res.status).toBe(401);
  });

  it("returns 400 for a malformed 'desde' filter", async () => {
    mockAuth(coordinador);

    const res = await GET(get("?desde=not-a-date"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.oportunidad.findMany).not.toHaveBeenCalled();
  });

  // PR 3: read scope is now global. The pipeline face is "all" for every
  // role; the explicit `responsable_id` filter is honored as-is for both
  // COLABORADOR and full-access roles (no more silent rewrite to self).
  it("returns scope 'all' and honors the responsable_id filter for COLABORADOR (no rewrite to self)", async () => {
    mockAuth(colaborador);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([]);

    const res = await GET(get("?responsable_id=someone-else"));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scope: "all" });
    const where = vi.mocked(db.oportunidad.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.cliente).toEqual({ deleted_at: null, responsable_id: "someone-else" });
  });

  it("returns scope 'all' and respects the responsable_id filter for full-access roles", async () => {
    mockAuth(coordinador);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([]);

    const res = await GET(get("?responsable_id=rep-9"));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ scope: "all" });
    const where = vi.mocked(db.oportunidad.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.cliente).toEqual({ deleted_at: null, responsable_id: "rep-9" });
  });

  it("omits the created_at filter when no date range is given (full history)", async () => {
    mockAuth(coordinador);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([]);

    await GET(get());

    const where = vi.mocked(db.oportunidad.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.created_at).toBeUndefined();
  });

  it("applies desde/hasta as whole Bogotá days over created_at", async () => {
    mockAuth(coordinador);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([]);

    await GET(get("?desde=2026-01-01&hasta=2026-01-31"));

    const where = vi.mocked(db.oportunidad.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    // 8 p. m. of January 31st in Bogotá is already February 1st in UTC and still belongs to the range.
    expect(where.created_at).toEqual({
      gte: new Date("2026-01-01T05:00:00.000Z"),
      lt: new Date("2026-02-01T05:00:00.000Z"),
    });
  });

  it("computes embudo, top_clientes and comparativo from the active/won opportunities", async () => {
    mockAuth(coordinador);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([
      {
        id: "o1",
        estado: "DISENANDO_PROPUESTA",
        valor_estimado_cop: 1000,
        cliente: { id: "c1", nombre: "Cliente A" },
      },
      {
        id: "o2",
        estado: "PRESENTADA",
        valor_estimado_cop: 2000,
        cliente: { id: "c1", nombre: "Cliente A" },
      },
      {
        id: "o3",
        estado: "GANADA",
        valor_estimado_cop: 5000,
        cliente: { id: "c2", nombre: "Cliente B" },
      },
    ] as never);

    const res = await GET(get());
    const json = await res.json();

    expect(json.total_activas).toBe(2);
    expect(json.valor_activo).toBe(3000);
    expect(json.embudo).toEqual(
      expect.arrayContaining([
        { estado: "DISENANDO_PROPUESTA", count: 1 },
        { estado: "PRESENTADA", count: 1 },
        { estado: "EN_REVISION", count: 0 },
        { estado: "EN_NEGOCIACION", count: 0 },
        { estado: "STANDBY", count: 0 },
      ]),
    );
    expect(json.top_clientes).toEqual([
      { cliente_id: "c1", nombre: "Cliente A", valor_potencial: 3000 },
    ]);
    expect(json.comparativo).toEqual({
      potencial_activo: 3000,
      ganado_historico: 5000,
      ratio: 1.67,
    });
  });

  // S11 (odd/tasks/reportes-etiqueta-y-posicion-propia.md): «El valor del proyecto no suma al pipeline
  // comercial». The figures come only from `Oportunidad.valor_estimado_cop`, whatever projects exist.
  it("never sums project values: every figure comes from the opportunities alone (S11)", async () => {
    mockAuth(coordinador);
    vi.mocked(db.proyecto.findMany).mockResolvedValue([
      { id: "p1", origen: "POSICION_PROPIA", cliente_id: null, valor_total: 900000 },
    ] as never);
    vi.mocked(db.proyecto.aggregate).mockResolvedValue({ _sum: { valor_total: 900000 } } as never);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([
      { id: "o1", estado: "PRESENTADA", valor_estimado_cop: 1500, cliente: { id: "c1", nombre: "Aliado A" } },
      { id: "o2", estado: "EN_NEGOCIACION", valor_estimado_cop: 2500, cliente: { id: "c2", nombre: "Aliado B" } },
    ] as never);

    const json = await (await GET(get())).json();

    expect(db.proyecto.findMany).not.toHaveBeenCalled();
    expect(db.proyecto.aggregate).not.toHaveBeenCalled();
    expect(json.valor_activo).toBe(4000);
    expect(json.comparativo.potencial_activo).toBe(4000);
    expect(json.top_clientes.reduce((acc: number, c: { valor_potencial: number }) => acc + c.valor_potencial, 0)).toBe(4000);
  });

  // Phase 2 (opportunity-access-control spec, D3): the commercial gate must
  // extend to the pipeline dashboard — otherwise the flag leaks the numbers
  // it was meant to hide.
  it("returns zeroed/hidden commercial aggregates for a COLABORADOR without gestiona_oportunidades", async () => {
    mockAuth(colaboradorSinFlag);

    const res = await GET(get());
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(db.oportunidad.findMany).not.toHaveBeenCalled();
    expect(json).toEqual({
      scope: "all",
      total_activas: 0,
      valor_activo: 0,
      embudo: [
        { estado: "DISENANDO_PROPUESTA", count: 0 },
        { estado: "PRESENTADA", count: 0 },
        { estado: "EN_REVISION", count: 0 },
        { estado: "EN_NEGOCIACION", count: 0 },
        { estado: "STANDBY", count: 0 },
      ],
      top_clientes: [],
      comparativo: { potencial_activo: 0, ganado_historico: 0, ratio: 0 },
    });
  });

  it("returns a ratio of 0 when there is no active potential", async () => {
    mockAuth(coordinador);
    vi.mocked(db.oportunidad.findMany).mockResolvedValue([
      {
        id: "o1",
        estado: "GANADA",
        valor_estimado_cop: 5000,
        cliente: { id: "c1", nombre: "Cliente A" },
      },
    ] as never);

    const res = await GET(get());
    const json = await res.json();

    expect(json.comparativo.ratio).toBe(0);
  });
});
