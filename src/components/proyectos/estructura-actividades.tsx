// Actividades de un objetivo (S3 U4). Se ubican por SEMANAS del proyecto; las
// fechas que se muestran las deriva el servidor (nunca se envían). El peso tampoco se
// envía ni se edita (AJ-02): siempre es la duración en semanas de la actividad.
//
// T12 (S6): el formulario elige el TIPO (Normal o Transversal). Una transversal no
// lleva objetivo y se lista en «Gestión del proyecto», el grupo que se abre con
// `objetivoId: null`, aparte de los objetivos.

"use client";

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { esGestionDelProyecto } from "@/components/proyectos/project-display";
import { EstructuraEntregables } from "@/components/proyectos/estructura-entregables";
import { AddButton, INVALID_NUMBER, RowActions, StructureForm, TextField, errorMessage, formError, parseNumber } from "@/components/proyectos/estructura-ui";
import { EmptyBlock, InlineError, SectionHeader } from "@/components/proyectos/ui";
import { GRUPO_GESTION, type TipoActividad } from "@/lib/proyectos/actividad";
import { useUsers } from "@/hooks/crm";
import {
  useCreateActivity,
  useDeleteActivity,
  useProjectActivities,
  useUpdateActivity,
  type ProjectActivity,
  type ProjectListRow,
  type ProjectObjective,
} from "@/hooks/projects";
import { fechaCalendario } from "@/lib/format/fechas";

const SIN_FECHAS_HINT = "Define las fechas del proyecto antes de crear actividades.";
const SIN_RESPONSABLE = "none";
/** T12 (S6): una transversal no tiene objetivo y se lista en su propio grupo. */
const HINT_TRANSVERSAL = "Las actividades transversales van en «Gestión del proyecto», sin objetivo.";
/** El grupo de gestión solo aloja transversales: ahí no hay objetivo que elegir. */
const HINT_GRUPO_GESTION =
  "Las actividades de «Gestión del proyecto» son transversales y no tienen objetivo.";
const SIN_OBJETIVO = "Elige el objetivo al que se mueve la actividad.";
const HINT_SIN_OBJETIVOS =
  "Este proyecto todavía no tiene objetivos. Crea uno antes de mover la actividad a Normal.";

function formatPeso(peso: number): string {
  return new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(peso);
}

function formatSemanas(a: ProjectActivity): string {
  return a.semana_inicio === a.semana_fin
    ? `Semana ${a.semana_inicio}`
    : `Semanas ${a.semana_inicio}–${a.semana_fin}`;
}

