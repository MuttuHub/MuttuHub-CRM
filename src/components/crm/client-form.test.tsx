import { act, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClientDetail } from "@/hooks/crm"
import { ClientFormDialog, NewClientButton } from "./client-form"

const {
  createMutation,
  updateMutation,
  documentsQuery,
  useDocumentsMock,
  taskTagsQuery,
  departamentosQuery,
  municipiosQuery,
} = vi.hoisted(() => ({
  // cliente-municipio S1: the active municipios (GET /api/v1/municipalities).
  municipiosQuery: {
    data: [
      { id: "m-med", nombre: "Medellín", departamento: "Antioquia" },
      { id: "m-env", nombre: "Envigado", departamento: "Antioquia" },
      { id: "m-mzl", nombre: "Manizales", departamento: "Caldas" },
    ] as { id: string; nombre: string; departamento: string }[] | undefined,
  },
  // V5: the official departamentos (GET /api/v1/departamentos).
  departamentosQuery: {
    data: [
      { departamento: "Antioquia", codigo: "05" },
      { departamento: "Caldas", codigo: "17" },
    ] as { departamento: string; codigo: string | null }[] | undefined,
  },
  // Live task_tags catalog (2.6, A1): includes "Aliado clave", a tag the
  // factory list does not have — i.e. one created in the admin panel.
  taskTagsQuery: { data: ["Urgente", "Aliado clave"] as string[] | undefined },
  createMutation: { isPending: false, mutateAsync: vi.fn() },
  updateMutation: { isPending: false, mutateAsync: vi.fn() },
  documentsQuery: { data: undefined as { items: unknown[] } | undefined, isLoading: false },
  useDocumentsMock: vi.fn(),
}))

vi.mock("@/hooks/crm", () => ({
  useCreateClient: () => createMutation,
  useUpdateClient: () => updateMutation,
  useDepartamentos: () => departamentosQuery,
}))

vi.mock("@/hooks/projects", () => ({
  useMunicipalities: () => municipiosQuery,
}))

vi.mock("@/hooks/admin", () => ({
  useTaskTags: () => taskTagsQuery,
}))

vi.mock("@/hooks/documents", () => ({
  useDocuments: useDocumentsMock,
}))

const USERS = [{ id: "u1", nombre: "Ana Pérez" }]

const CLIENTE: ClientDetail = {
  id: "c1",
  nombre: "Alcaldía de Barranquilla",
  empresa: "Alcaldía Distrital",
  tamano_org: "50–200 personas",
  ubicacion: "Barranquilla, Atlántico",
  canal_contacto_inicial: "Feria",
  fecha_primer_contacto: "2026-08-01T12:00:00.000Z",
  tipo_cliente: "GOBIERNO_LOCAL",
  estado: "CLIENTE_ACTIVO",
  prioridad: "ALTA",
  responsable_id: "u1",
  responsable_nombre: "Ana Pérez",
  prioridades_identificadas: "Transición energética",
  riesgos_barreras: "Presupuesto 2027",
  resumen_relacion: "Relación desde 2024",
  valor_potencial: 1284500000,
  compromisos_abiertos: 2,
  next_compromiso: { id: "t1", titulo: "Seguimiento", fecha_entrega: "2026-12-31" },
  updated_at: "2026-08-01T12:00:00.000Z",
  created_at: "2025-01-01T00:00:00.000Z",
  contactos_count: 4,
  oportunidades_count: 2,
  bitacora_count: 10,
  tareas_abiertas_count: 3,
  puede_editar: true,
  puede_gestionar_oportunidades: true,
}

function responsableTrigger() {
  return screen
    .getAllByRole("combobox")
    .find((cb) => cb.textContent?.includes("Selecciona el responsable"))!
}

async function pickResponsable(user: ReturnType<typeof userEvent.setup>) {
  await user.click(responsableTrigger())
  await user.click(await screen.findByRole("option", { name: "Ana Pérez" }))
}

