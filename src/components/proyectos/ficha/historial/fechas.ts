// Day headings and times of the redesigned Historial tab («Jueves 05 nov 2026», «9:50 p. m.»). The text comes from
// `src/lib/format/fechas.ts` (formato-fechas T2, T5); this file only capitalises the weekday and keys the days, all read
// in Bogotá time. Pure functions, no I/O.

import { diaSemana, fechaInstante, horaInstante } from "@/lib/format/fechas";
import { todayInBogota } from "@/lib/proyectos/weeks";

const SIN_DATO = "—";

function instante(valor: string): Date | null {
  const fecha = new Date(valor);
  return Number.isNaN(fecha.getTime()) ? null : fecha;
}

/** «Jueves 05 nov 2026» for the day of an instant (Bogotá). */
export function tituloDia(valor: string): string {
  const fecha = instante(valor);
  if (!fecha) return SIN_DATO;
  const semana = diaSemana(fecha);
  return `${semana.charAt(0).toUpperCase()}${semana.slice(1)} ${fechaInstante(fecha)}`;
}

/** `YYYY-MM-DD` of an instant in Bogotá: the key that groups the Historial by day. */
export function claveDia(valor: string): string {
  const fecha = instante(valor);
  if (!fecha) return "";
  return todayInBogota(fecha);
}

/** «9:50 p. m.» for an instant (Bogotá). */
export function hora(valor: string): string {
  return horaInstante(valor);
}
