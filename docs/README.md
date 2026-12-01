# Índice de documentación

Qué documento manda para cada cosa, y cuáles quedaron como registro histórico. Actualizado el **2026-11-30**.

Leyenda: **Vigente** (describe el estado actual) · **Referencia** (sigue siendo útil, no es normativo) ·
**Histórico** (registro de una etapa cerrada; no actualizar) · **Feature** (plan de trabajo en `odd/tasks`).

## Empezar aquí

| Documento | Estado | Para qué |
|---|---|---|
| [`../README.md`](../README.md) | **Vigente** | Stack, módulos, permisos, puesta en marcha, variables, pruebas y despliegue |
| [`pendientes.md`](pendientes.md) | **Vigente** | **Única lista viva de pendientes.** Ahí se cargan los requerimientos nuevos y de ahí se borran los cerrados |
| [`despliegue-y-portabilidad.md`](despliegue-y-portabilidad.md) | **Vigente** | Servicios, acoplamientos a Supabase y plan de migración (Railway Pro) |
| [`plan-limpieza-codigo.md`](plan-limpieza-codigo.md) | **Vigente** | Fases L0–L8 de limpieza de código |
| [`guia-uso-proyectos-v2.md`](guia-uso-proyectos-v2.md) · [`.html`](guia-uso-proyectos-v2.html) · [`.pdf`](guia-uso-proyectos-v2.pdf) | **Vigente** | Guía de usuario del módulo de Proyectos y anexo de validación para la PO (el .html está desactualizado respecto al .md) |
| [`proceso-proyectos-desde-cero.md`](proceso-proyectos-desde-cero.md) · [`.html`](proceso-proyectos-desde-cero.html) · [`.pdf`](proceso-proyectos-desde-cero.pdf) | **Vigente** | El proceso completo de un proyecto, de la oportunidad al cierre |

## Pendientes y decisiones

| Documento | Estado | Para qué |
|---|---|---|
| [`informe-pendientes-2026-11-27.md`](informe-pendientes-2026-11-27.md) | **Referencia** | Foto de lo pendiente al 2026-11-27 y respuestas de la PO del 2026-11-30 (§7) |
| [`plan-trabajo-2026-11-28.md`](plan-trabajo-2026-11-28.md) | **Referencia** | Plan por bloques que siguió al informe |
| [`checklist-aceptacion-po-2026-11-10.md`](checklist-aceptacion-po-2026-11-10.md) | **Referencia** | Criterios de aceptación de la PO; se archiva al cerrar EV-08 |

## Producto y requisitos

| Documento | Estado | Para qué |
|---|---|---|
| [`Muttu_Hub_PRD_v2.md`](Muttu_Hub_PRD_v2.md) | **Referencia** | PRD de la plataforma (no cubre el módulo de Proyectos) |
| [`brief-video-direccion.md`](brief-video-direccion.md) | **Referencia** | Guion, identidad y funciones para el video de dirección |
| [`proposals/`](proposals/) | **Referencia** | Propuestas sin implementar |

## Operación

| Documento | Estado | Para qué |
|---|---|---|
| [`runbook-lanzamiento-v2.md`](runbook-lanzamiento-v2.md) | **Vigente** | Respaldo, ensayo sobre copia de producción, migración y vuelta atrás. Plantilla para cada migración |
| [`archive/DIAGNOSTICO-SEED-CLOUD.md`](archive/DIAGNOSTICO-SEED-CLOUD.md) | **Histórico** | Incidente del seed en producción (2026-09-22); motivo del guard anti-producción |

## Guías y material de apoyo

| Documento | Estado | Para qué |
|---|---|---|
| [`guias/`](guias/) | **Vigente** | Guías de carga de proyectos (general, CedeTextil, Vía Perimetral) y la plantilla de CedeTextil para llenar |
| [`guia-demo.md`](guia-demo.md) | **Referencia** | Grabar una demo local con datos sembrados |
| [`paso-a-paso-crear-proyecto.md`](paso-a-paso-crear-proyecto.md) | **Referencia** | Detalle del asistente de creación |
| [`patrones-responsive.md`](patrones-responsive.md) | **Referencia** | Patrones de layout y breakpoints |

## Archivo

Todo lo de [`archive/`](archive/) es **histórico**: planes vencidos, etapas cerradas, el backlog anterior
(`archive/plan-trabajo-restante.md`), las guías de prueba de cada sprint, el prototipo `muttu-hub-v2.html`, las
capturas y prototipos de `ux-crm-2026-11/`, los `.docx` de requerimientos de la PO y la auditoría de
`archive/analisis/`. No se actualizan; si algo de ahí sigue abierto, está en [`pendientes.md`](pendientes.md).

## Trabajo en curso (`odd/tasks`)

Cada feature tiene su documento con `## Specs` (numeradas `S#`), `## Tasks` y `## Log`. El estado se lee en las
casillas de cada tarea, no aquí. Los documentos de features cerradas están en [`../odd/archive/`](../odd/archive/).

| Documento | Tema |
|---|---|
| [`../odd/tasks/proyectos-redisenio-ui.md`](../odd/tasks/proyectos-redisenio-ui.md) | Rediseño de la ficha de proyecto (T13, T15, advertencias abiertas) |
| [`../odd/tasks/po-2026-11-10-proyectos.md`](../odd/tasks/po-2026-11-10-proyectos.md) | Requerimientos de la PO del 2026-11-10 |
| [`../odd/tasks/producto-pendientes-2026-11.md`](../odd/tasks/producto-pendientes-2026-11.md) | B6, V2, V5 y V8 (avisos abiertos) |
| [`../odd/tasks/e2e-proyectos-v2.md`](../odd/tasks/e2e-proyectos-v2.md) | Suite e2e de Proyectos y specs fuera de CI |
| [`../odd/tasks/reportes-etiqueta-y-posicion-propia.md`](../odd/tasks/reportes-etiqueta-y-posicion-propia.md) | Posición propia y reportes por etiqueta (espera la prueba en producción) |
| [`../odd/tasks/v7-alignment.md`](../odd/tasks/v7-alignment.md) | Alineación con el prototipo v7 (queda C1b) |
| [`../odd/tasks/v2-projects-v6-sections.md`](../odd/tasks/v2-projects-v6-sections.md) · [`v2-ui-v6-base.md`](../odd/tasks/v2-ui-v6-base.md) | Diseño v6 (lo abierto espera diseño) |
| [`../odd/tasks/v2-projects-sdd.md`](../odd/tasks/v2-projects-sdd.md) | Diseño técnico del módulo de Proyectos v2 |
| [`../odd/tasks/cedetextil-reemplazo.md`](../odd/tasks/cedetextil-reemplazo.md) · [`prueba-manual-proyectos-v2.md`](../odd/tasks/prueba-manual-proyectos-v2.md) | Carga de CedeTextil y prueba manual |

## Artefactos que no son documentación

`../manual-usuario.html`, `../guia-acceso.html` y los dos PDF de la raíz son material de comunicación anterior. Se
conservan hasta decidir su limpieza.
