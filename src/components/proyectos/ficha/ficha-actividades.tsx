// Pestaña Actividades de la ficha (U4): UNA estructura con tres vistas (Lista, Cronograma y Tablero) que
// reemplaza a Metas, Cronograma, Gantt y Seguimiento, que mostraban las mismas actividades cuatro veces.
// Solo la vista activa se monta (y consulta).
//
// - BORRADOR: la Lista es la estructura editable (objetivos, actividades, entregables, indicadores y la
//   carga por Excel); no hay Tablero porque aún no hay nada que seguir.
// - Otros estados: la Lista es el seguimiento por actividad (filtro Por hacer · Finalizadas · Todas, una
//   tarjeta por actividad con su acción principal, entregables e historial de avances);
//   el semáforo del proyecto vive en el encabezado y su causa en Resumen, así que aquí no se repite.

"use client";

import { useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ActividadesTablero } from "@/components/proyectos/ficha/actividades-tablero";
import { EstructuraGantt } from "@/components/proyectos/estructura-gantt";
import { Disclosure, ProjectEjecucion, ProjectIndicadores } from "@/components/proyectos/project-ejecucion";
import { ProjectEstructura } from "@/components/proyectos/project-estructura";
import type { ProjectListRow } from "@/hooks/projects";

type Vista = "lista" | "cronograma" | "tablero";

/** `?vista=` (3.5): an unknown value falls back to the Lista without rewriting the URL. */
function vistaDeUrl(valor: string | null): Vista {
  return valor === "cronograma" || valor === "tablero" ? valor : "lista";
}

const VISTAS: { value: Vista; label: string }[] = [
  { value: "lista", label: "Lista" },
  // «Cronograma» is the read-only week chart.
  { value: "cronograma", label: "Cronograma" },
  { value: "tablero", label: "Tablero" },
];

export function FichaActividades({
  proyecto,
  onSolicitarModificacion,
}: {
  proyecto: ProjectListRow;
  /** «Solicitar modificación» of a finished activity: the ficha opens Historial › Modificaciones with its form. */
  onSolicitarModificacion?: () => void;
}) {
  const borrador = proyecto.estado === "BORRADOR";
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const [vista, setVista] = useState<Vista>(() => vistaDeUrl(search?.get("vista") ?? null));
  // Activity the Tablero asked to reveal: the Lista scrolls to it and focuses its row.
  const [enfocarId, setEnfocarId] = useState<string | null>(null);

  const disponibles = borrador ? VISTAS.filter((item) => item.value !== "tablero") : VISTAS;
  const activa = disponibles.some((item) => item.value === vista) ? vista : "lista";

  // La memoria vive en la URL (`?vista=` y `?filtro=`): recargar, volver atrás o abrir un enlace restaura la vista
  // y el filtro de la Lista, sin reescribir la URL al montar. El Tablero no aplica el filtro de la Lista (muestra
  // todas las actividades): al abrir una tarjeta se vuelve a la Lista con el filtro recordado y, si ese filtro
  // oculta la actividad pedida, `ProjectEjecucion` fuerza «Todas» (y lo guarda en `?filtro=`).
  function escribirVista(next: Vista) {
    const params = new URLSearchParams(search?.toString() ?? "");
    params.set("vista", next);
    router.replace(`${pathname ?? ""}?${params.toString()}`, { scroll: false });
  }

  function cambiarVista(next: Vista) {
    setEnfocarId(null);
    setVista(next);
    escribirVista(next);
  }

  function abrirDesdeTablero(actividadId: string) {
    setEnfocarId(actividadId);
    setVista("lista");
    escribirVista("lista");
  }

  return (
    <section data-testid="actividades" className="flex min-w-0 flex-col gap-3">
      <Tabs
        value={activa}
        onValueChange={(value) => cambiarVista(value as Vista)}
        className="gap-3"
      >
        <TabsList variant="pill" aria-label="Vista de actividades" className="group-data-horizontal/tabs:h-10">
          {disponibles.map((item) => (
            <TabsTrigger key={item.value} value={item.value} className="px-3">
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value={activa} className="mt-0 flex min-w-0 flex-col gap-4">
          {activa === "cronograma" ? (
            <EstructuraGantt proyecto={proyecto} sinTitulo />
          ) : activa === "tablero" ? (
            <ActividadesTablero proyecto={proyecto} onAbrirActividad={abrirDesdeTablero} />
          ) : borrador ? (
            <ProjectEstructura proyecto={proyecto} />
          ) : (
            <>
              <ProjectEjecucion
                proyecto={proyecto}
                lista
                enfocarId={enfocarId}
                onSolicitarModificacion={onSolicitarModificacion}
              />
              <Disclosure titulo="Indicadores" testId="actividades-indicadores">
                <ProjectIndicadores proyecto={proyecto} />
              </Disclosure>
            </>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
