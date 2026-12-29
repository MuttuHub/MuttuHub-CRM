// Sección "Ejecución técnica" de la ficha (S4 U6). Solo lectura: resumen con el
// semáforo que calcula el servidor y, por actividad, su avance con los
// entregables (meta, contado y avances pendientes de soporte). En BORRADOR el
// proyecto aún no tiene línea base, así que solo se explica, sin leer nada.

"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, ClipboardList, Gauge } from "lucide-react";
import { useCurrentUser } from "@/hooks/kanban";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/components/proyectos/estructura-ui";
import { AvisoSoloConsulta, InlineError, MetricRow, SELECT_CLASS, SectionHeader } from "@/components/proyectos/ui";
import { SemaforoChip } from "@/components/proyectos/semaforo-chip";
import { esGestionDelProyecto } from "@/components/proyectos/project-display";
import { EjecucionAvance } from "@/components/proyectos/ejecucion-avance";
import { EjecucionIndicadores } from "@/components/proyectos/ejecucion-indicadores";
import { SemaforoTecnico } from "@/components/proyectos/semaforo-tecnico";
import { AyudaBase, ETIQUETA_BASE, OpcionesBase, datosAl } from "@/components/proyectos/vocabulario-seguimiento";
import { CurveSChart } from "@/components/proyectos/curve-s-chart";
import { NuevaPlaneacion } from "@/components/proyectos/ficha/seguimiento/nueva-planeacion";
import {
  useDeliverableProgress,
  useProjectActivities,
  useProjectCurve,
  useProjectKpis,
  useProjectObjectives,
  useProjectDeliverables,
  useProjectMembers,
  useProjectTechnicalStatus,
  type EstadoActividad,
  type ProjectActivity,
  type ProjectBase,
  type ProjectCurve,
  type ProjectDeliverableProgress,
  type ProjectObjective,
  type ProjectTechnicalStatusV6,
  type ProjectListRow,
} from "@/hooks/projects";
import { formatMillones } from "@/lib/format/millones";
import { GRUPO_GESTION } from "@/lib/proyectos/actividad";
import { toCents } from "@/lib/proyectos/money";
import { PROJECT_MEMBER_ROLES, canManageProjects } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { FiltroChip } from "@/components/proyectos/ficha/filtro-chip";
import { etiquetaObjetivo } from "@/lib/proyectos/objetivo";
import { fechaCalendario } from "@/lib/format/fechas";

const TECNICO_ERROR = "No pudimos cargar el semáforo técnico. Inténtalo de nuevo.";
const ACTIVIDADES_ERROR = "No pudimos cargar las actividades. Inténtalo de nuevo.";
const CURVA_ERROR = "No pudimos cargar la curva S. Inténtalo de nuevo.";

const EJECUCION_BORRADOR_HINT =
  "La ejecución técnica estará disponible cuando el proyecto tenga su línea base aprobada.";

/**
 * `lista` is the execution Lista of the Actividades tab (U4): only the activities, grouped by goal, without the
 * semáforo panel (the header owns it), with the S-curve and the Base selector inside a collapsed "Opciones
 * avanzadas" disclosure. `enfocarId` scrolls to and focuses one activity row (the Tablero card click).
 *
 * `seguimiento` is the v7 "Ficha de seguimiento" tab: the chart, the period/time/budget cards, progress per goal
 * and the activities, without the indicators (they have their own tab: see
 * `ProjectIndicadores`). Beneficiaries are a single project number (M5), not a section. Without it the section keeps all of them.
 */
export function ProjectEjecucion({
  proyecto,
  seguimiento = false,
  lista = false,
  enfocarId = null,
  onSolicitarModificacion,
}: {
  proyecto: ProjectListRow;
  seguimiento?: boolean;
  lista?: boolean;
  enfocarId?: string | null;
  /** «Solicitar modificación» on a finished activity (the ficha opens Historial › Modificaciones). */
  onSolicitarModificacion?: () => void;
}) {
  if (proyecto.estado === "BORRADOR") {
    return (
      <section data-testid="ejecucion">
        {!lista && <EjecucionHeader seguimiento={seguimiento} />}
        <p className="mt-1.5 text-[12.5px] text-ink-500">{EJECUCION_BORRADOR_HINT}</p>
      </section>
    );
  }

  return (
    <section data-testid="ejecucion">
      {!lista && <EjecucionHeader seguimiento={seguimiento} />}
      <EjecucionContent
        proyecto={proyecto}
        seguimiento={seguimiento}
        lista={lista}
        enfocarId={enfocarId}
        onSolicitarModificacion={onSolicitarModificacion}
      />
    </section>
  );
}

