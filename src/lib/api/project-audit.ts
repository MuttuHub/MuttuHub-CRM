/**
 * Reader of the append-only change ledger for one project (REQ-AUD-04). It
 * mirrors the split `src/lib/api/projects.ts` uses for the projects API: the
 * query and the row -> DTO mapper live here, and the route only gates access
 * and wraps the result — so the SQL shape is unit-testable without a request.
 *
 * Two decisions this file owns, both documented because the columns invite the
 * wrong shortcut:
 *
 * 1. Ordering. `created_at` defaults to `now()`, which in Postgres is the
 *    *transaction* timestamp, not the statement's. The E-05 conversion writes
 *    both of a lote's rows (CONVERTIR oportunidad + CREAR proyecto) through one
 *    `logChanges` call, so the two rows carry the SAME instant. Ordering by
 *    `created_at` alone is therefore ambiguous (and would let a page boundary
 *    skip or repeat a row). The read adds `id` as a stable tiebreaker — the
 *    same composite order the v1 audit endpoint already uses
 *    (`src/app/api/v1/auditoria/route.ts`).
 *
 * 2. Bounded read + keyset pagination. The ledger is append-only and grows
 *    forever, so the reader caps each page at `PROJECT_AUDIT_LIMIT` rows,
 *    newest first, and reports whether another page exists through an opaque
 *    `nextCursor`. The cap is part of the OpenAPI description, never a silent
 *    truncation. The cursor encodes `{ created_at, id }` exactly so a page
 *    boundary on a shared `created_at` neither skips nor repeats a row.
 *
 * Actor names cannot come from a relation: `usuario_id` has no FK on purpose,
 * so the ledger survives a deleted user. The name is resolved in a SECOND
 * query over `usuario` by the distinct ids; an id with no surviving row maps to
 * `usuario_nombre: null` — no fabricated name and no crash.
 */

import type { AccionAuditoria, Prisma } from "@prisma/client";
import { db } from "@/lib/db";

/** Bounded page size: the ledger is append-only, so a read must never be unbounded. */
export const PROJECT_AUDIT_LIMIT = 100;

/** Columns the reader exposes; the route adds nothing on top of them. */
export const PROJECT_AUDIT_SELECT = {
  id: true,
  created_at: true,
  usuario_id: true,
  accion: true,
  entidad: true,
  entidad_id: true,
  campo: true,
  valor_anterior: true,
  valor_nuevo: true,
  lote_id: true,
} as const;

export type ProjectAuditRow = Prisma.AuditoriaCambioGetPayload<{
  select: typeof PROJECT_AUDIT_SELECT;
}>;

/**
 * Row -> JSON. `created_at` is the only reshaped value: the driver's `Date`
 * becomes an ISO string so the client never re-parses a driver object. The JSON
 * columns (`valor_anterior`/`valor_nuevo`) are handed back exactly as stored —
 * the ledger's payloads are not this reader's to reshape.
 */
export type ProjectAuditEntry = {
  id: string;
  created_at: string;
  usuario_id: string;
  usuario_nombre: string | null;
  accion: AccionAuditoria;
  entidad: string;
  entidad_id: string;
  campo: string | null;
  valor_anterior: unknown;
  valor_nuevo: unknown;
  lote_id: string | null;
  /** Names by id of the users the values refer to; absent when the row refers to none. */
  nombres_usuarios?: Record<string, string>;
};

/**
 * Deterministic order, newest first. The explicit `as const` keeps the literals
 * narrow so the array stays assignable to Prisma's order-by input.
 */
export const PROJECT_AUDIT_ORDER_BY = [
  { created_at: "desc" as const },
  { id: "desc" as const },
];

/** `where` of the history read: the project the caller may read. */
function projectAuditWhere(proyectoId: string): Prisma.AuditoriaCambioWhereInput {
  return { proyecto_id: proyectoId };
}

export function toProjectAuditEntry(
  row: ProjectAuditRow,
  usuarioNombre: string | null,
): ProjectAuditEntry {
  return {
    id: row.id,
    created_at: row.created_at.toISOString(),
    usuario_id: row.usuario_id,
    usuario_nombre: usuarioNombre,
    accion: row.accion,
    entidad: row.entidad,
    entidad_id: row.entidad_id,
    campo: row.campo,
    valor_anterior: row.valor_anterior,
    valor_nuevo: row.valor_nuevo,
    lote_id: row.lote_id,
  };
}

