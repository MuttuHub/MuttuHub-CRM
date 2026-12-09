-- odd/tasks/plantilla-solicitud-modificacion.md T1 (S1): a template uploaded to a project in
-- execution becomes a modification request of its own type. ALTER TYPE ... ADD VALUE cannot share a
-- transaction with a statement that uses the new value, so it lives alone. Idempotent.
ALTER TYPE "TipoModificacion" ADD VALUE IF NOT EXISTS 'PLANTILLA';
