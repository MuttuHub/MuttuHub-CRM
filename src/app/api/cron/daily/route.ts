// POST /api/cron/daily — job diario de notificaciones (PRD §4.4.1).
// Invocado por pg_cron (scripts/cron_setup.sql) a las 8:00 y 8:30 hora
// Colombia (= '13 0 * * *' y '30 13 * * *' en UTC). NO pasa por el proxy
// (su matcher excluye todo /api) y se autentica con el header
// `x-cron-secret` == env CRON_SECRET.
//
// Flujo por usuario activo (ADMINISTRADOR excluido, PRD §4.4.1):
//   setting `automatizaciones` → si `resumen_diario` está apagado se registra
//   SKIPPED_DISABLED y no se envía nada; si está encendido, buckets via el
//   motor compartido (scope own para COLABORADOR, all para el resto) con la
//   ventana `dias_por_vencer` y solo las categorías activas → sin alertas en
//   ninguna categoría → NO se manda correo (no-mail-if-empty); con alertas →
//   resumen Resend.
// Cada corrida queda registrada en cron_logs (OK / ERROR / SKIPPED_NO_CONFIG /
// SKIPPED_DISABLED) y el guard de idempotencia evita re-enviar si la corrida
// del día ya terminó OK (así el reintento de las 8:30 solo actúa si el de las
// 8:00 falló).
//
// PR-M1: antes del resumen, la misma corrida vacía el outbox de correos
// (`processOutbox`) con el transporte configurado — también cuando el resumen
// está apagado, porque el outbox lleva otros avisos. Es best-effort: un fallo
// del outbox nunca cambia la respuesta ni el log del resumen. Se registra en
// cron_logs como job `email-outbox` solo cuando hubo filas que procesar.
//
// V8: antes del outbox corren las reglas «recordar compromisos N días antes» y
// «alertar N días sin contacto» (src/lib/automatizaciones/reglas.ts). Encolan su
// propio correo y crean la notificación in-app (idempotentes en un reintento del
// mismo día), también con el resumen apagado; sus avisos entran además como
// secciones del resumen. Best-effort: un fallo se registra como job
// `automation-rules` y el resumen sale sin esas secciones. Con ambas reglas
// apagadas el flujo y el resumen son exactamente los de antes.

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import type { Usuario } from "@prisma/client";
import { db } from "@/lib/db";
import { apiError } from "@/lib/api/errors";
import { filterBucketsByCategorias, getAlertBuckets, startOfLocalDay } from "@/lib/alerts";
import { runReglas, type ReglasRun } from "@/lib/automatizaciones/reglas";
import { sendDailySummary, type DigestReglas } from "@/lib/email";
import { processOutbox } from "@/lib/email/outbox";
import { resolveEmailTransport, type EmailSender } from "@/lib/email/sender";
import { getAutomatizaciones, type Automatizaciones } from "@/lib/settings";

export const dynamic = "force-dynamic";

export const JOB_NAME = "daily-notifications";
export const OUTBOX_JOB_NAME = "email-outbox";
export const RULES_JOB_NAME = "automation-rules";
/** Emails per cron run; the 8:30 retry run drains the next batch. */
const OUTBOX_BATCH = 200;

type CronUsuario = Pick<Usuario, "id" | "nombre" | "email" | "rol">;

async function recordJobLog(
  estado: "OK" | "ERROR" | "SKIPPED_NO_CONFIG" | "SKIPPED_DISABLED",
  detalle: string,
  jobName: string = JOB_NAME,
): Promise<void> {
  try {
    await db.cronLog.create({
      data: { job_name: jobName, estado, detalle: detalle.slice(0, 400) },
    });
  } catch (err) {
    // Sin tabla cron_logs no se aborta la corrida: solo log local.
    console.error("[cron] cron_logs write failed:", err);
  }
}

/** Best-effort V8 rules: null when both are off or the run failed (then logged). */
async function runReglasBestEffort(automatizaciones: Automatizaciones): Promise<ReglasRun | null> {
  if (!automatizaciones.recordar_compromisos.activo && !automatizaciones.alertar_sin_contacto.activo) {
    return null;
  }
  try {
    const run = await runReglas(automatizaciones);
    await recordJobLog(
      "OK",
      `recordatorios=${run.recordatorios?.items.length ?? "off"} ` +
        `sin_contacto=${run.sinContacto?.items.length ?? "off"} enqueued=${run.enqueued}`,
      RULES_JOB_NAME,
    );
    return run;
  } catch (err) {
    console.error("[cron] automation rules failed:", err);
    await recordJobLog("ERROR", (err as Error).message || String(err), RULES_JOB_NAME);
    return null;
  }
}

