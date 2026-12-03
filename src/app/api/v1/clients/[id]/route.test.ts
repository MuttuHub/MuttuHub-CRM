import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";

vi.mock("@/lib/supabase/server", () => ({
  requireApiUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    cliente: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    usuario: {
      findFirst: vi.fn(),
    },
    // V5: the departamento is checked against the municipios catalogue.
    municipio: {
      findFirst: vi.fn(),
    },
    oportunidad: {
      groupBy: vi.fn(),
    },
    tarea: {
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
    // PR-11 (N6): enrichClients reads the last bitácora entry per client.
    bitacoraEntrada: {
      groupBy: vi.fn(),
    },
  },
}));

vi.mock("@/lib/api/audit", () => ({ logAudit: vi.fn() }));

import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { logAudit } from "@/lib/api/audit";
import { GET, PATCH, DELETE } from "./route";

const gerencia = { id: "gerencia-1", rol: "GERENCIA" } as Usuario;
const colaborador = { id: "colab-1", rol: "COLABORADOR" } as Usuario;

const baseClientRow = {
  id: "cli-1",
  nombre: "Acme",
  empresa: "Acme Corp",
  tipo_cliente: "EMPRESA_PRIVADA",
  estado: "PROSPECTO",
  prioridad: "ALTA",
  ubicacion: "Bogotá",
  responsable_id: "colab-1",
  updated_at: new Date("2026-01-01"),
  created_at: new Date("2026-01-01"),
  tamano_org: null,
  canal_contacto_inicial: null,
  fecha_primer_contacto: null,
  prioridades_identificadas: null,
  riesgos_barreras: null,
  resumen_relacion: null,
  responsable: { nombre: "Colab Uno" },
};

function mockEnrichmentEmpty() {
  vi.mocked(db.oportunidad.groupBy).mockResolvedValue([]);
  vi.mocked(db.tarea.groupBy).mockResolvedValue([]);
  vi.mocked(db.bitacoraEntrada.groupBy).mockResolvedValue([]);
  vi.mocked(db.tarea.findMany).mockResolvedValue([]);
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({
    ok: true,
    usuario,
    supabaseUser: {} as never,
  });
}

const routeContext = { params: Promise.resolve({ id: "cli-1" }) };

function patchRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/clients/cli-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockEnrichmentEmpty();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/clients/:id", () => {
  it("returns the client detail for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      _count: { contactos: 2, oportunidades: 1, bitacora: 3, tareas: 0 },
    } as never);

    const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.cliente).toMatchObject({
      id: "cli-1",
      responsable_nombre: "Colab Uno",
      contactos_count: 2,
      oportunidades_count: 1,
      bitacora_count: 3,
      tareas_abiertas_count: 0,
    });
  });

  it("returns 404 when the client does not exist or is soft-deleted", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  // PR 3 (Slice B1): GET read scope is now global. COLABORADOR can read any
  // client by id; the write gates below (PATCH/DELETE still 403 for foreign
  // records) stay intact.
  it("allows a COLABORADOR who is NOT the responsable to read the client (PR 3: read is global)", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      responsable_id: "other-user",
      _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
    } as never);

    const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(200);
    // The where clause must NOT include responsable_id for any role on GET.
    expect(db.cliente.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cli-1", deleted_at: null },
      }),
    );
  });

  it("allows a COLABORADOR who IS the responsable to read the client", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
    } as never);

    const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(200);
  });

  it("does not force responsable_id into the where clause for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
    } as never);

    await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(db.cliente.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "cli-1", deleted_at: null },
      }),
    );
  });

  // PR 2 (Slice A): the client detail endpoint emits `puede_editar` per
  // canEditClient(cliente, actor). Spec covers: COLABORADOR responsable ===
  // actor.id → true (here, mocked as the actor in the happy-path detail test
  // for COLABORADOR); full-access → always true.
  describe("puede_editar (PR 2)", () => {
    it("emits puede_editar: true for a GERENCIA caller on any client", async () => {
      authAs(gerencia);
      vi.mocked(db.cliente.findFirst).mockResolvedValue({
        ...baseClientRow,
        responsable_id: "other-user",
        _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
      } as never);

      const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);
      const json = await res.json();
      expect(json.cliente.puede_editar).toBe(true);
    });

    it("emits puede_editar: true for a COLABORADOR who IS the responsable", async () => {
      authAs(colaborador);
      vi.mocked(db.cliente.findFirst).mockResolvedValue({
        ...baseClientRow,
        _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
      } as never);

      const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);
      const json = await res.json();
      expect(json.cliente.puede_editar).toBe(true);
    });
  });

  // Phase 2 (oportunidades-comerciales, PR2): the client detail endpoint also
  // emits `puede_gestionar_oportunidades` per canManageOpportunity.
  describe("puede_gestionar_oportunidades (Phase 2)", () => {
    it("emits true for GERENCIA on any client (isFullAccess)", async () => {
      authAs(gerencia);
      vi.mocked(db.cliente.findFirst).mockResolvedValue({
        ...baseClientRow,
        responsable_id: "other-user",
        _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
      } as never);

      const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);
      const json = await res.json();
      expect(json.cliente.puede_gestionar_oportunidades).toBe(true);
    });

    it("emits false for a COLABORADOR responsable WITHOUT the flag (RNF-C02)", async () => {
      authAs({ ...colaborador, gestiona_oportunidades: false } as Usuario);
      vi.mocked(db.cliente.findFirst).mockResolvedValue({
        ...baseClientRow,
        _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
      } as never);

      const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);
      const json = await res.json();
      expect(json.cliente.puede_gestionar_oportunidades).toBe(false);
    });

    it("emits true for a COLABORADOR responsable WITH the flag", async () => {
      authAs({ ...colaborador, gestiona_oportunidades: true } as Usuario);
      vi.mocked(db.cliente.findFirst).mockResolvedValue({
        ...baseClientRow,
        _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
      } as never);

      const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);
      const json = await res.json();
      expect(json.cliente.puede_gestionar_oportunidades).toBe(true);
    });
  });
});

