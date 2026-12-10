// POST /api/v1/projects/:id/import — import the filled Excel template (S7 U5, E-24).
//
// Multipart `archivo` (the legacy `file` name is accepted too), 4 MB cap, never
// stored. `modo=validar` (or `?dry_run=1`) validates and reports what would be
// created, updated and kept (odd/tasks/reimportar-plantilla.md S5) without writing anything. Applying runs the atomic writer ONCE inside
// ONE transaction: a workbook with any error leaves the draft byte-identical.
//
// Order: project (404) -> permission (403) -> estado (409) -> size (413) -> body
// shape and file type (400) -> zip guard (400) -> parse (400) -> validation (400
// with the per-rule report) -> write. ADM/GER or a project member (S5); the route
// never changes the project estado.
//
// 3.14 T2 (odd/tasks/plantilla-solicitud-modificacion.md S1, S6): BORRADOR imports
// as above. EN_EJECUCION runs the same file checks, parse and validation, then
// writes NO structure: the template is the whole structure, its difference with
// the live project becomes ONE PENDIENTE PLANTILLA modification request on the
// vigente version (202), audited like every request creation. `modo=validar` there
// only previews the plan (200). Any other state is a 409.

import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { logChange } from "@/lib/api/audit-cambios";
import { apiError } from "@/lib/api/errors";
import { MODO_INVALIDO_MESSAGE, leerModoImport } from "@/lib/api/import-modo";
import { withApiErrorHandling } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { requireApiUser } from "@/lib/supabase/server";
import { gateEstructuraWrite } from "@/lib/api/estructura";
import { MODIFICACION_SIN_BASE_MESSAGE, SOLICITUD_SELECT, loadNombres, toSolicitudView } from "@/lib/api/modificaciones";
import { loadLiveProyecto } from "@/lib/api/versiones";
import { isAllowedNameAndMime } from "@/lib/api/files";
import { RespuestaAbortada } from "@/lib/api/presupuesto";
import {
  cargarContexto,
  cargarExistente,
  huellaExistente,
  contarFusion,
  importarPlantilla,
  inspeccionarZip,
  resumenDePlan,
} from "@/lib/api/plantilla-import";
import { IMPORT_MAX_BYTES } from "@/lib/proyectos/plantilla/columns";
import { construirPlan } from "@/lib/proyectos/plantilla/mapear";
import { PlantillaIlegible, parsePlantilla } from "@/lib/proyectos/plantilla/parse";
import { completarProyecto, validarPlantilla } from "@/lib/proyectos/plantilla/validate";
import { planDeCambios, resumenPlan } from "@/lib/proyectos/plantilla-cambios";
import {
  PLANTILLA_SIN_CAMBIOS_MESSAGE,
  armarSolicitudPlantilla,
  contextoDePropuesta,
  lineasInexpresables,
  sinFilasInexpresables,
  snapshotDePlantilla,
} from "@/lib/proyectos/plantilla-solicitud";
import { buildSnapshot } from "@/lib/proyectos/versiones";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export const IMPORT_STATE_MESSAGE = "Solo se puede subir una plantilla en un proyecto en Borrador o en ejecución.";

/** 3.14 T2: BORRADOR imports; EN_EJECUCION proposes a modification request. */
const ESTADOS_IMPORT = ["BORRADOR", "EN_EJECUCION"] as const;
export const PLANTILLA_INVALIDA_MESSAGE = "El archivo no es una plantilla válida.";
export const IMPORT_TOO_LARGE_MESSAGE = "El archivo supera el límite de 4 MB.";

/** Multipart framing (boundaries, field headers) the declared length carries on top of the file. */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

const TX_OPTIONS = { timeout: 60_000, maxWait: 10_000 };

/** The vigente version number (read first) and the live project of a project in execution. */
async function cargarVivo(id: string) {
  const { _max } = await db.versionProyecto.aggregate({ where: { proyecto_id: id }, _max: { numero: true } });
  const { live } = await loadLiveProyecto(db, id);
  if (live === null) throw new Error("A project in execution always has its header complete.");
  return { versionBase: _max.numero, live };
}