/**
 * The V8 digest sections for one recipient: reminders follow the digest's own
 * scope (own tasks for COLABORADOR, all for the rest); «sin contacto» lists only
 * the clients the recipient is responsable for. undefined when no rule ran.
 */
function digestReglasPara(
  run: ReglasRun | null,
  usuario: CronUsuario,
  scope: "own" | "all",
): DigestReglas | undefined {
  if (!run || (!run.recordatorios && !run.sinContacto)) return undefined;
  const reglas: DigestReglas = {};
  if (run.recordatorios) {
    reglas.recordatorios = {
      dias: run.recordatorios.dias,
      items: run.recordatorios.items.filter((it) => scope === "all" || it.responsable_id === usuario.id),
    };
  }
  if (run.sinContacto) {
    reglas.sinContacto = {
      dias: run.sinContacto.dias,
      items: run.sinContacto.items.filter((it) => it.responsable_id === usuario.id),
    };
  }
  return reglas;
}

/** Best-effort outbox drain: never throws, never touches the summary's result. */
async function drainOutbox(sender: EmailSender): Promise<void> {
  try {
    const run = await processOutbox(sender, new Date(), OUTBOX_BATCH);
    if (run.claimed === 0) return;
    // A retry is still scheduled; only a terminal failure makes the run an ERROR.
    await recordJobLog(
      run.failed === 0 ? "OK" : "ERROR",
      `claimed=${run.claimed} sent=${run.sent} retried=${run.retried} failed=${run.failed} deferred=${run.deferred}`,
      OUTBOX_JOB_NAME,
    );
  } catch (err) {
    console.error("[cron] email outbox drain failed:", err);
    await recordJobLog("ERROR", (err as Error).message || String(err), OUTBOX_JOB_NAME);
  }
}

