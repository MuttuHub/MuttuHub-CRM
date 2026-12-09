// Server side of the S8 versions: the loader of the live project as a plain-data model and the
// atomic baseline approval (E-25). Pure rules live in `proyectos/versiones.ts` and
// `proyectos/linea-base.ts`; this file only reads rows, calls them and writes in ONE transaction.

import type { Prisma } from "@prisma/client";
import { apiError, RespuestaAbortada } from "@/lib/api/errors";
import { db } from "@/lib/db";
import { logChanges, type CambioInput } from "@/lib/api/audit-cambios";
import { lockProyecto } from "@/lib/api/presupuesto";
import { precondicionesLineaBase, type EntradaLineaBase } from "@/lib/proyectos/linea-base";
import { toCents } from "@/lib/proyectos/money";
import { pesoActividad } from "@/lib/proyectos/actividad";
import { buildSnapshot, type LiveProyecto, type Snapshot } from "@/lib/proyectos/versiones";
import { randomUUID } from "node:crypto";

export const BASELINE_YA_APROBADA_MESSAGE = "El proyecto ya tiene línea base aprobada.";
export const BASELINE_ESTADO_MESSAGE = "Solo se puede aprobar la línea base de un proyecto en Borrador.";
const BASELINE_PRECONDICIONES_MESSAGE = "La línea base no se puede aprobar: hay precondiciones sin cumplir.";

export type CargaProyecto = {
  /** Input of `precondicionesLineaBase`: always available, even for an incomplete draft. */
  entrada: EntradaLineaBase;
  /** The snapshot model; null while the project header is incomplete (no valor_total or dates). */
  live: LiveProyecto | null;
};

type Reader = Pick<
  Prisma.TransactionClient,
  "proyecto" | "lineaPresupuestal" | "programacionPeriodo" | "objetivo" | "actividad" | "entregable" | "indicador"
>;

const isoDate = (date: Date | null): string | null => (date ? date.toISOString().slice(0, 10) : null);

/**
 * Reads the live project (soft-deleted rows dropped) as the plain strings and numbers the pure
 * libs consume. Lines with A = 0 and no programming above $0 stay out of the snapshot (D6).
 * Call it under `lockProyecto` so the structure cannot change while it is read.
 */
