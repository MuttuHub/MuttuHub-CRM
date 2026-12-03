import { describe, expect, it } from "vitest"

import { etiquetaObjetivo } from "./objetivo"

// PO decision (docs/informe-pendientes-2026-11-27.md §7, item 3b): «OE1» en lugar de «Objetivo 1.».
describe("etiquetaObjetivo", () => {
  it.each([
    ["1", "OE1"],
    ["12", "OE12"],
    ["O1", "OE1"],
    ["o2", "OE2"],
    ["OE3", "OE3"],
    ["oe4", "OE4"],
    ["Objetivo 5", "OE5"],
    [" 6 ", "OE6"],
  ])("labels the objective code %j as %j", (codigo, esperado) => {
    expect(etiquetaObjetivo(codigo)).toBe(esperado)
  })

  it("keeps a code without a number as it is", () => {
    expect(etiquetaObjetivo("Transversal")).toBe("Transversal")
  })
})
