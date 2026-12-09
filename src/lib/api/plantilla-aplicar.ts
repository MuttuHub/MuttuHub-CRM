// 3.14 T3 (S1, S4): the executor of an approved PLANTILLA plan. `operacionesDePlan` already ordered the writes
// (removals children first, creations parents first, then updates); this module maps each business key to its row
// and writes it inside the caller's single transaction. It decides nothing: the approval validated the plan under
// the locks (`validarPlanPlantilla`) and compares what this wrote against the expected snapshot afterwards.
//
// Budget lines follow the BORRADOR import (`fusionarLineas` over `leerViva`): a created line lands on the project's
// $0 row of the same activity code and rubro, or on the one still hanging from a soft-deleted activity of that code
// (re-pointed at the live one), and only otherwise is inserted. A line is never deleted (D6): removing it is $0.

import { Prisma } from "@prisma/client";
import { decimalFromCents } from "@/lib/api/presupuesto";
import { fusionarLineas, leerViva, type LineaViva } from "@/lib/api/plantilla-import";
import { claveLineaDe } from "@/lib/proyectos/modificaciones";
import { toCents } from "@/lib/proyectos/money";
import { claveCodigo } from "@/lib/proyectos/plantilla/fusion";
import type { OperacionPlan } from "@/lib/proyectos/plantilla-plan";
import type { Diferencia } from "@/lib/proyectos/versiones";

type Elemento = Diferencia["elemento"];
type Accion = OperacionPlan["accion"];
type Valores = Record<string, string | null>;

export type ConteoAplicado = Record<Elemento, Record<Accion, number>>;

/**
 * Business key -> row id of every row the plan touched (created, updated or removed), for the audit. `linea` is the
 * budget line (`ACT|RUBRO`), `lineaEstrategica` the catalog strategic line, `municipio` the catalog municipality.
 */
export type IdsAplicados = {
  objetivo: Map<string, string>;
  actividad: Map<string, string>;
  entregable: Map<string, string>;
  indicador: Map<string, string>;
  linea: Map<string, string>;
  lineaEstrategica: Map<string, string>;
  municipio: Map<string, string>;
};

export type ResultadoAplicacion = { conteo: ConteoAplicado; ids: IdsAplicados };

const cero = (): Record<Accion, number> => ({ crear: 0, actualizar: 0, quitar: 0 });

const claveMunicipio = (m: { nombre: string; departamento: string }) => `${m.nombre} (${m.departamento})`;
const diaUtc = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const dinero = (valor: string) => decimalFromCents(toCents(valor));

/** `ACT|RUBRO|AAAA-MM` (or `RUBRO|AAAA-MM`) -> the line key and the month. */
const partirCelda = (clave: string) => ({ linea: clave.slice(0, clave.lastIndexOf("|")), periodo: clave.slice(clave.lastIndexOf("|") + 1) });
/** `ACT|RUBRO` -> `ACT`; null for a legacy key (bare rubro). */
const actividadDeLinea = (clave: string) => (clave.includes("|") ? clave.slice(0, clave.lastIndexOf("|")) : null);
const rubroDeLinea = (clave: string) => clave.slice(clave.lastIndexOf("|") + 1);

function valor(op: { elemento: Elemento; clave: string }, valores: Valores, campo: string): string {
  const v = valores[campo];
  if (v === undefined || v === null) throw new Error(`Falta el campo «${campo}» de ${op.elemento} «${op.clave}» en el plan.`);
  return v;
}

const tiene = (valores: Valores, campo: string) => Object.prototype.hasOwnProperty.call(valores, campo);

/**
 * Executes `operaciones` (the output of `operacionesDePlan`) on project `proyectoId` inside `tx`. Every catalog
 * reference (rubro by code, strategic line by code, municipality by «Nombre (Departamento)») is resolved before the
 * first write; a key that does not resolve, or a removal or update that finds no row, throws, so the caller's
 * transaction rolls back. Returns what it actually wrote, per element and action, and the ids it touched.
 */