/** Collapsed-by-default section: its children mount (and fetch) only once it is opened. */
export function Disclosure({
  titulo,
  testId,
  children,
}: {
  titulo: string;
  testId?: string;
  children: ReactNode;
}) {
  const [abierto, setAbierto] = useState(false);
  const panelId = useId();
  return (
    <div data-testid={testId}>
      <button
        type="button"
        aria-expanded={abierto}
        aria-controls={panelId}
        onClick={() => setAbierto((value) => !value)}
        className="flex min-h-11 items-center gap-1.5 rounded-12 text-[13px] font-semibold text-ink-700 outline-none hover:text-ink-950 focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <ChevronRight className={cn("size-4 transition-transform", abierto && "rotate-90")} strokeWidth={2} />
        {titulo}
      </button>
      {abierto && (
        <div id={panelId} className="mt-1">
          {children}
        </div>
      )}
    </div>
  );
}

function EjecucionHeader({ seguimiento }: { seguimiento: boolean }) {
  return seguimiento ? (
    <SectionHeader icon={<ClipboardList className="size-3.5" strokeWidth={2} />}>Ficha de seguimiento</SectionHeader>
  ) : (
    <SectionHeader icon={<Gauge className="size-3.5" strokeWidth={2} />}>Ejecución técnica</SectionHeader>
  );
}

/**
 * La curva S y, en la ficha de seguimiento, las tarjetas laterales y la «Nueva planeación» (V9), junto a la curva
 * que refleja cada movimiento. Es su propio componente para que la curva solo se lea cuando se monta (en la lista
 * vive dentro de "Opciones avanzadas", plegada).
 */
function CurvaSeccion({
  proyecto,
  base,
  corte,
  seguimiento,
  canWrite,
}: {
  proyecto: ProjectListRow;
  base: ProjectBase;
  corte: string;
  seguimiento: boolean;
  canWrite: boolean;
}) {
  const curvaQuery = useProjectCurve(proyecto.id, base);
  if (!seguimiento) return <CurvaAvance query={curvaQuery} />;
  return (
    <>
      <div className="mt-3 grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <CurvaAvance query={curvaQuery} />
        <SeguimientoLateral proyecto={proyecto} corte={corte} curva={curvaQuery.data ?? null} />
      </div>
      <NuevaPlaneacion proyecto={proyecto} canWrite={canWrite} />
    </>
  );
}

/** Opciones avanzadas de la lista: línea base y corte (por defecto vigente y hoy) y la curva S. */
function OpcionesAvanzadas({
  proyecto,
  base,
  corte,
  canWrite,
  onBaseChange,
}: {
  proyecto: ProjectListRow;
  base: ProjectBase;
  corte: string;
  canWrite: boolean;
  onBaseChange: (base: ProjectBase) => void;
}) {
  return (
    <Disclosure titulo="Opciones avanzadas" testId="ejecucion-avanzadas">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12.5px] text-ink-600">
        <span className="flex items-center gap-1">
          <label className="flex items-center gap-1.5">
            {ETIQUETA_BASE}
            <select
              aria-label={ETIQUETA_BASE}
              value={base}
              onChange={(event) => onBaseChange(event.target.value as ProjectBase)}
              className={SELECT_CLASS}
            >
              <OpcionesBase />
            </select>
          </label>
          <AyudaBase />
        </span>
        <span>{datosAl(fechaCalendario(corte))} (hoy)</span>
      </div>
      <CurvaSeccion proyecto={proyecto} base={base} corte={corte} seguimiento canWrite={canWrite} />
    </Disclosure>
  );
}

