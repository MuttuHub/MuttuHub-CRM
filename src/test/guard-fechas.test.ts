// Guard for odd/tasks/formato-fechas.md S5 (cleanup plan L3): no date is formatted through `Intl.*Format` or
// `toLocale*String` outside `src/lib/format`. Dates go through `src/lib/format/fechas.ts`, whose output never depends
// on the runtime's ICU data (S3). Numbers (`Intl.NumberFormat`, `n.toLocaleString("es-CO", { maximumFractionDigits })`)
// are out of scope. The ESLint `no-restricted-syntax` rule in eslint.config.mjs enforces the same thing while editing.

import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { lineOf, rel, SRC_ROOT } from "./guard-utils"

/** The one place allowed to ask `Intl` for date parts. */
const FORMAT_DIR = "lib/format"

/** Every `.ts`/`.tsx` file under `src/` (tests included), minus `src/lib/format`. */
function sources(dir: string = SRC_ROOT): string[] {
  // `withFileTypes` saves one stat per file: the walk reads every source and is slow on a /mnt/c checkout.
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    const relative = rel(full)
    if (relative === FORMAT_DIR || relative.startsWith(`${FORMAT_DIR}/`)) return []
    if (entry.isDirectory()) return sources(full)
    return /\.tsx?$/.test(entry.name) ? [full] : []
  })
}

const DATE_OPTION = "weekday|era|year|month|day|hour|minute|second|timeZone|timeZoneName|dateStyle|timeStyle|dayPeriod|hourCycle|hour12"

/** Date formatting through the runtime: the date-only APIs, and `toLocaleString` asked for date or time parts. */
const DATE_FORMATTING = [
  /\bIntl\s*\.\s*(?:DateTimeFormat|RelativeTimeFormat)\b/g,
  /\.\s*toLocale(?:Date|Time)String\s*\(/g,
  new RegExp(String.raw`\.\s*toLocaleString\s*\([^)]*\b(?:${DATE_OPTION})\s*:`, "g"),
]

describe("date formatting guard (formato-fechas S5)", () => {
  it("formats no date through Intl.*Format or toLocale*String outside src/lib/format", () => {
    const files = sources()
    expect(files.length).toBeGreaterThan(100)
    const offenders = files.flatMap((file) => {
      const text = readFileSync(file, "utf8")
      return DATE_FORMATTING.flatMap((pattern) =>
        [...text.matchAll(pattern)].map((match) => `${rel(file)}:${lineOf(text, match.index ?? 0)} ${match[0]}`),
      )
    })
    expect(offenders).toEqual([])
  }, 60_000)

  it("still lets numbers through toLocaleString and Intl.NumberFormat", () => {
    const numero = 'ratio.toLocaleString("es-CO", { maximumFractionDigits: 2 }); new Intl.NumberFormat("es-CO")'
    expect(DATE_FORMATTING.some((pattern) => new RegExp(pattern.source).test(numero))).toBe(false)
    // Split so this file does not match its own pattern.
    const fecha = "hoy.toLocale" + 'String("es-CO", { day: "numeric" })'
    expect(DATE_FORMATTING.some((pattern) => new RegExp(pattern.source).test(fecha))).toBe(true)
  })
})
