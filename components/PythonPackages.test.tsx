// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, cleanup, render, screen, waitFor, fireEvent } from "@testing-library/react"

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock("@/lib/ui/api", () => ({ API_BASE: "/midhub/api", apiFetch: api.apiFetch }))
vi.mock("./AppChrome", () => ({ AppChrome: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))

import { PythonPackages } from "./PythonPackages"

afterEach(() => { cleanup(); api.apiFetch.mockReset() })

const json = (body: unknown, status = 200) => Response.json(body, { status })
const change = (status: string, extra: object = {}) => ({
  id: "c1", action: "install", status, error: null, step: 1, steps: 2, email: "a@b.c",
  createdAt: "2026-12-16T00:00:00Z", finishedAt: null, log: "Collecting requests", request: "requests", ...extra,
})
const state = (extra: object = {}) => ({
  ready: true, python: "3.12.3", venv: "/opt/midhub/python",
  packages: [{ name: "pip", version: "24.0" }, { name: "requests", version: "2.31.0" }],
  running: null, last: null, canRestore: true, ...extra,
})

describe("PythonPackages", () => {
  it("member sees packages but no admin controls", async () => {
    api.apiFetch.mockResolvedValue(json(state()))
    render(<PythonPackages email="m@x" role="member" />)
    await screen.findByText("requests")
    expect(screen.queryByText("Install")).toBeNull()
    expect(screen.queryByText("Uninstall")).toBeNull()
    expect(screen.queryByText("Restore Previous")).toBeNull()
  })

  it("admin installs and polls until the change finishes", async () => {
    let listCalls = 0
    api.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/python/changes" && init?.method === "POST") return json(change("running"), 202)
      if (path === "/python/changes/c1") return json(change("succeeded", { step: 2 }))
      if (path === "/python") { listCalls++; return json(state()) }
      throw new Error(path)
    })
    render(<PythonPackages email="a@x" role="admin" />)
    await screen.findByText("requests")
    fireEvent.change(screen.getByLabelText("Packages"), { target: { value: "requests" } })
    fireEvent.click(screen.getByRole("button", { name: "Install" }))
    await waitFor(() => expect(api.apiFetch).toHaveBeenCalledWith("/python/changes", expect.objectContaining({
      method: "POST", body: JSON.stringify({ action: "install", requirements: "requests" }),
    })))
    await waitFor(() => expect(listCalls).toBe(2), { timeout: 5000 })
    expect(api.apiFetch.mock.calls.some((c) => c[0] === "/python/changes/c1")).toBe(true)
  })

  it("shows the not-set-up message", async () => {
    api.apiFetch.mockResolvedValue(json(state({ ready: false, python: null, packages: [] })))
    render(<PythonPackages email="a@x" role="admin" />)
    expect(await screen.findByText(/sudo deploy\/install\.sh/)).toBeTruthy()
    expect(screen.queryByText("Package")).toBeNull()
  })

  it("resumes polling a running change on load, as background requests", async () => {
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/python") return json(state({ running: change("running") }))
      return json(change("running"))
    })
    render(<PythonPackages email="m@x" role="member" />)
    await waitFor(() => expect(api.apiFetch.mock.calls.some((c) => c[0] === "/python/changes/c1")).toBe(true), { timeout: 5000 })
    expect(screen.getByText(/Collecting requests/)).toBeTruthy()
    // Polls must not keep an idle session alive (same header as the Dashboard polls).
    for (const c of api.apiFetch.mock.calls.filter((c) => c[0] === "/python/changes/c1")) {
      expect(new Headers((c[1] as RequestInit | undefined)?.headers).get("X-Background")).toBe("1")
    }
    expect(screen.getByText(/Running: Install \(1\/2\)/)).toBeTruthy()
  })

  it("shows who, when and what for the last change, with Title Case action labels", async () => {
    const last = change("succeeded", {
      action: "uninstall", email: "admin@x.com", finishedAt: "2026-12-16T05:30:00Z", request: JSON.stringify(["six", "idna"]),
    })
    api.apiFetch.mockResolvedValue(json(state({ last })))
    render(<PythonPackages email="m@x" role="member" />)
    const line = await screen.findByText(/Last Change Succeeded: Uninstall/)
    expect(line.textContent).toContain("six, idna")
    expect(line.textContent).toContain("admin@x.com")
    expect(line.textContent).toContain(new Date("2026-12-16T05:30:00Z").toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" }))
    expect(line.textContent).not.toContain("uninstall")
  })

  it("truncates a long install request and labels a failed restore", async () => {
    const long = Array.from({ length: 40 }, (_, i) => `package${i}==1.0`).join("\n")
    api.apiFetch.mockResolvedValueOnce(json(state({ last: change("failed", { request: long, finishedAt: "2026-12-16T05:30:00Z" }) })))
    render(<PythonPackages email="m@x" role="member" />)
    const line = await screen.findByText(/Last Change Failed: Install/)
    expect(line.textContent).toContain("package0==1.0, package1==1.0")
    expect(line.textContent).toContain("…")
    expect(line.textContent).not.toContain("package39")
    cleanup()
    const restore = change("succeeded", { action: "restore", request: JSON.stringify({ install: ["six==1.16.0"], uninstall: ["idna"] }) })
    api.apiFetch.mockResolvedValueOnce(json(state({ last: restore })))
    render(<PythonPackages email="m@x" role="member" />)
    const r = await screen.findByText(/Last Change Succeeded: Restore/)
    expect(r.textContent).toContain("six==1.16.0")
    expect(r.textContent).toContain("idna")
  })

  it("does not open an empty restore confirm; shows the nothing-to-restore message", async () => {
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/python/restore-preview") return json({ install: [], uninstall: [] })
      return json(state())
    })
    render(<PythonPackages email="a@x" role="admin" />)
    await screen.findByText("requests")
    fireEvent.click(screen.getByRole("button", { name: "Restore Previous" }))
    expect(await screen.findByText(/ไม่มีสถานะก่อนหน้าให้กู้คืน/)).toBeTruthy()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("never offers Uninstall for pip", async () => {
    api.apiFetch.mockResolvedValue(json(state()))
    render(<PythonPackages email="a@x" role="admin" />)
    await screen.findByText("requests")
    const pipRow = screen.getByText("pip").closest("tr")!
    expect(pipRow.textContent).toContain("Upgrade")
    expect(pipRow.textContent).not.toContain("Uninstall")
    expect(screen.getByText("requests").closest("tr")!.textContent).toContain("Uninstall")
  })

  it("keeps polling after a transient fetch failure and ends not running", async () => {
    let polls = 0, listCalls = 0
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/python") { listCalls++; return json(state(listCalls === 1 ? { running: change("running") } : {})) }
      polls++
      if (polls === 1) throw new Error("network")
      return json(change("succeeded", { step: 2 }))
    })
    render(<PythonPackages email="a@x" role="admin" />)
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), { timeout: 5000 })
    await waitFor(() => expect(listCalls).toBe(2), { timeout: 8000 })
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByRole("button", { name: "Install" })).toBeTruthy()
    expect((screen.getAllByRole("button", { name: "Upgrade" })[0] as HTMLButtonElement).disabled).toBe(false)
  }, 15000)

  it("shows a 409 from the POST and closes the confirm dialog", async () => {
    api.apiFetch.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/python/changes" && init?.method === "POST") return json({ code: "python_busy", message: "มีงานกำลังทำอยู่" }, 409)
      return json(state())
    })
    render(<PythonPackages email="a@x" role="admin" />)
    await screen.findByText("requests")
    fireEvent.click(screen.getAllByRole("button", { name: "Upgrade" })[1])
    fireEvent.click(screen.getAllByRole("button", { name: "Upgrade" }).at(-1)!)
    expect(await screen.findByText("มีงานกำลังทำอยู่")).toBeTruthy()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("shows an error when the restore preview fetch rejects", async () => {
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/python/restore-preview") throw new Error("network")
      return json(state())
    })
    render(<PythonPackages email="a@x" role="admin" />)
    await screen.findByText("requests")
    fireEvent.click(screen.getByRole("button", { name: "Restore Previous" }))
    expect(await screen.findByRole("alert")).toBeTruthy()
  })

  it("stops polling on 404 and shows the reloaded state (not running)", async () => {
    let polls = 0, listCalls = 0
    api.apiFetch.mockImplementation(async (path: string) => {
      if (path === "/python") { listCalls++; return json(state(listCalls === 1 ? { running: change("running") } : {})) }
      polls++
      return json({ code: "not_found", message: "ไม่พบรายการ" }, 404)
    })
    render(<PythonPackages email="a@x" role="admin" />)
    expect(await screen.findByText("ไม่พบรายการ", {}, { timeout: 5000 })).toBeTruthy()
    await waitFor(() => expect(listCalls).toBe(2))
    await waitFor(() => expect((screen.getAllByRole("button", { name: "Upgrade" })[0] as HTMLButtonElement).disabled).toBe(false))
    await new Promise((r) => setTimeout(r, 2500))
    expect(polls).toBe(1)
  }, 15000)

  it("polls a different running change found after a 404 reload", async () => {
    vi.useFakeTimers()
    try {
      let listCalls = 0
      const polled: string[] = []
      api.apiFetch.mockImplementation(async (path: string) => {
        if (path === "/python") {
          listCalls++
          return json(state(listCalls === 1 ? { running: change("running") } : listCalls === 2 ? { running: change("running", { id: "c2" }) } : {}))
        }
        polled.push(path)
        if (path === "/python/changes/c1") return json({ code: "not_found", message: "ไม่พบรายการ" }, 404)
        return json(change("succeeded", { id: "c2" }))
      })
      render(<PythonPackages email="a@x" role="admin" />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
      await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
      expect(polled).toEqual(["/python/changes/c1", "/python/changes/c2"])
      expect(listCalls).toBe(3)
      expect((screen.getAllByRole("button", { name: "Upgrade" })[0] as HTMLButtonElement).disabled).toBe(false)
    } finally { vi.useRealTimers() }
  })
})