describe("PATCH /api/v1/clients/:id", () => {
  it("updates a client (happy path)", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({
      ...baseClientRow,
      nombre: "Acme Renamed",
    } as never);

    const res = await PATCH(patchRequest({ nombre: "Acme Renamed" }), routeContext);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.cliente).toMatchObject({ nombre: "Acme Renamed", responsable_nombre: "Colab Uno" });
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ entidad: "cliente", entidad_id: "cli-1", accion: "editar" }),
    );
  });

  it("returns 400 for an invalid tipo_cliente", async () => {
    authAs(gerencia);

    const res = await PATCH(patchRequest({ tipo_cliente: "NOT_REAL" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("returns 400 when nombre exceeds the 200-char limit", async () => {
    authAs(gerencia);

    const res = await PATCH(patchRequest({ nombre: "a".repeat(201) }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns 400 when the body has no fields to update", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);

    const res = await PATCH(patchRequest({}), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Envía al menos un campo para actualizar.",
    });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the client does not exist or is soft-deleted", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(null);

    const res = await PATCH(patchRequest({ nombre: "Acme Renamed" }), routeContext);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns 403 when a COLABORADOR is not the client's responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      responsable_id: "someone-else",
    } as never);

    const res = await PATCH(patchRequest({ nombre: "Acme Renamed" }), routeContext);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("allows a COLABORADOR who IS the responsable to update the client", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({
      ...baseClientRow,
      nombre: "Acme Renamed",
    } as never);

    const res = await PATCH(patchRequest({ nombre: "Acme Renamed" }), routeContext);

    expect(res.status).toBe(200);
  });

  it("returns 403 when a COLABORADOR tries to transfer the client to another responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);

    const res = await PATCH(patchRequest({ responsable_id: "someone-else" }), routeContext);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "FORBIDDEN",
      error: "No puedes cambiar el responsable de un cliente que no es tuyo.",
    });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("allows a full-access role to transfer the client to another responsable", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "other-user", nombre: "Otro" } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({
      ...baseClientRow,
      responsable_id: "other-user",
      responsable: { nombre: "Otro" },
    } as never);

    const res = await PATCH(
      patchRequest({ nombre: "Acme", responsable_id: "other-user" }),
      routeContext,
    );

    expect(res.status).toBe(200);
    expect(db.cliente.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ responsable_id: "other-user" }) }),
    );
  });

  it("returns 400 when the new responsable does not exist or is inactive", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.usuario.findFirst).mockResolvedValue(null);

    const res = await PATCH(
      patchRequest({ nombre: "Acme", responsable_id: "ghost" }),
      routeContext,
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "El responsable no existe o está inactivo.",
    });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("BUG FIX regression: accepts responsable_id as the only field sent", async () => {
    // Used to hit the "at least one field" guard: it checked the built
    // update-data object AFTER responsable_id was excluded from it, so a
    // body containing only responsable_id built an empty object and got
    // rejected before the reassignment logic ever ran.
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "other-user", nombre: "Otro" } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({
      ...baseClientRow,
      responsable_id: "other-user",
      responsable: { nombre: "Otro" },
    } as never);

    const res = await PATCH(patchRequest({ responsable_id: "other-user" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.usuario.findFirst).toHaveBeenCalled();
    expect(db.cliente.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ responsable_id: "other-user" }) }),
    );
  });

  it("still rejects a genuinely empty body with no recognized fields at all", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);

    const res = await PATCH(patchRequest({}), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Envía al menos un campo para actualizar.",
    });
    expect(db.usuario.findFirst).not.toHaveBeenCalled();
    expect(db.cliente.update).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/v1/clients/:id", () => {
  it("soft-deletes a client (happy path)", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({} as never);

    const res = await DELETE(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(204);
    expect(db.cliente.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "cli-1" }, data: { deleted_at: expect.any(Date) } }),
    );
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ entidad: "cliente", entidad_id: "cli-1", accion: "eliminar" }),
    );
  });

  it("returns 404 when the client does not exist or is soft-deleted", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(null);

    const res = await DELETE(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(404);
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("returns 403 when a COLABORADOR is not the client's responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      responsable_id: "someone-else",
    } as never);

    const res = await DELETE(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("allows a COLABORADOR who IS the responsable to delete the client", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({} as never);

    const res = await DELETE(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(204);
  });

  it("allows a full-access role to delete any client", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      responsable_id: "someone-else",
    } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({} as never);

    const res = await DELETE(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(204);
  });
});

