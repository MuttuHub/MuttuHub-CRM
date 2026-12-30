// OpenAPI path registrations for /api/v1/tasks/* — CRM + Kanban tasks. Follows
// the pattern established in src/lib/openapi/paths/notifications.ts: read the
// actual route.ts first, then register exactly what it does (same status
// codes, same field names, same auth/scope rules).
//
// Scope model (src/lib/api/crm.ts):
//   - READ (loadTaskForRead, used by GET detail/comments/attachments/subtasks):
//     every role reads any task, like the board. The attachment list leaves out
//     files linked to a restricted document for who can neither edit the task
//     nor read restricted documents.
//   - WRITE (getTaskForWrite, used by PATCH/DELETE/status/POST
//     comments/attachments/subtasks):
//     COLABORADOR can act when they are the task's responsable OR the
//     responsable of the task's linked client. Full roles (ADMINISTRADOR,
//     GERENCIA, COORDINADOR) read/write everything either way.

import { z } from "zod";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";
import { TASK_SCHEMA } from "@/app/api/v1/tasks/route";
import { TASK_PATCH_SCHEMA } from "@/app/api/v1/tasks/[id]/route";
import { STATUS_SCHEMA } from "@/app/api/v1/tasks/[id]/status/route";
import { COMMENT_SCHEMA } from "@/app/api/v1/tasks/[id]/comments/route";
import { SUBTASK_SCHEMA } from "@/app/api/v1/tasks/[id]/subtasks/route";
import { SUBTASK_PATCH_SCHEMA } from "@/app/api/v1/tasks/[id]/subtasks/[subtaskId]/route";

const READ_SCOPE_NOTE =
  "Alcance de lectura: cualquier rol lee cualquier tarea, igual que en el tablero. Leerla no da permiso para " +
  "editarla: `puede_editar` lo indica y las rutas de escritura lo vuelven a comprobar.";
const ADJUNTOS_SCOPE_NOTE =
  "Quien no puede editar la tarea ni leer documentos restringidos no recibe los adjuntos vinculados a un documento " +
  "de categoría restringida.";
const WRITE_SCOPE_NOTE =
  "Alcance de escritura: COLABORADOR solo edita tareas donde es responsable (o del cliente vinculado, si aplica); " +
  "el resto de roles edita todas.";
const PROYECTO_NOTE =
  "V2: `proyecto_id` opcional vincula la tarea a un proyecto. 400 VALIDATION_ERROR si el proyecto no existe o fue " +
  "eliminado, o si la tarea también tiene `oportunidad_id` y el proyecto no es el de esa oportunidad; 403 FORBIDDEN " +
  "si el usuario no puede ver el proyecto.";
const BLOQUEO_NOTE =
  "Regla BLOQUEADA: si `estado` (o el estado resultante) es 'BLOQUEADA', `motivo_bloqueo` es obligatorio " +
  "(400 VALIDATION_ERROR sin él). Al salir de BLOQUEADA hacia cualquier otro estado, el motivo guardado se " +
  "limpia siempre en el servidor, sin importar lo que envíe el cliente.";

// ---------------------------------------------------------------------------
// Shared component schemas
// ---------------------------------------------------------------------------

const EstadoTareaSchema = z
  .enum(["POR_HACER", "EN_CURSO", "EN_REVISION", "COMPLETADA", "BLOQUEADA", "EN_ESPERA", "CANCELADA"])
  .openapi("EstadoTarea");
const OrigenTareaSchema = z.enum(["CRM", "KANBAN", "AMBOS"]).openapi("OrigenTarea");
const PrioridadTareaSchema = z.enum(["ALTA", "MEDIA", "BAJA"]).openapi("PrioridadTarea");

