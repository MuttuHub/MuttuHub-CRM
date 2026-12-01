import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";

vi.mock("@/lib/supabase/server", () => ({
  requireApiUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    cliente: {
      findMany: vi.fn(),
      create: vi.fn(),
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
    bitacoraEntrada: {
      groupBy: vi.fn(),
    },
    tarea: {
      groupBy: vi.fn(),
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/lib/api/audit", () => ({ logAudit: vi.fn() }));

import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { logAudit } from "@/lib/api/audit";
import { GET, POST } from "./route";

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
  fecha_primer_contacto: null,
  updated_at: new Date("2026-01-01"),
  responsable: { nombre: "Colab Uno" },
};

function mockEnrichmentEmpty() {
  vi.mocked(db.oportunidad.groupBy).mockResolvedValue([]);
  vi.mocked(db.tarea.groupBy).mockResolvedValue([]);
  vi.mocked(db.tarea.findMany).mockResolvedValue([]);
  vi.mocked(db.bitacoraEntrada.groupBy).mockResolvedValue([]);
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({
    ok: true,
    usuario,
    supabaseUser: {} as never,
  });
}

function postRequest(body: unknown, query = ""): Request {
  return new Request(`http://localhost/api/v1/clients${query}`, {
    method: "POST",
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

describe("GET /api/v1/clients", () => {
  it("returns the client list for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.total).toBe(1);
    expect(json.items[0]).toMatchObject({ id: "cli-1", responsable_nombre: "Colab Uno" });
  });

  // PR 2 (Slice A): every client row carries `puede_editar` (server-authoritative).
  // Spec: canEditClient(cliente, actor). Same full-access / COLABORADOR matrix
  // as canEditClient in src/lib/permissions.test.ts, but asserted at the API
  // boundary so a future code change that drops the flag is caught immediately.
  describe("puede_editar per row (PR 2)", () => {
    it("ADMINISTRADOR gets puede_editar: true for any client", async () => {
      authAs({ id: "admin-1", rol: "ADMINISTRADOR" } as Usuario);
      vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, responsable_id: "other-user" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("GERENCIA gets puede_editar: true for any client", async () => {
      authAs(gerencia);
      vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, responsable_id: "other-user" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COORDINADOR gets puede_editar: true for any client", async () => {
      authAs({ id: "coord-1", rol: "COORDINADOR" } as Usuario);
      vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, responsable_id: "other-user" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COLABORADOR as the client's responsable gets puede_editar: true", async () => {
      authAs(colaborador);
      vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COLABORADOR NOT the client's responsable gets puede_editar: false", async () => {
      authAs(colaborador);
      vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, responsable_id: "other-user" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(false);
    });
  });

  // Phase 2 (oportunidades-comerciales, PR2): every client row also carries
  // `puede_gestionar_oportunidades` — canManageOpportunity(cliente, actor).
  describe("puede_gestionar_oportunidades per row (Phase 2)", () => {
    it("ADMINISTRADOR gets true for any client, flag or not", async () => {
      authAs({ id: "admin-1", rol: "ADMINISTRADOR", gestiona_oportunidades: false } as Usuario);
      vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, responsable_id: "other-user" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_gestionar_oportunidades).toBe(true);
    });

    it("COLABORADOR responsable WITH the flag gets true", async () => {
      authAs({ ...colaborador, gestiona_oportunidades: true } as Usuario);
      vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_gestionar_oportunidades).toBe(true);
    });

    it("COLABORADOR responsable WITHOUT the flag gets false (RNF-C02)", async () => {
      authAs({ ...colaborador, gestiona_oportunidades: false } as Usuario);
      vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_gestionar_oportunidades).toBe(false);
    });

    it("COLABORADOR with the flag but NOT the responsable gets false (D4 composition)", async () => {
      authAs({ ...colaborador, gestiona_oportunidades: true } as Usuario);
      vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, responsable_id: "other-user" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/clients"));
      const json = await res.json();
      expect(json.items[0].puede_gestionar_oportunidades).toBe(false);
    });
  });

  // PR 3 (Slice B1): read scope is now global. COLABORADOR sees every client
  // in the list (no `responsable_id = self` rewrite when no filter is
  // present), and the `responsable` query param is honored as-is (never
  // silently rewritten to self). The write gates below (POST forces
  // responsable=self, PATCH/DELETE still return 403 on foreign records) stay
  // intact.
  it("does NOT scope a COLABORADOR to their own clients (sees every client)", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

    await GET(new Request("http://localhost/api/v1/clients"));

    const where = vi.mocked(db.cliente.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.responsable_id).toBeUndefined();
  });

  it("honors the `responsable` query param for a COLABORADOR (filter is NOT silently rewritten to self)", async () => {
    authAs(colaborador);
    vi.mocked(db.cliente.findMany).mockResolvedValue([]);

    await GET(new Request("http://localhost/api/v1/clients?responsable=other-user"));

    expect(db.cliente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ responsable_id: "other-user" }),
      }),
    );
  });

  it("does not force responsable_id for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([]);

    await GET(new Request("http://localhost/api/v1/clients?responsable=other-user"));

    expect(db.cliente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ responsable_id: "other-user" }),
      }),
    );
  });

  it("returns 400 for an invalid tipo filter", async () => {
    authAs(gerencia);

    const res = await GET(new Request("http://localhost/api/v1/clients?tipo=NOT_REAL"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.cliente.findMany).not.toHaveBeenCalled();
  });

  it("returns 400 when 'desde' is after 'hasta'", async () => {
    authAs(gerencia);

    const res = await GET(
      new Request("http://localhost/api/v1/clients?desde=2026-02-01&hasta=2026-01-01"),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "La fecha final no puede ser anterior a la inicial.",
    });
  });

  it("returns 400 for an invalid limit", async () => {
    authAs(gerencia);

    const res = await GET(new Request("http://localhost/api/v1/clients?limit=999"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  // Production data gotcha: every imported compromiso had fecha_entrega = null
  // (empty Excel column). The enrichment used to exclude undated tasks twice
  // (WHERE not-null + a JS guard), so the ficha wrongly showed "Sin
  // compromisos abiertos". Undated open tasks must now surface as
  // next_compromiso, sorting after dated ones.
  it("picks an undated open task as next_compromiso instead of hiding it", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);
    vi.mocked(db.tarea.findMany).mockResolvedValue([
      { id: "t-1", titulo: "Seguimiento", fecha_entrega: null, cliente_id: "cli-1" },
    ] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.items[0].next_compromiso).toEqual({
      id: "t-1",
      titulo: "Seguimiento",
      fecha_entrega: null,
    });
    expect(db.tarea.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.not.objectContaining({ fecha_entrega: expect.anything() }),
        orderBy: { fecha_entrega: { sort: "asc", nulls: "last" } },
      }),
    );
  });
});