// Jefe 2026-10-28 lane 2 task 2.6 (S6): client tags on the detail/edit path.
describe("client tags — etiquetas (2.6)", () => {
  it("GET returns the client's etiquetas", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({
      ...baseClientRow,
      etiquetas: ["Urgente"],
      _count: { contactos: 0, oportunidades: 0, bitacora: 0, tareas: 0 },
    } as never);

    const res = await GET(new Request("http://localhost/api/v1/clients/cli-1"), routeContext);

    expect(res.status).toBe(200);
    const call = vi.mocked(db.cliente.findFirst).mock.calls[0][0] as { select: Record<string, unknown> };
    expect(call.select.etiquetas).toBe(true);
    expect((await res.json()).cliente.etiquetas).toEqual(["Urgente"]);
  });

  it("PATCH replaces etiquetas with the normalized list and returns it", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(baseClientRow as never);
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, etiquetas: ["Urgente", "VIP"] } as never);

    const res = await PATCH(patchRequest({ etiquetas: ["Urgente ", "VIP", "Urgente"] }), routeContext);

    expect(res.status).toBe(200);
    const call = vi.mocked(db.cliente.update).mock.calls[0][0] as {
      data: Record<string, unknown>;
      select: Record<string, unknown>;
    };
    expect(call.data).toEqual({ etiquetas: { set: ["Urgente", "VIP"] } });
    expect(call.select.etiquetas).toBe(true);
    expect((await res.json()).cliente.etiquetas).toEqual(["Urgente", "VIP"]);
  });

  it("PATCH with an empty array clears every tag", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(baseClientRow as never);
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, etiquetas: [] } as never);

    const res = await PATCH(patchRequest({ etiquetas: [] }), routeContext);

    expect(res.status).toBe(200);
    const call = vi.mocked(db.cliente.update).mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data).toEqual({ etiquetas: { set: [] } });
  });

  it("PATCH without etiquetas leaves the tags untouched (previous behavior)", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(baseClientRow as never);
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, nombre: "Nuevo" } as never);

    const res = await PATCH(patchRequest({ nombre: "Nuevo" }), routeContext);

    expect(res.status).toBe(200);
    const call = vi.mocked(db.cliente.update).mock.calls[0][0] as { data: Record<string, unknown> };
    expect(call.data).toEqual({ nombre: "Nuevo" });
  });

  it("PATCH rejects a tag longer than 50 characters with 400 and a clear message", async () => {
    authAs(gerencia);

    const res = await PATCH(patchRequest({ etiquetas: ["x".repeat(51)] }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: "VALIDATION_ERROR", error: "Etiqueta muy larga." });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });
});

// V5 (S3, decision L8): PATCH sets, changes or clears the departamento.
describe("client departamento (V5)", () => {
  beforeEach(() => {
    authAs(gerencia);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow } as never);
  });

  it("PATCH sets a departamento that is in the catalogue", async () => {
    vi.mocked(db.municipio.findFirst).mockResolvedValue({ id: "m1" } as never);
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, departamento: "Caldas" } as never);

    const res = await PATCH(patchRequest({ departamento: "Caldas" }), routeContext);

    expect(res.status).toBe(200);
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ departamento: "Caldas" });
    expect((await res.json()).cliente.departamento).toBe("Caldas");
  });

  it("PATCH rejects a departamento outside the catalogue with 400 VALIDATION_ERROR", async () => {
    vi.mocked(db.municipio.findFirst).mockResolvedValue(null);

    const res = await PATCH(patchRequest({ departamento: "Narnia" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      error: "El departamento no está en el catálogo oficial de departamentos.",
    });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("PATCH with departamento null clears it without reading the catalogue", async () => {
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, departamento: null } as never);

    const res = await PATCH(patchRequest({ departamento: null }), routeContext);

    expect(res.status).toBe(200);
    expect(db.municipio.findFirst).not.toHaveBeenCalled();
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ departamento: null });
  });

  it("PATCH without departamento leaves it untouched (previous behavior)", async () => {
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, nombre: "Otro" } as never);

    const res = await PATCH(patchRequest({ nombre: "Otro" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.municipio.findFirst).not.toHaveBeenCalled();
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).not.toHaveProperty("departamento");
  });
});

