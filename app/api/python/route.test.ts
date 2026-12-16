import { beforeEach, describe, expect, it, vi } from "vitest"

process.env.DATABASE_URL = "file:/tmp/midhub-pyroute-unused.db"
process.env.MIDHUB_ROOT = "/tmp/midhub-pyroute-root"
process.env.JWT_SECRET = "x".repeat(40)
process.env.MIDHUB_VAULT_KEY = "k"

const user = { userId: "u1", email: "a@x.com", role: "admin" as const, ahAt: 0 }
vi.mock("@/lib/auth/helpers", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/helpers")>()),
  requireUser: vi.fn(async () => user),
  requireAdmin: vi.fn(async () => user),
}))
const ch = vi.hoisted(() => ({
  startChange: vi.fn(),
  advanceChange: vi.fn(),
  runningChange: vi.fn(),
  runningChangeStale: vi.fn(),
  lastFinishedChange: vi.fn(),
  restorePreview: vi.fn(),
}))
vi.mock("@/lib/python/changes", async () => ({
  ...(await vi.importActual<typeof import("@/lib/python/changes")>("@/lib/python/changes")),
  ...ch,
}))
const listInstalled = vi.hoisted(() => vi.fn())
vi.mock("@/lib/python/packages", async () => ({
  ...(await vi.importActual<typeof import("@/lib/python/packages")>("@/lib/python/packages")),
  listInstalled,
}))

const view = { id: "c1", action: "install", status: "running", log: "" }
const post = (body: unknown) => new Request("http://x/", { method: "POST", body: JSON.stringify(body) })

beforeEach(() => {
  vi.resetAllMocks()
  listInstalled.mockResolvedValue({ ready: true, python: "3.12.1", packages: [{ name: "requests", version: "2.32.3" }] })
  ch.runningChange.mockResolvedValue(null)
  ch.lastFinishedChange.mockResolvedValue(null)
})

describe("POST /api/python/changes", () => {
  it("400 python_invalid for a bad body, without starting", async () => {
    const { POST } = await import("./changes/route")
    const res = await POST(post({ action: "install", requirements: "-r x" }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe("python_invalid")
    expect(ch.startChange).not.toHaveBeenCalled()
  })

  it("400 for a non-object body", async () => {
    const { POST } = await import("./changes/route")
    expect((await POST(new Request("http://x/", { method: "POST", body: "nope" }))).status).toBe(400)
  })

  it("202 with the view, passing the parsed input", async () => {
    ch.startChange.mockResolvedValue(view)
    const { POST } = await import("./changes/route")
    const res = await POST(post({ action: "install", requirements: "requests==2.32.3" }))
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual(view)
    expect(ch.startChange).toHaveBeenCalledWith(user, { action: "install", requirements: "requests==2.32.3" })
  })
})

describe("GET /api/python", () => {
  it("200 with ready:false when the environment is missing", async () => {
    listInstalled.mockResolvedValue({ ready: false, python: null, packages: [] })
    const { GET } = await import("./route")
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ready: false, python: null, packages: [], running: null, last: null, canRestore: false })
  })

  it("canRestore is true when there is a last change and nothing running", async () => {
    ch.lastFinishedChange.mockResolvedValue({ ...view, status: "succeeded" })
    const { GET } = await import("./route")
    const body = await (await GET()).json()
    expect(body.canRestore).toBe(true)
    expect(body.packages).toHaveLength(1)
    expect(typeof body.venv).toBe("string")
  })

  it("200 from the stale row when runningChange rejects, and logs why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const err = new Error("helper_down")
    ch.runningChange.mockRejectedValue(err)
    ch.runningChangeStale.mockResolvedValue(view)
    const { GET } = await import("./route")
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ running: view, canRestore: false })
    expect(warn).toHaveBeenCalledWith("[python] runningChange failed, using stored row:", err)
    warn.mockRestore()
  })
})

describe("change and preview routes", () => {
  it("GET changes/[id] advances and returns the view", async () => {
    ch.advanceChange.mockResolvedValue(view)
    const { GET } = await import("./changes/[id]/route")
    const res = await GET(new Request("http://x/"), { params: Promise.resolve({ id: "c1" }) })
    expect(await res.json()).toEqual(view)
    expect(ch.advanceChange).toHaveBeenCalledWith("c1")
  })

  it("GET restore-preview returns the plan", async () => {
    ch.restorePreview.mockResolvedValue({ install: ["a==1"], uninstall: [] })
    const { GET } = await import("./restore-preview/route")
    expect(await (await GET()).json()).toEqual({ install: ["a==1"], uninstall: [] })
  })
})
