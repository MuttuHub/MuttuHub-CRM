// OpenAPI path registrations for the S7 Excel template of a project (RF-03, RF-04):
// the prefilled download and the atomic import. Registered from the actual route
// files — same status codes, same field names, same auth rules. No route here
// changes the project estado.

import { z } from "zod";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";

const ProjectParams = z.object({ id: z.string().uuid() });

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const WRITE_NOTE =
  "Solo `ADMINISTRADOR`/`GERENCIA` y solo mientras el proyecto está en `BORRADOR` (404 -> 403 -> 409 INVALID_STATE -> 400).";

const HallazgoSchema = registry.register(
  "HallazgoPlantilla",
  z.object({
    regla: z.string().openapi({ example: "V-12", description: "Regla de validación (V-01..V-12, V-H1, V-H2) o advertencia (W-01, W-02)." }),
    hoja: z.string().openapi({ example: "7. Presupuesto" }),
    fila: z.number().int().nullable().openapi({ description: "Fila de Excel (base 1); nula si el hallazgo es de la hoja." }),
    columna: z.string().nullable(),
    valor: z.string().nullable().openapi({ description: "Valor leído de la celda." }),
    mensaje: z.string(),
  }),
);

const ResumenImportacionSchema = registry.register(
  "ResumenImportacionPlantilla",
  z.object({
    objetivos: z.number().int(),
    actividades: z.number().int(),
    entregables: z.number().int(),
    indicadores: z.number().int(),
    rubros: z.number().int().openapi({
      description: "Líneas de presupuesto (actividad + rubro) mayores que $0. Conserva el nombre anterior por compatibilidad.",
    }),
    celdas_programacion: z.number().int().openapi({
      description: "@deprecated Siempre 0: desde la versión 2026.2 la plantilla no trae programación (se edita en la web, por línea).",
    }),
  }),
);

const ReporteSchema = registry.register(
  "ReporteImportacionPlantilla",
  z.object({
    errores: z.array(HallazgoSchema).openapi({ description: "Ordenados por hoja y fila; como máximo 500." }),
    advertencias: z.array(HallazgoSchema),
    resumen: z.record(z.string(), z.number().int()).openapi({ description: "Conteo por regla, calculado antes del tope." }),
    truncado: z.boolean().openapi({ description: "Verdadero cuando había más de 500 errores." }),
  }),
);

const FusionConteoSchema = z.object({
  crear: z.number().int().openapi({ description: "Códigos nuevos: se agregan." }),
  actualizar: z.number().int().openapi({ description: "Mismo código con cambios: se sobrescriben." }),
  sin_cambios: z.number().int().openapi({ description: "Mismo código y mismos valores." }),
  conservados: z.number().int().openapi({ description: "Filas vivas que el Excel no menciona: se conservan tal cual." }),
});

const FusionSchema = registry.register(
  "FusionImportacionPlantilla",
  z.object({
    objetivos: FusionConteoSchema,
    actividades: FusionConteoSchema,
    entregables: FusionConteoSchema,
    indicadores: FusionConteoSchema,
    lineas: FusionConteoSchema.openapi({
      description: "Líneas del presupuesto casadas por código de actividad + rubro; una línea heredada sin actividad siempre se conserva.",
    }),
  }).openapi({ description: "Qué hace la importación con cada tabla, casando por código." }),
);

const ImportResultSchema = registry.register(
  "ResultadoImportacionPlantilla",
  z.discriminatedUnion("importado", [
    z.object({
      importado: z.literal(false),
      valido: z.literal(true),
      resumen: ResumenImportacionSchema,
      fusion: FusionSchema,
      advertencias: z.array(HallazgoSchema),
    }),
    z.object({
      importado: z.literal(true),
      lote_id: z.string().uuid().openapi({ description: "Lote de auditoría de toda la importación." }),
      resumen: ResumenImportacionSchema,
      fusion: FusionSchema,
      advertencias: z.array(HallazgoSchema),
    }),
  ]),
);

const ImportBadRequestSchema = z.object({
  error: z.string(),
  code: z.literal("VALIDATION_ERROR"),
  reporte: ReporteSchema.optional().openapi({
    description: "Presente cuando la plantilla fue leída y falló la validación; ausente en un archivo ilegible o mal formado.",
  }),
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/template",
  tags: ["Projects"],
  summary: "Descarga la plantilla Excel precargada de un proyecto en Borrador",
  description:
    `${WRITE_NOTE} Requiere fecha de inicio y fin (409 INVALID_STATE si falta alguna). El libro (versión 2026.2) trae ocho hojas ` +
    "y se precarga con la estructura y las líneas del presupuesto actuales: la hoja 7. Presupuesto lleva una fila por actividad y " +
    "rubro (Código de actividad, Rubro, Valor; una línea heredada sin actividad deja vacía su actividad). La programación mensual " +
    "ya no va en la plantilla. Descargar, editar e importar es el ciclo de edición. Registra una auditoría `EXPORTAR` (best-effort).",
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams },
  responses: {
    200: {
      description: "Libro de Excel como adjunto `<codigo>-plantilla.xlsx`.",
      content: { [XLSX_MIME]: { schema: z.string().openapi({ format: "binary" }) } },
    },
    ...standardErrorResponses([401, 403, 404, 409, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/import",
  tags: ["Projects"],
  summary: "Importa la plantilla Excel y actualiza el borrador por código de forma atómica",
  description:
    `${WRITE_NOTE} Multipart con el archivo en \`archivo\` (se acepta \`file\`), máximo 4 MB; el archivo no se almacena. Con ` +
    "`modo=validar` (o `?dry_run=1`) solo valida y devuelve el resumen y la `fusion` (por tabla: cuántas filas se crean, se " +
    "actualizan, quedan sin cambios y se conservan), sin escribir nada. Aplicar ejecuta el escritor una sola vez en una sola " +
    "transacción, todo o nada, con un único lote de auditoría `IMPORTAR`. La importación actualiza por código (OE1, A1.1; las " +
    "líneas del presupuesto por código de actividad + rubro): lo que coincide se sobrescribe, lo nuevo se agrega y lo que el " +
    "Excel no menciona se conserva tal cual. En la hoja 2. Proyecto una celda con valor sobrescribe el campo y una celda vacía " +
    "conserva el valor actual. `valor_total` queda como la suma de las líneas. Gastos, avances, soportes y bitácora nunca se " +
    "tocan. Una plantilla de la versión anterior (presupuesto por rubro u hoja 8. Programación) responde 400 con el reporte. " +
    "Responde 409 CONFLICT si el proyecto ya tiene avances, mediciones o registros de beneficiarios (no ocurre en Borrador). " +
    "Orden de errores: 404 -> 403 -> 409 -> 413 -> 400.",
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectParams,
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({
            archivo: z.string().openapi({ format: "binary", description: "Plantilla .xlsx diligenciada." }),
            modo: z.enum(["validar", "aplicar"]).optional().openapi({ description: "«validar» solo valida y no escribe; «aplicar» o sin `modo` aplica. Otro valor responde 400 VALIDATION_ERROR." }),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: "Validación o importación aplicada.", content: { "application/json": { schema: ImportResultSchema } } },
    400: {
      description: "Archivo ilegible, tipo no válido o plantilla con errores (VALIDATION_ERROR, con `reporte` cuando aplica).",
      content: { "application/json": { schema: ImportBadRequestSchema } },
    },
    ...standardErrorResponses([401, 403, 404, 409, 413, 500]),
  },
});