export async function POST() {
  // 1) Puerta: header x-cron-secret contra CRON_SECRET (401 envelope).
  const expected = process.env.CRON_SECRET;
  const header = (await headers()).get("x-cron-secret");
  if (!expected || header !== expected) {
    return apiError("No autorizado.", 401, "UNAUTHORIZED");
  }

  // 1b) V8: las reglas encolan sus correos antes del vaciado, así salen en
  // esta misma corrida.
  const automatizaciones = await getAutomatizaciones();
  const reglasRun = await runReglasBestEffort(automatizaciones);

  // 1c) Outbox: se vacía con el transporte configurado. Sin transporte no se
  // intenta nada (las filas quedan PENDIENTE sin gastar intentos).
  const transport = resolveEmailTransport();
  if (transport.ok) await drainOutbox(transport.sender);

  // 2) Automatizaciones: si el resumen diario está apagado, no hay nada que
  // mandar. Se registra SKIPPED_DISABLED y se responde 200 sin tocar Resend
  // ni la lista de destinatarios.
  if (!automatizaciones.resumen_diario) {
    await recordJobLog("SKIPPED_DISABLED", "resumen_diario=false; envío omitido");
    return NextResponse.json({
      ok: true,
      processed: 0,
      sent: 0,
      failed: 0,
      skipped_empty: 0,
      already_sent_today: false,
      note: "Resumen diario desactivado en Automatizaciones — corrida SKIPPED_DISABLED.",
    });
  }

  // 3) Transporte sin configurar (Resend sin RESEND_API_KEY, o un
  // EMAIL_TRANSPORT inválido) → correo no posible: se registra y se responde
  // 200 con nota (sin crash, PRD §8.4 graceful). El REintento 8:30 repetirá.
  if (!transport.ok) {
    await recordJobLog(
      "SKIPPED_NO_CONFIG",
      transport.name === "resend"
        ? `missing RESEND_API_KEY${process.env.EMAIL_FROM ? "" : " y EMAIL_FROM"}`
        : transport.reason,
    );
    return NextResponse.json({
      ok: true,
      processed: 0,
      sent: 0,
      failed: 0,
      skipped_empty: 0,
      already_sent_today: false,
      note:
        transport.name === "resend"
          ? "RESEND_API_KEY no configurada — corrida SKIPPED_NO_CONFIG."
          : `Transporte de correo no configurado (${transport.reason}) — corrida SKIPPED_NO_CONFIG.`,
    });
  }

  const summary = {
    ok: true as boolean,
    processed: 0, // usuarios con alertas a los que se les intentó el correo
    sent: 0, // correos entregados a Resend sin error
    failed: 0, // usuarios con alertas cuyo envío falló
    skipped_empty: 0, // usuarios sin alertas → "no-mail-if-empty" (PRD)
    already_sent_today: false,
  };
  // Errores de envío por usuario — solo para diagnóstico en cron_logs.detalle
  // (recordJobLog ya trunca a 400 chars, así que no hace falta capar esto acá).
  const failureDetails: string[] = [];

  try {
    // 4) Idempotencia: la corrida de hoy ya cerró OK (reintento 8:30) → no
    // re-enviar. Basado en cron_logs de hoy, mismo día local del servidor.
    const today = startOfLocalDay();
    const lastOk = await db.cronLog.findFirst({
      where: { job_name: JOB_NAME, estado: "OK", created_at: { gte: today } },
      select: { id: true },
    });
    if (lastOk) {
      summary.already_sent_today = true;
      await recordJobLog("OK", "already_sent_today=true; idempotencia 8:30");
      return NextResponse.json({
        ...summary,
        note: "El correo ya se envió hoy — reintento omitido (idempotencia).",
      });
    }

    // 5) Destinatarios: usuarios activos, todos menos ADMINISTRADOR.
    const usuarios = await db.usuario.findMany({
      where: { activo: true, rol: { not: "ADMINISTRADOR" } },
      select: { id: true, nombre: true, email: true, rol: true },
    });

    for (const usuario of usuarios as CronUsuario[]) {
      const scope: "own" | "all" = usuario.rol === "COLABORADOR" ? "own" : "all";
      const rawBuckets = await getAlertBuckets(scope, usuario, automatizaciones.dias_por_vencer);
      // Omite las categorías que el admin desactivó en Automatizaciones.
      const porCategoria = filterBucketsByCategorias(rawBuckets, automatizaciones.categorias);
      const reglas = digestReglasPara(reglasRun, usuario, scope);
      // A task in the reminders section is not repeated under «próximos».
      const recordadas = new Set(reglas?.recordatorios?.items.map((item) => item.id));
      const buckets = {
        ...porCategoria,
        proximos3: porCategoria.proximos3.filter((item) => !recordadas.has(item.id)),
      };
      const total =
        buckets.vencidos.length +
        buckets.hoy.length +
        buckets.proximos3.length +
        (reglas?.recordatorios?.items.length ?? 0) +
        (reglas?.sinContacto?.items.length ?? 0);

      if (total === 0) {
        summary.skipped_empty += 1;
        continue;
      }

      summary.processed += 1;
      // Without V8 sections the call is the pre-V8 one (two arguments).
      const result = reglas
        ? await sendDailySummary(usuario, buckets, reglas)
        : await sendDailySummary(usuario, buckets);
      if (result.ok) {
        summary.sent += 1;
      } else {
        summary.failed += 1;
        summary.ok = false;
        console.error(`[cron] email failed for ${usuario.email}:`, result.error);
        failureDetails.push(`${usuario.email}: ${result.error}`);
      }
    }

    const detalle = [
      `processed=${summary.processed}`,
      `sent=${summary.sent}`,
      `skipped_empty=${summary.skipped_empty}`,
      `failed=${summary.failed}`,
      ...(failureDetails.length ? [`errors=[${failureDetails.join(" | ")}]`] : []),
    ].join(" ");
    await recordJobLog(summary.ok ? "OK" : "ERROR", detalle);

    return NextResponse.json(summary);
  } catch (err) {
    console.error("[cron] daily run failed:", err);
    await recordJobLog("ERROR", `unhandled: ${(err as Error).message}`);
    // El fallo queda en cron_logs (no se lanza al caller): pg_cron reintenta
    // a las 8:30; si la BD está caída, el guard de idempotencia no aplica y
    // la corrida se repite en el siguiente ciclo.
    return NextResponse.json({
      ...summary,
      ok: false,
      note: "Corrida fallida — revisa cron_logs (reintento 8:30 programado).",
    });
  }
}