const TaskItemSchema = registry.register(
  "TaskItem",
  z.object({
    id: z.string().uuid(),
    titulo: z.string(),
    descripcion: z.string().nullable(),
    responsable_id: z.string().uuid(),
    responsable_nombre: z.string(),
    cliente_id: z.string().uuid().nullable(),
    cliente_nombre: z.string().nullable(),
    oportunidad_id: z.string().uuid().nullable().openapi({
      description: "opportunity-task-linking (D1): FK compuesta con cliente_id — nunca cruza clientes.",
    }),
    oportunidad_nombre: z.string().nullable(),
    oportunidad_fase: z.enum(["PROSPECCION", "EJECUCION"]).nullable().openapi({
      description: "RNF-C01: alimenta el chip ámbar/esmeralda del tablero. Null si no hay oportunidad vinculada.",
    }),
    proyecto_id: z.string().uuid().nullable().openapi({
      description: "V2: vínculo directo de la tarea con un proyecto (`tareas.proyecto_id`), tal como está guardado.",
    }),
    proyecto: z.object({ id: z.string().uuid(), codigo: z.string() }).nullable().openapi({
      description: "V2 + D3: el proyecto de la tarea — el vínculo directo `proyecto_id` si existe; si no, el proyecto en que se convirtió su oportunidad (relación 1:1). Null si no hay proyecto o fue eliminado. El acceso al proyecto lo decide `GET /projects/{id}` (403/404).",
    }),
    estado: EstadoTareaSchema,
    origen: OrigenTareaSchema,
    prioridad: PrioridadTareaSchema.nullable(),
    fecha_entrega: z.string().datetime().nullable(),
    etiquetas: z.array(z.string()),
    motivo_bloqueo: z.string().nullable(),
    comentarios_count: z.number().int(),
    subtotal: z.number().int().openapi({ description: "Total de subtareas de la tarjeta." }),
    subtotal_hechas: z
      .number()
      .int()
      .optional()
      .openapi({ description: "Subtareas completadas; solo presente cuando el endpoint agrega el conteo (list/detail)." }),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    puede_editar: z.boolean().openapi({
      description:
        "PR 2 + PR 4: false ⇒ el usuario actual no puede modificar esta tarea (403 en PATCH/DELETE). " +
        "La UI deshabilita el drag del kanban, los campos del diálogo y oculta los controles destructivos " +
        "en función de este flag. El servidor es la autoridad: un valor true en el body se ignora.",
    }),
  }),
);

const TaskCommentSchema = registry.register(
  "TaskComment",
  z.object({
    id: z.string().uuid(),
    autor_id: z.string().uuid(),
    texto: z.string(),
    created_at: z.string().datetime(),
    autor_nombre: z.string(),
    puede_editar: z.boolean().openapi({
      description:
        "PR 2 + PR 4: heredado del padre (todos los comentarios de una tarea comparten el mismo flag " +
        "que la tarea que los contiene).",
    }),
  }),
);

const TaskDetailSchema = registry.register(
  "TaskDetail",
  z.object({
    id: z.string().uuid(),
    titulo: z.string(),
    descripcion: z.string().nullable(),
    responsable_id: z.string().uuid(),
    responsable_nombre: z.string(),
    cliente_id: z.string().uuid().nullable(),
    cliente_nombre: z.string().nullable(),
    oportunidad_id: z.string().uuid().nullable().openapi({
      description: "opportunity-task-linking (D1): FK compuesta con cliente_id — nunca cruza clientes.",
    }),
    oportunidad_nombre: z.string().nullable(),
    oportunidad_fase: z.enum(["PROSPECCION", "EJECUCION"]).nullable(),
    proyecto_id: z.string().uuid().nullable(),
    proyecto: z.object({ id: z.string().uuid(), codigo: z.string() }).nullable(),
    estado: EstadoTareaSchema,
    origen: OrigenTareaSchema,
    prioridad: PrioridadTareaSchema.nullable(),
    fecha_entrega: z.string().datetime().nullable(),
    etiquetas: z.array(z.string()),
    motivo_bloqueo: z.string().nullable(),
    comentarios_count: z.number().int(),
    subtotal: z.number().int(),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    puede_editar: z.boolean().openapi({
      description: "PR 2 + PR 4: mismo flag que la lista; ver TaskItem.puede_editar.",
    }),
    comentarios: z.array(TaskCommentSchema).openapi({ description: "Hilo completo, orden ascendente." }),
  }),
);

