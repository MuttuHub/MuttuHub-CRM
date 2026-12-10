/**
 * S7 U3/U4 (RF-04) — the template validators.
 *
 * Pure and framework-free: no `exceljs`, no Next, no Prisma, no DB. Every rule
 * is an exported function `vNN(p, c): ErrorPlantilla[]` that reads the parsed
 * workbook (U2) and the catalog context. `validarPlantilla` composes them,
 * sorts the report by sheet order then row, and caps the error list at
 * `MAX_ERRORES`. Money is compared as exact `bigint` cents (`toCents`), never
 * floats.
 *
 * Structural rule V-01 gates every other rule: when a sheet is missing or its
 * headers do not match, its downstream rules stay silent to avoid cascade noise.
 */
import {
  ENCABEZADOS,
  ENCABEZADOS_ANTERIORES,
  ENCABEZADO_PROYECTO,
  ENCABEZADOS_PRESUPUESTO_POR_RUBRO,
  FORMATO_NUEVO_MENSAJE,
  HOJAS,
  MAX_ERRORES,
  MAX_FILAS_HOJA,
  PLANTILLA_VERSION,
  TIPOS_ACTIVIDAD,
  type HojaKey,
} from "./columns"
import {
  parseFechaCelda,
  parseNumeroColombiano,
  type Celda,
  type Fila,
  type ParsedTemplate,
} from "./parse"
import { rechazoPorRubroDeshabilitado } from "@/lib/api/rubros-proyecto"
import { formatCOP, fromCents, sumCents, toCents, type Cents } from "../money"
import { durationWeeks } from "../weeks"
import { validarSemanas, type TipoActividad } from "../actividad"

/** The catalog data a template's project is validated against. */
export type ContextoValidacion = {
  proyecto: { codigo: string; estado: string }
  /** B6: `nombre` and `deshabilitado` (disabled for THIS project) come from the server loader; older fakes omit them. */
  rubros: { codigo: string; activo: boolean; nombre?: string; deshabilitado?: boolean }[]
  lineas: { id: string; codigo: string; nombre: string; activo: boolean }[]
  municipios: { id: string; nombre: string; departamento: string; codigoDane: string | null; activo: boolean }[]
  usuarios: { id: string; email: string }[]
  /**
   * 3.14 T2: the project states V-02 accepts. Absent means `["BORRADOR"]` (every import before 3.14); the template
   * upload passes `["BORRADOR", "EN_EJECUCION"]`, where an executing project gets a modification request.
   */
  estadosAceptados?: readonly string[]
  /**
   * Re-import (odd/tasks/reimportar-plantilla.md S3, S4): the project's live structure the Excel merges into.
   * Absent on a first import (a project without structure): every rule then reads the Excel alone, as before.
   */
  existente?: EstructuraExistente
}

/**
 * What the project already has, by code. Budget lines carry the rubro code (`null` for a rubro without code, which
 * the Excel can never name) and the amount in cents; `actividadViva: false` marks a line still on a soft-deleted
 * activity (absent = live), so V-12/W-02 add up exactly the lines the writer keeps (T6).
 */
export type EstructuraExistente = {
  proyecto: {
    fechaInicio: string | null
    fechaFin: string | null
    beneficiariosMeta: number | null
    /** Tokens the V-04 resolvers accept: líneas by code («LE03»), municipios as «Nombre (Departamento)». */
    lineas: string[]
    municipios: string[]
  }
  objetivos: { codigo: string }[]
  actividades: { codigo: string; objetivoCodigo: string | null; tipo: TipoActividad; semanaInicio: number; semanaFin: number }[]
  entregables: { codigo: string; actividadCodigo: string }[]
  indicadores: { codigo: string; objetivoCodigo: string }[]
  lineas: { actividadCodigo: string | null; rubroCodigo: string | null; cents: Cents; actividadViva?: boolean }[]
}

/** The project's rows the Excel does not name (by code): kept as they are by the re-import. */
function conservados<T extends { codigo: string }>(vivos: readonly T[], p: ParsedTemplate, key: (typeof HOJAS_CODIGO)[number]): T[] {
  const enExcel = codigosDe(p, key)
  return vivos.filter((vivo) => !enExcel.has(vivo.codigo.trim().toLowerCase()))
}

/** «… no existe en la hoja X», plus «ni en el proyecto» on a re-import. */
function noExiste(que: string, hoja: string, c: ContextoValidacion): string {
  return `${que} no existe en la hoja ${hoja}${c.existente ? " ni en el proyecto" : ""}.`
}

/**
 * S3 (option A, 2026-12-03): on a re-import an empty cell of «2. Proyecto» keeps the project's value, so it is
 * filled from the project before the rules run. Typed cells are left alone. The total is never filled: it is the
 * budget sum (EV-01).
 */
export function completarProyecto(p: ParsedTemplate, e: EstructuraExistente | undefined): ParsedTemplate {
  if (!e) return p
  const vacia = (valor: Celda["valor"]) => textoDe(valor) === ""
  const completa = structuredClone(p)
  const celdas = completa.proyecto
  if (vacia(celdas.fechaInicio.valor) && e.proyecto.fechaInicio) celdas.fechaInicio.valor = e.proyecto.fechaInicio
  if (vacia(celdas.fechaFin.valor) && e.proyecto.fechaFin) celdas.fechaFin.valor = e.proyecto.fechaFin
  if (vacia(celdas.metaBeneficiarios.valor) && e.proyecto.beneficiariosMeta !== null) {
    celdas.metaBeneficiarios.valor = e.proyecto.beneficiariosMeta
  }
  if (vacia(celdas.lineas.valor) && e.proyecto.lineas.length > 0) celdas.lineas.valor = e.proyecto.lineas.join("; ")
  if (vacia(celdas.municipios.valor) && e.proyecto.municipios.length > 0) {
    celdas.municipios.valor = e.proyecto.municipios.join("; ")
  }
  return completa
}

/** One user-facing finding, located on the sheet (rows are 1-based Excel rows). */
export type ErrorPlantilla = {
  regla: string
  hoja: string
  fila: number | null
  columna: string | null
  valor: string | null
  mensaje: string
}

export type ResultadoValidacion = {
  errores: ErrorPlantilla[]
  advertencias: ErrorPlantilla[]
  resumen: Record<string, number>
  truncado: boolean
}

const ZERO = BigInt(0)
const MAX_META = 2_147_483_647
/** `Decimal(15,2)`, duplicated here so the pure lib never imports the API layer. */
export const MONTO_MAXIMO_CENTS = toCents("9999999999999.99")

const HOJAS_CODIGO = ["objetivos", "actividades", "entregables", "indicadores"] as const
const HOJAS_DATOS = ["objetivos", "actividades", "entregables", "indicadores", "presupuesto"] as const
const RE_ENTERO = /^-?\d+$/
/** A plain decimal; `String(1e21)`/`String(1e-7)` are rejected before `toCents`. */
const DECIMAL_PLANO = /^-?\d+(?:\.\d+)?$/
/** The project label rows V-01 requires (the parser exposes no `Cliente` field). */
const ETIQUETAS_PROYECTO_REQUERIDAS: [keyof ParsedTemplate["proyecto"], string][] = [
  ["codigo", "Código"],
  ["lineas", "Líneas estratégicas"],
  ["municipios", "Municipios"],
  ["fechaInicio", "Fecha de inicio"],
  ["fechaFin", "Fecha de fin"],
  ["valorTotal", "Valor total"],
  ["metaBeneficiarios", "Meta de beneficiarios"],
]

