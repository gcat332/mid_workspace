// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { HostView, MidView } from "@/lib/ui/status-view"

vi.mock("next/navigation", () => ({ usePathname: () => "/" }))
vi.mock("./JobProgress", () => ({
  JobProgress: (p: { jobId: string; onClose: () => void }) => <div data-testid="job-progress">{p.jobId}<button onClick={p.onClose}>close-progress</button></div>,
}))
vi.mock("./ConfigTab", () => ({ ConfigTab: (p: { busyReason?: string | null; readOnly: boolean }) => <div data-testid="config-tab" data-readonly={String(p.readOnly)}>{String(p.busyReason)}</div> }))
vi.mock("./FilesTab", () => ({ FilesTab: (p: { busyReason?: string | null }) => <div data-testid="files-tab">{String(p.busyReason)}</div> }))

import { MidPanel } from "./MidPanel"

afterEach(cleanup)

const host: HostView = { totalBytes: 1, availableBytes: 1, running: 0, quotaUsed: 0, maxRunning: 4 }
const mk = (over: Partial<MidView> = {}): MidView => ({
  name: "m1", instanceUrl: "https://d.service-now.com", midName: "sn1", heapMb: 1024, version: null, state: "installed",
  status: { state: "stopped", pid: null, memoryBytes: null, since: null }, job: null, ...over,
})
const J = (kind: string, stage: string, status: string) => ({ id: "j1", kind, stage, status, createdAt: "2026-11-18T05:00:00.000Z" })
const btn = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement
const openMenu = () => { if (!screen.queryByRole("menu")) fireEvent.click(screen.getByRole("button", { name: "More actions" })) }
const item = (name: string) => { openMenu(); return screen.getByRole("menuitem", { name }) as HTMLButtonElement }
type Extra = { jobOwnedElsewhere?: boolean; optimisticBusy?: boolean }
const panel = (mid: MidView, isAdmin = true, onUninstall = vi.fn(), extra: Extra = {}) =>
  render(<MidPanel userId="u1" mid={mid} host={host} isAdmin={isAdmin} onChanged={() => {}} onUninstall={onUninstall} {...extra} />)

describe("MidPanel member view", () => {
  const up = () => mk({ status: { state: "running", pid: 1, memoryBytes: null, since: null } })

  it("member: no Repair Permissions, lifecycle buttons still enabled, config tab read-only", () => {
    panel(up(), false)
    expect(btn("Stop").disabled).toBe(false)
    expect(btn("Restart").disabled).toBe(false)
    openMenu()
    expect(screen.queryByRole("menuitem", { name: "Repair Permissions" })).toBeNull()
    fireEvent.click(screen.getByRole("tab", { name: "Configuration" }))
    expect(screen.getByTestId("config-tab").getAttribute("data-readonly")).toBe("true")
  })

  it("member: Start enabled on a stopped MID", () => {
    panel(mk(), false)
    expect(btn("Start").disabled).toBe(false)
  })

  it("admin: Repair Permissions present, config tab editable", () => {
    panel(up(), true)
    expect(item("Repair Permissions")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "Configuration" }))
    expect(screen.getByTestId("config-tab").getAttribute("data-readonly")).toBe("false")
  })
})