describe("GET /api/v1/clients — sort (PR 25, plan 2B)", () => {
  beforeEach(() => {
    authAs(gerencia);
    mockEnrichmentEmpty();
  });

  it("sorts a column (nombre asc) in the Prisma orderBy", async () => {
    vi.mocked(db.cliente.findMany).mockResolvedValue([] as never);

    await GET(new Request("http://localhost/api/v1/clients?sort=nombre&dir=asc"));

    expect(db.cliente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { nombre: "asc" } }),
    );
  });

  it("sorts a column (updated_at desc) via the orderBy", async () => {
    vi.mocked(db.cliente.findMany).mockResolvedValue([] as never);

    await GET(new Request("http://localhost/api/v1/clients?sort=updated_at&dir=desc"));

    expect(db.cliente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { updated_at: "desc" } }),
    );
  });

  it("sorts an aggregate (valor_potencial) after enrichment", async () => {
    vi.mocked(db.cliente.findMany).mockResolvedValue([
      { ...baseClientRow, id: "a" },
      { ...baseClientRow, id: "b" },
    ] as never);
    vi.mocked(db.oportunidad.groupBy).mockResolvedValue([
      { cliente_id: "a", _sum: { valor_estimado_cop: BigInt(1000) } },
      { cliente_id: "b", _sum: { valor_estimado_cop: BigInt(500) } },
    ] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients?sort=valor_potencial&dir=asc"));
    const json = await res.json();

    expect(json.items.map((i: { id: string }) => i.id)).toEqual(["b", "a"]);
  });

  it("rejects an unknown sort criterion (400)", async () => {
    const res = await GET(new Request("http://localhost/api/v1/clients?sort=noexiste"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("defaults to updated_at desc without sort", async () => {
    vi.mocked(db.cliente.findMany).mockResolvedValue([] as never);

    await GET(new Request("http://localhost/api/v1/clients"));

    expect(db.cliente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { updated_at: "desc" } }),
    );
  });
});

describe("POST /api/v1/clients", () => {
  it("creates a client (happy path)", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.create).mockResolvedValue({
      ...baseClientRow,
      tamano_org: null,
      canal_contacto_inicial: null,
      fecha_primer_contacto: null,
      prioridades_identificadas: null,
      riesgos_barreras: null,
      resumen_relacion: null,
      created_at: new Date("2026-01-01"),
    } as never);

    const res = await POST(
      postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1" }),
    );

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.cliente).toMatchObject({ id: "cli-1", responsable_nombre: "Colab Uno" });
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ entidad: "cliente", entidad_id: "cli-1", accion: "crear" }),
    );
  });

  it("returns 400 when nombre is missing", async () => {
    authAs(gerencia);

    const res = await POST(postRequest({ tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.cliente.create).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid tipo_cliente", async () => {
    authAs(gerencia);

    const res = await POST(postRequest({ nombre: "Acme", tipo_cliente: "NOT_REAL", responsable_id: "colab-1" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("accepts the allies category ALIADO_ESTRATEGICO", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.create).mockResolvedValue({
      ...baseClientRow,
      tipo_cliente: "ALIADO_ESTRATEGICO",
      tamano_org: null,
      canal_contacto_inicial: null,
      fecha_primer_contacto: null,
      prioridades_identificadas: null,
      riesgos_barreras: null,
      resumen_relacion: null,
      created_at: new Date("2026-01-01"),
    } as never);

    const res = await POST(
      postRequest({ nombre: "Aliado", tipo_cliente: "ALIADO_ESTRATEGICO", responsable_id: "colab-1" }),
    );

    expect(res.status).toBe(201);
    expect(db.cliente.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tipo_cliente: "ALIADO_ESTRATEGICO" }) }),
    );
  });

  it("returns 400 when nombre exceeds the 200-char limit", async () => {
    authAs(gerencia);

    const res = await POST(
      postRequest({ nombre: "a".repeat(201), tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns 400 when the chosen responsable does not exist or is inactive", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue(null);

    const res = await POST(
      postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "ghost" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "El responsable no existe o está inactivo.",
    });
    expect(db.cliente.create).not.toHaveBeenCalled();
  });

  it("forces the responsable to self when a COLABORADOR creates a client, ignoring the body's responsable_id", async () => {
    authAs(colaborador);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.create).mockResolvedValue({
      ...baseClientRow,
      tamano_org: null,
      canal_contacto_inicial: null,
      fecha_primer_contacto: null,
      prioridades_identificadas: null,
      riesgos_barreras: null,
      resumen_relacion: null,
      created_at: new Date("2026-01-01"),
    } as never);

    const res = await POST(
      postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "someone-else" }),
    );

    expect(res.status).toBe(201);
    expect(db.usuario.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "colab-1", activo: true } }),
    );
    expect(db.cliente.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ responsable_id: "colab-1" }) }),
    );
  });
});

