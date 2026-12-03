// Live-DB coverage for odd/tasks/cliente-municipio.md (S2-S4): the migration adds the optional
// `clientes.municipio_id` (FK to `municipios`), the trigger `clientes_municipio_en_departamento`,
// which refuses a municipio of another departamento, and a one-time backfill from `ubicacion`.
// Each case runs in its own rolled-back transaction (a refused statement aborts the transaction).
//
// `./require-local-db` must stay the FIRST import.
import "./require-local-db"

import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { db } from "@/lib/db"

const MIGRATION_SQL = readFileSync(
  resolve(process.cwd(), "prisma/migrations/20261201120000_cliente_municipio/migration.sql"),
  "utf8",
)

/** The backfill statement exactly as the migration runs it (between its two markers). */
const BACKFILL_SQL = (() => {
  const match = MIGRATION_SQL.match(/-- backfill:start\n([\s\S]*?)-- backfill:end/)
  if (!match) throw new Error("backfill markers not found in the migration")
  return match[1]
})()

class IntentionalRollback extends Error {}

type Tx = Parameters<Parameters<typeof db.$transaction>[0]>[0]

type Ctx = { usuarioId: string; departamento: string; otro: string; municipioId: string; otroMunicipioId: string }

/** Runs `fn` with a fresh user and two catalogue departamentos, then rolls everything back. */
async function inRollback(fn: (tx: Tx, ctx: Ctx) => Promise<void>) {
  try {
    await db.$transaction(
      async (tx) => {
        const usuario = await tx.usuario.create({
          data: { email: `mun-${randomUUID()}@example.test`, nombre: "Municipio invariant" },
        })
        const departamento = `MUN Departamento ${randomUUID()}`
        const otro = `MUN Otro ${randomUUID()}`
        const municipio = await tx.municipio.create({ data: { nombre: "Ciénaga Prueba", departamento } })
        const otroMunicipio = await tx.municipio.create({ data: { nombre: "Otro Prueba", departamento: otro } })
        await fn(tx, {
          usuarioId: usuario.id,
          departamento,
          otro,
          municipioId: municipio.id,
          otroMunicipioId: otroMunicipio.id,
        })
        throw new IntentionalRollback()
      },
      { timeout: 20_000, maxWait: 10_000 },
    )
  } catch (error) {
    if (!(error instanceof IntentionalRollback)) throw error
  }
}

function base(usuarioId: string) {
  return { nombre: "Municipio invariant client", tipo_cliente: "EMPRESA_PRIVADA" as const, responsable_id: usuarioId }
}

/** The error text of a statement the database refuses ("" when it was accepted). */
async function messageOf(run: (tx: Tx, ctx: Ctx) => Promise<unknown>): Promise<string> {
  let message = ""
  await inRollback(async (tx, ctx) => {
    try {
      await run(tx, ctx)
    } catch (error) {
      message = String(error)
      throw new IntentionalRollback()
    }
  })
  return message
}

