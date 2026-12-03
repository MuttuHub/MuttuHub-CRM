// Day headings and times of the redesigned Historial tab («Jueves 05 nov 2026», «9:50 p. m.»). The dates themselves
// come from `src/lib/format/fechas.ts` (formato-fechas T2); this file only adds the weekday, the grouping key and the
// time of an instant, all read in Bogotá time. Pure functions, no I/O.

import { fechaInstante } from "@/lib/format/fechas";

const ZONA = "America/Bogota";
const SIN_DATO = "—";
const DIA_SEMANA = new Intl.DateTimeFormat("es-CO", { weekday: "long", timeZone: ZONA });

function instante(valor: string): Date | null {
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/** «Jueves 05 nov 2026» for the day of an instant (Bogotá). */
export function tituloDia(valor: string): string {
  const fecha = instante(valor);
  if (!fecha) return SIN_DATO;
  const semana = DIA_SEMANA.format(fecha);
  return `${semana.charAt(0).toUpperCase()}${semana.slice(1)} ${fechaInstante(fecha)}`;
}

/** `YYYY-MM-DD` of an instant in Bogotá: the key that groups the Historial by day. */
export function claveDia(valor: string): string {
  const fecha = instante(valor);
  if (!fecha) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONA, year: "numeric", month: "2-digit", day: "2-digit" }).format(
    fecha,
  );
}

/** «9:50 p. m.» for an instant (Bogotá). */
export function hora(valor: string): string {
  const fecha = instante(valor);
  if (!fecha) return SIN_DATO;
  return fecha.toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", timeZone: ZONA });
}
