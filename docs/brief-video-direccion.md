# Brief de video — Muttu Hub para dirección (todo el Hub)

Documento para producir un video corto con Claude Motion. Fecha del brief: 2026-11-30 (reemplaza el del 2026-10-09).
Referencia: `main` en `4e1cbd63`, el producto que está en producción desde el lanzamiento v2 del 2026-11-27.
Fuentes: inventario del código (rutas y `archivo:línea` en la sección 5), tokens de `src/app/globals.css`, logos de
`public/brand/` y el video «Novedades v2». En el repositorio no hay un manual de identidad como archivo: la sección 3
toma los valores del código, que cita el manual v2 en sus comentarios y es lo que se ve en pantalla.
Todo lo que aparece como «se muestra» existe en el código de `main`; lo que no, está en la sección 6.

## 1. Objetivo, audiencia y formato

- **Objetivo:** que presidencia y gerencia entiendan en dos minutos qué es Muttu Hub, qué resuelve y qué ya funciona,
  de la primera conversación con un aliado al cierre de un proyecto.
- **Audiencia:** presidencia y gerencia. Lenguaje de negocio, sin siglas ni términos técnicos («línea base» se dice
  «plan aprobado» en los titulares).
- **Duración:** unos 120 segundos, 17 escenas (de la 0 a la 16). 16:9, 1920x1080 (o 1280x720), 30 fps, sin audio: cada escena lleva un
  titular en pantalla.
- **Voz:** español con tuteo, verbos en los titulares y en los botones, titulares de 8 palabras o menos, sin jerga
  («E/P», «pp», «v0»), y como máximo 2 frases en los textos de apoyo (`docs/archive/ux-crm-2026-11/plan-mejoras-ui-proyectos.md:18,100`).
- **Tema:** claro por defecto (la app ignora la preferencia del sistema; `src/app/layout.tsx:53-58`). Una sola escena
  en oscuro.

## 2. Historia en tres líneas

1. **Antes:** la relación con aliados, las oportunidades y los proyectos vivían en Excel y correos: sin trazabilidad,
   compromisos sin dueño y ninguna vista consolidada.
2. **Ahora:** un solo lugar conecta aliados, oportunidades, tareas, documentos y proyectos, con alertas que llegan solas.
3. **Resultado:** de la oportunidad ganada (o la iniciativa propia) a un proyecto con plan aprobado, gasto soportado,
   semáforos, cambios controlados y cierre, todo auditado y con reportes listos para dirección.

## 3. Identidad visual (tal como está en el producto)

**Color** (claro / oscuro; `src/app/globals.css`):

| Uso | Claro | Oscuro | Fuente |
|---|---|---|---|
| Rosa de marca, botón principal (texto blanco) | `#CD1560` | `#CD1560` | `:18`, `:158`, `:264` |
| Acento (enlaces, puntos, riel activo) | `#B41153` | `#EB3F85` (riel `#CD1560`) | `:239-243`, `:349-352` |
| Rosa suave (chips, selección) | `#FCF1F5` · `#F9DFE9` · `#F5BAD2` | `#351C24` · `#5A2F42` | `:210-212`, `:328-330` |
| Fondo de página | `#F6F1F3` | `#120C0E` | `:152`, `:255` |
| Tarjetas y barra lateral | `#FFFFFF` | tarjeta `#1A1316`, barra `#0D0809` | `:154`, `:179`, `:286`, `:316` |
| Mosaicos internos | `#F7F3F4` | `#241A1E` | `:162`, `:269` |
| Títulos | `#281D20` | `#F8F2F4` | `:153`, `:256` |
| Texto de cuerpo | `#3F2F33` | `#F7F3F4` | `:207`, `:365` |
| Texto secundario | `#5A474C` / `#725D62` | `#C4B2B8` / `#A08A91` | `:204-206` |
| Bordes finos | `#ECE5E7` | `#2E2227` | `:168`, `:277` |
| Gráficos | `#CD1560` `#E4569A` `#F5BAD2` `#DDD2D5` `#8C757B` | mismo orden invertido | `:171-175` |