describe("ClientFormDialog (create)", () => {
  beforeEach(() => {
    createMutation.mutateAsync.mockReset()
    createMutation.mutateAsync.mockResolvedValue({ cliente: {} })
  })

  it("renders the dialog with title, description and required fields", () => {
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    expect(screen.getByRole("dialog")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Nuevo cliente" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Crear cliente" })).toBeInTheDocument()
    expect(screen.getByText(/Responsable/, { selector: "label" })).toBeInTheDocument()
  })

  it("blocks the native submit while nombre is empty (HTML required) and never calls create", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(createMutation.mutateAsync).not.toHaveBeenCalled()
  })

  it("shows the zod-style error when nombre is empty on a programmatic submit", () => {
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    fireEvent.submit(document.querySelector("form")!)
    expect(screen.getByRole("alert")).toHaveTextContent("El nombre es obligatorio.")
    expect(createMutation.mutateAsync).not.toHaveBeenCalled()
  })

  it("shows a validation error when responsable is missing", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    await user.type(screen.getByLabelText(/Nombre \*/), "Alcaldía de Prueba")
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))
    expect(screen.getByRole("alert")).toHaveTextContent("El responsable es obligatorio.")
    expect(createMutation.mutateAsync).not.toHaveBeenCalled()
  })

  it("submits the trimmed payload and notifies the parent on success", async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    const onSaved = vi.fn()
    render(<ClientFormDialog open onOpenChange={onOpenChange} users={USERS} onSaved={onSaved} />)
    await user.type(screen.getByLabelText(/Nombre \*/), "  Alcaldía de Prueba  ")
    await user.type(screen.getByLabelText("Empresa u organización"), "Alcaldía")
    await pickResponsable(user)
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))

    expect(createMutation.mutateAsync).toHaveBeenCalledTimes(1)
    expect(createMutation.mutateAsync).toHaveBeenCalledWith({
      nombre: "Alcaldía de Prueba",
      tipo_cliente: "GOBIERNO_LOCAL",
      responsable_id: "u1",
      empresa: "Alcaldía",
      tamano_org: undefined,
      ubicacion: undefined,
      canal_contacto_inicial: undefined,
      fecha_primer_contacto: undefined,
      prioridad: null,
      estado: "PROSPECTO",
      prioridades_identificadas: undefined,
      riesgos_barreras: undefined,
      resumen_relacion: undefined,
      etiquetas: [],
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it("does not close the dialog when the mutation rejects", async () => {
    const user = userEvent.setup()
    createMutation.mutateAsync.mockRejectedValue(new Error("boom"))
    const onOpenChange = vi.fn()
    const onSaved = vi.fn()
    render(<ClientFormDialog open onOpenChange={onOpenChange} users={USERS} onSaved={onSaved} />)
    await user.type(screen.getByLabelText(/Nombre \*/), "X")
    await pickResponsable(user)
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))
    expect(createMutation.mutateAsync).toHaveBeenCalledTimes(1)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it("closes the dialog when cancel is pressed", async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<ClientFormDialog open onOpenChange={onOpenChange} users={USERS} onSaved={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Cancelar" }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

// QA audit finding #5 (§4.8): "Cargar desde Brief existente" was completely
// absent. Lightweight scope: pick a document from the Repository and copy
// its título as the suggested client name — no content parsing.
describe("ClientFormDialog — Cargar desde Brief existente (QA audit finding #5)", () => {
  beforeEach(() => {
    documentsQuery.data = { items: [{ id: "doc-1", titulo: "Brief Alcaldía de Soledad", categoria: "Comercial", clientes: [] }] }
    useDocumentsMock.mockReset()
    useDocumentsMock.mockImplementation(() => documentsQuery)
  })

  it("does not fetch documents until the picker is opened", () => {
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    expect(screen.queryByRole("heading", { name: "Cargar desde Brief existente" })).not.toBeInTheDocument()
  })

  it("fills nombre with the picked document's título and closes the picker", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)

    await user.click(screen.getByRole("button", { name: "Cargar desde Brief existente" }))
    await user.click(await screen.findByRole("button", { name: /Brief Alcaldía de Soledad/ }))

    expect(screen.getByLabelText(/Nombre \*/)).toHaveValue("Brief Alcaldía de Soledad")
    expect(screen.queryByRole("heading", { name: "Cargar desde Brief existente" })).not.toBeInTheDocument()
  })

  // Code review finding on PR #25: every keystroke fetched /documents,
  // unlike the ~350ms debounce pattern already used for the same kind of
  // search in client-list.tsx and repository-list.tsx.
  it("debounces the search query instead of fetching on every keystroke", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Cargar desde Brief existente" }))

    useDocumentsMock.mockClear()
    vi.useFakeTimers()
    try {
      const input = screen.getByLabelText("Buscar brief")
      fireEvent.change(input, { target: { value: "s" } })
      fireEvent.change(input, { target: { value: "so" } })
      fireEvent.change(input, { target: { value: "sol" } })
      expect(useDocumentsMock).not.toHaveBeenCalledWith(expect.objectContaining({ q: "sol" }))

      act(() => {
        vi.advanceTimersByTime(400)
      })

      expect(useDocumentsMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: "sol" }))
    } finally {
      vi.useRealTimers()
    }
  })

  // Code review finding on PR #25: a título could exceed the 200-char limit
  // the server enforces on client nombre (a document mirrored from a task
  // attachment uses the raw file name, uncapped — see the attachments
  // route). Without truncating here, picking it would only fail at submit
  // with a generic validation error.
  it("truncates a título longer than 200 characters when picked", async () => {
    const longTitle = "A".repeat(250)
    documentsQuery.data = {
      items: [{ id: "doc-2", titulo: longTitle, categoria: "Comercial", clientes: [] }],
    }
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)

    await user.click(screen.getByRole("button", { name: "Cargar desde Brief existente" }))
    await user.click(await screen.findByRole("button", { name: new RegExp(longTitle.slice(0, 30)) }))

    const nombreInput = screen.getByLabelText(/Nombre \*/) as HTMLInputElement
    expect(nombreInput.value).toHaveLength(200)
  })

  it("does not offer the Brief picker when editing an existing client", () => {
    render(
      <ClientFormDialog open cliente={CLIENTE} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />,
    )
    expect(screen.queryByRole("button", { name: "Cargar desde Brief existente" })).not.toBeInTheDocument()
  })
})

