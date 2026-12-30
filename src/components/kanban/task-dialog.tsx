// Diálogo de tarea del tablero (PRD §5.2): creación (abre vacío) y edición
// completa — formulario, checklist de subtareas, hilo de comentarios
// inmutable, adjuntos y zona de peligro (soft delete con confirmación).
// El estado se guarda vía /tasks/:id/status (mismo criterio que el tablero);
// el resto de campos vía POST/PATCH /tasks. Los errores de API llegan como
// toasts desde los hooks; los de validación local usan el alert inline.

"use client";

import { useRef, useState, type DragEvent, type FormEvent } from "react";
import {
  Download,
  LoaderCircle,
  MessageSquarePlus,
  Paperclip,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { EstadoTarea, OrigenTarea, PrioridadTarea } from "@prisma/client";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  ENUM_VALUES,
  ESTADO_TAREA_LABELS,
  ORIGEN_TAREA_LABELS,
  PRIORIDAD_TAREA_LABELS,
  TASK_TAGS,
} from "@/lib/catalogs";
import { iniciales } from "@/hooks/crm";
import { fechaHora } from "@/lib/format/fechas";
import { useTaskTags } from "@/hooks/admin";
import { saveBlobAs } from "@/hooks/projects";
import { MAX_FILE_MB } from "@/lib/api/files";
import {
  ALLOWED_ATTACHMENT_LABEL,
  attachmentValidationError,
  formatBytes,
  useAddComment,
  useAddSubtarea,
  useAttachments,
  useComments,
  useCreateTask,
  useDeleteAttachment,
  useDeleteSubtarea,
  useDeleteTask,
  useMoveTask,
  useSubtareas,
  useTask,
  useUpdateSubtarea,
  useUpdateTask,
  useUploadAttachment,
  type Adjunto,
  type ClientOption,
  type Subtarea,
} from "@/hooks/kanban";

type TaskDialogProps = {
  taskId: string | null;
  onClose: () => void;
  users: { id: string; nombre: string }[];
  clients: ClientOption[];
};

type FormState = {
  titulo: string;
  descripcion: string;
  responsable_id: string;
  cliente_id: string;
  fecha_entrega: string;
  prioridad: PrioridadTarea | "";
  etiquetas: string[];
  estado: EstadoTarea;
  motivo_bloqueo: string;
};

const EMPTY_FORM: FormState = {
  titulo: "",
  descripcion: "",
  responsable_id: "",
  cliente_id: "",
  fecha_entrega: "",
  prioridad: "",
  etiquetas: [],
  estado: "POR_HACER",
  motivo_bloqueo: "",
};

