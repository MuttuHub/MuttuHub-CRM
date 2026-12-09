// Sección "Modificaciones" de la ficha (S8 U6, E-26). La cola de solicitudes de modificación: quien
// gestiona proyectos aprueba o rechaza las pendientes (el rechazo exige comentario) y quien gestiona o es
// integrante del equipo (COORDINADOR o COLABORADOR) puede solicitar una nueva (A-01). Los botones por rol son comodidad: la API es la
// autoridad y sus errores (reglas incumplidas, solicitud obsoleta, ya decidida) se muestran en línea.
//
// 3.14 T4: una solicitud de PLANTILLA muestra su plan (por hoja, lo que se quita a la vista); quien la pidió no ve
// «Aprobar» sino por qué no puede (S3), y el rechazo por versión base cambiada es un aviso con qué hacer (S5).

"use client";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { ToneBadge } from "@/components/crm/shared";
import { SolicitarModificacion, TIPO_MODIFICACION_LABEL } from "@/components/proyectos/modificacion-form";
import { PlanPlantilla } from "@/components/proyectos/import-dialog";
import { CAMPO_LABEL } from "@/components/proyectos/ficha/historial/campos";
import { errorMessage } from "@/components/proyectos/estructura-ui";
import { InlineError } from "@/components/proyectos/ui";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useCurrentUser } from "@/hooks/kanban";
import {
  ModificacionReglasError,
  useApproveModification,
  useProjectMembers,
  useProjectModifications,
  useRejectModification,
  type ModificacionDetalleItem,
  type ModificacionRegla,
  type ProjectListRow,
  type ProjectModificacion,
} from "@/hooks/projects";
import { ApiError } from "@/lib/api/http";
import { PROJECT_MEMBER_ROLES, canApproveModification, canManageProjects } from "@/lib/permissions";
import { formatCOP, toCents } from "@/lib/proyectos/money";
import type { UiTone } from "@/lib/catalogs";
import { fechaHora } from "@/lib/format/fechas";

const LISTA_ERROR = "No pudimos cargar las solicitudes de modificación. Inténtalo de nuevo.";
const MODIFICACIONES_BORRADOR_HINT =
  "Las modificaciones estarán disponibles cuando la línea base esté aprobada.";

const ESTADO_META: Record<ProjectModificacion["estado"], { tone: UiTone; label: string }> = {
  PENDIENTE: { tone: "alerta", label: "Pendiente" },
  APROBADA: { tone: "exito", label: "Aprobada" },
  RECHAZADA: { tone: "riesgo", label: "Rechazada" },
};

const CAMPOS_MONEDA = new Set(["asignado", "valor"]);

/** The approval's 409 when another version was approved after the request (`SOLICITUD_OBSOLETA_MESSAGE`, S5). */
const SOLICITUD_OBSOLETA = "La solicitud se basa en una versión anterior; vuelve a crearla.";
const SOLICITUD_PROPIA = "Tú pediste esta solicitud: debe aprobarla otro administrador o gerente.";

type Fallo = { mensaje: string; reglas: ModificacionRegla[]; versionCambio: boolean };
const SIN_FALLO: Fallo = { mensaje: "", reglas: [], versionCambio: false };

function formatValor(item: ModificacionDetalleItem, valor: string): string {
  const campo = item.campo ?? (item.elemento === "presupuesto" ? "asignado" : "valor");
  if (!CAMPOS_MONEDA.has(campo)) return valor;
  try {
    return formatCOP(toCents(valor));
  } catch {
    return valor;
  }
}

/**
 * Who may request a modification (A-01): a manager or a member of the team, with the project EN_EJECUCION. A
 * convenience: the API is the authority. Shared with Versiones del plan, which offers the same button.
 */
export function usePuedeSolicitarModificacion(proyecto: ProjectListRow): boolean {
  const usuario = useCurrentUser().data;
  const miembros = useProjectMembers(proyecto.id).data;
  const esGestor = usuario ? canManageProjects({ id: usuario.id, rol: usuario.rol }) : false;
  const esMiembro = Boolean(
    usuario && PROJECT_MEMBER_ROLES.includes(usuario.rol) && (miembros ?? []).some((m) => m.usuario.id === usuario.id),
  );
  return proyecto.estado === "EN_EJECUCION" && (esGestor || esMiembro);
}

/** «Aún no hay solicitudes de modificación», with the request button inside for who may use it. */
export function SolicitudesVacias({ proyecto, puedeSolicitar }: { proyecto: ProjectListRow; puedeSolicitar: boolean }) {
  return (
    <EmptyState
      bordered
      className="min-h-0 py-6"
      title="Aún no hay solicitudes de modificación"
      description="Aquí aparecen los cambios de presupuesto, cronograma o entregables que pide el equipo."
      action={puedeSolicitar ? <SolicitarModificacion proyecto={proyecto} destacado /> : undefined}
    />
  );
}