// ---------------------------------------------------------------------------
// Cell helpers
// ---------------------------------------------------------------------------

function error(
  regla: string,
  hoja: string,
  fila: number | null,
  columna: string | null,
  valor: unknown,
  mensaje: string,
): ErrorPlantilla {
  return { regla, hoja, fila, columna, valor: valorTexto(valor), mensaje }
}

function valorTexto(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null
  if (valor instanceof Date) return valor.toISOString()
  return String(valor)
}

function celdaDe(fila: Fila, encabezado: string): Celda | undefined {
  return fila.celdas[encabezado]
}

function textoDe(valor: Celda["valor"] | undefined): string {
  if (valor === null || valor === undefined) return ""
  if (valor instanceof Date) return valor.toISOString()
  return String(valor).trim()
}

function textoCelda(fila: Fila, encabezado: string): string {
  return textoDe(celdaDe(fila, encabezado)?.valor)
}

/**
 * A cell's amount as a canonical decimal string, or `null` when not numeric.
 * A finite number is still rejected when `String` renders it in scientific
 * notation (`1e21` -> `"1e+21"`), which `toCents`/`BigInt` cannot read; those
 * cells are reported as invalid input instead of throwing.
 */
export function decimalDeCelda(valor: Celda["valor"] | undefined): string | null {
  if (typeof valor === "number") {
    if (!Number.isFinite(valor)) return null
    const texto = String(valor)
    return DECIMAL_PLANO.test(texto) ? texto : null
  }
  if (typeof valor === "string") return parseNumeroColombiano(valor)
  return null
}

function contarDecimales(dec: string): number {
  const punto = dec.indexOf(".")
  return punto === -1 ? 0 : dec.length - punto - 1
}

/** Integer cell, or `null` when blank or not an integer. */
export function enteroDeCelda(valor: Celda["valor"] | undefined): number | null {
  const dec = decimalDeCelda(valor)
  if (dec === null || !RE_ENTERO.test(dec)) return null
  const numero = Number(dec)
  return Number.isSafeInteger(numero) ? numero : null
}

type DecimalLeido = { ok: true; dec: string; cents: Cents } | { ok: false; motivo: "vacio" | "no_numerico" | "decimales" }

/** Strict decimal (max two decimals), the money-column contract. */
function leerDecimal(valor: Celda["valor"] | undefined): DecimalLeido {
  const crudo = textoDe(valor)
  if (crudo === "") return { ok: false, motivo: "vacio" }
  const dec = decimalDeCelda(valor)
  if (dec === null) return { ok: false, motivo: "no_numerico" }
  if (contarDecimales(dec) > 2) return { ok: false, motivo: "decimales" }
  return { ok: true, dec, cents: toCents(dec) }
}

/** Rounds a canonical decimal string half-up to two decimals. */
export function redondear2(dec: string): string {
  const negativo = dec.startsWith("-")
  const cuerpo = negativo ? dec.slice(1) : dec
  const [entero = "0", fraccion = ""] = cuerpo.split(".")
  const frac3 = `${fraccion}000`.slice(0, 3)
  const base = BigInt(entero) * BigInt(100) + BigInt(frac3.slice(0, 2))
  const total = Number(frac3[2]) >= 5 ? base + BigInt(1) : base
  return fromCents(negativo ? -total : total)
}

/** 1 -> "A", 27 -> "AA". */
function columnLetter(index: number): string {
  let n = index
  let letras = ""
  while (n > 0) {
    const resto = (n - 1) % 26
    letras = String.fromCharCode(65 + resto) + letras
    n = Math.floor((n - 1) / 26)
  }
  return letras
}

/** "A" -> 1, "Z" -> 26, "AA" -> 27; `null`/unknown -> 0 (sorts first). */
function columnIndex(letras: string | null): number {
  if (!letras) return 0
  let n = 0
  for (const caracter of letras.toUpperCase()) {
    const code = caracter.charCodeAt(0) - 64
    if (code < 1 || code > 26) return 0
    n = n * 26 + code
  }
  return n
}

function tokensLista(valor: Celda["valor"] | undefined): string[] {
  return textoDe(valor)
    .split(";")
    .map((token) => token.trim())
    .filter((token) => token !== "")
}

// ---------------------------------------------------------------------------
// Structural gate
// ---------------------------------------------------------------------------

function normalizarEncabezados(valores: string[] | undefined): string[] {
  if (!valores) return []
  const normal = valores.map((valor) => valor.trim().toLowerCase())
  while (normal.length > 0 && normal[normal.length - 1] === "") normal.pop()
  return normal
}

function coincideEncabezado(actual: string[], esperado: readonly string[] | undefined): boolean {
  if (!esperado) return false
  const normal = esperado.map((valor) => valor.trim().toLowerCase())
  return actual.length === normal.length && actual.every((valor, i) => valor === normal[i])
}

/** The current layout, or a previous one (`ENCABEZADOS_ANTERIORES`) still accepted. */
function encabezadosOk(p: ParsedTemplate, key: (typeof HOJAS_DATOS)[number]): boolean {
  const actual = normalizarEncabezados(p.encabezados[key])
  return (
    coincideEncabezado(actual, ENCABEZADOS[key]) ||
    (ENCABEZADOS_ANTERIORES[key] ?? []).some((anterior) => coincideEncabezado(actual, anterior))
  )
}

function estructuraOk(p: ParsedTemplate, key: HojaKey): boolean {
  if (!p.hojasPresentes.includes(HOJAS[key])) return false
  if (key === "proyecto") {
    const normal = normalizarEncabezados(p.encabezados.proyecto)
    if (normal[0] !== "campo" || normal[1] !== "valor") return false
    // A missing required label row is structural: suppress that sheet's rules.
    return ETIQUETAS_PROYECTO_REQUERIDAS.every(([campo]) => p.proyecto[campo].fila !== 0)
  }
  if (key === "instrucciones" || key === "catalogos") return true
  return encabezadosOk(p, key)
}

function compararEncabezados(
  hoja: string,
  actual: string[] | undefined,
  esperado: readonly string[],
): ErrorPlantilla[] {
  const errores: ErrorPlantilla[] = []
  const normal = normalizarEncabezados(actual)
  const exp = esperado.map((valor) => valor.trim().toLowerCase())
  const total = Math.max(normal.length, exp.length)
  for (let i = 0; i < total; i++) {
    if (normal[i] !== exp[i]) {
      const columna = columnLetter(i + 1)
      errores.push(
        error(
          "V-01",
          hoja,
          1,
          columna,
          normal[i] ?? null,
          `El encabezado de la columna ${columna} debe ser «${esperado[i] ?? ""}».`,
        ),
      )
    }
  }
  return errores
}

