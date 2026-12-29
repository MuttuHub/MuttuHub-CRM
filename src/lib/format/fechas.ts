// The app's only date formatter (odd/tasks/formato-fechas.md; cleanup plan L3).
// PO decision: «05 oct 2026» en toda la interfaz; «5 de octubre de 2026» en impresos y PDF.
// The text is built from our own month names: `toLocaleDateString("es-CO")` writes «05 oct.», «05 de oct. de» or
// «sept» depending on the runtime's ICU data (S3). `Intl` is only asked for NUMERIC parts, which are stable.

export const SIN_DATO = "—"
const ZONA = "America/Bogota"
const MESES_CORTOS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"] as const
const MESES_LARGOS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
] as const

type Valor = string | Date | null | undefined
type Partes = { anio: number; mes: number; dia: number; hora: number; minuto: number }

const CALENDARIO = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/
const INSTANTE_UTC = /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/

/** A calendar date (`YYYY-MM-DD`, or a `@db.Date` read as UTC midnight): its UTC parts, or null for an impossible day. */
function partesCalendario(valor: Valor): Partes | null {
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) return null
    return { anio: valor.getUTCFullYear(), mes: valor.getUTCMonth() + 1, dia: valor.getUTCDate(), hora: 0, minuto: 0 }
  }
  const texto = typeof valor === "string" ? valor.trim() : ""
  // A full ISO instant in UTC (a `DateTime` column filled from a date input) counts by its UTC day, as a Date does.
  const match = CALENDARIO.exec(texto) ?? INSTANTE_UTC.exec(texto)
  if (!match) return null
  const [anio, mes, dia] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const fecha = new Date(Date.UTC(anio, mes - 1, dia))
  // «2026-02-30» would roll over to March: an impossible day shows «—», never another date.
  if (fecha.getUTCFullYear() !== anio || fecha.getUTCMonth() !== mes - 1 || fecha.getUTCDate() !== dia) return null
  return { anio, mes, dia, hora: 0, minuto: 0 }
}

const RELOJ_BOGOTA = new Intl.DateTimeFormat("en-US", {
  timeZone: ZONA,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
})

/** A real instant: its Bogotá wall-clock parts. */
function partesInstante(valor: Valor): Partes | null {
  if (valor === null || valor === undefined || valor === "") return null
  const fecha = valor instanceof Date ? valor : new Date(valor)
  if (Number.isNaN(fecha.getTime())) return null
  const partes = RELOJ_BOGOTA.formatToParts(fecha)
  const de = (tipo: Intl.DateTimeFormatPartTypes) => Number(partes.find((parte) => parte.type === tipo)?.value)
  return { anio: de("year"), mes: de("month"), dia: de("day"), hora: de("hour"), minuto: de("minute") }
}

const dosDigitos = (n: number) => String(n).padStart(2, "0")
const corta = (p: Partes) => `${dosDigitos(p.dia)} ${MESES_CORTOS[p.mes - 1]} ${p.anio}`
const larga = (p: Partes) => `${p.dia} de ${MESES_LARGOS[p.mes - 1]} de ${p.anio}`
/** «2:30 p. m.»: the 12-hour clock the app shows today through es-CO (assumption A1). */
const hora12 = (p: Partes) => `${p.hora % 12 === 0 ? 12 : p.hora % 12}:${dosDigitos(p.minuto)} ${p.hora < 12 ? "a. m." : "p. m."}`

/** «05 oct 2026» for a calendar date (`YYYY-MM-DD` or a `@db.Date`): read in UTC, so the day never shifts. */
export function fechaCalendario(valor: Valor): string {
  const p = partesCalendario(valor)
  return p ? corta(p) : SIN_DATO
}

/** «05 oct 2026» for a real instant (`created_at`, `updated_at`…), on the Bogotá calendar. */
export function fechaInstante(valor: Valor): string {
  const p = partesInstante(valor)
  return p ? corta(p) : SIN_DATO
}

/** «05 oct 2026, 2:30 p. m.» for a real instant, Bogotá time, 12-hour clock. */
export function fechaHora(valor: Valor): string {
  const p = partesInstante(valor)
  return p ? `${corta(p)}, ${hora12(p)}` : SIN_DATO
}

/**
 * «25 oct» for a date whose year is implied (a project's weeks, a chart axis, a notification). A calendar date by
 * default; `instante` reads a real instant on the Bogotá calendar.
 */
export function diaMes(valor: Valor, origen: "calendario" | "instante" = "calendario"): string {
  const p = origen === "calendario" ? partesCalendario(valor) : partesInstante(valor)
  return p ? `${dosDigitos(p.dia)} ${MESES_CORTOS[p.mes - 1]}` : SIN_DATO
}

/** «2:30 p. m.» for the Bogotá time of a real instant, 12-hour clock (A1). */
export function horaInstante(valor: Valor): string {
  const p = partesInstante(valor)
  return p ? hora12(p) : SIN_DATO
}

const DIAS_SEMANA = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const

/** «jueves» (lowercase) for the Bogotá weekday of a real instant. */
export function diaSemana(valor: Valor): string {
  const p = partesInstante(valor)
  return p ? DIAS_SEMANA[new Date(Date.UTC(p.anio, p.mes - 1, p.dia)).getUTCDay()] : SIN_DATO
}

/** «oct 2026» for a period `YYYY-MM`. */
export function mesAnio(periodo: string | null | undefined): string {
  const match = periodo ? /^(\d{4})-(\d{2})$/.exec(periodo.trim()) : null
  const mes = match ? Number(match[2]) : 0
  return match && mes >= 1 && mes <= 12 ? `${MESES_CORTOS[mes - 1]} ${match[1]}` : SIN_DATO
}

/** «5 de octubre de 2026» for printed pages and PDFs; `instante` reads a real instant on the Bogotá calendar. */
export function fechaLarga(valor: Valor, origen: "calendario" | "instante" = "calendario"): string {
  const p = origen === "calendario" ? partesCalendario(valor) : partesInstante(valor)
  return p ? larga(p) : SIN_DATO
}

/** «5 de octubre de 2026, 2:30 p. m.» for the footer of a printed page («Generado el …»). */
export function fechaLargaHora(valor: Valor): string {
  const p = partesInstante(valor)
  return p ? `${larga(p)}, ${hora12(p)}` : SIN_DATO
}

/** Where the date is being written: the app's screens, or a printed page / PDF (S1). */
export type ContextoFechas = "pantalla" | "impreso"

/** S1 in one call: «05 oct 2026» on screen, «5 de octubre de 2026» on printed pages and PDFs. */
export function fechaSegun(
  valor: Valor,
  contexto: ContextoFechas,
  origen: "calendario" | "instante" = "calendario",
): string {
  if (contexto === "impreso") return fechaLarga(valor, origen)
  return origen === "instante" ? fechaInstante(valor) : fechaCalendario(valor)
}