export const POST = withApiErrorHandling(
  "projects",
  "No pudimos importar la plantilla. Inténtalo de nuevo.",
  async (request: Request, ctx: RouteContext) => {
    const auth = await requireApiUser();
    if (!auth.ok) return auth.response;
    const { id } = await ctx.params;

    const gate = await gateEstructuraWrite(auth.usuario, id, IMPORT_STATE_MESSAGE, ESTADOS_IMPORT);
    if (!gate.ok) return gate.response;
    const enEjecucion = gate.value.estado === "EN_EJECUCION";

    // 413 first: a declared length far above the cap is refused before reading the body.
    const declarada = Number(request.headers.get("content-length"));
    if (Number.isFinite(declarada) && declarada > IMPORT_MAX_BYTES + MULTIPART_OVERHEAD_BYTES) {
      return apiError(IMPORT_TOO_LARGE_MESSAGE, 413, "FILE_TOO_LARGE");
    }

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return apiError("Cuerpo de la solicitud no válido.", 400, "VALIDATION_ERROR");
    }
    const archivo = form.get("archivo") ?? form.get("file");
    if (!(archivo instanceof File)) {
      return apiError("Adjunta la plantilla en el campo 'archivo'.", 400, "VALIDATION_ERROR");
    }
    if (archivo.size > IMPORT_MAX_BYTES) {
      return apiError(IMPORT_TOO_LARGE_MESSAGE, 413, "FILE_TOO_LARGE");
    }
    if (!/\.xlsx$/i.test(archivo.name) || !isAllowedNameAndMime(archivo.name, archivo.type)) {
      return apiError("Solo se acepta la plantilla en formato Excel (.xlsx).", 400, "VALIDATION_ERROR");
    }

    const modo = leerModoImport(form.get("modo"));
    if (modo === null) return apiError(MODO_INVALIDO_MESSAGE, 400, "VALIDATION_ERROR");
    const soloValidar = modo === "validar" || new URL(request.url).searchParams.get("dry_run") === "1";

    const buffer = Buffer.from(await archivo.arrayBuffer());
    if (!(await inspeccionarZip(buffer))) {
      return apiError(PLANTILLA_INVALIDA_MESSAGE, 400, "VALIDATION_ERROR");
    }

    try {
      let leido;
      try {
        leido = await parsePlantilla(buffer);
      } catch (error) {
        if (error instanceof PlantillaIlegible) {
          return apiError(PLANTILLA_INVALIDA_MESSAGE, 400, "VALIDATION_ERROR");
        }
        throw error;
      }

      // Re-import (S3, S4): an empty Proyecto cell keeps the project's value, and the rules and the plan run on
      // the Excel merged with the project's live structure. Without structure it is a first import.
      const contexto = await cargarContexto(db, id);
      const existente = await cargarExistente(db, id);

      // 3.14 T2: in execution, read the base BEFORE the live project (as the manual request does): if an approval
      // slips in between, the stored base is the older one and the approval refuses the request as stale.
      const vivo = enEjecucion ? await cargarVivo(id) : null;
      // The budget lines the file cannot express come back unchanged from the download; they are carried, not read.
      const leidoEntrada = vivo ? sinFilasInexpresables(leido, vivo.live, lineasInexpresables(vivo.live, contexto)) : leido;
      const parsed = completarProyecto(leidoEntrada, existente);
      // 3.14 T2: V-02 accepts the same states as the gate. In execution the template is the whole structure
      // (nothing is kept), so it is validated alone.
      const contextoSubida = { ...contexto, estadosAceptados: ESTADOS_IMPORT };
      const resultado = validarPlantilla(
        parsed,
        enEjecucion ? contextoDePropuesta(contextoSubida) : { ...contextoSubida, existente },
      );
      if (resultado.errores.length > 0) {
        return apiError(
          "La plantilla tiene errores. Corrígelos y vuelve a subirla.",
          400,
          "VALIDATION_ERROR",
          {
            reporte: {
              errores: resultado.errores,
              advertencias: resultado.advertencias,
              resumen: resultado.resumen,
              truncado: resultado.truncado,
            },
          },
        );
      }

      // T6 (L8): on a BORRADOR re-import a línea or municipio the project already has resolves even if suspended, as
      // V-04 accepted it. In execution the plan is built as before (3.14 validates the template alone).
      const plan = construirPlan(parsed, enEjecucion ? contexto : { ...contexto, existente });

      if (vivo) {
        const { live, versionBase } = vivo;
        const { objetivos, lineas, municipios } = live;
        if (!objetivos || !lineas || !municipios) throw new Error("The live loader always reads the 3.14 structure.");
        const antes = buildSnapshot({ ...live, objetivos, lineas, municipios });
        const despues = snapshotDePlantilla(live, plan, contexto);
        const cambios = planDeCambios(antes, despues);

        if (soloValidar) {
          return NextResponse.json({
            importado: false,
            valido: true,
            resumen: resumenPlan(cambios),
            cambios,
            advertencias: resultado.advertencias,
          });
        }
        if (versionBase === null) return apiError(MODIFICACION_SIN_BASE_MESSAGE, 409, "INVALID_STATE");
        if (cambios.length === 0) return apiError(PLANTILLA_SIN_CAMBIOS_MESSAGE, 400, "VALIDATION_ERROR");

        const { resumen, ...solicitud } = armarSolicitudPlantilla({
          antes,
          despues,
          versionBaseNumero: versionBase,
          archivo: archivo.name,
          usuarioId: auth.usuario.id,
        });
        const fila = await db.$transaction(async (tx) => {
          const creada = await tx.solicitudModificacion.create({
            data: {
              proyecto_id: id,
              tipo: solicitud.tipo,
              estado: solicitud.estado,
              motivo: solicitud.motivo,
              detalle: solicitud.detalle,
              version_base_numero: solicitud.version_base_numero,
              solicitado_por_id: solicitud.solicitado_por_id,
            },
            select: SOLICITUD_SELECT,
          });
          await logChange(tx, {
            usuario_id: auth.usuario.id,
            accion: "SOLICITAR",
            entidad: "solicitud",
            entidad_id: creada.id,
            proyecto_id: id,
            valor_nuevo: { tipo: solicitud.tipo, motivo: solicitud.motivo, version_base_numero: solicitud.version_base_numero },
          });
          return creada;
        });
        const nombres = await loadNombres([auth.usuario.id]);
        return NextResponse.json(
          {
            importado: false,
            // The stored detalle is the plan (CambioPlan[]), not the manual form's items.
            solicitud: { ...toSolicitudView(fila, nombres), detalle: solicitud.detalle },
            resumen,
            advertencias: resultado.advertencias,
          },
          { status: 202 },
        );
      }

      if (soloValidar) {
        return NextResponse.json({
          importado: false,
          valido: true,
          resumen: resumenDePlan(plan),
          // T6 (L9): counted on the snapshot just validated (same fingerprint guard as the apply, no lock).
          fusion: await contarFusion(db, id, plan, huellaExistente(existente)),
          advertencias: resultado.advertencias,
        });
      }

      const loteId = randomUUID();
      const { resumen, fusion } = await db.$transaction(
        // The writer re-reads the structure under the lock and answers 409 if it is no longer the validated one.
        (tx) =>
          importarPlantilla(tx, {
            proyectoId: id,
            usuarioId: auth.usuario.id,
            plan,
            loteId,
            huella: huellaExistente(existente),
          }),
        TX_OPTIONS,
      );
      return NextResponse.json({
        importado: true,
        lote_id: loteId,
        resumen,
        fusion,
        advertencias: resultado.advertencias,
      });
    } catch (error) {
      if (error instanceof RespuestaAbortada) return error.response;
      throw error;
    }
  },
);
