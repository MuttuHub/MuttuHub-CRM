// Plantilla Excel del proyecto (S7 U6): descarga la plantilla precargada e
// importa la diligenciada en dos pasos — validar (no escribe) y confirmar. Los
// errores se muestran agrupados por hoja y se pueden bajar como CSV armado en el
// navegador (nunca `exceljs` en el bundle del cliente). Visibilidad solo de
// comodidad: la autoridad es la API (403 a otros roles, 409 fuera de BORRADOR y EN_EJECUCION).
//
// 3.14 T4 (odd/tasks/plantilla-solicitud-modificacion.md S1, S3): en un proyecto EN_EJECUCION la plantilla no
// importa, propone: validar muestra el plan (crear/actualizar/quitar por hoja, lo que se quita con su propio
// encabezado y tono) y enviar arma una solicitud de modificación PENDIENTE (202) que aprueba otro ADM/GER. La
// descarga sigue disponible: trae el plan vigente, que es el archivo a editar para proponer cambios.

"use client";

import { useId, useState } from "react";
import { CircleCheck, Download, FileSpreadsheet, LoaderCircle, Minus, Pencil, Plus, TriangleAlert, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { HelpHint } from "@/components/ui/help-hint";
import { Label } from "@/components/ui/label";
import { errorMessage, plural } from "@/components/proyectos/estructura-ui";
import { CAMPO_LABEL } from "@/components/proyectos/ficha/historial/campos";
import { InlineError } from "@/components/proyectos/ui";
import {
  ImportReportError,
  downloadProjectTemplate,
  saveBlobAs,
  useImportTemplate,
  type ImportFusion,
  type ImportPropuesta,
  type ImportResumen,
  type ImportValidacion,
  type ProjectListRow,
} from "@/hooks/projects";
import { cn } from "@/lib/utils";
import { formatCOP, toCents } from "@/lib/proyectos/money";
import { resumenPlan, type CambioPlan } from "@/lib/proyectos/plantilla-cambios";
import { IMPORT_MAX_BYTES } from "@/lib/proyectos/plantilla/columns";
import { agruparPorHoja, reporteACsv, type ReportePlantilla } from "@/lib/proyectos/plantilla-reporte";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SelectorArchivo } from "@/components/proyectos/selector-archivo";

const TOO_LARGE = "El archivo supera el límite de 4 MB.";
const NOT_XLSX = "Solo se acepta la plantilla en formato Excel (.xlsx).";

function resumenTexto(resumen: ImportResumen): { clave: string; texto: string }[] {
  return [
    { clave: "objetivos", texto: plural(resumen.objetivos, "objetivo", "objetivos") },
    { clave: "actividades", texto: plural(resumen.actividades, "actividad", "actividades") },
    { clave: "entregables", texto: plural(resumen.entregables, "entregable", "entregables") },
    { clave: "indicadores", texto: plural(resumen.indicadores, "indicador", "indicadores") },
    // T11: `rubros` counts budget lines (activity + rubro); the template carries no programming (S4).
    { clave: "lineas", texto: `${plural(resumen.rubros, "línea", "líneas")} de presupuesto` },
  ];
}

const ENTIDADES_FUSION: { clave: keyof ImportFusion; singular: string; plural: string }[] = [
  { clave: "objetivos", singular: "objetivo", plural: "objetivos" },
  { clave: "actividades", singular: "actividad", plural: "actividades" },
  { clave: "entregables", singular: "entregable", plural: "entregables" },
  { clave: "indicadores", singular: "indicador", plural: "indicadores" },
  { clave: "lineas", singular: "línea de presupuesto", plural: "líneas de presupuesto" },
];

const ACCIONES_FUSION: { campo: keyof ImportFusion["objetivos"]; titulo: string }[] = [
  { campo: "actualizar", titulo: "Se actualizan" },
  { campo: "crear", titulo: "Se agregan" },
  { campo: "conservados", titulo: "Se conservan tal cual porque no vienen en el Excel" },
  { campo: "sin_cambios", titulo: "Sin cambios" },
];

/** "a", "a y b", "a, b y c". */
function enumerar(partes: string[]): string {
  return partes.length < 2 ? (partes[0] ?? "") : `${partes.slice(0, -1).join(", ")} y ${partes.at(-1)}`;
}

