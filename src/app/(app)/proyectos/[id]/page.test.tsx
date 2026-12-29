// 3.12: the ficha page awaits its params Promise and is always dynamic; a malformed id reaches the
// ficha, which renders the API's 404 as «Proyecto no encontrado».
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/proyectos/project-ficha", () => ({
  ProjectFicha: () => null,
}));

import ProyectoFichaPage, { dynamic, metadata } from "./page";

describe("ProyectoFichaPage", () => {
  it("awaits params, renders the ficha for the id and is force-dynamic with its own title", async () => {
    const elemento = await ProyectoFichaPage({ params: Promise.resolve({ id: "no-es-un-uuid" }) });
    const props = (elemento as { props: { projectId: string; backHref: string } }).props;

    expect(props).toEqual({ projectId: "no-es-un-uuid", backHref: "/proyectos" });
    expect(dynamic).toBe("force-dynamic");
    expect(metadata.title).toBe("Ficha de proyecto");
  });
});