/** Users named inside the values of a row: both sides of a project responsable change and an added member. */
function usuariosCitados(
  row: Pick<ProjectAuditRow, "entidad" | "campo" | "valor_anterior" | "valor_nuevo">,
): string[] {
  const esId = (valor: unknown): valor is string => typeof valor === "string" && valor !== "";
  if (row.entidad === "proyecto" && row.campo === "responsable_id") {
    return [row.valor_anterior, row.valor_nuevo].filter(esId);
  }
  if (row.entidad === "proyecto_miembro") {
    const nuevo = row.valor_nuevo;
    if (typeof nuevo === "object" && nuevo !== null && !Array.isArray(nuevo)) {
      return [nuevo.usuario_id].filter(esId);
    }
  }
  return [];
}

/**
 * Names of the distinct actors of `rows` and of the users their values refer to, in one second query. The map simply
 * omits any id that no longer has a `usuario` row, which is what makes the
 * "no fabricated name" fallback possible at the mapper's call site.
 */
async function resolveProjectAuditUsers(
  rows: readonly ProjectAuditRow[],
): Promise<Map<string, string>> {
  const ids = [...new Set(rows.flatMap((row) => [row.usuario_id, ...usuariosCitados(row)]))];
  if (ids.length === 0) return new Map();

  const usuarios = await db.usuario.findMany({
    where: { id: { in: ids } },
    select: { id: true, nombre: true },
  });
  return new Map(usuarios.map((usuario) => [usuario.id, usuario.nombre]));
}

/**
 * Keyset position of the last row of a page: the `(created_at, id)` pair the
 * next page continues strictly after. Serialized as base64url JSON so the
 * transport stays opaque without a second encoding table.
 */
export type ProjectAuditCursor = {
  created_at: string;
  id: string;
};

export type ProjectAuditPage = {
  historial: ProjectAuditEntry[];
  nextCursor: string | null;
};

export function encodeProjectAuditCursor(row: { created_at: Date | string; id: string }): string {
  const created_at =
    typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString();
  return Buffer.from(JSON.stringify({ created_at, id: row.id }), "utf8").toString("base64url");
}

/** Reverse of `encodeProjectAuditCursor`, or null when the input is not a valid cursor. */
export function parseProjectAuditCursor(raw: string): ProjectAuditCursor | null {
  if (!raw) return null;
  try {
    const decoded = Buffer.from(raw, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(decoded);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const { created_at, id } = parsed as Record<string, unknown>;
    if (typeof created_at !== "string" || typeof id !== "string" || id === "") return null;
    if (Number.isNaN(new Date(created_at).getTime())) return null;
    return { created_at, id };
  } catch {
    return null;
  }
}

/** `where` of the history read: the project the caller may read, and the keyset boundary when paging. */
function projectAuditPageWhere(
  proyectoId: string,
  cursor?: ProjectAuditCursor | null,
): Prisma.AuditoriaCambioWhereInput {
  if (!cursor) return projectAuditWhere(proyectoId);
  const created_at = new Date(cursor.created_at);
  return {
    ...projectAuditWhere(proyectoId),
    OR: [
      { created_at: { lt: created_at } },
      { created_at, id: { lt: cursor.id } },
    ],
  };
}

/** Newest-first, capped history of one project with actor names resolved. */
export async function listProjectAudit(
  proyectoId: string,
  cursor?: ProjectAuditCursor | null,
): Promise<ProjectAuditPage> {
  const rows = await db.auditoriaCambio.findMany({
    where: projectAuditPageWhere(proyectoId, cursor),
    orderBy: PROJECT_AUDIT_ORDER_BY,
    take: PROJECT_AUDIT_LIMIT + 1,
    select: PROJECT_AUDIT_SELECT,
  });

  const hasMore = rows.length > PROJECT_AUDIT_LIMIT;
  const pageRows = hasMore ? rows.slice(0, PROJECT_AUDIT_LIMIT) : rows;
  const nombres = await resolveProjectAuditUsers(pageRows);
  const historial = pageRows.map((row) => {
    const entrada = toProjectAuditEntry(row, nombres.get(row.usuario_id) ?? null);
    const citados = usuariosCitados(row).flatMap((id) => {
      const nombre = nombres.get(id);
      return nombre === undefined ? [] : [[id, nombre] as const];
    });
    return citados.length > 0 ? { ...entrada, nombres_usuarios: Object.fromEntries(citados) } : entrada;
  });
  const nextCursor = hasMore
    ? encodeProjectAuditCursor(pageRows[pageRows.length - 1]!)
    : null;
  return { historial, nextCursor };
}
