// GET /api/v1/dashboard/my-summary — cara "Mi resumen" (PRD §7.1): SIEMPRE
// scope "own" (los datos de quien llama), sea cual sea su rol.
//
// Filtros comunes (PRD §7.2): `desde`/`hasta` aplican sobre
// Tarea.fecha_entrega; `tipo_cliente` vía cliente. `responsable_id` no aplica:
// el scope es "own" por definición.
//
// Buckets (definiciones documentadas):
// - activas: tareas propias abiertas (OPEN_TASK_STATES, sin borrar).
// - vencidas: activas con fecha_entrega < inicio del día actual (misma regla
//   del motor de alertas src/lib/alerts.ts).
// - hoy: bucket pequeño del motor de alertas (fecha_entrega en [hoy, mañana))
//   para enlazar la campana de notificaciones (PRD §4.4).
// - compromisos_pendientes: tareas propias abiertas con origen CRM o AMBOS
//   (schema OrigenTarea); `vencidos` = su subconjunto vencido.
// - clientes_asignados: clientes sin borrar donde yo soy el responsable.
// - proyectos_en_ejecucion (S2.7, RNF-C01): proyectos EN_EJECUCION (BORRADOR
//   queda fuera). Alcance de lectura de proyectos (`projectListWhere`): ADM/GER
//   todos, un COORDINADOR solo con membresía activa, el resto ninguno.
// - oportunidades_en_prospeccion (S2.7): oportunidades en fase PROSPECCION aún
//   abiertas (ni GANADA ni PERDIDA) de mis clientes (alcance "own").

import { ALIADOS_ACTIVOS_COUNT, etiquetaClienteProyecto } from "@/lib/proyectos/posicion-propia";
import { NextResponse } from "next/server";
import type { OrigenTarea } from "@prisma/client";
import { db } from "@/lib/db";
import { withApiErrorHandling } from "@/lib/api/handler";
import { requireApiUser } from "@/lib/supabase/server";
import { OPEN_TASK_STATES } from "@/lib/api/crm";
import { aliadosActivos, canReadProjectList, projectListWhere } from "@/lib/api/projects";
import { PROJECT_MEMBER_ROLES } from "@/lib/permissions";
import { addLocalDays } from "@/lib/alerts";
import { entregaDeHoy } from "@/lib/entrega";
import {
  clienteScopeWhere,
  parseDashboardFilters,
  rangoDeFechasNullable,
  tareaScopeWhere,
} from "@/lib/dashboard";

export const dynamic = "force-dynamic";

/** Orígenes que definen un compromiso del CRM (schema OrigenTarea). */
const ORIGENES_COMPROMISO: readonly OrigenTarea[] = ["CRM", "AMBOS"];

export const GET = withApiErrorHandling(
  "dashboard/my-summary",
  "No pudimos cargar tu resumen. Inténtalo de nuevo.",
  async (request: Request) => {
    const auth = await requireApiUser();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const parsed = parseDashboardFilters(url);
    if (!parsed.ok) return parsed.response;
    const filters = parsed.filters;

    const inicioHoy = entregaDeHoy();
    const inicioManana = addLocalDays(inicioHoy, 1);

    const rango = rangoDeFechasNullable(filters);
    const where = tareaScopeWhere("own", auth.usuario, filters, {
      estado: OPEN_TASK_STATES,
      ...(rango && { fecha_entrega: rango }),
    });

    // S4 (PO matrix 2026-10-19): both member roles see their projects; the
    // membership clause below keeps the group scoped to them.
    const veProyectos =
      canReadProjectList(auth.usuario) || PROJECT_MEMBER_ROLES.includes(auth.usuario.rol);

    const [tareas, clientes, proyectos, oportunidades] = await Promise.all([
      db.tarea.findMany({
        where,
        select: { id: true, titulo: true, estado: true, fecha_entrega: true, origen: true },
        orderBy: { fecha_entrega: "asc" },
      }),
      db.cliente.findMany({
        where: { deleted_at: null, responsable_id: auth.usuario.id },
        select: { id: true, nombre: true, estado: true, prioridad: true },
        orderBy: { nombre: "asc" },
      }),
      veProyectos
        ? db.proyecto.findMany({
            where: projectListWhere(auth.usuario, { estado: "EN_EJECUCION" }),
            select: {
              id: true,
              codigo: true,
              nombre: true,
              cliente: { select: { id: true, nombre: true } },
              // S12: «Posición propia · N aliados»; DESCARTADO allies do not count.
              ...ALIADOS_ACTIVOS_COUNT,
            },
            orderBy: { codigo: "asc" },
          })
        : Promise.resolve([]),
      db.oportunidad.findMany({
        where: {
          deleted_at: null,
          fase: "PROSPECCION",
          estado: { notIn: ["GANADA", "PERDIDA"] },
          cliente: clienteScopeWhere("own", auth.usuario, filters),
        },
        select: {
          id: true,
          nombre: true,
          estado: true,
          valor_estimado_cop: true,
          cliente: { select: { id: true, nombre: true } },
        },
        orderBy: { created_at: "desc" },
      }),
    ]);

    const itemCon = (t: (typeof tareas)[number]) => ({
      id: t.id,
      titulo: t.titulo,
      estado: t.estado,
      fecha_entrega: t.fecha_entrega,
      origen: t.origen,
    });
    const vencida = (t: (typeof tareas)[number]) =>
      t.fecha_entrega !== null && t.fecha_entrega.getTime() < inicioHoy.getTime();
    const deHoy = (t: (typeof tareas)[number]) =>
      t.fecha_entrega !== null &&
      t.fecha_entrega.getTime() >= inicioHoy.getTime() &&
      t.fecha_entrega.getTime() < inicioManana.getTime();

    const activas = tareas.map(itemCon);
    const vencidas = tareas.filter(vencida).map(itemCon);
    const compromisos = tareas.filter((t) =>
      ORIGENES_COMPROMISO.includes(t.origen),
    );
    const clientes_asignados = clientes.map((c) => ({
      cliente_id: c.id,
      nombre: c.nombre,
      estado: c.estado,
      prioridad: c.prioridad,
    }));

    const proyectos_en_ejecucion = proyectos.map((p) => {
      const aliados_count = aliadosActivos(p);
      return {
        id: p.id,
        codigo: p.codigo,
        nombre: p.nombre,
        cliente_id: p.cliente?.id ?? null,
        cliente_nombre: etiquetaClienteProyecto({ cliente: p.cliente, aliados_count }),
        aliados_count,
      };
    });
    const oportunidades_en_prospeccion = oportunidades.map((o) => ({
      id: o.id,
      nombre: o.nombre,
      estado: o.estado,
      valor_estimado_cop: o.valor_estimado_cop,
      cliente_id: o.cliente.id,
      cliente_nombre: o.cliente.nombre,
    }));

    return NextResponse.json({
      scope: "own",
      activas: { count: activas.length, items: activas },
      vencidas: { count: vencidas.length, items: vencidas },
      hoy: { count: tareas.filter(deHoy).length },
      compromisos_pendientes: {
        count: compromisos.length,
        vencidos: compromisos.filter(vencida).length,
      },
      clientes_asignados: { count: clientes_asignados.length, items: clientes_asignados },
      proyectos_en_ejecucion: {
        count: proyectos_en_ejecucion.length,
        items: proyectos_en_ejecucion,
      },
      oportunidades_en_prospeccion: {
        count: oportunidades_en_prospeccion.length,
        items: oportunidades_en_prospeccion,
      },
    });
  },
);