const TaskAttachmentSchema = registry.register(
  "TaskAttachment",
  z.object({
    id: z.string().uuid(),
    nombre: z.string(),
    tamano_bytes: z.number().int(),
    created_at: z.string().datetime(),
  }),
);

const TaskAttachmentCreatedSchema = registry.register(
  "TaskAttachmentCreated",
  z.object({
    id: z.string().uuid(),
    nombre: z.string(),
    tamano_bytes: z.number().int(),
    created_at: z.string().datetime(),
    download_url: z
      .string()
      .url()
      .nullable()
      .openapi({
        description:
          "Signed URL de Supabase Storage (60 s). BUG FIX: antes se devolvía el objeto { signedUrl, path } " +
          "completo bajo este campo en vez de la URL; ahora es siempre un string plano (o null si la firma falló).",
      }),
  }),
);

const SubtaskSchema = registry.register(
  "Subtask",
  z.object({
    id: z.string().uuid(),
    titulo: z.string(),
    completada: z.boolean(),
    tarea_id: z.string().uuid(),
  }),
);

const TaskReportPersonaSchema = z.object({
  id: z.string().uuid(),
  nombre: z.string(),
  asignadas: z.number().int(),
  en_curso: z.number().int(),
  vencidas: z.number().int(),
  completadas: z.number().int(),
  a_tiempo: z.number().int(),
  tarde: z.number().int(),
});

const TaskReportSchema = registry.register(
  "TaskReport",
  z.object({
    rango: z.enum(["week", "month", "quarter", "all"]),
    resumen: z.object({
      total_asignadas: z.number().int(),
      vencidas_activas: z.number().int(),
      completadas: z.number().int(),
      tasa_cumplimiento: z.number().int().openapi({ description: "completadas / asignadas * 100, redondeado." }),
      a_tiempo: z.number().int(),
      tarde: z.number().int(),
    }),
    por_persona: z.array(TaskReportPersonaSchema),
    por_estado: z.array(z.object({ estado: EstadoTareaSchema, cantidad: z.number().int() })),
    por_cliente: z.array(z.object({ id: z.string().uuid(), nombre: z.string(), cantidad: z.number().int() })),
  }),
);

// Shared list/export/report query params (parseTaskFilters in
// src/app/api/v1/tasks/route.ts). `responsable` is accepted but silently
// ignored for COLABORADOR — their scope is forced downstream regardless.
const TaskFilterQueryFields = {
  q: z.string().optional().openapi({ description: "Búsqueda de texto libre en título, descripción o nombre del cliente." }),
  estado: EstadoTareaSchema.optional(),
  origen: OrigenTareaSchema.optional(),
  responsable: z
    .string()
    .optional()
    .openapi({ description: "Filtra por responsable_id. Cualquier rol puede filtrar por cualquier responsable (lectura global desde PR 3)." }),
  cliente: z.string().optional(),
  oportunidad: z.string().optional().openapi({
    description: "opportunity-task-linking: filtra por oportunidad_id — solo tareas vinculadas a esa oportunidad.",
  }),
  // PR 6 (close-phase-1): prioridad / etiqueta / fecha_entrega_desde /
  // fecha_entrega_hasta son cláusulas del servidor ahora (antes eran
  // filtros locales sobre la página de 100 filas — el "tope de 100" del
  // plan). Se aplican ANTES del paginado; el `total` del response los
  // EXCLUYE a propósito (banner "Mostrando N de M tareas" honesto).
  prioridad: PrioridadTareaSchema.optional().openapi({ description: "PR 6: filtro server-side por prioridad." }),
  etiqueta: z
    .string()
    .optional()
    .openapi({ description: "PR 6: filtra tareas cuya lista `etiquetas` contiene esta cadena (Prisma `etiquetas: { has }`)." }),
  fecha_entrega_desde: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .openapi({ description: "PR 6: rango inferior (YYYY-MM-DD, inclusive). Se combina con vencidas si ambos están activos." }),
  fecha_entrega_hasta: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .openapi({ description: "PR 6: rango superior (YYYY-MM-DD, inclusive — fin del día en UTC)." }),
  vencidas: z
    .enum(["true", "false"])
    .optional()
    .openapi({ description: "Si es 'true', filtra tareas vencidas (fecha_entrega anterior a hoy en Bogotá) en estado abierto. Se combina con fecha_entrega_* si están presentes." }),
};

const TaskListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional().openapi({ description: "Página (>= 1). Default 1." }),
  limit: z.coerce.number().int().min(1).max(100).optional().openapi({ description: "Tamaño de página (1-100). Default 25." }),
  ...TaskFilterQueryFields,
});

const TaskExportQuerySchema = z.object({
  rango: z
    .enum(["week", "month", "quarter", "all"])
    .optional()
    .openapi({
      description:
        "Período, con la misma semántica que GET /tasks/report: week=7d, month=30d, quarter=90d; las COMPLETADA " +
        "por completed_at y las abiertas por updated_at. Sin `rango` (o con all) no se filtra por fechas.",
    }),
  ...TaskFilterQueryFields,
});

const TaskReportQuerySchema = z.object({
  rango: z
    .enum(["week", "month", "quarter", "all"])
    .optional()
    .openapi({ description: "Ventana sobre updated_at: week=7d, month=30d (default), quarter=90d, all=sin límite." }),
  ...TaskFilterQueryFields,
});

const TaskIdParams = z.object({ id: z.string().uuid() });
const TaskAttachmentParams = z.object({ id: z.string().uuid(), attachmentId: z.string().uuid() });
const TaskSubtaskParams = z.object({ id: z.string().uuid(), subtaskId: z.string().uuid() });

