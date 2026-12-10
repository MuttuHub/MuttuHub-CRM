// Server layer of the S7 Excel template (E-23 download, E-24 import).
//
// The pure pieces (generate, parse, validate, plan) live in
// `src/lib/proyectos/plantilla/`; this module is the only one that touches the
// database or the zip container:
//
//   - `cargarPlantillaInput` — the project's current state as a template input
//     (download -> edit -> import is the edit loop);
//   - `cargarContexto` / `cargarExistente` / `contarFusion` — the catalogs the validators
//     resolve against, the project's live structure a re-import merges into, and what an
//     import would create / update / keep (`contarReemplazo` stays for the PO structure import);
//   - `inspeccionarZip` — the zip-bomb guard that runs before `exceljs` sees the bytes;
//   - `importarPlantilla` — the atomic writer. It runs inside the caller's single
//     transaction, merges the plan into the live structure by code (same lock as the
//     S3/S5 routes; odd/tasks/reimportar-plantilla.md) and logs ONE audit lote.
//
// The routes write inline and this module deliberately does not refactor them.

import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { Prisma } from "@prisma/client";
import { apiError } from "@/lib/api/errors";
import { logChanges, diffFields, type CambioInput } from "@/lib/api/audit-cambios";
import {
  RespuestaAbortada,
  decimalFromCents,
  deshabilitadoEnProyecto,
  estaDeshabilitado,
  fijarValorTotal,
  limpiarConfirmacion,
  lockProyectoBorrador,
  PROYECTO_NO_EXISTE,
} from "@/lib/api/presupuesto";
import { aliadosActivos, diffLineas, diffMunicipios } from "@/lib/api/projects";
import { diferenciaValor, isoDate } from "@/lib/proyectos/proyecto-general";
import { fromCents, sumCents, toCents, type Cents } from "@/lib/proyectos/money";
import { programacionDelPlan } from "@/lib/proyectos/programacion-propuesta";
import type { PlantillaInput } from "@/lib/proyectos/plantilla/generate";
import type { PlanImportacion } from "@/lib/proyectos/plantilla/mapear";
import type { ContextoValidacion, EstructuraExistente } from "@/lib/proyectos/plantilla/validate";
import {
  claveCodigo,
  fusionarEstructura,
  type ActividadViva,
  type EntregableVivo,
  type EstructuraViva,
  type Fusion,
  type FusionTabla,
  type IndicadorVivo,
  type ObjetivoVivo,
} from "@/lib/proyectos/plantilla/fusion";
import { rechazoPorRubroDeshabilitado } from "./rubros-proyecto";
import { ALIADOS_ACTIVOS_COUNT, etiquetaClienteProyecto } from "@/lib/proyectos/posicion-propia";

/** Zip guard limits (a template is a few dozen KB; the 4 MB upload cap binds first). */
export const ZIP_MAX_ENTRADAS = 200;
export const ZIP_MAX_DESCOMPRIMIDO = 50 * 1024 * 1024;

export const HISTORIAL_MESSAGE =
  "El proyecto ya tiene avances, mediciones o registros de beneficiarios: no se puede reemplazar su estructura.";

/**
 * True when the buffer is a zip whose central directory looks like a normal
 * workbook: at most `ZIP_MAX_ENTRADAS` entries and `ZIP_MAX_DESCOMPRIMIDO` bytes
 * once inflated. Only the directory is read; nothing is decompressed here.
 */