**Semáforos** (texto sobre fondo; `globals.css:213-220`, `:333-340`): verde `#127C4A` sobre `#E7F5ED`, amarillo
`#B45309` sobre `#FEF4E6`, rojo `#B3261E` sobre `#FDECEA`, información `#1E5FA8` sobre `#EAF2FC`. Los chips llevan
siempre punto y palabra («Semáforo técnico: Verde»), nunca solo color (`src/components/proyectos/semaforo-chip.tsx`).
El rojo del semáforo es otro valor que el rosa de marca: no se confunden.

**Tipografía** (`src/app/layout.tsx:11-27`): Bricolage Grotesque para títulos (en la app, 700 con tracking −0,02em;
en el video se puede subir a 800 para los titulares grandes), Instrument Sans para el cuerpo (400–700) y JetBrains Mono
para códigos y cifras (`PRY-2026-001`, valores en pesos).

**Forma** (`globals.css:104-149`): radio base 12 px; tarjetas de 20 px, mosaicos internos de 14 px, barra lateral
flotante de 26 px; botones de 12 px y 44 px de alto. Superficies planas: sin sombras, salvo en ventanas emergentes.
Detalle propio: la esquina asimétrica `16 16 16 6` (la de abajo a la izquierda más pequeña) que repite la cola del logo,
en los mosaicos de íconos (`src/components/proyectos/project-dashboard.tsx:365`).

**Logo** (`public/brand/`): una burbuja de diálogo horizontal con cola abajo a la izquierda y la palabra «muttu» en
minúscula. `logo-color.svg`: burbuja `#CD1560`, letras blancas. `logo-blanco.svg`: burbuja blanca, letras `#191113`,
para fondos oscuros o rosa. «Hub» **no** es parte del logo: la app lo pone al lado como una etiqueta en Bricolage
Grotesque bold (`src/components/shell/sidebar.tsx:81-89`). La frase «Innovación social» acompaña al logo grande en la
intro y el cierre (en la pantalla de acceso el logo lleva el texto alternativo «Muttu · Innovación social»).

**Movimiento** (del video «Novedades v2»): las barras crecen, las cifras cuentan hasta su valor, la curva S se dibuja,
las tarjetas pasan de columna, la ventana de la app entra con fundido y escala suave. Intro y cierre sobre fondo con
manchas radiales rosa. Respetar «reducir movimiento» (la app lo hace; `globals.css:375-379`).

## 4. Escenas