describe("MidPanel lifecycle", () => {
  it("idle admin: Start and Uninstall enabled, no job panel", () => {
    const onUninstall = vi.fn()
    panel(mk(), true, onUninstall)
    expect(btn("Start").disabled).toBe(false)
    expect(item("Uninstall").getAttribute("aria-disabled")).toBeNull()
    expect(screen.queryByTestId("job-progress")).toBeNull()
    fireEvent.click(item("Uninstall"))
    expect(onUninstall).toHaveBeenCalledTimes(1)
  })

  it("active job: progress shown, Start/Restart/fix/Uninstall disabled with the visible reason, tabs get busyReason", () => {
    panel(mk({ state: "installing", job: J("install", "extract", "running") }))
    expect(screen.getByTestId("job-progress").textContent).toContain("j1")
    for (const n of ["Start", "Restart"]) expect(btn(n).disabled).toBe(true)
    for (const n of ["Repair Permissions", "Uninstall"]) expect(item(n).getAttribute("aria-disabled")).toBe("true")
    expect(document.getElementById("mid-busy-reason")!.textContent).toContain("มีงานกำลังทำอยู่")
    fireEvent.click(screen.getByRole("tab", { name: "Configuration" }))
    expect(screen.getByTestId("config-tab").textContent).toBe("มีงานกำลังทำอยู่")
    fireEvent.click(screen.getByRole("tab", { name: "Files" }))
    expect(screen.getByTestId("files-tab").textContent).toBe("มีงานกำลังทำอยู่")
  })

  it("ServiceNow self-upgrade: Restart/Stop/Repair disabled with the upgrade reason, tabs read the same reason", () => {
    panel(mk({ selfUpgrading: true, status: { state: "running", pid: 1, memoryBytes: null, since: null } }))
    for (const n of ["Stop", "Restart"]) expect(btn(n).disabled).toBe(true)
    expect(item("Repair Permissions").getAttribute("aria-disabled")).toBe("true")
    expect(document.getElementById("mid-busy-reason")!.textContent).toContain("ServiceNow กำลังอัปเกรด")
    fireEvent.click(screen.getByRole("tab", { name: "Configuration" }))
    expect(screen.getByTestId("config-tab").textContent).toContain("ServiceNow กำลังอัปเกรด")
  })

  it("ServiceNow self-upgrade on a stopped MID disables Start", () => {
    panel(mk({ selfUpgrading: true }))
    expect(btn("Start").disabled).toBe(true)
  })

  it("active job on a running installed MID disables Stop too", () => {
    panel(mk({ status: { state: "running", pid: 1, memoryBytes: null, since: null }, job: J("install", "waitConnected", "running") }))
    expect(btn("Stop").disabled).toBe(true)
  })

  it("failed install: progress (retry/cancel live inside it) is shown, Uninstall stays available to admins, tabs not blocked", () => {
    panel(mk({ state: "error", job: J("install", "extract", "failed") }))
    expect(screen.getByTestId("job-progress")).toBeTruthy()
    expect(item("Uninstall").getAttribute("aria-disabled")).toBeNull()
    fireEvent.click(screen.getByRole("tab", { name: "Configuration" }))
    expect(screen.getByTestId("config-tab").textContent).toBe("null")
  })

  it("a server-side lifecycle refusal (409 job_active, e.g. Start on an `error` MID) is shown in ErrorNotice", async () => {
    const msg = "MID นี้ยังไม่พร้อมใช้งาน (ผิดพลาด) รอให้เสร็จหรือให้ Admin ตรวจสอบก่อน"
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "job_active", message: msg }, { status: 409 })))
    try {
      panel(mk({ state: "error", job: J("install", "waitConnected", "failed") }))
      fireEvent.click(btn("Start"))
      await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(msg))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("an old failed job on a healthy MID shows no progress", () => {
    panel(mk({ job: J("install", "extract", "failed") }))
    expect(screen.queryByTestId("job-progress")).toBeNull()
  })

  it("member: Uninstall disabled with 'ต้องเป็น Admin'", () => {
    panel(mk(), false)
    expect(item("Uninstall").getAttribute("aria-disabled")).toBe("true")
    expect(item("Uninstall").getAttribute("title")).toContain("ต้องเป็น Admin")
    expect(document.getElementById("mid-busy-reason")).toBeNull()
  })

  it("state other than installed|error: Uninstall disabled with the state reason", () => {
    panel(mk({ state: "upgrading" }))
    expect(item("Uninstall").getAttribute("aria-disabled")).toBe("true")
    expect(item("Uninstall").getAttribute("title")).toContain("ลบได้เฉพาะ MID ที่ติดตั้งเสร็จหรือมีปัญหา")
  })

  it("each header button is described only by its own reason", () => {
    panel(mk())
    expect(btn("Restart").getAttribute("aria-describedby")).toBe("mid-restart-reason")
    expect(document.getElementById("mid-restart-reason")!.textContent).toContain("Restart ใช้ได้เมื่อ MID กำลังรัน")
    expect(btn("Start").getAttribute("aria-describedby")).toBeNull()
    expect(document.getElementById("mid-busy-reason")).toBeNull()
    cleanup()
    panel(mk({ status: { state: "running", pid: 1, memoryBytes: null, since: null } }))
    expect(btn("Restart").getAttribute("aria-describedby")).toBeNull()
    expect(btn("Stop").getAttribute("aria-describedby")).toBeNull()
    expect(document.getElementById("mid-restart-reason")).toBeNull()
    cleanup()
    panel(mk({ status: { state: "running", pid: 1, memoryBytes: null, since: null }, job: J("install", "waitConnected", "running") }))
    expect(btn("Stop").getAttribute("aria-describedby")).toBe("mid-busy-reason")
    expect(btn("Restart").getAttribute("aria-describedby")).toBe("mid-restart-reason")
    expect(document.getElementById("mid-restart-reason")!.textContent).toBe(document.getElementById("mid-busy-reason")!.textContent)
    cleanup()
    panel(mk({ job: J("install", "extract", "running") }))
    expect(btn("Start").getAttribute("aria-describedby")).toBe("mid-busy-reason")
  })

  it("overview shows the latest job with a link to its progress view", () => {
    panel(mk({ job: J("install", "markRemoved", "succeeded") }))
    expect(screen.getByText(/Install · Succeeded/)).toBeTruthy()
    const a = screen.getByRole("link", { name: "View Progress" }) as HTMLAnchorElement
    expect(a.getAttribute("href")).toContain("?mid=m1&job=j1")
  })

  it.each(["uninstall", "cancel_install"])("%s job active: progress shown, writes blocked, no overview link", (kind) => {
    panel(mk({ state: "uninstalling", job: J(kind, "archive", "running") }))
    expect(screen.getByTestId("job-progress")).toBeTruthy()
    expect(btn("Start").disabled).toBe(true)
    expect(item("Uninstall").getAttribute("aria-disabled")).toBe("true")
    expect(document.getElementById("mid-busy-reason")!.textContent).toContain("มีงานกำลังทำอยู่")
    expect(screen.queryByRole("link", { name: "View Progress" })).toBeNull()
  })

  it.each(["uninstall", "cancel_install"])("%s job failed: progress shown, tabs blocked with the retry/cancel wording, no link", (kind) => {
    panel(mk({ state: "uninstalling", job: J(kind, "archive", "failed") }))
    expect(screen.getByTestId("job-progress")).toBeTruthy()
    expect(document.getElementById("mid-busy-reason")!.textContent).toContain("งานล้มเหลว — ลองใหม่หรือยกเลิกด้านล่าง")
    fireEvent.click(screen.getByRole("tab", { name: "Files" }))
    expect(screen.getByTestId("files-tab").textContent).toBe("งานล้มเหลว — ลองใหม่หรือยกเลิกด้านล่าง")
    expect(screen.queryByRole("link", { name: "View Progress" })).toBeNull()
  })

  it("a failed install in a transitional state uses the failed wording, an active one the busy wording", () => {
    panel(mk({ state: "installing", job: J("install", "extract", "failed") }))
    expect(document.getElementById("mid-busy-reason")!.textContent).toContain("งานล้มเหลว")
    expect(document.getElementById("mid-busy-reason")!.textContent).not.toContain("มีงานกำลังทำอยู่")
  })

  it("jobOwnedElsewhere hides the panel's own progress but still blocks writes", () => {
    panel(mk({ state: "uninstalling", job: J("uninstall", "archive", "running") }), true, vi.fn(), { jobOwnedElsewhere: true })
    expect(screen.queryByTestId("job-progress")).toBeNull()
    expect(btn("Start").disabled).toBe(true)
  })

  it("optimisticBusy blocks writes before the poll reports the job", () => {
    panel(mk(), true, vi.fn(), { optimisticBusy: true })
    expect(btn("Start").disabled).toBe(true)
    expect(item("Uninstall").getAttribute("aria-disabled")).toBe("true")
    expect(document.getElementById("mid-busy-reason")!.textContent).toContain("มีงานกำลังทำอยู่")
  })

  it("progress stays after the job ends (watched) until dismissed with onClose", () => {
    const { rerender } = panel(mk({ state: "installing", job: J("install", "extract", "running") }))
    const done = mk({ job: J("install", "markRemoved", "succeeded") })
    rerender(<MidPanel userId="u1" mid={done} host={host} isAdmin onChanged={() => {}} onUninstall={() => {}} />)
    expect(screen.getByTestId("job-progress")).toBeTruthy()
    fireEvent.click(screen.getByText("close-progress"))
    expect(screen.queryByTestId("job-progress")).toBeNull()
  })

  it("overview link: only for install/clone jobs that the panel does not already show", () => {
    panel(mk({ job: J("clone", "markRemoved", "succeeded") }))
    expect(screen.getByRole("link", { name: "View Progress" })).toBeTruthy()
    cleanup()
    panel(mk({ state: "error", job: J("install", "extract", "failed") })) // shown in the panel already
    expect(screen.queryByRole("link", { name: "View Progress" })).toBeNull()
  })
})