describe("clientes.municipio_id (live DB)", () => {
  it("accepts NULL and a municipio of the client's departamento, and clears it", async () => {
    const results: Record<string, unknown> = {}
    await inRollback(async (tx, { usuarioId, departamento, municipioId }) => {
      const sin = await tx.cliente.create({ data: { ...base(usuarioId), departamento } })
      results.sin = sin.municipio_id
      const con = await tx.cliente.create({ data: { ...base(usuarioId), departamento, municipio_id: municipioId } })
      results.con = con.municipio_id === municipioId
      const cleared = await tx.cliente.update({ where: { id: con.id }, data: { municipio_id: null } })
      results.cleared = cleared.municipio_id
    })
    expect(results).toEqual({ sin: null, con: true, cleared: null })
  })

  it("refuses an INSERT with a municipio of another departamento", async () => {
    const message = await messageOf((tx, { usuarioId, departamento, otroMunicipioId }) =>
      tx.cliente.create({ data: { ...base(usuarioId), departamento, municipio_id: otroMunicipioId } }),
    )
    expect(message).toMatch(/no pertenece al departamento del cliente/)
  })

  it("refuses a municipio on a client without departamento", async () => {
    const message = await messageOf((tx, { usuarioId, municipioId }) =>
      tx.cliente.create({ data: { ...base(usuarioId), municipio_id: municipioId } }),
    )
    expect(message).toMatch(/no pertenece al departamento del cliente/)
  })

  it("refuses an UPDATE of the departamento that leaves the municipio behind", async () => {
    const message = await messageOf(async (tx, { usuarioId, departamento, otro, municipioId }) => {
      const cliente = await tx.cliente.create({ data: { ...base(usuarioId), departamento, municipio_id: municipioId } })
      return tx.cliente.update({ where: { id: cliente.id }, data: { departamento: otro } })
    })
    expect(message).toMatch(/no pertenece al departamento del cliente/)
  })

  it("refuses a municipio id that is not in the catalogue (foreign key)", async () => {
    const message = await messageOf((tx, { usuarioId, departamento }) =>
      tx.cliente.create({ data: { ...base(usuarioId), departamento, municipio_id: randomUUID() } }),
    )
    expect(message).toMatch(/municipio_id|Foreign key/i)
  })

  it("backfill fills a client with departamento only on a name match inside it and never touches ubicacion", async () => {
    const results: Record<string, unknown> = {}
    await inRollback(async (tx, { usuarioId, departamento, otro, municipioId }) => {
      const make = (data: { ubicacion?: string | null; departamento?: string | null }) =>
        tx.cliente.create({ data: { ...base(usuarioId), ...data } })
      const exacto = await make({ ubicacion: "  ciénaga prueba ", departamento })
      const otroDepto = await make({ ubicacion: "Ciénaga Prueba", departamento: otro })
      const distinto = await make({ ubicacion: "Ciénaga Pruebas", departamento })
      const sinUbicacion = await make({ ubicacion: null, departamento })

      await tx.$executeRawUnsafe(BACKFILL_SQL)

      const read = (id: string) =>
        tx.cliente.findUniqueOrThrow({ where: { id }, select: { municipio_id: true, ubicacion: true } })
      results.exacto = await read(exacto.id)
      results.otroDepto = (await read(otroDepto.id)).municipio_id
      results.distinto = (await read(distinto.id)).municipio_id
      results.sinUbicacion = (await read(sinUbicacion.id)).municipio_id
      results.esperado = municipioId
    })
    expect(results.exacto).toEqual({ municipio_id: results.esperado, ubicacion: "  ciénaga prueba " })
    expect(results).toMatchObject({ otroDepto: null, distinto: null, sinUbicacion: null })
  })

  it("backfill fills departamento and municipio of a client without departamento when the name is unique in the country", async () => {
    const results: Record<string, unknown> = {}
    await inRollback(async (tx, { usuarioId, departamento, otro }) => {
      const unico = `Único ${randomUUID()}`
      const repetido = `Repetido ${randomUUID()}`
      const municipioUnico = await tx.municipio.create({ data: { nombre: unico, departamento } })
      await tx.municipio.create({ data: { nombre: repetido, departamento } })
      await tx.municipio.create({ data: { nombre: repetido, departamento: otro } })
      // A suspended homonym does not make an active name ambiguous.
      await tx.municipio.create({ data: { nombre: unico.toUpperCase(), departamento: otro, activo: false } })

      const conUnico = await tx.cliente.create({ data: { ...base(usuarioId), ubicacion: ` ${unico.toLowerCase()} ` } })
      const conRepetido = await tx.cliente.create({ data: { ...base(usuarioId), ubicacion: repetido } })

      await tx.$executeRawUnsafe(BACKFILL_SQL)

      const read = (id: string) =>
        tx.cliente.findUniqueOrThrow({ where: { id }, select: { municipio_id: true, departamento: true, ubicacion: true } })
      results.conUnico = await read(conUnico.id)
      results.conRepetido = await read(conRepetido.id)
      results.esperado = { municipio_id: municipioUnico.id, departamento, ubicacion: ` ${unico.toLowerCase()} ` }
      results.repetido = repetido
    })
    expect(results.conUnico).toEqual(results.esperado)
    expect(results.conRepetido).toEqual({ municipio_id: null, departamento: null, ubicacion: results.repetido })
  })

  it("backfill ignores accents and maps the agreed aliases (Bogotá, Cartagena)", async () => {
    const results: Record<string, unknown> = {}
    await inRollback(async (tx, { usuarioId, departamento }) => {
      const token = randomUUID()
      const conTilde = await tx.municipio.create({ data: { nombre: `Medellín ${token}`, departamento } })
      const bogota = await tx.municipio.create({ data: { nombre: "Bogotá, d.c.", departamento } })
      const cartagena = await tx.municipio.create({ data: { nombre: "Cartagena de Indias", departamento } })
      const make = (ubicacion: string, depto: string | null) =>
        tx.cliente.create({ data: { ...base(usuarioId), ubicacion, departamento: depto } })
      const sinTilde = await make(`medellin ${token}`, null)
      const bogotaA = await make("Bogota", departamento)
      const bogotaB = await make(" bogotá ", departamento)
      const cartagenaC = await make("Cartagena", departamento)

      await tx.$executeRawUnsafe(BACKFILL_SQL)

      const read = async (id: string) =>
        (await tx.cliente.findUniqueOrThrow({ where: { id }, select: { municipio_id: true } })).municipio_id
      results.sinTilde = (await read(sinTilde.id)) === conTilde.id
      results.bogotaA = (await read(bogotaA.id)) === bogota.id
      results.bogotaB = (await read(bogotaB.id)) === bogota.id
      results.cartagena = (await read(cartagenaC.id)) === cartagena.id
    })
    expect(results).toEqual({ sinTilde: true, bogotaA: true, bogotaB: true, cartagena: true })
  })

  it("backfill skips a name that two municipios of the same departamento share once accents are ignored", async () => {
    let municipioId: string | null = "not read"
    await inRollback(async (tx, { usuarioId, departamento }) => {
      await tx.municipio.create({ data: { nombre: "Ciénaga Tie", departamento } })
      await tx.municipio.create({ data: { nombre: "Cienaga Tie", departamento } })
      const cliente = await tx.cliente.create({ data: { ...base(usuarioId), departamento, ubicacion: "cienaga tie" } })

      await tx.$executeRawUnsafe(BACKFILL_SQL)

      municipioId = (await tx.cliente.findUniqueOrThrow({ where: { id: cliente.id } })).municipio_id
    })
    expect(municipioId).toBeNull()
  })

  it("backfill skips suspended municipios and clients that already have one", async () => {
    const results: Record<string, unknown> = {}
    await inRollback(async (tx, { usuarioId, departamento, municipioId }) => {
      const suspendido = await tx.municipio.create({ data: { nombre: "Suspendido Prueba", departamento, activo: false } })
      const conSuspendido = await tx.cliente.create({
        data: { ...base(usuarioId), departamento, ubicacion: "Suspendido Prueba" },
      })
      const yaTiene = await tx.cliente.create({
        data: { ...base(usuarioId), departamento, ubicacion: "Suspendido Prueba", municipio_id: municipioId },
      })

      await tx.$executeRawUnsafe(BACKFILL_SQL)

      results.conSuspendido = (await tx.cliente.findUniqueOrThrow({ where: { id: conSuspendido.id } })).municipio_id
      results.yaTiene = (await tx.cliente.findUniqueOrThrow({ where: { id: yaTiene.id } })).municipio_id === municipioId
      results.suspendidoId = suspendido.id !== municipioId
    })
    expect(results).toEqual({ conSuspendido: null, yaTiene: true, suspendidoId: true })
  })
})