| # | Tiempo | Escena | Titular en pantalla | Qué se muestra (ruta) | Movimiento |
|---|---|---|---|---|---|
| 0 | 0-5 s | Intro | Muttu Hub. Relaciones y proyectos, en un lugar. | Logo con «Hub» y «Innovación social» | Fondo rosa radial, el logo entra con fundido |
| 1 | 5-10 s | El problema | Del Excel compartido a un solo lugar | Una hoja genérica que se desvanece hacia la app | Transición entre ambos |
| 2 | 10-18 s | Inicio | Todo tu equipo, de un vistazo | `/` pestañas Pipeline comercial, Gestión de tareas, Actividad de clientes y Mi resumen; filtro «Personalizado» | Las cifras cuentan, el embudo se llena |
| 3 | 18-27 s | Aliados | Cada aliado, su historia completa | `/clientes` en Tarjetas; ficha con General, Contactos, Oportunidades, Compromisos, Bitácora, Documentos y Tareas relacionadas | Cambio de vista, se abre la ficha |
| 4 | 27-33 s | Salud y mapa | Sabe a quién no has llamado | `/clientes/salud` (Sana, Atención, En riesgo) y `/clientes/mapa` por departamento | El medidor se llena, los departamentos se encienden |
| 5 | 33-41 s | Oportunidades | Cada oportunidad, en su etapa | `/clientes/oportunidades`: 7 etapas con su total en pesos, «Mover a…», etiquetas | Una tarjeta avanza de columna, el total se actualiza |
| 6 | 41-48 s | De oportunidad a proyecto | Gana la oportunidad. Conviértela en proyecto. | Oportunidad «Aceptada» → «Convertir en proyecto» → asistente con los datos ya cargados | La tarjeta pasa a Aceptada, aparece el código `PRY-2026-…` |
| 7 | 48-55 s | Posición propia | Tus iniciativas, con sus aliados | Paso 1 del asistente: «Posición propia», «Agregar aliado» con rol (Financiador, Aliado, Prospecto) y aporte | Los aliados entran uno a uno |
| 8 | 55-63 s | Plan aprobado | Carga el plan y apruébalo | «Importar plantilla» (Excel), estructura y presupuesto mensual; «Aprobar línea base» | Las filas se llenan, el chip pasa a «En ejecución» |
| 9 | 63-71 s | Ejecución | Avance real, con su soporte | Ficha › Actividades: «Registrar avance» con soporte; curva S planeado frente a real | Las barras crecen, la curva se dibuja |
| 10 | 71-79 s | Gasto | Cada peso, con su factura | Finanzas › Gastos: «Registrar gasto» con soportes obligatorios, factura distribuida en varias líneas, «Importar gastos» | El total se calcula, aparecen los soportes |
| 11 | 79-86 s | Semáforos y cambios | Verde, amarillo o rojo: sin adivinar | Chips de semáforo técnico y financiero, «Qué falta», una solicitud de modificación aprobada y su nueva versión del plan | Los chips aparecen, la versión se suma |
| 12 | 86-94 s | Portafolio | Todo el portafolio, en una pantalla | `/proyectos?vista=tablero`: tacómetro, curva S, radar por línea estratégica, «Exportar Excel» | Las cifras cuentan, el radar se abre |
| 13 | 94-102 s | Tareas y alertas | Nada se queda sin dueño | `/tablero` (tarjetas arrastradas), campana de notificaciones y correo diario de las 8:00 | Una tarjeta cambia de columna, la campana suena visualmente |
| 14 | 102-110 s | Reportes y documentos | Reportes listos para dirección | `/reportes` (Semanal, Etiqueta, Proyecto, «Generar reporte») y `/documentos` con versiones | Las pestañas pasan, una hoja imprimible entra |
| 15 | 110-115 s | Claro y oscuro | Claro por defecto, oscuro con un clic | El botón del tema en la cabecera | Cambio de tema |
| 16 | 115-120 s | Cierre | Muttu Hub. Todo el equipo, en el mismo lugar. | Logo con «Innovación social» | Fundido a la marca |

Si hay que recortar a 90 s: se fusionan 4 con 3, 7 con 6 y 15 se quita.

## 5. Cómo funciona cada función (base para los textos de apoyo)

Roles: Administrador, Gerencia, Coordinador y Colaborador (`prisma/schema.prisma:15`). «Gestión» = Administrador o
Gerencia; «Equipo» = Coordinador o Colaborador miembro del proyecto.

### 5.1 Acceso
- **Entrar** con correo y contraseña o con Google; **«Solicitar acceso»** envía nombre, cargo y correo y Administración
  aprueba y asigna el rol; **«Recuperar»** manda un correo (`src/components/auth/acceso-page.tsx:158,206,239,666`).
- La sesión dura 4 horas y avisa antes de cerrarse (`src/components/shell/session-banner.tsx:3`).

### 5.2 Inicio (`/`)
- Cuatro pestañas: Pipeline comercial (oportunidades activas, valor potencial, ganado histórico, ratio de cierre,
  embudo, mejores clientes), Gestión de tareas (cumplimiento por persona, vencidas), Actividad de clientes (sin gestión
  reciente, cartera, actividad por responsable) y Mi resumen (pendientes, vencen hoy, vencidas, compromisos).
