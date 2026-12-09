// OpenAPI path registration for the S8 modification requests (E-26, RF-26..RF-28). Registered from the
// actual route files: same status codes, same field names, same auth rules.
//
// 3.14 (odd/tasks/plantilla-solicitud-modificacion.md): a PLANTILLA request is created by the template upload
// (`POST /import` on an EN_EJECUCION project, see project-template.ts), never by `POST /modifications`; its
// `detalle` is the change plan (`CambioPlanPlantilla`), and its approval answers the plan rules too.

import { z } from "zod";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";

const ProjectParams = z.object({ id: z.string().uuid() });

const DetalleItemSchema = registry.register(
  "DetalleModificacion",
  z.object({
    elemento: z.enum(["presupuesto", "programacion", "proyecto", "actividad", "entregable", "indicador"]),
    clave: z.string().openapi({
      example: "1.1|R12",
      description:
        "Clave de negocio: la línea del presupuesto, actividad y rubro (`1.1|R12`; el código de rubro solo en una " +
        "línea sin actividad o un rubro nuevo) en `presupuesto`, la línea y el mes (`1.1|R12|AAAA-MM`) en " +
        "`programacion`, `proyecto`, o el código de la actividad, entregable o indicador. Una clave con solo el " +
        "rubro (solicitudes anteriores) vale cuando el rubro tiene una única línea; con varias se rechaza " +
        "(`CLAVE_AMBIGUA`).",
    }),
    campo: z.string().optional().openapi({
      example: "asignado",
      description:
        "`asignado` (presupuesto), `valor` (programacion), `fecha_inicio`/`fecha_fin` (proyecto), " +
        "`semana_inicio`/`semana_fin` (actividad), `cantidad_meta`/`descripcion`/`unidad` (entregable), " +
        "`meta`/`nombre`/`unidad` (indicador). Por defecto `asignado` o `valor`.",
    }),
    antes: z.string().openapi({ description: "Valor que el solicitante vio; debe coincidir con el vigente." }),
    despues: z.string().openapi({ description: "Valor propuesto." }),
  }),
);

const ValoresPlanSchema = z.record(z.string(), z.string().nullable()).nullable();

/** 3.14 T1: one operation of a PLANTILLA plan (`CambioPlan`, src/lib/proyectos/plantilla-cambios.ts). */
export const CambioPlanSchema = registry.register(
  "CambioPlanPlantilla",
  z.object({
    elemento: z.enum(["proyecto", "presupuesto", "programacion", "objetivo", "actividad", "entregable", "indicador", "linea", "municipio"]),
    clave: z.string().openapi({
      example: "A1.1|R12",
      description:
        "Clave de negocio, la misma de la comparación de versiones: `proyecto`, el código del objetivo, actividad, " +
        "entregable o indicador, la línea del presupuesto (`A1.1|R12`), la línea y el mes (`A1.1|R12|AAAA-MM`), el " +
        "código de la línea estratégica o `Municipio (Departamento)`.",
    }),
    accion: z.enum(["crear", "actualizar", "quitar"]),
    antes: ValoresPlanSchema.openapi({
      description: "`crear`: nulo. `actualizar`: los campos que cambian, como estaban. `quitar`: la fila completa que se quita.",
    }),
    despues: ValoresPlanSchema.openapi({
      description: "`crear`: la fila completa que se crea. `actualizar`: los campos que cambian, como quedan. `quitar`: nulo.",
    }),
  }).openapi({ description: "Valores como texto (dinero y cantidades como decimal)." }),
);

const ConteoAccionesSchema = {
  crear: z.number().int(),
  actualizar: z.number().int(),
  quitar: z.number().int(),
};

/** 3.14 T1: the counts of a plan (`resumenPlan`). */
export const ResumenPlanSchema = registry.register(
  "ResumenPlanPlantilla",
  z.object({
    total: z.number().int(),
    porAccion: z.object(ConteoAccionesSchema),
    porElemento: z
      .array(z.object({ elemento: CambioPlanSchema.shape.elemento, ...ConteoAccionesSchema }))
      .openapi({ description: "Solo los elementos que el plan toca, en el orden del plan." }),
  }),
);

const Persona = z.object({ id: z.string().uuid(), nombre: z.string().nullable() });

