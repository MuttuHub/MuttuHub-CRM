// Plantilla Excel del proyecto (S7 U6): descarga la plantilla precargada e
// importa la diligenciada en dos pasos — validar (no escribe) y confirmar. Los
// errores se muestran agrupados por hoja y se pueden bajar como CSV armado en el
// navegador (nunca `exceljs` en el bundle del cliente). Visibilidad solo de
// comodidad: la autoridad es la API (403 a otros roles, 409 fuera de BORRADOR).

"use client";

import { useId, useState } from "react";
import { Download, FileSpreadsheet, LoaderCircle, Upload } from "lucide-react";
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
import { InlineError } from "@/components/proyectos/ui";
import {
  ImportReportError,
  downloadProjectTemplate,
  saveBlobAs,
  useImportTemplate,
  type ImportFusion,
  type ImportResumen,
  type ImportValidacion,
  type ProjectListRow,
} from "@/hooks/projects";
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
  const [descargando, setDescargando] = useState(false);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [archivoError, setArchivoError] = useState<string | null>(null);
  const [validacion, setValidacion] = useState<ImportValidacion | null>(null);
  const [reporte, setReporte] = useState<ReportePlantilla | null>(null);
  const [error, setError] = useState<string | null>(null);

  function limpiarResultado() {
    setValidacion(null);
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
      if (resultado.importado) {
        cambiarApertura(false);
      } else {
        setValidacion(resultado);
      }
    } catch (err) {
      if (err instanceof ImportReportError) setReporte(err.reporte);
      else setError(errorMessage(err, "No pudimos importar la plantilla. Inténtalo de nuevo."));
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
            Importar plantilla
          </Button>
          {/* U7: same state and same explanation as the button inside the dialog. */}
          {sinFechas && <p className="w-full text-[12.5px] text-ink-600">{SIN_FECHAS}</p>}
        </>
      )}

      <Dialog open={open} onOpenChange={cambiarApertura}>
        <DialogContent className="sm:max-w-[min(860px,calc(100%-2rem))]">
          <DialogHeader>
            <DialogTitle>
              Importar plantilla de proyecto
            </DialogTitle>
            <DialogDescription>
              Actualiza el borrador por código (OE1, A1.1, rubro): lo que tiene el mismo código se sobrescribe, lo nuevo
              se agrega y lo que el Excel no trae se conserva tal cual. En la hoja «2. Proyecto», una celda vacía conserva
              el valor actual. Los gastos, avances, soportes y la bitácora nunca se tocan. La programación se edita en la
              web. Si hay errores, no se escribe nada.
            </DialogDescription>
          </DialogHeader>

          <div data-testid="import-paso-plantilla" className="flex flex-wrap items-center gap-2 surface-inner p-3">
            <p className="text-[13px] text-ink-700">¿Aún no tienes la plantilla?</p>
            <HelpHint label="Plantilla de Excel">
              Descarga la plantilla (viene con lo que ya tiene el proyecto), edítala y súbela. Si hay errores, ves la lista y no se guarda nada.
            </HelpHint>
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
              {validacion.advertencias.length > 0 && (
                <div data-testid="import-advertencias" className="text-[12.5px] text-ink-600">
                  <p className="font-semibold">
                    {plural(validacion.advertencias.length, "advertencia", "advertencias")} (no bloquean la importación)
                  </p>
                  <ul className="list-disc pl-5">
                    {validacion.advertencias.map((advertencia, indice) => (
                      <li key={`${advertencia.hoja}-${advertencia.fila}-${indice}`}>
                        {advertencia.hoja}
                        {advertencia.fila !== null ? `, fila ${advertencia.fila}` : ""}: {advertencia.mensaje}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {reporte && (
            <div data-testid="import-errores" className="flex flex-col gap-3">
              <div role="alert" className="rounded-12 border border-destructivo/25 bg-destructivo-bg px-4 py-3 text-[13px] font-medium text-destructivo">
                La plantilla tiene {plural(reporte.errores.length, "error", "errores")}. No se importó nada: corrígelos y
                vuelve a validar.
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
              Cancelar
            </Button>
            {validacion ? (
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
