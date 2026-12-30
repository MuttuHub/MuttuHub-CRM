// OpenAPI path registrations for /api/v1/projects/* — v2 projects general
// data (contracts E-02, E-03, E-04, E-06 and E-07) plus the project history
// reader (REQ-AUD-04). Follows the pattern of
// src/lib/openapi/paths/strategic-lines.ts: read the actual route.ts first,
// then register exactly what it does — same status codes, same field names,
// same auth rules. Never invent behavior the route does not have.
//
// The one-step GANADA conversion (E-05) lives in paths/clients.ts with the
// rest of the client-scoped routes. Still out of scope: the value-difference
// alert (S2.4).

import { z } from "zod";
import {
  AccionAuditoria,
  EstadoAliado,
  EstadoProyecto,
  OrigenProyecto,
  RolAliado,
  RolUsuario,
} from "@prisma/client";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";
import { PROJECT_CREATE_SCHEMA } from "@/app/api/v1/projects/route";
import { PROJECT_PATCH_SCHEMA } from "@/app/api/v1/projects/[id]/route";
import { MIEMBRO_CREATE_SCHEMA } from "@/app/api/v1/projects/[id]/members/route";
import { ALIADO_CREATE_SCHEMA, ALIADO_PATCH_SCHEMA } from "@/lib/proyectos/aliados-proyecto";
import { RUBRO_PROYECTO_PUT_SCHEMA } from "@/app/api/v1/projects/[id]/rubros/[rubroId]/route";

const ProjectLineaSchema = z.object({
  id: z.string().uuid(),
  codigo: z.string().openapi({ example: "LE01" }),
  nombre: z.string().openapi({ example: "Empleabilidad" }),
  principal: z.boolean().openapi({
    description: "Exactamente una línea por proyecto; lo impone `validarLineas` y el índice parcial `proyecto_lineas_principal_uq`.",
  }),
});

const ProjectMunicipioSchema = z.object({
  id: z.string().uuid(),
  nombre: z.string().openapi({ example: "Medellín" }),
  departamento: z.string().openapi({ example: "Antioquia" }),
});

export const ProjectItemV2Schema = registry.register(
  "ProjectItemV2",
  z.object({
    id: z.string().uuid(),
    codigo: z.string().openapi({ example: "PRY-2026-001" }),
    nombre: z.string(),
    descripcion: z.string().nullable().openapi({ description: "Texto libre opcional (máx. 2000); null si no se capturó." }),
    estado: z.enum(EstadoProyecto),
    origen: z.enum(OrigenProyecto).nullable(),
    cliente: z.object({ id: z.string().uuid(), nombre: z.string() }).nullable().openapi({
      description:
        "null solo en proyectos `POSICION_PROPIA` (S8): sus clientes son aliados (`GET /projects/{id}/allies`).",
    }),
    responsable: z.object({ id: z.string().uuid(), nombre: z.string() }).nullable(),
    fecha_inicio: z
      .string()
      .nullable()
      .openapi({ description: "Columna `@db.Date`: fecha calendario YYYY-MM-DD.", example: "2026-10-05" }),
    fecha_fin: z
      .string()
      .nullable()
      .openapi({ description: "Columna `@db.Date`: fecha calendario YYYY-MM-DD.", example: "2027-01-29" }),
    duracion_semanas: z.number().int().nullable().openapi({
      description: "Calculada en lectura con la fórmula RF-07: ceil((fecha_fin − fecha_inicio + 1) / 7). null mientras falte una fecha.",
      example: 17,
    }),
    valor_total: z
      .string()
      .nullable()
      .openapi({ description: "Decimal(15,2) serializado como string por Prisma/decimal.js. Derivado (T11 S2): la suma de las líneas del presupuesto; nunca se envía al crear ni al editar, y un proyecto nuevo nace en 0.", example: "245450000" }),
    diferencia_valor_oportunidad: z
      .string()
      .nullable()
      .openapi({ description: "Decimal(15,2) serializado como string. valor_total − valor_estimado_cop de la oportunidad de origen (S2.4); null en proyectos independientes o sin valor.", example: "50000" }),
    alertas: z
      .array(
        z.object({
          codigo: z.literal("DIFERENCIA_VALOR"),
          mensaje: z.string(),
          diferencia: z.string().openapi({ description: "Decimal(15,2) como string.", example: "50000.00" }),
        }),
      )
      .openapi({
        description:
          "Avisos no bloqueantes derivados de la diferencia (S2.4). Vacío cuando no hay diferencia o es cero.",
      }),
    beneficiarios_meta: z.number().int().nullable(),
    etiquetas: z.array(z.string()).openapi({
      description: "Etiquetas del proyecto (T1, S1), del mismo catálogo que clientes y tareas (setting task_tags). [] si no tiene.",
    }),
    lineas: z.array(ProjectLineaSchema),
    municipios: z.array(ProjectMunicipioSchema),
    aliados_count: z.number().int().openapi({
      description:
        "Aliados del proyecto que no están DESCARTADO (S12). Sin cliente, la etiqueta es «Posición propia · N aliados»; 0 en proyectos con cliente sin aliados.",
    }),
  }),
);

