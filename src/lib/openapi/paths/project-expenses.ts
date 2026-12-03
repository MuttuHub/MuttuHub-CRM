// OpenAPI path registrations for the S6 expenses of a project (RF-20, RF-21, RNF-03, RNF-04).
// Registered from the real schemas (`lib/api/gastos.ts`, `lib/api/soportes.ts`): same status codes,
// same field names, same auth rules. No route here changes the project estado.

import { z } from "zod";
import { registry, standardErrorResponses } from "@/lib/openapi/registry";
import { GASTO_CREATE_SCHEMA, GASTO_PATCH_SCHEMA } from "@/lib/api/gastos";
import { MOTIVO_GASTO_SCHEMA } from "@/lib/api/validacion-gastos";
import { MEDIO_ARCHIVO_SCHEMA, MEDIO_ENLACE_SCHEMA, MEDIO_SIGN_SCHEMA } from "@/lib/api/soportes";

const ProjectParams = z.object({ id: z.string().uuid() });
const ExpenseParams = z.object({ id: z.string().uuid(), expenseId: z.string().uuid() });

const READ_NOTE =
  "Lee quien puede leer la ficha del proyecto (404 antes del 403), en cualquier estado. El número de identificación del " +
  "tercero y los soportes solo se devuelven a quien puede ver soportes financieros (ADMINISTRADOR/GERENCIA o COORDINADOR " +
  "integrante); la bandera gerencial no los otorga.";

const WRITE_NOTE =
  "ADMINISTRADOR/GERENCIA o COORDINADOR integrante activo, solo con el proyecto `EN_EJECUCION` " +
  "(404 -> 403 -> 409 INVALID_STATE -> 400). Ninguna ruta cambia el estado del proyecto.";

const SoporteGastoSchema = registry.register(
  "SoporteGasto",
  z.object({
    id: z.string().uuid(),
    nombre: z.string(),
    tipo: z.enum(["archivo", "enlace"]),
    url_externa: z.string().nullable(),
    tipo_mime: z.string().nullable(),
    tamano_bytes: z.number().int().nullable(),
    subido_por_id: z.string(),
    created_at: z.string(),
  }),
);

const EstadoGastoSchema = z.enum(["REGISTRADO", "VALIDADO", "RECHAZADO", "ANULADO"]);

const RepartoGastoSchema = registry.register(
  "RepartoGasto",
  z.object({
    linea_id: z.string().openapi({ description: "Línea del presupuesto (actividad + rubro) del reparto." }),
    actividad_id: z
      .string()
      .nullable()
      .openapi({ description: "Actividad de la línea; nula en una línea heredada («Sin actividad»)." }),
    rubro: z.object({ id: z.string().uuid(), codigo: z.string().nullable(), nombre: z.string() }),
    valor: z.string().openapi({ example: "350000.00", description: "Valor de la fila, Decimal(15,2) como string." }),
    iva: z.string().openapi({
      example: "55882.35",
      description:
        "EV-05: IVA de la fila, Decimal(15,2) como string. Si el cuerpo no lo trae en ninguna fila, la API reparte el IVA " +
        "de la factura en proporción al valor de cada fila (el centavo sobrante va a la última); si lo trae en todas, " +
        "debe sumar el IVA de la factura.",
    }),
  }),
);

