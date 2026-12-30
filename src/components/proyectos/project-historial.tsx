// Historial › Registro de cambios (REQ-AUD-04; rediseño «Historial-propuesta» / «Interacciones-Historial»): los
// movimientos del proyecto agrupados por día (hora de Bogotá), del más reciente al más antiguo. Los movimientos
// conocidos (avances, anulaciones, gastos, solicitudes y versiones) se leen como una frase; el resto conserva la
// lectura por campo de `historial-format`. Filtros por tipo y por persona, sin recargar, y un pliegue de los días
// largos. Solo lectura: el libro es append-only.

"use client";

import { useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import { LoaderCircle, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { HelpHint } from "@/components/ui/help-hint";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/ui/status-chip";
import { ACCION_AUDITORIA_META, etiquetaEntidadAuditoria } from "@/components/proyectos/project-display";
import { nombresDelProyecto, pasosLegibles, type CambioLegible } from "@/components/proyectos/historial-format";
import { TIPO_MODIFICACION_LABEL } from "@/components/proyectos/modificacion-form";
import { claveDia, hora, tituloDia } from "@/components/proyectos/ficha/historial/fechas";
import {
  contextoDeEntradas,
  describirEntrada,
  iniciales,
  tipoDeEntrada,
  type ContextoFrases,
  type Frase,
  type TipoMovimiento,
} from "@/components/proyectos/ficha/historial/registro-frases";
import { EmptyBlock, SELECT_CLASS_LG } from "@/components/proyectos/ui";
import {
  useProjectActivities,
  useProjectAudit,
  useProjectBudget,
  useProjectDeliverables,
  useProjectIndicators,
  type ProjectAuditEntry,
  type ProjectListRow,
} from "@/hooks/projects";
import { FiltroChip } from "@/components/proyectos/ficha/filtro-chip";
import { cn } from "@/lib/utils";

/** Tabs of the ficha the change log can open. */
export type DestinoFicha = "actividades" | "finanzas" | "documentos";

type Filtro = "todo" | Exclude<TipoMovimiento, "otros">;

const FILTROS: readonly { valor: Filtro; etiqueta: string }[] = [
  { valor: "todo", etiqueta: "Todo" },
  { valor: "avances", etiqueta: "Avances" },
  { valor: "gastos", etiqueta: "Gastos" },
  { valor: "anulaciones", etiqueta: "Anulaciones" },
  { valor: "plan", etiqueta: "Cambios del plan" },
];

/** Entries of a day shown before «Ver N cambios más de este día» (the exact number is pending with the PO). */
const POR_DIA = 5;
const SIN_NOMBRE = "Usuario no disponible";

type Fila = { entry: ProjectAuditEntry; cambio: CambioLegible; frase: Frase | null };
type Paso = { key: string; created_at: string; quien: string; filas: Fila[]; tipos: Set<TipoMovimiento> };

const lista = <T,>(valor: unknown): T[] => (Array.isArray(valor) ? (valor as T[]) : []);

export function ProjectHistorial({
  proyecto,
  onIrA,
  onVerVersiones,
  onVerSolicitudes,
}: {
  proyecto: ProjectListRow;
  /** Switches the ficha's tab («Ver actividad», «Ver gasto», «Ver documento»). Without it those links are not shown. */
  onIrA?: (destino: DestinoFicha) => void;
  /** Opens the «Versiones» segment of Historial («Ver versiones»). Without it that link is not shown. */
  onVerVersiones?: () => void;
  /** Opens the «Solicitudes» segment of Historial («Ver solicitudes»). Without it that link is not shown. */
  onVerSolicitudes?: () => void;
}) {
  const query = useProjectAudit(proyecto.id);
  // Names the sentences need; the same queries (and cache) as the Actividades and Finanzas tabs.
  const actividades = useProjectActivities(proyecto.id).data;
  const entregables = useProjectDeliverables(proyecto.id).data;
  const indicadores = useProjectIndicators(proyecto.id).data;
  const presupuesto = useProjectBudget(proyecto.id).data;
  const [filtro, setFiltro] = useState<Filtro>("todo");
  const [persona, setPersona] = useState("");
  const [moreError, setMoreError] = useState<string | null>(null);
  // Defensive `?? []`: older test harnesses mock a flat `data` for this hook.
  const entradas = useMemo(
    () => (query.data?.pages ?? []).flatMap((page) => page.historial),
    [query.data],
  );
  const hasMore = query.hasNextPage ?? false;

  async function loadMore() {
    setMoreError(null);
    try {
      await query.fetchNextPage();
    } catch (err) {
      setMoreError(
        err instanceof Error
          ? err.message
          : "No pudimos cargar más movimientos. Inténtalo de nuevo.",
      );
    }
  }

  const ctx = useMemo<ContextoFrases>(
    () =>
      contextoDeEntradas(entradas, {
        actividades: new Map(lista<{ id: string; codigo: string }>(actividades).map((a) => [a.id, a.codigo])),
        entregables: new Map(lista<{ id: string; codigo: string }>(entregables).map((e) => [e.id, e.codigo])),
        indicadores: new Map(lista<{ id: string; codigo: string }>(indicadores).map((i) => [i.id, i.codigo])),
        rubros: new Map(
          lista<{ rubro_id: string; codigo: string | null; nombre: string }>(presupuesto?.rubros).map((r) => [
            r.rubro_id,
            { codigo: r.codigo, nombre: r.nombre },
          ]),
        ),
        tiposModificacion: TIPO_MODIFICACION_LABEL,
      }),
    [entradas, actividades, entregables, indicadores, presupuesto],
  );

  const pasos = useMemo<Paso[]>(() => {
    const nombres = nombresDelProyecto(proyecto);
    for (const entrada of entradas) {
      for (const [id, nombre] of Object.entries(entrada.nombres_usuarios ?? {})) nombres.set(id, nombre);
    }
    const legibles = pasosLegibles(entradas, nombres);
    return legibles
      .map((paso) => {
        const filas = paso.entradas.map(({ entry, cambio }) => ({ entry, cambio, frase: describirEntrada(entry, ctx) }));
        // The sentences first: they say what happened; the field readings detail it.
        filas.sort((a, b) => Number(b.frase !== null) - Number(a.frase !== null));
        return {
          key: paso.key,
          created_at: paso.created_at,
          quien: filas[0]?.entry.usuario_nombre ?? SIN_NOMBRE,
          filas,
          tipos: new Set(filas.map((f) => f.frase?.tipo ?? tipoDeEntrada(f.entry))),
        };
      })
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }, [entradas, proyecto, ctx]);

  const personas = useMemo(() => [...new Set(pasos.map((paso) => paso.quien))].sort((a, b) => a.localeCompare(b)), [pasos]);
  const visibles = pasos.filter(
    (paso) => (persona === "" || paso.quien === persona) && (filtro === "todo" || paso.tipos.has(filtro)),
  );
  const dias = agruparPorDia(visibles);

  return (
    <section data-testid="historial">
      {query.isError ? (
        <p role="alert" className="mt-1.5 text-[13px] text-destructivo">
          {query.error instanceof Error ? query.error.message : "No pudimos cargar el historial. Inténtalo de nuevo."}
        </p>
      ) : query.isLoading ? (
        <HistorialSkeleton />
      ) : pasos.length === 0 ? (
        <EmptyBlock>Sin movimientos registrados.</EmptyBlock>
      ) : (
        <>
          <Filtros
            filtro={filtro}
            onFiltro={setFiltro}
            persona={persona}
            personas={personas}
            onPersona={setPersona}
          />
          {dias.length === 0 ? (
            <EmptyState
              bordered
              className="mt-3 min-h-0 py-5"
              title="No hay movimientos con estos filtros."
              description="Prueba con otro tipo de movimiento u otra persona."
              action={
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFiltro("todo");
                    setPersona("");
                  }}
                >
                  Quitar filtros
                </Button>
              }
            />
          ) : (
            <div className="mt-4 flex flex-col gap-5">
              {dias.map((dia) => (
                <Dia
                  key={dia.clave}
                  clave={dia.clave}
                  pasos={dia.pasos}
                  ctx={ctx}
                  onIrA={onIrA}
                  onVerVersiones={onVerVersiones}
                  onVerSolicitudes={onVerSolicitudes}
                />
              ))}
            </div>
          )}
          {(hasMore || moreError) && (
            <div className="mt-4 flex flex-col items-center gap-2">
              {moreError && (
                <p role="alert" className="text-[12.5px] font-medium text-destructivo">
                  {moreError}
                </p>
              )}
              {hasMore && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={query.isFetchingNextPage}
                  onClick={() => void loadMore()}
                  className="px-4 font-semibold"
                >
                  {query.isFetchingNextPage ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Plus className="size-4" strokeWidth={2} />
                  )}
                  Cargar más
                </Button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function agruparPorDia(pasos: Paso[]): { clave: string; pasos: Paso[] }[] {
  const dias: { clave: string; pasos: Paso[] }[] = [];
  for (const paso of pasos) {
    const clave = claveDia(paso.created_at);
    const ultimo = dias[dias.length - 1];
    if (ultimo?.clave === clave) ultimo.pasos.push(paso);
    else dias.push({ clave, pasos: [paso] });
  }
  return dias;
}

function Filtros({
  filtro,
  onFiltro,
  persona,
  personas,
  onPersona,
}: {
  filtro: Filtro;
  onFiltro: (filtro: Filtro) => void;
  persona: string;
  personas: string[];
  onPersona: (persona: string) => void;
}) {
  const id = useId();
  return (
    // T10 H3: on phones Mostrar, its chips, then Persona at full width (the prototype order); one row from `md`.
    <div className="flex flex-col gap-2 md:flex-row md:items-center md:gap-3">
      <span id={`${id}-mostrar`} className="text-[11.5px] font-semibold tracking-[0.06em] text-ink-600 uppercase">
        Mostrar
        <span aria-hidden="true" className="hidden md:inline">
          :
        </span>
      </span>
      <div
        role="group"
        aria-labelledby={`${id}-mostrar`}
        className="no-scrollbar flex gap-2 overflow-x-auto md:flex-1 md:flex-wrap md:overflow-visible"
      >
        {FILTROS.map((f) => (
          <FiltroChip key={f.valor} activo={filtro === f.valor} onClick={() => onFiltro(f.valor)}>
            {f.etiqueta}
          </FiltroChip>
        ))}
      </div>
      <label className="flex items-center gap-1.5 text-[13.5px] text-ink-700">
        <span>
          Persona
          <span aria-hidden="true">:</span>
        </span>
        <select
          value={persona}
          onChange={(event) => onPersona(event.target.value)}
          className={cn(SELECT_CLASS_LG, "min-w-0 flex-1 md:flex-none")}
        >
          <option value="">todas</option>
          {personas.map((nombre) => (
            <option key={nombre} value={nombre}>
              {nombre}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function Dia({
  clave,
  pasos,
  ctx,
  onIrA,
  onVerVersiones,
  onVerSolicitudes,
}: {
  clave: string;
  pasos: Paso[];
  ctx: ContextoFrases;
  onIrA?: (destino: DestinoFicha) => void;
  onVerVersiones?: () => void;
  onVerSolicitudes?: () => void;
}) {
  const id = useId();
  const [abierto, setAbierto] = useState(false);
  const primeraNueva = useRef<HTMLLIElement>(null);
  const enfocar = useRef(false);
  const ocultos = pasos.length - POR_DIA;
  const mostrados = abierto || ocultos <= 0 ? pasos : pasos.slice(0, POR_DIA);

  useEffect(() => {
    if (abierto && enfocar.current) {
      enfocar.current = false;
      primeraNueva.current?.focus();
    }
  }, [abierto]);

  return (
    <section data-testid="historial-dia" aria-labelledby={`${id}-titulo`}>
      <h4 id={`${id}-titulo`} className="text-[13px] font-bold text-ink-900">
        {tituloDia(pasos[0].created_at)}
      </h4>
      <div className="surface-tile mt-1.5 px-3 py-1 sm:px-4">
        <ol id={`${id}-lista`} className="flex flex-col divide-y divide-border" data-dia={clave}>
          {mostrados.map((paso, indice) => (
            <PasoRegistro
              key={paso.key}
              paso={paso}
              ctx={ctx}
              onIrA={onIrA}
              onVerVersiones={onVerVersiones}
              onVerSolicitudes={onVerSolicitudes}
              refEntrada={indice === POR_DIA ? primeraNueva : undefined}
            />
          ))}
        </ol>
        {ocultos > 0 && (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="mb-1 px-0 underline"
            aria-expanded={abierto}
            aria-controls={`${id}-lista`}
            onClick={() => {
              enfocar.current = !abierto;
              setAbierto(!abierto);
            }}
          >
            {abierto ? "Ver menos" : `Ver ${ocultos} ${ocultos === 1 ? "cambio" : "cambios"} más de este día`}
          </Button>
        )}
      </div>
    </section>
  );
}

function PasoRegistro({
  paso,
  ctx,
  onIrA,
  onVerVersiones,
  onVerSolicitudes,
  refEntrada,
}: {
  paso: Paso;
  ctx: ContextoFrases;
  onIrA?: (destino: DestinoFicha) => void;
  onVerVersiones?: () => void;
  onVerSolicitudes?: () => void;
  refEntrada?: Ref<HTMLLIElement>;
}) {
  const [primera, ...resto] = paso.filas;
  const actividad = paso.filas
    .map((f) => (f.frase?.actividadId ? ctx.actividades.get(f.frase.actividadId) : undefined))
    .find(Boolean);
  const gastoId = paso.filas.map((f) => f.frase?.gastoId).find(Boolean);
  const gasto = gastoId ? (ctx.gastos.get(gastoId) ?? "") : null;
  // A deleted document is no longer in Documentos: only an upload has something to open.
  const hayDocumento = paso.filas.some((f) => f.frase?.documentoId && f.frase.tipo !== "anulaciones");
  // Approving a request writes the request and the new version in one batch: that step opens both segments.
  const subs = new Set(paso.filas.map((f) => f.frase?.sub));
  const verVersiones = subs.has("versiones") ? onVerVersiones : undefined;
  const verSolicitudes = subs.has("solicitudes") ? onVerSolicitudes : undefined;
  const hayEnlaces =
    Boolean(onIrA && (actividad || gasto !== null || hayDocumento)) || Boolean(verVersiones) || Boolean(verSolicitudes);

  return (
    <li
      ref={refEntrada}
      tabIndex={-1}
      data-testid="historial-paso"
      className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 gap-y-0.5 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[4.5rem_2rem_minmax(0,1fr)]"
    >
      <time
        dateTime={paso.created_at}
        className="col-start-2 row-start-1 text-[11px] text-ink-500 tabular-nums sm:col-start-1 sm:pt-1.5"
      >
        {hora(paso.created_at)}
      </time>
      <span
        aria-hidden="true"
        className="col-start-1 row-span-2 row-start-1 grid size-8 place-items-center rounded-full bg-ink-100 text-[11px] font-bold text-ink-700 sm:col-start-2 sm:row-span-1"
      >
        {iniciales(paso.quien)}
      </span>
      <div className="col-start-2 row-start-2 min-w-0 sm:col-start-3 sm:row-start-1">
        <p className="text-[13px] leading-snug text-ink-800">
          <b className="font-semibold text-ink-950">{paso.quien}</b>
          {primera.frase && (
            <>
              {" "}
              {primera.frase.predicado} <Etiqueta frase={primera.frase} />
            </>
          )}
        </p>
        {primera.frase ? <Detalle frase={primera.frase} /> : <LecturaPorCampo fila={primera} />}
        {resto.map((fila) =>
          fila.frase ? (
            <div key={fila.entry.id} className="mt-1.5">
              <p className="text-[13px] leading-snug text-ink-800">
                {mayuscula(fila.frase.predicado)} <Etiqueta frase={fila.frase} />
              </p>
              <Detalle frase={fila.frase} />
            </div>
          ) : (
            <LecturaPorCampo key={fila.entry.id} fila={fila} />
          ),
        )}
        {hayEnlaces && (
          <div className="mt-1 flex flex-wrap gap-x-4">
            {onIrA && actividad && (
              <Button type="button" variant="link" size="xs" className="px-0 underline" onClick={() => onIrA("actividades")}>
                Ver actividad {actividad}
              </Button>
            )}
            {onIrA && gasto !== null && (
              // «Ver gasto», as in the prototype; the invoice number stays in its accessible name.
              <Button
                type="button"
                variant="link"
                size="xs"
                className="px-0 underline"
                aria-label={gasto ? `Ver gasto ${gasto}` : undefined}
                onClick={() => onIrA("finanzas")}
              >
                Ver gasto
              </Button>
            )}
            {onIrA && hayDocumento && (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="px-0 underline"
                onClick={() => onIrA("documentos")}
              >
                Ver documento
              </Button>
            )}
            {verVersiones && (
              <Button type="button" variant="link" size="xs" className="px-0 underline" onClick={verVersiones}>
                Ver versiones
              </Button>
            )}
            {verSolicitudes && (
              <Button type="button" variant="link" size="xs" className="px-0 underline" onClick={verSolicitudes}>
                Ver solicitudes
              </Button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

const mayuscula = (texto: string) => `${texto.charAt(0).toUpperCase()}${texto.slice(1)}`;

function Etiqueta({ frase }: { frase: Frase }) {
  return (
    <StatusChip dot={false} tone={frase.tono} className="align-middle">
      {frase.etiqueta}
    </StatusChip>
  );
}

function Detalle({ frase }: { frase: Frase }) {
  return (
    <>
      {frase.cita && <p className="mt-0.5 text-[12.5px] text-ink-600">«{frase.cita}»</p>}
      {frase.tipo === "anulaciones" && !frase.documentoId && (
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-[12.5px] text-ink-600">
          <span>
            {frase.motivoAnulacion && `Motivo: «${frase.motivoAnulacion}» `}
            Ya no cuenta para el avance.
          </span>
          <HelpHint label="Reporte anulado" className="after:-inset-3">
            Un reporte anulado deja de contar para el avance, pero queda en el registro con su motivo.
          </HelpHint>
        </p>
      )}
      {frase.nota && <p className="mt-0.5 text-[12.5px] text-ink-600">{frase.nota}</p>}
    </>
  );
}

/** A movement without a sentence: its action, its entity and the field that changed, «antes → después». */
function LecturaPorCampo({ fila }: { fila: Fila }) {
  const { anterior, nuevo, campo } = fila.cambio;
  return (
    <div className="mt-1 flex flex-col gap-0.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <StatusChip dot={false} tone="neutro">{ACCION_AUDITORIA_META[fila.entry.accion]}</StatusChip>
        <span className="text-[11.5px] font-semibold text-ink-600">{etiquetaEntidadAuditoria(fila.entry.entidad)}</span>
      </div>
      <p className="text-[12.5px] leading-snug break-words text-ink-800">
        {campo && <span className="font-semibold">{campo}: </span>}
        {anterior && <span className="text-ink-500">{anterior}</span>}
        {anterior && nuevo && <span className="text-ink-500"> → </span>}
        {nuevo && <span>{nuevo}</span>}
      </p>
    </div>
  );
}

function HistorialSkeleton() {
  return (
    <div className="mt-2 space-y-2">
      {Array.from({ length: 3 }).map((_, i) => (
        <Skeleton key={i} data-testid="historial-cargando" className="h-14 w-full rounded-[14px]" />
      ))}
    </div>
  );
}
