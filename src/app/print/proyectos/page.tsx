import { Suspense } from "react";
import type { Metadata } from "next";
import { PrintPortafolio } from "@/components/proyectos/print/print-portafolio";

export const metadata: Metadata = {
  title: "Reporte — Portafolio de proyectos",
};

export const dynamic = "force-dynamic";

export default function PrintPortafolioPage() {
  return (
    <Suspense>
      <PrintPortafolio />
    </Suspense>
  );
}