describe("MidPanel header (option A)", () => {
  it("shows a mono name, Restart/Start visible and a More actions menu with the three items", () => {
    panel(mk())
    expect(screen.getByRole("heading", { name: "m1" }).className).toContain("font-mono")
    expect(btn("Restart")).toBeTruthy()
    expect(screen.queryByRole("menu")).toBeNull()
    expect(screen.queryByRole("button", { name: "Uninstall" })).toBeNull()
    fireEvent.click(btn("More actions"))
    expect(screen.getAllByRole("menuitem").map((e) => e.textContent)).toEqual(["Repair Permissions", "Upgrade", "Uninstall"])
  })

  it("Upgrade is disabled, its reason is the title and screen-reader text; the old note line is gone", () => {
    panel(mk())
    expect(screen.queryByText(/ยังไม่เปิดให้ใช้ในเวอร์ชันนี้/, { selector: "p" })).toBeNull()
    const up = item("Upgrade")
    expect(up.getAttribute("aria-disabled")).toBe("true")
    expect(up.title).toBe("Upgrade ยังไม่เปิดให้ใช้ในเวอร์ชันนี้")
    expect(document.getElementById(up.getAttribute("aria-describedby")!)!.textContent).toBe(up.title)
  })

  it("the menu closes on Escape (focus back on the button) and on an outside press", () => {
    panel(mk())
    fireEvent.click(btn("More actions"))
    expect(screen.getByRole("menu")).toBeTruthy()
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByRole("menu")).toBeNull()
    expect(document.activeElement).toBe(btn("More actions"))
    fireEvent.click(btn("More actions"))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole("menu")).toBeNull()
  })

  it("Repair Permissions from the menu posts fixOwnership", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)
    try {
      panel(mk())
      fireEvent.click(item("Repair Permissions"))
      await waitFor(() => expect(screen.getByText(/ซ่อมสิทธิ์ไฟล์แล้ว/)).toBeTruthy())
      expect(JSON.stringify(fetchMock.mock.calls)).toContain("fixOwnership")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("an all-disabled menu still takes focus, arrows/Home/End move, Tab closes, activating a disabled item does nothing", () => {
    const onUninstall = vi.fn()
    panel(mk(), true, onUninstall, { optimisticBusy: true })
    openMenu()
    const items = screen.getAllByRole("menuitem")
    expect(items.every((i) => i.getAttribute("aria-disabled") === "true")).toBe(true)
    expect(document.activeElement).toBe(items[0])
    const menu = screen.getByRole("menu")
    fireEvent.keyDown(menu, { key: "ArrowDown" })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(menu, { key: "End" })
    expect(document.activeElement).toBe(items[2])
    fireEvent.keyDown(menu, { key: "Home" })
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(menu, { key: "ArrowUp" })
    expect(document.activeElement).toBe(items[2])
    fireEvent.click(items[2])
    expect(onUninstall).not.toHaveBeenCalled()
    expect(screen.getByRole("menu")).toBeTruthy()
    fireEvent.keyDown(menu, { key: "Tab" })
    expect(screen.queryByRole("menu")).toBeNull()
  })
})