// Jefe 2026-10-28 lane 2 task 2.6 (S6): «no aparecen al momento de crear un
// cliente». Clients carry tags from the shared task_tags catalog (A1).
describe("client tags — etiquetas (2.6)", () => {
  const createdRow = {
    ...baseClientRow,
    tamano_org: null,
    canal_contacto_inicial: null,
    prioridades_identificadas: null,
    riesgos_barreras: null,
    resumen_relacion: null,
    created_at: new Date("2026-01-01"),
  };

  it("POST saves normalized etiquetas (trim, dedupe, keep order) and returns them", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.create).mockResolvedValue({
      ...createdRow,
      etiquetas: ["Aliado clave", "Urgente"],
    } as never);

    const res = await POST(
      postRequest({
        nombre: "Acme",
        tipo_cliente: "EMPRESA_PRIVADA",
        responsable_id: "colab-1",
        etiquetas: [" Aliado clave ", "Urgente", "Aliado clave"],
      }),
    );

    expect(res.status).toBe(201);
    const call = vi.mocked(db.cliente.create).mock.calls[0][0] as {
      data: { etiquetas?: string[] };
      select: Record<string, unknown>;
    };
    expect(call.data.etiquetas).toEqual(["Aliado clave", "Urgente"]);
    expect(call.select.etiquetas).toBe(true);
    const json = await res.json();
    expect(json.cliente.etiquetas).toEqual(["Aliado clave", "Urgente"]);
  });

  it("POST without etiquetas creates the client with an empty tag list (previous behavior)", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.create).mockResolvedValue({ ...createdRow, etiquetas: [] } as never);

    const res = await POST(
      postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1" }),
    );

    expect(res.status).toBe(201);
    const call = vi.mocked(db.cliente.create).mock.calls[0][0] as { data: { etiquetas?: string[] } };
    expect(call.data.etiquetas).toEqual([]);
  });

  it("POST rejects an empty tag with 400 and a clear message", async () => {
    authAs(gerencia);

    const res = await POST(
      postRequest({
        nombre: "Acme",
        tipo_cliente: "EMPRESA_PRIVADA",
        responsable_id: "colab-1",
        etiquetas: ["Urgente", "   "],
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ code: "VALIDATION_ERROR", error: "Hay una etiqueta vacía." });
    expect(db.cliente.create).not.toHaveBeenCalled();
  });

  it("POST rejects etiquetas that is not an array of strings with 400", async () => {
    authAs(gerencia);

    const res = await POST(
      postRequest({
        nombre: "Acme",
        tipo_cliente: "EMPRESA_PRIVADA",
        responsable_id: "colab-1",
        etiquetas: "Urgente",
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.cliente.create).not.toHaveBeenCalled();
  });

  it("GET returns each row's etiquetas", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([
      { ...baseClientRow, etiquetas: ["Urgente"] },
    ] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients"));

    expect(res.status).toBe(200);
    const call = vi.mocked(db.cliente.findMany).mock.calls[0][0] as { select: Record<string, unknown> };
    expect(call.select.etiquetas).toBe(true);
    expect((await res.json()).items[0].etiquetas).toEqual(["Urgente"]);
  });

  it("GET ?etiqueta= filters the list to clients carrying that tag", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients?etiqueta=%20Urgente%20"));

    expect(res.status).toBe(200);
    expect(db.cliente.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ etiquetas: { has: "Urgente" } }),
      }),
    );
  });

  it("GET without ?etiqueta= adds no tag condition (previous behavior)", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([] as never);

    await GET(new Request("http://localhost/api/v1/clients"));

    const call = vi.mocked(db.cliente.findMany).mock.calls[0][0] as { where: Record<string, unknown> };
    expect(call.where).toEqual({ deleted_at: null });
  });
});