- Filtros de rango (Todo, Este mes, 30 días, 90 días o Personalizado con Desde y Hasta), responsable y tipo de cliente;
  **«Generar reporte»** abre la versión imprimible con esos filtros (`src/components/dashboard/dashboard-page.tsx:49-70,179-243`).

### 5.3 Aliados (`/clientes`)
- **Listado** en Tarjetas, Lista o Detalles, con filtros (tipo, estado, prioridad, responsable, etiqueta, días sin
  gestión), vistas guardadas y exportación a Excel y PDF (`src/components/crm/client-list.tsx:513-577`).
- **Ficha** con 7 pestañas y acciones «Agregar contacto», «Nueva oportunidad», «Nuevo compromiso», «Agregar nota» y
  «Crear proyecto» (`src/components/crm/client-sheet.tsx:172-180,396-420`).
- **Relaciones:** matriz de poder e interés de los contactos de cada aliado (`relaciones-vista.tsx`).
- **Salud:** cada aliado sale Sana, Atención, En riesgo o Sin datos según contacto reciente, compromisos y proyectos;
  la lista va de peor a mejor con el motivo (`src/lib/clientes/salud.ts`).
- **Mapa:** mosaicos por departamento con conteo y mapa de calor; un clic abre los aliados de ese departamento
  (`src/components/crm/mapa/mapa-vista.tsx`).

### 5.4 Oportunidades (`/clientes/oportunidades`)
- Siete etapas: Revisión TDR, En formulación, Enviada · seguimiento, En negociación, Aceptada, Rechazada y En espera,
  cada una con su total en pesos. La tarjeta avanza con «Mover a…» (`oportunidades-kanban.tsx:25-33,163-174`).
- Etiquetas opcionales. Una oportunidad Aceptada sin proyecto muestra **«Convertir en proyecto»**
  (`src/components/crm/entity-dialogs.tsx:692,753-767`).
- La ven Gestión y Coordinador, y un Colaborador con el permiso «Gestiona oportunidades».

### 5.5 Interacciones (`/clientes/interacciones`)
- Historial de reuniones, correos, llamadas y visitas de todos los aliados. **«Registrar interacción»** pide aliado,
  tipo, nota, próximo paso, etiquetas y oportunidad. Lo registrado no se edita: queda como bitácora
  (`interaccion-form-dialog.tsx:126`).

### 5.6 Tablero de tareas (`/tablero`)
- Columnas Por hacer, En curso, En revisión, Completada, Bloqueada y En espera; las tarjetas se arrastran (también con
  teclado) y pasar a Bloqueada pide el motivo. Cada tarea tiene subtareas, comentarios y adjuntos; exporta a Excel e
  imprime (`src/components/kanban/kanban-board.tsx:110-113,415-448`).
- Una tarea completada ligada a una oportunidad ganada ofrece **«Pasar a nuevo proyecto →»** (`board-logic.ts:108-117`).

### 5.7 Alertas
- **Campana:** Vencidos, Vencen hoy, Próximos 3 días, Recordatorios y Aliados sin contacto; se actualiza cada minuto
  (`src/components/shell/notification-panel.tsx`).
- **Correo diario** a las 8:00 (hora Colombia): resumen de lo vencido y por vencer, y dos reglas: «Recordar
  compromisos» (2 días antes) y «Alertar sin contacto» (30 días). Se configura en `/clientes/automatizaciones`
  (`src/components/crm/automatizaciones-vista.tsx:52-80,254-307`; `src/app/api/cron/daily/route.ts`).

### 5.8 Documentos (`/documentos`)
- Carpetas, buscador y filtros; **«Subir documento»** o arrastrar; versiones con «Subir nueva versión»; descarga en
  .zip; papelera. Las categorías restringidas solo las ven Gestión y Coordinador
  (`src/components/documents/repository-list.tsx`, `document-dialog.tsx:151-160`).

