import { describe, expect, it } from "vitest"
import { MENSAJE_RANGO_FECHAS } from "./rango-fechas"
import {
  DESCRIPCION_MAX,
  cuerpoDeCambios,
  validarDatosGenerales,
  type CampoDatosGenerales,
  type DatosGenerales,
} from "./editar-datos-generales"

const BASE: DatosGenerales = {
  nombre: "Fortalecimiento",
  descripcion: "Alcance",
  responsableId: "u1",
  fechaInicio: "2026-01-05",
  fechaFin: "2026-03-30",
  beneficiarios: "120",
  lineas: [
    { id: "l1", principal: true },
    { id: "l2", principal: false },
  ],
  municipioIds: ["m1", "m2"],
  etiquetas: ["Reconstrucción"],
}

describe("validarDatosGenerales", () => {
  it("does not validate a project value: it is derived from the budget (S2)", () => {
    expect(validarDatosGenerales(BASE, "BORRADOR")).toBeNull()
  })

  it("accepts valid data in both modes", () => {
    expect(validarDatosGenerales(BASE, "BORRADOR")).toBeNull()
    expect(validarDatosGenerales(BASE, "EN_EJECUCION")).toBeNull()
  })

  it.each<[CampoDatosGenerales, Partial<DatosGenerales>, string]>([
    ["nombre", { nombre: "  " }, "El nombre del proyecto es obligatorio."],
    ["descripcion", { descripcion: "x".repeat(DESCRIPCION_MAX + 1) }, "La descripción no puede superar 2000 caracteres."],
    ["fechaInicio", { fechaInicio: "" }, "Completa las fechas de inicio y fin."],
    ["fechaFin", { fechaInicio: "2026-03-30" }, MENSAJE_RANGO_FECHAS],
    ["beneficiarios", { beneficiarios: "0" }, "El número de beneficiarios debe ser mayor que cero."],
    ["beneficiarios", { beneficiarios: "1.5" }, "El número de beneficiarios debe ser mayor que cero."],
    ["lineas", { lineas: [] }, "Selecciona al menos una línea estratégica."],
    ["lineas", { lineas: [{ id: "l1", principal: false }] }, "Marca una línea estratégica como principal."],
    ["municipios", { municipioIds: [] }, "Selecciona al menos un municipio."],
  ])("rejects an invalid %s in BORRADOR", (campo, cambio, mensaje) => {
    expect(validarDatosGenerales({ ...BASE, ...cambio }, "BORRADOR")).toEqual({ campo, mensaje })
  })

  it("lets BORRADOR leave beneficiarios empty but not EN_EJECUCION", () => {
    expect(validarDatosGenerales({ ...BASE, beneficiarios: "" }, "BORRADOR")).toBeNull()
    expect(validarDatosGenerales({ ...BASE, beneficiarios: "" }, "EN_EJECUCION")).toEqual({
      campo: "beneficiarios",
      mensaje: "El número de beneficiarios debe ser mayor que cero.",
    })
  })

  it("ignores the fields that are read-only during execution", () => {
    const roto = { ...BASE, nombre: "", lineas: [], municipioIds: [] }
    expect(validarDatosGenerales(roto, "EN_EJECUCION")).toBeNull()
  })
})

describe("cuerpoDeCambios", () => {
  it("is empty when nothing changed", () => {
    expect(cuerpoDeCambios(BASE, { ...BASE }, "BORRADOR")).toEqual({})
  })

  it("sends only the changed fields in BORRADOR", () => {
    const actual = { ...BASE, nombre: " Nuevo ", municipioIds: ["m2"] }
    expect(cuerpoDeCambios(BASE, actual, "BORRADOR")).toEqual({
      nombre: "Nuevo",
      municipio_ids: ["m2"],
    })
  })

  // S2 (T11): the project value is the sum of the budget lines; the form never sends it.
  it("never sends valor_total, even if a stale caller still carries a value", () => {
    const inicial = { ...BASE, valorTotal: "180000000" }
    const actual = { ...BASE, nombre: "Otro", valorTotal: "200000000" }
    expect(cuerpoDeCambios(inicial, actual, "BORRADOR")).toEqual({ nombre: "Otro" })
  })

  it("treats a reordered selection as unchanged and a principal flip as a change", () => {
    expect(cuerpoDeCambios(BASE, { ...BASE, municipioIds: ["m2", "m1"], lineas: [...BASE.lineas].reverse() }, "BORRADOR")).toEqual({})
    const volteada = [
      { id: "l1", principal: false },
      { id: "l2", principal: true },
    ]
    expect(cuerpoDeCambios(BASE, { ...BASE, lineas: volteada }, "BORRADOR")).toEqual({ lineas: volteada })
  })

  it("sends a blank description to clear it and null to clear beneficiaries (BORRADOR)", () => {
    expect(cuerpoDeCambios(BASE, { ...BASE, descripcion: "  ", beneficiarios: "" }, "BORRADOR")).toEqual({
      descripcion: "",
      beneficiarios_meta: null,
    })
  })

  it("sends the responsable in EN_EJECUCION when it changed, and never a blank one", () => {
    expect(cuerpoDeCambios(BASE, { ...BASE, responsableId: "u2" }, "EN_EJECUCION")).toEqual({ responsable_id: "u2" })
    expect(cuerpoDeCambios(BASE, { ...BASE, responsableId: "" }, "EN_EJECUCION")).toEqual({})
  })

  it("never sends the baseline fields in EN_EJECUCION", () => {
    const actual = { ...BASE, nombre: "Otro", fechaFin: "2027-01-01", descripcion: "Nueva", beneficiarios: "150" }
    expect(cuerpoDeCambios(BASE, actual, "EN_EJECUCION")).toEqual({ descripcion: "Nueva", beneficiarios_meta: 150 })
  })

  it("T1 (S1): sends the tags when the set changed, in both modes", () => {
    const actual = { ...BASE, etiquetas: ["Reconstrucción", "Fábrica Milagro"] }
    expect(cuerpoDeCambios(BASE, actual, "BORRADOR")).toEqual({ etiquetas: ["Reconstrucción", "Fábrica Milagro"] })
    expect(cuerpoDeCambios(BASE, actual, "EN_EJECUCION")).toEqual({ etiquetas: ["Reconstrucción", "Fábrica Milagro"] })
  })

  it("T1 (S1): sends [] to clear the tags, and nothing when only their order changed", () => {
    expect(cuerpoDeCambios(BASE, { ...BASE, etiquetas: [] }, "BORRADOR")).toEqual({ etiquetas: [] })
    const dos = { ...BASE, etiquetas: ["A", "B"] }
    expect(cuerpoDeCambios(dos, { ...dos, etiquetas: ["B", "A"] }, "EN_EJECUCION")).toEqual({})
  })
})