// N6 (PR-11): la tarjeta del cliente necesita saber cuándo fue el último contacto y cuántos
// días pasaron sin gestión. El cálculo es el mismo del panel de salud (/clients/health).
describe("último contacto y días sin gestión (N6)", () => {
  const dia = 24 * 60 * 60 * 1000;

  it("devuelve la fecha del último contacto y los días transcurridos", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);
    const haceDiezDias = new Date(Date.now() - 10 * dia);
    vi.mocked(db.bitacoraEntrada.groupBy).mockResolvedValue([
      { cliente_id: "cli-1", _max: { created_at: haceDiezDias } },
    ] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients"));

    const json = await res.json();
    expect(json.items[0].ultimo_contacto).not.toBeNull();
    expect(json.items[0].dias_sin_gestion).toBeGreaterThanOrEqual(9);
    expect(json.items[0].dias_sin_gestion).toBeLessThanOrEqual(11);
  });

  it("un cliente sin bitácora queda con null y cuenta como sin gestión", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients?sinGestion=30"));

    const json = await res.json();
    expect(json.items[0].ultimo_contacto).toBeNull();
    expect(json.items[0].dias_sin_gestion).toBeNull();
    expect(json.total).toBe(1);
  });

  it("?sinGestion=N deja fuera al cliente contactado dentro del plazo", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);
    vi.mocked(db.bitacoraEntrada.groupBy).mockResolvedValue([
      { cliente_id: "cli-1", _max: { created_at: new Date(Date.now() - 2 * dia) } },
    ] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients?sinGestion=30"));

    const json = await res.json();
    expect(json.total).toBe(0);
    expect(json.items).toEqual([]);
  });

  it("rechaza un valor de sinGestion que no sea un entero no negativo", async () => {
    authAs(gerencia);
    vi.mocked(db.cliente.findMany).mockResolvedValue([baseClientRow] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients?sinGestion=abc"));

    expect(res.status).toBe(400);
  });
});

