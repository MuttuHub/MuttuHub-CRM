import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";

vi.mock("@/lib/supabase/server", () => ({
  requireApiUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    tarea: {
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
    },
    subtarea: {
      groupBy: vi.fn(),
    },
    usuario: {
      findFirst: vi.fn(),
    },
    cliente: {
      findFirst: vi.fn(),
    },
    oportunidad: {
      findFirst: vi.fn(),
    },
    proyecto: {
      findFirst: vi.fn(),
    },
  },
}));

vi.mock("@/lib/api/audit", () => ({ logAudit: vi.fn() }));

import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { logAudit } from "@/lib/api/audit";
import { buildTaskWhere, GET, POST } from "./route";

const gerencia = { id: "gerencia-1", rol: "GERENCIA" } as Usuario;
const colaborador = { id: "colab-1", rol: "COLABORADOR" } as Usuario;

function taskRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: overrides.id ?? "task-1",
    titulo: overrides.titulo ?? "Tarea uno",
    descripcion: overrides.descripcion ?? null,
    responsable_id: overrides.responsable_id ?? "colab-1",
    cliente_id: overrides.cliente_id ?? null,
    oportunidad_id: overrides.oportunidad_id ?? null,
    estado: overrides.estado ?? "POR_HACER",
    origen: overrides.origen ?? "KANBAN",
    prioridad: overrides.prioridad ?? null,
    fecha_entrega: overrides.fecha_entrega ?? null,
    etiquetas: overrides.etiquetas ?? [],
    motivo_bloqueo: overrides.motivo_bloqueo ?? null,
    created_at: new Date("2026-01-01"),
    updated_at: new Date("2026-01-01"),
    responsable: { nombre: overrides.responsable_nombre ?? "Colab Uno" },
    cliente: overrides.cliente_id
      ? { nombre: "Cliente Uno", responsable_id: overrides.cliente_responsable_id ?? "other-user" }
      : null,
    oportunidad: overrides.oportunidad_id
      ? { id: overrides.oportunidad_id, nombre: "Oportunidad Uno", fase: overrides.oportunidad_fase ?? "PROSPECCION", proyecto: overrides.proyecto ?? null }
      : null,
    _count: { comentarios: 0, subtareas: 0 },
  };
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({
    ok: true,
    usuario,
    supabaseUser: {} as never,
  });
}

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(db.subtarea.groupBy).mockResolvedValue([]);
  vi.mocked(db.tarea.count).mockResolvedValue(0);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("buildTaskWhere", () => {
  it("does not scope by responsable_id for a COLABORADOR (reading is global)", () => {
    const where = buildTaskWhere(
      { estado: undefined, origen: undefined, responsable: undefined, cliente: undefined, vencidas: false },
      colaborador,
    );

    expect(where.responsable_id).toBeUndefined();
  });
});