export async function aplicarOperacionesPlantilla(
  tx: Prisma.TransactionClient,
  proyectoId: string,
  operaciones: readonly OperacionPlan[],
): Promise<ResultadoAplicacion> {
  const conteo: ConteoAplicado = {
    proyecto: cero(),
    presupuesto: cero(),
    programacion: cero(),
    objetivo: cero(),
    actividad: cero(),
    entregable: cero(),
    indicador: cero(),
    linea: cero(),
    municipio: cero(),
  };
  const ids: IdsAplicados = {
    objetivo: new Map(),
    actividad: new Map(),
    entregable: new Map(),
    indicador: new Map(),
    linea: new Map(),
    lineaEstrategica: new Map(),
    municipio: new Map(),
  };

  // 1. The project as it is: live structure and every budget line (the BORRADOR reader), and its join rows.
  const [{ viva, lineas }, enlaces] = await Promise.all([
    leerViva(tx, proyectoId),
    tx.proyecto.findUniqueOrThrow({
      where: { id: proyectoId },
      select: {
        lineas: { select: { linea_id: true, principal: true, linea: { select: { codigo: true } } } },
        municipios: { select: { municipio_id: true, municipio: { select: { nombre: true, departamento: true } } } },
      },
    }),
  ]);
  // Live rows by code ignoring case (the partial unique indexes use `lower(codigo)`).
  const objetivos = new Map(viva.objetivos.map((o) => [claveCodigo(o.codigo), o.id]));
  const actividades = new Map(viva.actividades.map((a) => [claveCodigo(a.codigo), a.id]));
  const entregables = new Map(viva.entregables.map((e) => [claveCodigo(e.codigo), e.id]));
  const indicadores = new Map(viva.indicadores.map((i) => [claveCodigo(i.codigo), i.id]));
  // A line by the key the loader gives it; two rows of one key (one on a soft-deleted activity): the live one.
  const lineaPorClave = new Map<string, LineaViva>();
  for (const linea of lineas) {
    const clave = claveLineaDe(linea.rubroCodigo, linea.actividadCodigo);
    if (clave === null) continue;
    const previa = lineaPorClave.get(clave);
    if (!previa || (!previa.actividadViva && linea.actividadViva)) lineaPorClave.set(clave, linea);
  }
  const lineasDelProyecto = new Map(enlaces.lineas.map((l) => [l.linea.codigo, l.linea_id]));
  const municipiosDelProyecto = new Map(enlaces.municipios.map((m) => [claveMunicipio(m.municipio), m.municipio_id]));

  // 2. Catalog references of what is created, resolved before anything is written.
  const creadas = (elemento: Elemento) =>
    operaciones.flatMap((op) => (op.accion === "crear" && op.elemento === elemento ? [op] : []));
  const lineasCreadas = creadas("presupuesto");
  const [rubros, lineasCatalogo, municipiosCatalogo] = await Promise.all([
    lineasCreadas.length === 0
      ? Promise.resolve([])
      : tx.rubro.findMany({
          where: { codigo: { in: [...new Set(lineasCreadas.map((op) => rubroDeLinea(op.clave)))] } },
          select: { id: true, codigo: true },
        }),
    creadas("linea").length === 0
      ? Promise.resolve([])
      : tx.lineaEstrategicaCatalogo.findMany({
          where: { codigo: { in: creadas("linea").map((op) => op.clave) } },
          select: { id: true, codigo: true },
        }),
    creadas("municipio").length === 0
      ? Promise.resolve([])
      : tx.municipio.findMany({
          where: {
            OR: creadas("municipio").map((op) => ({
              nombre: valor(op, op.valores, "nombre"),
              departamento: valor(op, op.valores, "departamento"),
            })),
          },
          select: { id: true, nombre: true, departamento: true },
        }),
  ]);
  const rubroIds = new Map(rubros.flatMap((r) => (r.codigo === null ? [] : [[r.codigo, r.id] as const])));
  const lineaIds = new Map(lineasCatalogo.map((l) => [l.codigo, l.id]));
  const municipioIds = new Map(municipiosCatalogo.map((m) => [claveMunicipio(m), m.id]));
  for (const op of lineasCreadas) {
    if (!rubroIds.has(rubroDeLinea(op.clave))) throw new Error(`El rubro «${rubroDeLinea(op.clave)}» no está en el catálogo.`);
  }
  for (const op of creadas("linea")) {
    if (!lineaIds.has(op.clave)) throw new Error(`La línea estratégica «${op.clave}» no está en el catálogo.`);
  }
  for (const op of creadas("municipio")) {
    if (!municipioIds.has(op.clave)) throw new Error(`El municipio «${op.clave}» no está en el catálogo.`);
  }

  const buscar = (mapa: Map<string, string>, op: OperacionPlan, codigo = op.clave): string => {
    const id = mapa.get(claveCodigo(codigo));
    if (id === undefined) {
      throw new Error(`«${codigo}» no está en el proyecto: no se puede aplicar ${op.accion} de ${op.elemento} «${op.clave}».`);
    }
    return id;
  };
  const lineaDe = (op: { elemento: Elemento; clave: string }, clave: string): string => {
    const id = ids.linea.get(clave) ?? lineaPorClave.get(clave)?.id;
    if (id === undefined) throw new Error(`La línea «${clave}» de ${op.elemento} «${op.clave}» no está en el proyecto.`);
    ids.linea.set(clave, id);
    return id;
  };
  const exigirUna = (count: number, op: OperacionPlan) => {
    if (count !== 1) throw new Error(`La operación ${op.accion} de ${op.elemento} «${op.clave}» no encontró su fila.`);
  };
  /**
   * An activity's objective. Only the explicit "" of the snapshot is a Transversal activity (no objective,
   * `actividades_tipo_objetivo_check`); a code that resolves to no live or created objective aborts, never a
   * Transversal fallback.
   */
  const objetivoDeActividad = (op: OperacionPlan, codigo: string) =>
    codigo === "" ? { tipo: "TRANSVERSAL" as const, objetivo_id: null } : { tipo: "NORMAL" as const, objetivo_id: buscar(objetivos, op, codigo) };
  const borrado = () => ({ deleted_at: new Date() });

  // 3. The writes, in the plan's order.
  for (const op of operaciones) {
    const where = { proyecto_id: proyectoId, deleted_at: null };
    if (op.accion === "quitar") {
      switch (op.elemento) {
        case "objetivo": {
          const id = buscar(objetivos, op);
          exigirUna((await tx.objetivo.updateMany({ where: { id, ...where }, data: borrado() })).count, op);
          objetivos.delete(claveCodigo(op.clave));
          ids.objetivo.set(op.clave, id);
          break;
        }
        case "actividad": {
          const id = buscar(actividades, op);
          exigirUna((await tx.actividad.updateMany({ where: { id, ...where }, data: borrado() })).count, op);
          actividades.delete(claveCodigo(op.clave));
          ids.actividad.set(op.clave, id);
          break;
        }
        case "entregable": {
          const id = buscar(entregables, op);
          exigirUna((await tx.entregable.updateMany({ where: { id, ...where }, data: borrado() })).count, op);
          entregables.delete(claveCodigo(op.clave));
          ids.entregable.set(op.clave, id);
          break;
        }
        case "indicador": {
          const id = buscar(indicadores, op);
          exigirUna((await tx.indicador.updateMany({ where: { id, ...where }, data: borrado() })).count, op);
          indicadores.delete(claveCodigo(op.clave));
          ids.indicador.set(op.clave, id);
          break;
        }
        case "presupuesto":
          await tx.lineaPresupuestal.update({ where: { id: lineaDe(op, op.clave) }, data: { monto_proyectado_cop: dinero("0") } });
          break;
        case "programacion": {
          const { linea, periodo } = partirCelda(op.clave);
          const borradas = await tx.programacionPeriodo.deleteMany({ where: { proyecto_id: proyectoId, linea_id: lineaDe(op, linea), periodo } });
          exigirUna(borradas.count, op);
          break;
        }
        case "linea": {
          const lineaId = lineasDelProyecto.get(op.clave);
          if (lineaId === undefined) throw new Error(`La línea estratégica «${op.clave}» no está en el proyecto.`);
          exigirUna((await tx.proyectoLinea.deleteMany({ where: { proyecto_id: proyectoId, linea_id: lineaId } })).count, op);
          ids.lineaEstrategica.set(op.clave, lineaId);
          break;
        }
        case "municipio": {
          const municipioId = municipiosDelProyecto.get(op.clave);
          if (municipioId === undefined) throw new Error(`El municipio «${op.clave}» no está en el proyecto.`);
          exigirUna((await tx.proyectoMunicipio.deleteMany({ where: { proyecto_id: proyectoId, municipio_id: municipioId } })).count, op);
          ids.municipio.set(op.clave, municipioId);
          break;
        }
      }
      conteo[op.elemento].quitar += 1;
      continue;
    }

    const v = op.valores;
    if (op.accion === "crear") {
      switch (op.elemento) {
        case "proyecto":
          throw new Error("El encabezado del proyecto no se crea.");
        case "objetivo": {
          const orden = Math.max(0, ...viva.objetivos.map((o) => o.orden)) + 1 + conteo.objetivo.crear;
          const { id } = await tx.objetivo.create({
            data: { proyecto_id: proyectoId, codigo: op.clave, descripcion: valor(op, v, "descripcion"), orden },
            select: { id: true },
          });
          objetivos.set(claveCodigo(op.clave), id);
          ids.objetivo.set(op.clave, id);
          break;
        }
        case "actividad": {
          // The plan carries no responsable: a created activity has none until the project assigns it.
          const { id } = await tx.actividad.create({
            data: {
              proyecto_id: proyectoId,
              codigo: op.clave,
              nombre: valor(op, v, "nombre"),
              semana_inicio: Number(valor(op, v, "semana_inicio")),
              semana_fin: Number(valor(op, v, "semana_fin")),
              ...objetivoDeActividad(op, valor(op, v, "objetivo_codigo")),
            },
            select: { id: true },
          });
          actividades.set(claveCodigo(op.clave), id);
          ids.actividad.set(op.clave, id);
          break;
        }
        case "entregable": {
          // The plan carries no «tipo de medio exigido»: a created deliverable starts without one.
          const { id } = await tx.entregable.create({
            data: {
              proyecto_id: proyectoId,
              actividad_id: buscar(actividades, op, valor(op, v, "actividad_codigo")),
              codigo: op.clave,
              descripcion: valor(op, v, "descripcion"),
              cantidad_meta: new Prisma.Decimal(valor(op, v, "cantidad_meta")),
              unidad: valor(op, v, "unidad"),
              tipo_medio_exigido: "",
            },
            select: { id: true },
          });
          entregables.set(claveCodigo(op.clave), id);
          ids.entregable.set(op.clave, id);
          break;
        }
        case "indicador": {
          const lineaBase = v.linea_base ?? null;
          const { id } = await tx.indicador.create({
            data: {
              proyecto_id: proyectoId,
              objetivo_id: buscar(objetivos, op, valor(op, v, "objetivo_codigo")),
              codigo: op.clave,
              nombre: valor(op, v, "nombre"),
              meta: new Prisma.Decimal(valor(op, v, "meta")),
              unidad: valor(op, v, "unidad"),
              linea_base: lineaBase === null ? null : new Prisma.Decimal(lineaBase),
            },
            select: { id: true },
          });
          indicadores.set(claveCodigo(op.clave), id);
          ids.indicador.set(op.clave, id);
          break;
        }
        case "presupuesto": {
          const actividadCodigo = actividadDeLinea(op.clave);
          if (actividadCodigo === null) throw new Error(`La plantilla no crea líneas sin actividad («${op.clave}»).`);
          const rubroCodigo = rubroDeLinea(op.clave);
          const cents = toCents(valor(op, v, "asignado"));
          const actividadId = buscar(actividades, op, actividadCodigo);
          // The BORRADOR import's matching: an existing row of this activity code and rubro is reused.
          const { actualizar, sinCambios } = fusionarLineas([{ actividadCodigo, rubroCodigo, cents }], lineas);
          const reusada = [...actualizar, ...sinCambios][0]?.viva;
          let lineaId: string;
          if (reusada) {
            await tx.lineaPresupuestal.update({
              where: { id: reusada.id },
              data: {
                ...(reusada.actividadId !== actividadId ? { actividad_id: actividadId } : {}),
                monto_proyectado_cop: decimalFromCents(cents),
              },
            });
            lineaId = reusada.id;
          } else {
            const rubroId = rubroIds.get(rubroCodigo);
            if (rubroId === undefined) throw new Error(`El rubro «${rubroCodigo}» no está en el catálogo.`);
            ({ id: lineaId } = await tx.lineaPresupuestal.create({
              data: { proyecto_id: proyectoId, actividad_id: actividadId, rubro_id: rubroId, monto_proyectado_cop: decimalFromCents(cents) },
              select: { id: true },
            }));
          }
          ids.linea.set(op.clave, lineaId);
          break;
        }
        case "programacion":
          await escribirCelda(op.clave, valor(op, v, "valor"));
          break;
        case "linea": {
          const lineaId = lineaIds.get(op.clave);
          if (lineaId === undefined) throw new Error(`La línea estratégica «${op.clave}» no está en el catálogo.`);
          await tx.proyectoLinea.create({ data: { proyecto_id: proyectoId, linea_id: lineaId, principal: valor(op, v, "principal") === "true" } });
          ids.lineaEstrategica.set(op.clave, lineaId);
          break;
        }
        case "municipio": {
          const municipioId = municipioIds.get(op.clave);
          if (municipioId === undefined) throw new Error(`El municipio «${op.clave}» no está en el catálogo.`);
          await tx.proyectoMunicipio.create({ data: { proyecto_id: proyectoId, municipio_id: municipioId } });
          ids.municipio.set(op.clave, municipioId);
          break;
        }
      }
      conteo[op.elemento].crear += 1;
      continue;
    }

    // actualizar: only the fields the plan changes.
    switch (op.elemento) {
      case "proyecto":
        await tx.proyecto.update({
          where: { id: proyectoId },
          data: {
            ...(tiene(v, "valor_total") ? { valor_total: dinero(valor(op, v, "valor_total")) } : {}),
            ...(tiene(v, "fecha_inicio") ? { fecha_inicio: diaUtc(valor(op, v, "fecha_inicio")) } : {}),
            ...(tiene(v, "fecha_fin") ? { fecha_fin: diaUtc(valor(op, v, "fecha_fin")) } : {}),
            ...(tiene(v, "beneficiarios_meta")
              ? { beneficiarios_meta: v.beneficiarios_meta === null ? null : Number(v.beneficiarios_meta) }
              : {}),
          },
        });
        break;
      case "objetivo": {
        const id = buscar(objetivos, op);
        await tx.objetivo.update({ where: { id }, data: { descripcion: valor(op, v, "descripcion") } });
        ids.objetivo.set(op.clave, id);
        break;
      }
      case "actividad": {
        const id = buscar(actividades, op);
        await tx.actividad.update({
          where: { id },
          data: {
            ...(tiene(v, "nombre") ? { nombre: valor(op, v, "nombre") } : {}),
            ...(tiene(v, "semana_inicio") ? { semana_inicio: Number(valor(op, v, "semana_inicio")) } : {}),
            ...(tiene(v, "semana_fin") ? { semana_fin: Number(valor(op, v, "semana_fin")) } : {}),
            ...(tiene(v, "objetivo_codigo") ? objetivoDeActividad(op, v.objetivo_codigo ?? "") : {}),
          },
        });
        ids.actividad.set(op.clave, id);
        break;
      }
      case "entregable": {
        const id = buscar(entregables, op);
        await tx.entregable.update({
          where: { id },
          data: {
            ...(tiene(v, "actividad_codigo") ? { actividad_id: buscar(actividades, op, valor(op, v, "actividad_codigo")) } : {}),
            ...(tiene(v, "descripcion") ? { descripcion: valor(op, v, "descripcion") } : {}),
            ...(tiene(v, "cantidad_meta") ? { cantidad_meta: new Prisma.Decimal(valor(op, v, "cantidad_meta")) } : {}),
            ...(tiene(v, "unidad") ? { unidad: valor(op, v, "unidad") } : {}),
          },
        });
        ids.entregable.set(op.clave, id);
        break;
      }
      case "indicador": {
        const id = buscar(indicadores, op);
        const lineaBase = v.linea_base ?? null;
        await tx.indicador.update({
          where: { id },
          data: {
            ...(tiene(v, "objetivo_codigo") ? { objetivo_id: buscar(objetivos, op, valor(op, v, "objetivo_codigo")) } : {}),
            ...(tiene(v, "nombre") ? { nombre: valor(op, v, "nombre") } : {}),
            ...(tiene(v, "meta") ? { meta: new Prisma.Decimal(valor(op, v, "meta")) } : {}),
            ...(tiene(v, "unidad") ? { unidad: valor(op, v, "unidad") } : {}),
            ...(tiene(v, "linea_base") ? { linea_base: lineaBase === null ? null : new Prisma.Decimal(lineaBase) } : {}),
          },
        });
        ids.indicador.set(op.clave, id);
        break;
      }
      case "presupuesto":
        // `rubro_nombre` is the catalog's name: the plan cannot rename it here, and the reread would catch it.
        if (tiene(v, "asignado")) {
          await tx.lineaPresupuestal.update({ where: { id: lineaDe(op, op.clave) }, data: { monto_proyectado_cop: dinero(valor(op, v, "asignado")) } });
        }
        break;
      case "programacion":
        await escribirCelda(op.clave, valor(op, v, "valor"));
        break;
      case "linea": {
        const lineaId = lineasDelProyecto.get(op.clave);
        if (lineaId === undefined) throw new Error(`La línea estratégica «${op.clave}» no está en el proyecto.`);
        const { count } = await tx.proyectoLinea.updateMany({
          where: { proyecto_id: proyectoId, linea_id: lineaId },
          data: { principal: valor(op, v, "principal") === "true" },
        });
        exigirUna(count, op);
        ids.lineaEstrategica.set(op.clave, lineaId);
        break;
      }
      case "municipio":
        // A municipality has no field of its own: only its presence changes.
        throw new Error(`El municipio «${op.clave}» no tiene campos que actualizar.`);
    }
    conteo[op.elemento].actualizar += 1;
  }
  return { conteo, ids };

  /** A cell is one row per line and month (`linea_id_periodo`): a $0 cell left on a reused line is overwritten. */
  async function escribirCelda(clave: string, texto: string): Promise<void> {
    const { linea, periodo } = partirCelda(clave);
    const lineaId = lineaDe({ elemento: "programacion", clave }, linea);
    await tx.programacionPeriodo.upsert({
      where: { linea_id_periodo: { linea_id: lineaId, periodo } },
      create: { proyecto_id: proyectoId, linea_id: lineaId, periodo, valor: dinero(texto) },
      update: { valor: dinero(texto) },
    });
  }
}