describe("ClientFormDialog (edit)", () => {
  it("prefills the form when the dialog opens over a client and calls updateMutation", async () => {
    const user = userEvent.setup()
    updateMutation.mutateAsync.mockReset()
    updateMutation.mutateAsync.mockResolvedValue({ cliente: {} })
    const onOpenChange = vi.fn()
    const onSaved = vi.fn()
    const { rerender } = render(
      <ClientFormDialog
        open={false}
        cliente={CLIENTE}
        users={USERS}
        onOpenChange={onOpenChange}
        onSaved={onSaved}
      />,
    )
    rerender(
      <ClientFormDialog
        open
        cliente={CLIENTE}
        users={USERS}
        onOpenChange={onOpenChange}
        onSaved={onSaved}
      />,
    )
    expect(screen.getByRole("heading", { name: "Editar cliente" })).toBeInTheDocument()
    expect(screen.getByLabelText(/Nombre \*/)).toHaveValue(CLIENTE.nombre)
    expect(screen.getByLabelText("Empresa u organización")).toHaveValue("Alcaldía Distrital")
    expect(screen.getByLabelText("Fecha de primer contacto")).toHaveValue("2026-08-01")

    await user.click(screen.getByRole("button", { name: "Guardar cambios" }))
    expect(updateMutation.mutateAsync).toHaveBeenCalledWith({
      nombre: CLIENTE.nombre,
      tipo_cliente: "GOBIERNO_LOCAL",
      responsable_id: "u1",
      empresa: "Alcaldía Distrital",
      tamano_org: "50–200 personas",
      ubicacion: "Barranquilla, Atlántico",
      canal_contacto_inicial: "Feria",
      fecha_primer_contacto: "2026-08-01",
      prioridad: "ALTA",
      estado: "CLIENTE_ACTIVO",
      prioridades_identificadas: "Transición energética",
      riesgos_barreras: "Presupuesto 2027",
      resumen_relacion: "Relación desde 2024",
      etiquetas: [],
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})

describe("NewClientButton", () => {
  it("opens the create dialog on click", async () => {
    const user = userEvent.setup()
    render(<NewClientButton users={USERS} onSaved={vi.fn()} />)
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Nuevo cliente" }))
    expect(await screen.findByRole("dialog")).toBeInTheDocument()
    expect(screen.getByRole("heading", { name: "Nuevo cliente" })).toBeInTheDocument()
})
})

// Jefe 2026-10-28 lane 2 task 2.6 (S6): «no aparecen al momento de crear un
// cliente». The form offers the LIVE task_tags catalog (shared with tasks, A1).
describe("ClientFormDialog — etiquetas (2.6)", () => {
  beforeEach(() => {
    taskTagsQuery.data = ["Urgente", "Aliado clave"]
    createMutation.mutateAsync.mockReset()
    createMutation.mutateAsync.mockResolvedValue({ cliente: {} })
    updateMutation.mutateAsync.mockReset()
    updateMutation.mutateAsync.mockResolvedValue({ cliente: {} })
  })

  it("offers every live catalog tag as an unpressed chip, including one created in admin", () => {
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    const group = screen.getByRole("group", { name: "Etiquetas" })
    const chips = Array.from(group.querySelectorAll("button")).map((b) => b.textContent)
    expect(chips).toEqual(["Urgente", "Aliado clave"])
    expect(screen.getByRole("button", { name: "Aliado clave" })).toHaveAttribute("aria-pressed", "false")
  })

  it("sends the picked tags in catalog-click order when creating", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    await user.type(screen.getByLabelText(/Nombre \*/), "Alcaldía de Prueba")
    await pickResponsable(user)
    await user.click(screen.getByRole("button", { name: "Aliado clave" }))
    await user.click(screen.getByRole("button", { name: "Urgente" }))
    expect(screen.getByRole("button", { name: "Aliado clave" })).toHaveAttribute("aria-pressed", "true")
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))

    expect(createMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ nombre: "Alcaldía de Prueba", etiquetas: ["Aliado clave", "Urgente"] }),
    )
  })

  it("prefills stored tags on edit, keeps one no longer in the catalog and lets it be removed", async () => {
    const user = userEvent.setup()
    const cliente = { ...CLIENTE, etiquetas: ["Urgente", "Etiqueta retirada"] }
    const { rerender } = render(
      <ClientFormDialog open={false} cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />,
    )
    rerender(<ClientFormDialog open cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />)

    const group = screen.getByRole("group", { name: "Etiquetas" })
    const chips = Array.from(group.querySelectorAll("button")).map((b) => b.textContent)
    expect(chips).toEqual(["Urgente", "Aliado clave", "Etiqueta retirada"])
    expect(screen.getByRole("button", { name: "Urgente" })).toHaveAttribute("aria-pressed", "true")
    expect(screen.getByRole("button", { name: "Etiqueta retirada" })).toHaveAttribute("aria-pressed", "true")

    await user.click(screen.getByRole("button", { name: "Etiqueta retirada" }))
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }))

    expect(updateMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ etiquetas: ["Urgente"] }),
    )
  })

  it("falls back to the factory tags while the live catalog loads", () => {
    taskTagsQuery.data = undefined
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    const group = screen.getByRole("group", { name: "Etiquetas" })
    expect(group.querySelectorAll("button").length).toBeGreaterThan(0)
    expect(screen.queryByRole("button", { name: "Aliado clave" })).not.toBeInTheDocument()
  })
})