/** Curva S (S14 P7): el servidor ya calculó las dos curvas y el corte; aquí solo se montan (D11). */
function CurvaAvance({ query }: { query: ReturnType<typeof useProjectCurve> }) {
  if (query.isError) {
    return <InlineError message={errorMessage(query.error, CURVA_ERROR)} className="mt-2" />;
  }
  if (!query.data) return <Skeleton className="mt-2 h-40 w-full rounded-[14px]" />;
  return <CurveSChart curva={query.data} />;
}

/**
 * Decisión 3: control de escritura para gestores, o un COORDINADOR que sea integrante activo (su lectura de
 * `/members` está permitida). Anular es solo de gestores. La API sigue siendo la autoridad final.
 */
export function useEjecucionPermisos(proyectoId: string): {
  canWrite: boolean;
  canVoid: boolean;
  /** Both the user and the team are known, so `canWrite: false` is an answer, not a pending load. */
  resuelto: boolean;
} {
  const userQuery = useCurrentUser();
  const membersQuery = useProjectMembers(proyectoId);
  const usuario = userQuery.data;
  const esGestor = usuario ? canManageProjects({ id: usuario.id, rol: usuario.rol }) : false;
  // S6 (PO matrix 2026-10-19): membership is the axis for both member roles.
  const esMiembro = Boolean(
    usuario &&
      PROJECT_MEMBER_ROLES.includes(usuario.rol) &&
      (membersQuery.data ?? []).some((miembro) => miembro.usuario.id === usuario.id),
  );
  const resuelto = Boolean(usuario) && (esGestor || membersQuery.isSuccess || membersQuery.isError);
  return { canWrite: esGestor || esMiembro, canVoid: esGestor, resuelto };
}

/**
 * Progress of every deliverable by id, one query each (`useQueries`), for as long as the caller is mounted.
 * Shared by the execution Lista and the header's «Registrar avance» dialog (same keys: no double fetch).
 */
function useProgresoEntregables(
  proyectoId: string,
  deliverables: { id: string }[],
): Map<string, ProjectDeliverableProgress> {
  return useProgresoEntregablesConCarga(proyectoId, deliverables).progreso;
}

/** The same progress map, plus whether any deliverable's progress is still loading (the tope depends on it). */
export function useProgresoEntregablesConCarga(
  proyectoId: string,
  deliverables: { id: string }[],
): { progreso: Map<string, ProjectDeliverableProgress>; cargando: boolean } {
  const progressQueries = useDeliverableProgress(
    proyectoId,
    deliverables.map((deliverable) => deliverable.id),
  );
  const progreso = new Map<string, ProjectDeliverableProgress>();
  deliverables.forEach((deliverable, index) => {
    const query = progressQueries[index];
    if (query?.data) progreso.set(deliverable.id, query.data);
  });
  // `isLoading`, not `isPending`: a disabled read is pending forever and would hold the tope «loading».
  return { progreso, cargando: progressQueries.some((query) => query.isLoading) };
}

/** Pestaña de objetivos e indicadores (v7): el registro de avance de indicador vive junto a los objetivos. */
export function ProjectIndicadores({ proyecto }: { proyecto: ProjectListRow }) {
  const { canWrite, canVoid } = useEjecucionPermisos(proyecto.id);
  if (proyecto.estado === "BORRADOR") return null;
  return <EjecucionIndicadores proyectoId={proyecto.id} canWrite={canWrite} canVoid={canVoid} />;
}

