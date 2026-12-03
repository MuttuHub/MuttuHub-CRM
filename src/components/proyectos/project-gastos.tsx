// Sección "Gastos" de la ficha (S6 U6): lista de gastos con totales por estado, registro
// (gestores y COORDINADOR integrante, solo EN_EJECUCION) y soportes. El número de
// identificación del tercero y los soportes llegan SOLO si la API los envía (RNF-03): aquí se
// pintan si vienen y nunca se piden por otro camino. La API es la autoridad de cada permiso.
// AJ-08: no hay aprobación. Todo gasto registrado ya cuenta como ejecutado; los filtros se quedan con Todos,
// Registrado y Anulado, y la única acción es Anular (con motivo), que no borra la fila.

"use client";

import { CaptureSurface, useIsMobile } from "@/components/proyectos/capture-surface";
import { useState } from "react";
import { Paperclip, Plus, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StatusChip } from "@/components/ui/status-chip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { VoidControl, errorMessage } from "@/components/proyectos/estructura-ui";
import { AvisoSoloConsulta, EmptyBlock, InlineError, SectionHeader } from "@/components/proyectos/ui";
import { GASTOS_ERROR, GastosResumen } from "@/components/proyectos/gastos-kpis";
import { EditarGastoDialog } from "@/components/proyectos/editar-gasto-dialog";
import { GastoForm, TIPO_SOPORTE_LABELS } from "@/components/proyectos/gasto-form";
import { GastosImportDialog } from "@/components/proyectos/gastos-import-dialog";
import { AdjuntarSoporte, MAX_SOPORTES_POR_GASTO } from "@/components/proyectos/gasto-soportes";
import {
  AvisosGasto,
  lineaRegistro,
  nombreRubro,
  textoIva,
  usePermisosGastos,
} from "@/components/proyectos/ficha/finanzas/gastos-comun";
import { Skeleton } from "@/components/ui/skeleton";
import { formatFechaCalendario } from "@/components/proyectos/project-display";
import {
  downloadExpenseSoporte,
  useProjectBudget,
  useProjectExpenses,
  useVoidExpense,
  type ProjectBudgetLinea,
  type ProjectExpense,
  type ProjectExpenseEstado,
  type ProjectListRow,
} from "@/hooks/projects";
import type { UiTone } from "@/lib/catalogs";
import { cuentaComoEjecutado, esObservado } from "@/lib/proyectos/gastos";
import { formatCOP, sumCents, toCents } from "@/lib/proyectos/money";
import { FiltroChip } from "@/components/proyectos/ficha/filtro-chip";

// AJ-08: a legacy VALIDADO row reads «Registrado», because approval no longer exists on screen. RECHAZADO keeps its
// own label until the data task of D2 turns those rows into ANULADO.
const ESTADO_GASTO_META: Record<ProjectExpenseEstado, { label: string; tone: UiTone }> = {
  REGISTRADO: { label: "Registrado", tone: "info" },
  VALIDADO: { label: "Registrado", tone: "info" },
  RECHAZADO: { label: "Rechazado", tone: "destructivo" },
  ANULADO: { label: "Anulado", tone: "neutro" },
};

type Filtro = "TODOS" | "REGISTRADO" | "ANULADO";

const FILTRO_LABEL: Record<Filtro, string> = {
  TODOS: "Todos",
  REGISTRADO: "Registrado",
  ANULADO: "Anulado",
};

/** AJ-08: «Registrado» is every expense that counts as executed, legacy VALIDADO rows included. */
function coincide(gasto: ProjectExpense, filtro: Filtro): boolean {
  if (filtro === "TODOS") return true;
  if (filtro === "REGISTRADO") return cuentaComoEjecutado(gasto.estado);
  return gasto.estado === filtro;
}

/** Chips de filtro sobre la lista ya cargada, con conteos. "Anulado" solo aparece si hay anulados. */
function FiltrosGasto({
  gastos,
  filtro,
  onChange,
}: {
  gastos: readonly ProjectExpense[];
  filtro: Filtro;
  onChange: (filtro: Filtro) => void;
}) {
  const filtros = (Object.keys(FILTRO_LABEL) as Filtro[]).filter(
    (f) => f !== "ANULADO" || gastos.some((gasto) => gasto.estado === "ANULADO"),
  );
  return (
    <div role="group" aria-label="Filtrar gastos" data-testid="gastos-filtros" className="flex flex-wrap gap-2">
      {filtros.map((f) => (
        <FiltroChip key={f} activo={filtro === f} onClick={() => onChange(f)}>
          {FILTRO_LABEL[f]}
          <span className="font-mono tabular-nums opacity-80">{gastos.filter((gasto) => coincide(gasto, f)).length}</span>
        </FiltroChip>
      ))}
    </div>
  );
}