describe("ClientFormDialog — modal review (2.7)", () => {
  it("disables Cancelar while the client is being saved", () => {
    createMutation.isPending = true
    try {
      render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
      expect(screen.getByRole("button", { name: "Guardando…" })).toBeDisabled()
      expect(screen.getByRole("button", { name: "Cancelar" })).toBeDisabled()
    } finally {
      createMutation.isPending = false
    }
  })

  it("keeps Cancelar enabled when nothing is saving", () => {
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeEnabled()
  })
})

// V5 (S3, decision L8): the departamento is a select of the official list, optional.
describe("ClientFormDialog — departamento (V5)", () => {
  function departamentoTrigger() {
    return screen.getByRole("combobox", { name: "Departamento" })
  }

  beforeEach(() => {
    createMutation.mutateAsync.mockReset()
    createMutation.mutateAsync.mockResolvedValue({ cliente: {} })
    updateMutation.mutateAsync.mockReset()
    updateMutation.mutateAsync.mockResolvedValue({ cliente: {} })
  })

  it("offers the official departamentos in a select and sends the picked one on create", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    await user.type(screen.getByLabelText(/Nombre \*/), "Alcaldía de Prueba")
    await pickResponsable(user)

    expect(departamentoTrigger()).toHaveTextContent("Sin departamento")
    await user.click(departamentoTrigger())
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent)
    expect(options).toEqual(["Sin departamento", "Antioquia", "Caldas"])
    await user.click(screen.getByRole("option", { name: "Caldas" }))
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))

    expect(createMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ nombre: "Alcaldía de Prueba", departamento: "Caldas" }),
    )
  })

  it("clears a stored departamento on edit by sending null", async () => {
    const user = userEvent.setup()
    const cliente = { ...CLIENTE, departamento: "Antioquia" }
    const { rerender } = render(
      <ClientFormDialog open={false} cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />,
    )
    rerender(<ClientFormDialog open cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />)

    expect(departamentoTrigger()).toHaveTextContent("Antioquia")
    await user.click(departamentoTrigger())
    await user.click(await screen.findByRole("option", { name: "Sin departamento" }))
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }))

    expect(updateMutation.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ departamento: null }))
  })

  it("does not send departamento on edit when it did not change (previous payload)", async () => {
    const user = userEvent.setup()
    const cliente = { ...CLIENTE, departamento: "Antioquia" }
    const { rerender } = render(
      <ClientFormDialog open={false} cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />,
    )
    rerender(<ClientFormDialog open cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />)
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }))

    expect(updateMutation.mutateAsync.mock.calls[0][0]).not.toHaveProperty("departamento")
  })
})

