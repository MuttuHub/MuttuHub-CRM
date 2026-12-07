import { describe, expect, it } from "vitest"

import {
  diaMes,
  diaSemana,
  fechaCalendario,
  fechaHora,
  fechaInstante,
  fechaLarga,
  fechaLargaHora,
  fechaSegun,
  horaInstante,
  mesAnio,
} from "./fechas"

// odd/tasks/formato-fechas.md — S1: «05 oct 2026» en toda la interfaz; «5 de octubre de 2026» en impresos y PDF.
// S2: September is «sep». S3: never the runtime's ICU wording. S4: calendar dates in UTC, instants in Bogotá.

describe("fechaCalendario", () => {
  it.each([
    ["2026-10-05", "05 oct 2026"],
    ["2026-09-30", "30 sep 2026"],
    ["2027-01-01", "01 ene 2027"],
    ["2026-12-31T00:00:00.000Z", "31 dic 2026"],
  ])("reads %j as %j without shifting the day", (valor, esperado) => {
    expect(fechaCalendario(valor)).toBe(esperado)
  })

  it("uses the UTC day of a Date read from a @db.Date column", () => {
    expect(fechaCalendario(new Date(Date.UTC(2026, 9, 5)))).toBe("05 oct 2026")
  })

  // CRM date-input columns are `DateTime`, not `@db.Date`: older rows can carry a time of day.
  it("uses the UTC day of an ISO instant string, like it does for a Date", () => {
    expect(fechaCalendario("2026-08-01T12:00:00.000Z")).toBe("01 ago 2026")
    expect(fechaCalendario("2026-08-01T23:59:59.999Z")).toBe("01 ago 2026")
  })

  it.each([null, undefined, "", "2026-02-30", "2026-02-30T12:00:00Z", "no es fecha", new Date("x")])("shows «—» for %j", (valor) => {
    expect(fechaCalendario(valor as never)).toBe("—")
  })

  it("uses three-letter months only (S2)", () => {
    const meses = Array.from({ length: 12 }, (_, i) => fechaCalendario(`2026-${String(i + 1).padStart(2, "0")}-15`).split(" ")[1])
    expect(meses).toEqual(["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"])
  })
})

describe("fechaInstante", () => {
  it("shows the Bogotá day of an instant (UTC-5): 03:00 UTC is still the previous day", () => {
    expect(fechaInstante("2026-10-06T03:00:00.000Z")).toBe("05 oct 2026")
    expect(fechaInstante(new Date("2026-10-06T05:00:00.000Z"))).toBe("06 oct 2026")
  })

  it("shows «—» for an empty or invalid value", () => {
    expect(fechaInstante(null)).toBe("—")
    expect(fechaInstante("mañana")).toBe("—")
  })
})

describe("fechaHora", () => {
  it.each([
    ["2026-10-05T19:30:00.000Z", "05 oct 2026, 2:30 p. m."],
    ["2026-10-05T05:05:00.000Z", "05 oct 2026, 12:05 a. m."],
    ["2026-10-05T17:00:00.000Z", "05 oct 2026, 12:00 p. m."],
    ["2026-10-05T14:09:00.000Z", "05 oct 2026, 9:09 a. m."],
  ])("shows %j in Bogotá as %j (12-hour clock, A1)", (valor, esperado) => {
    expect(fechaHora(valor)).toBe(esperado)
  })
})

describe("horaInstante and diaSemana (S3: own wording, S4: Bogotá)", () => {
  it.each([
    ["2026-11-06T02:50:00.000Z", "9:50 p. m."],
    ["2026-11-02T15:10:00.000Z", "10:10 a. m."],
    ["2026-10-05T05:05:00.000Z", "12:05 a. m."],
  ])("shows the Bogotá time of %j as %j", (valor, esperado) => {
    expect(horaInstante(valor)).toBe(esperado)
  })

  it.each([
    ["2026-11-06T02:50:00.000Z", "jueves"],
    ["2026-11-02T15:10:00.000Z", "lunes"],
    ["2026-11-04T12:00:00.000Z", "miércoles"],
    ["2026-11-08T12:00:00.000Z", "domingo"],
    ["2026-11-07T12:00:00.000Z", "sábado"],
  ])("shows the Bogotá weekday of %j as %j", (valor, esperado) => {
    expect(diaSemana(valor)).toBe(esperado)
  })

  it("shows «—» for an empty or invalid value", () => {
    expect(horaInstante(null)).toBe("—")
    expect(diaSemana("mañana")).toBe("—")
  })
})

describe("diaMes and mesAnio", () => {
  it("shows a calendar day without the year", () => {
    expect(diaMes("2026-10-25")).toBe("25 oct")
    expect(diaMes("2026-09-03")).toBe("03 sep")
  })

  it("shows the Bogotá day of a real instant without the year when asked", () => {
    expect(diaMes("2026-11-06T02:50:00.000Z", "instante")).toBe("05 nov")
    expect(diaMes("2026-11-24T15:00:00.000Z", "instante")).toBe("24 nov")
    expect(diaMes("mañana", "instante")).toBe("—")
  })

  it("shows a period YYYY-MM", () => {
    expect(mesAnio("2026-09")).toBe("sep 2026")
    expect(mesAnio("2026-13")).toBe("—")
  })
})

describe("fechaLarga (impresos y PDF)", () => {
  it("spells the month and drops the leading zero", () => {
    expect(fechaLarga("2026-10-05")).toBe("5 de octubre de 2026")
    expect(fechaLarga("2026-09-30")).toBe("30 de septiembre de 2026")
  })

  it("reads an instant in Bogotá when asked", () => {
    expect(fechaLarga("2026-10-06T03:00:00.000Z", "instante")).toBe("5 de octubre de 2026")
  })
})

describe("fechaLargaHora (pie de las páginas impresas)", () => {
  it("adds the Bogotá time in the 12-hour clock", () => {
    expect(fechaLargaHora("2026-10-06T03:00:00.000Z")).toBe("5 de octubre de 2026, 10:00 p. m.")
    expect(fechaLargaHora("2026-10-05T05:00:00.000Z")).toBe("5 de octubre de 2026, 12:00 a. m.")
  })

  it("shows «—» for a missing or impossible value", () => {
    expect(fechaLargaHora(null)).toBe("—")
    expect(fechaLargaHora("no-es-fecha")).toBe("—")
  })
})

describe("fechaSegun (S1: pantalla corta, impreso largo)", () => {
  it("writes the short form on screen and the long one on paper", () => {
    expect(fechaSegun("2026-10-05", "pantalla")).toBe("05 oct 2026")
    expect(fechaSegun("2026-10-05", "impreso")).toBe("5 de octubre de 2026")
  })

  it("reads a real instant in Bogotá when asked", () => {
    expect(fechaSegun("2026-10-06T03:00:00.000Z", "pantalla", "instante")).toBe("05 oct 2026")
    expect(fechaSegun("2026-10-06T03:00:00.000Z", "impreso", "instante")).toBe("5 de octubre de 2026")
  })
})
