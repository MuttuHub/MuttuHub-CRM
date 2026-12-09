"use client";

// Hoja imprimible del portafolio (1.5): el PDF sale de «Imprimir» del navegador, como el resto de /print/*
// (decisión de la PO, 2026-11-30), sin motor en el servidor. Lee de la URL los mismos filtros del tablero y pinta
// `GET /dashboard/portfolio`: los colores, porcentajes y montos llegan calculados y aquí solo se escriben. Las
// fechas van en forma larga porque esto es papel (S1), y la hoja se abre en la misma pestaña, así que la barra
// trae «Volver» (respaldo: el tablero) junto a «Imprimir».

import { useSearchParams } from "next/navigation";
import { PrintSheet } from "@/components/print/print-sheet";
import { StatTile } from "@/components/dashboard/shared";
import { errorMessage } from "@/components/proyectos/estructura-ui";
import { ESTADO_PROYECTO_META } from "@/components/proyectos/project-display";
import { formatPct } from "@/components/proyectos/project-kpis-panel";
import { SemaforoChip } from "@/components/proyectos/semaforo-chip";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useProjectsPortfolio, type PortfolioProject, type ProjectsPortfolio } from "@/hooks/projects";
import { fechaLarga } from "@/lib/format/fechas";
import { formatMillones } from "@/lib/format/millones";
import { toCents } from "@/lib/proyectos/money";
import { etiquetaClienteProyecto } from "@/lib/proyectos/posicion-propia";
import { portafolioFiltrosDe } from "@/lib/proyectos/portafolio-print";
import type { EstadoProyecto } from "@prisma/client";

const ERROR_PORTAFOLIO = "No pudimos cargar el portafolio. Inténtalo de nuevo.";
const SIN_DATO = "—";
/** El orden de los estados en el resumen: el mismo del ciclo de vida, no el del objeto que llega. */
const ORDEN_ESTADOS: EstadoProyecto[] = ["PLANIFICACION", "BORRADOR", "EN_EJECUCION", "SUSPENDIDO", "CERRADO", "CANCELADO"];

export function PrintPortafolio() {
  const searchParams = useSearchParams();
  const filtros = portafolioFiltrosDe(searchParams);
  const query = useProjectsPortfolio(filtros);
  const data = query.data;

  return (
    <PrintSheet
      title="Portafolio de proyectos"
      ready={Boolean(data)}
      toolbar={{
        description: "Vista de impresión del portafolio de proyectos.",
        fallbackHref: "/proyectos?vista=tablero",
      }}
    >
      {query.isLoading && !data && (
        <p className="py-20 text-center text-[13px] text-ink-500">Preparando el portafolio…</p>
      )}
      {query.isError && (
        <p role="alert" className="py-20 text-center text-[13px] text-destructivo">
          {errorMessage(query.error, ERROR_PORTAFOLIO)}
        </p>
      )}
      {data && !query.isError && <PortafolioContenido data={data} />}
    </PrintSheet>
  );
}