// odd/tasks/cliente-municipio.md (S1): the municipio select depends on the chosen departamento.
describe("ClientFormDialog — municipio (cliente-municipio S1)", () => {
  function departamentoTrigger() {
    return screen.getByRole("combobox", { name: "Departamento" })
  }
  function municipioTrigger() {
    return screen.getByRole("combobox", { name: "Municipio" })
  }
  async function openEdit(cliente: ClientDetail) {
    const { rerender } = render(
      <ClientFormDialog open={false} cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />,
    )
    rerender(<ClientFormDialog open cliente={cliente} users={USERS} onOpenChange={vi.fn()} onSaved={vi.fn()} />)
  }

  beforeEach(() => {
    createMutation.mutateAsync.mockReset()
    createMutation.mutateAsync.mockResolvedValue({ cliente: {} })
    updateMutation.mutateAsync.mockReset()
    updateMutation.mutateAsync.mockResolvedValue({ cliente: {} })
  })

  it("is disabled until a departamento is chosen, then offers only that departamento's municipios", async () => {
    const user = userEvent.setup()
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)
    await user.type(screen.getByLabelText(/Nombre \*/), "Alcaldía de Prueba")
    await pickResponsable(user)

    expect(municipioTrigger()).toBeDisabled()
    await user.click(departamentoTrigger())
    await user.click(await screen.findByRole("option", { name: "Antioquia" }))
    expect(municipioTrigger()).toBeEnabled()
    await user.click(municipioTrigger())
    const options = (await screen.findAllByRole("option")).map((o) => o.textContent)
    expect(options).toEqual(["Sin municipio", "Envigado", "Medellín"])
    await user.click(screen.getByRole("option", { name: "Medellín" }))
    await user.click(screen.getByRole("button", { name: "Crear cliente" }))

    expect(createMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ departamento: "Antioquia", municipio_id: "m-med" }),
    )
  })

  it("clears the municipio when the departamento changes and sends both on edit", async () => {
    const user = userEvent.setup()
    await openEdit({ ...CLIENTE, departamento: "Antioquia", municipio_id: "m-med" })

    expect(municipioTrigger()).toHaveTextContent("Medellín")
    await user.click(departamentoTrigger())
    await user.click(await screen.findByRole("option", { name: "Caldas" }))
    expect(municipioTrigger()).toHaveTextContent("Sin municipio")
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }))

    expect(updateMutation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ departamento: "Caldas", municipio_id: null }),
    )
  })

  it("does not send municipio_id on edit when it did not change (previous payload)", async () => {
    const user = userEvent.setup()
    await openEdit({ ...CLIENTE, departamento: "Antioquia", municipio_id: "m-med" })
    await user.click(screen.getByRole("button", { name: "Guardar cambios" }))

    expect(updateMutation.mutateAsync.mock.calls[0][0]).not.toHaveProperty("municipio_id")
  })

  it("shows a stored municipio that is no longer active by its name", async () => {
    await openEdit({
      ...CLIENTE,
      departamento: "Antioquia",
      municipio_id: "m-sus",
      municipio: { id: "m-sus", nombre: "Suspendido" },
    })

    expect(municipioTrigger()).toHaveTextContent("Suspendido")
  })

  it("keeps «Ubicación» as free text for the address", () => {
    render(<ClientFormDialog open onOpenChange={vi.fn()} users={USERS} onSaved={vi.fn()} />)

    expect(screen.getByLabelText("Ubicación")).toHaveAttribute("placeholder", "Dirección, barrio o sede")
  })
})
