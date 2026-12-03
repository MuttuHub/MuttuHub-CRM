-- odd/tasks/cliente-municipio.md (S2-S4): the client gets an optional municipio, picked from the
-- municipios catalogue and dependent on the client's departamento.
--
-- S2: `municipio_id` is a real FK (each municipio row has its own id; rows are never deleted, only
-- suspended). A trigger refuses a municipio whose departamento is not the client's departamento,
-- on INSERT or when either column changes; a client without departamento cannot carry a municipio.
-- Like the departamento trigger, a later catalogue rename does not touch stored clients.
--
-- S3: one-time backfill, in two steps over ACTIVE municipios, comparing the free-text `ubicacion`
-- with the municipio name trimmed, case- and accent-insensitive, after two agreed aliases
-- (2026-12-01: «Bogotá»/«Bogota» → «Bogotá, d.c.», «Cartagena» → «Cartagena de Indias»); a name
-- shared by two municipios of the same scope is skipped, never guessed:
--   1. a client WITH departamento gets the municipio of that name inside its departamento;
--   2. a client WITHOUT departamento (decision 2026-12-01, option B) gets departamento and municipio
--      only when exactly one active municipio in the whole country has that name.
-- Everything else stays NULL for a person to complete. S4: `ubicacion` is never modified.
--
-- Revert: DROP TRIGGER clientes_municipio_en_departamento ON "clientes";
--         DROP FUNCTION clientes_municipio_en_departamento();
--         ALTER TABLE "clientes" DROP COLUMN "municipio_id";

-- AlterTable
ALTER TABLE "clientes" ADD COLUMN "municipio_id" TEXT;

-- AddForeignKey
ALTER TABLE "clientes" ADD CONSTRAINT "clientes_municipio_id_fkey"
  FOREIGN KEY ("municipio_id") REFERENCES "municipios"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "clientes_municipio_id_idx" ON "clientes"("municipio_id");

CREATE OR REPLACE FUNCTION clientes_municipio_en_departamento() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.municipio_id IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR NEW.municipio_id IS DISTINCT FROM OLD.municipio_id
          OR NEW.departamento IS DISTINCT FROM OLD.departamento)
     AND NOT EXISTS (
       SELECT 1 FROM "public"."municipios" m
       WHERE m.id = NEW.municipio_id AND m.departamento = NEW.departamento
     ) THEN
    RAISE EXCEPTION 'clientes.municipio_id «%» no pertenece al departamento del cliente', NEW.municipio_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS clientes_municipio_en_departamento ON "clientes";
CREATE TRIGGER clientes_municipio_en_departamento
  BEFORE INSERT OR UPDATE OF municipio_id, departamento ON "clientes"
  FOR EACH ROW EXECUTE FUNCTION clientes_municipio_en_departamento();

-- backfill:start
-- Step 1: clients WITH departamento, by name inside that departamento.
WITH alias (desde, hacia) AS (
  VALUES ('bogota', 'bogota, d.c.'), ('cartagena', 'cartagena de indias')
),
candidatos AS (
  SELECT m."departamento", translate(lower(btrim(m."nombre")), 'áéíóúü', 'aeiouu') AS clave, min(m.id) AS municipio_id
  FROM "municipios" m
  WHERE m."activo" = true
  GROUP BY 1, 2
  HAVING count(*) = 1
)
UPDATE "clientes" c
SET "municipio_id" = k.municipio_id
FROM candidatos k
WHERE c."municipio_id" IS NULL
  AND c."departamento" IS NOT NULL
  AND c."ubicacion" IS NOT NULL
  AND k."departamento" = c."departamento"
  AND k.clave = coalesce(
    (SELECT a.hacia FROM alias a WHERE a.desde = translate(lower(btrim(c."ubicacion")), 'áéíóúü', 'aeiouu')),
    translate(lower(btrim(c."ubicacion")), 'áéíóúü', 'aeiouu')
  );

-- Step 2: clients WITHOUT departamento, only when one active municipio in the country has the name.
WITH alias (desde, hacia) AS (
  VALUES ('bogota', 'bogota, d.c.'), ('cartagena', 'cartagena de indias')
),
unicos AS (
  SELECT translate(lower(btrim(m."nombre")), 'áéíóúü', 'aeiouu') AS clave, min(m.id) AS municipio_id, min(m."departamento") AS departamento
  FROM "municipios" m
  WHERE m."activo" = true
  GROUP BY 1
  HAVING count(*) = 1
)
UPDATE "clientes" c
SET "departamento" = u.departamento, "municipio_id" = u.municipio_id
FROM unicos u
WHERE c."municipio_id" IS NULL
  AND c."departamento" IS NULL
  AND c."ubicacion" IS NOT NULL
  AND u.clave = coalesce(
    (SELECT a.hacia FROM alias a WHERE a.desde = translate(lower(btrim(c."ubicacion")), 'áéíóúü', 'aeiouu')),
    translate(lower(btrim(c."ubicacion")), 'áéíóúü', 'aeiouu')
  );
-- backfill:end