const ProjectIdParams = z.object({ id: z.string().uuid() });

const ProjectStateConflictSchema = registry.register(
  "ProjectStateConflict",
  z.object({
    error: z.string().openapi({
      example: "Los datos generales solo se pueden editar en Borrador o en Ejecución.",
    }),
    code: z.literal("INVALID_STATE"),
  }),
);

/** Shared query string of E-02. */
const ProjectListQuery = z.object({
  estado: z.enum(EstadoProyecto).optional(),
  cliente_id: z.string().uuid().optional(),
  linea_id: z.string().uuid().optional(),
  municipio_id: z.string().uuid().optional(),
  responsable_id: z.string().uuid().optional(),
  etiqueta: z
    .string()
    .optional()
    .openapi({ description: "Filtra por proyectos que llevan esta etiqueta exacta (catálogo task_tags).", example: "Reconstrucción" }),
});

const SCOPE_NOTE =
  "Lee el proyecto quien tiene alcance de portafolio (ADMINISTRADOR/GERENCIA) o, para un COORDINADOR, una " +
  "pertenencia activa al equipo (`ProyectoMiembro`, S2.6). Un COLABORADOR y un COORDINADOR sin pertenencia " +
  "reciben 403 en el detalle y una lista vacía.";

// ---------------------------------------------------------------------------
// GET /api/v1/projects
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/projects",
  tags: ["Projects"],
  summary: "Lista de proyectos v2 con filtros (P01)",
  description:
    `Cualquier usuario autenticado puede llamar al endpoint; la lista queda acotada por el alcance de lectura. ${SCOPE_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { query: ProjectListQuery },
  responses: {
    200: {
      description: "Proyectos visibles para el actor, ordenados por código.",
      content: {
        "application/json": { schema: z.object({ proyectos: z.array(ProjectItemV2Schema) }) },
      },
    },
    ...standardErrorResponses([400, 401, 500]),
  },
});

// ---------------------------------------------------------------------------
// POST /api/v1/projects
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "post",
  path: "/api/v1/projects",
  tags: ["Projects"],
  summary: "Crea un proyecto independiente (E-03, solo ADM/GER)",
  description:
    "Cualquier rol autenticado (`canCreateProject`) puede crear; el creador queda como responsable e integrante. Crea un proyecto `origen = INDEPENDIENTE` " +
    "(`oportunidad_id` null) en `BORRADOR` con un `codigo` autogenerado `PRY-AAAA-NNN`; la creación, las líneas, " +
    "los municipios y la fila de auditoría `CREAR` van en una sola transacción. `miembro_ids` (S2.6) se acepta: " +
    "cada id debe ser un COORDINADOR activo (400 si no existe, está inactivo o no es COORDINADOR) y el responsable " +
    "siempre entra como integrante, de modo que una entrada que lo nombre se colapsa en su única membresía; el " +
    "equipo inicial se audita como `CREAR proyecto_miembro` en su propio lote, dentro de la misma transacción. " +
    "`codigo`, `estado`, `oportunidad_id`, `deleted_at`, `valor_total`, `umbrales_override`, `programacion_pendiente`, " +
    "`diferencia_valor_oportunidad` (S2.4) y `alertas` se rechazan con 400. `valor_total` es la suma de las líneas del " +
    "presupuesto (T11 S2): el proyecto nace con `valor_total = 0` y lo actualiza `PUT /projects/{id}/budget`. Las líneas estratégicas y los " +
    "municipios deben existir y estar activos (V-04); uno suspendido responde 400. 404 si el cliente no existe. " +
    "`etiquetas` (T1) es opcional: recorta, quita duplicados, 1–50 caracteres y máximo 20; se guarda [] si no llega. " +
    "`origen` (S8, S13) es opcional: `INDEPENDIENTE` (por defecto) exige `cliente_id` y no acepta `aliados`; " +
    "`POSICION_PROPIA` rechaza `cliente_id` (el proyecto se guarda sin cliente) y acepta `aliados` iniciales " +
    "(`cliente_id`, `rol`, `estado` opcional = EN_GESTION, `aporte_cop` opcional), sin repetir cliente. Cada aliado " +
    "se audita como `CREAR proyecto_cliente` en su propio lote dentro de la misma transacción. 404 si un cliente " +
    "aliado no existe o tiene borrado lógico. Cualquier otro `origen` responde 400.",
  security: [{ sessionCookie: [] }],
  request: { body: { content: { "application/json": { schema: PROJECT_CREATE_SCHEMA } } } },
  responses: {
    201: {
      description: "Proyecto creado (código autogenerado, estado BORRADOR).",
      content: { "application/json": { schema: z.object({ proyecto: ProjectItemV2Schema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET /api/v1/projects/eligible-opportunities
// ---------------------------------------------------------------------------

const EligibleOpportunitySchema = z.object({
  id: z.string().uuid(),
  nombre: z.string(),
  cliente_id: z.string().uuid(),
  cliente_nombre: z.string(),
  valor_estimado_cop: z
    .string()
    .nullable()
    .openapi({ description: "Decimal(15,2) serializado como string por Prisma/decimal.js." }),
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/eligible-opportunities",
  tags: ["Projects"],
  summary: "Oportunidades GANADA sin proyecto (E-04, solo ADM/GER)",
  description:
    "Cualquier rol (`canCreateProject`) puede leerla. Devuelve las oportunidades " +
    "`estado = GANADA` que no tienen ningún proyecto; `oportunidad_id` está indexado como único sin predicado " +
    "parcial, así que un proyecto con borrado lógico sigue bloqueando la creación y su oportunidad no aparece aquí.",
  security: [{ sessionCookie: [] }],
  responses: {
    200: {
      description: "Oportunidades elegibles para crear un proyecto.",
      content: {
        "application/json": {
          schema: z.object({ oportunidades: z.array(EligibleOpportunitySchema) }),
        },
      },
    },
    ...standardErrorResponses([401, 403, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET /api/v1/projects/{id}
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}",
  tags: ["Projects"],
  summary: "Ficha general de un proyecto (P02)",
  description:
    `Devuelve un ` + "`ProjectItemV2`" + `. Un id desconocido responde 404; un proyecto que existe pero queda ` +
    `fuera del alcance del actor responde 403 (la existencia ya es pública por los enlaces). ${SCOPE_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { params: ProjectIdParams },
  responses: {
    200: {
      description: "La ficha general del proyecto.",
      content: { "application/json": { schema: z.object({ proyecto: ProjectItemV2Schema }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET /api/v1/projects/{id}/audit
// ---------------------------------------------------------------------------

/**
 * One row of the append-only change ledger (`auditoria_cambios`). The reader
 * (`src/lib/api/project-audit.ts`) caps the page and orders it newest-first
 * with an `id` tiebreaker, because the two rows of one lote share the
 * transaction's `created_at`.
 */
const ProjectAuditEntrySchema = registry.register(
  "ProjectAuditEntry",
  z.object({
    id: z.string().uuid(),
    created_at: z.string().openapi({
      description: "Instante transaccional en ISO-8601; dos filas de un mismo lote comparten el valor.",
      example: "2026-10-06T20:39:51.751Z",
    }),
    usuario_id: z.string().openapi({
      description: "Sin FK a propósito: el libro sobrevive a un usuario eliminado.",
    }),
    usuario_nombre: z.string().nullable().openapi({
      description: "null cuando el usuario ya no existe; el nombre no se inventa ni el read falla.",
    }),
    accion: z.enum(AccionAuditoria).openapi({ example: "CONVERTIR" }),
    entidad: z.string().openapi({ example: "oportunidad" }),
    entidad_id: z.string(),
    campo: z.string().nullable().openapi({
      description: "Campo cambiado; null en operaciones que auditan la operación completa (CREAR, CONVERTIR).",
    }),
    valor_anterior: z.unknown().openapi({
      description: "JSON de la columna, sin reescribir. null cuando no hay valor previo.",
    }),
    valor_nuevo: z.unknown().openapi({
      description: "JSON de la columna, sin reescribir.",
    }),
    lote_id: z.string().nullable().openapi({
      description: "Agrupa las filas de una misma operación; la conversión (CONVERTIR oportunidad) y la creación (CREAR proyecto) comparten uno.",
    }),
    nombres_usuarios: z.record(z.string(), z.string()).optional().openapi({
      description: "Nombres por id de los usuarios que citan los valores: el responsable anterior y el nuevo, o el integrante agregado. Ausente si la fila no cita ninguno.",
    }),
  }),
);

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/audit",
  tags: ["Projects"],
  summary: "Historial de cambios de un proyecto (P02)",
  description:
    "Devuelve el libro de cambios del proyecto, más recientes primero, con un máximo de 100 filas por página " +
    "(`PROJECT_AUDIT_LIMIT`): el libro es append-only y crece sin cota. El orden es `created_at` descendente con " +
    "`id` como desempate, porque en Postgres `now()` es el instante de la transacción y las filas de un mismo " +
    "`lote_id` pueden compartirlo. Paginación por keyset: pasa el `nextCursor` de la página anterior como " +
    "`?cursor=` (base64url de `{ created_at, id }`) para pedir la siguiente, que continúa estrictamente después de " +
    "esa fila en el mismo orden. `nextCursor` es `null` en la última página; un cursor inválido responde 400 " +
    "VALIDATION_ERROR. Un id desconocido responde 404; un proyecto que existe pero queda fuera del " +
    "alcance del actor responde 403. El nombre del actor se resuelve en una segunda consulta y llega en `null` " +
    `cuando el usuario ya no existe. ${SCOPE_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectIdParams,
    query: z.object({
      cursor: z
        .string()
        .optional()
        .openapi({
          description:
            "Cursor opaco (base64url JSON `{ created_at, id }`) devuelto en `nextCursor` por la página anterior; pide la siguiente página. Un cursor inválido responde 400.",
          example: "eyJjcmVhdGVkX2F0IjoiMjAyNi0xMC0wNlQyMDozOTo1MS43NTFaIiwiaWQiOiJhdWQtMSJ9",
        }),
    }),
  },
  responses: {
    200: {
      description: "Página del historial del proyecto (máximo 100 filas, más recientes primero) con el cursor de la siguiente página.",
      content: {
        "application/json": {
          schema: z.object({
            historial: z.array(ProjectAuditEntrySchema),
            nextCursor: z.string().nullable().openapi({
              description:
                "Cursor opaco para pedir la siguiente página con `?cursor=`; `null` cuando no hay más movimientos.",
            }),
          }),
        },
      },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// PATCH /api/v1/projects/{id}
// ---------------------------------------------------------------------------

registry.registerPath({
  method: "patch",
  path: "/api/v1/projects/{id}",
  tags: ["Projects"],
  summary: "Edita los datos generales de un proyecto en Borrador o en Ejecución (P06, solo ADM/GER)",
  description:
    "Acepta `nombre`, `descripcion` (máx. 2000; vacío guarda null), `origen`, `fecha_inicio`, `fecha_fin`, `beneficiarios_meta`, `responsable_id`, `etiquetas` (reemplazo completo; [] las quita), " +
    "`lineas` (reemplazo N..N, 1..n con exactamente una principal) y `municipio_ids` (reemplazo N..N). " +
    "En `EN_EJECUCION` solo acepta `descripcion`, `beneficiarios_meta` (mayor que cero, no se puede vaciar), `etiquetas` y `responsable_id` (solo ADM/GER, si no 403; no se puede vaciar): cualquier otro campo responde 409 INVALID_STATE, porque cambia la línea base y se pide como modificación. " +
    "Cuando ADM/GER cambia el responsable, en cualquiera de los dos estados, la persona se agrega al equipo si no estaba. " +
    "En cualquier otro estado responde 409 INVALID_STATE (código compartido del envelope). Las escrituras y las filas de auditoría van en una sola " +
    "transacción: una por campo cambiado, por línea y por municipio cambiados. `codigo`, `estado`, `miembro_ids` " +
    "(S2.6), `diferencia_valor_oportunidad` (S2.4) y `valor_total` se rechazan con 400, también en `EN_EJECUCION`. " +
    "`valor_total` es la suma de las líneas del presupuesto (T11 S2): solo lo escribe `PUT /projects/{id}/budget`, " +
    "que también recalcula `diferencia_valor_oportunidad`. `origen` no puede pasar a `POSICION_PROPIA` ni dejar de " +
    "serlo (S13): responde 400 VALIDATION_ERROR, porque ese origen decide si el proyecto tiene cliente o aliados.",
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectIdParams,
    body: { content: { "application/json": { schema: PROJECT_PATCH_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Proyecto actualizado.",
      content: { "application/json": { schema: z.object({ proyecto: ProjectItemV2Schema }) } },
    },
    409: {
      description: "El estado del proyecto no permite editar eso (INVALID_STATE).",
      content: { "application/json": { schema: ProjectStateConflictSchema } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET/POST /api/v1/projects/{id}/members, DELETE .../members/{userId}
// ---------------------------------------------------------------------------

const ProjectMemberParams = z.object({ id: z.string().uuid(), userId: z.string() });

/** Una fila de pertenencia al equipo (E-07). */
const ProyectoMiembroSchema = registry.register(
  "ProyectoMiembro",
  z.object({
    id: z.string().uuid(),
    usuario: z.object({
      id: z.string().uuid(),
      nombre: z.string(),
      rol: z.enum(RolUsuario),
    }),
    agregado_por_id: z.string().openapi({
      description:
        "Id del usuario que agregó la fila. Columna de auditoría sin FK a propósito: la fila sobrevive a un usuario eliminado.",
    }),
    created_at: z.string().openapi({ description: "Instante en ISO-8601." }),
    removed_at: z.string().nullable().openapi({
      description:
        "null mientras la pertenencia está activa. El retiro lo establece y nunca borra la fila, así el integrante puede volver a agregarse después.",
    }),
  }),
);

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/members",
  tags: ["Projects"],
  summary: "Integrantes activos del equipo de un proyecto (P02)",
  description:
    "Lista los integrantes con pertenencia activa (`removed_at` null), del más antiguo al más reciente. Puede " +
    `leerla quien puede leer la ficha. Un id desconocido o con borrado lógico responde 404; un proyecto fuera del alcance de lectura del actor responde 403. ${SCOPE_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { params: ProjectIdParams },
  responses: {
    200: {
      description: "Integrantes activos, del más antiguo al más reciente.",
      content: {
        "application/json": { schema: z.object({ miembros: z.array(ProyectoMiembroSchema) }) },
      },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/members",
  tags: ["Projects"],
  summary: "Agrega un COORDINADOR al equipo del proyecto (E-07, solo ADM/GER)",
  description:
    "Solo `ADMINISTRADOR`/`GERENCIA` (`canManageProjects`, P07) agregan integrantes; el objetivo debe ser Coordinador o Colaborador. El cuerpo es " +
    "`{ usuario_id }`; el usuario debe existir, estar activo y tener `rol = COORDINADOR`, o responde 400 " +
    "VALIDATION_ERROR. Un usuario que ya es integrante activo responde 409 CONFLICT desde el índice único parcial " +
    "`proyecto_miembros_activo_uq`, no desde una verificación de lectura-y-escritura; un integrante retirado se " +
    "puede agregar de nuevo. Un proyecto desconocido o con borrado lógico responde 404 antes del 403, y la " +
    "escritura y su fila de auditoría `CREAR proyecto_miembro` comparten una transacción. Un proyecto `SUSPENDIDO`, " +
    "`CERRADO` o `CANCELADO` responde 409 INVALID_STATE (está congelado).",
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectIdParams,
    body: { content: { "application/json": { schema: MIEMBRO_CREATE_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Pertenencia creada.",
      content: { "application/json": { schema: z.object({ miembro: ProyectoMiembroSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/projects/{id}/members/{userId}",
  tags: ["Projects"],
  summary: "Retira a un integrante del equipo con borrado lógico (E-07, solo ADM/GER)",
  description:
    "Solo `ADMINISTRADOR`/`GERENCIA` (P07). Establece `removed_at` y `removido_por_id`; la fila nunca se elimina " +
    "y el integrante pierde el acceso de lectura de inmediato porque el alcance de lectura solo cuenta " +
    "pertenencias activas. Retirar a un usuario que no es integrante activo responde 404. Un proyecto desconocido " +
    "o con borrado lógico responde 404 antes del 403, y un proyecto `SUSPENDIDO`, `CERRADO` o `CANCELADO` responde 409 " +
    "INVALID_STATE (está congelado). La actualización y sus filas de auditoría " +
    "`EDITAR proyecto_miembro` comparten una transacción.",
  security: [{ sessionCookie: [] }],
  request: { params: ProjectMemberParams },
  responses: {
    200: {
      description: "Pertenencia retirada (borrado lógico).",
      content: { "application/json": { schema: z.object({ miembro: ProyectoMiembroSchema }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// GET/POST /api/v1/projects/{id}/allies, PATCH/DELETE .../allies/{allyId} (T4b, S9)
// ---------------------------------------------------------------------------

const AliadoProyectoSchema = registry.register(
  "AliadoProyecto",
  z.object({
    id: z.string().uuid(),
    cliente: z.object({ id: z.string().uuid(), nombre: z.string() }),
    rol: z.enum(RolAliado),
    estado: z.enum(EstadoAliado),
    aporte_cop: z.number().nullable().openapi({ description: "Aporte comprometido en COP; null si no se registró." }),
    created_at: z.string().openapi({ description: "Instante en ISO-8601." }),
    updated_at: z.string().openapi({ description: "Instante en ISO-8601." }),
  }),
);

const ALIADOS_WRITE_NOTE =
  "Permiso: `canEditProjectData` (ADMINISTRADOR/GERENCIA, o integrante activo), por defecto hasta la decisión D3. " +
  "Un proyecto desconocido o con borrado lógico responde 404 antes del 403. Un proyecto que no es `POSICION_PROPIA`, " +
  "o que está `SUSPENDIDO`, `CERRADO` o `CANCELADO`, responde 409 INVALID_STATE.";

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/allies",
  tags: ["Projects"],
  summary: "Aliados de un proyecto de posición propia (S9)",
  description:
    "Lista los clientes vinculados como aliados, del más antiguo al más reciente. Puede leerla quien puede leer la ficha; " +
    `un proyecto de otro origen devuelve una lista vacía. ${SCOPE_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { params: ProjectIdParams },
  responses: {
    200: {
      description: "Aliados del proyecto.",
      content: { "application/json": { schema: z.object({ aliados: z.array(AliadoProyectoSchema) }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/allies",
  tags: ["Projects"],
  summary: "Vincula un cliente como aliado (S9)",
  description:
    "`estado` por defecto `EN_GESTION`; `aporte_cop` opcional, no negativo. 404 si el cliente no existe o tiene borrado " +
    "lógico. Un cliente que ya es aliado del proyecto responde 409 CONFLICT desde el índice único " +
    "`(proyecto_id, cliente_id)`. La escritura y su auditoría `CREAR proyecto_cliente` comparten una transacción. " +
    ALIADOS_WRITE_NOTE,
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectIdParams,
    body: { content: { "application/json": { schema: ALIADO_CREATE_SCHEMA } } },
  },
  responses: {
    201: {
      description: "Aliado vinculado.",
      content: { "application/json": { schema: z.object({ aliado: AliadoProyectoSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

const AllyParams = z.object({ id: z.string().uuid(), allyId: z.string().uuid() });

registry.registerPath({
  method: "patch",
  path: "/api/v1/projects/{id}/allies/{allyId}",
  tags: ["Projects"],
  summary: "Cambia el rol, el estado o el aporte de un aliado (S9)",
  description:
    "Solo acepta `rol`, `estado` y `aporte_cop` (null lo borra); cualquier otro campo, incluido `cliente_id`, responde 400. " +
    "Un aliado de otro proyecto responde 404. Audita una fila `EDITAR proyecto_cliente` por campo cambiado. " +
    ALIADOS_WRITE_NOTE,
  security: [{ sessionCookie: [] }],
  request: {
    params: AllyParams,
    body: { content: { "application/json": { schema: ALIADO_PATCH_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Aliado actualizado.",
      content: { "application/json": { schema: z.object({ aliado: AliadoProyectoSchema }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/projects/{id}/allies/{allyId}",
  tags: ["Projects"],
  summary: "Desvincula un aliado (S9)",
  description:
    "Elimina la fila. Como `AccionAuditoria` no tiene acción de borrado, se audita como `EDITAR proyecto_cliente` de los " +
    "valores del aliado a null, en la misma transacción. Un aliado de otro proyecto responde 404. " +
    ALIADOS_WRITE_NOTE,
  security: [{ sessionCookie: [] }],
  request: { params: AllyParams },
  responses: {
    204: { description: "Aliado desvinculado." },
    ...standardErrorResponses([401, 403, 404, 409, 500]),
  },
});

// B6 (odd/tasks/producto-pendientes-2026-11.md S1, decision L7 «Bloquear»): a rubro switched off for one project.
registry.registerPath({
  method: "put",
  path: "/api/v1/projects/{id}/rubros/{rubroId}",
  tags: ["Projects"],
  summary: "Habilita o deshabilita un rubro solo para este proyecto",
  description:
    "Mismo permiso que editar el presupuesto: `ADMINISTRADOR`/`GERENCIA` en cualquier proyecto, y `COORDINADOR`/`COLABORADOR` " +
    "solo como integrantes activos. Se permite en `BORRADOR` y `EN_EJECUCION` (409 INVALID_STATE en otro estado, comprobado " +
    "bajo bloqueo de fila). Deshabilitar exige que todas las líneas del rubro en el proyecto estén en $0 y que no tenga gastos " +
    "allí; si no, 409 CONFLICT con el motivo. Habilitar siempre se permite. Un rubro deshabilitado sale del presupuesto del " +
    "proyecto (`GET /budget` lo lista en `rubros_deshabilitados`) y el presupuesto, la plantilla, los gastos, su importación y " +
    "las solicitudes de modificación rechazan asignarle dinero o gastos. No cambia el catálogo global ni otros proyectos. " +
    "Cada cambio efectivo audita un registro `EDITAR` / `rubro` (campo `habilitado`); pedir el estado actual no escribe nada.",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid(), rubroId: z.string().uuid() }),
    body: { content: { "application/json": { schema: RUBRO_PROYECTO_PUT_SCHEMA } } },
  },
  responses: {
    200: {
      description: "Estado del rubro en el proyecto.",
      content: { "application/json": { schema: z.object({ rubro_id: z.string().uuid(), habilitado: z.boolean() }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});
