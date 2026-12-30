import { afterEach, describe, expect, it, vi } from "vitest";
import type { Usuario } from "@prisma/client";

vi.mock("@/lib/supabase/server", () => ({
  requireApiUser: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    tarea: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    comentarioTarea: {
      findMany: vi.fn(),
    },
    usuario: {
      findMany: vi.fn(),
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
import { DELETE, GET, PATCH } from "./route";

const gerencia = { id: "gerencia-1", rol: "GERENCIA" } as Usuario;
const colaborador = { id: "colab-1", rol: "COLABORADOR" } as Usuario;

const routeContext = { params: Promise.resolve({ id: "task-1" }) };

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
    responsable: { nombre: "Colab Uno" },
    cliente: overrides.cliente_id
      ? { nombre: "Cliente Uno", responsable_id: overrides.cliente_responsable_id ?? "other-user" }
      : null,
    oportunidad: overrides.oportunidad_id
      ? { id: overrides.oportunidad_id, nombre: "Oportunidad Uno", fase: overrides.oportunidad_fase ?? "PROSPECCION" }
      : null,
    _count: { comentarios: 0, subtareas: 0 },
  };
}

/** getTaskForWrite's findFirst select shape (includes cliente.responsable_id). */
function writeTareaRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "task-1",
    responsable_id: overrides.responsable_id ?? "colab-1",
    cliente_id: overrides.cliente_id ?? null,
    oportunidad_id: overrides.oportunidad_id ?? null,
    proyecto_id: overrides.proyecto_id ?? null,
    estado: overrides.estado ?? "POR_HACER",
    motivo_bloqueo: overrides.motivo_bloqueo ?? null,
    cliente: overrides.clienteResponsableId
      ? { responsable_id: overrides.clienteResponsableId }
      : null,
  };
}

function authAs(usuario: Usuario) {
  vi.mocked(requireApiUser).mockResolvedValue({
    ok: true,
    usuario,
    supabaseUser: {} as never,
  });
}

function patchRequest(body: unknown): Request {
  return new Request("http://localhost/api/v1/tasks/task-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/v1/tasks/:id", () => {
  it("looks the task up without a responsable filter: a COLABORADOR reads any task, read-only", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1", responsable_id: "other-user", cliente: null } as never);
    vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow({ responsable_id: "other-user" }) as never);
    vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([]);

    const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(200);
    expect(vi.mocked(db.tarea.findFirst).mock.calls[0][0]!.where).toEqual({ id: "task-1", deleted_at: null });
    expect((await res.json()).task).toMatchObject({ id: "task-1", puede_editar: false });
  });

  it("returns 404 for a missing or deleted task", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(null);

    const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("returns the task for a COLABORADOR who is the responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
    vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow() as never);
    vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([]);

    const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.task).toMatchObject({ id: "task-1" });
  });

  it("returns any task for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
    vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow() as never);
    vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([]);

    const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(200);
  });

  it("returns the comment thread ascending with author names joined", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
    vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow() as never);
    vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([
      { id: "c-1", autor_id: "user-9", texto: "Primero", created_at: new Date("2026-01-01") },
    ] as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([{ id: "user-9", nombre: "Ana" }] as never);

    const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    const json = await res.json();
    expect(json.task.comentarios).toEqual([
      expect.objectContaining({ id: "c-1", autor_nombre: "Ana" }),
    ]);
  });

  // PR 2 (Slice A): task detail emits `puede_editar` per task and inherits it
  // onto every embedded comentario. Sub-entities belong to one task — the
  // parent's flag is the single source of truth (no recompute per sub-row).
  describe("puede_editar (PR 2)", () => {
    it("emits puede_editar: true for a GERENCIA caller on any task", async () => {
      authAs(gerencia);
      vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
      vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow({ responsable_id: "other-user" }) as never);
      vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([]);

      const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);
      const json = await res.json();
      expect(json.task.puede_editar).toBe(true);
    });

    it("emits puede_editar: true for a COLABORADOR who is the task's responsable", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
      vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow({ responsable_id: "colab-1" }) as never);
      vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([]);

      const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);
      const json = await res.json();
      expect(json.task.puede_editar).toBe(true);
    });

    it("emits puede_editar: false for a COLABORADOR with no relation", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
      vi.mocked(db.tarea.findUnique).mockResolvedValue(
        taskRow({ responsable_id: "other-user", cliente_id: "cli-1", cliente_responsable_id: "another-user" }) as never,
      );
      vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([]);

      const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);
      const json = await res.json();
      expect(json.task.puede_editar).toBe(false);
    });

    it("embedded comentarios inherit puede_editar from the parent task (false)", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
      vi.mocked(db.tarea.findUnique).mockResolvedValue(
        taskRow({ responsable_id: "other-user", cliente_id: "cli-1", cliente_responsable_id: "another-user" }) as never,
      );
      vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([
        { id: "c-1", autor_id: "user-9", texto: "Primero", created_at: new Date("2026-01-01") },
        { id: "c-2", autor_id: "colab-1", texto: "Segundo", created_at: new Date("2026-01-02") },
      ] as never);
      vi.mocked(db.usuario.findMany).mockResolvedValue([
        { id: "user-9", nombre: "Ana" },
        { id: "colab-1", nombre: "Colab Uno" },
      ] as never);

      const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);
      const json = await res.json();
      expect(json.task.puede_editar).toBe(false);
      for (const c of json.task.comentarios) {
        expect(c.puede_editar).toBe(false);
      }
    });

    it("embedded comentarios inherit puede_editar from the parent task (true)", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findFirst).mockResolvedValue({ id: "task-1" } as never);
      vi.mocked(db.tarea.findUnique).mockResolvedValue(taskRow({ responsable_id: "colab-1" }) as never);
      vi.mocked(db.comentarioTarea.findMany).mockResolvedValue([
        { id: "c-1", autor_id: "user-9", texto: "Primero", created_at: new Date("2026-01-01") },
      ] as never);
      vi.mocked(db.usuario.findMany).mockResolvedValue([{ id: "user-9", nombre: "Ana" }] as never);

      const res = await GET(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);
      const json = await res.json();
      expect(json.task.puede_editar).toBe(true);
      for (const c of json.task.comentarios) {
        expect(c.puede_editar).toBe(true);
      }
    });
  });
});