/**
 * S5: one sentence per action with non-zero counts. A first import (nothing live yet) only has «Se agregan».
 */
function fusionTexto(fusion: ImportFusion): { clave: string; texto: string }[] {
  const lineas = ACCIONES_FUSION.flatMap(({ campo, titulo }) => {
    const partes = ENTIDADES_FUSION.filter(({ clave }) => fusion[clave][campo] > 0).map(({ clave, singular, plural: varias }) =>
      plural(fusion[clave][campo], singular, varias),
    );
    return partes.length > 0 ? [{ clave: campo, texto: `${titulo}: ${enumerar(partes)}.` }] : [];
  });
  return lineas.length > 0 ? lineas : [{ clave: "vacio", texto: "La plantilla no trae cambios para el proyecto." }];
}

function HallazgoTabla({ errores }: { errores: ReportePlantilla["errores"] }) {
  return (
    <div className="overflow-x-auto">
      <Table className="text-[12.5px]">
        <TableHeader>
          <TableRow>
            {/* U6: the internal rule code (V-07, W-01) stays in the CSV, not on screen. */}
            {["Fila", "Columna", "Valor", "Mensaje"].map((titulo) => (
              <TableHead key={titulo} scope="col">
                {titulo}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {errores.map((error, indice) => (
            <TableRow key={`${error.regla}-${error.fila}-${indice}`} className="align-top">
              <TableCell className="align-top">{error.fila ?? "—"}</TableCell>
              <TableCell className="align-top">{error.columna ?? "—"}</TableCell>
              <TableCell className="max-w-[14rem] align-top break-words whitespace-normal">{error.valor ?? "—"}</TableCell>
              <TableCell className="align-top whitespace-normal">{error.mensaje}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

const SIN_FECHAS = "Define las fechas del proyecto para poder descargar la plantilla.";

// ── 3.14 T4: the plan of a template uploaded in execution ────────────────────────────────────────────────────────────

const PLAN_SIN_CAMBIOS = "La plantilla no cambia nada del proyecto: no hay modificación que solicitar.";

const ELEMENTO_PLAN_LABEL: Record<CambioPlan["elemento"], string> = {
  proyecto: "Proyecto",
  presupuesto: "Presupuesto",
  programacion: "Programación",
  objetivo: "Objetivos",
  actividad: "Actividades",
  entregable: "Entregables",
  indicador: "Indicadores",
  linea: "Líneas estratégicas",
  municipio: "Municipios",
};

const ACCION_PLAN: { accion: CambioPlan["accion"]; conteo: string; titulo: string }[] = [
  { accion: "crear", conteo: "por crear", titulo: "Se agregan" },
  { accion: "actualizar", conteo: "por actualizar", titulo: "Se actualizan" },
  { accion: "quitar", conteo: "por quitar", titulo: "Se quitan" },
];

/** Fields of a plan row the shared labels do not name. */
const CAMPO_PLAN_LABEL: Record<string, string> = {
  codigo: "Código",
  rubro_codigo: "Rubro",
  codigo_linea: "Línea",
  periodo: "Mes",
  peso_manual: "Peso manual",
  principal: "Principal",
  departamento: "Departamento",
};
const CAMPOS_PLAN_MONEDA = new Set(["valor_total", "asignado", "valor"]);
/** What names a created or removed row next to its key, in order of preference. */
const CAMPOS_NOMBRE = ["nombre", "descripcion", "rubro_nombre"];

const campoPlan = (campo: string) => CAMPO_LABEL[campo] ?? CAMPO_PLAN_LABEL[campo] ?? campo;

function valorPlan(campo: string, valor: string | null | undefined): string {
  if (valor === null || valor === undefined || valor === "") return "—";
  if (valor === "true") return "Sí";
  if (valor === "false") return "No";
  if (!CAMPOS_PLAN_MONEDA.has(campo)) return valor;
  try {
    return formatCOP(toCents(valor));
  } catch {
    return valor;
  }
}

/** «Feria de cierre · $ 2.000.000»: the name of a whole row and its money, if any. */
function resumenFila(valores: Record<string, string | null> | null): string {
  if (!valores) return "";
  const nombre = CAMPOS_NOMBRE.map((campo) => valores[campo]).find((valor) => valor);
  const dinero = [...CAMPOS_PLAN_MONEDA].filter((campo) => valores[campo]).map((campo) => valorPlan(campo, valores[campo]));
  return [nombre, ...dinero].filter(Boolean).join(" · ");
}

const conteoTexto = (fila: Record<CambioPlan["accion"], number>) =>
  ACCION_PLAN.filter(({ accion }) => fila[accion] > 0)
    .map(({ accion, conteo }) => `${fila[accion]} ${conteo}`)
    .join(", ");

function FilaPlan({ cambio }: { cambio: CambioPlan }) {
  const clave = <span className="font-mono text-[11.5px] text-ink-500">{cambio.clave.replaceAll("|", " · ")}</span>;
  if (cambio.accion !== "actualizar") {
    const detalle = resumenFila(cambio.accion === "crear" ? cambio.despues : cambio.antes);
    return (
      <li>
        {clave}
        {detalle && <span className={cambio.accion === "quitar" ? "line-through" : undefined}> {detalle}</span>}
      </li>
    );
  }
  return (
    <li>
      {clave}
      {Object.entries(cambio.despues ?? {}).map(([campo, despues]) => (
        <span key={campo} className="block pl-3">
          {`${campoPlan(campo)}: ${valorPlan(campo, cambio.antes?.[campo])} → ${valorPlan(campo, despues)}`}
        </span>
      ))}
    </li>
  );
}

/**
 * A template plan grouped by sheet with its counts. What is removed gets its own heading and tone in its sheet and a
 * warning on top: this is where someone could approve deleting rows by accident. `momento` only words the warning.
 */
export function PlanPlantilla({ cambios, momento }: { cambios: readonly CambioPlan[]; momento: "enviar" | "aprobar" }) {
  const resumen = resumenPlan(cambios);
  const { quitar } = resumen.porAccion;
  return (
    <div data-testid="plan-plantilla" className="flex flex-col gap-2">
      <p className="text-[12.5px] font-semibold text-ink-700">
        {ACCION_PLAN.map(({ accion, conteo }) => `${resumen.porAccion[accion]} ${conteo}`).join(" · ")}
      </p>
      {quitar > 0 && (
        <p
          data-testid="plan-aviso-quitar"
          className="flex items-start gap-1.5 rounded-12 border border-destructivo/25 bg-destructivo-bg px-3 py-2 text-[12.5px] font-medium text-destructivo"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 flex-none" />
          {`Esta plantilla quita ${plural(quitar, "fila", "filas")} del proyecto. Revisa la lista «Se quitan» antes de ${
            momento === "enviar" ? "enviar la solicitud" : "aprobarla"
          }.`}
        </p>
      )}
      <div className="flex max-h-[45vh] flex-col gap-2 overflow-y-auto">
        {resumen.porElemento.map((fila) => {
          const delElemento = cambios.filter((cambio) => cambio.elemento === fila.elemento);
          return (
            <section
              key={fila.elemento}
              data-testid="plan-grupo"
              data-elemento={fila.elemento}
              className="rounded-inner border border-border p-2"
            >
              <h4 className="px-1 text-[13px] font-semibold text-ink-900">
                {`${ELEMENTO_PLAN_LABEL[fila.elemento]} · ${conteoTexto(fila)}`}
              </h4>
              {ACCION_PLAN.map(({ accion, titulo }) => {
                const filas = delElemento.filter((cambio) => cambio.accion === accion);
                if (filas.length === 0) return null;
                const Icono = accion === "crear" ? Plus : accion === "actualizar" ? Pencil : Minus;
                return (
                  <div
                    key={accion}
                    data-testid={`plan-${accion}`}
                    className={cn(
                      "mt-1.5 rounded-[10px] px-2 py-1.5",
                      accion === "quitar" && "border border-destructivo/40 bg-destructivo-bg",
                    )}
                  >
                    <h5
                      className={cn(
                        "flex items-center gap-1 text-[11px] font-bold tracking-[0.08em] uppercase",
                        accion === "quitar" ? "text-destructivo" : "text-ink-500",
                      )}
                    >
                      <Icono aria-hidden className="size-3" />
                      {`${titulo} (${filas.length})`}
                    </h5>
                    <ul
                      className={cn(
                        "mt-0.5 flex flex-col gap-0.5 text-[12px]",
                        accion === "quitar" ? "text-destructivo" : "text-ink-700",
                      )}
                    >
                      {filas.map((cambio) => (
                        <FilaPlan key={`${cambio.accion}-${cambio.clave}`} cambio={cambio} />
                      ))}
                    </ul>
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Advertencias({ advertencias, bloquean }: { advertencias: ImportValidacion["advertencias"]; bloquean: string }) {
  if (advertencias.length === 0) return null;
  return (
    <div data-testid="import-advertencias" className="text-[12.5px] text-ink-600">
      <p className="font-semibold">
        {plural(advertencias.length, "advertencia", "advertencias")} (no bloquean {bloquean})
      </p>
      <ul className="list-disc pl-5">
        {advertencias.map((advertencia, indice) => (
          <li key={`${advertencia.hoja}-${advertencia.fila}-${indice}`}>
            {advertencia.hoja}
            {advertencia.fila !== null ? `, fila ${advertencia.fila}` : ""}: {advertencia.mensaje}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * `open`/`onOpenChange` let an external trigger (the Lista empty state) open the dialog; without them it
 * keeps its own state. `ocultarControles` hides the Descargar/Importar buttons when that trigger is
 * elsewhere, leaving only the dialog.
 */
export function ImportDialog({
  proyecto,
  open: openControlado,
  onOpenChange,
  ocultarControles = false,
}: {
  proyecto: ProjectListRow;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  ocultarControles?: boolean;
}) {
  const inputId = useId();
  const importar = useImportTemplate(proyecto.id);
  const [openInterno, setOpenInterno] = useState(false);
  const open = openControlado ?? openInterno;
  const setOpen = (abierto: boolean) => {
    setOpenInterno(abierto);
    onOpenChange?.(abierto);
  };
  const sinFechas = !proyecto.fecha_inicio || !proyecto.fecha_fin;
  // 3.14 T4: in execution the upload proposes a modification request; the download stays a BORRADOR thing.
  const enEjecucion = proyecto.estado === "EN_EJECUCION";
  const accion = enEjecucion ? "Proponer cambios con plantilla" : "Importar plantilla";
  const [descargando, setDescargando] = useState(false);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [archivoError, setArchivoError] = useState<string | null>(null);
  const [validacion, setValidacion] = useState<ImportValidacion | null>(null);
  const [propuesta, setPropuesta] = useState<ImportPropuesta | null>(null);
  const [enviada, setEnviada] = useState(false);
  const [reporte, setReporte] = useState<ReportePlantilla | null>(null);
  const [error, setError] = useState<string | null>(null);

  function limpiarResultado() {
    setValidacion(null);
    setPropuesta(null);
    setEnviada(false);
    setReporte(null);
    setError(null);
  }

  function cambiarApertura(abierto: boolean) {
    setOpen(abierto);
    if (!abierto) {
      setArchivo(null);
      setArchivoError(null);
      limpiarResultado();
    }
  }

  async function descargarPlantilla() {
    setDescargando(true);
    try {
      await downloadProjectTemplate(proyecto.id);
    } catch (err) {
      toast.error(errorMessage(err, "No pudimos descargar la plantilla. Inténtalo de nuevo."));
    } finally {
      setDescargando(false);
    }
  }

  function elegirArchivo(elegido: File | null) {
    limpiarResultado();
    if (!elegido) {
      setArchivo(null);
      setArchivoError(null);
      return;
    }
    if (!/\.xlsx$/i.test(elegido.name)) {
      setArchivo(null);
      setArchivoError(NOT_XLSX);
    } else if (elegido.size > IMPORT_MAX_BYTES) {
      setArchivo(null);
      setArchivoError(TOO_LARGE);
    } else {
      setArchivo(elegido);
      setArchivoError(null);
    }
  }

  async function enviar(validar: boolean) {
    if (!archivo) return;
    limpiarResultado();
    try {
      const resultado = await importar.mutateAsync({ archivo, validar });
      if ("solicitud" in resultado) {
        setEnviada(true);
      } else if (resultado.importado) {
        cambiarApertura(false);
      } else if ("cambios" in resultado) {
        setPropuesta(resultado);
      } else {
        setValidacion(resultado);
      }
    } catch (err) {
      if (err instanceof ImportReportError) setReporte(err.reporte);
      else
        setError(
          errorMessage(
            err,
            enEjecucion
              ? "No pudimos enviar la solicitud de modificación. Inténtalo de nuevo."
              : "No pudimos importar la plantilla. Inténtalo de nuevo.",
          ),
        );
    }
  }

  function descargarReporte() {
    if (!reporte) return;
    saveBlobAs(
      new Blob([reporteACsv(reporte)], { type: "text/csv;charset=utf-8" }),
      `${proyecto.codigo}-reporte-importacion.csv`,
    );
  }

  const ocupado = importar.isPending;

  return (
    <div data-testid={ocultarControles ? undefined : "estructura-plantilla"} className="flex flex-wrap items-center gap-1.5">
      {!ocultarControles && (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={descargando || sinFechas}
            onClick={() => void descargarPlantilla()}
          >
            {descargando ? <LoaderCircle className="animate-spin" /> : <Download />}
            Descargar plantilla
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => cambiarApertura(true)}>
            <Upload />
            {accion}
          </Button>
          {/* U7: same state and same explanation as the button inside the dialog. */}
          {sinFechas && <p className="w-full text-[12.5px] text-ink-600">{SIN_FECHAS}</p>}
        </>
      )}

      <Dialog open={open} onOpenChange={cambiarApertura}>
        <DialogContent className="sm:max-w-[min(860px,calc(100%-2rem))]">
          <DialogHeader>
            <DialogTitle>
              {enEjecucion ? accion : "Importar plantilla de proyecto"}
            </DialogTitle>
            {enEjecucion ? (
              <DialogDescription>
                El proyecto está en ejecución: la plantilla no cambia nada del proyecto hasta que otro administrador o
                gerente la apruebe. Se compara con el plan vigente y arma una solicitud de modificación con lo que se
                agrega, se actualiza y se quita. Lo que el archivo no traiga se propone quitar. Los gastos, avances,
                soportes y la bitácora nunca se tocan.
              </DialogDescription>
            ) : (
              <DialogDescription>
                Actualiza el borrador por código (OE1, A1.1, rubro): lo que tiene el mismo código se sobrescribe, lo nuevo
                se agrega y lo que el Excel no trae se conserva tal cual. En la hoja «2. Proyecto», una celda vacía conserva
                el valor actual. Los gastos, avances, soportes y la bitácora nunca se tocan. La programación se edita en la
                web. Si hay errores, no se escribe nada.
              </DialogDescription>
            )}
          </DialogHeader>

          <div data-testid="import-paso-plantilla" className="flex flex-wrap items-center gap-2 surface-inner p-3">
            {enEjecucion ? (
              <>
                <p className="text-[13px] text-ink-700">
                  Descarga la plantilla con el plan vigente: es el archivo que debes editar para proponer cambios.
                </p>
                <HelpHint label="Plantilla de Excel">
                  Viene con lo que el proyecto tiene hoy. Edítala y súbela: lo que borres del archivo se propone quitar
                  del proyecto. Un archivo viejo o incompleto propone quitar lo que le falte.
                </HelpHint>
              </>
            ) : (
              <>
                <p className="text-[13px] text-ink-700">¿Aún no tienes la plantilla?</p>
                <HelpHint label="Plantilla de Excel">
                  Descarga la plantilla (viene con lo que ya tiene el proyecto), edítala y súbela. Si hay errores, ves la lista y no se guarda nada.
                </HelpHint>
              </>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={descargando || sinFechas}
              onClick={() => void descargarPlantilla()}
            >
              {descargando ? <LoaderCircle className="animate-spin" /> : <Download />}
              Descargar plantilla
            </Button>
            {sinFechas && <p className="w-full text-[12.5px] text-ink-600">{SIN_FECHAS}</p>}
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor={inputId} className="text-[12px] text-ink-600">
              Archivo de la plantilla (.xlsx, máx. 4 MB)
            </Label>
            <SelectorArchivo id={inputId} accept=".xlsx" onChange={elegirArchivo} disabled={ocupado} />
            <InlineError message={archivoError} />
          </div>

          <InlineError message={error} />

          {validacion && (
            <div className="flex flex-col gap-2 surface-inner p-3">
              <p className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-900">
                <FileSpreadsheet className="size-4" />
                La plantilla es válida.
              </p>
              <ul data-testid="import-resumen" className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-700">
                {resumenTexto(validacion.resumen).map((item) => (
                  <li key={item.clave}>{item.texto}</li>
                ))}
              </ul>
              <ul data-testid="import-fusion" className="flex flex-col gap-0.5 text-[13px] text-ink-700">
                {fusionTexto(validacion.fusion).map((item) => (
                  <li key={item.clave}>{item.texto}</li>
                ))}
              </ul>
              <Advertencias advertencias={validacion.advertencias} bloquean="la importación" />
            </div>
          )}

          {propuesta && !enviada && (
            <div data-testid="import-propuesta" className="flex flex-col gap-2 surface-inner p-3">
              <p className="flex items-center gap-1.5 text-[13.5px] font-semibold text-ink-900">
                <FileSpreadsheet className="size-4" />
                La plantilla es válida.
              </p>
              {propuesta.cambios.length === 0 ? (
                <p className="text-[13px] text-ink-700">{PLAN_SIN_CAMBIOS}</p>
              ) : (
                <PlanPlantilla cambios={propuesta.cambios} momento="enviar" />
              )}
              <Advertencias advertencias={propuesta.advertencias} bloquean="la solicitud" />
            </div>
          )}

          {enviada && (
            <div
              data-testid="import-solicitud-enviada"
              role="status"
              className="flex flex-col gap-1 rounded-12 border border-exito/25 bg-exito-bg px-4 py-3 text-[13px] text-ink-800"
            >
              <p className="flex items-center gap-1.5 font-semibold text-exito">
                <CircleCheck aria-hidden className="size-4" />
                Solicitud enviada: queda pendiente de aprobación.
              </p>
              <p>
                El plan no cambia hasta que otro administrador o gerente la apruebe. La ves en Historial › Solicitudes de
                modificación.
              </p>
            </div>
          )}

          {reporte && (
            <div data-testid="import-errores" className="flex flex-col gap-3">
              <div role="alert" className="rounded-12 border border-destructivo/25 bg-destructivo-bg px-4 py-3 text-[13px] font-medium text-destructivo">
                La plantilla tiene {plural(reporte.errores.length, "error", "errores")}.{" "}
                {enEjecucion ? "No se envió nada" : "No se importó nada"}: corrígelos y vuelve a validar.
              </div>
              {reporte.truncado && (
                <p className="text-[12.5px] text-ink-600">
                  Se muestran los primeros 500 errores. Corrige estos y vuelve a validar para ver el resto.
                </p>
              )}
              {agruparPorHoja(reporte.errores).map((grupo) => (
                <section key={grupo.hoja} data-testid="import-errores-hoja" className="rounded-inner border border-border p-2">
                  <h4 className="px-2 pt-1 text-[13px] font-semibold text-ink-900">
                    {grupo.hoja}{" "}
                    <span className="font-normal text-ink-500">· {plural(grupo.errores.length, "error", "errores")}</span>
                  </h4>
                  <HallazgoTabla errores={grupo.errores} />
                </section>
              ))}
              <div>
                <Button type="button" variant="outline" size="sm" onClick={descargarReporte}>
                  <Download />
                  Descargar reporte (.csv)
                </Button>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => cambiarApertura(false)} disabled={ocupado}>
              {enviada ? "Cerrar" : "Cancelar"}
            </Button>
            {enviada ? null : propuesta ? (
              propuesta.cambios.length > 0 && (
                <Button type="button" disabled={ocupado} onClick={() => void enviar(false)}>
                  {ocupado && <LoaderCircle className="animate-spin" />}
                  Enviar solicitud de modificación
                </Button>
              )
            ) : validacion ? (
              <Button type="button" disabled={ocupado} onClick={() => void enviar(false)}>
                {ocupado && <LoaderCircle className="animate-spin" />}
                Confirmar importación
              </Button>
            ) : (
              <Button type="button" disabled={!archivo || ocupado} onClick={() => void enviar(true)}>
                {ocupado && <LoaderCircle className="animate-spin" />}
                Validar plantilla
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