const GastoSchema = registry.register(
  "Gasto",
  z.object({
    id: z.string().uuid(),
    proyecto_id: z.string().uuid(),
    rubro: z.object({ id: z.string().uuid(), codigo: z.string().nullable(), nombre: z.string() }),
    fecha_documento: z.string().openapi({ example: "2026-10-15" }),
    periodo: z.string().openapi({ example: "2026-10" }),
    tipo_soporte: z.enum(["FACTURA_PROVEEDOR", "CUENTA_COBRO_PERSONA_NATURAL", "OTRO"]),
    tercero_nombre: z.string(),
    tercero_tipo_id: z.enum(["NIT", "CC", "CE"]).nullable(),
    tercero_numero_id: z.string().nullable().optional().openapi({ description: "Omitido sin acceso a soportes financieros (RNF-03)." }),
    numero_documento: z.string(),
    descripcion: z.string(),
    valor: z.string().openapi({
      example: "1190000.00",
      description: "El Total (Subtotal + IVA): el valor ejecutado que consume el presupuesto del rubro. Decimal(15,2) como string.",
    }),
    subtotal: z.string().openapi({ example: "1000000.00", description: "Decimal(15,2) como string." }),
    iva: z.string().openapi({
      example: "190000.00",
      description: "Decimal(15,2) como string; puede ser 0. Se muestra aparte solo como información.",
    }),
    estado: EstadoGastoSchema,
    alerta_sobregasto: z.boolean(),
    periodo_modificado: z.boolean().openapi({
      description: "Derivado: el periodo difiere del mes de la fecha del documento (se muestra como «Periodo modificado»).",
    }),
    datos_incompletos: z.boolean().openapi({ description: "Derivado: falta el tipo o el número de identificación del tercero." }),
    registrado_por_id: z.string(),
    created_at: z.string(),
    validado_por_id: z.string().nullable(),
    validado_at: z.string().nullable(),
    rechazado_por_id: z.string().nullable(),
    rechazado_at: z.string().nullable(),
    motivo_rechazo: z.string().nullable(),
    anulado_por_id: z.string().nullable(),
    anulado_at: z.string().nullable(),
    motivo_anulacion: z.string().nullable(),
    soportes: z.array(SoporteGastoSchema).optional().openapi({ description: "Omitido sin acceso a soportes financieros (RNF-03)." }),
    soportes_count: z
      .number()
      .int()
      .optional()
      .openapi({ description: "Soportes vigentes del gasto. Omitido sin acceso a soportes financieros (RNF-03)." }),
    repartos: z.array(RepartoGastoSchema).openapi({
      description:
        "S9: el reparto de la factura, una fila por actividad + rubro, en el orden en que se registró. La primera fila " +
        "es la línea que guarda la cabecera (`gastos.linea_id`) y las filas suman siempre `valor`. Una factura " +
        "registrada sin `repartos` en el cuerpo tiene una sola fila con su total.",
    }),
  }),
);

const DuplicadoAlertaSchema = z.object({
  tipo: z.literal("DUPLICADO"),
  gasto_id: z.string().nullable(),
  proyecto_codigo: z.string().nullable().openapi({ description: "Nulo si quien consulta no puede leer ese proyecto." }),
  mensaje: z.string(),
});

const AlertaSchema = z.union([
  z.object({ tipo: z.literal("SOBREGASTO"), mensaje: z.string() }),
  z.object({ tipo: z.literal("SOBREGASTO_PROGRAMADO"), mensaje: z.string() }),
  DuplicadoAlertaSchema,
]);

const ResumenSchema = z.object({
  vigentes: z.number().int().openapi({ description: "Gastos REGISTRADO y VALIDADO." }),
  con_soporte: z
    .number()
    .int()
    .optional()
    .openapi({ description: "Vigentes con al menos un soporte vigente. Omitido sin acceso a soportes financieros (RNF-03)." }),
  observados: z.object({ cantidad: z.number().int(), valor: z.string() }).openapi({
    description: "Gastos REGISTRADO con alerta de sobregasto o con datos incompletos (no es un estado).",
  }),
});

