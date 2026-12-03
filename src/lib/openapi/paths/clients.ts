// OpenAPI path registrations for /api/v1/clients/* (CRM module). Follows the
// pattern in src/lib/openapi/paths/notifications.ts: read the actual route.ts
// first, register exactly what it does — same status codes, same field
// names, same auth/scope rules.
//
// Scope rule enforced across every client-scoped route in this file (see
// src/lib/api/crm.ts): COLABORADOR solo ve/edita clientes donde es
// responsable; el resto de roles (ADMINISTRADOR, GERENCIA, COORDINADOR) ve/
// edita todos. Reads use `loadClientScoped`/an inline scoped `where` and
// return 404 NOT_FOUND for a client outside scope (no existence leak); writes
// use `getClientForWrite`/an inline check and return 403 FORBIDDEN for a
// client that is visible but not owned.

import { z } from "zod";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";
import { POST_CLIENT_SCHEMA } from "@/app/api/v1/clients/route";
import { PATCH_CLIENT_SCHEMA } from "@/app/api/v1/clients/[id]/route";
import { CONTACT_SCHEMA } from "@/app/api/v1/clients/[id]/contacts/route";
import { CONTACT_PATCH_SCHEMA } from "@/app/api/v1/clients/[id]/contacts/[contactId]/route";
import { LOG_ENTRY_SCHEMA } from "@/app/api/v1/clients/[id]/log/route";
import { OPORTUNIDAD_SCHEMA } from "@/app/api/v1/clients/[id]/opportunities/route";
import { OPORTUNIDAD_PATCH_SCHEMA } from "@/app/api/v1/clients/[id]/opportunities/[opportunityId]/route";
import { PROJECT_CREATE_FROM_OPPORTUNITY_SCHEMA } from "@/app/api/v1/projects/route";
import { ProjectItemV2Schema } from "@/lib/openapi/paths/projects";
import { TASK_SCHEMA } from "@/app/api/v1/tasks/route";

const SCOPE_NOTE =
  "Alcance: COLABORADOR solo ve/edita clientes donde es responsable; el resto de roles (ADMINISTRADOR, GERENCIA, COORDINADOR) ve/edita todos.";

const TipoClienteSchema = z
  .enum([
    "GOBIERNO_LOCAL",
    "GOBIERNO_NACIONAL",
    "COOPERANTE_MULTILATERAL",
    "EMPRESA_PRIVADA",
    "FUNDACION",
    "ALIADO_ACADEMICO",
    "ALIADO_ESTRATEGICO",
    "OTRO",
  ])
  .openapi("TipoCliente");

const EstadoClienteSchema = z
  .enum([
    "PROSPECTO",
    "EN_ACERCAMIENTO",
    "CLIENTE_ACTIVO",
    "EN_PAUSA",
    "STANDBY",
    "INACTIVO",
    "CERRADO",
  ])
  .openapi("EstadoCliente");

const PrioridadClienteSchema = z.enum(["ALTA", "MEDIA", "BAJA"]).openapi("PrioridadCliente");

const RolContactoSchema = z
  .enum(["DECISOR", "TECNICO", "INFLUENCIADOR", "OTRO"])
  .openapi("RolContacto");

const EstadoOportunidadSchema = z
  .enum([
    "DISENANDO_PROPUESTA",
    "PRESENTADA",
    "EN_REVISION",
    "EN_NEGOCIACION",
    "GANADA",
    "PERDIDA",
    "STANDBY",
  ])
  .openapi("EstadoOportunidad");

// oportunidades-comerciales (D2): distingue prospección de ejecución tras la
// conversión explícita y auditada de una oportunidad GANADA (D5/D6).
const FaseOportunidadSchema = z.enum(["PROSPECCION", "EJECUCION"]).openapi("FaseOportunidad");

// v7 alignment C3a (Interacciones): the kind of a bitácora entry. Registered
// once here and reused by the cross-client feed (paths/interactions.ts).
export const TipoInteraccionSchema = z
  .enum(["REUNION", "CORREO", "LLAMADA", "VISITA", "OTRO"])
  .openapi("TipoInteraccion");

const NextCompromisoSchema = z
  .object({
    id: z.string().uuid(),
    titulo: z.string(),
    fecha_entrega: z.string().datetime().nullable(),
  })
  .nullable()
  .openapi("NextCompromiso");

