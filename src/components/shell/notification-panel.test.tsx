import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  NotificationPanel,
  type AlertItemNotificacion,
  type NotificationsSnapshot,
} from "./notification-panel"

const { toast, apiDelete, apiPatch, apiGet, push } = vi.hoisted(() => ({
  push: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  apiDelete: vi.fn<(path: string) => Promise<unknown>>(async () => ({})),
  apiPatch: vi.fn<(path: string) => Promise<unknown>>(async () => ({})),
  apiGet: vi.fn<(path: string) => Promise<unknown>>(),
}))

vi.mock("sonner", () => ({ toast }))

vi.mock("@/lib/api/http", () => ({
  apiGet: (path: string) => apiGet(path),
  apiPatch: (path: string) => apiPatch(path),
  apiDelete: (path: string) => apiDelete(path),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
}))

const UNREAD_ITEM: AlertItemNotificacion = {
  id: "t-1",
  titulo: "Entrega vencida",
  estado: "EN_CURSO",
  fecha_entrega: "2026-08-01T00:00:00.000Z",
  origen: "KANBAN",
  responsable_id: "u-1",
  responsable_nombre: "Ana",
  cliente_id: null,
  cliente_nombre: null,
  notificacion_id: "n-1",
}

function snapshotWith(leidas_ids: string[]): NotificationsSnapshot {
  return {
    total: 1,
    vencidos: [UNREAD_ITEM],
    hoy: [],
    proximos3: [],
    leidas_ids,
  }
}

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <NotificationPanel />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  // El refetch post-invalidate devuelve el estado "leído" como lo haría el server.
  apiGet.mockImplementation(async () => snapshotWith([]))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("NotificationPanel — undo de marcar todas como leídas", () => {
  it("captures unread ids and offers Deshacer; the action reverts via DELETE per id", async () => {
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    await user.click(screen.getByRole("button", { name: "Marcar todas como leídas" }))

    await waitFor(() => {
      expect(apiPatch).toHaveBeenCalledWith("/api/v1/notifications/read-all")
      expect(toast.success).toHaveBeenCalledWith(
        "Todas las alertas marcadas como leídas.",
        expect.objectContaining({ duration: 5000 }),
      )
    })

    const options = toast.success.mock.calls[0][1] as {
      action: { label: string; onClick: () => void }
    }
    expect(options.action.label).toBe("Deshacer")

    options.action.onClick()

    await waitFor(() => {
      expect(apiDelete).toHaveBeenCalledWith("/api/v1/notifications/n-1/read")
    })
  })

  it("ignores a second click on Deshacer while the revert is pending", async () => {
    const user = userEvent.setup()
    let resolveRevert: (v: unknown) => void = () => {}
    apiDelete.mockImplementation(() => new Promise((resolve) => { resolveRevert = resolve }))

    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    await user.click(screen.getByRole("button", { name: "Marcar todas como leídas" }))

    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const options = toast.success.mock.calls[0][1] as {
      action: { onClick: () => void }
    }

    options.action.onClick()
    await waitFor(() => expect(apiDelete).toHaveBeenCalledTimes(1))

    options.action.onClick()
    expect(apiDelete).toHaveBeenCalledTimes(1)

    resolveRevert({})
    await waitFor(() => expect(apiDelete).toHaveBeenCalledTimes(1))
  })

  it("shows an error toast when the revert fails", async () => {
    const user = userEvent.setup()
    apiDelete.mockRejectedValue(new Error("network"))

    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    await user.click(screen.getByRole("button", { name: "Marcar todas como leídas" }))

    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const options = toast.success.mock.calls[0][1] as {
      action: { onClick: () => void }
    }

    options.action.onClick()

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "No pudimos deshacer el cambio. Inténtalo de nuevo.",
      )
    })
  })
})