export async function loadLiveProyecto(client: Reader, proyectoId: string): Promise<CargaProyecto> {
  const [proyecto, lineas, celdas, objetivos, actividades, entregables, indicadores] = await Promise.all([
    client.proyecto.findUniqueOrThrow({
      where: { id: proyectoId },
      select: {
        valor_total: true,
        fecha_inicio: true,
        fecha_fin: true,
        beneficiarios_meta: true,
        programacion_confirmada_at: true,
        // 3.14 T1: what a template can add or remove, by business code, for the v2 snapshot.
        lineas: { select: { principal: true, linea: { select: { codigo: true } } } },
        municipios: { select: { municipio: { select: { nombre: true, departamento: true } } } },
      },
    }),
    client.lineaPresupuestal.findMany({
      where: { proyecto_id: proyectoId },
      select: {
        id: true,
        rubro_id: true,
        monto_proyectado_cop: true,
        rubro: { select: { codigo: true, nombre: true, activo: true } },
        // T10: la actividad de la línea, para derivar la clave `ACT|RUBRO`.
        actividad: { select: { codigo: true } },
      },
    }),
    client.programacionPeriodo.findMany({
      where: { proyecto_id: proyectoId },
      select: { linea_id: true, periodo: true, valor: true },
    }),
    client.objetivo.findMany({
      where: { proyecto_id: proyectoId, deleted_at: null },
      select: { id: true, codigo: true, descripcion: true },
    }),
    client.actividad.findMany({
      where: { proyecto_id: proyectoId, deleted_at: null },
      select: { id: true, codigo: true, objetivo_id: true, nombre: true, semana_inicio: true, semana_fin: true, tipo: true },
    }),
    client.entregable.findMany({
      where: { proyecto_id: proyectoId, deleted_at: null },
      select: { codigo: true, actividad_id: true, descripcion: true, cantidad_meta: true, unidad: true },
    }),
    client.indicador.findMany({
      where: { proyecto_id: proyectoId, deleted_at: null },
      select: { codigo: true, objetivo_id: true, nombre: true, meta: true, unidad: true, linea_base: true },
    }),
  ]);

  const ZERO = BigInt(0);
  const codigoObjetivo = new Map(objetivos.map((o) => [o.id, o.codigo]));
  const codigoActividad = new Map(actividades.map((a) => [a.id, a.codigo]));
  const rubroDeLinea = new Map(lineas.map((l) => [l.id, l.rubro_id]));
  const celdasVivas = celdas.filter((c) => rubroDeLinea.has(c.linea_id));
  const conProgramacion = new Set(celdasVivas.filter((c) => toCents(c.valor) > ZERO).map((c) => c.linea_id));
  const lineasEnVersion = lineas.filter((l) => toCents(l.monto_proyectado_cop) > ZERO || conProgramacion.has(l.id));
  const enVersion = new Set(lineasEnVersion.map((l) => l.id));

  const valorTotal = proyecto.valor_total === null ? null : toCents(proyecto.valor_total);
  const fechaInicio = isoDate(proyecto.fecha_inicio);
  const fechaFin = isoDate(proyecto.fecha_fin);

  const entrada: EntradaLineaBase = {
    valorTotal,
    fechaInicio,
    fechaFin,
    beneficiariosMeta: proyecto.beneficiarios_meta,
    objetivos: objetivos.map((o) => ({ codigo: o.codigo })),
    actividades: actividades.map((a) => ({
      codigo: a.codigo,
      objetivoCodigo: a.objetivo_id ? codigoObjetivo.get(a.objetivo_id) ?? "" : "",
      tipo: a.tipo,
    })),
    entregables: entregables.map((e) => ({ codigo: e.codigo, actividadCodigo: codigoActividad.get(e.actividad_id) ?? "" })),
    // T11: the programming control is per line (a rubro can have one line per activity).
    lineas: lineas.map((l) => ({
      lineaId: l.id,
      actividadCodigo: l.actividad?.codigo ?? null,
      rubroId: l.rubro_id,
      nombre: l.rubro.nombre,
      asignado: toCents(l.monto_proyectado_cop),
      activo: l.rubro.activo,
    })),
    programacion: celdasVivas.map((c) => ({
      lineaId: c.linea_id,
      rubroId: rubroDeLinea.get(c.linea_id)!,
      periodo: c.periodo,
      valor: toCents(c.valor),
    })),
    programacionConfirmada: proyecto.programacion_confirmada_at !== null,
  };

  if (proyecto.valor_total === null || fechaInicio === null || fechaFin === null) {
    return { entrada, live: null };
  }

  // S5/T10: la clave de negocio se deriva. `ACT|RUBRO` si la línea tiene actividad, `RUBRO` si es
  // heredada; nula cuando el rubro no tiene código, que es el caso que `codigoRubro()` ya rechazaba.
  const codigoRubro = new Map(lineas.map((l) => [l.id, l.rubro.codigo]));
  const claveDeLinea = new Map(
    lineas.map((l) => [
      l.id,
      l.rubro.codigo === null ? null : l.actividad ? `${l.actividad.codigo}|${l.rubro.codigo}` : l.rubro.codigo,
    ]),
  );
  const live: LiveProyecto = {
    proyecto: {
      valor_total: proyecto.valor_total.toString(),
      fecha_inicio: fechaInicio,
      fecha_fin: fechaFin,
      beneficiarios_meta: proyecto.beneficiarios_meta,
    },
    presupuesto: lineasEnVersion.map((l) => ({
      rubro_codigo: l.rubro.codigo,
      codigo_linea: claveDeLinea.get(l.id) ?? null,
      rubro_nombre: l.rubro.nombre,
      asignado: l.monto_proyectado_cop.toString(),
    })),
    programacion: celdasVivas
      .filter((c) => enVersion.has(c.linea_id))
      .map((c) => ({
        rubro_codigo: codigoRubro.get(c.linea_id) ?? null,
        codigo_linea: claveDeLinea.get(c.linea_id) ?? null,
        periodo: c.periodo,
        valor: c.valor.toString(),
      })),
    actividades: actividades.map((a) => ({
      codigo: a.codigo,
      objetivo_codigo: a.objetivo_id ? codigoObjetivo.get(a.objetivo_id) ?? "" : "",
      nombre: a.nombre,
      semana_inicio: a.semana_inicio,
      semana_fin: a.semana_fin,
      peso: String(pesoActividad(a)),
    })),
    entregables: entregables.map((e) => ({
      codigo: e.codigo,
      actividad_codigo: codigoActividad.get(e.actividad_id) ?? "",
      descripcion: e.descripcion,
      cantidad_meta: e.cantidad_meta.toString(),
      unidad: e.unidad,
    })),
    indicadores: indicadores.map((i) => ({
      codigo: i.codigo,
      objetivo_codigo: codigoObjetivo.get(i.objetivo_id) ?? "",
      nombre: i.nombre,
      meta: i.meta.toString(),
      unidad: i.unidad,
      linea_base: i.linea_base === null ? null : i.linea_base.toString(),
    })),
    objetivos: objetivos.map((o) => ({ codigo: o.codigo, descripcion: o.descripcion })),
    lineas: proyecto.lineas.map((l) => ({ codigo: l.linea.codigo, principal: l.principal })),
    municipios: proyecto.municipios.map((m) => ({ nombre: m.municipio.nombre, departamento: m.municipio.departamento })),
  };
  return { entrada, live };
}

export type BaselineResult = {
  version: { id: string; numero: number; aprobado_at: string };
  proyecto: { id: string; estado: string };
};

/**
 * E-25 in ONE transaction (the caller's): lock the project row, re-read the structure under the
 * lock, check every REQ-VER-01 precondition, write v0 and move BORRADOR -> EN_EJECUCION with the
 * audit lote. Aborts with `RespuestaAbortada` (404/409) so the whole transaction rolls back.
 */