export function EstructuraActividades({
  proyecto,
  objetivoId,
  objetivos = [],
  canEdit,
}: {
  proyecto: ProjectListRow;
  /** `null` = grupo «Gestión del proyecto»: solo transversales, sin objetivo (T12, S6). */
  objetivoId: string | null;
  /** Objetivos del proyecto: permiten devolver una transversal a Normal desde gestión. */
  objetivos?: ProjectObjective[];
  canEdit: boolean;
}) {
  const query = useProjectActivities(proyecto.id);
  const users = useUsers();
  const remove = useDeleteActivity(proyecto.id);
  const [abierto, setAbierto] = useState<string | null>(null);

  if (query.isError) {
    return (
      <InlineError
        message={errorMessage(query.error, "No pudimos cargar las actividades. Inténtalo de nuevo.")}
        className="mt-2"
      />
    );
  }
  if (!query.data) return <Skeleton className="mt-2 h-10 w-full rounded-[10px]" />;

  // T12 (S6): una transversal solo se lista en el grupo de gestión y una normal solo bajo su
  // objetivo; ninguna cae en un objetivo vacío ni desaparece de la lista.
  const propias = query.data.filter((a) =>
    objetivoId === null ? esGestionDelProyecto(a) : !esGestionDelProyecto(a) && a.objetivo_id === objetivoId,
  );
  const sinFechas = proyecto.fecha_inicio === null || proyecto.fecha_fin === null;
  const nombreDe = (id: string | null) => users.data?.find((u) => u.id === id)?.nombre ?? null;

  return (
    <div className="mt-3">
      <SectionHeader as="h4">{objetivoId === null ? GRUPO_GESTION : "Actividades"}</SectionHeader>
      {propias.length === 0 ? (
        <EmptyBlock>Sin actividades.</EmptyBlock>
      ) : (
        <ul className="mt-1.5 flex flex-col gap-2">
          {propias.map((actividad) => (
            <li
              key={actividad.id}
              data-testid="estructura-actividad"
              className="rounded-inner border border-border bg-panel p-2.5"
            >
              {abierto === actividad.id ? (
                <ActivityForm
                  proyecto={proyecto}
                  objetivoId={objetivoId}
                  objetivos={objetivos}
                  actividad={actividad}
                  onDone={() => setAbierto(null)}
                />
              ) : (
                <>
                  <ActivitySummary
                    actividad={actividad}
                    responsable={nombreDe(actividad.responsable_id)}
                    actions={
                      canEdit && (
                        <RowActions
                          nombre={`actividad ${actividad.codigo}`}
                          deleting={remove.isPending && remove.variables === actividad.id}
                          aviso="Si tiene presupuesto asignado, se borra con su programación y hay que volver a cargarlo."
                          onEdit={() => setAbierto(actividad.id)}
                          onDelete={() => remove.mutate(actividad.id)}
                        />
                      )
                    }
                  />
                  {remove.isError && remove.variables === actividad.id && (
                    <InlineError
                      message={errorMessage(remove.error, "No pudimos eliminar la actividad. Inténtalo de nuevo.")}
                      className="mt-1.5"
                    />
                  )}
                  <EstructuraEntregables proyectoId={proyecto.id} actividad={actividad} canEdit={canEdit} />
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {canEdit &&
        (sinFechas ? (
          <p className="mt-2 text-[12.5px] text-ink-500">{SIN_FECHAS_HINT}</p>
        ) : abierto === "new" ? (
          <ActivityForm
            proyecto={proyecto}
            objetivoId={objetivoId}
            objetivos={objetivos}
            onDone={() => setAbierto(null)}
          />
        ) : (
          abierto === null && <AddButton label="Agregar actividad" onClick={() => setAbierto("new")} />
        ))}
    </div>
  );
}

/**
 * Resumen de solo lectura de una actividad (código, nombre, semanas, fechas derivadas, peso y avisos).
 * Lo comparten el árbol de la estructura (con `actions`) y el Cronograma (sin acciones).
 */
function ActivitySummary({
  actividad,
  responsable,
  actions,
}: {
  actividad: ProjectActivity;
  responsable?: string | null;
  actions?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-[13px] text-ink-900">
          <span className="font-mono text-[11px] text-ink-500 tabular-nums">{actividad.codigo}</span>{" "}
          <span className="font-semibold">{actividad.nombre}</span>
        </p>
        <p className="mt-0.5 text-[12px] text-ink-600">
          {formatSemanas(actividad)} · {fechaCalendario(actividad.fecha_inicio)} –{" "}
          {fechaCalendario(actividad.fecha_fin)}
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-ink-600">
          <span>Peso {formatPeso(actividad.peso)}</span>
          {responsable && <span>· {responsable}</span>}
          {actividad.fuera_de_duracion && (
            <span className="inline-flex items-center gap-1 text-alerta">
              <AlertTriangle className="size-3.5" strokeWidth={2} />
              Fuera de la duración del proyecto
            </span>
          )}
        </div>
      </div>
      {actions}
    </div>
  );
}

function ActivityForm({
  proyecto,
  objetivoId,
  objetivos = [],
  actividad,
  onDone,
}: {
  proyecto: ProjectListRow;
  objetivoId: string | null;
  objetivos?: ProjectObjective[];
  actividad?: ProjectActivity;
  onDone: () => void;
}) {
  const users = useUsers();
  const create = useCreateActivity(proyecto.id);
  const update = useUpdateActivity(proyecto.id);
  const mutation = actividad ? update : create;
  const [codigo, setCodigo] = useState(actividad?.codigo ?? "");
  const [nombre, setNombre] = useState(actividad?.nombre ?? "");
  const [inicio, setInicio] = useState(actividad ? String(actividad.semana_inicio) : "");
  const [fin, setFin] = useState(actividad ? String(actividad.semana_fin) : "");
  const [responsable, setResponsable] = useState(actividad?.responsable_id ?? SIN_RESPONSABLE);
  // T12 (S6): dentro de «Gestión del proyecto» la actividad siempre es transversal; en un objetivo,
  // el tipo por defecto es Normal, el mismo que asume la API cuando no se envía.
  const [tipo, setTipo] = useState<TipoActividad>(
    actividad?.tipo ?? (objetivoId === null ? "TRANSVERSAL" : "NORMAL"),
  );
  const [local, setLocal] = useState<string | null>(null);
  // Destino cuando una transversal de «Gestión del proyecto» vuelve a Normal.
  const [objetivoDestino, setObjetivoDestino] = useState("");

  function submit() {
    const semana_inicio = parseNumber(inicio);
    const semana_fin = parseNumber(fin);
    if (semana_inicio === null || semana_fin === null) {
      setLocal(INVALID_NUMBER);
      return;
    }
    if (objetivoId === null && tipo === "NORMAL" && objetivoDestino === "") {
      setLocal(SIN_OBJETIVO);
      return;
    }
    setLocal(null);
    const responsable_id = responsable === SIN_RESPONSABLE ? null : responsable;
    const base = { codigo, nombre, semana_inicio, semana_fin };
    if (actividad) {
      // T12 (S6): tipo y objetivo viajan juntos en el mismo parche, porque la API no acepta media
      // pareja; si el tipo no cambió, no viajan y el parche conserva su forma de siempre.
      const cambiaTipo = tipo !== (actividad.tipo ?? "NORMAL");
      update.mutate(
        {
          id: actividad.id,
          data: {
            ...base,
            responsable_id,
            ...(cambiaTipo
              ? { tipo, objetivo_id: tipo === "TRANSVERSAL" ? null : (objetivoId ?? objetivoDestino) }
              : {}),
          },
        },
        { onSuccess: onDone },
      );
    } else {
      create.mutate(
        {
          ...base,
          // T12 (S6): «en las transversales el objetivo va vacío»: no se envía la clave.
          ...(tipo === "TRANSVERSAL" ? { tipo } : { objetivo_id: objetivoId }),
          ...(responsable_id === null ? {} : { responsable_id }),
        },
        { onSuccess: onDone },
      );
    }
  }

  const duracion = proyecto.duracion_semanas;

  return (
    <StructureForm
      label={actividad ? `Editar actividad ${actividad.codigo}` : "Nueva actividad"}
      pending={mutation.isPending}
      error={formError(local, mutation.error, mutation.isError, "No pudimos guardar la actividad. Inténtalo de nuevo.")}
      onSubmit={submit}
      onCancel={onDone}
    >
      <TextField label="Código" value={codigo} onChange={setCodigo} />
      <TextField label="Nombre" value={nombre} onChange={setNombre} />
      <TextField label="Semana inicial" value={inicio} onChange={setInicio} type="number" />
      <TextField label="Semana final" value={fin} onChange={setFin} type="number" />
      {objetivoId === null && !actividad ? (
        <p className="text-[12px] text-ink-500 sm:col-span-2">{HINT_GRUPO_GESTION}</p>
      ) : (
        <>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[12px] font-medium text-ink-600">Tipo</span>
            <Select
              value={tipo}
              onValueChange={(value) => setTipo(value === "TRANSVERSAL" ? "TRANSVERSAL" : "NORMAL")}
            >
              <SelectTrigger size="sm" aria-label="Tipo" className="min-w-0 px-3">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="NORMAL">Normal</SelectItem>
                <SelectItem value="TRANSVERSAL">Transversal</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {tipo === "TRANSVERSAL" && (
            <p className="text-[12px] text-ink-500 sm:col-span-2">
              {objetivoId === null ? HINT_GRUPO_GESTION : HINT_TRANSVERSAL}
            </p>
          )}
          {tipo === "NORMAL" && objetivoId === null && (
            objetivos.length === 0 ? (
              <p className="text-[12px] text-ink-500 sm:col-span-2">{HINT_SIN_OBJETIVOS}</p>
            ) : (
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[12px] font-medium text-ink-600">Objetivo</span>
                <Select
                  value={objetivoDestino}
                  onValueChange={(value) => setObjetivoDestino(value ?? "")}
                >
                  <SelectTrigger size="sm" aria-label="Objetivo" className="min-w-0 px-3">
                    <SelectValue placeholder="Elige un objetivo" />
                  </SelectTrigger>
                  <SelectContent>
                    {objetivos.map((objetivo) => (
                      <SelectItem key={objetivo.id} value={objetivo.id}>
                        {objetivo.codigo} · {objetivo.descripcion}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )
          )}
        </>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-[12px] font-medium text-ink-600">Responsable</span>
        <Select value={responsable} onValueChange={(value) => setResponsable(value ?? SIN_RESPONSABLE)}>
          <SelectTrigger size="sm" aria-label="Responsable" className="min-w-0 px-3">
            <SelectValue placeholder="Sin responsable" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SIN_RESPONSABLE}>Sin responsable</SelectItem>
            {(users.data ?? []).map((usuario) => (
              <SelectItem key={usuario.id} value={usuario.id}>
                {usuario.nombre}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <p className="text-[12px] text-ink-500 sm:col-span-2">
        {duracion !== null ? `El proyecto dura ${duracion} semanas. ` : ""}
        El peso de cada actividad es su duración en semanas y las fechas se calculan a partir de ellas.
      </p>
    </StructureForm>
  );
}