describe("PATCH /api/v1/tasks/:id", () => {
  it("returns 400 for an empty body (schema requires at least one field)", async () => {
    authAs(gerencia);

    const res = await PATCH(patchRequest({}), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("returns 400 for an invalid estado value", async () => {
    authAs(gerencia);

    const res = await PATCH(patchRequest({ estado: "NOT_REAL" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("returns 403 for a COLABORADOR who is neither the task's nor the client's responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(
      writeTareaRow({ responsable_id: "other-user", clienteResponsableId: "other-user" }) as never,
    );

    const res = await PATCH(patchRequest({ titulo: "Nuevo título" }), routeContext);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the task does not exist", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(null);

    const res = await PATCH(patchRequest({ titulo: "Nuevo título" }), routeContext);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("allows a COLABORADOR who is the task's responsable to update it", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ responsable_id: "colab-1" }) as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow({ titulo: "Nuevo título" }) as never);

    const res = await PATCH(patchRequest({ titulo: "Nuevo título" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.tarea.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "task-1" }, data: { titulo: "Nuevo título" } }),
    );
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ entidad: "tarea", entidad_id: "task-1", accion: "editar" }),
    );
  });

  it("allows a COLABORADOR who is the linked client's responsable (but not the task's) to update it", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(
      writeTareaRow({ responsable_id: "other-user", clienteResponsableId: "colab-1" }) as never,
    );
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow({ titulo: "Nuevo título" }) as never);

    const res = await PATCH(patchRequest({ titulo: "Nuevo título" }), routeContext);

    expect(res.status).toBe(200);
  });

  it("allows a full-access role to update any task", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ responsable_id: "other-user" }) as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow({ titulo: "Nuevo título" }) as never);

    const res = await PATCH(patchRequest({ titulo: "Nuevo título" }), routeContext);

    expect(res.status).toBe(200);
  });

  // opportunity-task-linking spec, non-negotiable invariant (D1/D2): same
  // cross-client rejection as POST, applied on PATCH — using the task's
  // existing cliente_id when the body does not change it.
  it("returns 400 when oportunidad_id belongs to a different cliente (cross-client invariant)", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ cliente_id: "cli-A" }) as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "cli-B" } as never);

    const res = await PATCH(patchRequest({ oportunidad_id: "op-1" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("allows updating oportunidad_id when it matches the task's cliente_id", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ cliente_id: "cli-A" }) as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "cli-A" } as never);
    vi.mocked(db.tarea.update).mockResolvedValue(
      taskRow({ cliente_id: "cli-A", oportunidad_id: "op-1" }) as never,
    );

    const res = await PATCH(patchRequest({ oportunidad_id: "op-1" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.tarea.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ oportunidad_id: "op-1" }) }),
    );
  });

  it("returns 400 when moving to BLOQUEADA without a motivo_bloqueo", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ motivo_bloqueo: null }) as never);

    const res = await PATCH(patchRequest({ estado: "BLOQUEADA" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      error: "Indica un motivo para bloquear.",
    });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("returns 400 when the new responsable does not exist or is inactive", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow() as never);
    vi.mocked(db.usuario.findFirst).mockResolvedValue(null);

    const res = await PATCH(patchRequest({ responsable_id: "ghost" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("returns 400 when cliente_id does not exist or was deleted", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow() as never);
    vi.mocked(db.cliente.findFirst).mockResolvedValue(null);

    const res = await PATCH(patchRequest({ cliente_id: "no-existe" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  // PR 2 (Slice A): server is the authority on `puede_editar`. Even if the
  // client tries to spoof the flag in the body, getTaskForWrite must
  // re-evaluate and reject. This is the regression sentinel that prevents a
  // future change where the UI flag is trusted.
  describe("puede_editar is output-only (PR 2)", () => {
    it("returns 403 for a COLABORADOR who spoofs puede_editar: true on a foreign task", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findFirst).mockResolvedValue(
        writeTareaRow({ responsable_id: "other-user", clienteResponsableId: "another-user" }) as never,
      );

      const res = await PATCH(patchRequest({ titulo: "Spoof", puede_editar: true }), routeContext);

      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
      expect(db.tarea.update).not.toHaveBeenCalled();
    });

    it("ignores puede_editar: false in the body for the COLABORADOR's own task (flag is output-only)", async () => {
      authAs(colaborador);
      vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ responsable_id: "colab-1" }) as never);
      vi.mocked(db.tarea.update).mockResolvedValue(taskRow({ titulo: "Nuevo" }) as never);

      const res = await PATCH(patchRequest({ titulo: "Nuevo", puede_editar: false }), routeContext);

      expect(res.status).toBe(200);
      expect(db.tarea.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ titulo: "Nuevo" }),
        }),
      );
    });
  });
});