export async function aprobarLineaBase(
  tx: Prisma.TransactionClient,
  input: { proyectoId: string; usuarioId: string; loteId?: string },
): Promise<BaselineResult> {
  const bloqueado = await lockProyecto(tx, input.proyectoId);
  if (bloqueado.estado === "EN_EJECUCION") {
    throw new RespuestaAbortada(apiError(BASELINE_YA_APROBADA_MESSAGE, 409, "INVALID_STATE"));
  }
  if (bloqueado.estado !== "BORRADOR") {
    throw new RespuestaAbortada(apiError(BASELINE_ESTADO_MESSAGE, 409, "INVALID_STATE"));
  }

  const { entrada, live } = await loadLiveProyecto(tx, input.proyectoId);
  const fallas = precondicionesLineaBase(entrada);
  if (fallas.length > 0 || live === null) {
    throw new RespuestaAbortada(
      apiError(BASELINE_PRECONDICIONES_MESSAGE, 409, "INVALID_STATE", { precondiciones: fallas }),
    );
  }

  const version = await tx.versionProyecto.create({
    data: {
      proyecto_id: input.proyectoId,
      numero: 0,
      tipo: "LINEA_BASE",
      aprobado_por_id: input.usuarioId,
      snapshot: buildSnapshot(live) as unknown as Prisma.InputJsonValue,
    },
  });
  await tx.proyecto.update({ where: { id: input.proyectoId }, data: { estado: "EN_EJECUCION" } });

  const lote_id = input.loteId ?? randomUUID();
  const base = { usuario_id: input.usuarioId, proyecto_id: input.proyectoId, lote_id } as const;
  const cambios: CambioInput[] = [
    { ...base, accion: "APROBAR", entidad: "version", entidad_id: version.id, valor_nuevo: { numero: 0, tipo: "LINEA_BASE" } },
    {
      ...base,
      accion: "EDITAR",
      entidad: "proyecto",
      entidad_id: input.proyectoId,
      campo: "estado",
      valor_anterior: "BORRADOR",
      valor_nuevo: "EN_EJECUCION",
    },
  ];
  await logChanges(tx, cambios);

  return {
    version: { id: version.id, numero: 0, aprobado_at: version.aprobado_at.toISOString() },
    proyecto: { id: input.proyectoId, estado: "EN_EJECUCION" },
  };
}

// ---------------------------------------------------------------------------
// Reading versions (E-27)
// ---------------------------------------------------------------------------

export const VERSION_NO_EXISTE = "La versión no existe.";
export const VERSION_INVALIDA = "Versión no válida.";

/** A version token of a query/path: a non-negative integer or the literal `vigente`. */
export type TokenVersion = { tipo: "vigente" } | { tipo: "numero"; numero: number };

export function parseTokenVersion(raw: string, permiteVigente: boolean): TokenVersion | null {
  if (permiteVigente && raw === "vigente") return { tipo: "vigente" };
  if (/^\d{1,9}$/.test(raw)) return { tipo: "numero", numero: Number(raw) };
  return null;
}

/** The stored snapshot of a version (v1 before 3.14, v2 after); null when the project has no such version. */
export async function loadSnapshotVersion(proyectoId: string, numero: number): Promise<Snapshot | null> {
  const fila = await db.versionProyecto.findFirst({ where: { proyecto_id: proyectoId, numero }, select: { snapshot: true } });
  return fila ? (fila.snapshot as unknown as Snapshot) : null;
}

/** The vigente as a snapshot built from the live tables; null while the header is incomplete. */
export async function loadSnapshotVigente(proyectoId: string): Promise<Snapshot | null> {
  const { live } = await loadLiveProyecto(db, proyectoId);
  return live ? buildSnapshot(live) : null;
}

export const BASE_ORIGINAL_MESSAGE = "La versión original aún no existe.";
export const BASE_INVALIDA_MESSAGE = "La base no es válida. Usa vigente u original.";

export type BaseResuelta = { base: "vigente" } | { base: "original"; snapshot: Snapshot };

/**
 * `?base=vigente|original` of the financial sheet and the technical status: the live tables or the
 * frozen v0. An unknown value is a 400; `original` without a v0 is a 409 (a project not yet approved).
 */
export async function resolverBase(
  proyectoId: string,
  raw: string | null,
): Promise<{ ok: true; value: BaseResuelta } | { ok: false; response: Response }> {
  const base = raw ?? "vigente";
  if (base === "vigente") return { ok: true, value: { base: "vigente" } };
  if (base !== "original") return { ok: false, response: apiError(BASE_INVALIDA_MESSAGE, 400, "VALIDATION_ERROR") };
  const snapshot = await loadSnapshotVersion(proyectoId, 0);
  if (!snapshot) return { ok: false, response: apiError(BASE_ORIGINAL_MESSAGE, 409, "INVALID_STATE") };
  return { ok: true, value: { base: "original", snapshot } };
}