function EjecucionContent({
  proyecto,
  seguimiento,
  lista,
  enfocarId,
  onSolicitarModificacion,
}: {
  proyecto: ProjectListRow;
  seguimiento: boolean;
  lista: boolean;
  enfocarId: string | null;
  onSolicitarModificacion?: () => void;
}) {
  const [base, setBase] = useState<ProjectBase>("vigente");
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [filtro, setFiltro] = useState<Filtro>(() => filtroDeUrl(search?.get("filtro") ?? null));
  const tecnicoQuery = useProjectTechnicalStatus(proyecto.id, base);
  const activitiesQuery = useProjectActivities(proyecto.id);
  const objetivosQuery = useProjectObjectives(proyecto.id);
  const deliverablesQuery = useProjectDeliverables(proyecto.id);
  const membersQuery = useProjectMembers(proyecto.id);

  const { canWrite, canVoid, resuelto } = useEjecucionPermisos(proyecto.id);
  const soloConsulta = resuelto && !canWrite && proyecto.estado === "EN_EJECUCION";
  const nombreMiembro = new Map((membersQuery.data ?? []).map((miembro) => [miembro.usuario.id, miembro.usuario.nombre]));
  const solicitar = canWrite && proyecto.estado === "EN_EJECUCION" ? onSolicitarModificacion : undefined;

  // Decisión 2: los entregables se leen UNA vez y los avances se abren con
  // `useQueries`, solo mientras la sección está montada.
  const deliverables = deliverablesQuery.data ?? [];
  const progreso = useProgresoEntregables(proyecto.id, deliverables);

  // 3.5: el filtro de la Lista se recuerda en `?filtro=`. Se escribe solo cuando el filtro elegido difiere del
  // que dice la URL: no se toca al montar con los valores por defecto ni con un valor desconocido (que cae al
  // default). El Tablero no usa este filtro: muestra todas.
  const filtroEnUrl = filtroDeUrl(search?.get("filtro") ?? null);
  useEffect(() => {
    if (!lista || filtro === filtroEnUrl) return;
    const params = new URLSearchParams(search?.toString() ?? "");
    params.set("filtro", filtro);
    router.replace(`${pathname ?? ""}?${params.toString()}`, { scroll: false });
  }, [filtro, filtroEnUrl, lista, pathname, router, search]);

  // A Tablero card asks for one activity: when the filter hides it, show «Todas» (once per request).
  const [enfoqueFiltrado, setEnfoqueFiltrado] = useState<string | null>(null);
  if (enfocarId !== enfoqueFiltrado && tecnicoQuery.data) {
    setEnfoqueFiltrado(enfocarId);
    const estado = tecnicoQuery.data.actividades.find((actividad) => actividad.id === enfocarId)?.estado;
    if (estado !== undefined && filtro !== "todas" && grupoDe(estado) !== filtro) setFiltro("todas");
  }

  if (tecnicoQuery.isError) {
    return (
      <InlineError message={errorMessage(tecnicoQuery.error, TECNICO_ERROR)} className="mt-2" />
    );
  }
  if (!tecnicoQuery.data) {
    return <Skeleton className="mt-2 h-20 w-full rounded-[14px]" />;
  }

  const tecnico = tecnicoQuery.data;
  const actividades = activitiesQuery.data ?? [];
  const tecnicas = new Map(tecnico.actividades.map((actividad) => [actividad.id, actividad]));
  const enfocarFila = (id: string): boolean => enfocarId === id;

  return (
    <div className={lista ? "mt-0" : "mt-2"}>
      {soloConsulta && <AvisoSoloConsulta className="mb-2" />}
      {!lista && (
        <>
          <SemaforoTecnico tecnico={tecnico} onBaseChange={setBase} />
          <CurvaSeccion
            proyecto={proyecto}
            base={base}
            corte={tecnico.corte}
            seguimiento={seguimiento}
            canWrite={canWrite}
          />
        </>
      )}

      {seguimiento && !lista && <AvancePorObjetivo proyectoId={proyecto.id} tecnico={tecnico} />}

      {activitiesQuery.isError ? (
        <InlineError
          message={errorMessage(activitiesQuery.error, ACTIVIDADES_ERROR)}
          className="mt-2"
        />
      ) : !activitiesQuery.data ? (
        <Skeleton className="mt-2 h-12 w-full rounded-[12px]" />
      ) : actividades.length === 0 ? (
        <p className="mt-2 text-[12.5px] text-ink-500">Este proyecto todavía no tiene actividades.</p>
      ) : (
        <>
          {lista && (
            <FiltroActividades
              filtro={filtro}
              onChange={setFiltro}
              conteo={{
                porhacer: actividades.filter((a) => grupoDe(tecnicas.get(a.id)?.estado) === "porhacer").length,
                finalizadas: actividades.filter((a) => grupoDe(tecnicas.get(a.id)?.estado) === "finalizadas").length,
                todas: actividades.length,
              }}
            />
          )}
          <ListaActividades
            actividades={
              lista && filtro !== "todas"
                ? actividades.filter((actividad) => grupoDe(tecnicas.get(actividad.id)?.estado) === filtro)
                : actividades
            }
            objetivos={objetivosQuery.data ?? []}
            agrupar={lista}
            vacio={<FiltroVacio filtro={filtro} onVerTodas={() => setFiltro("todas")} />}
            fila={(actividad) => {
              const tecnica = tecnicas.get(actividad.id);
              if (!tecnica) return null;
              return (
                <EjecucionAvance
                  key={actividad.id}
                  proyectoId={proyecto.id}
                  actividad={actividad}
                  tecnico={tecnica}
                  entregables={deliverables.filter(
                    (deliverable) => deliverable.actividad_id === actividad.id,
                  )}
                  progreso={progreso}
                  canWrite={canWrite}
                  canVoid={canVoid}
                  enfocar={enfocarFila(actividad.id)}
                  tope={tecnico.tope_en_curso ?? undefined}
                  corte={tecnico.corte}
                  responsable={actividad.responsable_id ? (nombreMiembro.get(actividad.responsable_id) ?? null) : null}
                  onSolicitarModificacion={solicitar}
                />
              );
            }}
          />
        </>
      )}

      {lista && (
        <div className="mt-4">
          <OpcionesAvanzadas
            proyecto={proyecto}
            base={base}
            corte={tecnico.corte}
            canWrite={canWrite}
            onBaseChange={setBase}
          />
        </div>
      )}

      {!seguimiento && !lista && (
        <>
          <EjecucionIndicadores proyectoId={proyecto.id} canWrite={canWrite} canVoid={canVoid} />
        </>
      )}
    </div>
  );
}

