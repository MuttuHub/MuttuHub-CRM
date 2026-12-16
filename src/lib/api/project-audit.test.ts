// Reader + mapper of the project change ledger (REQ-AUD-04). The two things
// this test pins are the ones a careless implementation gets wrong:
//
//   1. The deterministic order. The two rows of one lote share the transaction
//      `created_at`, so `id` is the documented tiebreaker.
//   2. The bounded page. The ledger is append-only; a read must cap at
//      PROJECT_AUDIT_LIMIT.
//
// The actor-name fallback is pinned here too: an `usuario_id` with no surviving
// `usuario` row maps to `usuario_nombre: null` (the column has no FK on
// purpose).

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  db: {
    auditoriaCambio: { findMany: vi.fn() },
    usuario: { findMany: vi.fn() },
  },
}));

import { db } from "@/lib/db";
import {
  PROJECT_AUDIT_LIMIT,
  PROJECT_AUDIT_ORDER_BY,
  PROJECT_AUDIT_SELECT,
  encodeProjectAuditCursor,
  listProjectAudit,
  parseProjectAuditCursor,
  toProjectAuditEntry,
  type ProjectAuditRow,
} from "./project-audit";

function row(overrides: Partial<ProjectAuditRow> = {}): ProjectAuditRow {
  return {
    id: "aud-1",
    created_at: new Date("2026-10-06T20:39:51.751Z"),
    usuario_id: "user-1",
    accion: "CONVERTIR",
    entidad: "oportunidad",
    entidad_id: "op-1",
    campo: null,
    valor_anterior: { fase: "PROSPECCION", fecha_adjudicacion: null },
    valor_nuevo: { fase: "EJECUCION" },
    lote_id: "lote-1",
    ...overrides,
  };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("toProjectAuditEntry", () => {
  it("returns the ISO instant, the resolved name and the JSON columns untouched", () => {
    const entrada = toProjectAuditEntry(row(), "Ana Pérez");

    expect(entrada).toEqual({
      id: "aud-1",
      created_at: "2026-10-06T20:39:51.751Z",
      usuario_id: "user-1",
      usuario_nombre: "Ana Pérez",
      accion: "CONVERTIR",
      entidad: "oportunidad",
      entidad_id: "op-1",
      campo: null,
      valor_anterior: { fase: "PROSPECCION", fecha_adjudicacion: null },
      valor_nuevo: { fase: "EJECUCION" },
      lote_id: "lote-1",
    });
  });

  it("keeps usuario_nombre null when the actor no longer exists", () => {
    expect(toProjectAuditEntry(row(), null).usuario_nombre).toBeNull();
  });
});

describe("project audit cursor", () => {
  it("encodes { created_at, id } as base64url JSON and parses it back", () => {
    const raw = encodeProjectAuditCursor({ created_at: new Date("2026-10-06T20:39:51.751Z"), id: "aud-1" });

    expect(JSON.parse(Buffer.from(raw, "base64url").toString("utf8"))).toEqual({
      created_at: "2026-10-06T20:39:51.751Z",
      id: "aud-1",
    });
    expect(parseProjectAuditCursor(raw)).toEqual({
      created_at: "2026-10-06T20:39:51.751Z",
      id: "aud-1",
    });
  });

  it("rejects unparseable, incomplete or invalid-date cursors", () => {
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

    expect(parseProjectAuditCursor("not-a-cursor")).toBeNull();
    expect(parseProjectAuditCursor("")).toBeNull();
    expect(parseProjectAuditCursor(encode({ id: "aud-1" }))).toBeNull();
    expect(parseProjectAuditCursor(encode({ created_at: "2026-10-06T20:39:51.751Z" }))).toBeNull();
    expect(parseProjectAuditCursor(encode({ created_at: "no-es-fecha", id: "aud-1" }))).toBeNull();
    expect(parseProjectAuditCursor(encode({ created_at: "2026-10-06T20:39:51.751Z", id: "" }))).toBeNull();
    expect(parseProjectAuditCursor(encode(["2026-10-06T20:39:51.751Z", "aud-1"]))).toBeNull();
  });
});

describe("listProjectAudit", () => {
  it("filters by proyecto_id and pages newest-first with the id tiebreaker", async () => {
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue([]);
    vi.mocked(db.usuario.findMany).mockResolvedValue([]);

    const page = await listProjectAudit("pry-1");

    expect(db.auditoriaCambio.findMany).toHaveBeenCalledWith({
      where: { proyecto_id: "pry-1" },
      orderBy: [
        { created_at: "desc" },
        { id: "desc" },
      ],
      take: PROJECT_AUDIT_LIMIT + 1,
      select: PROJECT_AUDIT_SELECT,
    });
    // The cap is the OpenAPI-documented bound, not a magic number in the route.
    expect(PROJECT_AUDIT_LIMIT).toBe(100);
    expect(PROJECT_AUDIT_ORDER_BY).toEqual([
      { created_at: "desc" },
      { id: "desc" },
    ]);
    expect(page).toEqual({ historial: [], nextCursor: null });
  });

  it("returns the first page capped at PROJECT_AUDIT_LIMIT with nextCursor from its last row", async () => {
    const rows = Array.from({ length: PROJECT_AUDIT_LIMIT + 1 }, (_, i) =>
      row({
        id: `aud-${String(i).padStart(3, "0")}`,
        created_at: new Date(Date.UTC(2026, 9, 6, 20, 39, 51, 751) - i * 1000),
      }),
    );
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue(rows as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([
      { id: "user-1", nombre: "Ana Pérez" },
    ] as never);

    const page = await listProjectAudit("pry-1");

    expect(page.historial).toHaveLength(PROJECT_AUDIT_LIMIT);
    expect(page.historial[0]!.id).toBe("aud-000");
    expect(page.historial[PROJECT_AUDIT_LIMIT - 1]!.id).toBe("aud-099");
    expect(page.nextCursor).not.toBeNull();
    expect(parseProjectAuditCursor(page.nextCursor!)).toEqual({
      created_at: rows[PROJECT_AUDIT_LIMIT - 1]!.created_at.toISOString(),
      id: rows[PROJECT_AUDIT_LIMIT - 1]!.id,
    });
  });

  it("returns nextCursor null on a last page with PROJECT_AUDIT_LIMIT rows or fewer", async () => {
    const rows = Array.from({ length: PROJECT_AUDIT_LIMIT }, (_, i) =>
      row({ id: `aud-${String(i).padStart(3, "0")}` }),
    );
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue(rows as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([] as never);

    const page = await listProjectAudit("pry-1");

    expect(page.historial).toHaveLength(PROJECT_AUDIT_LIMIT);
    expect(page.nextCursor).toBeNull();
  });

  it("continues strictly after the cursor in the same order on a next page", async () => {
    const cursor = {
      created_at: "2026-10-06T20:39:51.751Z",
      id: "aud-100",
    };
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue([
      row({ id: "aud-099", created_at: new Date(cursor.created_at) }),
    ] as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([] as never);

    const page = await listProjectAudit("pry-1", cursor);

    expect(db.auditoriaCambio.findMany).toHaveBeenCalledWith({
      where: {
        proyecto_id: "pry-1",
        OR: [
          { created_at: { lt: new Date(cursor.created_at) } },
          { created_at: new Date(cursor.created_at), id: { lt: cursor.id } },
        ],
      },
      orderBy: [
        { created_at: "desc" },
        { id: "desc" },
      ],
      take: PROJECT_AUDIT_LIMIT + 1,
      select: PROJECT_AUDIT_SELECT,
    });
    expect(page.historial.map((entry) => entry.id)).toEqual(["aud-099"]);
    expect(page.nextCursor).toBeNull();
  });

  it("breaks a created_at tie strictly by id after the cursor", async () => {
    const shared = "2026-10-06T20:39:51.751Z";
    const cursor = { created_at: shared, id: "aud-2" };
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue([
      row({ id: "aud-1", created_at: new Date(shared) }),
    ] as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([] as never);

    const page = await listProjectAudit("pry-1", cursor);

    const arg = vi.mocked(db.auditoriaCambio.findMany).mock.calls[0]![0]!;
    expect(arg.where).toEqual({
      proyecto_id: "pry-1",
      OR: [
        { created_at: { lt: new Date(shared) } },
        { created_at: new Date(shared), id: { lt: "aud-2" } },
      ],
    });
    // The equal-timestamp row with a smaller id is still reachable (not skipped by a created_at < only filter).
    expect(page.historial.map((entry) => entry.id)).toEqual(["aud-1"]);
  });

  it("resolves the distinct actor ids in a second query and maps every row", async () => {
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue([
      row({ id: "aud-1", usuario_id: "user-1" }),
      row({ id: "aud-2", usuario_id: "user-2", entidad: "proyecto", accion: "CREAR" }),
      row({ id: "aud-3", usuario_id: "user-1" }),
    ] as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([
      { id: "user-1", nombre: "Ana Pérez" },
      { id: "user-2", nombre: "Laura Gómez" },
    ] as never);

    const { historial } = await listProjectAudit("pry-1");

    expect(db.usuario.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["user-1", "user-2"] } },
      select: { id: true, nombre: true },
    });
    expect(historial.map((entry) => entry.usuario_nombre)).toEqual([
      "Ana Pérez",
      "Laura Gómez",
      "Ana Pérez",
    ]);
  });

  it("degrades honestly when an actor was deleted instead of crashing", async () => {
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue([
      row({ id: "aud-1", usuario_id: "user-borrado" }),
    ] as never);
    vi.mocked(db.usuario.findMany).mockResolvedValue([] as never);

    const { historial } = await listProjectAudit("pry-1");

    expect(historial).toHaveLength(1);
    expect(historial[0]!.usuario_nombre).toBeNull();
    expect(historial[0]!.usuario_id).toBe("user-borrado");
  });

  it("does not run the actor query when the project has no rows", async () => {
    vi.mocked(db.auditoriaCambio.findMany).mockResolvedValue([] as never);

    await expect(listProjectAudit("pry-1")).resolves.toEqual({ historial: [], nextCursor: null });
    expect(db.usuario.findMany).not.toHaveBeenCalled();
  });
});