export function ProjectGastos({ proyecto }: { proyecto: ProjectListRow }) {
  const query = useProjectExpenses(proyecto.id);
  const budgetQuery = useProjectBudget(proyecto.id);
  const permisos = usePermisosGastos(proyecto);
  const [registrando, setRegistrando] = useState(false);
  const [corrigiendo, setCorrigiendo] = useState<ProjectExpense | null>(null);
  const [filtro, setFiltro] = useState<Filtro>("TODOS");
  const { puedeRegistrar, soloConsulta } = permisos;

  const gastos = query.data?.gastos ?? [];
  const visibles = gastos.filter((gasto) => coincide(gasto, filtro));

  return (
    <section data-testid="gastos">
      <SectionHeader icon={<Receipt className="size-3.5" strokeWidth={2} />}>Gastos</SectionHeader>

      {query.isError ? (
        <InlineError className="mt-2" message={errorMessage(query.error, GASTOS_ERROR)} />
      ) : !query.data ? (
        <Skeleton className="mt-2 h-24 w-full rounded-[14px]" />
      ) : (
        <>
          <GastosResumen data={query.data} />
          {soloConsulta && <AvisoSoloConsulta className="mt-2" />}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {gastos.length > 0 ? <FiltrosGasto gastos={gastos} filtro={filtro} onChange={setFiltro} /> : <span />}
            {puedeRegistrar && !registrando && (
              <div className="flex flex-wrap items-center gap-2">
                <GastosImportDialog proyectoId={proyecto.id} />
                <Button type="button" variant="outline" size="sm" onClick={() => setRegistrando(true)}>
                  <Plus className="size-3.5" />
                  Registrar gasto
                </Button>
              </div>
            )}
          </div>

          {puedeRegistrar && registrando && (
            <CaptureSurface title="Registrar gasto" onClose={() => setRegistrando(false)}>
              <GastoForm
                proyecto={proyecto}
                rubros={budgetQuery.data?.rubros ?? []}
                lineas={budgetQuery.data?.lineas ?? []}
                onDone={() => setRegistrando(false)}
              />
            </CaptureSurface>
          )}

          <div data-testid="gastos-lista" className="mt-2">
            {gastos.length === 0 ? (
              <EmptyBlock>Aún no hay gastos registrados.</EmptyBlock>
            ) : visibles.length === 0 ? (
              <EmptyBlock>No hay gastos con este filtro.</EmptyBlock>
            ) : (
              <GastosListado
                proyectoId={proyecto.id}
                gastos={visibles}
                permisos={permisos}
                onCorregir={setCorrigiendo}
                actividadDeLinea={actividadDeLinea(budgetQuery.data?.lineas ?? [])}
              />
            )}
          </div>

          {corrigiendo && (
            <EditarGastoDialog
              proyecto={proyecto}
              gasto={corrigiendo}
              rubros={budgetQuery.data?.rubros ?? []}
              lineas={budgetQuery.data?.lineas ?? []}
              open
              onOpenChange={(abierto) => {
                if (!abierto) setCorrigiendo(null);
              }}
            />
          )}
        </>
      )}
    </section>
  );
}

type Permisos = ReturnType<typeof usePermisosGastos>;

/**
 * S2/T6: la API admite la corrección del autor sobre su propio gasto y la del Gestor sobre cualquiera, solo con el
 * proyecto EN_EJECUCION y el gasto REGISTRADO o RECHAZADO. La API sigue siendo la autoridad de cada permiso.
 */
/** S2/T6 + D2: an annulled expense stays annulled but a manager may still fix its data (with a motive). */
function puedeCorregir(gasto: ProjectExpense, permisos: Permisos): boolean {
  const editable =
    gasto.estado === "REGISTRADO" || gasto.estado === "RECHAZADO" || (gasto.estado === "ANULADO" && permisos.esGestor);
  const alcanza =
    gasto.estado === "ANULADO" ? permisos.esGestor : permisos.esGestor || gasto.registrado_por_id === permisos.usuarioId;
  return editable && permisos.puedeRegistrar && alcanza;
}

