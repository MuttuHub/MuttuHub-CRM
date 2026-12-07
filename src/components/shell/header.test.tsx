import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Header } from "./header"

const { nav } = vi.hoisted(() => ({ nav: { pathname: "/" } }))

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock("@/lib/api/http", () => ({ apiGet: vi.fn(async () => ({})) }))
vi.mock("@/components/shell/notification-panel", () => ({
  NotificationPanel: () => <div data-testid="notifications" />,
  notificationQueryKey: ["notifications"],
}))
vi.mock("@/components/shell/user-menu", () => ({
  UserMenu: () => <div data-testid="user-menu" />,
}))

function renderHeader() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <Header initialUser={{ id: "u-1", nombre: "Felipe Ortiz", rol: "ADMINISTRADOR" }} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  nav.pathname = "/"
})

describe("Header greeting date (formato-fechas S1, S3, S4)", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("writes today in Bogotá in the short screen form, from the app's own names", () => {
    // 02:00 UTC on Friday 07 Aug is still Thursday 06 Aug, 9 p. m., in Bogotá.
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-08-07T02:00:00.000Z"))
    renderHeader()
    expect(screen.getByText(/^Jueves 06 ago/)).toBeTruthy()
  })
})

describe("Header title", () => {
  it("renders no h1 on the project ficha but keeps the controls", () => {
    nav.pathname = "/proyectos/3f2b8c1e-0000-4000-8000-000000000001"
    renderHeader()
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull()
    expect(screen.queryByText("Muttu Hub")).toBeNull()
    expect(screen.getByTestId("notifications")).toBeTruthy()
    expect(screen.getByTestId("user-menu")).toBeTruthy()
    expect(screen.getByRole("button", { name: /modo (oscuro|claro)/i })).toBeTruthy()
  })

  it("keeps Proyectos as h1 on the list", () => {
    nav.pathname = "/proyectos"
    renderHeader()
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Proyectos")
  })

  it("falls back to Muttu Hub on an unknown route", () => {
    nav.pathname = "/desconocida"
    renderHeader()
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Muttu Hub")
  })
})