type Filtro = "porhacer" | "finalizadas" | "todas";

/** `?filtro=` (3.5): absent or unknown values fall back to «Por hacer» without rewriting the URL. */
function filtroDeUrl(valor: string | null): Filtro {
  return valor === "finalizadas" || valor === "todas" ? valor : "porhacer";
}

/** «Por hacer» = No iniciada or En curso; «Finalizadas» = Finalizada or Finalizada con retraso. */
function grupoDe(estado: EstadoActividad | undefined): Filtro | null {
  if (estado === undefined) return null;
  return estado === "FINALIZADA" || estado === "FINALIZADA_CON_RETRASO" ? "finalizadas" : "porhacer";
}

const FILTROS: { value: Filtro; label: string }[] = [
  { value: "porhacer", label: "Por hacer" },
  { value: "finalizadas", label: "Finalizadas" },
  { value: "todas", label: "Todas" },
];

/** «Mostrar: Por hacer · 2 · Finalizadas · 2 · Todas · 4»: one pressed at a time, 44 px chips that wrap. */
function FiltroActividades({
  filtro,
  conteo,
  onChange,
}: {
  filtro: Filtro;
  conteo: Record<Filtro, number>;
  onChange: (filtro: Filtro) => void;
}) {
  return (
    <div role="group" aria-label="Filtrar actividades" className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
      <span className="text-ink-600">Mostrar:</span>
      {FILTROS.map((item) => {
        const activo = filtro === item.value;
        return (
          <FiltroChip key={item.value} activo={activo} onClick={() => onChange(item.value)}>
            {item.label} · {conteo[item.value]}
          </FiltroChip>
        );
      })}
    </div>
  );
}

function FiltroVacio({ filtro, onVerTodas }: { filtro: Filtro; onVerTodas: () => void }) {
  return (
    <div data-testid="actividades-filtro-vacio" className="mt-3 flex flex-col items-start gap-2 text-[13px] text-ink-600">
      <p>
        <span className="font-semibold text-ink-800">
          {filtro === "finalizadas" ? "Aún no hay actividades finalizadas." : "No hay actividades por hacer."}
        </span>{" "}
        Cambia el filtro a «Todas» para ver el resto.
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onVerTodas}>
        Ver todas
      </Button>
    </div>
  );
}

/**
 * Las actividades en una lista plana o, en la pestaña Actividades, agrupadas bajo su objetivo («OE1 · …»). T12 (S6): las transversales van a un grupo propio, «Gestión del proyecto», aparte de los objetivos,
 * y nunca bajo un objetivo vacío. Un goal with no visible activity (filtered out) is not shown.
 */