type FilaProps = {
  proyectoId: string;
  gasto: ProjectExpense;
  permisos: Permisos;
  onCorregir: (gasto: ProjectExpense) => void;
  /** EV-05: the activity code of each budget line, to show where each line of a split invoice went. */
  actividadDeLinea: ReadonlyMap<string, string>;
};

function actividadDeLinea(lineas: readonly ProjectBudgetLinea[]): ReadonlyMap<string, string> {
  return new Map(
    lineas.flatMap((linea) => (linea.actividad_codigo ? [[linea.linea_id, linea.actividad_codigo] as const] : [])),
  );
}

/** Debajo de `md` el libro se vuelve una lista de tarjetas (misma convención que el Portafolio). */
function GastosListado({
  proyectoId,
  gastos,
  permisos,
  onCorregir,
  actividadDeLinea,
}: {
  proyectoId: string;
  gastos: readonly ProjectExpense[];
  permisos: Permisos;
  onCorregir: (gasto: ProjectExpense) => void;
  actividadDeLinea: ReadonlyMap<string, string>;
}) {
  const mobile = useIsMobile();
  // La columna de acciones también aparece si alguna fila es corregible por su autor, no solo para el Gestor.
  const conAcciones = permisos.esGestor || gastos.some((gasto) => puedeCorregir(gasto, permisos));
  if (mobile) {
    return (
      <ul data-testid="gastos-cards" className="flex flex-col gap-2">
        {gastos.map((gasto) => (
          <GastoTarjeta
            key={gasto.id}
            proyectoId={proyectoId}
            gasto={gasto}
            permisos={permisos}
            onCorregir={onCorregir}
            actividadDeLinea={actividadDeLinea}
          />
        ))}
      </ul>
    );
  }
  return (
    <div className="surface overflow-x-auto">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Gasto</TableHead>
            <TableHead>Rubro</TableHead>
            <TableHead>Periodo</TableHead>
            <TableHead numeric>Total</TableHead>
            <TableHead>Estado</TableHead>
            <TableHead>Soporte</TableHead>
            {conAcciones && <TableHead>Acción</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {gastos.map((gasto) => (
            <GastoFila
              key={gasto.id}
              proyectoId={proyectoId}
              gasto={gasto}
              permisos={permisos}
              onCorregir={onCorregir}
              conAcciones={conAcciones}
              actividadDeLinea={actividadDeLinea}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Descarga de un soporte por URL firmada; el error se muestra en línea. */
function useVerSoporte(proyectoId: string, gastoId: string) {
  const [error, setError] = useState<string | null>(null);
  async function ver(soporteId: string) {
    setError(null);
    try {
      await downloadExpenseSoporte(proyectoId, gastoId, soporteId);
    } catch (e) {
      setError(errorMessage(e, "No pudimos abrir el soporte. Inténtalo de nuevo."));
    }
  }
  return { error, ver };
}

/** `2026-10-09` -> `09/10/26` (compacto para la tabla; la fecha completa va en el `title`). */
function fechaCorta(iso: string): string {
  const [anio, mes, dia] = iso.slice(0, 10).split("-");
  return anio && mes && dia ? `${dia}/${mes}/${anio.slice(2)}` : iso;
}

/**
 * Acciones de la fila: Corregir (S2/T6) para el autor o el Gestor mientras el gasto sea editable, y Anular (AJ-08)
 * para el Gestor sobre todo gasto que cuenta como ejecutado. La API es la autoridad de ambas.
 */
function AccionesGasto({ proyectoId, gasto, permisos, onCorregir }: FilaProps) {
  const anular = useVoidExpense();
  const corregir = puedeCorregir(gasto, permisos);
  const puedeAnular = permisos.esGestor && cuentaComoEjecutado(gasto.estado);
  if (!corregir && !puedeAnular) return null;
  return (
    <div className="flex flex-col items-start gap-1">
      {corregir && (
        <Button type="button" variant="ghost" size="sm" onClick={() => onCorregir(gasto)}>
          Corregir
        </Button>
      )}
      {puedeAnular && (
        <VoidControl
          nombre={`gasto ${gasto.numero_documento}`}
          pending={anular.isPending}
          error={anular.isError ? errorMessage(anular.error, "No pudimos anular el gasto. Inténtalo de nuevo.") : null}
          onConfirm={(motivo) => anular.mutate({ projectId: proyectoId, id: gasto.id, motivo })}
        />
      )}
    </div>
  );
}

/** Un botón por soporte, o "Sin soporte"; sin acceso a soportes (RNF-03) no se dice nada. */
function SoporteGasto({
  proyectoId,
  gasto,
  permisos,
  onVer,
}: Pick<FilaProps, "proyectoId" | "gasto" | "permisos"> & { onVer: (soporteId: string) => void }) {
  if (!gasto.soportes) return <span className="text-ink-500">—</span>;
  // S2: el soporte de un gasto importado viene aparte. Lo adjunta cualquier miembro del proyecto (decisión de la PO,
  // docs/informe-pendientes-2026-11-27.md §7, punto 2), no solo quien lo registró, mientras sea editable.
  const puedeAdjuntar =
    permisos.puedeRegistrar &&
    (gasto.estado === "REGISTRADO" || gasto.estado === "RECHAZADO") &&
    gasto.soportes.length < MAX_SOPORTES_POR_GASTO;
  return (
    <div className="flex flex-col items-start gap-1">
      {gasto.soportes.length === 0 && <StatusChip dot={false} tone="alerta">Sin soporte</StatusChip>}
      {gasto.soportes.map((soporte) => (
        <Button
          key={soporte.id}
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Ver soporte ${soporte.nombre}`}
          onClick={() => onVer(soporte.id)}
        >
          <Paperclip />
          <span className="max-w-[96px] truncate">{soporte.nombre}</span>
        </Button>
      ))}
      {puedeAdjuntar && <AdjuntarSoporte projectId={proyectoId} gastoId={gasto.id} />}
    </div>
  );
}

function EstadoGasto({ gasto }: { gasto: ProjectExpense }) {
  const meta = ESTADO_GASTO_META[gasto.estado];
  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusChip dot={false} tone={meta.tone}>{meta.label}</StatusChip>
        <AvisosGasto gasto={gasto} conCuentaEn={false} />
      </div>
      {gasto.estado === "RECHAZADO" && gasto.motivo_rechazo && (
        <p className="text-[12px] text-destructivo">Rechazado: {gasto.motivo_rechazo}</p>
      )}
      {gasto.estado === "ANULADO" && gasto.motivo_anulacion && (
        <p className="text-[12px] text-ink-600">Anulado: {gasto.motivo_anulacion}</p>
      )}
    </div>
  );
}

/** AJ-05: the period was edited away from the month of the document date. The change is in the audit ledger. */
function PeriodoModificado({ gasto, className }: { gasto: ProjectExpense; className?: string }) {
  if (!gasto.periodo_modificado) return null;
  return (
    <span title={`Periodo ${gasto.periodo}`} className={`font-sans text-[11.5px] text-ink-600 ${className ?? ""}`}>
      Periodo modificado
    </span>
  );
}

/**
 * S9/T14.2-B2: una factura repartida se consulta como un solo documento: aquí se dice en cuántas líneas va, su
 * total (la suma de esas líneas) y, línea por línea, la actividad, el rubro y el valor que le tocó (EV-05: «la
 * factura de $1.000.000 queda con $350.000 en la actividad 1.2 y $650.000 en la 1.3»). Una factura de una sola
 * línea no lleva marca alguna: se pinta como siempre.
 */
function RepartoDeFactura({
  gasto,
  actividadDeLinea,
  className,
}: {
  gasto: ProjectExpense;
  actividadDeLinea: ReadonlyMap<string, string>;
  className?: string;
}) {
  const repartos = gasto.repartos ?? [];
  if (repartos.length <= 1) return null;
  const total = sumCents(repartos.map((reparto) => toCents(reparto.valor)));
  return (
    <div className={className}>
      <span data-testid="gasto-distribuido" className="block">
        {`Distribuida en ${repartos.length} líneas · ${formatCOP(total)}`}
      </span>
      <ul data-testid="gasto-reparto" className="mt-0.5 flex flex-col">
        {repartos.map((reparto) => (
          <li key={reparto.linea_id} data-testid="gasto-reparto-linea">
            {[
              // A legacy line has no activity; one whose code is not loaded yet shows «…», never «Sin actividad».
              reparto.actividad_id === null ? "Sin actividad" : (actividadDeLinea.get(reparto.linea_id) ?? "…"),
              `${reparto.rubro.codigo ? `${reparto.rubro.codigo} ` : ""}${reparto.rubro.nombre}`,
              formatCOP(toCents(reparto.valor)),
              // EV-05: the line's IVA, when the invoice has IVA.
              ...(toCents(reparto.iva ?? "0") > BigInt(0) ? [`IVA ${formatCOP(toCents(reparto.iva))}`] : []),
            ].join(" · ")}
          </li>
        ))}
      </ul>
    </div>
  );
}

function GastoFila({ conAcciones, ...props }: FilaProps & { conAcciones: boolean }) {
  const { proyectoId, gasto, permisos } = props;
  const { error, ver } = useVerSoporte(proyectoId, gasto.id);
  const identificacion = [gasto.tercero_tipo_id, gasto.tercero_numero_id].filter(Boolean).join(" ");
  return (
    <TableRow
      data-testid="gasto-fila"
      data-observado={esObservado(gasto) ? "true" : undefined}
      className={esObservado(gasto) ? "bg-alerta-bg/40" : undefined}
    >
      <TableCell className="min-w-[200px] align-top whitespace-normal">
        <p className="text-[13px] font-semibold text-ink-950">{gasto.tercero_nombre}</p>
        <p className="text-[12px] text-ink-600">
          <span title={formatFechaCalendario(gasto.fecha_documento)}>
            {lineaRegistro(gasto, permisos.nombreDe(gasto.registrado_por_id), fechaCorta(gasto.fecha_documento))}
          </span>
        </p>
        <p className="text-[12px] text-ink-600">
          {[TIPO_SOPORTE_LABELS[gasto.tipo_soporte], identificacion].filter(Boolean).join(" · ")}
        </p>
        <p className="text-[12px] text-ink-700">{gasto.descripcion}</p>
      </TableCell>
      <TableCell className="min-w-[120px] align-top whitespace-normal text-[13px] text-ink-900">
        {nombreRubro(gasto.rubro)}
        <RepartoDeFactura gasto={gasto} actividadDeLinea={props.actividadDeLinea} className="block text-[11.5px] text-ink-600" />
      </TableCell>
      <TableCell className="align-top font-mono text-[12.5px] text-ink-700">
        <span title="Periodo contable">{gasto.periodo}</span>
        <PeriodoModificado gasto={gasto} className="block" />
      </TableCell>
      <TableCell numeric className="align-top font-mono text-[13px] font-semibold text-ink-900">
        <span>{formatCOP(toCents(gasto.valor))}</span>
        <span className="block text-[11.5px] font-normal text-ink-600">{textoIva(gasto)}</span>
      </TableCell>
      <TableCell className="min-w-[130px] align-top whitespace-normal">
        <EstadoGasto gasto={gasto} />
      </TableCell>
      <TableCell className="align-top whitespace-normal">
        <SoporteGasto proyectoId={proyectoId} gasto={gasto} permisos={permisos} onVer={(id) => void ver(id)} />
        <InlineError message={error} />
      </TableCell>
      {conAcciones && (
        <TableCell className="align-top whitespace-normal">
          <AccionesGasto {...props} />
        </TableCell>
      )}
    </TableRow>
  );
}

function GastoTarjeta(props: FilaProps) {
  const { proyectoId, gasto, permisos } = props;
  const { error, ver } = useVerSoporte(proyectoId, gasto.id);
  const identificacion = [gasto.tercero_tipo_id, gasto.tercero_numero_id].filter(Boolean).join(" ");
  return (
    <li data-testid="gasto-fila" className="surface-inner flex flex-col gap-1.5 p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <EstadoGasto gasto={gasto} />
        <span className="flex flex-col items-end">
          <span className="font-mono text-[13px] font-semibold text-ink-900 tabular-nums">
            {formatCOP(toCents(gasto.valor))}
          </span>
          <span className="text-[11.5px] text-ink-600">{textoIva(gasto)}</span>
        </span>
      </div>
      <p className="text-[13px] text-ink-900">
        <span className="font-semibold">{nombreRubro(gasto.rubro)}</span>
        {" — "}
        {gasto.descripcion}
      </p>
      <RepartoDeFactura gasto={gasto} actividadDeLinea={props.actividadDeLinea} className="text-[11.5px] text-ink-600" />
      <p className="text-[12px] text-ink-600">
        {[
          gasto.tercero_nombre,
          identificacion,
          `${TIPO_SOPORTE_LABELS[gasto.tipo_soporte]} ${gasto.numero_documento}`,
          formatFechaCalendario(gasto.fecha_documento),
          `Periodo ${gasto.periodo}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <PeriodoModificado gasto={gasto} />
      <SoporteGasto proyectoId={proyectoId} gasto={gasto} permisos={permisos} onVer={(id) => void ver(id)} />
      <InlineError message={error} />
      <AccionesGasto {...props} />
    </li>
  );
}