export async function inspeccionarZip(buffer: Buffer): Promise<boolean> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    let entradas = 0;
    let total = 0;
    for (const entrada of Object.values(zip.files)) {
      entradas += 1;
      if (entradas > ZIP_MAX_ENTRADAS) return false;
      if (entrada.dir) continue;
      const tamano = (entrada as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize;
      if (typeof tamano !== "number") return false;
      total += tamano;
      if (total > ZIP_MAX_DESCOMPRIMIDO) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export type ResumenImportacion = {
  objetivos: number;
  actividades: number;
  entregables: number;
  indicadores: number;
  /** Budget lines (activity + rubro) above $0. The key keeps its pre-T11 name for the client. */
  rubros: number;
  /** Always 0 since T11 (S4): the template no longer carries programming. Kept for the client. */
  celdas_programacion: number;
};

/** What an import creates, read off the plan. */
export function resumenDePlan(plan: PlanImportacion): ResumenImportacion {
  const cero = BigInt(0);
  return {
    objetivos: plan.objetivos.length,
    actividades: plan.actividades.length,
    entregables: plan.entregables.length,
    indicadores: plan.indicadores.length,
    rubros: plan.presupuesto.filter((linea) => linea.cents > cero).length,
    // T13 S1: the cells the system proposes (a re-import keeps a line whose programming already sums it).
    celdas_programacion: [...programacionDelPlan(plan).values()].reduce((total, celdas) => total + celdas.length, 0),
  };
}

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

type ContextoReader = Pick<
  Prisma.TransactionClient,
  "proyecto" | "rubro" | "lineaEstrategicaCatalogo" | "municipio" | "usuario"
>;

/** The catalogs and the project identity a workbook is validated against. */
export async function cargarContexto(client: ContextoReader, proyectoId: string): Promise<ContextoValidacion> {
  const proyecto = await client.proyecto.findFirst({
    where: { id: proyectoId, deleted_at: null },
    select: { codigo: true, estado: true },
  });
  if (!proyecto) throw new RespuestaAbortada(apiError(PROYECTO_NO_EXISTE, 404, "NOT_FOUND"));

  const [rubros, lineas, municipios, usuarios] = await Promise.all([
    client.rubro.findMany({
      where: { codigo: { not: null } },
      select: { codigo: true, nombre: true, activo: true, deshabilitado_en: deshabilitadoEnProyecto(proyectoId) },
    }),
    client.lineaEstrategicaCatalogo.findMany({ select: { id: true, codigo: true, nombre: true, activo: true } }),
    client.municipio.findMany({
      select: { id: true, nombre: true, departamento: true, codigo_dane: true, activo: true },
    }),
    client.usuario.findMany({ where: { activo: true }, select: { id: true, email: true } }),
  ]);

  return {
    proyecto: { codigo: proyecto.codigo, estado: proyecto.estado },
    // B6: V-11 refuses money on a rubro disabled for this project, so the dry run reports it too.
    rubros: rubros.map((rubro) => ({
      codigo: rubro.codigo as string,
      nombre: rubro.nombre,
      activo: rubro.activo,
      deshabilitado: estaDeshabilitado(rubro),
    })),
    lineas,
    municipios: municipios.map((municipio) => ({
      id: municipio.id,
      nombre: municipio.nombre,
      departamento: municipio.departamento,
      codigoDane: municipio.codigo_dane,
      activo: municipio.activo,
    })),
    usuarios,
  };
}

type ConteoReader = Pick<Prisma.TransactionClient, "objetivo" | "actividad" | "entregable" | "indicador">;

export type ConteoReemplazo = { objetivos: number; actividades: number; entregables: number; indicadores: number };

/** Live rows the PO structure import would soft-delete (its dry run reports them as "se reemplazará"). */
export async function contarReemplazo(client: ConteoReader, proyectoId: string): Promise<ConteoReemplazo> {
  const where = { proyecto_id: proyectoId, deleted_at: null };
  const [objetivos, actividades, entregables, indicadores] = await Promise.all([
    client.objetivo.count({ where }),
    client.actividad.count({ where }),
    client.entregable.count({ where }),
    client.indicador.count({ where }),
  ]);
  return { objetivos, actividades, entregables, indicadores };
}

type PlantillaReader = Pick<
  Prisma.TransactionClient,
  | "proyecto"
  | "objetivo"
  | "actividad"
  | "entregable"
  | "indicador"
  | "lineaPresupuestal"
  | "rubro"
  | "lineaEstrategicaCatalogo"
  | "municipio"
>;

/** The project's current state as a template input, so the download is prefilled. */
export async function cargarPlantillaInput(client: PlantillaReader, proyectoId: string): Promise<PlantillaInput> {
  const proyecto = await client.proyecto.findFirst({
    where: { id: proyectoId, deleted_at: null },
    select: {
      codigo: true,
      fecha_inicio: true,
      fecha_fin: true,
      valor_total: true,
      beneficiarios_meta: true,
      cliente: { select: { nombre: true } },
      // S12: «Posición propia · N aliados» on the informative Cliente cell.
      ...ALIADOS_ACTIVOS_COUNT,
      lineas: { select: { principal: true, linea: { select: { codigo: true, nombre: true } } } },
      municipios: { select: { municipio: { select: { nombre: true, departamento: true } } } },
    },
  });
  if (!proyecto) throw new RespuestaAbortada(apiError(PROYECTO_NO_EXISTE, 404, "NOT_FOUND"));
  if (!proyecto.fecha_inicio || !proyecto.fecha_fin) {
    throw new RespuestaAbortada(
      apiError("Define las fechas del proyecto antes de descargar la plantilla.", 409, "INVALID_STATE"),
    );
  }

  const vivos = { proyecto_id: proyectoId, deleted_at: null };
  const [objetivos, actividades, entregables, indicadores, lineasPres, rubros, lineas, municipios] =
    await Promise.all([
      client.objetivo.findMany({
        where: vivos,
        orderBy: [{ orden: "asc" }, { codigo: "asc" }],
        select: { codigo: true, descripcion: true },
      }),
      client.actividad.findMany({
        where: vivos,
        orderBy: [{ semana_inicio: "asc" }, { codigo: "asc" }],
        select: {
          codigo: true,
          nombre: true,
          semana_inicio: true,
          semana_fin: true,
          tipo: true,
          objetivo: { select: { codigo: true } },
          responsable: { select: { email: true } },
        },
      }),
      client.entregable.findMany({
        where: vivos,
        orderBy: { codigo: "asc" },
        select: {
          codigo: true,
          descripcion: true,
          cantidad_meta: true,
          unidad: true,
          actividad: { select: { codigo: true } },
        },
      }),
      client.indicador.findMany({
        where: vivos,
        orderBy: { codigo: "asc" },
        select: {
          codigo: true,
          nombre: true,
          meta: true,
          linea_base: true,
          objetivo: { select: { codigo: true } },
        },
      }),
      // B6: a rubro disabled for this project is neither prefilled nor offered in the catalogue sheet.
      client.lineaPresupuestal.findMany({
        where: { proyecto_id: proyectoId, rubro: { deshabilitado_en: { none: { proyecto_id: proyectoId } } } },
        select: {
          monto_proyectado_cop: true,
          actividad: { select: { codigo: true } },
          rubro: { select: { codigo: true, orden: true } },
        },
      }),
      client.rubro.findMany({
        where: { activo: true, codigo: { not: null }, deshabilitado_en: { none: { proyecto_id: proyectoId } } },
        orderBy: [{ orden: "asc" }, { nombre: "asc" }],
        select: { codigo: true, nombre: true },
      }),
      client.lineaEstrategicaCatalogo.findMany({
        where: { activo: true },
        orderBy: { orden: "asc" },
        select: { codigo: true, nombre: true },
      }),
      client.municipio.findMany({
        where: { activo: true },
        orderBy: [{ departamento: "asc" }, { nombre: "asc" }],
        select: { nombre: true, departamento: true, codigo_dane: true },
      }),
    ]);

  // S3: one row per line, by activity code as numbers (1.2 before 1.10), then catalog order;
  // legacy lines (no activity, D9) last, with the activity cell left empty.
  const presupuesto = lineasPres
    .filter((linea) => linea.rubro.codigo !== null)
    .sort((a, b) => {
      if (!a.actividad || !b.actividad) {
        if (a.actividad || b.actividad) return a.actividad ? -1 : 1;
      } else {
        const porActividad = a.actividad.codigo.localeCompare(b.actividad.codigo, "es", { numeric: true });
        if (porActividad !== 0) return porActividad;
      }
      return a.rubro.orden - b.rubro.orden;
    })
    .map((linea) => ({
      actividadCodigo: linea.actividad?.codigo ?? null,
      rubroCodigo: linea.rubro.codigo as string,
      valor: linea.monto_proyectado_cop.toString(),
    }));

  return {
    proyecto: {
      codigo: proyecto.codigo,
      cliente: etiquetaClienteProyecto({ cliente: proyecto.cliente, aliados_count: aliadosActivos(proyecto) }),
      fechaInicio: isoDate(proyecto.fecha_inicio),
      fechaFin: isoDate(proyecto.fecha_fin),
      valorTotal: proyecto.valor_total === null ? null : proyecto.valor_total.toString(),
      beneficiariosMeta: proyecto.beneficiarios_meta,
      lineas: [...proyecto.lineas]
        .sort((a, b) => Number(b.principal) - Number(a.principal))
        .map((link) => ({ codigo: link.linea.codigo, nombre: link.linea.nombre, principal: link.principal })),
      municipios: proyecto.municipios.map((link) => ({
        nombre: link.municipio.nombre,
        departamento: link.municipio.departamento,
      })),
    },
    catalogo: {
      rubros: rubros.map((rubro) => ({ codigo: rubro.codigo as string, nombre: rubro.nombre })),
      lineas,
      municipios: municipios.map((municipio) => ({
        nombre: municipio.nombre,
        departamento: municipio.departamento,
        codigoDane: municipio.codigo_dane,
      })),
    },
    estructura: {
      objetivos,
      actividades: actividades.map((actividad) => ({
        codigo: actividad.codigo,
        objetivoCodigo: actividad.objetivo?.codigo ?? "",
        nombre: actividad.nombre,
        semanaInicio: actividad.semana_inicio,
        semanaFin: actividad.semana_fin,
        responsable: actividad.responsable?.email ?? null,
        tipo: actividad.tipo,
      })),
      entregables: entregables.map((entregable) => ({
        codigo: entregable.codigo,
        actividadCodigo: entregable.actividad.codigo,
        descripcion: entregable.descripcion,
        cantidad: entregable.cantidad_meta.toString(),
        unidad: entregable.unidad,
      })),
      indicadores: indicadores.map((indicador) => ({
        codigo: indicador.codigo,
        objetivoCodigo: indicador.objetivo.codigo,
        nombre: indicador.nombre,
        meta: indicador.meta.toString(),
        lineaBase: indicador.linea_base === null ? null : indicador.linea_base.toString(),
      })),
    },
    presupuesto,
  };
}

// ---------------------------------------------------------------------------
// Atomic writer
// ---------------------------------------------------------------------------

export type ImportarArgs = {
  proyectoId: string;
  usuarioId: string;
  plan: PlanImportacion;
  /** One id for every audit row of this import. */
  loteId: string;
  /** `huellaExistente` of the snapshot the route validated; the writer refuses (409) when the project changed since. */
  huella?: string;
};

/** How a structure code is matched (trimmed, case-insensitive); the keys of `crearEstructura`'s id maps. */
export const clave = (codigo: string) => codigo.trim().toLowerCase();

function diaUtc(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

function buscar(mapa: Map<string, string>, codigo: string, que: string): string {
  const id = mapa.get(clave(codigo));
  if (id === undefined) throw new Error(`La plantilla referencia ${que} "${codigo}" que no existe en el plan.`);
  return id;
}

/** Never orphan history: in BORRADOR none exists today, but fail closed if it does. */
export async function exigirSinHistorial(tx: Prisma.TransactionClient, id: string): Promise<void> {
  const [avances, mediciones, beneficiarios] = await Promise.all([
    tx.avanceEntregable.count({ where: { proyecto_id: id } }),
    tx.medicionIndicador.count({ where: { proyecto_id: id } }),
    tx.registroBeneficiario.count({ where: { proyecto_id: id } }),
  ]);
  if (avances + mediciones + beneficiarios > 0) {
    throw new RespuestaAbortada(apiError(HISTORIAL_MESSAGE, 409, "CONFLICT"));
  }
}

/** Soft-deletes the live structure; the counts feed the `reemplazo` audit row. */
export async function borrarEstructura(tx: Prisma.TransactionClient, id: string): Promise<ConteoReemplazo> {
  const borrado = { deleted_at: new Date() };
  const where = { proyecto_id: id, deleted_at: null };
  return {
    entregables: (await tx.entregable.updateMany({ where, data: borrado })).count,
    actividades: (await tx.actividad.updateMany({ where, data: borrado })).count,
    indicadores: (await tx.indicador.updateMany({ where, data: borrado })).count,
    objetivos: (await tx.objetivo.updateMany({ where, data: borrado })).count,
  };
}

/**
 * The structure `crearEstructura` writes. An activity without `tipo` is Normal: the PO structure import
 * (`estructura-po-import.ts`) carries no type (T13.8).
 */
type ActividadPlan = PlanImportacion["actividades"][number];
export type EstructuraPlan = Pick<PlanImportacion, "objetivos" | "entregables" | "indicadores"> & {
  actividades: (Omit<ActividadPlan, "tipo"> & { tipo?: ActividadPlan["tipo"] })[];
};
export type AuditoriaImportacion = { usuario_id: string; accion: "IMPORTAR"; proyecto_id: string; lote_id: string };

/**
 * Creates the plan's objetivos, actividades, entregables and indicadores (one
 * createMany per table) and appends one `IMPORTAR` audit row per created row to
 * `cambios`. Runs after `borrarEstructura`, inside the caller's transaction.
 * Returns the new activity id per normalized code, so budget lines can point at them.
 */
export async function crearEstructura(
  tx: Prisma.TransactionClient,
  id: string,
  plan: EstructuraPlan,
  base: AuditoriaImportacion,
  cambios: CambioInput[],
): Promise<Map<string, string>> {
  // Ids are generated here so each table is ONE createMany.
  const objetivoIds = new Map(plan.objetivos.map((o) => [clave(o.codigo), randomUUID()]));
  await tx.objetivo.createMany({
    data: plan.objetivos.map((o) => ({
      id: buscar(objetivoIds, o.codigo, "el objetivo"),
      proyecto_id: id,
      codigo: o.codigo,
      descripcion: o.descripcion,
      orden: o.orden,
    })),
  });
  for (const o of plan.objetivos) {
    cambios.push({
      ...base,
      entidad: "objetivo",
      entidad_id: buscar(objetivoIds, o.codigo, "el objetivo"),
      valor_nuevo: { codigo: o.codigo, descripcion: o.descripcion, orden: o.orden },
    });
  }

  const actividadIds = new Map(plan.actividades.map((a) => [clave(a.codigo), randomUUID()]));
  const actividades = plan.actividades.map((a) => {
    // T13.8 (S7): a Transversal has no objective (the `actividades_tipo_objetivo_check` constraint).
    const tipo = a.tipo ?? "NORMAL";
    return {
      id: buscar(actividadIds, a.codigo, "la actividad"),
      proyecto_id: id,
      tipo,
      objetivo_id: tipo === "TRANSVERSAL" ? null : buscar(objetivoIds, a.objetivoCodigo, "el objetivo"),
      codigo: a.codigo,
      nombre: a.nombre,
      semana_inicio: a.semanaInicio,
      semana_fin: a.semanaFin,
      responsable_id: a.responsableId,
    };
  });
  await tx.actividad.createMany({ data: actividades });
  for (const a of actividades) {
    cambios.push({
      ...base,
      entidad: "actividad",
      entidad_id: a.id,
      valor_nuevo: {
        tipo: a.tipo,
        objetivo_id: a.objetivo_id,
        codigo: a.codigo,
        nombre: a.nombre,
        semana_inicio: a.semana_inicio,
        semana_fin: a.semana_fin,
        responsable_id: a.responsable_id,
      },
    });
  }

  const entregables = plan.entregables.map((e) => ({
    id: randomUUID(),
    proyecto_id: id,
    actividad_id: buscar(actividadIds, e.actividadCodigo, "la actividad"),
    codigo: e.codigo,
    descripcion: e.descripcion,
    cantidad_meta: new Prisma.Decimal(e.cantidadMeta),
    unidad: e.unidad,
    tipo_medio_exigido: e.tipoMedio,
  }));
  await tx.entregable.createMany({ data: entregables });
  for (const e of entregables) {
    cambios.push({
      ...base,
      entidad: "entregable",
      entidad_id: e.id,
      valor_nuevo: {
        actividad_id: e.actividad_id,
        codigo: e.codigo,
        descripcion: e.descripcion,
        cantidad_meta: e.cantidad_meta,
        unidad: e.unidad,
        tipo_medio_exigido: e.tipo_medio_exigido,
      },
    });
  }

  const indicadores = plan.indicadores.map((i) => ({
    id: randomUUID(),
    proyecto_id: id,
    objetivo_id: buscar(objetivoIds, i.objetivoCodigo, "el objetivo"),
    codigo: i.codigo,
    nombre: i.nombre,
    meta: new Prisma.Decimal(i.meta),
    unidad: i.unidad,
    linea_base: i.lineaBase === null ? null : new Prisma.Decimal(i.lineaBase),
  }));
  await tx.indicador.createMany({ data: indicadores });
  for (const i of indicadores) {
    cambios.push({
      ...base,
      entidad: "indicador",
      entidad_id: i.id,
      valor_nuevo: {
        objetivo_id: i.objetivo_id,
        codigo: i.codigo,
        nombre: i.nombre,
        meta: i.meta,
        unidad: i.unidad,
        linea_base: i.linea_base,
      },
    });
  }
  return actividadIds;
}

/** The PO structure import (`estructura-po-import.ts`) still refuses to drop a line with expenses. */
export const LINEA_CON_GASTOS_MESSAGE =
  "No se puede quitar del presupuesto una línea que ya tiene gastos registrados.";

// ---------------------------------------------------------------------------
// Re-import (odd/tasks/reimportar-plantilla.md): the live structure the Excel merges into
// ---------------------------------------------------------------------------

type EstructuraReader = Pick<
  Prisma.TransactionClient,
  "objetivo" | "actividad" | "entregable" | "indicador" | "lineaPresupuestal"
>;

/** A live budget line, matched by activity code + rubro code. A legacy line has no activity. */
export type LineaViva = {
  id: string;
  actividadId: string | null;
  actividadCodigo: string | null;
  rubroCodigo: string | null;
  cents: Cents;
  /** False for a legacy line and for one still on a soft-deleted activity. */
  actividadViva: boolean;
};

/** The project's live (not soft-deleted) structure and its budget lines. */
export async function leerViva(
  client: EstructuraReader,
  proyectoId: string,
): Promise<{ viva: EstructuraViva; lineas: LineaViva[] }> {
  const vivos = { proyecto_id: proyectoId, deleted_at: null };
  const [objetivos, actividades, entregables, indicadores, lineas] = await Promise.all([
    client.objetivo.findMany({
      where: vivos,
      orderBy: [{ orden: "asc" }, { codigo: "asc" }],
      select: { id: true, codigo: true, descripcion: true, orden: true },
    }),
    client.actividad.findMany({
      where: vivos,
      orderBy: { codigo: "asc" },
      select: {
        id: true,
        codigo: true,
        objetivo_id: true,
        tipo: true,
        nombre: true,
        semana_inicio: true,
        semana_fin: true,
        responsable_id: true,
      },
    }),
    client.entregable.findMany({
      where: vivos,
      orderBy: { codigo: "asc" },
      select: {
        id: true,
        codigo: true,
        actividad_id: true,
        descripcion: true,
        cantidad_meta: true,
        unidad: true,
        tipo_medio_exigido: true,
      },
    }),
    client.indicador.findMany({
      where: vivos,
      orderBy: { codigo: "asc" },
      select: { id: true, codigo: true, objetivo_id: true, nombre: true, meta: true, unidad: true, linea_base: true },
    }),
    client.lineaPresupuestal.findMany({
      where: { proyecto_id: proyectoId },
      orderBy: { id: "asc" },
      select: {
        id: true,
        actividad_id: true,
        monto_proyectado_cop: true,
        actividad: { select: { codigo: true, deleted_at: true } },
        rubro: { select: { codigo: true } },
      },
    }),
  ]);
  return {
    viva: {
      objetivos,
      actividades: actividades.map((a) => ({
        id: a.id,
        codigo: a.codigo,
        objetivoId: a.objetivo_id,
        tipo: a.tipo,
        nombre: a.nombre,
        semanaInicio: a.semana_inicio,
        semanaFin: a.semana_fin,
        responsableId: a.responsable_id,
      })),
      entregables: entregables.map((e) => ({
        id: e.id,
        codigo: e.codigo,
        actividadId: e.actividad_id,
        descripcion: e.descripcion,
        cantidadMeta: e.cantidad_meta.toString(),
        unidad: e.unidad,
        tipoMedio: e.tipo_medio_exigido,
      })),
      indicadores: indicadores.map((i) => ({
        id: i.id,
        codigo: i.codigo,
        objetivoId: i.objetivo_id,
        nombre: i.nombre,
        meta: i.meta.toString(),
        unidad: i.unidad,
        lineaBase: i.linea_base === null ? null : i.linea_base.toString(),
      })),
    },
    lineas: lineas.map((l) => ({
      id: l.id,
      actividadId: l.actividad_id,
      actividadCodigo: l.actividad?.codigo ?? null,
      rubroCodigo: l.rubro.codigo,
      cents: toCents(l.monto_proyectado_cop),
      actividadViva: l.actividad !== null && l.actividad.deleted_at == null,
    })),
  };
}

/** The «2. Proyecto» fields a re-import fills empty cells from (S3), as `cargarExistente` and the writer read them. */
const CAMPOS_PROYECTO = {
  fecha_inicio: true,
  fecha_fin: true,
  beneficiarios_meta: true,
  lineas: { select: { principal: true, linea: { select: { codigo: true } } } },
  municipios: { select: { municipio: { select: { nombre: true, departamento: true } } } },
} as const;

type CamposProyecto = {
  fecha_inicio: Date | null;
  fecha_fin: Date | null;
  beneficiarios_meta: number | null;
  lineas: { principal: boolean; linea: { codigo: string } }[];
  municipios: { municipio: { nombre: string; departamento: string } }[];
};

/**
 * S3/S4: what the project already has, from its live structure, lines and «2. Proyecto» fields; `undefined` when it
 * has no live structure and no budget line (a first import). Líneas go as their code (principal first) and municipios
 * as «Nombre (Departamento)», the tokens the V-04 resolvers accept.
 */
function existenteDe(
  viva: EstructuraViva,
  lineas: readonly LineaViva[],
  proyecto: CamposProyecto | null,
): EstructuraExistente | undefined {
  const filas = viva.objetivos.length + viva.actividades.length + viva.entregables.length + viva.indicadores.length;
  if (!proyecto || filas + lineas.length === 0) return undefined;
  return {
    proyecto: {
      fechaInicio: proyecto.fecha_inicio ? isoDate(proyecto.fecha_inicio) : null,
      fechaFin: proyecto.fecha_fin ? isoDate(proyecto.fecha_fin) : null,
      beneficiariosMeta: proyecto.beneficiarios_meta,
      lineas: [...proyecto.lineas]
        .sort((a, b) => Number(b.principal) - Number(a.principal))
        .map((link) => link.linea.codigo),
      municipios: proyecto.municipios.map((link) => `${link.municipio.nombre} (${link.municipio.departamento})`),
    },
    ...estructuraExistente(viva, lineas),
  };
}

/**
 * S3/S4: what the project already has, for `completarProyecto` and the validators; `undefined` when it has no live
 * structure and no budget line (a first import: every rule reads the Excel alone).
 */
export async function cargarExistente(
  client: EstructuraReader & Pick<Prisma.TransactionClient, "proyecto">,
  proyectoId: string,
): Promise<EstructuraExistente | undefined> {
  const [{ viva, lineas }, proyecto] = await Promise.all([
    leerViva(client, proyectoId),
    client.proyecto.findFirst({ where: { id: proyectoId, deleted_at: null }, select: CAMPOS_PROYECTO }),
  ]);
  return existenteDe(viva, lineas, proyecto);
}

type EstructuraPorCodigo = Omit<EstructuraExistente, "proyecto">;

/** The live structure and lines by code (the part of `EstructuraExistente` the validators and the fingerprint read). */
function estructuraExistente(viva: EstructuraViva, lineas: readonly LineaViva[]): EstructuraPorCodigo {
  const codigoObjetivo = new Map(viva.objetivos.map((o) => [o.id, o.codigo]));
  const codigoActividad = new Map(viva.actividades.map((a) => [a.id, a.codigo]));
  return {
    objetivos: viva.objetivos.map((o) => ({ codigo: o.codigo })),
    actividades: viva.actividades.map((a) => ({
      codigo: a.codigo,
      objetivoCodigo: a.objetivoId === null ? null : (codigoObjetivo.get(a.objetivoId) ?? null),
      tipo: a.tipo,
      semanaInicio: a.semanaInicio,
      semanaFin: a.semanaFin,
    })),
    entregables: viva.entregables.flatMap((e) => {
      const actividadCodigo = codigoActividad.get(e.actividadId);
      return actividadCodigo === undefined ? [] : [{ codigo: e.codigo, actividadCodigo }];
    }),
    indicadores: viva.indicadores.flatMap((i) => {
      const objetivoCodigo = codigoObjetivo.get(i.objetivoId);
      return objetivoCodigo === undefined ? [] : [{ codigo: i.codigo, objetivoCodigo }];
    }),
    // T6: every line the writer keeps counts in V-12/W-02 (S8), including one whose rubro has no code and one still
    // on a soft-deleted activity (flagged, so the validator replaces the same line `fusionarLineas` matches).
    lineas: lineas.map((l) => ({
      actividadCodigo: l.actividadCodigo,
      rubroCodigo: l.rubroCodigo,
      cents: l.cents,
      actividadViva: l.actividadViva,
    })),
  };
}

/**
 * A stable, order-independent fingerprint of what a template was validated against: the «2. Proyecto» fields an
 * empty cell takes (dates, beneficiaries, principal línea, líneas, municipios; T6) and the structure (codes, parent
 * codes, types, weeks and budget lines). The route takes it from the snapshot it validated; the preview and the
 * writer recompute it and refuse (409) when the project changed in between. `undefined` (no structure: a first
 * import, where no project field is filled from the project) fingerprints like an empty structure.
 */
export function huellaExistente(existente: EstructuraExistente | undefined): string {
  const ordenadas = (filas: string[]) => [...filas].sort();
  if (existente === undefined) return JSON.stringify([null, [], [], [], [], []]);
  const e = existente;
  const p = e.proyecto;
  return JSON.stringify([
    [p.fechaInicio, p.fechaFin, p.beneficiariosMeta, p.lineas[0] ?? null, ordenadas(p.lineas), ordenadas(p.municipios)],
    ordenadas(e.objetivos.map((o) => o.codigo)),
    ordenadas(e.actividades.map((a) => JSON.stringify([a.codigo, a.objetivoCodigo, a.tipo, a.semanaInicio, a.semanaFin]))),
    ordenadas(e.entregables.map((x) => JSON.stringify([x.codigo, x.actividadCodigo]))),
    ordenadas(e.indicadores.map((i) => JSON.stringify([i.codigo, i.objetivoCodigo]))),
    ordenadas(e.lineas.map((l) => JSON.stringify([l.actividadCodigo, l.rubroCodigo, l.cents.toString(), l.actividadViva ?? true]))),
  ]);
}

/**
 * T6 (L9): every reference of the plan resolves against the plan plus the live structure. Checked before the merge,
 * so only a structure that changed under the import answers the 409; any other failure of the merge surfaces as
 * itself instead of being presented as «la estructura cambió».
 */
function referenciasResuelven(plan: PlanImportacion, viva: EstructuraViva): boolean {
  const codigos = (filas: readonly { codigo: string }[][]) => new Set(filas.flat().map((fila) => claveCodigo(fila.codigo)));
  const objetivos = codigos([plan.objetivos, viva.objetivos]);
  const actividades = codigos([plan.actividades, viva.actividades]);
  return (
    plan.actividades.every((a) => a.tipo === "TRANSVERSAL" || objetivos.has(claveCodigo(a.objetivoCodigo))) &&
    plan.entregables.every((e) => actividades.has(claveCodigo(e.actividadCodigo))) &&
    plan.indicadores.every((i) => objetivos.has(claveCodigo(i.objetivoCodigo))) &&
    plan.presupuesto.every((linea) => actividades.has(claveCodigo(linea.actividadCodigo)))
  );
}

export const ESTRUCTURA_CAMBIO_MESSAGE =
  "La estructura del proyecto cambió mientras importabas. Vuelve a validar la plantilla.";

const estructuraCambio = () => new RespuestaAbortada(apiError(ESTRUCTURA_CAMBIO_MESSAGE, 409, "CONFLICT"));

type LineaPedida = PlanImportacion["presupuesto"][number];
type LineaCasada = { viva: LineaViva; pedida: LineaPedida };

/** S2: the plan's budget lines against the live ones, by activity code + rubro; legacy lines are always kept. */
export function fusionarLineas(pedidas: readonly LineaPedida[], vivas: readonly LineaViva[]) {
  const claveLinea = (actividadCodigo: string, rubroCodigo: string) => `${claveCodigo(actividadCodigo)}|${rubroCodigo}`;
  const porClave = new Map<string, LineaViva>();
  for (const viva of vivas) {
    if (viva.actividadCodigo === null || viva.rubroCodigo === null) continue;
    const k = claveLinea(viva.actividadCodigo, viva.rubroCodigo);
    // Two lines of the same activity code + rubro (one still on a soft-deleted activity): the live one wins,
    // otherwise the first by id (`leerViva` orders them), so re-pointing never collides with the unique index.
    const previa = porClave.get(k);
    if (!previa || (!previa.actividadViva && viva.actividadViva)) porClave.set(k, viva);
  }
  const crear: LineaPedida[] = [];
  const actualizar: LineaCasada[] = [];
  const sinCambios: LineaCasada[] = [];
  const tocadas = new Set<string>();
  for (const pedida of pedidas) {
    const viva = porClave.get(claveLinea(pedida.actividadCodigo, pedida.rubroCodigo));
    if (!viva) {
      if (pedida.cents > BigInt(0)) crear.push(pedida);
      continue;
    }
    tocadas.add(viva.id);
    (viva.cents === pedida.cents ? sinCambios : actualizar).push({ viva, pedida });
  }
  return { crear, actualizar, sinCambios, conservadas: vivas.filter((viva) => !tocadas.has(viva.id)) };
}

/** L5: what a re-import does to one table, as the preview and the apply answer it. */
type ConteoTabla = { crear: number; actualizar: number; sin_cambios: number; conservados: number };
export type ConteoFusion = Record<"objetivos" | "actividades" | "entregables" | "indicadores" | "lineas", ConteoTabla>;

function conteoDeFusion(fusion: Fusion, lineas: ReturnType<typeof fusionarLineas>): ConteoFusion {
  const tabla = (t: { crear: unknown[]; actualizar: unknown[]; sinCambios: number; conservados: number }) => ({
    crear: t.crear.length,
    actualizar: t.actualizar.length,
    sin_cambios: t.sinCambios,
    conservados: t.conservados,
  });
  return {
    objetivos: tabla(fusion.objetivos),
    actividades: tabla(fusion.actividades),
    entregables: tabla(fusion.entregables),
    indicadores: tabla(fusion.indicadores),
    lineas: {
      crear: lineas.crear.length,
      actualizar: lineas.actualizar.length,
      sin_cambios: lineas.sinCambios.length,
      conservados: lineas.conservadas.length,
    },
  };
}

/**
 * S5: what applying `plan` would do, per entity, without writing (the dry run).
 *
 * T6 (L9): a preview takes no lock (it writes nothing, and a FOR UPDATE would queue it behind every budget edit),
 * but it must not count on a different snapshot than the one it validated. With `huella` (the fingerprint of that
 * snapshot) it runs the same guard as the apply: if the structure or the «2. Proyecto» fields changed in between,
 * it answers the same 409 instead of mixing two states. The apply re-checks under the lock anyway.
 */
export async function contarFusion(
  client: EstructuraReader & Pick<Prisma.TransactionClient, "proyecto">,
  proyectoId: string,
  plan: PlanImportacion,
  huella?: string,
): Promise<ConteoFusion> {
  const [{ viva, lineas }, proyecto] = await Promise.all([
    leerViva(client, proyectoId),
    huella === undefined
      ? null
      : client.proyecto.findFirst({ where: { id: proyectoId, deleted_at: null }, select: CAMPOS_PROYECTO }),
  ]);
  if (huella !== undefined && huellaExistente(existenteDe(viva, lineas, proyecto)) !== huella) throw estructuraCambio();
  if (!referenciasResuelven(plan, viva)) throw estructuraCambio();
  return conteoDeFusion(fusionarEstructura(plan, viva, randomUUID), fusionarLineas(plan.presupuesto, lineas));
}

// Audit/column shape of each merged row (the created rows keep the shape `crearEstructura` audits).
const filaObjetivo = (o: Omit<ObjetivoVivo, "id">) => ({ codigo: o.codigo, descripcion: o.descripcion, orden: o.orden });
const filaActividad = (a: Omit<ActividadViva, "id">) => ({
  tipo: a.tipo,
  objetivo_id: a.objetivoId,
  codigo: a.codigo,
  nombre: a.nombre,
  semana_inicio: a.semanaInicio,
  semana_fin: a.semanaFin,
  responsable_id: a.responsableId,
});
const filaEntregable = (e: Omit<EntregableVivo, "id">) => ({
  actividad_id: e.actividadId,
  codigo: e.codigo,
  descripcion: e.descripcion,
  cantidad_meta: new Prisma.Decimal(e.cantidadMeta),
  unidad: e.unidad,
  tipo_medio_exigido: e.tipoMedio,
});
const filaIndicador = (i: Omit<IndicadorVivo, "id">) => ({
  objetivo_id: i.objetivoId,
  codigo: i.codigo,
  nombre: i.nombre,
  meta: new Prisma.Decimal(i.meta),
  unidad: i.unidad,
  linea_base: i.lineaBase === null ? null : new Prisma.Decimal(i.lineaBase),
});

/** S10: a created row records its new value; an updated one records old -> new. */
function auditarTabla<T extends { id: string }>(
  cambios: CambioInput[],
  base: AuditoriaImportacion,
  entidad: string,
  tabla: FusionTabla<T>,
  fila: (valores: Omit<T, "id">) => object,
): void {
  for (const creada of tabla.crear) cambios.push({ ...base, entidad, entidad_id: creada.id, valor_nuevo: fila(creada) });
  for (const cambio of tabla.actualizar) {
    cambios.push({
      ...base,
      entidad,
      entidad_id: cambio.id,
      valor_anterior: fila(cambio.antes),
      valor_nuevo: fila(cambio.despues),
    });
  }
}

/** Writes the merged structure: creates first per table, so the next table's foreign keys exist. */
async function aplicarFusion(tx: Prisma.TransactionClient, id: string, fusion: Fusion): Promise<void> {
  const nuevas = <T extends { id: string }, F>(tabla: FusionTabla<T>, fila: (v: T) => F) =>
    tabla.crear.map((creada) => ({ id: creada.id, proyecto_id: id, ...fila(creada) }));

  if (fusion.objetivos.crear.length > 0) await tx.objetivo.createMany({ data: nuevas(fusion.objetivos, filaObjetivo) });
  for (const cambio of fusion.objetivos.actualizar) {
    await tx.objetivo.update({ where: { id: cambio.id }, data: filaObjetivo(cambio.despues) });
  }
  if (fusion.actividades.crear.length > 0) await tx.actividad.createMany({ data: nuevas(fusion.actividades, filaActividad) });
  for (const cambio of fusion.actividades.actualizar) {
    await tx.actividad.update({ where: { id: cambio.id }, data: filaActividad(cambio.despues) });
  }
  if (fusion.entregables.crear.length > 0) await tx.entregable.createMany({ data: nuevas(fusion.entregables, filaEntregable) });
  for (const cambio of fusion.entregables.actualizar) {
    await tx.entregable.update({ where: { id: cambio.id }, data: filaEntregable(cambio.despues) });
  }
  if (fusion.indicadores.crear.length > 0) await tx.indicador.createMany({ data: nuevas(fusion.indicadores, filaIndicador) });
  for (const cambio of fusion.indicadores.actualizar) {
    await tx.indicador.update({ where: { id: cambio.id }, data: filaIndicador(cambio.despues) });
  }
}

export type ResultadoImportacion = { resumen: ResumenImportacion; fusion: ConteoFusion };

/**
 * Merges the (already validated) plan into the project by code (odd/tasks/reimportar-plantilla.md, PO decision:
 * «lo que coincide se sobrescribe, lo nuevo se agrega, lo ausente se conserva»). Matched rows keep their ids and
 * take the Excel's values; new codes are created; live rows and budget lines the Excel does not name are kept as
 * they are (nothing is soft-deleted or deleted). Dates, beneficiaries, líneas and municipios come from the plan
 * (the route already filled empty cells from the project, S3); `valor_total` is the sum of every line after the
 * merge (S8). Gastos, avances, soportes and bitácora are never touched (S6). It must run inside ONE `$transaction`
 * supplied by the caller: every statement below commits or rolls back together, including the audit lote. Throws
 * `RespuestaAbortada` (404/409) for a project that is gone, left BORRADOR, or already carries execution history.
 */
export async function importarPlantilla(
  tx: Prisma.TransactionClient,
  { proyectoId: id, usuarioId, plan, loteId, huella }: ImportarArgs,
): Promise<ResultadoImportacion> {
  await lockProyectoBorrador(tx, id);
  await exigirSinHistorial(tx, id);

  const antes = await tx.proyecto.findUniqueOrThrow({
    where: { id },
    select: {
      fecha_inicio: true,
      fecha_fin: true,
      valor_total: true,
      beneficiarios_meta: true,
      diferencia_valor_oportunidad: true,
      oportunidad: { select: { valor_estimado_cop: true } },
      // The codes/names too: the fingerprint below covers the «2. Proyecto» fields an empty cell took (T6).
      lineas: { select: { linea_id: true, principal: true, linea: { select: { codigo: true } } } },
      municipios: { select: { municipio_id: true, municipio: { select: { nombre: true, departamento: true } } } },
    },
  });

  const cambios: CambioInput[] = [];
  const base = { usuario_id: usuarioId, accion: "IMPORTAR", proyecto_id: id, lote_id: loteId } as const;

  // 1. The live structure and lines, read under the lock, merged with the plan by code (S2).
  const { viva, lineas: lineasVivas } = await leerViva(tx, id);
  // The validation ran on a snapshot read before the lock: if the structure or the «2. Proyecto» fields changed
  // since, nothing is written.
  if (huella !== undefined && huellaExistente(existenteDe(viva, lineasVivas, antes)) !== huella) throw estructuraCambio();
  // A reference the validated plan resolved that no longer resolves is the same change, caught before any write
  // (never a 500 halfway). Anything else the merge throws is unexpected and surfaces as itself (T6).
  if (!referenciasResuelven(plan, viva)) throw estructuraCambio();
  const fusion: Fusion = fusionarEstructura(plan, viva, randomUUID);
  const lineasFusion = fusionarLineas(plan.presupuesto, lineasVivas);

  // 2. Project fields (S3: an empty cell already carries the project's value). `valor_total` goes in step 6.
  const patch = {
    fecha_inicio: diaUtc(plan.proyecto.fechaInicio),
    fecha_fin: diaUtc(plan.proyecto.fechaFin),
    beneficiarios_meta: plan.proyecto.beneficiariosMeta,
  };
  await tx.proyecto.update({ where: { id }, data: patch });
  const auditoriaProyecto = { ...base, entidad: "proyecto", entidad_id: id } as const;
  for (const cambio of diffFields(antes, patch, ["fecha_inicio", "fecha_fin", "beneficiarios_meta"] as const)) {
    cambios.push({ ...auditoriaProyecto, ...cambio });
  }

  // 3. Líneas estratégicas and municipios: the Excel's lists become the project's (S3).
  await tx.proyectoLinea.deleteMany({ where: { proyecto_id: id } });
  await tx.proyectoLinea.createMany({
    data: plan.proyecto.lineas.map((linea) => ({ proyecto_id: id, linea_id: linea.id, principal: linea.principal })),
  });
  await tx.proyectoMunicipio.deleteMany({ where: { proyecto_id: id } });
  await tx.proyectoMunicipio.createMany({
    data: plan.proyecto.municipioIds.map((municipioId) => ({ proyecto_id: id, municipio_id: municipioId })),
  });
  for (const cambio of [
    ...diffLineas(
      antes.lineas.map((link) => ({ id: link.linea_id, principal: link.principal })),
      plan.proyecto.lineas,
    ),
    ...diffMunicipios(
      antes.municipios.map((link) => link.municipio_id),
      plan.proyecto.municipioIds,
    ),
  ]) {
    cambios.push({ ...auditoriaProyecto, ...cambio });
  }

  // 4. Structure: creates and in-place updates, never a soft delete.
  await aplicarFusion(tx, id, fusion);
  auditarTabla(cambios, base, "objetivo", fusion.objetivos, filaObjetivo);
  auditarTabla(cambios, base, "actividad", fusion.actividades, filaActividad);
  auditarTabla(cambios, base, "entregable", fusion.entregables, filaEntregable);
  auditarTabla(cambios, base, "indicador", fusion.indicadores, filaIndicador);

  // 5. Budget lines, matched by activity CODE + rubro. A matched line keeps its id (so its programming cells and
  //    expenses stay) and takes the Excel's amount; a new one with money is created; a line the Excel does not
  //    name (legacy lines without activity included) is kept untouched.
  const cero = BigInt(0);
  const rubros = await tx.rubro.findMany({
    where: { codigo: { in: [...new Set(plan.presupuesto.map((linea) => linea.rubroCodigo))] } },
    select: { id: true, codigo: true, nombre: true, deshabilitado_en: deshabilitadoEnProyecto(id) },
  });
  // B6: the V-11 rule again, under the project lock (a rubro disabled after the validation): the import rolls back.
  const porCodigo = new Map(rubros.map((rubro) => [rubro.codigo, { ...rubro, deshabilitado: estaDeshabilitado(rubro) }]));
  for (const linea of plan.presupuesto) {
    const rubro = porCodigo.get(linea.rubroCodigo);
    const rechazo = rubro ? rechazoPorRubroDeshabilitado(rubro, linea.cents) : null;
    if (rechazo) throw new RespuestaAbortada(apiError(rechazo, 400, "VALIDATION_ERROR"));
  }
  const rubroIds = new Map(rubros.map((rubro) => [rubro.codigo as string, rubro.id]));
  const actividadDe = (codigo: string) => {
    const actividadId = fusion.idsActividad.get(claveCodigo(codigo));
    if (actividadId === undefined) throw estructuraCambio();
    return actividadId;
  };

  const presupuestoBase = { ...base, entidad: "presupuesto", campo: "asignado" } as const;
  /** Every line after the merge; `pedida` marks the ones the Excel names (they get the T13 proposal). */
  const finales: { id: string; cents: Cents; pedida?: LineaPedida }[] = lineasFusion.conservadas.map((viva) => ({
    id: viva.id,
    cents: viva.cents,
  }));
  for (const { viva, pedida } of [...lineasFusion.actualizar, ...lineasFusion.sinCambios]) {
    finales.push({ id: viva.id, cents: pedida.cents, pedida });
    // A line still on a soft-deleted activity of the same code is re-pointed at the live one.
    const actividadId = actividadDe(pedida.actividadCodigo);
    const repunta = viva.actividadId !== actividadId;
    const cambia = viva.cents !== pedida.cents;
    if (!repunta && !cambia) continue;
    await tx.lineaPresupuestal.update({
      where: { id: viva.id },
      data: {
        ...(repunta ? { actividad_id: actividadId } : {}),
        ...(cambia ? { monto_proyectado_cop: decimalFromCents(pedida.cents) } : {}),
      },
    });
    if (repunta) {
      cambios.push({
        ...base,
        entidad: "presupuesto",
        entidad_id: viva.id,
        campo: "actividad_id",
        valor_anterior: viva.actividadId,
        valor_nuevo: actividadId,
      });
    }
    if (cambia) {
      cambios.push({
        ...presupuestoBase,
        entidad_id: viva.id,
        valor_anterior: fromCents(viva.cents),
        valor_nuevo: fromCents(pedida.cents),
      });
    }
  }
  for (const pedida of lineasFusion.crear) {
    const rubroId = rubroIds.get(pedida.rubroCodigo);
    if (rubroId === undefined) throw new Error(`El rubro ${pedida.rubroCodigo} no existe en el catálogo.`);
    const creada = await tx.lineaPresupuestal.create({
      data: {
        proyecto_id: id,
        actividad_id: actividadDe(pedida.actividadCodigo),
        rubro_id: rubroId,
        monto_proyectado_cop: decimalFromCents(pedida.cents),
      },
      select: { id: true },
    });
    finales.push({ id: creada.id, cents: pedida.cents, pedida });
    cambios.push({ ...presupuestoBase, entidad_id: creada.id, valor_anterior: null, valor_nuevo: fromCents(pedida.cents) });
  }

  // 5b. T13 S1: «Al importar, el sistema propone la programación mensual de cada línea». A line whose cells
  //     already sum its value keeps them (the Gestor adjusted it on the web between imports); any other line the
  //     Excel names gets the proposal, its old cells audited down to $0 like in the programming PUT. The proposal
  //     also knows the live activities the Excel kept, so a line on one of them is proposed too.
  const codigosPlan = new Set(plan.actividades.map((a) => claveCodigo(a.codigo)));
  const actividades = [
    ...plan.actividades,
    ...viva.actividades
      .filter((a) => !codigosPlan.has(claveCodigo(a.codigo)))
      .map((a) => ({
        codigo: a.codigo,
        objetivoCodigo: "",
        nombre: a.nombre,
        semanaInicio: a.semanaInicio,
        semanaFin: a.semanaFin,
        responsableId: a.responsableId,
        tipo: a.tipo,
      })),
  ];
  const canonico = new Map(actividades.map((a) => [claveCodigo(a.codigo), a.codigo]));
  const claveDe = (linea: LineaPedida) =>
    `${canonico.get(claveCodigo(linea.actividadCodigo)) ?? linea.actividadCodigo}|${linea.rubroCodigo}`;
  const propuesta = programacionDelPlan({
    proyecto: plan.proyecto,
    actividades,
    presupuesto: plan.presupuesto.map((linea) => ({
      ...linea,
      actividadCodigo: canonico.get(claveCodigo(linea.actividadCodigo)) ?? linea.actividadCodigo,
    })),
  });
  const celdasActuales = await tx.programacionPeriodo.findMany({
    where: { proyecto_id: id },
    select: { id: true, linea_id: true, periodo: true, valor: true },
  });
  const programacionBase = { ...base, entidad: "programacion" } as const;
  for (const linea of finales) {
    if (!linea.pedida) continue;
    const propias = celdasActuales.filter((celda) => celda.linea_id === linea.id);
    if (sumCents(propias.map((celda) => toCents(celda.valor))) === linea.cents) continue;
    const celdas = propuesta.get(claveDe(linea.pedida));
    if (!celdas) continue;
    if (propias.length > 0) await tx.programacionPeriodo.deleteMany({ where: { proyecto_id: id, linea_id: linea.id } });
    for (const celda of propias) {
      cambios.push({
        ...programacionBase,
        entidad_id: celda.id,
        campo: celda.periodo,
        valor_anterior: fromCents(toCents(celda.valor)),
        valor_nuevo: fromCents(cero),
      });
    }
    for (const celda of celdas) {
      const creada = await tx.programacionPeriodo.create({
        data: { proyecto_id: id, linea_id: linea.id, periodo: celda.periodo, valor: decimalFromCents(celda.valor) },
        select: { id: true },
      });
      cambios.push({ ...programacionBase, entidad_id: creada.id, campo: celda.periodo, valor_anterior: null, valor_nuevo: fromCents(celda.valor) });
    }
  }

  // 6. S8: `valor_total` is the sum of every line after the merge (kept + updated + new), with the opportunity
  //    difference, like every writer that changes the set of lines.
  const suma = sumCents(finales.map((linea) => linea.cents));
  const valorTotal = await fijarValorTotal(tx, {
    proyectoId: id,
    usuarioId,
    anterior: antes.valor_total === null ? null : toCents(antes.valor_total),
    suma,
    oportunidad: antes.oportunidad,
  });
  if (valorTotal) cambios.push({ ...valorTotal, accion: "IMPORTAR", lote_id: loteId });
  // The opportunity's estimate may have moved while the total did not (`fijarValorTotal` then writes nothing):
  // the import always leaves the difference current, as it did before the merge.
  if (antes.oportunidad) {
    const diferencia = diferenciaValor(fromCents(suma), antes.oportunidad.valor_estimado_cop);
    const previa =
      antes.diferencia_valor_oportunidad === null ? null : fromCents(toCents(antes.diferencia_valor_oportunidad));
    if (diferencia !== previa) {
      if (!valorTotal) {
        await tx.proyecto.update({
          where: { id },
          data: { diferencia_valor_oportunidad: diferencia === null ? null : new Prisma.Decimal(diferencia) },
        });
      }
      cambios.push({
        ...auditoriaProyecto,
        campo: "diferencia_valor_oportunidad",
        valor_anterior: previa,
        valor_nuevo: diferencia,
      });
    }
  }

  // 6b. T13 (S7): the import rewrote the budget, so the Gestor confirms the programming again (in this lote).
  await limpiarConfirmacion(tx, { proyectoId: id, usuarioId, loteId, accion: "IMPORTAR" });

  // 7. One summary row (S10, L5), then the whole lote in one insert.
  const conteo = conteoDeFusion(fusion, lineasFusion);
  cambios.push({ ...auditoriaProyecto, campo: "actualizacion_plantilla", valor_nuevo: conteo });
  await logChanges(tx, cambios);

  return { resumen: resumenDePlan(plan), fusion: conteo };
}