// ---------------------------------------------------------------------------
// V-01 — structural
// ---------------------------------------------------------------------------

export function v01(p: ParsedTemplate, _c: ContextoValidacion): ErrorPlantilla[] {
  void _c
  const errores: ErrorPlantilla[] = []
  const presentes = new Set(p.hojasPresentes)

  for (const nombre of Object.values(HOJAS)) {
    if (!presentes.has(nombre)) {
      errores.push(error("V-01", nombre, null, null, null, `Falta la hoja «${nombre}».`))
    }
  }

  if (p.version !== PLANTILLA_VERSION) {
    errores.push(
      error(
        "V-01",
        HOJAS.instrucciones,
        2,
        "B",
        p.version,
        `La versión de la plantilla debe ser ${PLANTILLA_VERSION}. ${FORMATO_NUEVO_MENSAJE}`,
      ),
    )
  }

  // A2: the old layout is named, never half-imported — a rubro-only row has no activity to sit on.
  for (const nombre of p.hojasObsoletas) {
    errores.push(
      error("V-01", nombre, null, null, null, `La hoja «${nombre}» ya no hace parte de la plantilla. ${FORMATO_NUEVO_MENSAJE}`),
    )
  }

  if (presentes.has(HOJAS.proyecto)) {
    errores.push(...compararEncabezados(HOJAS.proyecto, p.encabezados.proyecto, ENCABEZADO_PROYECTO))
    for (const [campo, etiqueta] of ETIQUETAS_PROYECTO_REQUERIDAS) {
      if (p.proyecto[campo].fila === 0) {
        errores.push(error("V-01", HOJAS.proyecto, null, "A", etiqueta, `Falta la fila «${etiqueta}» en la hoja ${HOJAS.proyecto}.`))
      }
    }
  }

  for (const key of HOJAS_DATOS) {
    if (!presentes.has(HOJAS[key]) || encabezadosOk(p, key)) continue
    const porRubro =
      key === "presupuesto" &&
      coincideEncabezado(normalizarEncabezados(p.encabezados.presupuesto), ENCABEZADOS_PRESUPUESTO_POR_RUBRO)
    if (porRubro) {
      errores.push(
        error(
          "V-01",
          HOJAS.presupuesto,
          1,
          null,
          null,
          `La hoja ${HOJAS.presupuesto} tiene el formato anterior, por rubro. ${FORMATO_NUEVO_MENSAJE}`,
        ),
      )
    } else {
      errores.push(...compararEncabezados(HOJAS[key], p.encabezados[key], ENCABEZADOS[key]))
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-02 — project identity and state
// ---------------------------------------------------------------------------

const ESTADOS_IMPORTACION_POR_DEFECTO: readonly string[] = ["BORRADOR"]

/** How V-02 names an accepted state after «en» («en Borrador», «en ejecución»). */
const etiquetaEstado = (estado: string): string =>
  estado === "BORRADOR" ? "Borrador" : estado === "EN_EJECUCION" ? "ejecución" : estado.toLowerCase().replace(/_/g, " ")

export function v02(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "proyecto")) return []
  const errores: ErrorPlantilla[] = []

  const codigo = textoDe(p.proyecto.codigo.valor)
  if (codigo.toLowerCase() !== c.proyecto.codigo.trim().toLowerCase()) {
    errores.push(
      error(
        "V-02",
        HOJAS.proyecto,
        p.proyecto.codigo.fila,
        "B",
        codigo,
        `El código de la plantilla no coincide con el del proyecto (${c.proyecto.codigo}).`,
      ),
    )
  }

  const aceptados = c.estadosAceptados ?? ESTADOS_IMPORTACION_POR_DEFECTO
  if (!aceptados.includes(c.proyecto.estado)) {
    errores.push(
      error(
        "V-02",
        HOJAS.proyecto,
        null,
        null,
        c.proyecto.estado,
        `Solo se puede importar la plantilla de un proyecto en ${aceptados.map(etiquetaEstado).join(" o en ")}.`,
      ),
    )
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-03 — dates, total value and beneficiaries
// ---------------------------------------------------------------------------

export function v03(p: ParsedTemplate, _c: ContextoValidacion): ErrorPlantilla[] {
  void _c
  if (!estructuraOk(p, "proyecto")) return []
  const errores: ErrorPlantilla[] = []

  const inicio = parseFechaCelda(p.proyecto.fechaInicio.valor)
  const fin = parseFechaCelda(p.proyecto.fechaFin.valor)

  if (!inicio) {
    errores.push(error("V-03", HOJAS.proyecto, p.proyecto.fechaInicio.fila, "B", textoDe(p.proyecto.fechaInicio.valor), "La fecha de inicio no es válida."))
  }
  if (!fin) {
    errores.push(error("V-03", HOJAS.proyecto, p.proyecto.fechaFin.fila, "B", textoDe(p.proyecto.fechaFin.valor), "La fecha de fin no es válida."))
  }
  if (inicio && fin && inicio >= fin) {
    errores.push(
      error(
        "V-03",
        HOJAS.proyecto,
        p.proyecto.fechaFin.fila,
        "B",
        textoDe(p.proyecto.fechaFin.valor),
        "La fecha de fin debe ser posterior a la fecha de inicio.",
      ),
    )
  }

  // EV-01: the project total is the budget sum and is never typed, so an empty or zero cell (the template of a
  // new project) is fine. Only a typed value that is not an amount is reported.
  const total = leerDecimal(p.proyecto.valorTotal.valor)
  if (!total.ok && total.motivo !== "vacio") {
    const mensaje =
      total.motivo === "decimales"
        ? "El valor total admite máximo dos decimales."
        : "El valor total no es un monto válido."
    errores.push(error("V-03", HOJAS.proyecto, p.proyecto.valorTotal.fila, "B", textoDe(p.proyecto.valorTotal.valor), mensaje))
  } else if (total.ok && total.cents > MONTO_MAXIMO_CENTS) {
    errores.push(error("V-03", HOJAS.proyecto, p.proyecto.valorTotal.fila, "B", total.dec, "El valor total es demasiado alto."))
  }

  const meta = enteroDeCelda(p.proyecto.metaBeneficiarios.valor)
  if (meta === null || meta < 1 || meta > MAX_META) {
    errores.push(
      error(
        "V-03",
        HOJAS.proyecto,
        p.proyecto.metaBeneficiarios.fila,
        "B",
        textoDe(p.proyecto.metaBeneficiarios.valor),
        `La meta de beneficiarios debe ser un entero entre 1 y ${MAX_META}.`,
      ),
    )
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-04 — strategic lines and municipios
// ---------------------------------------------------------------------------

/**
 * T6 (L8): a línea or municipio the project is already linked to stays usable after it is suspended, so an empty
 * «2. Proyecto» cell (filled from the project, S3) or the untouched download never blocks an unrelated import.
 * A suspended one the project does not have yet is still refused.
 */
function lineaAdmitida(linea: ContextoValidacion["lineas"][number], c: ContextoValidacion): boolean {
  if (linea.activo) return true
  const codigo = linea.codigo.trim().toLowerCase()
  return (c.existente?.proyecto.lineas ?? []).some((vinculada) => vinculada.trim().toLowerCase() === codigo)
}

function municipioAdmitido(municipio: ContextoValidacion["municipios"][number], c: ContextoValidacion): boolean {
  if (municipio.activo) return true
  const token = `${municipio.nombre} (${municipio.departamento})`.toLowerCase()
  return (c.existente?.proyecto.municipios ?? []).some((vinculado) => vinculado.trim().toLowerCase() === token)
}

export function resolverLineaToken(
  token: string,
  c: ContextoValidacion,
): { id: string } | null {
  const texto = token.trim()
  const codigo = texto.includes(" - ") ? texto.split(" - ")[0].trim() : texto
  const encontrada =
    c.lineas.find((linea) => linea.codigo.toLowerCase() === codigo.toLowerCase()) ??
    c.lineas.find((linea) => linea.nombre.toLowerCase() === texto.toLowerCase())
  if (!encontrada || !lineaAdmitida(encontrada, c)) return null
  return { id: encontrada.id }
}

export function resolverMunicipioToken(
  token: string,
  c: ContextoValidacion,
): { id: string } | null {
  const texto = token.trim()
  const admitido = (municipio: ContextoValidacion["municipios"][number]) =>
    municipioAdmitido(municipio, c) ? { id: municipio.id } : null
  const porDane = c.municipios.find(
    (municipio) => municipio.codigoDane !== null && municipio.codigoDane.toLowerCase() === texto.toLowerCase(),
  )
  if (porDane) return admitido(porDane)

  const conDepartamento = /^(.*?)\s*\(([^)]*)\)$/.exec(texto)
  if (conDepartamento) {
    const nombre = conDepartamento[1].trim().toLowerCase()
    const departamento = conDepartamento[2].trim().toLowerCase()
    const encontrado = c.municipios.find(
      (municipio) => municipio.nombre.toLowerCase() === nombre && municipio.departamento.toLowerCase() === departamento,
    )
    if (!encontrado) return null
    return admitido(encontrado)
  }

  const porNombre = c.municipios.filter((municipio) => municipio.nombre.toLowerCase() === texto.toLowerCase())
  if (porNombre.length !== 1) return null
  return admitido(porNombre[0])
}

export function v04(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "proyecto")) return []
  const errores: ErrorPlantilla[] = []

  const lineas = tokensLista(p.proyecto.lineas.valor)
  if (lineas.length === 0) {
    errores.push(error("V-04", HOJAS.proyecto, p.proyecto.lineas.fila, "B", null, "Selecciona al menos una línea estratégica."))
  }
  const idsLineas: string[] = []
  for (const token of lineas) {
    const resuelta = resolverLineaToken(token, c)
    if (!resuelta) {
      errores.push(
        error("V-04", HOJAS.proyecto, p.proyecto.lineas.fila, "B", token, `La línea estratégica «${token}» no existe o está suspendida.`),
      )
    } else if (idsLineas.includes(resuelta.id)) {
      errores.push(error("V-04", HOJAS.proyecto, p.proyecto.lineas.fila, "B", token, `La línea estratégica «${token}» está repetida.`))
    } else {
      idsLineas.push(resuelta.id)
    }
  }

  const municipios = tokensLista(p.proyecto.municipios.valor)
  if (municipios.length === 0) {
    errores.push(error("V-04", HOJAS.proyecto, p.proyecto.municipios.fila, "B", null, "Selecciona al menos un municipio."))
  }
  const idsMunicipios: string[] = []
  for (const token of municipios) {
    const resuelto = resolverMunicipioToken(token, c)
    if (!resuelto) {
      errores.push(
        error("V-04", HOJAS.proyecto, p.proyecto.municipios.fila, "B", token, `El municipio «${token}» no existe o está suspendido.`),
      )
    } else if (idsMunicipios.includes(resuelto.id)) {
      errores.push(error("V-04", HOJAS.proyecto, p.proyecto.municipios.fila, "B", token, `El municipio «${token}» está repetido.`))
    } else {
      idsMunicipios.push(resuelto.id)
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-05 — unique codes per sheet
// ---------------------------------------------------------------------------

/** How V-05 names the rows of a sheet in the live-code collision message. */
const PLURAL_HOJA: Record<(typeof HOJAS_CODIGO)[number], string> = {
  objetivos: "objetivos",
  actividades: "actividades",
  entregables: "entregables",
  indicadores: "indicadores",
}

/**
 * T6 (L8): a re-import matches codes trimmed and case-insensitively (S2), so two live codes that differ only in
 * trailing spaces (or case) would be one key with two rows: which one the Excel updates would be arbitrary. The
 * import refuses instead of guessing. A single live code with stray spaces is simply normalized (it matches).
 */
function codigosVivosRepetidos(c: ContextoValidacion): ErrorPlantilla[] {
  const errores: ErrorPlantilla[] = []
  for (const key of HOJAS_CODIGO) {
    const porClave = new Map<string, string[]>()
    for (const { codigo } of c.existente?.[key] ?? []) {
      const clave = codigo.trim().toLowerCase()
      porClave.set(clave, [...(porClave.get(clave) ?? []), codigo])
    }
    for (const codigos of porClave.values()) {
      if (codigos.length < 2) continue
      const codigo = codigos[0].trim()
      errores.push(
        error(
          "V-05",
          HOJAS[key],
          null,
          null,
          codigo,
          `El proyecto tiene ${codigos.length} ${PLURAL_HOJA[key]} con el código «${codigo}» escrito de formas que solo difieren en espacios o mayúsculas (${codigos.map((x) => `«${x}»`).join(", ")}): deja uno solo en el proyecto antes de subir la plantilla.`,
        ),
      )
    }
  }
  return errores
}

export function v05(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  const errores: ErrorPlantilla[] = codigosVivosRepetidos(c)

  for (const key of HOJAS_CODIGO) {
    if (!estructuraOk(p, key)) continue
    const filas = p[key]
    const porCodigo = new Map<string, number[]>()
    for (const fila of filas) {
      const celda = celdaDe(fila, "Código")
      const codigo = textoDe(celda?.valor)
      if (codigo === "") {
        errores.push(error("V-05", HOJAS[key], fila.fila, celda?.columna ?? "A", null, "El código no puede estar vacío."))
        continue
      }
      if (codigo.length > 50) {
        errores.push(error("V-05", HOJAS[key], fila.fila, celda?.columna ?? "A", codigo, "El código es demasiado largo (máximo 50 caracteres)."))
      }
      const clave = codigo.toLowerCase()
      porCodigo.set(clave, [...(porCodigo.get(clave) ?? []), fila.fila])
    }
    for (const filasCodigo of porCodigo.values()) {
      if (filasCodigo.length > 1) {
        for (const numero of filasCodigo) {
          errores.push(error("V-05", HOJAS[key], numero, "A", null, "El código está repetido en esta hoja."))
        }
      }
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-06 — cross-sheet references
// ---------------------------------------------------------------------------

/**
 * T13.8 (S7): the type an activity row's «Tipo» cell names — case and spaces do not matter, and an empty
 * cell (or a 2026.2 sheet without the column) is Normal — or `null` when it names neither type.
 */
/** EV-02: both week cells of a row are empty (a Transversal row then takes the project's weeks). */
export function semanasVacias(fila: Fila): boolean {
  return textoDe(celdaDe(fila, "Semana inicio")?.valor) === "" && textoDe(celdaDe(fila, "Semana fin")?.valor) === ""
}

export function tipoActividadDe(fila: Fila): TipoActividad | null {
  const texto = textoCelda(fila, "Tipo").toLowerCase()
  if (texto === "" || texto === TIPOS_ACTIVIDAD.NORMAL.toLowerCase()) return "NORMAL"
  if (texto === TIPOS_ACTIVIDAD.TRANSVERSAL.toLowerCase()) return "TRANSVERSAL"
  return null
}

/** V-06 for one activity row: a valid type, and an objective only on a Normal activity. */
function referenciaObjetivo(fila: Fila, objetivos: Set<string>, c: ContextoValidacion): ErrorPlantilla | null {
  const tipo = tipoActividadDe(fila)
  if (tipo === null) {
    const celdaTipo = celdaDe(fila, "Tipo")
    const valor = textoDe(celdaTipo?.valor)
    return error(
      "V-06",
      HOJAS.actividades,
      fila.fila,
      celdaTipo?.columna ?? "G",
      valor,
      `El tipo «${valor}» no es válido: usa ${TIPOS_ACTIVIDAD.NORMAL} o ${TIPOS_ACTIVIDAD.TRANSVERSAL}.`,
    )
  }
  const celda = celdaDe(fila, "Código objetivo")
  const referencia = textoDe(celda?.valor)
  if (tipo === "TRANSVERSAL") {
    if (referencia === "") return null
    return error(
      "V-06",
      HOJAS.actividades,
      fila.fila,
      celda?.columna ?? "B",
      referencia,
      "Una actividad transversal no lleva objetivo: deja vacío el código objetivo (va en «Gestión del proyecto»).",
    )
  }
  if (objetivos.has(referencia.toLowerCase())) return null
  return error("V-06", HOJAS.actividades, fila.fila, celda?.columna ?? "B", referencia || null, noExiste(`El objetivo «${referencia}»`, HOJAS.objetivos, c))
}

function codigosDe(p: ParsedTemplate, key: (typeof HOJAS_CODIGO)[number]): Set<string> {
  return new Set(p[key].map((fila) => textoCelda(fila, "Código").toLowerCase()).filter((codigo) => codigo !== ""))
}

export function v06(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  const errores: ErrorPlantilla[] = []
  // S4: on a re-import a reference may name a code only the project has (the Excel merges into it).
  const conProyecto = (codigos: Set<string>, vivos: readonly { codigo: string }[] | undefined) =>
    new Set([...codigos, ...(vivos ?? []).map((vivo) => vivo.codigo.trim().toLowerCase())])
  const objetivos = conProyecto(codigosDe(p, "objetivos"), c.existente?.objetivos)
  const actividades = conProyecto(codigosDe(p, "actividades"), c.existente?.actividades)

  if (estructuraOk(p, "actividades") && estructuraOk(p, "objetivos")) {
    for (const fila of p.actividades) {
      const hallazgo = referenciaObjetivo(fila, objetivos, c)
      if (hallazgo) errores.push(hallazgo)
    }
  }

  if (estructuraOk(p, "entregables") && estructuraOk(p, "actividades")) {
    for (const fila of p.entregables) {
      const celda = celdaDe(fila, "Código actividad")
      const referencia = textoDe(celda?.valor)
      if (!actividades.has(referencia.toLowerCase())) {
        errores.push(
          error("V-06", HOJAS.entregables, fila.fila, celda?.columna ?? "B", referencia || null, noExiste(`La actividad «${referencia}»`, HOJAS.actividades, c)),
        )
      }
    }
  }

  // S5: «la actividad existe» — a budget line names an activity of this same template (or of the project, S4).
  if (estructuraOk(p, "presupuesto") && estructuraOk(p, "actividades")) {
    for (const fila of p.presupuesto) {
      const celda = celdaDe(fila, "Código de actividad")
      const referencia = textoDe(celda?.valor)
      if (!actividades.has(referencia.toLowerCase())) {
        errores.push(
          error("V-06", HOJAS.presupuesto, fila.fila, celda?.columna ?? "A", referencia || null, noExiste(`La actividad «${referencia}»`, HOJAS.actividades, c)),
        )
      }
    }
  }

  if (estructuraOk(p, "indicadores") && estructuraOk(p, "objetivos")) {
    for (const fila of p.indicadores) {
      const celda = celdaDe(fila, "Código objetivo")
      const referencia = textoDe(celda?.valor)
      if (!objetivos.has(referencia.toLowerCase())) {
        errores.push(
          error("V-06", HOJAS.indicadores, fila.fila, celda?.columna ?? "B", referencia || null, noExiste(`El objetivo «${referencia}»`, HOJAS.objetivos, c)),
        )
      }
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-07 — weeks inside the project duration
// ---------------------------------------------------------------------------

export function v07(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "actividades") || !estructuraOk(p, "proyecto")) return []

  const inicio = parseFechaCelda(p.proyecto.fechaInicio.valor)
  const fin = parseFechaCelda(p.proyecto.fechaFin.valor)
  // V-03 already reports unusable dates; without a duration there is no bound.
  if (!inicio || !fin || inicio >= fin) return []
  const duracion = durationWeeks(inicio, fin)

  const errores: ErrorPlantilla[] = []
  for (const fila of p.actividades) {
    // EV-02 (Propuesto, D4): a Transversal row may leave both weeks empty; it then runs the whole project.
    if (tipoActividadDe(fila) === "TRANSVERSAL" && semanasVacias(fila)) continue
    const celdaInicio = celdaDe(fila, "Semana inicio")
    const celdaFin = celdaDe(fila, "Semana fin")
    const semanaInicio = enteroDeCelda(celdaInicio?.valor)
    const semanaFin = enteroDeCelda(celdaFin?.valor)

    if (semanaInicio === null) {
      errores.push(error("V-07", HOJAS.actividades, fila.fila, celdaInicio?.columna ?? "D", textoDe(celdaInicio?.valor), "La semana inicial debe ser un número entero."))
    }
    if (semanaFin === null) {
      errores.push(error("V-07", HOJAS.actividades, fila.fila, celdaFin?.columna ?? "E", textoDe(celdaFin?.valor), "La semana final debe ser un número entero."))
    }
    if (semanaInicio === null || semanaFin === null) continue

    const resultado = validarSemanas(semanaInicio, semanaFin, duracion)
    if (!resultado.ok) {
      errores.push(error("V-07", HOJAS.actividades, fila.fila, celdaFin?.columna ?? "E", `${semanaInicio}-${semanaFin}`, resultado.message))
    }
  }

  // S4: an activity the Excel keeps (not in the sheet) must still fit the project's (possibly new) dates.
  for (const viva of conservados(c.existente?.actividades ?? [], p, "actividades")) {
    const resultado = validarSemanas(viva.semanaInicio, viva.semanaFin, duracion)
    if (!resultado.ok) {
      errores.push(
        error("V-07", HOJAS.actividades, null, null, viva.codigo, `La actividad «${viva.codigo}» del proyecto (no viene en el Excel): ${resultado.message}`),
      )
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-H1 — required text and DB length limits
// ---------------------------------------------------------------------------

const TEXTOS_REQUERIDOS: { key: (typeof HOJAS_CODIGO)[number]; encabezado: string; max: number }[] = [
  { key: "objetivos", encabezado: "Descripción", max: 2000 },
  { key: "actividades", encabezado: "Nombre", max: 300 },
  { key: "entregables", encabezado: "Descripción", max: 2000 },
  { key: "entregables", encabezado: "Unidad", max: 100 },
  { key: "indicadores", encabezado: "Nombre", max: 300 },
]

/** Columns only the previous layout has: optional, but still bounded by the DB limit. */
const TEXTOS_OPCIONALES: { key: (typeof HOJAS_CODIGO)[number]; encabezado: string; max: number }[] = [
  { key: "entregables", encabezado: "Tipo de medio exigido", max: 200 },
  { key: "indicadores", encabezado: "Unidad", max: 100 },
]

export function vH1(p: ParsedTemplate, _c: ContextoValidacion): ErrorPlantilla[] {
  void _c
  const errores: ErrorPlantilla[] = []

  for (const { key, encabezado, max } of TEXTOS_REQUERIDOS) {
    if (!estructuraOk(p, key)) continue
    for (const fila of p[key]) {
      const celda = celdaDe(fila, encabezado)
      const texto = textoDe(celda?.valor)
      if (texto === "") {
        errores.push(error("V-H1", HOJAS[key], fila.fila, celda?.columna ?? null, null, `${encabezado} es obligatorio.`))
      } else if (texto.length > max) {
        errores.push(
          error("V-H1", HOJAS[key], fila.fila, celda?.columna ?? null, texto, `${encabezado} es demasiado largo (máximo ${max} caracteres).`),
        )
      }
    }
  }

  for (const { key, encabezado, max } of TEXTOS_OPCIONALES) {
    if (!estructuraOk(p, key)) continue
    for (const fila of p[key]) {
      const celda = celdaDe(fila, encabezado)
      const texto = textoDe(celda?.valor)
      if (texto.length > max) {
        errores.push(
          error("V-H1", HOJAS[key], fila.fila, celda?.columna ?? null, texto, `${encabezado} es demasiado largo (máximo ${max} caracteres).`),
        )
      }
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-H2 — workbook limits and Excel error cells
// ---------------------------------------------------------------------------

/** Excel error literals the parser can surface from an error or formula cell. */
const ERROR_EXCEL =
  /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!|FIELD!|BLOCKED!|UNKNOWN!|CONNECT!|BUSY!)$/i

function esErrorExcel(valor: Celda["valor"] | undefined): boolean {
  return typeof valor === "string" && ERROR_EXCEL.test(valor.trim())
}

const CELDAS_PROYECTO: (keyof ParsedTemplate["proyecto"])[] = [
  "codigo",
  "lineas",
  "municipios",
  "fechaInicio",
  "fechaFin",
  "valorTotal",
  "metaBeneficiarios",
]

/**
 * Hub guard the SDD lacks (map §3): reports a sheet that exceeded
 * `MAX_FILAS_HOJA` (the parser drops the extra rows) and any Excel error/formula
 * cell (`#REF!`, `#DIV/0!`, ...) found in an input cell.
 */
export function vH2(p: ParsedTemplate, _c: ContextoValidacion): ErrorPlantilla[] {
  void _c
  const errores: ErrorPlantilla[] = []

  for (const [hoja, exceso] of Object.entries(p.excesoFilas)) {
    if (exceso > 0) {
      errores.push(
        error(
          "V-H2",
          hoja,
          null,
          null,
          exceso,
          `La hoja tiene ${exceso} fila(s) más de las ${MAX_FILAS_HOJA} permitidas; las filas sobrantes no se importarán.`,
        ),
      )
    }
  }

  const revisarCelda = (celda: Celda): void => {
    if (esErrorExcel(celda.valor)) {
      errores.push(
        error(
          "V-H2",
          celda.hoja,
          celda.fila,
          celda.columna,
          celda.valor,
          `La celda contiene un error de Excel (${celda.valor}): valor no válido.`,
        ),
      )
    }
  }

  for (const key of CELDAS_PROYECTO) revisarCelda(p.proyecto[key])
  for (const filas of [p.objetivos, p.actividades, p.entregables, p.indicadores, p.presupuesto]) {
    for (const fila of filas) for (const celda of Object.values(fila.celdas)) revisarCelda(celda)
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-08 — every Normal activity has at least one deliverable (a Transversal needs none, EV-02)
// ---------------------------------------------------------------------------

export function v08(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "actividades") || !estructuraOk(p, "entregables")) return []
  // S4: the deliverables the Excel keeps (not in the sheet) still count for their activity.
  const conEntregables = new Set([
    ...p.entregables.map((fila) => textoCelda(fila, "Código actividad").toLowerCase()),
    ...conservados(c.existente?.entregables ?? [], p, "entregables").map((e) => e.actividadCodigo.trim().toLowerCase()),
  ])
  const errores: ErrorPlantilla[] = []
  for (const fila of p.actividades) {
    // EV-02: «Una actividad transversal no requiere entregables».
    if (tipoActividadDe(fila) === "TRANSVERSAL") continue
    const codigo = textoCelda(fila, "Código")
    if (!conEntregables.has(codigo.toLowerCase())) {
      errores.push(
        error("V-08", HOJAS.actividades, fila.fila, celdaDe(fila, "Código")?.columna ?? "A", codigo, `La actividad «${codigo}» no tiene entregables.`),
      )
    }
  }
  for (const viva of conservados(c.existente?.actividades ?? [], p, "actividades")) {
    if (viva.tipo === "TRANSVERSAL" || conEntregables.has(viva.codigo.trim().toLowerCase())) continue
    errores.push(
      error("V-08", HOJAS.actividades, null, null, viva.codigo, `La actividad «${viva.codigo}» del proyecto (no viene en el Excel) se queda sin entregables.`),
    )
  }
  return errores
}

// ---------------------------------------------------------------------------
// V-09 — positive quantities and metas (the activity weight is no longer a sheet column: AJ-02)
// ---------------------------------------------------------------------------

function revisarPositivo(
  fila: Fila,
  encabezado: string,
  hoja: string,
  etiqueta: string,
  columnaPorDefecto: string,
): ErrorPlantilla[] {
  const celda = celdaDe(fila, encabezado)
  const crudo = textoDe(celda?.valor)
  const columna = celda?.columna ?? columnaPorDefecto
  if (crudo === "") return [error("V-09", hoja, fila.fila, columna, null, `${etiqueta} es obligatoria.`)]
  const dec = decimalDeCelda(celda?.valor)
  if (dec === null) return [error("V-09", hoja, fila.fila, columna, crudo, `${etiqueta} no es un número válido.`)]
  const cents = toCents(redondear2(dec))
  if (cents <= ZERO) return [error("V-09", hoja, fila.fila, columna, crudo, `${etiqueta} debe ser mayor que cero.`)]
  if (cents > MONTO_MAXIMO_CENTS) return [error("V-09", hoja, fila.fila, columna, crudo, `${etiqueta} es demasiado alta.`)]
  return []
}

export function v09(p: ParsedTemplate, _c: ContextoValidacion): ErrorPlantilla[] {
  void _c
  const errores: ErrorPlantilla[] = []

  if (estructuraOk(p, "entregables")) {
    for (const fila of p.entregables) {
      errores.push(...revisarPositivo(fila, "Cantidad", HOJAS.entregables, "La cantidad", "D"))
    }
  }

  if (estructuraOk(p, "indicadores")) {
    for (const fila of p.indicadores) {
      errores.push(...revisarPositivo(fila, "Meta", HOJAS.indicadores, "La meta", "D"))
      const celda = celdaDe(fila, "Línea base")
      const crudo = textoDe(celda?.valor)
      if (crudo === "") continue
      const dec = decimalDeCelda(celda?.valor)
      const columna = celda?.columna ?? "F"
      if (dec === null) {
        errores.push(error("V-09", HOJAS.indicadores, fila.fila, columna, crudo, "La línea base no es un número válido."))
        continue
      }
      const cents = toCents(redondear2(dec))
      if (cents < ZERO) {
        errores.push(error("V-09", HOJAS.indicadores, fila.fila, columna, crudo, "La línea base no puede ser negativa."))
      } else if (cents > MONTO_MAXIMO_CENTS) {
        errores.push(error("V-09", HOJAS.indicadores, fila.fila, columna, crudo, "La línea base es demasiado alta."))
      }
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-10 — every objective has at least one activity
// ---------------------------------------------------------------------------

export function v10(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "objetivos") || !estructuraOk(p, "actividades")) return []
  // S4: the activities the Excel keeps (not in the sheet) still count for their objective.
  const conActividades = new Set([
    ...p.actividades.map((fila) => textoCelda(fila, "Código objetivo").toLowerCase()),
    ...conservados(c.existente?.actividades ?? [], p, "actividades").flatMap((a) =>
      a.objetivoCodigo ? [a.objetivoCodigo.trim().toLowerCase()] : [],
    ),
  ])
  const errores: ErrorPlantilla[] = []
  for (const fila of p.objetivos) {
    const codigo = textoCelda(fila, "Código")
    if (!conActividades.has(codigo.toLowerCase())) {
      errores.push(
        error("V-10", HOJAS.objetivos, fila.fila, celdaDe(fila, "Código")?.columna ?? "A", codigo, `El objetivo «${codigo}» no tiene actividades.`),
      )
    }
  }
  for (const vivo of conservados(c.existente?.objetivos ?? [], p, "objetivos")) {
    if (conActividades.has(vivo.codigo.trim().toLowerCase())) continue
    errores.push(
      error("V-10", HOJAS.objetivos, null, null, vivo.codigo, `El objetivo «${vivo.codigo}» del proyecto (no viene en el Excel) se queda sin actividades.`),
    )
  }
  return errores
}

// ---------------------------------------------------------------------------
// V-11 — budget lines: active rubro, one row per activity + rubro, a valid value
// ---------------------------------------------------------------------------

/** The rubro code of a cell: the catalog dropdown writes «R01 - Personal», a bare «R01» works too. */
export function codigoRubroDe(valor: Celda["valor"] | undefined): string {
  const texto = textoDe(valor)
  return texto.includes(" - ") ? texto.split(" - ")[0].trim() : texto
}

export function v11(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "presupuesto")) return []
  const activos = new Set(c.rubros.filter((rubro) => rubro.activo).map((rubro) => rubro.codigo))
  const porCodigo = new Map(c.rubros.map((rubro) => [rubro.codigo, rubro]))
  /** Activity + rubro -> the first row that carries it. */
  const vistas = new Map<string, number>()
  const errores: ErrorPlantilla[] = []

  for (const fila of p.presupuesto) {
    const celdaRubro = celdaDe(fila, "Rubro")
    const codigo = codigoRubroDe(celdaRubro?.valor)
    const columna = celdaRubro?.columna ?? "B"
    if (codigo === "") {
      errores.push(error("V-11", HOJAS.presupuesto, fila.fila, columna, null, "El rubro no puede estar vacío."))
    } else if (!activos.has(codigo)) {
      errores.push(error("V-11", HOJAS.presupuesto, fila.fila, columna, codigo, `El rubro «${codigo}» no existe o está suspendido.`))
    } else {
      // S5: «no se repite la misma combinación actividad + rubro».
      const actividad = textoCelda(fila, "Código de actividad")
      const clave = `${actividad.toLowerCase()}|${codigo}`
      const primera = vistas.get(clave)
      if (primera !== undefined) {
        errores.push(
          error(
            "V-11",
            HOJAS.presupuesto,
            fila.fila,
            columna,
            codigo,
            `La actividad «${actividad}» ya tiene el rubro «${codigo}» en la fila ${primera}: cada combinación de actividad y rubro va en una sola fila.`,
          ),
        )
      } else {
        vistas.set(clave, fila.fila)
      }
    }

    const celdaValor = celdaDe(fila, "Valor")
    const valor = leerDecimal(celdaValor?.valor)
    const columnaValor = celdaValor?.columna ?? "C"
    if (!valor.ok) {
      const mensaje =
        valor.motivo === "decimales"
          ? "El valor admite máximo dos decimales."
          : valor.motivo === "vacio"
            ? "El valor es obligatorio."
            : "El valor no es un monto válido."
      errores.push(error("V-11", HOJAS.presupuesto, fila.fila, columnaValor, textoDe(celdaValor?.valor), mensaje))
    } else if (valor.cents < ZERO) {
      errores.push(error("V-11", HOJAS.presupuesto, fila.fila, columnaValor, valor.dec, "El valor no puede ser negativo."))
    } else if (valor.cents > MONTO_MAXIMO_CENTS) {
      errores.push(error("V-11", HOJAS.presupuesto, fila.fila, columnaValor, valor.dec, "El valor es demasiado alto."))
    } else if (activos.has(codigo)) {
      // B6: the same rule the apply path enforces under the lock, so the dry run never says «válida» first.
      const rubro = porCodigo.get(codigo)!
      const rechazo = rechazoPorRubroDeshabilitado(
        { codigo, nombre: rubro.nombre ?? codigo, deshabilitado: rubro.deshabilitado ?? false },
        valor.cents,
      )
      if (rechazo) errores.push(error("V-11", HOJAS.presupuesto, fila.fila, columna, codigo, rechazo))
    }
  }

  return errores
}

// ---------------------------------------------------------------------------
// V-12 / W-02 — the budget sum against the project total
// ---------------------------------------------------------------------------

/**
 * The template total and the budget sum, or `null` when either cannot be read. An empty total counts as 0:
 * not typed (EV-01).
 */
function totalYSuma(p: ParsedTemplate, c: ContextoValidacion): { total: Cents; suma: Cents } | null {
  if (!estructuraOk(p, "presupuesto") || !estructuraOk(p, "proyecto")) return null
  const leido = leerDecimal(p.proyecto.valorTotal.valor)
  if (!leido.ok && leido.motivo !== "vacio") return null
  const total = leido.ok ? leido : { cents: ZERO }

  const asignados: Cents[] = []
  for (const fila of p.presupuesto) {
    const asignado = leerDecimal(celdaDe(fila, "Valor")?.valor)
    if (asignado.ok && asignado.cents >= ZERO) asignados.push(asignado.cents)
  }
  // S4/S8: the project total is the sum of every line after the merge, so the lines the Excel keeps count too.
  // Same matching as the writer (`fusionarLineas`, T6): an Excel row replaces ONE live line of its activity code +
  // rubro — the one on a live activity, else the first. Every other line is kept and counted: a legacy line, a line
  // whose rubro has no code, and a second line of the same key left on a soft-deleted activity.
  const enExcel = new Set(
    p.presupuesto.map((fila) => `${textoCelda(fila, "Código de actividad").toLowerCase()}|${codigoRubroDe(celdaDe(fila, "Rubro")?.valor)}`),
  )
  const vivas = c.existente?.lineas ?? []
  const reemplazada = new Map<string, number>()
  vivas.forEach((linea, indice) => {
    if (linea.actividadCodigo === null || linea.rubroCodigo === null) return
    const clave = `${linea.actividadCodigo.trim().toLowerCase()}|${linea.rubroCodigo}`
    if (!enExcel.has(clave)) return
    const previa = reemplazada.get(clave)
    const viva = (i: number) => vivas[i].actividadViva !== false
    if (previa === undefined || (!viva(previa) && viva(indice))) reemplazada.set(clave, indice)
  })
  const reemplazadas = new Set(reemplazada.values())
  vivas.forEach((linea, indice) => {
    if (!reemplazadas.has(indice)) asignados.push(linea.cents)
  })
  return { total: total.cents, suma: sumCents(asignados) }
}

function mensajeDiferencia(total: Cents, suma: Cents): string {
  return `El presupuesto suma ${formatCOP(suma)} y el valor total es ${formatCOP(total)} (diferencia ${formatCOP(total - suma)}).`
}

/**
 * V-12: an empty budget cannot back the project total. A funded budget that
 * differs from the total is not an error (PO feedback 2026-10-23): the executed
 * budget is the value the project tracks, so the import takes its sum (W-02).
 * EV-01: with the total not typed (0 or empty) an empty budget is still reported.
 */
export function v12(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  const cifras = totalYSuma(p, c)
  if (!cifras || cifras.suma !== ZERO) return []

  if (cifras.total <= ZERO) {
    return [
      error(
        "V-12",
        HOJAS.presupuesto,
        null,
        "C",
        fromCents(ZERO),
        "El presupuesto está vacío: agrega al menos una línea con actividad, rubro y valor. El valor total del proyecto es la suma de esas líneas.",
      ),
    ]
  }
  return [
    error("V-12", HOJAS.presupuesto, null, "C", fromCents(cifras.total - cifras.suma), mensajeDiferencia(cifras.total, cifras.suma)),
  ]
}

/** W-02 (warning, never blocking): the budget sum replaces a different template total. */
export function w02(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  const cifras = totalYSuma(p, c)
  // EV-01: a total left at 0 or empty was never typed, so there is nothing to replace.
  if (!cifras || cifras.total <= ZERO || cifras.suma === ZERO || cifras.suma === cifras.total) return []

  return [
    error(
      "W-02",
      HOJAS.proyecto,
      p.proyecto.valorTotal.fila,
      "B",
      fromCents(cifras.total),
      `${mensajeDiferencia(cifras.total, cifras.suma)} Se importará ${formatCOP(cifras.suma)} como valor total del proyecto.`,
    ),
  ]
}

// ---------------------------------------------------------------------------
// W-01 — responsable emails (warning, never blocking)
// ---------------------------------------------------------------------------

export function w01(p: ParsedTemplate, c: ContextoValidacion): ErrorPlantilla[] {
  if (!estructuraOk(p, "actividades")) return []
  const registrados = new Set(c.usuarios.map((usuario) => usuario.email.trim().toLowerCase()))
  const advertencias: ErrorPlantilla[] = []

  for (const fila of p.actividades) {
    const celda = celdaDe(fila, "Responsable (correo)")
    const email = textoDe(celda?.valor)
    if (email === "") continue
    if (!registrados.has(email.toLowerCase())) {
      advertencias.push(
        error(
          "W-01",
          HOJAS.actividades,
          fila.fila,
          celda?.columna ?? "F",
          email,
          `El responsable «${email}» no está registrado; la actividad se guardará sin responsable.`,
        ),
      )
    }
  }

  return advertencias
}

// ---------------------------------------------------------------------------
// The composed validator
// ---------------------------------------------------------------------------

const ORDEN_HOJAS: string[] = Object.values(HOJAS)

/** Errors sorted by sheet order, then row, then column. */
function compararError(a: ErrorPlantilla, b: ErrorPlantilla): number {
  const hojaA = ORDEN_HOJAS.indexOf(a.hoja)
  const hojaB = ORDEN_HOJAS.indexOf(b.hoja)
  if (hojaA !== hojaB) return hojaA - hojaB
  const filaA = a.fila ?? 0
  const filaB = b.fila ?? 0
  if (filaA !== filaB) return filaA - filaB
  return columnIndex(a.columna) - columnIndex(b.columna)
}

/**
 * Runs every rule, sorts the report and caps the error list at `MAX_ERRORES`.
 * `resumen` counts every finding (errors and warnings) by rule before the cap,
 * so a truncated list still reports the true per-rule totals.
 */
export function validarPlantilla(p: ParsedTemplate, c: ContextoValidacion): ResultadoValidacion {
  const reglas: ((p: ParsedTemplate, c: ContextoValidacion) => ErrorPlantilla[])[] = [
    v01,
    v02,
    v03,
    v04,
    v05,
    v06,
    v07,
    v08,
    v09,
    v10,
    v11,
    v12,
    vH1,
    vH2,
  ]
  const errores: ErrorPlantilla[] = []
  for (const regla of reglas) errores.push(...regla(p, c))
  const advertencias = [...w01(p, c), ...w02(p, c)]

  errores.sort(compararError)
  advertencias.sort(compararError)

  const resumen: Record<string, number> = {}
  for (const hallazgo of [...errores, ...advertencias]) {
    resumen[hallazgo.regla] = (resumen[hallazgo.regla] ?? 0) + 1
  }

  const truncado = errores.length > MAX_ERRORES
  return {
    errores: truncado ? errores.slice(0, MAX_ERRORES) : errores,
    advertencias,
    resumen,
    truncado,
  }
}