// odd/tasks/cliente-municipio.md (S2): PATCH sets, changes or clears the municipio, always inside the
// client's (final) departamento.
describe("client municipio (cliente-municipio S2)", () => {
  /** Catalogue stub: «Atlántico» and «Bolívar» exist; m-bq active and m-sus suspended in Atlántico, m-ctg in Bolívar. */
  function catalogo() {
    const municipios: Record<string, { departamento: string; activo: boolean }> = {
      "m-bq": { departamento: "Atlántico", activo: true },
      "m-sus": { departamento: "Atlántico", activo: false },
      "m-ctg": { departamento: "Bolívar", activo: true },
    };
    vi.mocked(db.municipio.findFirst).mockImplementation((async (args: { where: Record<string, unknown> }) => {
      const { id, departamento } = args.where as { id?: string; departamento?: string };
      if (id === undefined) {
        return Object.values(municipios).some((m) => m.departamento === departamento) ? { id: "x" } : null;
      }
      const m = municipios[id];
      return m && m.departamento === departamento ? { id, activo: m.activo } : null;
    }) as never);
  }

  const enAtlantico = (extra: Record<string, unknown> = {}) =>
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ ...baseClientRow, departamento: "Atlántico", ...extra } as never);

  beforeEach(() => {
    authAs(gerencia);
    catalogo();
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow } as never);
  });

  it("PATCH sets an active municipio of the stored departamento and returns it", async () => {
    enAtlantico();
    vi.mocked(db.cliente.update).mockResolvedValue({ ...baseClientRow, municipio_id: "m-bq" } as never);

    const res = await PATCH(patchRequest({ municipio_id: "m-bq" }), routeContext);

    expect(res.status).toBe(200);
    const args = vi.mocked(db.cliente.update).mock.calls[0][0];
    expect(args.data).toEqual({ municipio_id: "m-bq" });
    expect(args.select).toMatchObject({ municipio_id: true });
    expect((await res.json()).cliente.municipio_id).toBe("m-bq");
  });

  it("PATCH sets departamento and municipio together, checking the municipio against the new departamento", async () => {
    enAtlantico({ municipio_id: "m-bq" });

    const res = await PATCH(patchRequest({ departamento: "Bolívar", municipio_id: "m-ctg" }), routeContext);

    expect(res.status).toBe(200);
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ departamento: "Bolívar", municipio_id: "m-ctg" });
  });

  it.each([
    ["of another departamento", { municipio_id: "m-ctg" }],
    ["suspended", { municipio_id: "m-sus" }],
    ["unknown", { municipio_id: "m-nada" }],
  ])("PATCH rejects a municipio %s with 400 VALIDATION_ERROR", async (_label, payload) => {
    enAtlantico();

    const res = await PATCH(patchRequest(payload), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      error: "El municipio no está en el catálogo o no pertenece al departamento del cliente.",
    });
    expect(db.cliente.update).not.toHaveBeenCalled();
  });

  it("PATCH keeps the client's own municipio even after it was suspended", async () => {
    enAtlantico({ municipio_id: "m-sus" });

    const res = await PATCH(patchRequest({ municipio_id: "m-sus", nombre: "Otro" }), routeContext);

    expect(res.status).toBe(200);
  });

  it("PATCH with municipio_id null clears it", async () => {
    enAtlantico({ municipio_id: "m-bq" });

    const res = await PATCH(patchRequest({ municipio_id: null }), routeContext);

    expect(res.status).toBe(200);
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ municipio_id: null });
  });

  it("PATCH that changes or clears the departamento drops a municipio that no longer belongs", async () => {
    enAtlantico({ municipio_id: "m-bq" });
    await PATCH(patchRequest({ departamento: "Bolívar" }), routeContext);
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ departamento: "Bolívar", municipio_id: null });

    vi.mocked(db.cliente.update).mockClear();
    enAtlantico({ municipio_id: "m-bq" });
    await PATCH(patchRequest({ departamento: null }), routeContext);
    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ departamento: null, municipio_id: null });
  });

  it("PATCH that re-sends the same departamento keeps the municipio", async () => {
    enAtlantico({ municipio_id: "m-bq" });

    await PATCH(patchRequest({ departamento: "Atlántico" }), routeContext);

    expect(vi.mocked(db.cliente.update).mock.calls[0][0].data).toEqual({ departamento: "Atlántico" });
  });
});