describe("GET /api/v1/tasks", () => {
  it("returns the task list for a full-access role without restricting scope", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow()] as never);
    vi.mocked(db.tarea.count).mockResolvedValue(1);

    const res = await GET(new Request("http://localhost/api/v1/tasks"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.total).toBe(1);
    expect(json.items[0]).toMatchObject({ id: "task-1", responsable_nombre: "Colab Uno" });
    const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.responsable_id).toBeUndefined();
  });

  // D3 (F7): a converted task links to its exact project through Oportunidad.proyecto (1:1 back-relation).
  describe("proyecto link (F7)", () => {
    it("selects the project id and code through the opportunity, in the same query", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow()] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      await GET(new Request("http://localhost/api/v1/tasks"));

      const select = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.select as {
        oportunidad: { select: { proyecto: { select: Record<string, boolean> } } };
      };
      expect(select.oportunidad.select.proyecto.select).toMatchObject({ id: true, codigo: true });
    });

    it("exposes proyecto { id, codigo } for a converted task and null otherwise", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([
        taskRow({ id: "t-conv", oportunidad_id: "op-1", oportunidad_fase: "EJECUCION", proyecto: { id: "p-1", codigo: "PRY-2026-001", deleted_at: null } }),
        taskRow({ id: "t-open", oportunidad_id: "op-2" }),
        taskRow({ id: "t-none" }),
        taskRow({ id: "t-del", oportunidad_id: "op-3", oportunidad_fase: "EJECUCION", proyecto: { id: "p-9", codigo: "PRY-2026-009", deleted_at: new Date("2026-02-01") } }),
      ] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(4);

      const json = await (await GET(new Request("http://localhost/api/v1/tasks"))).json();

      const byId = Object.fromEntries(json.items.map((i: { id: string }) => [i.id, i]));
      expect(byId["t-conv"].proyecto).toEqual({ id: "p-1", codigo: "PRY-2026-001" });
      expect(byId["t-open"].proyecto).toBeNull();
      expect(byId["t-none"].proyecto).toBeNull();
      expect(byId["t-del"].proyecto).toBeNull();
      expect(JSON.stringify(byId["t-conv"])).not.toContain("deleted_at");
    });
  });

  // PR 2 (Slice A): every task row carries `puede_editar` so the UI can gate
  // drag / destructive controls / edit fields without re-implementing the rule.
  // The flag is computed in the same Prisma `findMany` that loads the row, so
  // the select must surface `cliente.responsable_id` (no extra query).
  describe("puede_editar per row (PR 2)", () => {
    it("selects cliente.responsable_id in the same query that loads the row", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow()] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      await GET(new Request("http://localhost/api/v1/tasks"));

      const select = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.select as Record<string, unknown>;
      const clienteSelect = (select.cliente as { select: Record<string, unknown> }).select;
      expect(clienteSelect).toMatchObject({ nombre: true, responsable_id: true });
    });

    it("ADMINISTRADOR gets puede_editar: true for any task", async () => {
      authAs({ id: "admin-1", rol: "ADMINISTRADOR" } as Usuario);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ responsable_id: "other-user" })] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("GERENCIA gets puede_editar: true for any task", async () => {
      authAs({ id: "gerencia-1", rol: "GERENCIA" } as Usuario);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ responsable_id: "other-user" })] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COORDINADOR gets puede_editar: true for any task", async () => {
      authAs({ id: "coord-1", rol: "COORDINADOR" } as Usuario);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ responsable_id: "other-user" })] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COLABORADOR as task's responsable_id gets puede_editar: true", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ responsable_id: "colab-1" })] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COLABORADOR as the linked client's responsable (not task's) gets puede_editar: true", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findMany).mockResolvedValue([
        taskRow({ responsable_id: "other-user", cliente_id: "cli-1", cliente_responsable_id: "colab-1" }),
      ] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(true);
    });

    it("COLABORADOR with no relation to task or client gets puede_editar: false", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findMany).mockResolvedValue([
        taskRow({ responsable_id: "other-user", cliente_id: "cli-1", cliente_responsable_id: "another-user" }),
      ] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(false);
    });

    it("COLABORADOR with no linked client and not the responsable gets puede_editar: false", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ responsable_id: "other-user" })] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(1);

      const res = await GET(new Request("http://localhost/api/v1/tasks"));
      const json = await res.json();
      expect(json.items[0].puede_editar).toBe(false);
    });
  });

  it("does not scope a COLABORADOR — reading is global, no forced responsable_id", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findMany).mockResolvedValue([]);

    await GET(new Request("http://localhost/api/v1/tasks"));

    const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.responsable_id).toBeUndefined();
  });

  it("respects an explicit responsable filter for a COLABORADOR (any role can filter by any responsable)", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findMany).mockResolvedValue([]);

    await GET(new Request("http://localhost/api/v1/tasks?responsable=other-user"));

    const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.responsable_id).toBe("other-user");
  });

  it("does not force responsable_id for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findMany).mockResolvedValue([]);

    await GET(new Request("http://localhost/api/v1/tasks?responsable=other-user"));

    const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
    expect(where.responsable_id).toBe("other-user");
  });

  it("returns 400 for an invalid estado filter", async () => {
    authAs(gerencia);

    const res = await GET(new Request("http://localhost/api/v1/tasks?estado=NOT_REAL"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.findMany).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid origen filter", async () => {
    authAs(gerencia);

    const res = await GET(new Request("http://localhost/api/v1/tasks?origen=NOT_REAL"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns 400 for a limit over the 100 cap", async () => {
    authAs(gerencia);

    const res = await GET(new Request("http://localhost/api/v1/tasks?limit=101"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns 400 for an invalid page number", async () => {
    authAs(gerencia);

    const res = await GET(new Request("http://localhost/api/v1/tasks?page=0"));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("attaches subtotal_hechas from the groupBy aggregation", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ id: "task-1" })] as never);
    vi.mocked(db.tarea.count).mockResolvedValue(1);
    vi.mocked(db.subtarea.groupBy).mockResolvedValue([
      { tarea_id: "task-1", _count: { _all: 3 } },
    ] as never);

    const res = await GET(new Request("http://localhost/api/v1/tasks"));

    const json = await res.json();
    expect(json.items[0].subtotal_hechas).toBe(3);
  });

  // PR 6: priority / tag / delivery-date range move from the client to the
  // server (synthetic-rabin §"El tope de 100", global-task-board spec). Each
  // clause becomes a Prisma `where` key; the existing `vencidas` branch must
  // keep merging into the same `fecha_entrega` object without clobbering it.
  describe("server-side filters (PR 6)", () => {
    it("applies prioridad as a Prisma where clause", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([]);
      vi.mocked(db.tarea.count).mockResolvedValue(0);

      await GET(new Request("http://localhost/api/v1/tasks?prioridad=ALTA"));

      const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      expect(where.prioridad).toBe("ALTA");
    });

    it("applies etiqueta as `etiquetas: { has }` (array-contains)", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([]);
      vi.mocked(db.tarea.count).mockResolvedValue(0);

      await GET(new Request("http://localhost/api/v1/tasks?etiqueta=legal"));

      const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      expect(where.etiquetas).toEqual({ has: "legal" });
    });

    it("applies fecha_entrega_desde and fecha_entrega_hasta as a Prisma range", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([]);
      vi.mocked(db.tarea.count).mockResolvedValue(0);

      await GET(
        new Request(
          "http://localhost/api/v1/tasks?fecha_entrega_desde=2026-01-01&fecha_entrega_hasta=2026-01-31",
        ),
      );

      const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      const rango = where.fecha_entrega as { gte: Date; lte: Date };
      expect(rango).toBeDefined();
      expect(rango.gte).toBeInstanceOf(Date);
      expect(rango.lte).toBeInstanceOf(Date);
      // gte = start of "2026-01-01" (UTC midnight); lte = end of "2026-01-31"
      // (23:59:59.999 UTC) so same-day rows still match "hasta = today".
      expect(rango.gte.toISOString().slice(0, 10)).toBe("2026-01-01");
      expect(rango.lte.toISOString().slice(0, 10)).toBe("2026-01-31");
      expect(rango.lte.getUTCHours()).toBe(23);
    });

    it("merges fecha_entrega range with vencidas=true on the same object (no clobber, no AND)", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([]);
      vi.mocked(db.tarea.count).mockResolvedValue(0);

      await GET(
        new Request(
          "http://localhost/api/v1/tasks?vencidas=true&fecha_entrega_desde=2025-01-01&fecha_entrega_hasta=2025-12-31",
        ),
      );

      const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      // Single object with lt + gte + lte — the brief's "extend the object"
      // path. If this were an AND composition Prisma would reject duplicate
      // keys at the same level; the merged-object approach avoids it.
      const rango = where.fecha_entrega as { lt?: Date; gte?: Date; lte?: Date };
      expect(rango).toBeDefined();
      expect(rango.lt).toBeInstanceOf(Date);
      expect(rango.gte).toBeInstanceOf(Date);
      expect(rango.lte).toBeInstanceOf(Date);
      // Vencidas branch still keeps the open-state guard.
      expect(where.estado).toEqual({ notIn: ["COMPLETADA", "CANCELADA"] });
    });

    it("vencidas cuts at today's Bogotá day, so a task due today is not overdue", async () => {
      // 8 p. m. of December 30th in Bogotá: already the 31st in UTC.
      vi.useFakeTimers({ now: new Date("2026-12-31T01:00:00.000Z"), toFake: ["Date"] });
      try {
        authAs(gerencia);
        vi.mocked(db.tarea.findMany).mockResolvedValue([]);
        vi.mocked(db.tarea.count).mockResolvedValue(0);

        await GET(new Request("http://localhost/api/v1/tasks?vencidas=true"));

        const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
        expect(where.fecha_entrega).toEqual({ lt: new Date("2026-12-30T00:00:00.000Z") });
      } finally {
        vi.useRealTimers();
      }
    });

    it("includes the open-state guard for vencidas even when no range is given", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([]);
      vi.mocked(db.tarea.count).mockResolvedValue(0);

      await GET(new Request("http://localhost/api/v1/tasks?vencidas=true"));

      const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      expect(where.fecha_entrega).toEqual({ lt: expect.any(Date) });
      expect(where.estado).toEqual({ notIn: ["COMPLETADA", "CANCELADA"] });
    });

    it("returns 400 for an invalid prioridad value", async () => {
      authAs(gerencia);

      const res = await GET(new Request("http://localhost/api/v1/tasks?prioridad=NOT_REAL"));

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(db.tarea.findMany).not.toHaveBeenCalled();
    });

    it("returns 400 for an invalid fecha_entrega_desde (not YYYY-MM-DD)", async () => {
      authAs(gerencia);

      const res = await GET(
        new Request("http://localhost/api/v1/tasks?fecha_entrega_desde=not-a-date"),
      );

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
      expect(db.tarea.findMany).not.toHaveBeenCalled();
    });

    // D7: the `total` field is the count WITHOUT prioridad/etiqueta/
    // fecha_entrega_* — the "Mostrando N de M" banner is only honest about
    // truncation when those three clauses are absent from the count's where.
    it("computes total from a where that excludes prioridad / etiqueta / fecha_entrega_* (banner honesty)", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow()] as never);
      vi.mocked(db.tarea.count).mockResolvedValue(200);

      const res = await GET(
        new Request(
          "http://localhost/api/v1/tasks?prioridad=ALTA&etiqueta=legal&fecha_entrega_desde=2026-01-01",
        ),
      );

      const json = await res.json();
      expect(json.total).toBe(200);

      // The findMany uses the full filter (items are the page the user asked
      // for); the count's where must NOT carry those three keys, otherwise the
      // banner would lie ("Mostrando 1 de 1") instead of telling the truth
      // ("Mostrando 1 de 200").
      const findManyWhere = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      expect(findManyWhere.prioridad).toBe("ALTA");
      expect(findManyWhere.etiquetas).toEqual({ has: "legal" });
      expect(findManyWhere.fecha_entrega).toBeDefined();

      const countWhere = vi.mocked(db.tarea.count).mock.calls[0]![0]!.where as Record<string, unknown>;
      expect(countWhere.prioridad).toBeUndefined();
      expect(countWhere.etiquetas).toBeUndefined();
      expect(countWhere.fecha_entrega).toBeUndefined();
    });

    // opportunity-task-linking spec: GET /tasks?oportunidad_id=X returns only
    // tasks linked to that opportunity.
    it("filters by oportunidad_id", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findMany).mockResolvedValue([taskRow({ oportunidad_id: "op-1" })] as never);

      await GET(new Request("http://localhost/api/v1/tasks?oportunidad=op-1"));

      const where = vi.mocked(db.tarea.findMany).mock.calls[0]![0]!.where as Record<string, unknown>;
      expect(where.oportunidad_id).toBe("op-1");
    });
  });
});