/** El cuerpo de la hoja: resumen del corte y la tabla de proyectos con sus semáforos. */
function PortafolioContenido({ data }: { data: ProjectsPortfolio }) {
  const { agregado } = data;
  const total = data.proyectos.length;
  const porEstado = ORDEN_ESTADOS.map((estado) => ({ estado, cantidad: data.por_estado[estado] ?? 0 })).filter(
    (fila) => fila.cantidad > 0,
  );
  const atrasadas = `${agregado.atrasadas} ${agregado.atrasadas === 1 ? "actividad atrasada" : "actividades atrasadas"}`;

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <header className="border-b-2 border-ink-950 pb-4">
        <p className="font-display text-[13px] font-extrabold tracking-[0.14em] text-rose-500 uppercase">Muttu Hub</p>
        <h1 className="font-display text-[22px] font-bold tracking-[-0.02em] text-ink-950">Portafolio de proyectos</h1>
        <p className="text-[13px] text-ink-600">
          {`Corte al ${fechaLarga(data.corte)} · ${total} ${total === 1 ? "proyecto" : "proyectos"}`}
        </p>
      </header>

      {!data.confirmado && (
        <p className="text-[12px] text-ink-600">Los umbrales del semáforo son provisionales hasta que se confirmen.</p>
      )}

      <section aria-label="Resumen del portafolio" className="flex min-w-0 flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 print:grid-cols-4">
          <StatTile label="Proyectos" value={total} foot={`Corte ${fechaLarga(data.corte)}`} />
          <StatTile
            label="Avance real promedio"
            value={formatPct(agregado.tecnico.avance_real)}
            foot={`Programado ${formatPct(agregado.tecnico.avance_programado)}`}
          />
          <StatTile
            label="Ejecutado / asignado"
            value={formatPct(agregado.financiero.ea)}
            foot={`Programado ${formatPct(agregado.financiero.ep)}`}
          />
          <StatTile label="Beneficiarios" value={agregado.beneficiarios.total} foot={atrasadas} />
        </div>
        <p className="text-[12.5px] text-ink-600">
          {`Ejecutado ${formatMillones(toCents(agregado.financiero.ejecutado))} de ${formatMillones(
            toCents(agregado.financiero.asignado),
          )} asignados · Programado ${formatMillones(toCents(agregado.financiero.programado))}`}
        </p>
        {porEstado.length > 0 && (
          <p className="text-[12.5px] text-ink-600">
            {`Por estado: ${porEstado.map(({ estado, cantidad }) => `${ESTADO_PROYECTO_META[estado].label} ${cantidad}`).join(" · ")}`}
          </p>
        )}
      </section>

      <section aria-label="Proyectos" className="flex min-w-0 flex-col gap-2">
        <h2 className="font-display text-[15px] font-bold text-ink-950">Proyectos</h2>
        {total === 0 ? (
          <p className="py-8 text-center text-[13px] text-ink-600">No hay proyectos con estos filtros.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Código</TableHead>
                <TableHead>Proyecto</TableHead>
                <TableHead>Cliente</TableHead>
                <TableHead>Línea</TableHead>
                <TableHead>Responsable</TableHead>
                <TableHead>Estado</TableHead>
                <TableHead className="whitespace-normal leading-tight">Semáforo técnico</TableHead>
                <TableHead className="whitespace-normal leading-tight">Semáforo financiero</TableHead>
                <TableHead numeric>Avance real</TableHead>
                <TableHead numeric className="whitespace-normal leading-tight">Ejecutado / asignado</TableHead>
                <TableHead className="whitespace-normal leading-tight">Período</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.proyectos.map((proyecto) => (
                <FilaProyecto key={proyecto.id} proyecto={proyecto} />
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}

function FilaProyecto({ proyecto }: { proyecto: PortfolioProject }) {
  const estado = ESTADO_PROYECTO_META[proyecto.estado];
  const periodo =
    proyecto.fecha_inicio || proyecto.fecha_fin
      ? `${fechaLarga(proyecto.fecha_inicio)} – ${fechaLarga(proyecto.fecha_fin)}`
      : SIN_DATO;

  return (
    <TableRow data-testid={`portafolio-fila-${proyecto.id}`}>
      <TableCell className="font-mono text-[12px] font-semibold text-ink-700 tabular-nums">{proyecto.codigo}</TableCell>
      <TableCell className="font-semibold text-ink-950">{proyecto.nombre}</TableCell>
      <TableCell className="text-[12px] text-ink-700">{etiquetaClienteProyecto(proyecto)}</TableCell>
      <TableCell className="text-[12px] text-ink-700">
        {proyecto.linea_principal ? `${proyecto.linea_principal.codigo} ${proyecto.linea_principal.nombre}` : SIN_DATO}
      </TableCell>
      <TableCell className="text-[12px] text-ink-700">{proyecto.responsable?.nombre ?? SIN_DATO}</TableCell>
      <TableCell className="text-[12px] text-ink-700">{estado.label}</TableCell>
      <TableCell>
        {proyecto.semaforo_tecnico ? <SemaforoChip color={proyecto.semaforo_tecnico} /> : SIN_DATO}
      </TableCell>
      <TableCell>
        {proyecto.semaforo_financiero ? <SemaforoChip color={proyecto.semaforo_financiero} /> : SIN_DATO}
      </TableCell>
      <TableCell className="text-right font-mono text-[12px] tabular-nums">
        {formatPct(proyecto.kpis.tecnico?.avance_real ?? null)}
      </TableCell>
      <TableCell className="text-right font-mono text-[12px] tabular-nums">
        {formatPct(proyecto.kpis.financiero?.ea ?? null)}
      </TableCell>
      <TableCell className="text-[12px] whitespace-normal text-ink-700">{periodo}</TableCell>
    </TableRow>
  );
}