describe("DELETE /api/v1/tasks/:id", () => {
  it("returns 403 for a COLABORADOR who is neither the task's nor the client's responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ responsable_id: "other-user" }) as never);

    const res = await DELETE(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the task does not exist", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(null);

    const res = await DELETE(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
  });

  it("soft-deletes the task (204) for a COLABORADOR who is the responsable", async () => {
    authAs(colaborador);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ responsable_id: "colab-1" }) as never);
    vi.mocked(db.tarea.update).mockResolvedValue({} as never);

    const res = await DELETE(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(204);
    expect(db.tarea.update).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: { deleted_at: expect.any(Date) },
    });
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ entidad: "tarea", entidad_id: "task-1", accion: "eliminar" }),
    );
  });

  it("soft-deletes any task (204) for a full-access role", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ responsable_id: "other-user" }) as never);
    vi.mocked(db.tarea.update).mockResolvedValue({} as never);

    const res = await DELETE(new Request("http://localhost/api/v1/tasks/task-1"), routeContext);

    expect(res.status).toBe(204);
  });
});

// V2 (odd/tasks/producto-pendientes-2026-11.md, S2): PATCH accepts `proyecto_id` under the same rules
// as POST, and keeps the consistency rule when only the opportunity changes.
describe("PATCH /api/v1/tasks/:id with proyecto_id (V2)", () => {
  it("stores a visible project", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow() as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue({ id: "p-1", oportunidad_id: null, miembros: [] } as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ proyecto_id: "p-1" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.tarea.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ proyecto_id: "p-1" }) }),
    );
  });

  it("rejects a missing or deleted project with 400", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow() as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue(null);

    const res = await PATCH(patchRequest({ proyecto_id: "p-gone" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "El proyecto no existe o fue eliminado.", code: "VALIDATION_ERROR" });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  // 3.10: a task with its own project keeps it. The project only follows the opportunity when the task has none,
  // and an implicit opportunity change that does not match the task's project is refused.
  it("re-links a task when the caller moves it and names the new opportunity's project", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(
      writeTareaRow({ cliente_id: "c-1", oportunidad_id: "op-1", proyecto_id: "p-1" }) as never,
    );
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "c-1" } as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue({ id: "p-2", oportunidad_id: "op-2", miembros: [] } as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ oportunidad_id: "op-2", proyecto_id: "p-2" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.tarea.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ oportunidad_id: "op-2", proyecto_id: "p-2" }) }),
    );
  });

  it("refuses an implicit opportunity change when the task's own project is not that opportunity's project", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ cliente_id: "c-1", proyecto_id: "p-1" }) as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "c-1" } as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue({ id: "p-2" } as never);

    const res = await PATCH(patchRequest({ oportunidad_id: "op-2" }), routeContext);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: "El proyecto no corresponde a la oportunidad de la tarea.",
      code: "VALIDATION_ERROR",
    });
    expect(db.tarea.update).not.toHaveBeenCalled();
  });

  it("keeps the task's own project when the new opportunity is its project's opportunity", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ cliente_id: "c-1", proyecto_id: "p-1" }) as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "c-1" } as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue({ id: "p-1" } as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ oportunidad_id: "op-2" }), routeContext);

    expect(res.status).toBe(200);
    const data = vi.mocked(db.tarea.update).mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.oportunidad_id).toBe("op-2");
    expect(data).not.toHaveProperty("proyecto_id");
  });

  it("drops the project link only when the caller sends proyecto_id null with the new opportunity", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(
      writeTareaRow({ cliente_id: "c-1", oportunidad_id: "op-1", proyecto_id: "p-1" }) as never,
    );
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "c-1" } as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ oportunidad_id: "op-2", proyecto_id: null }), routeContext);

    expect(res.status).toBe(200);
    expect(db.proyecto.findFirst).not.toHaveBeenCalled();
    expect(db.tarea.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ oportunidad_id: "op-2", proyecto_id: null }) }),
    );
  });

  it("joins the project when an unlinked task is linked to an already-converted opportunity", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow({ cliente_id: "c-1" }) as never);
    vi.mocked(db.oportunidad.findFirst).mockResolvedValue({ cliente_id: "c-1" } as never);
    vi.mocked(db.proyecto.findFirst).mockResolvedValue({ id: "p-9" } as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ oportunidad_id: "op-9" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.tarea.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ oportunidad_id: "op-9", proyecto_id: "p-9" }) }),
    );
  });

  it("keeps the task's own project when the task's opportunity is removed", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(
      writeTareaRow({ cliente_id: "c-1", oportunidad_id: "op-1", proyecto_id: "p-1" }) as never,
    );
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ oportunidad_id: null }), routeContext);

    expect(res.status).toBe(200);
    const data = vi.mocked(db.tarea.update).mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data.oportunidad_id).toBeNull();
    expect(data).not.toHaveProperty("proyecto_id");
  });

  it("still updates a task without touching projects when proyecto_id is absent", async () => {
    authAs(gerencia);
    vi.mocked(db.tarea.findFirst).mockResolvedValue(writeTareaRow() as never);
    vi.mocked(db.tarea.update).mockResolvedValue(taskRow() as never);

    const res = await PATCH(patchRequest({ titulo: "Otro" }), routeContext);

    expect(res.status).toBe(200);
    expect(db.proyecto.findFirst).not.toHaveBeenCalled();
    const data = vi.mocked(db.tarea.update).mock.calls[0]![0]!.data as Record<string, unknown>;
    expect(data).not.toHaveProperty("proyecto_id");
  });
});