function ListaActividades({
  actividades,
  objetivos,
  agrupar,
  fila,
  vacio,
}: {
  actividades: ProjectActivity[];
  objetivos: ProjectObjective[];
  agrupar: boolean;
  fila: (actividad: ProjectActivity) => ReactNode;
  /** What to show when the filter leaves nothing. */
  vacio: ReactNode;
}) {
  if (actividades.length === 0) return <>{vacio}</>;
  const gestion = actividades.filter(esGestionDelProyecto);
  // `fila` no pinta una actividad sin estado técnico (una transversal no lo tiene): su grupo solo se
  // abre si al menos una fila se ve, en vez de dejar un encabezado con la lista vacía.
  const filasGestion = gestion.map(fila);
  const grupos = [...objetivos]
    .sort((a, b) => a.orden - b.orden)
    .map((objetivo) => ({
      objetivo,
      filas: actividades.filter((a) => !esGestionDelProyecto(a) && a.objetivo_id === objetivo.id),
    }))
    .filter((grupo) => grupo.filas.length > 0);
  // Sin objetivos legibles (cargando o con error) la lista no se pierde: cae a la versión plana.
  if (
    !agrupar ||
    grupos.reduce((n, grupo) => n + grupo.filas.length, 0) + gestion.length !== actividades.length
  ) {
    return <ul className="mt-3 flex min-w-0 flex-col gap-2.5">{actividades.map(fila)}</ul>;
  }
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-4">
      {grupos.map(({ objetivo, filas }) => (
        <section key={objetivo.id} data-testid={`ejecucion-objetivo-${objetivo.codigo}`} className="min-w-0">
          <h4 className="text-[13px] break-words text-ink-700">
            <span className="font-semibold text-ink-900">{etiquetaObjetivo(objetivo.codigo)}</span> · {objetivo.descripcion}
          </h4>
          <ul className="mt-2 flex min-w-0 flex-col gap-2.5">{filas.map(fila)}</ul>
        </section>
      ))}
      {filasGestion.some((filaGestion) => filaGestion !== null) && (
        <section data-testid="ejecucion-gestion" className="min-w-0">
          <h4 className="text-[13px] break-words text-ink-700">
            <span className="font-semibold text-ink-900">{GRUPO_GESTION}</span>
          </h4>
          <ul className="mt-2 flex min-w-0 flex-col gap-2.5">{filasGestion}</ul>
        </section>
      )}
    </div>
  );
}

/* ── Ficha de seguimiento (v7): tarjetas laterales y avance por objetivo ─────── */

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 1 });

const pct = (value: number): string => `${nf.format(value)} %`;
const pp = (value: number): string => `${value > 0 ? "+" : ""}${nf.format(value)} puntos`;

/** Days from the corte (the server's "today") to the project end, never negative. */
function diasRestantes(corte: string, fechaFin: string | null): number | null {
  if (!fechaFin) return null;
  const dia = 24 * 60 * 60 * 1000;
  const diff = (Date.parse(`${fechaFin.slice(0, 10)}T00:00:00Z`) - Date.parse(`${corte.slice(0, 10)}T00:00:00Z`)) / dia;
  return Number.isFinite(diff) ? Math.max(0, Math.round(diff)) : null;
}

function plural(n: number, uno: string, varios: string): string {
  return `${n} ${n === 1 ? uno : varios}`;
}