describe("NotificationPanel: grupo PROYECTOS (S6)", () => {
  const PROYECTO_ITEM = {
    notificacion_id: "np-1",
    tipo: "SOBREGASTO_RUBRO" as const,
    mensaje: "Gasto supera el asignado del rubro",
    proyecto_id: "pry-1",
    proyecto_codigo: "PRY-001",
    gasto_id: "gas-1",
    leida: false,
    created_at: "2026-10-16T12:00:00.000Z",
  }

  it("renders the PROYECTOS group, counts it in the badge and marks it read on open", async () => {
    apiGet.mockImplementation(async () => ({
      total: 1,
      vencidos: [],
      hoy: [],
      proximos3: [],
      leidas_ids: [],
      proyectos: [PROYECTO_ITEM],
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    expect(screen.getByText("PROYECTOS")).toBeInTheDocument()
    // formato-fechas S1/S4: the Bogotá day of the instant, «16 oct», from the app's own month names.
    expect(screen.getByText("PRY-001 · 16 oct")).toBeInTheDocument()
    expect(screen.getByText("Gasto supera el asignado del rubro")).toBeInTheDocument()
    expect(screen.getByText(/PRY-001/)).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /Gasto supera el asignado del rubro/ }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/v1/notifications/np-1/read"))
  })

  it("renders a rejected-expense item with its title and reason, and opens the project", async () => {
    apiGet.mockImplementation(async () => ({
      total: 1,
      vencidos: [],
      hoy: [],
      proximos3: [],
      leidas_ids: [],
      proyectos: [
        {
          ...PROYECTO_ITEM,
          notificacion_id: "np-2",
          tipo: "GASTO_RECHAZADO" as const,
          mensaje: "Proveedor SAS · FE-1 · $ 1.000.000. Motivo: Soporte ilegible",
        },
      ],
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    expect(screen.getByText("Gasto rechazado")).toBeInTheDocument()
    expect(screen.getByText(/Motivo: Soporte ilegible/)).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /Gasto rechazado/ }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/v1/notifications/np-2/read"))
    expect(push).toHaveBeenCalledWith("/proyectos/pry-1")
  })

  it("keeps working with a snapshot that has no proyectos key", async () => {
    apiGet.mockImplementation(async () => snapshotWith([]))
    const user = userEvent.setup()
    renderPanel()
    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    expect(screen.queryByText("PROYECTOS")).not.toBeInTheDocument()
  })
})

describe("NotificationPanel: reglas V8", () => {
  const SIN_CONTACTO_ITEM = {
    notificacion_id: "ns-1",
    tipo: "SIN_CONTACTO" as const,
    cliente_id: "c-1",
    cliente_nombre: "Fundación Uno",
    dias_sin_contacto: 40,
    mensaje: "Fundación Uno lleva 40 días sin contacto",
    leida: false,
    created_at: "2026-11-18T13:00:00.000Z",
  }
  const RECORDATORIO_ITEM: AlertItemNotificacion = {
    ...UNREAD_ITEM,
    id: "t-5",
    titulo: "Enviar informe",
    origen: "CRM",
    cliente_id: "c-2",
    cliente_nombre: "Colegio Dos",
    notificacion_id: "n-5",
    fecha_entrega: "2026-11-24T15:00:00.000Z",
  }

  it("renders a SIN_CONTACTO row, counts it and opens the client marking it read", async () => {
    apiGet.mockImplementation(async () => ({
      ...snapshotWith([]),
      total: 1,
      vencidos: [],
      sin_contacto: [SIN_CONTACTO_ITEM],
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    expect(screen.getByText("ALIADOS SIN CONTACTO")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /Fundación Uno lleva 40 días sin contacto/ }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/v1/notifications/ns-1/read"))
    expect(push).toHaveBeenCalledWith("/clientes?cliente=c-1")
  })

  it("renders rule-1 reminders in their own group and opens them like any alert", async () => {
    apiGet.mockImplementation(async () => ({
      ...snapshotWith([]),
      total: 1,
      vencidos: [],
      recordatorios: [RECORDATORIO_ITEM],
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 1 sin leer" }))
    expect(screen.getByText("RECORDATORIOS")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /Enviar informe/ }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/v1/notifications/n-5/read"))
    expect(push).toHaveBeenCalledWith("/clientes?cliente=c-2")
  })

  it("keeps the pre-V8 rows and groups unchanged next to the new ones", async () => {
    apiGet.mockImplementation(async () => ({
      total: 4,
      vencidos: [UNREAD_ITEM],
      hoy: [],
      proximos3: [],
      leidas_ids: [],
      proyectos: [
        {
          notificacion_id: "np-1",
          tipo: "SOBREGASTO_RUBRO" as const,
          mensaje: "Gasto supera el asignado del rubro",
          proyecto_id: "pry-1",
          proyecto_codigo: "PRY-001",
          gasto_id: "gas-1",
          leida: false,
          created_at: "2026-10-16T12:00:00.000Z",
        },
      ],
      recordatorios: [RECORDATORIO_ITEM],
      sin_contacto: [SIN_CONTACTO_ITEM],
    }))
    const user = userEvent.setup()
    renderPanel()

    await user.click(await screen.findByRole("button", { name: "Notificaciones, 4 sin leer" }))
    expect(screen.getByText("VENCIDOS")).toBeInTheDocument()
    expect(screen.getByText("Entrega vencida")).toBeInTheDocument()
    expect(screen.getByText("PROYECTOS")).toBeInTheDocument()
    expect(screen.getByText("Gasto supera el asignado del rubro")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Marcar todas como leídas" }))
    await waitFor(() => expect(toast.success).toHaveBeenCalled())
    const options = toast.success.mock.calls[0][1] as { action: { onClick: () => void } }
    options.action.onClick()
    // Undo reverts every row that was unread, the V8 ones included.
    await waitFor(() => expect(apiDelete).toHaveBeenCalledTimes(4))
    expect(apiDelete.mock.calls.map(([path]) => path).sort()).toEqual([
      "/api/v1/notifications/n-1/read",
      "/api/v1/notifications/n-5/read",
      "/api/v1/notifications/np-1/read",
      "/api/v1/notifications/ns-1/read",
    ])
  })
})