// ---------------------------------------------------------------------------
// GET/POST /api/v1/tasks
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks",
  tags: ["Tareas"],
  summary: "Lista de tareas (CRM + Kanban) con búsqueda, filtros y paginación",
  description:
    "Lectura global (PR 3): cualquier rol autenticado ve todas las tareas. Incluye el conteo de subtareas " +
    "completadas por tarjeta en una sola query agregada. PR 6: prioridad / etiqueta / fecha_entrega_* son " +
    "cláusulas del servidor — el `total` del response los EXCLUYE para que el banner de truncado del kanban " +
    "sea honesto sobre el corte, no sobre los filtros.",
  security: [{ sessionCookie: [] }],
  request: { query: TaskListQuerySchema },
  responses: {
    200: {
      description: "Página de tareas.",
      content: {
        "application/json": {
          schema: z.object({
            page: z.number().int(),
            limit: z.number().int(),
            total: z
              .number()
              .int()
              .openapi({
                description:
                  "PR 6: total SIN prioridad / etiqueta / fecha_entrega_* (es el corte real, no el filtro). " +
                  "Si M > N (donde N = items.length), el kanban pinta 'Mostrando N de M tareas'.",
              }),
            items: z.array(TaskItemSchema),
          }),
        },
      },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/tasks",
  tags: ["Tareas"],
  summary: "Crea una tarea",
  description:
    "COLABORADOR: el `responsable_id` enviado se ignora y se fuerza a la propia sesión (no puede crear tareas " +
    "para otra persona); el resto de roles puede asignar cualquier responsable activo. " +
    BLOQUEO_NOTE +
    " " +
    PROYECTO_NOTE,
  security: [{ sessionCookie: [] }],
  request: { body: { content: { "application/json": { schema: TASK_SCHEMA } } } },
  responses: {
    201: {
      description: "Tarea creada.",
      content: { "application/json": { schema: z.object({ task: TaskItemSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET/PATCH/DELETE /api/v1/tasks/{id}
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}",
  tags: ["Tareas"],
  summary: "Detalle de una tarea, con su hilo de comentarios completo",
  description: READ_SCOPE_NOTE,
  security: [{ sessionCookie: [] }],
  request: { params: TaskIdParams },
  responses: {
    200: {
      description: "Tarea con comentarios (orden ascendente).",
      content: { "application/json": { schema: z.object({ task: TaskDetailSchema }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/tasks/{id}",
  tags: ["Tareas"],
  summary: "Actualiza campos de una tarea (parcial)",
  description: `${WRITE_SCOPE_NOTE} ${BLOQUEO_NOTE} ${PROYECTO_NOTE} Envía al menos un campo (400 si el cuerpo llega vacío).`,
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskIdParams,
    body: { content: { "application/json": { schema: TASK_PATCH_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Tarea actualizada.",
      content: { "application/json": { schema: z.object({ task: TaskItemSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/tasks/{id}",
  tags: ["Tareas"],
  summary: "Elimina (soft delete) una tarea",
  description: `${WRITE_SCOPE_NOTE} Marca \`deleted_at\`; no borra la fila.`,
  security: [{ sessionCookie: [] }],
  request: { params: TaskIdParams },
  responses: {
    204: { description: "Tarea eliminada. Sin cuerpo." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/tasks/{id}/status
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "patch",
  path: "/api/v1/tasks/{id}/status",
  tags: ["Tareas"],
  summary: "Mueve una tarea a otro estado (drag & drop del Kanban)",
  description: `${WRITE_SCOPE_NOTE} ${BLOQUEO_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskIdParams,
    body: { content: { "application/json": { schema: STATUS_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Tarea con el nuevo estado.",
      content: { "application/json": { schema: z.object({ task: TaskItemSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET/POST /api/v1/tasks/{id}/comments
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}/comments",
  tags: ["Tareas"],
  summary: "Hilo de comentarios de una tarea (orden ascendente)",
  description:
    `${READ_SCOPE_NOTE} BUG FIX reciente: esta ruta antes solo tenía POST y devolvía 405 ante cualquier GET — ` +
    "src/hooks/kanban.ts's useComments() siempre llamó GET, así que cada apertura del diálogo de tarea fallaba. " +
    "Ahora devuelve el hilo completo con el nombre del autor ya resuelto (join en memoria, sin N+1).",
  security: [{ sessionCookie: [] }],
  request: { params: TaskIdParams },
  responses: {
    200: {
      description: "Comentarios de la tarea.",
      content: { "application/json": { schema: z.object({ comentarios: z.array(TaskCommentSchema) }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/tasks/{id}/comments",
  tags: ["Tareas"],
  summary: "Agrega un comentario al hilo de la tarea",
  description:
    `${WRITE_SCOPE_NOTE} El autor siempre es el usuario de la sesión — nunca un campo que envíe el cliente. ` +
    "El hilo es inmutable por diseño (ComentarioTarea no tiene updated_at ni deleted_at): no existen PATCH/DELETE.",
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskIdParams,
    body: { content: { "application/json": { schema: COMMENT_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Comentario creado.",
      content: { "application/json": { schema: z.object({ comentario: TaskCommentSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET/POST /api/v1/tasks/{id}/attachments
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}/attachments",
  tags: ["Tareas"],
  summary: "Lista los adjuntos de una tarea",
  description: `${READ_SCOPE_NOTE} ${ADJUNTOS_SCOPE_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { params: TaskIdParams },
  responses: {
    200: {
      description: "Adjuntos de la tarea (más reciente primero).",
      content: { "application/json": { schema: z.object({ adjuntos: z.array(TaskAttachmentSchema) }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/tasks/{id}/attachments",
  tags: ["Tareas"],
  summary: "Sube un adjunto a la tarea (multipart/form-data o JSON de confirmación)",
  description:
    `${WRITE_SCOPE_NOTE} Límite 25 MB por defecto (configurable vía MAX_FILE_SIZE_MB; 413 FILE_TOO_LARGE por encima). ` +
    "Solo se aceptan PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), JPG, JPEG o PNG: validado por extensión " +
    "Y por MIME (400 VALIDATION_ERROR si alguno no matchea; se aceptan MIME vacío o application/octet-stream para " +
    "clientes como curl, que mandan ese valor aunque el archivo sea válido). Se sube al bucket " +
    "de Supabase Storage con el cliente de service role; sin credenciales de Supabase configuradas, 500 " +
    "INTERNAL_ERROR (el storage no puede funcionar sin ellas). `download_url` en la respuesta es un signed URL " +
    "de 60 s (string plano; ver nota en TaskAttachmentCreated). Alternativa ADR-13: `application/json` con " +
    "`{ storage_path, nombre, tamano_bytes, tipo_mime? }` confirma un objeto subido directamente a Storage con un " +
    "signed URL de POST /api/v1/uploads/sign (el servidor verifica que la ruta pertenezca a esta tarea y que el " +
    "objeto exista y no supere lo declarado).",
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskIdParams,
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({ file: z.string().openapi({ format: "binary", description: "Campo de formulario 'file'." }) }),
        },
        "application/json": {
          schema: z.object({
            storage_path: z.string().openapi({
              description:
                "Key elegido por el servidor al firmar (POST /api/v1/uploads/sign); debe empezar por tareas/{id}/.",
            }),
            nombre: z.string(),
            tamano_bytes: z.number().int().positive(),
            tipo_mime: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Adjunto creado.",
      content: { "application/json": { schema: z.object({ adjunto: TaskAttachmentCreatedSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 413, 500]),
  },
});

// ---------------------------------------------------------------------------
// POST /api/v1/tasks/{id}/attachments/from-document
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "post",
  path: "/api/v1/tasks/{id}/attachments/from-document",
  tags: ["Tareas"],
  summary: "Adjunta un documento del Repositorio a la tarea (sin re-subir)",
  description:
    "Inverso de mirrorAttachmentAsDocument (plan Fase 2, 4C): reutiliza el storage_path de la versión activa " +
    "del documento y crea la fila AdjuntoTarea. Dos gates obligatorios: getTaskForWrite (la escritura es sobre " +
    "la tarea) Y loadDocumentForRead (los adjuntos de tarea NO revalidan Documento.categoria al descargar — sin " +
    "este segundo gate un COLABORADOR adjuntaría un documento Legal a su propia tarea y lo bajaría; 403).",
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskIdParams,
    body: {
      content: {
        "application/json": {
          schema: z.object({ documento_id: z.string().openapi({ description: "Id del documento del Repositorio." }) }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Adjunto creado a partir del documento.",
      content: { "application/json": { schema: z.object({ adjunto: TaskAttachmentCreatedSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET /api/v1/tasks/{id}/attachments/{attachmentId}/download
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}/attachments/{attachmentId}/download",
  tags: ["Tareas"],
  summary: "Redirige a un signed URL de descarga del adjunto",
  description:
    "Cualquier rol descarga los adjuntos de cualquier tarea, salvo los vinculados a un documento de categoría " +
    "restringida: 403 FORBIDDEN para quien no puede leer esa categoría, aunque la tarea sea suya. " +
    "Responde 302 con `Location` apuntando a un signed URL de Supabase Storage válido por 60 s, en vez de un cuerpo " +
    "JSON. El adjunto debe pertenecer a la tarea del path (404 si no). Fallos de storage devuelven un envelope 500.",
  security: [{ sessionCookie: [] }],
  request: { params: TaskAttachmentParams },
  responses: {
    302: { description: "Redirección al signed URL del archivo en Supabase Storage (60 s de validez)." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET/POST /api/v1/tasks/{id}/subtasks
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/{id}/subtasks",
  tags: ["Tareas"],
  summary: "Checklist de subtareas de una tarjeta",
  description: `${READ_SCOPE_NOTE} Lista plana, sin paginar. No forma parte del contrato §8.2 (agregada en §5.2).`,
  security: [{ sessionCookie: [] }],
  request: { params: TaskIdParams },
  responses: {
    200: {
      description: "Subtareas de la tarea.",
      content: { "application/json": { schema: z.object({ subtareas: z.array(SubtaskSchema) }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/tasks/{id}/subtasks",
  tags: ["Tareas"],
  summary: "Crea un ítem de checklist en la tarea",
  description: WRITE_SCOPE_NOTE,
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskIdParams,
    body: { content: { "application/json": { schema: SUBTASK_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Subtarea creada.",
      content: { "application/json": { schema: z.object({ subtarea: SubtaskSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// PATCH/DELETE /api/v1/tasks/{id}/subtasks/{subtaskId}
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "patch",
  path: "/api/v1/tasks/{id}/subtasks/{subtaskId}",
  tags: ["Tareas"],
  summary: "Edita el título y/o el estado de una subtarea",
  description: `${WRITE_SCOPE_NOTE} Envía al menos un campo (400 si el cuerpo llega vacío). 404 si la subtarea no pertenece a la tarea del path.`,
  security: [{ sessionCookie: [] }],
  request: {
    params: TaskSubtaskParams,
    body: { content: { "application/json": { schema: SUBTASK_PATCH_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Subtarea actualizada.",
      content: { "application/json": { schema: z.object({ subtarea: SubtaskSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/tasks/{id}/subtasks/{subtaskId}",
  tags: ["Tareas"],
  summary: "Elimina un ítem de checklist",
  description:
    `${WRITE_SCOPE_NOTE} Hard delete: Subtarea no tiene deleted_at en el esquema y el PRD no exige soft delete ` +
    "para checklist items. 404 si la subtarea no pertenece a la tarea del path.",
  security: [{ sessionCookie: [] }],
  request: { params: TaskSubtaskParams },
  responses: {
    204: { description: "Subtarea eliminada. Sin cuerpo." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET /api/v1/tasks/export
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/export",
  tags: ["Tareas"],
  summary: "Exporta las tareas filtradas a un .xlsx",
  description:
    "Mismos filtros que GET /tasks (parseTaskFilters + buildTaskWhere); lectura global (PR 3), cualquier " +
    "rol ve el mismo conjunto filtrado. Cap de EXPORT_MAX_ROWS = 500 filas (las primeras 500 del conjunto " +
    "filtrado, orden updated_at desc) — no hay paginación en este endpoint. Columnas en español; subtareas " +
    "como 'completadas/total'. PR 6: cada exportación escribe una fila en `auditoria` con `accion='exportar'`, " +
    "usuario_id, cantidad de filas y filtros aplicados en `cambios` (best-effort — un fallo de auditoría NO " +
    "falla la exportación). `rango` (opcional) acota al mismo período que el reporte de Reportes › Tareas y " +
    "queda registrado en los filtros auditados; un valor fuera de week|month|quarter|all responde 400.",
  security: [{ sessionCookie: [] }],
  request: { query: TaskExportQuerySchema },
  responses: {
    200: {
      description: "Archivo .xlsx (hasta 500 filas).",
      content: {
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
          schema: z.string().openapi({ format: "binary" }),
        },
      },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET /api/v1/tasks/report
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/tasks/report",
  tags: ["Tareas"],
  summary: "Reporte de equipo: resumen, por persona, por estado y por cliente",
  description:
    "No forma parte del contrato §8.2 (agregado para el hito Kanban, §5.4). Mismos filtros y alcance de roles " +
    "que GET /tasks; la lectura es global. `por_persona` solo lista a las personas con tareas en el período " +
    "(sin filas en cero). `rango` (week=7d, month=30d default, quarter=90d, all=sin límite) acota las COMPLETADA " +
    "por `completed_at` y las abiertas por `updated_at`. 'A tiempo' = COMPLETADA cuyo cierre " +
    "(`completed_at`, o `updated_at` antes del backfill) cae, en el calendario de Bogotá, a más tardar el día de " +
    "`fecha_entrega`; 'tarde' = un día posterior (las completadas sin fecha no cuentan en ninguno de los dos). " +
    "`meta.criterio_rango` explica esa regla en lenguaje llano para la UI.",
  security: [{ sessionCookie: [] }],
  request: { query: TaskReportQuerySchema },
  responses: {
    200: {
      description: "Reporte agregado.",
      content: { "application/json": { schema: TaskReportSchema } },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});