const TotalesSchema = z.record(z.string(), z.object({ cantidad: z.number().int(), valor: z.string() }));

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/expenses",
  tags: ["Projects"],
  summary: "Gastos de un proyecto con totales por estado",
  description: `Más recientes primero. ${READ_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams },
  responses: {
    200: {
      description: "Gastos y totales por estado.",
      content: { "application/json": { schema: z.object({ gastos: z.array(GastoSchema), totales: TotalesSchema, resumen: ResumenSchema }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/expenses",
  tags: ["Projects"],
  summary: "Registra un gasto contra un rubro del proyecto",
  description:
    `${WRITE_NOTE} El rubro debe tener valor asignado mayor que cero y el periodo debe ser un mes del proyecto: sin ` +
    "`periodo` se usa el mes de la fecha del documento y, si ese mes no es del proyecto, responde 400 «La fecha del documento " +
    "está fuera de los meses del proyecto: elige el periodo.». `subtotal` (mayor que cero) e `iva` (cero o mayor) son strings " +
    "decimales con máximo dos decimales; el Total no se envía: el servidor lo calcula (Subtotal + IVA) y es el valor ejecutado " +
    "(`valor` en la vista). Ya no se acepta `valor`. Exige de 1 a 5 " +
    "soportes en modo confirmación (firma en `/expenses/sign`, subida directa, y aquí `storage_path` o `url_externa`). El " +
    "estado siempre es REGISTRADO y ya cuenta como ejecutado (AJ-08). Las alertas no bloquean: `SOBREGASTO` (crítico: el " +
    "ejecutado total del rubro supera lo asignado; su mensaje es «Solicita un traslado al Gerente» y avisa a Gerencia), " +
    "`SOBREGASTO_PROGRAMADO` (aviso: el ejecutado acumulado hasta el periodo supera lo programado hasta ese mismo periodo; " +
    "no se repite cuando aplica el crítico) y `DUPLICADO` " +
    "(mismo tercero y número de documento normalizados en cualquier proyecto; el código solo se revela si se puede leer ese proyecto)." +
    " S9: `linea_id` (opcional) fija la línea exacta del presupuesto —la actividad y el rubro que el formulario elige en ese " +
    "orden, con el objetivo solo como filtro—; tiene que ser una línea de ese rubro en el proyecto y si no lo es responde 400 " +
    "«La línea elegida no corresponde al rubro de este proyecto.». Sin `linea_id` se usa la línea del rubro, como antes. " +
    "S9/T14.2-B1: con `repartos` la factura se distribuye en varias actividades y rubros: el cuerpo no lleva `rubro_id` ni " +
    "`linea_id` (un cuerpo que mezcla las dos formas responde 400 «Una factura distribuida no lleva rubro ni línea en la " +
    "cabecera.»), cada `linea_id` tiene que ser una línea del proyecto con valor asignado y la suma de `valor` tiene que ser " +
    "exactamente el total de la factura (subtotal + IVA): 990.000 para una factura de 1.000.000 responde 400 «Las líneas de la " +
    "distribución deben sumar exactamente el total de la factura.». La cabecera y el reparto se guardan en una sola transacción " +
    "y la cabecera conserva en `linea_id` la línea del primer reparto; sin `repartos` el gasto recibe una sola fila con su total,", 
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectParams,
    body: {
      content: {
        "application/json": {
          schema: GASTO_CREATE_SCHEMA.safeExtend({
            soportes: z.array(z.union([MEDIO_ARCHIVO_SCHEMA, MEDIO_ENLACE_SCHEMA])).min(1).max(5),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Gasto registrado.",
      content: { "application/json": { schema: z.object({ gasto: GastoSchema, alertas: z.array(AlertaSchema) }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/expenses/sign",
  tags: ["Projects"],
  summary: "Firma la subida directa de un soporte de gasto (ADR-13)",
  description:
    `${WRITE_NOTE} Existe antes que el gasto: el navegador firma, sube el archivo y confirma dentro de \`POST /expenses\`. ` +
    "Misma política de archivo que los medios de avance (413 FILE_TOO_LARGE); el servidor elige la clave bajo " +
    "`proyectos/{id}/soportes/`.",
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams, body: { content: { "application/json": { schema: MEDIO_SIGN_SCHEMA } } } },
  responses: {
    200: {
      description: "URL firmada de subida y límites de la política.",
      content: {
        "application/json": {
          schema: z.object({
            storage_path: z.string(),
            token: z.string(),
            signed_url: z.string(),
            max_bytes: z.number().int(),
            allowed_extensions: z.array(z.string()),
          }),
        },
      },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 413, 500]),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/expenses/duplicates",
  tags: ["Projects"],
  summary: "Comprueba si ya existe un gasto duplicado (antes de guardar)",
  description:
    "Consulta de solo lectura para el formulario de gasto, con la misma clave normalizada (identificación y número de " +
    "documento), la misma redacción y el mismo filtro de lectura de proyecto que la alerta `DUPLICADO` que se devuelve al " +
    "guardar (RF-21): gastos REGISTRADO o VALIDADO de cualquier proyecto. No bloquea ni escribe. Un tercero sin número de " +
    "identificación no se detecta (regla vigente de RF-21). `numero_documento` es obligatorio; sin `tercero_numero_id` la " +
    "respuesta es una lista vacía. " +
    READ_NOTE,
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectParams,
    query: z.object({
      tercero_tipo_id: z.enum(["NIT", "CC", "CE"]).optional(),
      tercero_numero_id: z.string().max(40).optional().openapi({ description: "Número de identificación del tercero; sin él no hay detección." }),
      numero_documento: z.string().openapi({ description: "Número de documento del gasto (obligatorio)." }),
    }),
  },
  responses: {
    200: {
      description: "Duplicados encontrados; lista vacía cuando no hay ninguno.",
      content: { "application/json": { schema: z.object({ alertas: z.array(DuplicadoAlertaSchema) }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/expenses/{expenseId}",
  tags: ["Projects"],
  summary: "Detalle de un gasto",
  description: READ_NOTE,
  security: [{ sessionCookie: [] }],
  request: { params: ExpenseParams },
  responses: {
    200: { description: "Gasto.", content: { "application/json": { schema: z.object({ gasto: GastoSchema }) } } },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/projects/{id}/expenses/{expenseId}",
  tags: ["Projects"],
  summary: "Edita un gasto registrado o rechazado",
  description:
    `${WRITE_NOTE} Quien lo registró sobre su propio gasto, o quien pase la compuerta de gestión del proyecto ` +
    "(ADMINISTRADOR o GERENCIA, la misma que usa la anulación) sobre el gasto de otra persona; en ese caso `motivo` es " +
    "obligatorio y queda auditado como `motivo_correccion` (400 sin él). Solo en REGISTRADO o " +
    "RECHAZADO; un gasto validado o anulado responde 409. Editar un RECHAZADO lo devuelve a REGISTRADO y limpia el rechazo. " +
    "Audita un registro EDITAR por campo cambiado (incluidos `subtotal`, `iva`, `valor` y `periodo`); el número de " +
    "identificación solo se audita enmascarado. `subtotal` e `iva` se envían juntos o por separado (el que falta conserva el " +
    "guardado) y el Total siempre es su suma. Si cambia `fecha_documento` sin `periodo`, el periodo vuelve al mes de la nueva " +
    "fecha (400 si ese mes no es del proyecto). S9: si el rubro no cambia, el gasto conserva la línea que ya tenía; solo un " +
    "cambio de rubro vuelve a resolver la línea. S9/T14.2-B1: `repartos` reescribe el reparto entero con las mismas reglas del " +
    "registro (sin `rubro_id`, suma exacta del total) dentro de la misma transacción; la primera fila fija la línea de la " +
    "cabecera. Una factura repartida no se corrige cambiando solo el total: hay que enviar su distribución completa.",
  security: [{ sessionCookie: [] }],
  request: { params: ExpenseParams, body: { content: { "application/json": { schema: GASTO_PATCH_SCHEMA } } } },
  responses: {
    200: {
      description: "Gasto actualizado.",
      content: { "application/json": { schema: z.object({ gasto: GastoSchema, alertas: z.array(AlertaSchema) }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

const GestionNote =
  "Solo ADMINISTRADOR/GERENCIA (404 -> 403 -> 404 del gasto). Ninguna ruta cambia el estado del proyecto.";
const GastoResponse = z.object({ gasto: GastoSchema });

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/expenses/{expenseId}/void",
  tags: ["Projects"],
  summary: "Anula un gasto ejecutado con motivo",
  description:
    `${GestionNote} En cualquier estado del proyecto: es una corrección. Desde REGISTRADO o VALIDADO (409 en los demás; ` +
    "AJ-08 quitó la aprobación, así que un gasto registrado ya es ejecutado). La fila se conserva con estado ANULADO y " +
    "las columnas anulado_*; deja de contar en la ejecución (E) de la ficha financiera.",
  security: [{ sessionCookie: [] }],
  request: { params: ExpenseParams, body: { content: { "application/json": { schema: MOTIVO_GASTO_SCHEMA } } } },
  responses: {
    200: { description: "Gasto anulado.", content: { "application/json": { schema: GastoResponse } } },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/expenses/{expenseId}/attachments/{attachmentId}/download",
  tags: ["Projects"],
  summary: "Descarga un soporte de gasto (URL firmada de 60 s o enlace)",
  description:
    "Solo quien puede ver soportes financieros (ADMINISTRADOR/GERENCIA o COORDINADOR integrante activo; la bandera gerencial " +
    "no lo otorga): 404 del proyecto -> 403 -> 404 del soporte. Cada emisión se registra en `acceso_soportes` (solo escritura) " +
    "después de firmar; si el registro falla responde 500 y no entrega la URL. Los enlaces externos también se registran.",
  security: [{ sessionCookie: [] }],
  request: {
    params: z.object({ id: z.string().uuid(), expenseId: z.string().uuid(), attachmentId: z.string().uuid() }),
  },
  responses: {
    200: {
      description: "URL de descarga.",
      content: {
        "application/json": {
          schema: z.object({
            tipo: z.enum(["archivo", "enlace"]),
            url: z.string().nullable(),
            expires_in: z.number().int().nullable().openapi({ description: "Segundos de validez (60) para un archivo; nulo para un enlace." }),
          }),
        },
      },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

// ---------------------------------------------------------------------------
// Expenses import from Excel and supports attached later (feature importar-gastos, B8)
// ---------------------------------------------------------------------------

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const ExpensesImportErrorSchema = registry.register(
  "ErrorImportacionGastos",
  z.object({
    fila: z.number().int().nullable().openapi({ description: "Fila de Excel (base 1); nula si el error es del archivo." }),
    rubro: z.string().nullable().openapi({ description: "El rubro tal como está escrito en el archivo." }),
    mensaje: z.string(),
  }),
);

const ExpensesImportPreviewSchema = registry.register(
  "VistaPreviaImportacionGastos",
  z.object({
    importado: z.literal(false),
    resumen: z.object({
      total: z.number().int(),
      validas: z.number().int(),
      invalidas: z.number().int(),
      valor_validas: z.string().openapi({ description: "Suma de las filas válidas (decimal como string)." }),
    }),
    filas: z.array(
      z.object({
        fila: z.number().int().openapi({ description: "Fila de Excel (base 1)." }),
        rubro: z.string().nullable(),
        actividad: z.string().nullable().openapi({ description: "Código de actividad tal como está escrito en el archivo (S9)." }),
        tercero: z.string().nullable(),
        numero_documento: z.string().nullable(),
        valor: z.string().nullable(),
        periodo: z.string().nullable(),
        valida: z.boolean(),
        mensaje: z.string().nullable().openapi({ description: "Motivo cuando la fila no es válida." }),
        alertas: z.array(AlertaSchema),
      }),
    ),
  }),
);

const ExpensesImportAppliedSchema = registry.register(
  "ImportacionGastosAplicada",
  z.object({
    importado: z.literal(true),
    creados: z.number().int().openapi({ description: "Facturas escritas: las filas de un mismo documento son una sola." }),
    lote_id: z.string().uuid().openapi({ description: "Lote de auditoría compartido por todos los gastos importados." }),
    valor_total: z.string(),
    gastos: z.array(z.object({ fila: z.number().int().openapi({ description: "Primera fila del documento." }), id: z.string().uuid() })),
    rechazadas: z.array(ExpensesImportErrorSchema),
    alertas: z.array(z.object({ fila: z.number().int(), alertas: z.array(AlertaSchema) })),
  }),
);

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/expenses/import",
  tags: ["Projects"],
  summary: "Importa gastos desde un Excel (una fila por línea de reparto, soportes por enlace opcionales)",
  description:
    `${WRITE_NOTE} Multipart con el archivo en \`archivo\` (.xlsx, máximo 4 MB, máximo 200 filas con datos; no se almacena). ` +
    "Columnas: `Rubro`, `Fecha del documento`, `Tipo de soporte`, `Tercero`, `Tipo de identificación` (opcional), " +
    "`Número de identificación` (opcional), `Número de documento`, `Descripción`, `Subtotal`, `IVA`, " +
    "`Total` (opcional), `Periodo` (opcional, AAAA-MM; vacío usa el mes de la fecha del documento), `Enlace del " +
    "soporte` (opcional, AJ-06) y `Código de actividad` (opcional, S9: el código o el nombre de la actividad). `Subtotal` e `IVA` son " +
    "obligatorios: el IVA puede ser 0 pero debe escribirse. `Subtotal` e `IVA` describen la parte de la fila; el `Total` describe el documento. " +
    "Un archivo con la columna antigua `Valor (COP)` y sin `Subtotal` se rechaza completo: " +
    "«Esta plantilla es anterior: descarga la nueva, que separa Subtotal e IVA.». " +
    "Cada fila pasa por las mismas reglas que un gasto individual (rubro con valor asignado, subtotal positivo con máximo dos " +
    "decimales, periodo dentro del proyecto, límites de texto). `Código de actividad` junto con `Rubro` fijan la línea exacta del " +
    "presupuesto; sin la celda, la fila se resuelve por su rubro, y solo si ese rubro tiene una única línea con valor asignado (si " +
    "está en varias actividades, se pide el código). `Enlace del soporte` admite uno o varios enlaces en la misma " +
    "celda separados por `;`; cada uno debe empezar por `http://` o `https://` (sin distinguir mayúsculas) o la fila se " +
    "rechaza con su fila y columna. Un archivo sin esa columna, o con la celda vacía, importa igual que antes (sin soportes). " +
    "El documento: las filas con el mismo tercero y número de documento normalizados son UNA factura distribuida, no duplicados. " +
    "El primer renglón del documento debe escribir el `Total` de la factura y la suma de las filas tiene que ser exactamente ese " +
    "total (mismo mensaje que el reparto de `POST /expenses`); si no cuadra, o si una fila del documento tiene un error, la factura " +
    "completa se rechaza y no se escribe nada de ella. Una factura de una sola fila conserva la regla de siempre: si viene `Total`, " +
    "debe ser igual a Subtotal + IVA. Cada enlace válido crea un soporte sobre la factura creada, dentro de la misma transacción que " +
    "ella (ej.: dos enlaces en la celda crean un gasto con dos soportes). Un gasto importado sin soporte se crea REGISTRADO y se adjunta después " +
    "(`POST /expenses/{expenseId}/attachments`); sin soporte no se puede validar. Con `modo=validar` devuelve cada fila como " +
    "válida o inválida con su motivo, más las alertas no bloqueantes, sin escribir; el aviso de duplicado se consulta y se muestra " +
    "una vez por factura (en su primera fila), no una vez por fila. Aplicar crea solo las facturas válidas en una " +
    "transacción, una cabecera más sus filas de reparto por documento, con un único `lote_id` de auditoría, y devuelve las rechazadas; " +
    "avisa a Gerencia por cada gasto que deja el " +
    "rubro por encima de lo asignado. Errores del archivo completo " +
    "(no es Excel, faltan encabezados, sin filas, más de 200) y la ausencia de facturas válidas al aplicar responden 400 con " +
    "`reporte`. Orden de errores: 404 -> 403 -> 409 -> 413 -> 400.",
  security: [{ sessionCookie: [] }],
  request: {
    params: ProjectParams,
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({
            archivo: z.string().openapi({ format: "binary", description: "Gastos .xlsx con las columnas de la plantilla." }),
            modo: z.enum(["validar", "aplicar"]).optional().openapi({ description: "«validar» solo devuelve la vista previa y no escribe; «aplicar» o sin `modo` aplica. Otro valor responde 400 VALIDATION_ERROR." }),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Vista previa o importación aplicada.",
      content: { "application/json": { schema: z.union([ExpensesImportPreviewSchema, ExpensesImportAppliedSchema]) } },
    },
    400: {
      description: "Archivo ilegible, tipo no válido, errores del archivo o ninguna fila válida (VALIDATION_ERROR, con `reporte` cuando se leyó).",
      content: {
        "application/json": {
          schema: z.object({
            error: z.string(),
            code: z.literal("VALIDATION_ERROR"),
            reporte: z.object({ errores: z.array(ExpensesImportErrorSchema) }).optional(),
          }),
        },
      },
    },
    ...standardErrorResponses([401, 403, 404, 409, 413, 500]),
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/expenses/template",
  tags: ["Projects"],
  summary: "Descarga la plantilla vacía de gastos",
  description:
    "Una hoja `Gastos` con los encabezados de la importación —incluida la columna `Código de actividad` (S9), al final para no " +
    "mover las anteriores— y una hoja `Rubros` con los rubros del proyecto que admiten gastos " +
    `(valor asignado mayor que cero). ${READ_NOTE}`,
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams },
  responses: {
    200: {
      description: "Libro de Excel como adjunto `plantilla-gastos.xlsx`.",
      content: { [XLSX_MIME]: { schema: z.string().openapi({ format: "binary" }) } },
    },
    ...standardErrorResponses([401, 403, 404, 500]),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/projects/{id}/expenses/{expenseId}/attachments",
  tags: ["Projects"],
  summary: "Adjunta un soporte a un gasto existente",
  description:
    `${WRITE_NOTE} Cualquier miembro del proyecto con permiso de ejecución, no solo quien registró el gasto (decisión de la PO), ` +
    "mientras esté REGISTRADO o RECHAZADO (409 INVALID_STATE si " +
    "está VALIDADO o ANULADO). El cuerpo es un elemento de `soportes` de `POST /expenses`: archivo confirmado tras la firma en " +
    "`/expenses/sign` y la subida directa, o un enlace https. Máximo 5 soportes vigentes por gasto (400). Auditoría: una fila " +
    "`EDITAR` sobre el campo `soportes`.",
  security: [{ sessionCookie: [] }],
  request: {
    params: ExpenseParams,
    body: { content: { "application/json": { schema: z.union([MEDIO_ARCHIVO_SCHEMA, MEDIO_ENLACE_SCHEMA]) } } },
  },
  responses: {
    201: { description: "Soporte adjuntado; devuelve el gasto con sus soportes.", content: { "application/json": { schema: GastoResponse } } },
    ...standardErrorResponses([400, 401, 403, 404, 409, 500]),
  },
});

const CambioGastoSchema = z.object({
  id: z.string(),
  accion: z.enum(["EDITAR", "ANULAR"]),
  fecha: z.string(),
  usuario_nombre: z.string().nullable(),
  motivo: z.string().nullable(),
  gasto: z
    .object({ id: z.string(), numero_documento: z.string(), tercero_nombre: z.string(), estado: z.string() })
    .nullable(),
  detalle: z.array(z.object({ campo: z.string(), antes: z.unknown(), despues: z.unknown() })),
});

registry.registerPath({
  method: "get",
  path: "/api/v1/projects/{id}/expense-changes",
  tags: ["Projects"],
  summary: "Gastos editados y anulados en un periodo, con su detalle y motivo (T7)",
  description:
    "Resumen de cambios del periodo para la Gerencia (AJ-08): una entrada por corrección (los campos que cambió y su motivo) " +
    "y una por anulación (con su motivo), hechas durante ese mes calendario en Bogotá, en el orden en que ocurrieron. Solo " +
    "ADMINISTRADOR y GERENCIA (403 para otro rol). `periodo` es obligatorio, como AAAA-MM; si falta o no tiene ese formato " +
    "responde 400 «Indica el periodo como AAAA-MM.».",
  security: [{ sessionCookie: [] }],
  request: { params: ProjectParams, query: z.object({ periodo: z.string() }) },
  responses: {
    200: {
      description: "Cambios del periodo.",
      content: { "application/json": { schema: z.object({ periodo: z.string(), cambios: z.array(CambioGastoSchema) }) } },
    },
    ...standardErrorResponses([400, 401, 403, 404, 500]),
  },
});