/** Shared list-item shape for GET /clients (also the row basis for the xlsx export). */
const ClientListItemSchema = registry.register(
  "ClientListItem",
  z.object({
    id: z.string().uuid(),
    nombre: z.string(),
    empresa: z.string().nullable(),
    tipo_cliente: TipoClienteSchema,
    estado: EstadoClienteSchema,
    prioridad: PrioridadClienteSchema.nullable(),
    ubicacion: z.string().nullable(),
    etiquetas: z.array(z.string()).openapi({
      description: "Etiquetas del cliente, del mismo catálogo que las tareas (setting task_tags).",
    }),
    responsable_id: z.string().uuid(),
    responsable_nombre: z.string(),
    valor_potencial: z.number().openapi({
      description: "Suma de valor_estimado_cop de oportunidades no PERDIDA y no eliminadas.",
    }),
    compromisos_abiertos: z.number().int().openapi({
      description: "Cantidad de tareas del cliente en un estado abierto (no COMPLETADA/CANCELADA).",
    }),
    next_compromiso: NextCompromisoSchema,
    updated_at: z.string().datetime(),
    ultimo_contacto: z.string().datetime().nullable().openapi({
      description: "PR-11 (N6): fecha de la entrada de bitácora más reciente; null si nunca hubo contacto.",
    }),
    dias_sin_gestion: z.number().int().nullable().openapi({
      description:
        "PR-11 (N6): días completos (en días de Bogotá) desde el último contacto; null si nunca hubo contacto. " +
        "Mismo cálculo que GET /api/v1/clients/health.",
    }),
    puede_editar: z.boolean().openapi({
      description:
        "PR 2 + PR 4: false ⇒ el usuario actual no puede modificar este cliente (403 en PATCH/DELETE). " +
        "La UI oculta controles destructivos y deshabilita los campos de edición en función de este flag. " +
        "El servidor es la autoridad: un valor true en el body de la solicitud se ignora.",
    }),
    puede_gestionar_oportunidades: z.boolean().openapi({
      description:
        "D3/D4 (oportunidades-comerciales): false ⇒ el usuario actual no puede ver ni gestionar las " +
        "oportunidades de este cliente (403 en las rutas /opportunities), aun siendo su responsable. " +
        "Eje ortogonal a puede_editar — ver src/lib/permissions.ts canManageOpportunity.",
    }),
  }),
);

/** Full record shape returned by POST /clients and PATCH /clients/:id. */
const ClienteFullSchema = registry.register(
  "Cliente",
  z.object({
    id: z.string().uuid(),
    nombre: z.string(),
    empresa: z.string().nullable(),
    tipo_cliente: TipoClienteSchema,
    estado: EstadoClienteSchema,
    prioridad: PrioridadClienteSchema.nullable(),
    ubicacion: z.string().nullable(),
    departamento: z.string().nullable().openapi({
      description:
        "V5: departamento del catálogo de municipios (lista oficial). null = sin departamento. La API nunca lo deduce de `ubicacion`; solo el relleno único de la migración 20261201120000_cliente_municipio lo completó a partir de un nombre de municipio sin ambigüedad.",
    }),
    municipio_id: z.string().nullable().openapi({
      description:
        "Municipio del catálogo (GET /api/v1/municipalities) dentro del `departamento` del cliente. null = sin municipio. `ubicacion` queda como texto libre (dirección, barrio).",
    }),
    municipio: z
      .object({ id: z.string(), nombre: z.string() })
      .nullable()
      .openapi({ description: "Nombre del municipio guardado (también si después se suspendió); null = sin municipio." }),
    responsable_id: z.string().uuid(),
    updated_at: z.string().datetime(),
    responsable: z.object({ nombre: z.string() }),
    tamano_org: z.string().nullable(),
    canal_contacto_inicial: z.string().nullable(),
    fecha_primer_contacto: z.string().datetime().nullable(),
    prioridades_identificadas: z.string().nullable(),
    riesgos_barreras: z.string().nullable(),
    resumen_relacion: z.string().nullable(),
    etiquetas: z.array(z.string()).openapi({
      description: "Etiquetas del cliente, del mismo catálogo que las tareas (setting task_tags).",
    }),
    created_at: z.string().datetime(),
    responsable_nombre: z.string(),
  }),
);

/** GET /clients/:id adds counts + the same enrichment fields as the list. */
const ClienteDetailSchema = registry.register(
  "ClienteDetail",
  ClienteFullSchema.extend({
    contactos_count: z.number().int(),
    oportunidades_count: z.number().int(),
    bitacora_count: z.number().int(),
    tareas_abiertas_count: z.number().int().openapi({
      description: "Tareas del cliente en un estado abierto (no COMPLETADA/CANCELADA).",
    }),
    compromisos_abiertos: z.number().int(),
    valor_potencial: z.number(),
    next_compromiso: NextCompromisoSchema,
    puede_editar: z.boolean().openapi({
      description: "PR 2 + PR 4: mismo flag que la lista; ver ClientListItem.puede_editar.",
    }),
    puede_gestionar_oportunidades: z.boolean().openapi({
      description: "Mismo flag que la lista; ver ClientListItem.puede_gestionar_oportunidades.",
    }),
  }),
);

