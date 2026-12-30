import { describe, expect, it } from "vitest"
import { cerradaATiempo, entregaDeHoy, esDeHoy, esVencida } from "./entrega"

const ENTREGA = "2026-12-30T00:00:00.000Z"
/** A Bogotá wall-clock time. */
const bogota = (texto: string) => new Date(`${texto}:00.000-05:00`)

describe("entregaDeHoy", () => {
  it("is today's Bogotá day at UTC midnight, also after 7 p. m. when UTC is already tomorrow", () => {
    expect(entregaDeHoy(bogota("2026-12-30T08:00")).toISOString()).toBe(ENTREGA)
    expect(entregaDeHoy(bogota("2026-12-30T20:00")).toISOString()).toBe(ENTREGA)
  })
})

describe("esVencida", () => {
  it("is not overdue the evening before nor at any time of the delivery day", () => {
    expect(esVencida(ENTREGA, bogota("2026-12-29T20:00"))).toBe(false)
    expect(esVencida(ENTREGA, bogota("2026-12-30T00:01"))).toBe(false)
    expect(esVencida(ENTREGA, bogota("2026-12-30T23:59"))).toBe(false)
  })

  it("is overdue from the day after, for an ISO string, a bare day or a Date", () => {
    const despues = bogota("2026-12-31T00:01")
    expect(esVencida(ENTREGA, despues)).toBe(true)
    expect(esVencida("2026-12-30", despues)).toBe(true)
    expect(esVencida(new Date(ENTREGA), despues)).toBe(true)
  })

  it("is never overdue without a valid date", () => {
    expect(esVencida(null)).toBe(false)
    expect(esVencida(undefined)).toBe(false)
    expect(esVencida("no es fecha")).toBe(false)
  })
})

describe("esDeHoy", () => {
  it("is true during the whole delivery day in Bogotá and on no other day", () => {
    expect(esDeHoy(ENTREGA, bogota("2026-12-29T20:00"))).toBe(false)
    expect(esDeHoy(ENTREGA, bogota("2026-12-30T00:01"))).toBe(true)
    expect(esDeHoy(ENTREGA, bogota("2026-12-30T23:59"))).toBe(true)
    expect(esDeHoy(ENTREGA, bogota("2026-12-31T00:01"))).toBe(false)
    expect(esDeHoy(null)).toBe(false)
  })
})

describe("cerradaATiempo", () => {
  it("counts the whole delivery day and nothing after it", () => {
    const entrega = new Date(ENTREGA)
    expect(cerradaATiempo(bogota("2026-12-29T10:00"), entrega)).toBe(true)
    expect(cerradaATiempo(bogota("2026-12-30T22:00"), entrega)).toBe(true)
    expect(cerradaATiempo(bogota("2026-12-31T00:01"), entrega)).toBe(false)
  })
})