export const SolicitudModificacionSchema = registry.register(
  "SolicitudModificacion",
  z.object({
    id: z.string().uuid(),
    tipo: z.enum(["TRASLADO", "ADICION", "REDUCCION", "REPROGRAMACION", "CRONOGRAMA", "ENTREGABLES", "PLANTILLA"]).openapi({
      description: "`PLANTILLA` solo la crea la subida de la plantilla en un proyecto en ejecución (`POST /import`).",
    }),
    motivo: z.string(),
    detalle: z.union([z.array(DetalleItemSchema), z.array(CambioPlanSchema)]).openapi({
      description:
        "Los ítems del formulario en los tipos manuales; en `PLANTILLA`, el plan de cambios del proyecto vigente al que " +
        "describe la plantilla (crear, actualizar y quitar).",
    }),
    version_base_numero: z.number().int(),
    estado: z.enum(["PENDIENTE", "APROBADA", "RECHAZADA"]),
    solicitado_por: Persona,
    solicitado_at: z.string().datetime(),
    decidido_por: Persona.nullable(),
    decidido_at: z.string().datetime().nullable(),
    comentario_decision: z.string().nullable(),
    version_numero: z.number().int().nullable().openapi({ description: "Versión creada por la aprobación." }),
  }),
);

const ReglaSchema = registry.register(
  "ReglaModificacion",
  z.object({
    codigo: z.string().openapi({
      example: "A_MENOR_QUE_EJECUTADO",
      description:
        "TRASLADO_CAMBIA_TOTAL, ADICION_NO_AUMENTA, REDUCCION_NO_DISMINUYE, A_MENOR_QUE_EJECUTADO, PERIODO_PASADO, " +
        "PROGRAMACION_DESCUADRADA, PERIODO_FUERA_DE_RANGO, ELEMENTO_NO_PERMITIDO, ELEMENTO_INEXISTENTE, " +
        "ANTES_DESACTUALIZADO, SEMANAS_INVALIDAS, FECHAS_INVALIDAS, VALOR_INVALIDO, DETALLE_DUPLICADO, DETALLE_VACIO, " +
        "CLAVE_AMBIGUA. Solo al aprobar una solicitud `PLANTILLA`: TOTAL_DESCUADRADO (el valor total no es la suma de " +
        "las líneas), QUITAR_CON_HISTORIAL (quita algo con gastos, avances, mediciones o beneficiarios), " +
        "QUITAR_CON_DEPENDIENTES (quita un padre y deja a sus hijos), CODIGO_EN_USO (crea un código que el proyecto " +
        "conserva) y PADRE_INEXISTENTE (la fila cuelga de un padre que no está en el proyecto ni en el plan).",
    }),
    mensaje: z.string(),
    clave: z.string().optional(),
  }),
);

const ReglasError = z.object({
  error: z.string(),
  code: z.literal("VALIDATION_ERROR"),
  reglas: z.array(ReglaSchema).optional().openapi({ description: "Todas las reglas incumplidas, no solo la primera." }),
});

