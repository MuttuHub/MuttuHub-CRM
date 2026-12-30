// The one rule for `Tarea.fecha_entrega`. It is a calendar day: the dialogs send «AAAA-MM-DD» and it is stored at UTC
// midnight, so it is compared by its UTC day against today's day in Bogotá, never as an instant. A task is due during
// its whole delivery day and overdue from the next one. Pure: the server and the browser share it.

import { todayInBogota } from "@/lib/proyectos/weeks"

/** Today in Bogotá, as `fecha_entrega` stores a day (UTC midnight): a task is overdue when its date is before this. */
export function entregaDeHoy(now: Date = new Date()): Date {
  return new Date(`${todayInBogota(now)}T00:00:00.000Z`)
}

export function esVencida(fecha: string | Date | null | undefined, now: Date = new Date()): boolean {
  if (!fecha) return false
  const entrega = new Date(fecha).getTime()
  return !Number.isNaN(entrega) && entrega < entregaDeHoy(now).getTime()
}

/** On time = closed on or before the delivery day, both in the Bogotá calendar. */
export function cerradaATiempo(cierre: Date, entrega: Date): boolean {
  return todayInBogota(cierre) <= entrega.toISOString().slice(0, 10)
}