function toDateValue(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

export function TaskDialog({ taskId, onClose, users, clients }: TaskDialogProps) {
  const isEdit = taskId !== null;
  const detailQuery = useTask(taskId);
  const task = detailQuery.data;

  const [form, setForm] = useState<FormState>({ ...EMPTY_FORM });
  const [error, setError] = useState<string | null>(null);

  // Jefe 2026-10-28 lane 1 task 1.1 (S1): etiquetas desde el catálogo LIVE
  // (task_tags) — un tag creado en el panel de administración debe aparecer
  // aquí sin recargar. Mientras carga, fallback a las de fábrica. Al editar
  // se conservan como chips las etiquetas guardadas que ya no están en el
  // catálogo (S1: la tarea no pierde lo que ya tiene).
  const tagsQuery = useTaskTags();
  const catalogTags = tagsQuery.data ?? [...TASK_TAGS];
  const storedNotInCatalog = form.etiquetas.filter((t) => !catalogTags.includes(t));
  const chipTags = storedNotInCatalog.length
    ? [...catalogTags, ...storedNotInCatalog]
    : catalogTags;

  /* Sincroniza el formulario cuando cambia la tarea abierta (editar) o al
     crear desde cero. Sigue el patrón de task-dialogs.tsx. */
  const formKey = `${taskId ?? "nueva"}:${task?.updated_at ?? "cargando"}`;
  // null: el PRIMER render siempre sincroniza. Inicializar con formKey saltaba
  // el sync cuando la tarea ya estaba en caché y el título quedaba vacío.
  const [lastKey, setLastKey] = useState<string | null>(null);
  if (formKey !== lastKey) {
    setLastKey(formKey);
    setError(null);
    if (!isEdit) {
      setForm({ ...EMPTY_FORM });
    } else if (task) {
      setForm({
        titulo: task.titulo,
        descripcion: task.descripcion ?? "",
        responsable_id: task.responsable_id,
        cliente_id: task.cliente_id ?? "",
        fecha_entrega: toDateValue(task.fecha_entrega),
        prioridad: task.prioridad ?? "",
        etiquetas: task.etiquetas,
        estado: task.estado,
        motivo_bloqueo: task.motivo_bloqueo ?? "",
      });
    }
  }

  const createMutation = useCreateTask();
  const updateMutation = useUpdateTask(taskId ?? "");
  const statusMutation = useMoveTask();
  const pendingMutation =
    createMutation.isPending || updateMutation.isPending || statusMutation.isPending;

  function set<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  function toggleEtiqueta(tag: string) {
    setForm((f) => ({
      ...f,
      etiquetas: f.etiquetas.includes(tag)
        ? f.etiquetas.filter((t) => t !== tag)
        : [...f.etiquetas, tag],
    }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!form.titulo.trim()) {
      setError("El título de la tarea es obligatorio.");
      return;
    }
    if (!form.responsable_id) {
      setError("Asigna un responsable para activar la tarea.");
      return;
    }
    if (form.estado === "BLOQUEADA" && !form.motivo_bloqueo.trim()) {
      setError("Indica un motivo para bloquear.");
      return;
    }

    const motivo = form.estado === "BLOQUEADA" ? form.motivo_bloqueo.trim() : null;

    try {
      if (!isEdit) {
        await createMutation.mutateAsync({
          titulo: form.titulo.trim(),
          descripcion: form.descripcion.trim() || null,
          responsable_id: form.responsable_id,
          cliente_id: form.cliente_id || undefined,
          estado: "POR_HACER",
          origen: "KANBAN",
          prioridad: form.prioridad || null,
          fecha_entrega: form.fecha_entrega || null,
          etiquetas: form.etiquetas,
        });
        onClose();
        return;
      }
      if (!task) return;

      const patch = {
        titulo: form.titulo.trim(),
        descripcion: form.descripcion.trim() || null,
        responsable_id: form.responsable_id,
        // PATCH no acepta null para cliente_id: omitirlo conserva el actual.
        ...(form.cliente_id ? { cliente_id: form.cliente_id } : {}),
        prioridad: form.prioridad || null,
        fecha_entrega: form.fecha_entrega || null,
        etiquetas: form.etiquetas,
        ...(form.estado === "BLOQUEADA" ? { motivo_bloqueo: motivo } : {}),
      };

      if (form.estado !== task.estado) {
        await statusMutation.mutateAsync({
          taskId: task.id,
          estado: form.estado,
          ...(motivo ? { motivo_bloqueo: motivo } : {}),
        });
      }
      await updateMutation.mutateAsync(patch);
      onClose();
    } catch {
      /* los toasts los lanzan los hooks */
    }
  }

  const isLoading = isEdit && detailQuery.isLoading;
  // PR 4 (Slice B2): the server is the authority on writes — when the
  // server says "this user cannot edit this task", every form field is
  // disabled, subtasks, comments and attachments show without their
  // write controls, and the destructive "Zona de peligro" is hidden.
  // The task body itself is still rendered (the COLABORADOR must be able to READ the foreign task
  // per global-task-board). Creation (taskId=null) bypasses the gate:
  // the POST write gate is server-side, and a "no-puede-editar" new
  // task dialog would be incoherent.
  const readOnly = isEdit && task != null && task.puede_editar === false;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="gap-0 p-0 sm:max-w-[min(680px,calc(100%-2rem))]">
        {isLoading ? (
          <div className="grid min-h-[320px] place-items-center text-[13px] text-ink-500">
            Cargando la tarea…
          </div>
        ) : isEdit && !task ? (
          // Without its detail there is nothing to edit: an empty «Editar tarea» form would look editable.
          <div className="flex min-h-[320px] flex-col items-center justify-center gap-2 p-6 text-center">
            <DialogTitle>Tarea</DialogTitle>
            <p role="alert" className="max-w-[44ch] text-[13px] leading-relaxed text-ink-700">
              No pudimos abrir esta tarea. Puede que ya no exista o que no tengas acceso.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-5 p-6">
            <DialogHeader className="gap-1">
              <DialogTitle>
                {isEdit ? "Editar tarea" : "Nueva tarea"}
              </DialogTitle>
              <DialogDescription>
                {readOnly
                  ? "Estás viendo esta tarea en modo lectura: tu rol no permite modificarla."
                  : isEdit
                    ? "Actualiza los campos, el estado o la zona de detalle."
                    : "Título y responsable son obligatorios; el resto se completa en marcha."}
              </DialogDescription>
            </DialogHeader>

            {error && !readOnly && (
              <div
                role="alert"
                className="rounded-inner border border-destructivo/25 bg-destructivo-bg px-4 py-3 text-[13px] font-medium text-destructivo"
              >
                {error}
              </div>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2 sm:col-span-2">
                <Label htmlFor="tarea-titulo">
                  Título <span className="text-rose-500">*</span>
                </Label>
                <Input
                  id="tarea-titulo"
                  required
                  disabled={readOnly}
                  value={form.titulo}
                  onChange={(e) => set("titulo", e.target.value)}
                  placeholder="Ej. Entregar informe trimestral"
                  className="px-3"
                />
              </div>

              <div className="flex flex-col gap-2 sm:col-span-2">
                <Label htmlFor="tarea-descripcion">Descripción</Label>
                <textarea
                  id="tarea-descripcion"
                  rows={2}
                  disabled={readOnly}
                  value={form.descripcion}
                  onChange={(e) => set("descripcion", e.target.value)}
                  placeholder="Detalle de la tarea"
                  className="w-full resize-none rounded-12 border border-input bg-panel px-3 py-2 text-sm text-ink-900 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label>
                  Responsable <span className="text-rose-500">*</span>
                </Label>
                <Select
                  value={form.responsable_id}
                  onValueChange={(v) => set("responsable_id", v ?? "")}
                  disabled={readOnly}
                >
                  <SelectTrigger
                    disabled={readOnly}
                    className="w-full px-3"
                  >
                    <SelectValue placeholder="Selecciona un responsable" />
                  </SelectTrigger>
                  <SelectContent>
                    {users.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        {u.nombre}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-2">
                <Label>Cliente</Label>
                <Select
                  value={form.cliente_id}
                  onValueChange={(v) =>
                    set("cliente_id", v === "ninguno" ? "" : (v ?? ""))
                  }
                  disabled={readOnly}
                >
                  <SelectTrigger
                    disabled={readOnly}
                    className="w-full px-3"
                  >
                    <SelectValue placeholder="Sin cliente" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ninguno">Sin cliente</SelectItem>
                    {clients.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.nombre}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-2">
                <Label htmlFor="tarea-fecha">Fecha de entrega</Label>
                <Input
                  id="tarea-fecha"
                  type="date"
                  disabled={readOnly}
                  value={form.fecha_entrega}
                  onChange={(e) => set("fecha_entrega", e.target.value)}
                  className="px-3"
                />
              </div>

              <div className="flex flex-col gap-2">
                <Label>Prioridad</Label>
                <Select
                  value={form.prioridad}
                  onValueChange={(v) => set("prioridad", (v ?? "") as PrioridadTarea | "")}
                  disabled={readOnly}
                >
                  <SelectTrigger
                    disabled={readOnly}
                    className="w-full px-3"
                  >
                    <SelectValue placeholder="Sin prioridad" />
                  </SelectTrigger>
                  <SelectContent>
                    {ENUM_VALUES.PrioridadTarea.map((p) => (
                      <SelectItem key={p} value={p}>
                        {PRIORIDAD_TAREA_LABELS[p as PrioridadTarea].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="flex flex-col gap-2 sm:col-span-2">
                <Label>Etiquetas</Label>
                <div className="flex flex-wrap gap-2">
                  {chipTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleEtiqueta(tag)}
                      disabled={readOnly}
                      aria-pressed={form.etiquetas.includes(tag)}
                      className={cn(
                        "inline-flex h-7 items-center rounded-full border px-3 text-[12px] font-semibold transition-colors",
                        form.etiquetas.includes(tag)
                          ? "border-rose-500 bg-rose-50 text-rose-700 dark:text-rose-400"
                          : "border-ink-200 bg-panel text-ink-700 hover:bg-ink-100",
                      )}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              </div>

              {isEdit && (
                <>
                  <div className="flex flex-col gap-2">
                    <Label>Estado</Label>
                    <Select
                      value={form.estado}
                      onValueChange={(v) => set("estado", (v ?? "POR_HACER") as EstadoTarea)}
                      disabled={readOnly}
                    >
                      <SelectTrigger
                        disabled={readOnly}
                        className="w-full px-3"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ENUM_VALUES.EstadoTarea.map((s) => (
                          <SelectItem key={s} value={s}>
                            {ESTADO_TAREA_LABELS[s as EstadoTarea].label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex flex-col justify-end gap-1.5">
                    <Label>Origen</Label>
                    <p className="rounded-12 bg-ink-100 px-3 py-2.5 text-[13px] font-semibold text-ink-700">
                      {ORIGEN_TAREA_LABELS[(task?.origen ?? "KANBAN") as OrigenTarea].label}
                      {task?.origen === "CRM" || task?.origen === "AMBOS"
                        ? " · visible también en el CRM"
                        : ""}
                    </p>
                  </div>
                </>
              )}

              {form.estado === "BLOQUEADA" && (
                <div className="flex flex-col gap-2 sm:col-span-2">
                  <Label htmlFor="tarea-motivo">
                    Motivo del bloqueo <span className="text-rose-500">*</span>
                  </Label>
                  <textarea
                    id="tarea-motivo"
                    rows={2}
                    disabled={readOnly}
                    value={form.motivo_bloqueo}
                    onChange={(e) => set("motivo_bloqueo", e.target.value)}
                    placeholder="Por qué está bloqueada la tarea"
                    className="w-full resize-none rounded-12 border border-input bg-panel px-3 py-2 text-sm text-ink-900 outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                  />
                </div>
              )}
            </div>

            {isEdit && task && (
              <div className="flex flex-col gap-6 surface-inner p-4">
                <SubtaskSection taskId={task.id} readOnly={readOnly} />
                <CommentSection taskId={task.id} readOnly={readOnly} />
                <AttachmentSection taskId={task.id} readOnly={readOnly} />
                {!readOnly && <DangerZone taskId={task.id} onDeleted={onClose} />}
              </div>
            )}

            <DialogFooter className="-mx-6 -mb-6 px-6 sm:justify-end">
              {readOnly ? (
                <Button type="button" variant="outline" onClick={onClose}>
                  Cerrar
                </Button>
              ) : (
                <>
                  <Button type="button" variant="outline" onClick={onClose}>
                    Cancelar
                  </Button>
                  <Button
                    type="submit"
                    disabled={pendingMutation}
                    className="px-4 font-bold"
                  >
                    {pendingMutation && <LoaderCircle className="size-4 animate-spin" />}
                    {pendingMutation ? "Guardando…" : isEdit ? "Guardar cambios" : "Crear tarea"}
                  </Button>
                </>
              )}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ── Subtareas ─────────────────────────────────────────────────────────── */

function SubtaskSection({ taskId, readOnly }: { taskId: string; readOnly: boolean }) {
  const { data: subtareas = [], isLoading } = useSubtareas(taskId);
  const addSubtarea = useAddSubtarea(taskId);
  const [texto, setTexto] = useState("");
  const hechas = subtareas.filter((s) => s.completada).length;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <h4 className="text-[13px] font-bold text-ink-900">Subtareas</h4>
        <span className="font-mono text-[11.5px] font-bold text-ink-600 tabular-nums">
          {hechas}/{subtareas.length}
        </span>
      </div>
      {isLoading && <p className="text-[12px] text-ink-600">Cargando…</p>}
      {!isLoading && subtareas.length === 0 && (
        <p className="text-[12.5px] text-ink-600">Sin subtareas todavía.</p>
      )}
      <div className="flex flex-col gap-2">
        {subtareas.map((s) => (
          <SubtaskRow key={s.id} taskId={taskId} subtarea={s} readOnly={readOnly} />
        ))}
      </div>
      {!readOnly && (
        <div className="flex items-center gap-2">
          <Input
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void agregar();
              }
            }}
            placeholder="Nueva subtarea…"
            className="h-10 bg-panel px-3 text-[13px]"
          />
          <Button
            type="button"
            size="sm"
            disabled={!texto.trim() || addSubtarea.isPending}
            onClick={() => void agregar()}
            className="shrink-0 px-3 font-bold"
          >
            <Plus className="size-4" strokeWidth={2} />
            Agregar
          </Button>
        </div>
      )}
    </section>
  );

  async function agregar() {
    if (!texto.trim()) return;
    try {
      await addSubtarea.mutateAsync({ titulo: texto.trim() });
      setTexto("");
    } catch {
      /* toast en el hook */
    }
  }
}

function SubtaskRow({
  taskId,
  subtarea,
  readOnly,
}: {
  taskId: string;
  subtarea: Subtarea;
  readOnly: boolean;
}) {
  const toggle = useUpdateSubtarea(taskId, subtarea.id);
  const remove = useDeleteSubtarea(taskId, subtarea.id);
  return (
    <div className="flex items-center gap-2.5 rounded-10 border border-ink-200 bg-panel px-3 py-2 text-[13px]">
      <Checkbox
        checked={subtarea.completada}
        disabled={readOnly}
        onCheckedChange={(checked) => {
          void toggle.mutateAsync({ completada: checked }).catch(() => undefined);
        }}
        aria-label={readOnly ? subtarea.titulo : `Marcar ${subtarea.titulo}`}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          subtarea.completada && "text-ink-500 line-through",
        )}
      >
        {subtarea.titulo}
      </span>
      {!readOnly && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Eliminar ${subtarea.titulo}`}
          onClick={() => void remove.mutateAsync()}
          className="text-ink-500 hover:text-destructivo"
        >
          <X className="size-3.5" strokeWidth={2.2} />
        </Button>
      )}
    </div>
  );
}

/* ── Comentarios (inmutables, más recientes primero) ───────────────────── */

function CommentSection({ taskId, readOnly }: { taskId: string; readOnly: boolean }) {
  const { data: comentarios = [], isLoading } = useComments(taskId);
  const addComment = useAddComment(taskId);
  const [texto, setTexto] = useState("");
  const sorted = [...comentarios].reverse();

  return (
    <section className="flex flex-col gap-3">
      <h4 className="text-[13px] font-bold text-ink-900">Comentarios</h4>
      {isLoading ? (
        <p className="text-[12px] text-ink-600">Cargando…</p>
      ) : sorted.length === 0 ? (
        <p className="text-[12.5px] text-ink-600">Todavía no hay comentarios.</p>
      ) : (
        <div className="flex flex-col gap-2.5">
          {sorted.map((c) => (
            <div key={c.id} className="rounded-12 bg-panel px-3 py-2.5">
              <div className="flex items-center gap-2 text-[11.5px] font-semibold text-ink-800">
                <span className="grid size-5 place-items-center rounded-full bg-rose-100 text-[9px] font-bold text-rose-700 dark:text-rose-400">
                  {iniciales(c.autor_nombre)}
                </span>
                {c.autor_nombre}
                <span className="ml-auto font-mono text-[10.5px] font-medium text-ink-500">
                  {fechaHora(c.created_at)}
                </span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-800">{c.texto}</p>
            </div>
          ))}
        </div>
      )}
      {!readOnly && (
        <div className="flex items-center gap-2">
          <Input
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void enviar();
              }
            }}
            placeholder="Escribe un comentario…"
            className="h-10 bg-panel px-3 text-[13px]"
          />
          <Button
            type="button"
            size="sm"
            disabled={!texto.trim() || addComment.isPending}
            onClick={() => void enviar()}
            className="shrink-0 px-3 font-bold"
          >
            <MessageSquarePlus className="size-4" strokeWidth={1.9} />
            Comentar
          </Button>
        </div>
      )}
    </section>
  );

  async function enviar() {
    if (!texto.trim()) return;
    try {
      await addComment.mutateAsync({ texto: texto.trim() });
      setTexto("");
    } catch {
      /* toast en el hook */
    }
  }
}

/* ── Adjuntos (validación cliente: política única compartida — tipo + MAX_FILE_MB) ── */

function AttachmentSection({ taskId, readOnly }: { taskId: string; readOnly: boolean }) {
  const { data: adjuntos = [], isLoading } = useAttachments(taskId);
  const upload = useUploadAttachment(taskId);
  const deleteAttachment = useDeleteAttachment(taskId);
  const inputRef = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<Adjunto | null>(null);
  // Drag & drop (paridad con el dropzone de Documentos): acá se sube UN
  // archivo por tarea, así que si sueltan varios sólo tomamos el primero.
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  return (
    <section className="flex flex-col gap-3">
      <h4 className="text-[13px] font-bold text-ink-900">Adjuntos</h4>
      {isLoading ? (
        <p className="text-[12px] text-ink-600">Cargando…</p>
      ) : adjuntos.length === 0 ? (
        <p className="text-[12.5px] text-ink-600">Sin archivos adjuntos todavía.</p>
      ) : (
        <div className="flex flex-col gap-2">
          {adjuntos.map((a) => (
            <AdjuntoRow
              key={a.id}
              taskId={taskId}
              adjunto={a}
              onDelete={readOnly ? undefined : () => setDeleteTarget(a)}
            />
          ))}
        </div>
      )}
      {!readOnly && (
        <div
          onDragOver={(e: DragEvent<HTMLDivElement>) => {
            e.preventDefault();
            setIsDraggingOver(true);
          }}
          onDragLeave={() => setIsDraggingOver(false)}
          onDrop={onDrop}
          className={cn(
            "flex flex-wrap items-center gap-2 rounded-10 border border-dashed px-2 py-1.5 transition-colors",
            isDraggingOver
              ? "border-rose-500 bg-rose-50"
              : "border-transparent",
          )}
        >
          <input
            ref={inputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void subir(file);
              e.target.value = "";
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={upload.isPending}
            onClick={() => inputRef.current?.click()}
            className="px-3 font-semibold"
          >
            {upload.isPending ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Upload className="size-4" strokeWidth={1.9} />
            )}
            Subir archivo
          </Button>
          <span className="text-[11.5px] text-ink-600">
            {ALLOWED_ATTACHMENT_LABEL} · máx {MAX_FILE_MB} MB · o arrastra el archivo aquí
          </span>
        </div>
      )}

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-[min(420px,calc(100%-2rem))]">
          <DialogHeader>
            <DialogTitle>Eliminar adjunto</DialogTitle>
            <DialogDescription>
              ¿Eliminar «{deleteTarget?.nombre}»? Si tenía copia en el Repositorio de
              Documentos, también se da de baja ahí.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDeleteTarget(null)}
              disabled={deleteAttachment.isPending}
              className="px-4 text-[13px] font-semibold text-ink-800"
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteAttachment.isPending}
              onClick={() => {
                if (!deleteTarget) return;
                void deleteAttachment
                  .mutateAsync(deleteTarget.id)
                  .then(() => setDeleteTarget(null))
                  .catch(() => {
                    /* el hook ya muestra el error */
                  });
              }}
              className="px-4 font-bold"
            >
              {deleteAttachment.isPending ? "Eliminando…" : "Eliminar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void subir(file);
  }

  function subir(file: File) {
    const validation = attachmentValidationError(file);
    if (validation) {
      toast.error(validation);
      return;
    }
    void upload.mutateAsync(file);
  }
}

/**
 * Descarga un adjunto en la misma pestaña (S4, jefe 2.4b). La ruta de descarga responde 302 a una URL firmada de
 * Storage (60 s); `fetch` sigue el redirect y el archivo se guarda con su nombre mediante un `<a download>`
 * temporal (`saveBlobAs`) — mismo camino que las descargas de Documentos. Un 403/404 se muestra como toast.
 */
async function descargarAdjunto(taskId: string, adjunto: Adjunto): Promise<void> {
  const fallback = "No pudimos descargar el adjunto. Inténtalo de nuevo.";
  try {
    const res = await fetch(`/api/v1/tasks/${taskId}/attachments/${adjunto.id}/download`);
    if (!res.ok) {
      let message = fallback;
      try {
        const body = (await res.json()) as { error?: string };
        message = body.error ?? message;
      } catch {
        /* mensaje por defecto */
      }
      toast.error(message);
      return;
    }
    saveBlobAs(await res.blob(), adjunto.nombre);
  } catch {
    toast.error(fallback);
  }
}

function AdjuntoRow({
  taskId,
  adjunto,
  onDelete,
}: {
  taskId: string;
  adjunto: Adjunto;
  /** Absent when the user cannot edit the task. */
  onDelete?: () => void;
}) {
  return (
    <div className="flex items-center gap-2.5 rounded-10 bg-panel px-3 py-2 text-[13px]">
      <Paperclip className="size-4 shrink-0 text-ink-500" strokeWidth={1.9} />
      <span className="min-w-0 flex-1 truncate font-medium text-ink-800">{adjunto.nombre}</span>
      <span className="font-mono text-[10.5px] text-ink-500">
        {formatBytes(adjunto.tamano_bytes)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={`Descargar ${adjunto.nombre}`}
        // Descarga directa en la misma pestaña (S4), sin abrir otra pestaña del navegador.
        onClick={() => void descargarAdjunto(taskId, adjunto)}
        className="text-ink-500 hover:text-rose-700 dark:hover:text-rose-400"
      >
        <Download className="size-3.5" strokeWidth={1.9} />
      </Button>
      {onDelete && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={`Eliminar ${adjunto.nombre}`}
          onClick={onDelete}
          className="text-ink-500 hover:text-destructivo"
        >
          <Trash2 className="size-3.5" strokeWidth={1.9} />
        </Button>
      )}
    </div>
  );
}

/* ── Zona de peligro: soft delete con confirmación ─────────────────────── */

function DangerZone({ taskId, onDeleted }: { taskId: string; onDeleted: () => void }) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const deleteMutation = useDeleteTask(taskId);

  return (
    <section className="flex flex-col gap-3 border-t border-ink-200 pt-4">
      <h4 className="text-[13px] font-bold text-destructivo">Zona de peligro</h4>
      <Button
        type="button"
        variant="destructive"
        onClick={() => setConfirmOpen(true)}
        className="self-start px-3 font-semibold"
      >
        <Trash2 className="size-4" strokeWidth={1.8} />
        Eliminar tarea
      </Button>
      <ConfirmDeleteDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        pending={deleteMutation.isPending}
        onConfirm={() => {
          setConfirmOpen(false);
          void deleteMutation
            .mutateAsync()
            .then(onDeleted)
            .catch(() => undefined);
        }}
      />
    </section>
  );
}

function ConfirmDeleteDialog({
  open,
  onOpenChange,
  onConfirm,
  pending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  pending: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[min(380px,calc(100%-2rem))]">
        <DialogHeader>
          <DialogTitle>
            Eliminar tarea
          </DialogTitle>
          <DialogDescription>
            La tarea se eliminará de forma permanente y dejará de aparecer en
            el tablero. Esta acción no se puede deshacer.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={onConfirm}
            className="font-bold"
          >
            {pending && <LoaderCircle className="size-4 animate-spin" />}
            Eliminar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}