// OpenAPI path registrations for the S7 Excel template of a project (RF-03, RF-04):
// the prefilled download and the atomic import. Registered from the actual route
// files — same status codes, same field names, same auth rules. No route here
// changes the project estado.
//
// 3.14 (odd/tasks/plantilla-solicitud-modificacion.md): both routes also accept
// EN_EJECUCION. There the import writes no structure: it answers 202 with one
// PENDIENTE PLANTILLA modification request (schemas in project-modifications.ts).

import { z } from "zod";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";
import { CambioPlanSchema, ResumenPlanSchema, SolicitudModificacionSchema } from "@/lib/openapi/paths/project-modifications";

const ProjectParams = z.object({ id: z.string().uuid() });

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const WRITE_NOTE =
  "`ADMINISTRADOR`/`GERENCIA`, o un `COORDINADOR`/`COLABORADOR` miembro activo del proyecto, y solo con el proyecto " +
  "en `BORRADOR` o `EN_EJECUCION` (404 -> 403 -> 409 INVALID_STATE -> 400).";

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
  z.union([
    z.object({
      importado: z.literal(false),
      valido: z.literal(true),
      resumen: ResumenImportacionSchema,
      fusion: FusionSchema,
      advertencias: z.array(HallazgoSchema),
    }).openapi({ description: "`BORRADOR`, `modo=validar`: lo que la importación haría, sin escribir." }),
    z.object({
      importado: z.literal(true),
      lote_id: z.string().uuid().openapi({ description: "Lote de auditoría de toda la importación." }),
      resumen: ResumenImportacionSchema,
      fusion: FusionSchema,
      advertencias: z.array(HallazgoSchema),
    }).openapi({ description: "`BORRADOR`: importación aplicada." }),
    z.object({
      importado: z.literal(false),
      valido: z.literal(true),
      resumen: ResumenPlanSchema,
      cambios: z.array(CambioPlanSchema).openapi({ description: "El plan que la solicitud llevaría; vacío si la plantilla no cambia nada." }),
      advertencias: z.array(HallazgoSchema),
    }).openapi({ description: "`EN_EJECUCION`, `modo=validar`: el plan de cambios, sin crear la solicitud." }),
  ]),
);

const PropuestaPlantillaSchema = registry.register(
  "PropuestaPlantilla",
  z.object({
    importado: z.literal(false),
    // The PLANTILLA request just created; its `detalle` is the plan.
    solicitud: SolicitudModificacionSchema,
    resumen: ResumenPlanSchema,
    advertencias: z.array(HallazgoSchema),
  }),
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
  summary: "Descarga la plantilla Excel precargada de un proyecto en Borrador o en ejecución",
  description:
    `${WRITE_NOTE} Otro estado responde 409 INVALID_STATE. Requiere fecha de inicio y fin (409 INVALID_STATE si falta ` +
    "alguna). En ejecución el libro trae la estructura viva de hoy (nunca la foto de una versión): es el archivo desde el " +
    "que se propone una modificación. El libro (versión 2026.2) trae ocho hojas " +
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
  summary: "Importa la plantilla Excel: en Borrador actualiza por código; en ejecución arma una solicitud de modificación",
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
    "La vista previa (`modo=validar`) toma la huella de la estructura y responde 409 CONFLICT si cambió desde que se validó, " +
    "en vez de mezclar dos estados. " +
    "En `EN_EJECUCION` la plantilla no escribe: pasa los mismos controles de archivo, lectura y validación (V-02 acepta " +
    "los dos estados), pero se toma como la estructura completa —lo que el archivo no trae se propone quitar— y se " +
    "compara con el proyecto vivo. Las líneas del presupuesto que el archivo no puede expresar (rubro deshabilitado o " +
    "suspendido, línea sin actividad o con una actividad que ya no está) se llevan sin cambios y no se proponen quitar. " +
    "Con `modo=validar` responde 200 con el plan (`cambios`) y su `resumen`, sin crear nada. Al aplicar crea una sola " +
    "solicitud `PLANTILLA` `PENDIENTE` sobre la versión vigente, con el plan en `detalle` y auditoría `SOLICITAR`, y " +
    "responde 202; nada cambia hasta que otro `ADMINISTRADOR`/`GERENCIA` la apruebe. Una plantilla que no cambia nada " +
    "responde 400 VALIDATION_ERROR y un proyecto sin versión aprobada, 409 INVALID_STATE. " +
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
    200: {
      description: "Validación (Borrador o ejecución) o importación aplicada (Borrador).",
      content: { "application/json": { schema: ImportResultSchema } },
    },
    202: {
      description: "En ejecución: solicitud de modificación `PLANTILLA` creada, pendiente de aprobación.",
      content: { "application/json": { schema: PropuestaPlantillaSchema } },
    },
    400: {
      description:
        "Archivo ilegible, tipo no válido, plantilla con errores (VALIDATION_ERROR, con `reporte` cuando aplica) o, en " +
        "ejecución, una plantilla que no cambia nada del proyecto.",
      content: { "application/json": { schema: ImportBadRequestSchema } },
    },
    ...standardErrorResponses([401, 403, 404, 409, 413, 500]),
  },
});