// V5 (S3, decision L8): the client's departamento, picked from the municipios catalogue.
describe("client departamento (V5)", () => {
  const created = {
    ...baseClientRow,
    tamano_org: null,
    canal_contacto_inicial: null,
    fecha_primer_contacto: null,
    prioridades_identificadas: null,
    riesgos_barreras: null,
    resumen_relacion: null,
    created_at: new Date("2026-01-01"),
  };

  beforeEach(() => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
  });

  it("POST saves a departamento that is in the catalogue (trimmed) and returns it", async () => {
    vi.mocked(db.municipio.findFirst).mockResolvedValue({ id: "m1" } as never);
    vi.mocked(db.cliente.create).mockResolvedValue({ ...created, departamento: "Antioquia" } as never);

    const res = await POST(
      postRequest({
        nombre: "Acme",
        tipo_cliente: "EMPRESA_PRIVADA",
        responsable_id: "colab-1",
        departamento: "  Antioquia ",
      }),
    );

    expect(res.status).toBe(201);
    expect(db.municipio.findFirst).toHaveBeenCalledWith({
      where: { departamento: "Antioquia" },
      select: { id: true },
    });
    const args = vi.mocked(db.cliente.create).mock.calls[0][0];
    expect(args.data.departamento).toBe("Antioquia");
    expect(args.select).toMatchObject({ departamento: true });
    expect((await res.json()).cliente.departamento).toBe("Antioquia");
  });

  it("POST rejects a departamento outside the catalogue with 400 VALIDATION_ERROR", async () => {
    vi.mocked(db.municipio.findFirst).mockResolvedValue(null);

    const res = await POST(
      postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1", departamento: "Narnia" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      error: "El departamento no está en el catálogo oficial de departamentos.",
    });
    expect(db.cliente.create).not.toHaveBeenCalled();
  });

  it("POST without departamento creates the client as before, without reading the catalogue", async () => {
    vi.mocked(db.cliente.create).mockResolvedValue(created as never);

    const res = await POST(postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1" }));

    expect(res.status).toBe(201);
    expect(db.municipio.findFirst).not.toHaveBeenCalled();
    expect(vi.mocked(db.cliente.create).mock.calls[0][0].data.departamento).toBeUndefined();
  });

  it("GET keeps the list row shape unchanged (no departamento key)", async () => {
    vi.mocked(db.cliente.findMany).mockResolvedValue([{ ...baseClientRow, etiquetas: [] }] as never);

    const res = await GET(new Request("http://localhost/api/v1/clients"));
    const json = await res.json();

    expect(Object.keys(json.items[0]).sort()).toEqual(
      [
        "compromisos_abiertos",
        "dias_sin_gestion",
        "empresa",
        "estado",
        "etiquetas",
        "id",
        "next_compromiso",
        "nombre",
        "prioridad",
        "puede_editar",
        "puede_gestionar_oportunidades",
        "responsable_id",
        "responsable_nombre",
        "tipo_cliente",
        "ubicacion",
        "ultimo_contacto",
        "updated_at",
        "valor_potencial",
      ].sort(),
    );
    expect(vi.mocked(db.cliente.findMany).mock.calls[0][0]?.select).not.toHaveProperty("departamento");
  });
});