describe("POST /api/v1/tasks", () => {
  it("creates a task with default estado/origen (happy path)", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(taskRow({ id: "task-new" }) as never);

    const res = await POST(postRequest({ titulo: "Tarea nueva", responsable_id: "colab-1" }));

    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.task).toMatchObject({ id: "task-new" });
    expect(db.tarea.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ estado: "POR_HACER", origen: "KANBAN" }),
      }),
    );
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ entidad: "tarea", entidad_id: "task-new", accion: "crear" }),
    );
  });

  it("forces the responsable to self when a COLABORADOR creates a task, ignoring the body's responsable_id", async () => {
    authAs(colaborador);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(taskRow({ id: "task-new" }) as never);

    const res = await POST(postRequest({ titulo: "Tarea nueva", responsable_id: "someone-else" }));

    expect(res.status).toBe(201);
    expect(db.usuario.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "colab-1", activo: true } }),
    );
    expect(db.tarea.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ responsable_id: "colab-1" }) }),
    );
  });

  // Phase 2 regression guard (opportunity-access-control spec): the
  // commercial gate on opportunities MUST NOT leak into execution tasks — a
  // COLABORADOR without gestiona_oportunidades keeps full read/write on
  // their own tasks.
  it("allows a COLABORADOR without gestiona_oportunidades to create their own execution task (regression guard)", async () => {
    authAs({ id: "colab-1", rol: "COLABORADOR", gestiona_oportunidades: false } as Usuario);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(taskRow({ id: "task-new" }) as never);

    const res = await POST(postRequest({ titulo: "Tarea de ejecución", responsable_id: "colab-1" }));

    expect(res.status).toBe(201);
  });

  // opportunity-task-linking spec, non-negotiable invariant (D1/D2): a task
  // whose oportunidad_id belongs to a different cliente_id is rejected — this
  // API check is defense in depth in front of the DB composite FK + CHECK.
  it("returns 400 when oportunidad_id belongs to a different cliente (cross-client invariant)", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ id: "cli-A" } as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "cli-B" } as never);

    const res = await POST(
      postRequest({
        titulo: "Tarea nueva",
        responsable_id: "colab-1",
        cliente_id: "cli-A",
        oportunidad_id: "op-1",
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("creates a task with a valid oportunidad_id matching cliente_id (happy path)", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ id: "cli-A" } as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "cli-A" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(
      taskRow({ id: "task-new", cliente_id: "cli-A", oportunidad_id: "op-1" }) as never,
    );

    const res = await POST(
      postRequest({
        titulo: "Tarea nueva",
        responsable_id: "colab-1",
        cliente_id: "cli-A",
        oportunidad_id: "op-1",
      }),
    );

    expect(res.status).toBe(201);
    expect(db.tarea.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ oportunidad_id: "op-1" }) }),
    );
  });

  it("returns 400 when titulo is missing", async () => {
    authAs(gerencia);

    const res = await POST(postRequest({ responsable_id: "colab-1" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("returns 400 when titulo exceeds the 200-char limit", async () => {
    authAs(gerencia);

    const res = await POST(postRequest({ titulo: "a".repeat(201), responsable_id: "colab-1" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns 400 when creating a BLOQUEADA task without motivo_bloqueo", async () => {
    authAs(gerencia);

    const res = await POST(
      postRequest({ titulo: "Tarea nueva", responsable_id: "colab-1", estado: "BLOQUEADA" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Indica un motivo para bloquear.",
    });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("creates a BLOQUEADA task when motivo_bloqueo is provided", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(
      taskRow({ id: "task-new", estado: "BLOQUEADA", motivo_bloqueo: "Esperando insumos" }) as never,
    );

    const res = await POST(
      postRequest({
        titulo: "Tarea nueva",
        responsable_id: "colab-1",
        estado: "BLOQUEADA",
        motivo_bloqueo: "Esperando insumos",
      }),
    );

    expect(res.status).toBe(201);
  });

  it("persists fecha_entrega on create and returns it in the response (QA audit finding #8)", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(
      taskRow({ id: "task-new", fecha_entrega: new Date("2026-12-31T00:00:00.000Z") }) as never,
    );

    const res = await POST(
      postRequest({
        titulo: "Tarea con fecha",
        responsable_id: "colab-1",
        fecha_entrega: "2026-12-31",
      }),
    );

    expect(res.status).toBe(201);
    expect(db.tarea.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ fecha_entrega: new Date("2026-12-31") }),
      }),
    );
    const json = await res.json();
    expect(json.task.fecha_entrega).toBe("2026-12-31T00:00:00.000Z");
  });

  it("returns 400 for an invalid fecha_entrega instead of silently dropping it", async () => {
    authAs(gerencia);

    const res = await POST(
      postRequest({ titulo: "Tarea nueva", responsable_id: "colab-1", fecha_entrega: "no-es-una-fecha" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("returns 400 when the chosen responsable does not exist or is inactive", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue(null);

    const res = await POST(postRequest({ titulo: "Tarea nueva", responsable_id: "ghost" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "El responsable no existe o está inactivo.",
    });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("returns 400 when cliente_id does not exist or was deleted", async () => {
    authAs(gerencia);
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(null);

    const res = await POST(
      postRequest({ titulo: "Tarea nueva", responsable_id: "colab-1", cliente_id: "no-existe" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });
});

// V2 (odd/tasks/producto-pendientes-2026-11.md, S2): a task created inside a project carries
// `proyecto_id`. The project must exist, not be deleted, be visible to the caller and, when the task
// also names an opportunity, be that opportunity's project.
describe("POST /api/v1/tasks with proyecto_id (V2)", () => {
  function proyecto(overrides: Partial<{ oportunidad_id: string | null; miembros: { id: string }[] }> = {}) {
    return { id: "p-1", oportunidad_id: null, miembros: [], ...overrides };
  }

  beforeEach(() => {
    vi.mocked(db.usuario.findFirst).mockResolvedValue({ id: "colab-1", nombre: "Colab Uno" } as never);
    vi.mocked(db.cliente.findFirst).mockResolvedValue({ id: "c-1" } as never);
    vi.mocked(db.tarea.create).mockResolvedValue(taskRow({ id: "task-new" }) as never);
  });

  it("stores proyecto_id when the project exists and the caller can see it", async () => {
    authAs(gerencia);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto() as never);

    const res = await POST(postRequest({ titulo: "En proyecto", responsable_id: "colab-1", proyecto_id: "p-1" }));

    expect(res.status).toBe(201);
    expect(db.proyecto.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "p-1", deleted_at: null } }),
    );
    expect(db.tarea.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ proyecto_id: "p-1" }) }),
    );
  });

  it("rejects a missing or deleted project with 400 VALIDATION_ERROR", async () => {
    authAs(gerencia);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(null);

    const res = await POST(postRequest({ titulo: "X", responsable_id: "colab-1", proyecto_id: "p-gone" }));

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "El proyecto no existe o fue eliminado.", code: "VALIDATION_ERROR" });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("rejects a project the caller cannot see with 403 FORBIDDEN", async () => {
    authAs(colaborador);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto({ miembros: [] }) as never);

    const res = await POST(postRequest({ titulo: "X", responsable_id: "colab-1", proyecto_id: "p-1" }));

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "No tienes acceso a ese proyecto.", code: "FORBIDDEN" });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("rejects a project that is not the task's opportunity's project with 400", async () => {
    authAs(gerencia);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "c-1" } as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(proyecto({ oportunidad_id: "op-other" }) as never);

    const res = await POST(
      postRequest({ titulo: "X", responsable_id: "colab-1", cliente_id: "c-1", oportunidad_id: "op-1", proyecto_id: "p-1" }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: "El proyecto no corresponde a la oportunidad de la tarea.",
      code: "VALIDATION_ERROR",
    });
    expect(db.tarea.create).not.toHaveBeenCalled();
  });

  it("still creates a task without proyecto_id and never reads projects", async () => {
    authAs(gerencia);

    const res = await POST(postRequest({ titulo: "Sin proyecto", responsable_id: "colab-1" }));

    expect(res.status).toBe(201);
    expect(db.proyecto.findFirst).not.toHaveBeenCalled();
    const data = vi.mocked(db.tarea.create).mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.proyecto_id).toBeUndefined();
  });
});
