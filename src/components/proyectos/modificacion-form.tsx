// Formulario "Solicitar modificación" (S8 U6, E-26). Ofrece solo los campos que el tipo permite y
// envía lo que cambió, con el valor que la persona vio como `antes`. NO valida reglas: RF-28 y
// REQ-GAS-06 las decide la API y llegan en línea (todas a la vez). El botón lo ven quienes gestionan
// proyectos y los integrantes del equipo, COORDINADOR o COLABORADOR (A-01); es comodidad, la autoridad es la API.

"use client";

import { useState, type ReactNode } from "react";
import { FilePen, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/components/proyectos/estructura-ui";
import { InlineError, SELECT_CLASS_LG as SELECT_CLASS } from "@/components/proyectos/ui";
import {
  ModificacionReglasError,
  useProjectActivities,
  useProjectBudget,
  useProjectDeliverables,
  useProjectIndicators,
  useProjectProgramming,
  useRequestModification,
  type ModificacionRegla,
  type ProjectListRow,
} from "@/hooks/projects";
import { construirDetalle, type CampoEditable, type TipoModificacion } from "@/lib/proyectos/modificacion-detalle";
import { claveLineaDe } from "@/lib/proyectos/modificaciones";
import { formatCOP, toCents } from "@/lib/proyectos/money";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const TIPO_MODIFICACION_LABEL: Record<TipoModificacion, string> = {
  TRASLADO: "Traslado entre rubros",
  ADICION: "Adición de recursos",
  REDUCCION: "Reducción de recursos",
  REPROGRAMACION: "Reprogramación de periodos",
  CRONOGRAMA: "Cronograma",
  ENTREGABLES: "Entregables e indicadores",
  PLANTILLA: "Plantilla",
};

// 3.14 T1: a template request comes from uploading the file, never from this form.
const TIPOS = (Object.keys(TIPO_MODIFICACION_LABEL) as TipoModificacion[]).filter((tipo) => tipo !== "PLANTILLA");
const CELDA_CLASS = "h-10 w-[8.5rem] px-2 text-right text-base tabular-nums md:text-[12.5px]";

export function SolicitarModificacion({
  proyecto,
  destacado = false,
}: {
  proyecto: ProjectListRow;
  /** The main action of an empty state: a filled button instead of the outlined one. */
  destacado?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant={destacado ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
        <FilePen />
        Solicitar modificación
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-[min(860px,calc(100%-2rem))]">
          <DialogHeader>
            <DialogTitle>
              Solicitar modificación
            </DialogTitle>
            <DialogDescription>
              Cambia solo lo necesario y explica el motivo. Gerencia la revisa y, si la aprueba, se crea una nueva
              versión del proyecto.
            </DialogDescription>
          </DialogHeader>
          {open && <Formulario proyecto={proyecto} onDone={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Formulario({ proyecto, onDone }: { proyecto: ProjectListRow; onDone: () => void }) {
  const budget = useProjectBudget(proyecto.id);
  const programming = useProjectProgramming(proyecto.id);
  const activities = useProjectActivities(proyecto.id);
  const deliverables = useProjectDeliverables(proyecto.id);
  const indicators = useProjectIndicators(proyecto.id);
  const solicitar = useRequestModification(proyecto.id);

  const [tipo, setTipo] = useState<TipoModificacion>("TRASLADO");
  const [valores, setValores] = useState<Record<string, string>>({});
  const [motivo, setMotivo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reglas, setReglas] = useState<ModificacionRegla[]>([]);

  const consultas = [budget, programming, activities, deliverables, indicators];
  const cargando = consultas.some((q) => q.isLoading);
  const fallo = consultas.find((q) => q.isError);

  // Every input of the current tipo, keyed so what is typed survives re-renders but not a tipo change.
  const clave = (...partes: string[]) => partes.join("|");
  const campos: CampoEditable[] = [];
  const grilla = tipo === "TRASLADO" || tipo === "ADICION" || tipo === "REDUCCION" || tipo === "REPROGRAMACION";
  // T13 (S5): one row per budget line (activity + rubro), keyed `ACT|RUBRO` (the bare rubro for a legacy
  // line); an active catalog rubro without a line is a row keyed by its code, so an ADICION can bring it in.
  const lineasPresupuesto = budget.data?.lineas ?? [];
  const filas = [
    ...lineasPresupuesto.flatMap((l) => {
      const codigo = claveLineaDe(l.rubro_codigo, l.actividad_codigo);
      if (codigo === null) return [];
      const etiqueta = l.actividad_codigo ? `${l.actividad_codigo} ${l.rubro_codigo}` : codigo;
      return [{ id: l.linea_id, codigo, etiqueta, actividad: l.actividad_codigo, rubro: l.rubro_codigo as string, nombre: l.rubro_nombre, asignado: l.valor }];
    }),
    ...(budget.data?.rubros ?? [])
      .filter((r) => r.codigo !== null && r.activo && !lineasPresupuesto.some((l) => l.rubro_id === r.rubro_id))
      .map((r) => ({ id: r.rubro_id, codigo: r.codigo as string, etiqueta: r.codigo as string, actividad: null, rubro: r.codigo as string, nombre: r.nombre, asignado: r.asignado })),
  ];
  const periodos = programming.data?.periodos ?? [];
  const celdaActual = (lineaId: string, periodo: string) =>
    programming.data?.filas.find((f) => f.linea_id === lineaId && f.periodo === periodo)?.valor ?? "0.00";

  if (grilla) {
    for (const fila of filas) {
      const codigo = fila.codigo;
      campos.push({ elemento: "presupuesto", clave: codigo, campo: "asignado", antes: fila.asignado, valor: valores[clave("a", codigo)] ?? "" });
      for (const periodo of periodos) {
        campos.push({
          elemento: "programacion",
          clave: `${codigo}|${periodo}`,
          campo: "valor",
          antes: celdaActual(fila.id, periodo),
          valor: valores[clave("p", codigo, periodo)] ?? "",
        });
      }
    }
  } else if (tipo === "CRONOGRAMA") {
    campos.push(
      { elemento: "proyecto", clave: "proyecto", campo: "fecha_inicio", antes: proyecto.fecha_inicio ?? "", valor: valores.fecha_inicio ?? "" },
      { elemento: "proyecto", clave: "proyecto", campo: "fecha_fin", antes: proyecto.fecha_fin ?? "", valor: valores.fecha_fin ?? "" },
    );
    for (const a of activities.data ?? []) {
      campos.push(
        { elemento: "actividad", clave: a.codigo, campo: "semana_inicio", antes: String(a.semana_inicio), valor: valores[clave("si", a.codigo)] ?? "" },
        { elemento: "actividad", clave: a.codigo, campo: "semana_fin", antes: String(a.semana_fin), valor: valores[clave("sf", a.codigo)] ?? "" },
      );
    }
  } else {
    for (const e of deliverables.data ?? []) {
      campos.push({ elemento: "entregable", clave: e.codigo, campo: "cantidad_meta", antes: e.cantidad_meta, valor: valores[clave("e", e.codigo)] ?? "" });
    }
    for (const i of indicators.data ?? []) {
      campos.push({ elemento: "indicador", clave: i.codigo, campo: "meta", antes: i.meta, valor: valores[clave("i", i.codigo)] ?? "" });
    }
  }
  const detalle = construirDetalle(tipo, campos);

  const valorDe = (llave: string, antes: string) => valores[llave] ?? antes;
  const escribir = (llave: string) => (valor: string) => setValores((previo) => ({ ...previo, [llave]: valor }));

  function cambiarTipo(siguiente: TipoModificacion) {
    setTipo(siguiente);
    setValores({});
    setError(null);
    setReglas([]);
  }

  async function enviar() {
    setError(null);
    setReglas([]);
    try {
      await solicitar.mutateAsync({ tipo, motivo: motivo.trim(), detalle });
      onDone();
    } catch (err) {
      if (err instanceof ModificacionReglasError) {
        setReglas(err.reglas);
      } else {
        setError(errorMessage(err, "No pudimos registrar la solicitud. Inténtalo de nuevo."));
      }
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-[12px] text-ink-600">
        Tipo de modificación
        <select
          aria-label="Tipo de modificación"
          value={tipo}
          onChange={(event) => cambiarTipo(event.target.value as TipoModificacion)}
          className={SELECT_CLASS}
        >
          {TIPOS.map((t) => (
            <option key={t} value={t}>
              {TIPO_MODIFICACION_LABEL[t]}
            </option>
          ))}
        </select>
      </label>

      {fallo ? (
        <InlineError message={errorMessage(fallo.error, "No pudimos cargar los datos del proyecto. Inténtalo de nuevo.")} />
      ) : cargando ? (
        <Skeleton className="h-32 w-full rounded-[14px]" />
      ) : grilla ? (
        <div data-testid="modificacion-grilla" className="overflow-x-auto rounded-inner border border-border bg-panel">
          <Table className="w-full text-[12.5px]">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Actividad y rubro</TableHead>
                <TableHead scope="col" numeric>Asignado</TableHead>
                {periodos.map((periodo) => (
                  <TableHead key={periodo} scope="col" numeric>{periodo}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filas.map((fila) => {
                const codigo = fila.codigo;
                return (
                  <TableRow key={fila.id}>
                    <TableCell className="text-ink-800 whitespace-normal">
                      {fila.actividad && <span className="font-mono text-[11.5px] text-ink-500">{fila.actividad} · </span>}
                      <span className="font-mono text-[11.5px] text-ink-500">{fila.rubro} </span>
                      {fila.nombre}
                    </TableCell>
                    <TableCell numeric>
                      {tipo === "REPROGRAMACION" ? (
                        <span className="tabular-nums">{formatCOP(toCents(fila.asignado))}</span>
                      ) : (
                        <Input
                          aria-label={`Asignado ${fila.etiqueta}`}
                          inputMode="decimal"
                          value={valorDe(clave("a", codigo), fila.asignado)}
                          onChange={(event) => escribir(clave("a", codigo))(event.target.value)}
                          className={CELDA_CLASS}
                        />
                      )}
                    </TableCell>
                    {periodos.map((periodo) => (
                      <TableCell key={periodo} numeric>
                        <Input
                          aria-label={`Programado ${fila.etiqueta} ${periodo}`}
                          inputMode="decimal"
                          value={valorDe(clave("p", codigo, periodo), celdaActual(fila.id, periodo))}
                          onChange={(event) => escribir(clave("p", codigo, periodo))(event.target.value)}
                          className={CELDA_CLASS}
                        />
                      </TableCell>
                    ))}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : tipo === "CRONOGRAMA" ? (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Campo label="Fecha de inicio">
              <Input
                type="date"
                aria-label="Fecha de inicio"
                value={valorDe("fecha_inicio", proyecto.fecha_inicio ?? "")}
                onChange={(event) => escribir("fecha_inicio")(event.target.value)}
                className="h-10 px-3"
              />
            </Campo>
            <Campo label="Fecha de fin">
              <Input
                type="date"
                aria-label="Fecha de fin"
                value={valorDe("fecha_fin", proyecto.fecha_fin ?? "")}
                onChange={(event) => escribir("fecha_fin")(event.target.value)}
                className="h-10 px-3"
              />
            </Campo>
          </div>
          <ul className="flex flex-col gap-2">
            {(activities.data ?? []).map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 rounded-inner border border-border bg-panel p-2.5">
                <span className="min-w-0 flex-1 text-[12.5px] text-ink-800">
                  <span className="font-mono text-[11.5px] text-ink-500">{a.codigo} </span>
                  {a.nombre}
                </span>
                <Input
                  aria-label={`Semana inicial ${a.codigo}`}
                  inputMode="numeric"
                  value={valorDe(clave("si", a.codigo), String(a.semana_inicio))}
                  onChange={(event) => escribir(clave("si", a.codigo))(event.target.value)}
                  className="h-10 w-16 px-2 text-right"
                />
                <Input
                  aria-label={`Semana final ${a.codigo}`}
                  inputMode="numeric"
                  value={valorDe(clave("sf", a.codigo), String(a.semana_fin))}
                  onChange={(event) => escribir(clave("sf", a.codigo))(event.target.value)}
                  className="h-10 w-16 px-2 text-right"
                />
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {(deliverables.data ?? []).map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 rounded-inner border border-border bg-panel p-2.5">
              <span className="min-w-0 flex-1 text-[12.5px] text-ink-800">
                <span className="font-mono text-[11.5px] text-ink-500">{e.codigo} </span>
                {e.descripcion}
              </span>
              <Input
                aria-label={`Cantidad ${e.codigo}`}
                inputMode="decimal"
                value={valorDe(clave("e", e.codigo), e.cantidad_meta)}
                onChange={(event) => escribir(clave("e", e.codigo))(event.target.value)}
                className="h-10 w-24 px-2 text-right"
              />
            </li>
          ))}
          {(indicators.data ?? []).map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 rounded-inner border border-border bg-panel p-2.5">
              <span className="min-w-0 flex-1 text-[12.5px] text-ink-800">
                <span className="font-mono text-[11.5px] text-ink-500">{i.codigo} </span>
                {i.nombre}
              </span>
              <Input
                aria-label={`Meta ${i.codigo}`}
                inputMode="decimal"
                value={valorDe(clave("i", i.codigo), i.meta)}
                onChange={(event) => escribir(clave("i", i.codigo))(event.target.value)}
                className="h-10 w-24 px-2 text-right"
              />
            </li>
          ))}
        </ul>
      )}

      <Campo label="Motivo">
        <textarea
          aria-label="Motivo"
          value={motivo}
          onChange={(event) => setMotivo(event.target.value)}
          rows={3}
          maxLength={1000}
          className="rounded-12 border border-border-strong bg-input-bg px-3 py-2 text-base text-ink-900 md:text-[13px]"
        />
      </Campo>

      <InlineError message={error} />
      {reglas.length > 0 && (
        <ul data-testid="modificacion-reglas" role="alert" className="list-disc pl-5 text-[13px] text-destructivo">
          {reglas.map((regla, indice) => (
            <li key={`${regla.codigo}-${indice}`}>{regla.mensaje}</li>
          ))}
        </ul>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={solicitar.isPending}>
          Cancelar
        </Button>
        <Button
          type="button"
          disabled={solicitar.isPending || cargando || motivo.trim() === "" || detalle.length === 0}
          onClick={() => void enviar()}
        >
          {solicitar.isPending && <LoaderCircle className="animate-spin" />}
          Enviar solicitud
        </Button>
      </DialogFooter>
    </div>
  );
}

function Campo({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-600">
      {label}
      {children}
    </div>
  );
}