// odd/tasks/cliente-municipio.md (S2): an optional municipio of the catalogue, inside the client's departamento.
describe("client municipio (cliente-municipio S2)", () => {
  const created = {
    ...baseClientRow,
    tamano_org: null,
    canal_contacto_inicial: null,
    fecha_primer_contacto: null,
    prioridades_identificadas: null,
    riesgos_barreras: null,
    resumen_relacion: null,
    created_at: new Date("2026-01-01"),
  };

  /** Catalogue stub: «Atlántico» exists; municipio m-bq is active in Atlántico, m-sus suspended there. */
  function catalogo() {
    vi.mocked(db.municipio.findFirst).mockImplementation((async (args: { where: Record<string, unknown> }) => {
      const where = args.where;
      if (where.id === undefined) return where.departamento === "Atlántico" ? { id: "m-bq" } : null;
      if (where.departamento !== "Atlántico") return null;
      if (where.id === "m-bq") return { id: "m-bq", activo: true };
      if (where.id === "m-sus") return { id: "m-sus", activo: false };
      return null;
    }) as never);
  }

  const body = (extra: Record<string, unknown>) =>
    postRequest({ nombre: "Acme", tipo_cliente: "EMPRESA_PRIVADA", responsable_id: "colab-1", ...extra });

  beforeEach(() => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    catalogo();
  });

  it("POST saves an active municipio of the departamento and returns it", async () => {
    vi.mocked(db.cliente.create).mockResolvedValue({ ...created, departamento: "Atlántico", municipio_id: "m-bq" } as never);

    const res = await POST(body({ departamento: "Atlántico", municipio_id: "m-bq" }));

    expect(res.status).toBe(201);
    const args = vi.mocked(db.cliente.create).mock.calls[0][0];
    expect(args.data.municipio_id).toBe("m-bq");
    expect(args.select).toMatchObject({ municipio_id: true });
    expect((await res.json()).cliente.municipio_id).toBe("m-bq");
  });

  it.each([
    ["of another departamento", { departamento: "Atlántico", municipio_id: "m-otro" }],
    ["suspended", { departamento: "Atlántico", municipio_id: "m-sus" }],
    ["without departamento", { municipio_id: "m-bq" }],
  ])("POST rejects a municipio %s with 400 VALIDATION_ERROR", async (_label, extra) => {
    const res = await POST(body(extra));

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      error: "El municipio no está en el catálogo o no pertenece al departamento del cliente.",
    });
    expect(db.cliente.create).not.toHaveBeenCalled();
  });

  it("POST without municipio keeps creating the client as before", async () => {
    vi.mocked(db.cliente.create).mockResolvedValue({ ...created, departamento: "Atlántico" } as never);

    const res = await POST(body({ departamento: "Atlántico" }));

    expect(res.status).toBe(201);
    expect(vi.mocked(db.cliente.create).mock.calls[0][0].data.municipio_id).toBeUndefined();
  });
});