const SolicitudBody = registry.register(
  "SolicitudModificacionBody",
  z.object({
    tipo: z.enum(["TRASLADO", "ADICION", "REDUCCION", "REPROGRAMACION", "CRONOGRAMA", "ENTREGABLES"]),
    motivo: z.string().min(1).max(1000),
    detalle: z.array(DetalleItemSchema).min(1).max(500),
  }),
);

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/modifications",
  tags: ["Projects"],
  summary: "Lista las solicitudes de modificación del proyecto, la más reciente primero",
  description: "Cualquiera que pueda leer el proyecto (404 -> 403).",
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams },
  responses: {
    200: {
      description: "Solicitudes.",
      content: { "application/json": { schema: z.object({ solicitudes: z.array(SolicitudModificacionSchema) }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/modifications",
  tags: ["Projects"],
  summary: "Solicita una modificación del proyecto (traslado, adición, reducción, reprogramación, cronograma o entregables)",
  description:
    "`ADMINISTRADOR`/`GERENCIA`, o un `COORDINADOR`/`COLABORADOR` miembro activo del proyecto. Solo con el proyecto en `EN_EJECUCION` " +
    "y con línea base aprobada (404 -> 403 -> 409 -> 400). El detalle se valida contra el proyecto vigente con las mismas " +
    "reglas de la aprobación (RF-28): el traslado no cambia el total, la adición aumenta y la reducción disminuye, el " +
    "asignado nunca queda por debajo de lo ya ejecutado y, según el parámetro `modificacion_bloquea_periodos_pasados`, " +
    "los periodos transcurridos no se reprograman. El valor total de una adición o reducción se deriva (suma de A): no " +
    "viaja en el detalle. La solicitud queda `PENDIENTE` contra la versión vigente. El cuerpo no acepta el tipo " +
    "`PLANTILLA`: esa solicitud la arma `POST /api/v1/projects/{id}/import`.",
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams, body: { required: true, content: { "application/json": { schema: SolicitudBody } } } },
  responses: {
    201: { description: "Solicitud registrada.", content: { "application/json": { schema: z.object({ solicitud: SolicitudModificacionSchema }) } } },
    400: { description: "Cuerpo inválido o reglas incumplidas (`reglas`).", content: { "application/json": { schema: ReglasError } } },
    409: { description: "El proyecto no está en ejecución o no tiene línea base aprobada." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

const ModificationParams = z.object({ id: z.string().uuid(), modificationId: z.string().uuid() });

const AprobacionModificacionSchema = registry.register(
  "AprobacionModificacion",
  z.object({
    version: z.object({ id: z.string().uuid(), numero: z.number().int().min(1), aprobado_at: z.string().datetime() }),
    solicitud: SolicitudModificacionSchema,
  }),
);

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/modifications/{modificationId}/approve",
  tags: ["Projects"],
  summary: "Aprueba una solicitud de modificación: crea la versión N y aplica el cambio",
  description:
    "Solo `ADMINISTRADOR`/`GERENCIA` (404 -> 403 -> 404 -> 409). En una sola transacción, con el proyecto y las líneas " +
    "presupuestales bloqueadas: verifica que la solicitud siga pendiente y se base en la versión vigente, vuelve a juzgar " +
    "las reglas de RF-28 y REQ-GAS-06 con lo ejecutado leído bajo los bloqueos (400 con `reglas`), aplica los cambios, " +
    "guarda la versión N (inmutable) y registra la auditoría `APROBAR`. Sin cuerpo. Las demás solicitudes pendientes " +
    "siguen pendientes; aprobarlas después responde 409 porque su versión base ya no es la vigente. " +
    "Una solicitud `PLANTILLA` no la aprueba quien la pidió (403 FORBIDDEN). Su plan se revalida contra el proyecto " +
    "vivo con todas las reglas de RF-28 y las propias del plan (400 con `reglas`); las reglas que juzgan un estado " +
    "(fechas, semanas, cuadre por línea, periodos y total) solo bloquean un error que el plan introduce o cambia, no " +
    "uno que el proyecto ya tenía. Aplicar crea, actualiza y quita: una fila de la estructura se marca borrada, una " +
    "línea del presupuesto queda en $0, una celda de programación se borra y una línea estratégica o un municipio se " +
    "desvincula. La versión N guarda además objetivos, líneas estratégicas y municipios.",
  security: [{ sessionCookie: [] }],
  request: { params: ModificationParams },
  responses: {
    200: { description: "Modificación aprobada.", content: { "application/json": { schema: AprobacionModificacionSchema } } },
    400: { description: "La modificación ya no cumple las reglas (`reglas`).", content: { "application/json": { schema: ReglasError } } },
    403: { description: "No es `ADMINISTRADOR`/`GERENCIA`, o es una solicitud `PLANTILLA` que pidió el mismo usuario." },
    409: {
      description:
        "La solicitud ya fue decidida, se basa en una versión anterior o el proyecto no está en ejecución (suspendido, " +
        "cerrado o cancelado está congelado).",
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/modifications/{modificationId}/reject",
  tags: ["Projects"],
  summary: "Rechaza una solicitud de modificación",
  description:
    "Solo `ADMINISTRADOR`/`GERENCIA` (404 -> 403 -> 404 -> 409 -> 400). El comentario es obligatorio. La solicitud pasa a " +
    "`RECHAZADA` y no cambia ningún dato del proyecto; solo se rechaza una solicitud `PENDIENTE`.",
  security: [{ sessionCookie: [] }],
  request: {
    params: ModificationParams,
    body: { required: true, content: { "application/json": { schema: z.object({ comentario: z.string().min(1).max(1000) }) } } },
  },
  responses: {
    200: { description: "Solicitud rechazada.", content: { "application/json": { schema: z.object({ solicitud: SolicitudModificacionSchema }) } } },
    400: { description: "Falta el comentario." },
    409: { description: "La solicitud ya fue decidida o el proyecto está suspendido, cerrado o cancelado." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});