function SeguimientoLateral({
  proyecto,
  corte,
  curva,
}: {
  proyecto: ProjectListRow;
  corte: string;
  curva: ProjectCurve | null;
}) {
  const kpis = useProjectKpis(proyecto.id, null, "vigente").data;
  const punto = curva?.periodos.find((p) => p.periodo === curva.corte);
  const ejecutado = punto?.tecnico.ejecutado ?? null;
  const planeado = punto?.tecnico.planeado ?? null;
  const dias = diasRestantes(corte, proyecto.fecha_fin);
  const periodo = curva ? `${MESES[Number(curva.corte.slice(5, 7)) - 1] ?? ""} ${curva.corte.slice(0, 4)}` : null;
  const financiero = kpis?.medible ? kpis.financiero : null;

  return (
    <div data-testid="seguimiento-lateral" className="flex min-w-0 flex-col gap-3">
      <div className="surface-inner flex flex-col gap-1.5 p-3">
        <p className="text-[12px] font-semibold text-ink-700">
          Periodo del reporte{periodo ? ` · ${periodo}` : ""}
        </p>
        {ejecutado === null || planeado === null ? (
          <p className="text-[12.5px] text-ink-500">Sin avance registrado hasta la fecha de los datos.</p>
        ) : (
          <>
            <p className="font-display text-[26px] leading-none font-extrabold tracking-[-0.03em] text-ink-950 tabular-nums">
              {pct(ejecutado)} <span className="text-[12px] font-medium tracking-normal text-ink-500">ejecutado</span>
            </p>
            <MetricRow label="Planeado" value={pct(planeado)} />
            <MetricRow label="Diferencia" value={pp(ejecutado - planeado)} />
          </>
        )}
      </div>
      <div className="surface-inner flex flex-col gap-1.5 p-3">
        <p className="text-[12px] font-semibold text-ink-700">Tiempo restante</p>
        <p className="font-display text-[20px] leading-none font-extrabold tracking-[-0.02em] text-ink-950 tabular-nums">
          {dias === null ? "—" : plural(dias, "día", "días")}
          {dias !== null && (
            <span className="ml-1.5 text-[12px] font-medium tracking-normal text-ink-500">
              · {plural(Math.ceil(dias / 7), "semana", "semanas")}
            </span>
          )}
        </p>
        <p className="mt-1 text-[12px] font-semibold text-ink-700">Presupuesto ejecutado</p>
        <p className="text-[13px] font-semibold text-ink-900 tabular-nums">
          {financiero && financiero.ea !== null
            ? `${pct(financiero.ea)} · ${formatMillones(toCents(financiero.ejecutado))}`
            : "—"}
        </p>
      </div>
    </div>
  );
}

/** Acumulado planeado vs ejecutado por objetivo. Los porcentajes y el color llegan del servidor (D11). */
function AvancePorObjetivo({ proyectoId, tecnico }: { proyectoId: string; tecnico: ProjectTechnicalStatusV6 }) {
  const objetivos = useProjectObjectives(proyectoId).data ?? [];
  if (!tecnico.objetivos || tecnico.objetivos.length === 0) return null;
  const nombre = new Map(objetivos.map((o) => [o.codigo, o.descripcion]));

  return (
    <section data-testid="avance-por-objetivo" className="mt-4">
      <SectionHeader>Avance por objetivo</SectionHeader>
      <ul className="mt-2 flex flex-col gap-2">
        {tecnico.objetivos.map((objetivo) => (
          <li key={objetivo.codigo} className="surface-inner grid grid-cols-1 items-center gap-x-4 gap-y-1.5 p-3 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto]">
            <span className="min-w-0 text-[13px] font-semibold text-ink-900">
              <span className="font-mono text-[11.5px] text-ink-500">{objetivo.codigo}</span>{" "}
              {nombre.get(objetivo.codigo) ?? ""}
            </span>
            <span
              role="img"
              aria-label={`${etiquetaObjetivo(objetivo.codigo)}: ejecutado ${pct(objetivo.ejecutado)}, planeado ${pct(objetivo.programado)}`}
              className="relative block h-2 overflow-hidden rounded-full bg-ink-100"
            >
              <span
                className="absolute inset-y-0 left-0 rounded-full bg-rose-500"
                style={{ width: `${Math.min(100, Math.max(0, objetivo.ejecutado))}%` }}
              />
              <span
                aria-hidden
                className="absolute inset-y-[-2px] w-0.5 bg-ink-700"
                style={{ left: `${Math.min(100, Math.max(0, objetivo.programado))}%` }}
              />
            </span>
            <span className="flex flex-wrap items-center gap-2 text-[12px] text-ink-600 tabular-nums">
              {pct(objetivo.ejecutado)} de {pct(objetivo.programado)}
              <SemaforoChip color={objetivo.color} />
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-[11.5px] text-ink-500">Relleno = avance real · marca = planeado al corte ({fechaCalendario(tecnico.corte)}).</p>
    </section>
  );
}