### 5.9 Proyectos: portafolio (`/proyectos`)
- **Portafolio:** tabla con avance técnico y financiero, cuatro cifras (proyectos, presupuesto activo, beneficiarios,
  actividades atrasadas) y filtros por estado, cliente, línea estratégica, municipio y responsable
  (`src/components/proyectos/project-list.tsx:180-225`).
- **Tablero:** tacómetro de avance, curva S por proyecto, radar de indicadores por línea estratégica, «Posible
  retraso» y **«Exportar Excel»** (`src/components/proyectos/project-dashboard.tsx:92-150,190-216`).

### 5.10 Proyectos: crear (`/proyectos/nuevo`)
- Asistente de 5 pasos: General, Estructura, Cronograma, Presupuesto y Revisión (`stepper-logic.ts:5-9`). Lo usan los
  4 roles; quien crea queda como responsable.
- **General:** «Para un cliente» (con oportunidad ganada opcional) o **«Posición propia»** con aliados (rol, estado y
  aporte de cada uno) (`src/components/proyectos/aliados-iniciales.tsx:93-175`).
- **Estructura:** objetivos, actividades, entregables e indicadores; **«Importar plantilla»** de Excel la llena de una
  vez y, si el archivo tiene errores, no escribe nada (`import-dialog.tsx:210-229`).
- **Presupuesto:** una línea por actividad y rubro, repartida por meses.
- **Revisión:** **«Aprobar línea base»** (Gestión). Desde ahí el proyecto queda En ejecución y el plan congelado.

### 5.11 Proyectos: ficha (`/proyectos/[id]`)
- **Cabecera:** chips de semáforo técnico y financiero, «Posible retraso», «Registrar avance», «Registrar gasto»,
  «Reporte» y «Más acciones» (cambiar estado, Excel, imprimir) (`ficha/ficha-header.tsx:110,145-200`).
- **Resumen:** avance frente a lo programado, gasto, tiempo y **«Qué falta»**, con el botón que resuelve cada punto;
  equipo y aliados (`ficha/ficha-resumen.tsx`).
- **Actividades:** ficha de seguimiento por actividad, «Registrar avance» con soporte, entregables, indicadores, curva
  S y comparación con el plan inicial; vistas Lista, Cronograma y Tablero (`project-ejecucion.tsx`).
- **Finanzas:** «Registrar gasto» con soportes obligatorios (hasta 5), factura distribuida en varias líneas, «Importar
  gastos» con vista previa fila por fila, corrección y anulación con motivo, cierre de gastos por actividad (ahorro o
  sobreejecución), «Solicitar traslado» y «Cambios del periodo» para Gerencia (`gasto-form.tsx`,
  `gastos-import-dialog.tsx`, `ficha/finanzas/por-actividad.tsx`).
- **Documentos:** todos los soportes del proyecto en una lista, más convenio y actas (`ficha/ficha-documentos.tsx`).
- **Historial:** registro de cambios, **solicitudes de modificación** (6 tipos; Gestión aprueba o rechaza) y
  **versiones del plan** con comparador (`project-modificaciones.tsx`, `project-versiones.tsx`).
- **Cambiar estado** (Gestión, con motivo): suspender, reactivar, cerrar, reabrir o cancelar; un proyecto suspendido o
  cerrado no acepta cambios (`estado-proyecto-acciones.tsx:30-38`).

### 5.12 Reportes (`/reportes`)
- **Semanal:** semana a semana, portafolio con semáforos, actividades atrasadas, «Requiere atención» y tareas frente a
  la semana anterior (Gestión o quien tenga el permiso de tablero gerencial).
- **Etiqueta:** todo lo que lleva una etiqueta (aliados, proyectos, oportunidades, bitácora y tareas).
- **Proyecto:** el proyecto con sus aliados, oportunidades, bitácora y tareas.
- Cada uno con **«Exportar Excel»** y **«Generar reporte»** (versión imprimible que se guarda como PDF desde el
  navegador) (`src/components/reportes/reporte-*.tsx`).