export const ContactoSchema = registry.register(
  "Contacto",
  z.object({
    id: z.string().uuid(),
    cliente_id: z.string().uuid(),
    nombre: z.string(),
    cargo: z.string().nullable(),
    correo: z.string().nullable(),
    telefono: z.string().nullable(),
    rol_decision: RolContactoSchema.nullable(),
    notas: z.string().nullable(),
    poder: z.number().int().min(1).max(5).nullable().openapi({
      description: "v7 C4a: eje de poder en la matriz poder × interés (1..5). Null = sin cuadrante asignado.",
    }),
    interes: z.number().int().min(1).max(5).nullable().openapi({
      description: "v7 C4a: eje de interés en la matriz poder × interés (1..5). Null = sin cuadrante asignado.",
    }),
    fuerza_relacion: z.number().int().min(1).max(3).nullable().openapi({
      description: "v7 C4a: fuerza de la relación (1..3). Null = sin medir.",
    }),
    owner_id: z.string().uuid().nullable().openapi({
      description: "v7 C4a: propietario interno opcional ('Relación: owner'). Null = sin owner asignado.",
    }),
    created_at: z.string().datetime(),
    deleted_at: z.string().datetime().nullable(),
  }),
);

const OportunidadSchema = registry.register(
  "Oportunidad",
  z.object({
    id: z.string().uuid(),
    cliente_id: z.string().uuid(),
    nombre: z.string(),
    problema_detectado: z.string().nullable(),
    solucion_propuesta: z.string().nullable(),
    servicios_interes: z.string().nullable(),
    valor_estimado_cop: z
      .string()
      .nullable()
      .openapi({ description: "Decimal(15,2) serializado como string por Prisma/decimal.js.", example: "5000000.00" }),
    estado: EstadoOportunidadSchema,
    fecha_ultima_gestion: z.string().datetime().nullable(),
    fase: FaseOportunidadSchema.openapi({
      description: "D2: PROSPECCION por defecto; pasa a EJECUCION solo vía POST .../convert.",
    }),
    fecha_adjudicacion: z.string().datetime().nullable().openapi({
      description: "Se fija una sola vez, por la conversión explícita (POST .../convert). Null hasta entonces.",
    }),
    fecha_envio_propuesta: z.string().datetime().nullable().openapi({
      description:
        "RF-C03: fija en la primera transición a estado PRESENTADA (o valor explícito del body); " +
        "nunca se sobreescribe en un PATCH posterior, a diferencia de fecha_ultima_gestion.",
    }),
    proyectos_relacionados: z.string().nullable().openapi({
      description: "@deprecated D8 — superseded by fase + Tarea.oportunidad_id. Solo lectura en la UI.",
    }),
    etiquetas: z.array(z.string()).openapi({
      description:
        "S18: etiquetas opcionales del catálogo de tareas (setting task_tags); [] por defecto. " +
        "En el PATCH reemplazan la lista completa ([] la vacía).",
    }),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    deleted_at: z.string().datetime().nullable(),
  }),
);

// opportunity-task-linking: tareas vinculadas a una oportunidad. TaskItem ya
// está registrado como componente en src/lib/openapi/paths/tasks.ts — igual
// que FaseOportunidad más arriba, esto es una copia local sin registrar
// (misma forma, sin duplicar el componente ni introducir uno nuevo).
const EstadoTareaLocalSchema = z.enum([
  "POR_HACER",
  "EN_CURSO",
  "EN_REVISION",
  "COMPLETADA",
  "BLOQUEADA",
  "EN_ESPERA",
  "CANCELADA",
]);
const OrigenTareaLocalSchema = z.enum(["CRM", "KANBAN", "AMBOS"]);
const PrioridadTareaLocalSchema = z.enum(["ALTA", "MEDIA", "BAJA"]);