// Its only screen is Historial › Solicitudes de modificación, whose segment already names the section: no heading.
export function ProjectModificaciones({ proyecto }: { proyecto: ProjectListRow }) {
  return (
    <section data-testid="modificaciones">
      {proyecto.estado === "BORRADOR" ? (
        <p className="mt-1.5 text-[12.5px] text-ink-500">{MODIFICACIONES_BORRADOR_HINT}</p>
      ) : (
        <ModificacionesContent proyecto={proyecto} />
      )}
    </section>
  );
}

function ModificacionesContent({ proyecto }: { proyecto: ProjectListRow }) {
  const query = useProjectModifications(proyecto.id);
  const userQuery = useCurrentUser();
  const aprobar = useApproveModification(proyecto.id);
  const rechazar = useRejectModification(proyecto.id);

  const [rechazando, setRechazando] = useState<string | null>(null);
  const [comentario, setComentario] = useState("");
  const [trabajando, setTrabajando] = useState<string | null>(null);
  const [fallos, setFallos] = useState<Record<string, Fallo>>({});

  const usuario = userQuery.data;
  const puedeSolicitar = usePuedeSolicitarModificacion(proyecto);
  const puedeDecidir = proyecto.estado === "EN_EJECUCION" && usuario ? canApproveModification({ id: usuario.id, rol: usuario.rol }) : false;

  function registrarFallo(id: string, err: unknown) {
    setFallos((previo) => ({
      ...previo,
      [id]: {
        mensaje: errorMessage(err, "No pudimos completar la acción. Inténtalo de nuevo."),
        reglas: err instanceof ModificacionReglasError ? err.reglas : [],
        versionCambio: err instanceof ApiError && err.status === 409 && err.message === SOLICITUD_OBSOLETA,
      },
    }));
  }

  async function decidirAprobar(id: string) {
    setTrabajando(id);
    setFallos((previo) => ({ ...previo, [id]: SIN_FALLO }));
    try {
      await aprobar.mutateAsync(id);
    } catch (err) {
      registrarFallo(id, err);
    } finally {
      setTrabajando(null);
    }
  }

  async function decidirRechazar(id: string) {
    setTrabajando(id);
    setFallos((previo) => ({ ...previo, [id]: SIN_FALLO }));
    try {
      await rechazar.mutateAsync({ solicitudId: id, comentario: comentario.trim() });
      setRechazando(null);
      setComentario("");
    } catch (err) {
      registrarFallo(id, err);
    } finally {
      setTrabajando(null);
    }
  }

  const solicitudes = [...(query.data ?? [])].sort((a, b) => {
    if ((a.estado === "PENDIENTE") !== (b.estado === "PENDIENTE")) return a.estado === "PENDIENTE" ? -1 : 1;
    // The queue is worked oldest first; what is already decided reads newest first.
    return a.estado === "PENDIENTE"
      ? a.solicitado_at.localeCompare(b.solicitado_at)
      : b.solicitado_at.localeCompare(a.solicitado_at);
  });

  return (
    <div className="mt-2 flex flex-col gap-2.5">
      {query.isError ? (
        <InlineError message={errorMessage(query.error, LISTA_ERROR)} />
      ) : query.isLoading || !query.data ? (
        <Skeleton className="h-16 w-full rounded-[14px]" />
      ) : solicitudes.length === 0 ? (
        <SolicitudesVacias proyecto={proyecto} puedeSolicitar={puedeSolicitar} />
      ) : (
        <>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[12.5px] text-ink-600">Pendientes primero; luego las decididas, la más reciente arriba.</p>
          {puedeSolicitar && <SolicitarModificacion proyecto={proyecto} />}
        </div>
        <ul className="flex flex-col gap-2.5">
          {solicitudes.map((solicitud) => {
            const meta = ESTADO_META[solicitud.estado];
            const fallo = fallos[solicitud.id];
            const ocupada = trabajando === solicitud.id;
            // S3: nobody approves their own template request (the API refuses it too).
            const propia = solicitud.tipo === "PLANTILLA" && usuario?.id === solicitud.solicitado_por.id;
            return (
              <li
                key={solicitud.id}
                data-testid="solicitud"
                data-estado={solicitud.estado}
                className="rounded-inner border border-border bg-panel p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <ToneBadge tone={meta.tone} label={meta.label} />
                  <span className="text-[12.5px] font-semibold text-ink-900">{TIPO_MODIFICACION_LABEL[solicitud.tipo]}</span>
                  <span className="text-[11.5px] text-ink-500">
                    {solicitud.solicitado_por.nombre ?? "Usuario no disponible"} · {fechaHora(solicitud.solicitado_at)}
                  </span>
                </div>
                <p className="mt-1 text-[13px] text-ink-800">{solicitud.motivo}</p>

                {solicitud.tipo === "PLANTILLA" ? (
                  <div className="mt-1.5">
                    <PlanPlantilla cambios={solicitud.detalle} momento="aprobar" />
                  </div>
                ) : (
                <ul className="mt-1.5 flex flex-col gap-0.5 text-[12px] text-ink-700">
                  {solicitud.detalle.map((item, indice) => (
                    <li key={`${item.elemento}-${item.clave}-${item.campo ?? ""}-${indice}`}>
                      <span className="font-mono text-[11.5px] text-ink-500">{item.clave.replaceAll("|", " · ")} </span>
                      {CAMPO_LABEL[item.campo ?? (item.elemento === "presupuesto" ? "asignado" : "valor")] ?? item.campo}:{" "}
                      <span className="text-ink-500 line-through">{formatValor(item, item.antes)}</span>
                      {" → "}
                      <span className="font-semibold">{formatValor(item, item.despues)}</span>
                    </li>
                  ))}
                </ul>
                )}

                {solicitud.estado !== "PENDIENTE" && (
                  <p className="mt-1.5 text-[12px] text-ink-600">
                    {solicitud.estado === "APROBADA" ? "Aprobada" : "Rechazada"} por {solicitud.decidido_por?.nombre ?? "Usuario no disponible"}
                    {solicitud.decidido_at ? ` · ${fechaHora(solicitud.decidido_at)}` : ""}
                    {solicitud.version_numero !== null ? ` · Versión ${solicitud.version_numero}` : ""}
                    {solicitud.comentario_decision ? ` — ${solicitud.comentario_decision}` : ""}
                  </p>
                )}

                {fallo?.versionCambio ? (
                  <div
                    data-testid="solicitud-version-cambio"
                    role="status"
                    className="mt-1.5 rounded-12 border border-alerta/30 bg-alerta-bg px-3 py-2 text-[12.5px] text-ink-800"
                  >
                    <p className="font-semibold">{fallo.mensaje}</p>
                    <p>
                      El plan cambió desde que se pidió esta solicitud (ya se aprobó otra versión), así que no se puede
                      aplicar tal como está. Recházala y pide que la vuelvan a crear sobre la versión vigente.
                    </p>
                  </div>
                ) : (
                  fallo?.mensaje && fallo.reglas.length === 0 && <InlineError message={fallo.mensaje} className="mt-1.5" />
                )}
                {fallo && fallo.reglas.length > 0 && (
                  <ul data-testid="solicitud-reglas" role="alert" className="mt-1.5 list-disc pl-5 text-[12.5px] text-destructivo">
                    {fallo.reglas.map((regla, indice) => (
                      <li key={`${regla.codigo}-${indice}`}>{regla.mensaje}</li>
                    ))}
                  </ul>
                )}

                {solicitud.estado === "PENDIENTE" && puedeDecidir && (
                  <div className="mt-2 flex flex-col gap-2">
                    {rechazando === solicitud.id ? (
                      <>
                        <label className="flex flex-col gap-1">
                          <span className="text-[12px] font-semibold text-ink-700">Comentario del rechazo</span>
                          <textarea
                            value={comentario}
                            onChange={(event) => setComentario(event.target.value)}
                            rows={2}
                            maxLength={1000}
                            placeholder="Explica por qué no se aprueba"
                            className="rounded-12 border border-border-strong bg-input-bg px-3 py-2 text-base text-ink-900 md:text-[13px]"
                          />
                        </label>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={ocupada || comentario.trim() === ""}
                            onClick={() => void decidirRechazar(solicitud.id)}
                          >
                            {ocupada && <LoaderCircle className="animate-spin" />}
                            Confirmar rechazo
                          </Button>
                          <Button type="button" size="sm" variant="ghost" disabled={ocupada} onClick={() => setRechazando(null)}>
                            Cancelar
                          </Button>
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {propia ? (
                          <p data-testid="solicitud-propia" className="w-full text-[12.5px] text-ink-600">
                            {SOLICITUD_PROPIA}
                          </p>
                        ) : (
                          <Button type="button" size="sm" disabled={ocupada} onClick={() => void decidirAprobar(solicitud.id)}>
                            {ocupada && <LoaderCircle className="animate-spin" />}
                            Aprobar
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={ocupada}
                          onClick={() => {
                            setRechazando(solicitud.id);
                            setComentario("");
                          }}
                        >
                          Rechazar
                        </Button>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        </>
      )}
    </div>
  );
}
