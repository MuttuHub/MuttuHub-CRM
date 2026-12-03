// View of an `Objetivo` row (S3 U1). Pure and DB-free.

export type ObjetivoRow = {
  id: string;
  proyecto_id: string;
  codigo: string;
  descripcion: string;
  orden: number;
  created_at: Date;
  updated_at: Date;
};

export type ObjetivoView = {
  id: string;
  proyecto_id: string;
  codigo: string;
  descripcion: string;
  orden: number;
  created_at: string;
  updated_at: string;
};

export function toObjetivoView(row: ObjetivoRow): ObjetivoView {
  return {
    id: row.id,
    proyecto_id: row.proyecto_id,
    codigo: row.codigo,
    descripcion: row.descripcion,
    orden: row.orden,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/**
 * PO decision (docs/informe-pendientes-2026-11-27.md §7, item 3b): an objective is shown as «OE1», not «Objetivo 1.».
 * Accepts the shapes codes take in real projects («1», «O1», «OE1», «Objetivo 1»); a code without a number stays as is.
 */
export function etiquetaObjetivo(codigo: string): string {
  const limpio = codigo.trim();
  const numero = /^(?:objetivo\s*|oe|o)?\s*(\d+)$/i.exec(limpio)?.[1];
  return numero ? `OE${numero}` : limpio;
}