### 5.13 Administración (solo Administrador)
- Usuarios: invitar, cambiar rol, permisos extra del Colaborador, restablecer contraseña y desactivar (nadie se borra).
- Catálogos: etiquetas, categorías de documentos, rubros y líneas estratégicas.
- Umbrales del semáforo, bitácora de accesos y auditoría; solicitudes de acceso (`src/components/admin/`).

## 6. Lo que NO debe aparecer como terminado

- **PDF:** no hay archivo PDF generado por el sistema; todo PDF sale de «Imprimir» del navegador. El botón PDF del
  portafolio responde «Formato no disponible» (decidido el 2026-11-30: página de impresión, aún no construida).
- **Validar o rechazar gastos:** ya no existe (AJ-08); todo gasto registrado cuenta como ejecutado. No mostrar un paso
  de aprobación de gastos.
- **Umbrales del semáforo:** hasta que un Administrador los marque como confirmados, la app muestra «Umbrales sin
  confirmar». Confirmarlos antes de grabar (decidido el 2026-11-30: 10 y 20 puntos, 10 %, 70 %).
- **Tutorial guiado** (decidido el 2026-11-30) y **actualizar la estructura con una segunda plantilla:** decididos, no
  construidos. Pueden ir en una escena de «lo que viene», no como función.
- **Plantillas de correo:** la página de Automatizaciones las nombra, pero no existen.
- **Mapa:** son mosaicos por departamento, no un mapa geográfico.
- **Búsqueda ⌘K:** busca en el menú, no clientes ni tareas. No llamarla «búsqueda global».
- **Novedades de Proyectos:** la guía rápida por rol no está publicada.
- **`/proyectos-v3`:** está oculta detrás de una bandera; no mostrarla.
- **Inicio de sesión:** solo Google funciona además de correo y contraseña; los otros botones de acceso único no.

## 7. Verificar antes de filmar

1. **Datos:** grabar sobre la base local con los datos demo (`.env.local`), **nunca** sobre producción, que tiene
   aliados reales. Sembrar el mismo día de la grabación: los semáforos, las alertas y los conteos dependen de la fecha.
2. **Cifras:** contar en pantalla, después de sembrar, los aliados, oportunidades, tareas y el valor de los proyectos
   antes de citarlos en un titular. Este brief no fija cifras a propósito.
3. **Semáforos:** confirmar los umbrales en Administración de la base demo para que no aparezca «Umbrales sin
   confirmar», y elegir un proyecto en verde y otro en amarillo para la escena 11.
4. **Posición propia y etiquetas:** la escena 7 y la pestaña Etiqueta las cubre el e2e
   `e2e/proyectos-v2/posicion-propia-etiquetas.spec.ts`; correrlo antes para tener datos listos.
5. **Convertir en proyecto:** dejar una oportunidad en «Aceptada» sin proyecto para la escena 6.
6. **Correo diario:** mostrarlo como captura del correo, no en vivo; el envío real depende del dominio de correo, que
   sigue pendiente (§5.1 del informe de pendientes).

## 8. Material que necesita Claude Motion

- Logos `public/brand/logo-color.svg` y `logo-blanco.svg`, la etiqueta «Hub» compuesta aparte y la frase «Innovación
  social». No hay un isotipo distinto (`logo-iso.svg` es el mismo archivo que el de color).
- Capturas limpias en claro, 1440x900, de las rutas de la sección 4, con los datos demo; una en oscuro para la escena 15.
- Tipografías Bricolage Grotesque, Instrument Sans y JetBrains Mono (Google Fonts).
- La tabla de colores de la sección 3 como paleta del proyecto.
- Referencia de ritmo: el video «Novedades v2» (46 s).

Si Claude Motion pide otro formato (guion por escenas, JSON de línea de tiempo), se adapta desde la tabla de la sección 4.