const OportunidadTaskItemSchema = z.object({
  id: z.string().uuid(),
  titulo: z.string(),
  descripcion: z.string().nullable(),
  responsable_id: z.string().uuid(),
  responsable_nombre: z.string(),
  cliente_id: z.string().uuid().nullable(),
  cliente_nombre: z.string().nullable(),
  oportunidad_id: z.string().uuid().nullable(),
  oportunidad_nombre: z.string().nullable(),
  oportunidad_fase: FaseOportunidadSchema.nullable(),
  estado: EstadoTareaLocalSchema,
  origen: OrigenTareaLocalSchema,
  prioridad: PrioridadTareaLocalSchema.nullable(),
  fecha_entrega: z.string().datetime().nullable(),
  etiquetas: z.array(z.string()),
  motivo_bloqueo: z.string().nullable(),
  comentarios_count: z.number().int(),
  subtotal: z.number().int(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  puede_editar: z.boolean().openapi({
    description: "Igual que TaskItem.puede_editar — false ⇒ 403 al editar esta tarea.",
  }),
});

const BitacoraEntradaSchema = registry.register(
  "BitacoraEntrada",
  z.object({
    id: z.string().uuid(),
    autor_id: z.string().uuid(),
    autor_nombre: z.string(),
    texto: z.string(),
    oportunidad_id: z.string().uuid().nullable().openapi({
      description: "RF-C03: vínculo opcional al ciclo comercial de la oportunidad.",
    }),
    tipo: TipoInteraccionSchema.openapi({
      description: "v7 C3a: tipo de interacción (REUNION, CORREO, LLAMADA, VISITA, OTRO); OTRO por defecto.",
    }),
    proximo_paso: z.string().nullable().openapi({
      description: "v7 C3a: próximo paso acordado en la interacción (texto libre, opcional).",
    }),
    proyecto_id: z.string().uuid().nullable().openapi({
      description: "T8: proyecto sobre el que fue la interacción (opcional); solo un proyecto donde el cliente es aliado.",
    }),
    etiquetas: z.array(z.string()).openapi({
      description: "S18: etiquetas opcionales del catálogo de tareas (setting task_tags); [] por defecto.",
    }),
    created_at: z.string().datetime(),
  }),
);

// ── GET /api/v1/clients — list ──────────────────────────────────────────
/** The clients list's filter params, shared by GET /clients and GET /clients/map (V5). */
const ClientFiltersQuery = z.object({
      q: z.string().optional().openapi({ description: "Búsqueda por nombre, empresa, nombre de contacto o texto de bitácora." }),
      tipo: TipoClienteSchema.optional(),
      estado: EstadoClienteSchema.optional(),
      prioridad: PrioridadClienteSchema.optional(),
      responsable: z.string().uuid().optional().openapi({ description: "Filtra por responsable_id." }),
      etiqueta: z
        .string()
        .optional()
        .openapi({ description: "Filtra por clientes que llevan esta etiqueta exacta (catálogo task_tags).", example: "Urgente" }),
      desde: z
        .string()
        .optional()
        .openapi({ description: "Fecha de primer contacto, formato YYYY-MM-DD (inclusive).", example: "2026-01-01" }),
      hasta: z
        .string()
        .optional()
        .openapi({ description: "Fecha de primer contacto, formato YYYY-MM-DD (inclusive, fin de día).", example: "2026-12-31" }),
      valorMin: z.coerce.number().min(0).optional().openapi({ description: "Filtra por valor_potencial mínimo." }),
      valorMax: z.coerce.number().min(0).optional().openapi({ description: "Filtra por valor_potencial máximo." }),
      sinGestion: z.coerce.number().int().min(0).optional().openapi({
        description:
          "PR-11 (N6): deja solo los clientes sin contacto en los últimos N días (un cliente sin bitácora cuenta como sin gestión).",
      }),
});

registry.registerPath({
  method: "get",
  path: "/api/v1/clients",
  tags: ["Clientes"],
  summary: "Lista de clientes con búsqueda, filtros y paginación",
  description: `${SCOPE_NOTE} Cuando COLABORADOR envía el filtro "responsable", el servidor lo fuerza a su propio id (no se filtran clientes ajenos por este parámetro).`,
  security: [{ sessionCookie: [] }],
  request: {
    query: ClientFiltersQuery.extend({
      page: z.coerce.number().int().min(1).optional().openapi({ description: "Página, 1-indexada. Default 1." }),
      limit: z.coerce.number().int().min(1).max(200).optional().openapi({ description: "Tamaño de página, 1-200. Default 25." }),
    }),
  },
  responses: {
    200: {
      description: "Página de clientes visibles para el usuario actual.",
      content: {
        "application/json": {
          schema: z.object({
            page: z.number().int(),
            limit: z.number().int(),
            total: z.number().int(),
            items: z.array(ClientListItemSchema),
          }),
        },
      },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

// ── GET /api/v1/clients/map — V5 coverage by departamento ───────────────
const MapaClienteSchema = z.object({
  id: z.string().uuid(),
  nombre: z.string(),
  estado: EstadoClienteSchema,
  departamento: z.string().nullable(),
  ubicacion: z.string().nullable().openapi({ description: "Solo informativo: el mapa nunca la usa para ubicar." }),
  responsable_nombre: z.string(),
  proyectos: z.number().int().openapi({ description: "Proyectos vivos (no eliminados) del cliente." }),
});

const MapaGrupoSchema = z.object({
  aliados: z.number().int(),
  proyectos: z.number().int(),
  clientes: z.array(MapaClienteSchema),
});

const MapaAliadosSchema = registry.register(
  "MapaAliados",
  z.object({
    departamentos: z.array(
      MapaGrupoSchema.extend({
        departamento: z.string(),
        codigo: z.string().nullable().openapi({
          description: "Código DANE del departamento (prefijo de sus municipios), null si no se conoce.",
        }),
      }),
    ).openapi({
      description:
        "Un elemento por departamento del catálogo de municipios (también con 0), más uno por cada valor guardado que ya no esté en el catálogo.",
    }),
    sin_departamento: MapaGrupoSchema.openapi({ description: "Clientes visibles sin departamento." }),
    total: z.number().int(),
    con_departamento: z.number().int(),
    max_aliados: z.number().int(),
  }),
);

registry.registerPath({
  method: "get",
  path: "/api/v1/clients/map",
  tags: ["Clientes"],
  summary: "Mapa de aliados por departamento (V5)",
  description:
    `${SCOPE_NOTE} Agrega en el servidor los clientes que ve la lista, con sus mismos filtros. ` +
    "Solo cuentan en un departamento los clientes que lo tienen asignado; el resto va en `sin_departamento`. " +
    "El mapa nunca deduce un departamento del texto libre de `ubicacion` (solo el relleno único de la migración 20261201120000_cliente_municipio lo completó en clientes existentes).",
  security: [{ sessionCookie: [] }],
  request: { query: ClientFiltersQuery },
  responses: {
    200: {
      description: "Cobertura por departamento.",
      content: { "application/json": { schema: z.object({ data: MapaAliadosSchema }) } },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

// ── POST /api/v1/clients — create ───────────────────────────────────────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients",
  tags: ["Clientes"],
  summary: "Crea un cliente",
  description:
    "Formulario mínimo: nombre, tipo_cliente, responsable_id; estado por defecto PROSPECTO. " +
    "`departamento` es opcional y debe estar en el catálogo de municipios (GET /api/v1/departamentos); otro valor responde 400 VALIDATION_ERROR. " +
    "`municipio_id` es opcional y debe ser un municipio activo de ese departamento; sin departamento, de otro departamento, suspendido o inexistente responde 400 VALIDATION_ERROR. " +
    "COLABORADOR solo puede crear clientes de los que él mismo será responsable — el servidor fuerza responsable_id a su propio id sin importar lo enviado en el body.",
  security: [{ sessionCookie: [] }],
  request: {
    body: {
      content: { "application/json": { schema: POST_CLIENT_SCHEMA } },
    },
  },
  responses: {
    201: {
      description: "Cliente creado.",
      content: { "application/json": { schema: z.object({ cliente: ClienteFullSchema }) } },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

// ── GET /api/v1/clients/{id} ─────────────────────────────────────────────
registry.registerPath({
  method: "get",
  path: "/api/v1/clients/{id}",
  tags: ["Clientes"],
  summary: "Detalle de un cliente",
  description: `${SCOPE_NOTE} Un cliente fuera de alcance responde 404 (no se filtra su existencia).`,
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Cliente con conteos y métricas agregadas.",
      content: { "application/json": { schema: z.object({ cliente: ClienteDetailSchema }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

// ── PATCH /api/v1/clients/{id} ───────────────────────────────────────────
registry.registerPath({
  method: "patch",
  path: "/api/v1/clients/{id}",
  tags: ["Clientes"],
  summary: "Actualiza campos de un cliente",
  description:
    `${SCOPE_NOTE} Escritura además requiere ser el responsable si el rol no es de acceso total; un cliente visible pero no editable responde 403. ` +
    "Body parcial: cualquier subconjunto no vacío de campos es válido, incluyendo enviar SOLO responsable_id (corregido: antes un body con únicamente responsable_id era rechazado con 400 por error). " +
    "COLABORADOR no puede reasignar responsable_id a otra persona — solo puede confirmarse a sí mismo; intentarlo con otro id responde 403. " +
    "`departamento` debe estar en el catálogo de municipios (otro valor responde 400 VALIDATION_ERROR); null lo borra. " +
    "`municipio_id` debe ser un municipio activo del departamento con el que queda el cliente (el municipio ya guardado se acepta aunque esté suspendido); otro valor responde 400 VALIDATION_ERROR; null lo borra. " +
    "Si cambia o se borra el departamento sin enviar `municipio_id`, el municipio guardado que ya no pertenece se borra.",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: { "application/json": { schema: PATCH_CLIENT_SCHEMA } },
    },
  },
  responses: {
    200: {
      description: "Cliente actualizado.",
      content: { "application/json": { schema: z.object({ cliente: ClienteFullSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ── DELETE /api/v1/clients/{id} ──────────────────────────────────────────
registry.registerPath({
  method: "delete",
  path: "/api/v1/clients/{id}",
  tags: ["Clientes"],
  summary: "Elimina (soft delete) un cliente",
  description: `${SCOPE_NOTE} Escritura además requiere ser el responsable si el rol no es de acceso total; un cliente visible pero no editable responde 403. Marca deleted_at, no borra la fila.`,
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    204: { description: "Cliente eliminado (sin contenido)." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ── GET /api/v1/clients/export ───────────────────────────────────────────
registry.registerPath({
  method: "get",
  path: "/api/v1/clients/export",
  tags: ["Clientes"],
  summary: "Exporta los clientes visibles a un archivo .xlsx",
  description:
    `${SCOPE_NOTE} Usa exactamente los mismos filtros y el mismo alcance por rol que GET /api/v1/clients. ` +
    "El archivo se limita a las primeras 500 filas del conjunto filtrado (EXPORT_MAX_ROWS), aplicado después de calcular valor_potencial (no es un LIMIT de base de datos). " +
    "PR 6: cada exportación escribe una fila en `auditoria` con `accion='exportar'`, usuario_id, cantidad de " +
    "filas y filtros aplicados en `cambios` (best-effort — un fallo de auditoría NO falla la exportación).",
  security: [{ sessionCookie: [] }],
  request: {
    query: z.object({
      q: z.string().optional().openapi({ description: "Búsqueda por nombre, empresa, nombre de contacto o texto de bitácora." }),
      tipo: TipoClienteSchema.optional(),
      estado: EstadoClienteSchema.optional(),
      prioridad: PrioridadClienteSchema.optional(),
      responsable: z.string().uuid().optional().openapi({ description: "Filtra por responsable_id." }),
      desde: z
        .string()
        .optional()
        .openapi({ description: "Fecha de primer contacto, formato YYYY-MM-DD (inclusive).", example: "2026-01-01" }),
      hasta: z
        .string()
        .optional()
        .openapi({ description: "Fecha de primer contacto, formato YYYY-MM-DD (inclusive, fin de día).", example: "2026-12-31" }),
      valorMin: z.coerce.number().min(0).optional().openapi({ description: "Filtra por valor_potencial mínimo." }),
      valorMax: z.coerce.number().min(0).optional().openapi({ description: "Filtra por valor_potencial máximo." }),
      sinGestion: z.coerce.number().int().min(0).optional().openapi({
        description:
          "PR-11 (N6): deja solo los clientes sin contacto en los últimos N días (un cliente sin bitácora cuenta como sin gestión).",
      }),
    }),
  },
  responses: {
    200: {
      description: "Archivo clientes.xlsx (hoja \"Clientes\": nombre, empresa, tipo, estado, prioridad, ubicación, responsable, valor potencial, compromisos abiertos, próximo compromiso).",
      content: {
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
          schema: { type: "string", format: "binary" },
        },
      },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

// ── GET /api/v1/clients/{id}/contacts ────────────────────────────────────
registry.registerPath({
  method: "get",
  path: "/api/v1/clients/{id}/contacts",
  tags: ["Clientes"],
  summary: "Lista los contactos de un cliente",
  description: `${SCOPE_NOTE} Lectura escopada como el cliente (no paginada); un cliente fuera de alcance responde 404.`,
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Contactos activos del cliente.",
      content: { "application/json": { schema: z.object({ contactos: z.array(ContactoSchema) }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

// ── POST /api/v1/clients/{id}/contacts ───────────────────────────────────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients/{id}/contacts",
  tags: ["Clientes"],
  summary: "Crea un contacto para un cliente",
  description: `${SCOPE_NOTE} Escritura además requiere ser el responsable si el rol no es de acceso total; un cliente visible pero no editable responde 403; un cliente inexistente responde 404.`,
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: CONTACT_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Contacto creado.",
      content: { "application/json": { schema: z.object({ contacto: ContactoSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ── PATCH /api/v1/clients/{id}/contacts/{contactId} ──────────────────────
registry.registerPath({
  method: "patch",
  path: "/api/v1/clients/{id}/contacts/{contactId}",
  tags: ["Clientes"],
  summary: "Actualiza un contacto de un cliente",
  description:
    `${SCOPE_NOTE} Escritura requiere permiso de escritura sobre el cliente (403 si es de otro responsable); 404 si el cliente no existe o si el contacto no existe/no pertenece a ese cliente. ` +
    "Body parcial pero no vacío (al menos un campo).",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid(), contactId: z.string().uuid() }),
    body: { content: { "application/json": { schema: CONTACT_PATCH_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Contacto actualizado.",
      content: { "application/json": { schema: z.object({ contacto: ContactoSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ── DELETE /api/v1/clients/{id}/contacts/{contactId} ─────────────────────
registry.registerPath({
  method: "delete",
  path: "/api/v1/clients/{id}/contacts/{contactId}",
  tags: ["Clientes"],
  summary: "Elimina (soft delete) un contacto de un cliente",
  description: `${SCOPE_NOTE} Escritura requiere permiso de escritura sobre el cliente (403 si es de otro responsable); 404 si el cliente no existe o si el contacto no existe/no pertenece a ese cliente.`,
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid(), contactId: z.string().uuid() }) },
  responses: {
    204: { description: "Contacto eliminado (sin contenido)." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ── GET /api/v1/clients/{id}/log — bitácora ──────────────────────────────
registry.registerPath({
  method: "get",
  path: "/api/v1/clients/{id}/log",
  tags: ["Clientes"],
  summary: "Lista la bitácora de gestión de un cliente",
  description:
    `${SCOPE_NOTE} Lectura escopada como el cliente; un cliente fuera de alcance responde 404. ` +
    "Las entradas son inmutables por diseño (sin updated_at/deleted_at) — no existen PATCH ni DELETE para este recurso, solo GET/POST.",
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Entradas de bitácora ordenadas por fecha ascendente.",
      content: { "application/json": { schema: z.object({ entradas: z.array(BitacoraEntradaSchema) }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

// ── POST /api/v1/clients/{id}/log ────────────────────────────────────────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients/{id}/log",
  tags: ["Clientes"],
  summary: "Agrega una entrada a la bitácora de gestión de un cliente",
  description:
    `${SCOPE_NOTE} Escritura además requiere ser el responsable si el rol no es de acceso total; un cliente visible pero no editable responde 403; un cliente inexistente responde 404. ` +
    "autor_id siempre es el usuario de la sesión — nunca un campo enviado por el cliente. " +
    "proyecto_id es opcional: un proyecto inexistente, borrado o donde el cliente no es aliado responde 400 «Este cliente no es aliado del proyecto.».",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: LOG_ENTRY_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Entrada de bitácora creada.",
      content: { "application/json": { schema: z.object({ entrada: BitacoraEntradaSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ── GET /api/v1/clients/{id}/opportunities ───────────────────────────────
registry.registerPath({
  method: "get",
  path: "/api/v1/clients/{id}/opportunities",
  tags: ["Clientes"],
  summary: "Lista las oportunidades de un cliente",
  description: `${SCOPE_NOTE} Lectura escopada como el cliente (no paginada); un cliente fuera de alcance responde 404.`,
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Oportunidades activas del cliente.",
      content: { "application/json": { schema: z.object({ oportunidades: z.array(OportunidadSchema) }) } },
    },
    ...standardErrorResponses([401, 404, 500]),
  },
});

// ── POST /api/v1/clients/{id}/opportunities ──────────────────────────────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients/{id}/opportunities",
  tags: ["Clientes"],
  summary: "Crea una oportunidad para un cliente",
  description:
    `${SCOPE_NOTE} Escritura además requiere ser el responsable si el rol no es de acceso total; un cliente visible pero no editable responde 403; un cliente inexistente responde 404. ` +
    "estado por defecto DISENANDO_PROPUESTA si no se envía. valor_estimado_cop alimenta el módulo financiero del dashboard.",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: OPORTUNIDAD_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Oportunidad creada.",
      content: { "application/json": { schema: z.object({ oportunidad: OportunidadSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ── PATCH /api/v1/clients/{id}/opportunities/{opportunityId} ────────────
registry.registerPath({
  method: "patch",
  path: "/api/v1/clients/{id}/opportunities/{opportunityId}",
  tags: ["Clientes"],
  summary: "Actualiza una oportunidad de un cliente",
  description:
    `${SCOPE_NOTE} Escritura requiere permiso de escritura sobre el cliente (403 si es de otro responsable); 404 si el cliente no existe o si la oportunidad no existe/no pertenece a ese cliente. ` +
    "Body parcial pero no vacío (al menos un campo). D7: 409 si intenta cambiar estado en una oportunidad " +
    "cuya fase ya es EJECUCION (terminal — la conversión no admite reversión por PATCH). " +
    "fecha_envio_propuesta: write-once (RF-C03) — ver Oportunidad.fecha_envio_propuesta.",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid(), opportunityId: z.string().uuid() }),
    body: { content: { "application/json": { schema: OPORTUNIDAD_PATCH_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Oportunidad actualizada.",
      content: { "application/json": { schema: z.object({ oportunidad: OportunidadSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

// ── DELETE /api/v1/clients/{id}/opportunities/{opportunityId} ───────────
registry.registerPath({
  method: "delete",
  path: "/api/v1/clients/{id}/opportunities/{opportunityId}",
  tags: ["Clientes"],
  summary: "Elimina (soft delete) una oportunidad de un cliente",
  description: `${SCOPE_NOTE} Escritura requiere permiso de escritura sobre el cliente (403 si es de otro responsable); 404 si el cliente no existe o si la oportunidad no existe/no pertenece a ese cliente.`,
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid(), opportunityId: z.string().uuid() }) },
  responses: {
    204: { description: "Oportunidad eliminada (sin contenido)." },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ── POST /api/v1/clients/{id}/opportunities/{opportunityId}/convert ─────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients/{id}/opportunities/{opportunityId}/convert",
  tags: ["Clientes"],
  summary: "Convierte una oportunidad GANADA a ejecución (D2/D5)",
  description:
    `${SCOPE_NOTE} Escritura requiere permiso de escritura sobre el cliente (403 si es de otro responsable). ` +
    "Acción explícita y auditada (entidad oportunidad, accion convertir): fija fase=EJECUCION y " +
    "fecha_adjudicacion en una sola fila; cero escrituras a tareas (D6) — las tareas vinculadas ya estaban " +
    "en el Tablero de Seguimiento. 409 si estado no es GANADA, o si fase ya es EJECUCION (D7, idempotente).",
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid(), opportunityId: z.string().uuid() }) },
  responses: {
    200: {
      description: "Oportunidad convertida: fase=EJECUCION, fecha_adjudicacion fijada.",
      content: { "application/json": { schema: z.object({ oportunidad: OportunidadSchema }) } },
    },
    ...standardErrorResponses([401, 403, 404, 409, 500]),
  },
});

// ── POST /api/v1/clients/{id}/opportunities/{opportunityId}/project ─────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients/{id}/opportunities/{opportunityId}/project",
  tags: ["Clientes"],
  summary: "Crea un proyecto desde una oportunidad GANADA en un solo paso (E-05)",
  description:
    `${SCOPE_NOTE} Requiere ` + "`canCreateProject` (cualquier rol) y que el cliente exista; el acceso comercial de escritura ya no es requisito. " +
    "En una sola transacción convierte la oportunidad (`fase = EJECUCION`, fijando `fecha_adjudicacion` solo si " +
    "todavía es null) y crea el proyecto con `cliente_id` y `nombre` precargados desde la oportunidad; un " +
    "`nombre` explícito en el body lo reemplaza. `valor_total` no se envía (400 si llega): es la suma de las " +
    "líneas del presupuesto (T11 S2) y el proyecto nace en 0. `miembro_ids` (S2.6) se acepta: cada id debe ser " +
    "un COORDINADOR activo (400 si no existe, está inactivo o no es COORDINADOR) y el responsable siempre entra " +
    "como integrante, de modo que una entrada que lo nombre se colapsa en su única membresía; el equipo inicial " +
    "se audita como `CREAR proyecto_miembro` en su propio lote, aparte del lote `CONVERTIR` + `CREAR` de la " +
    "conversión. 409 si la oportunidad no está en `GANADA` o si ya tiene un proyecto (un proyecto con borrado " +
    "lógico también bloquea). 404 si el cliente o la oportunidad no existen o no pertenecen al cliente. Las " +
    "líneas estratégicas y los municipios deben existir y estar activos (V-04); uno suspendido responde 400. " +
    "`cliente_id`, `codigo`, `estado`, `oportunidad_id` y los demás campos derivados se rechazan con 400. " +
    "S2.4: guarda `diferencia_valor_oportunidad = valor_total − valor_estimado_cop` (al crear, 0 − el valor de la " +
    "oportunidad; null si la oportunidad no tiene valor) y responde 201 con " +
    "`alertas: [{ codigo: \"DIFERENCIA_VALOR\" }]` cuando no es cero; la alerta nunca bloquea la creación. " +
    "`PUT /projects/{id}/budget` la recalcula con la suma de las líneas.",
  security: [{ sessionCookie: [] }],
  request: {
    // Opaque Postgres `text` ids: a malformed value is a 404, not a 400, so the
    // params are deliberately NOT declared as `uuid`.
    params: z.object({ id: z.string(), opportunityId: z.string() }),
    body: {
      content: { "application/json": { schema: PROJECT_CREATE_FROM_OPPORTUNITY_SCHEMA } },
    },
  },
  responses: {
    201: {
      description: "Proyecto creado; la oportunidad queda en EJECUCION.",
      content: { "application/json": { schema: z.object({ proyecto: ProjectItemV2Schema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

// ── GET /api/v1/clients/{id}/opportunities/{opportunityId}/tasks ────────
registry.registerPath({
  method: "get",
  path: "/api/v1/clients/{id}/opportunities/{opportunityId}/tasks",
  tags: ["Clientes"],
  summary: "Lista las tareas vinculadas a una oportunidad",
  description:
    `${SCOPE_NOTE} Lectura gateada por el acceso comercial (hasCommercialAccess), no por el alcance de ` +
    "cliente por sí solo; 403 si el usuario no tiene el flag `gestiona_oportunidades` (o rol de acceso total). " +
    "404 si el cliente no existe o si la oportunidad no existe/no pertenece a ese cliente.",
  security: [{ sessionCookie: [] }],
  request: { params: z.object({ id: z.string().uuid(), opportunityId: z.string().uuid() }) },
  responses: {
    200: {
      description: "Tareas vinculadas a la oportunidad (orden updated_at desc).",
      content: { "application/json": { schema: z.object({ tareas: z.array(OportunidadTaskItemSchema) }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ── POST /api/v1/clients/{id}/opportunities/{opportunityId}/tasks ───────
registry.registerPath({
  method: "post",
  path: "/api/v1/clients/{id}/opportunities/{opportunityId}/tasks",
  tags: ["Clientes"],
  summary: "Crea una tarea vinculada a una oportunidad",
  description:
    `${SCOPE_NOTE} Escritura requiere permiso de escritura sobre el cliente (403 si es de otro responsable), ` +
    "gateado además por el acceso comercial (canManageOpportunity). `cliente_id` y `oportunidad_id` se fuerzan " +
    "siempre desde la URL — nunca desde el body, así que cualquier valor enviado ahí se ignora y la invariante " +
    "(D1/D2) es estructuralmente imposible de violar desde este endpoint. 404 si el cliente no existe o si la " +
    "oportunidad no existe/no pertenece a ese cliente.",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid(), opportunityId: z.string().uuid() }),
    body: {
      content: {
        "application/json": { schema: TASK_SCHEMA.omit({ cliente_id: true, oportunidad_id: true, proyecto_id: true }) },
      },
    },
  },
  responses: {
    201: {
      description: "Tarea creada, heredando cliente_id y oportunidad_id de la oportunidad.",
      content: { "application/json": { schema: z.object({ task: OportunidadTaskItemSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});
