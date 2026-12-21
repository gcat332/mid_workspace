import { describe, expect, it } from "vitest"
import { resumableUninstall, failedJobShown, formatBytes, formatJobTime, formatUptime, jobIsActive, listDetail, quotaView, statusView, type MidView } from "./status-view"

const mid = (state: string, st: MidView["status"]["state"]): MidView => ({
  name: "m1", instanceUrl: null, midName: null, heapMb: 1024, version: null, state,
  status: { state: st, pid: null, memoryBytes: null, since: null },
})

describe("statusView", () => {
  it.each([
    ["ready", "running", "running", "Running"],
    ["ready", "stopped", "stopped", "Stopped"],
    ["ready", "starting", "busy", "Starting"],
    ["ready", "failed", "failed", "Failed"],
    ["ready", "unknown", "unknown", "Unknown"],
    ["installing", "stopped", "busy", "Working"],
    ["upgrading", "running", "busy", "Working"],
    ["uninstalling", "stopped", "busy", "Working"],
    ["error", "stopped", "failed", "Failed"],
  ])("state=%s status=%s", (state, st, tone, label) => {
    expect(statusView(mid(state, st as MidView["status"]["state"]))).toEqual({ tone, label })
  })
})

describe("statusView while ServiceNow upgrades the MID itself", () => {
  it("shows Upgrading although systemd still says running", () => {
    expect(statusView({ ...mid("ready", "running"), selfUpgrading: true })).toEqual({ tone: "busy", label: "Upgrading" })
    expect(statusView({ ...mid("ready", "running"), selfUpgrading: true }, "th")).toEqual({ tone: "busy", label: "กำลังอัปเกรด" })
  })
  it("an active MidHub job still wins, and no flag means the service state", () => {
    const job = { id: "j", kind: "install", stage: "download", status: "running" }
    expect(statusView({ ...mid("installing", "stopped"), job, selfUpgrading: true }).label).not.toBe("Upgrading")
    expect(statusView({ ...mid("ready", "running"), selfUpgrading: false }).label).toBe("Running")
  })
})

const withJob = (state: string, job: NonNullable<MidView["job"]>, st: MidView["status"]["state"] = "stopped"): MidView => ({ ...mid(state, st), job })
const J = (kind: string, stage: string, status: string) => ({ id: "j1", kind, stage, status, createdAt: "2026-11-18T05:00:00.000Z" })

describe("statusView with a job", () => {
  it.each([
    ["install", "fetchPackage", "Downloading"],
    ["install", "extract", "Extracting"],
    ["clone", "configure", "Configuring"],
    ["install", "waitConnected", "Waiting for Instance"],
    ["install", "precheck", "Installing"],
    ["uninstall", "stop", "Removing"],
    ["uninstall", "archive", "Removing"],
    ["cancel_install", "deleteDir", "Removing"],
  ])("running %s/%s -> yellow %s", (kind, stage, label) => {
    expect(statusView(withJob("installing", J(kind, stage, "running")))).toEqual({ tone: "busy", label })
  })
  it("queued counts as active; an active job beats a running service", () => {
    expect(statusView(withJob("installed", J("install", "extract", "queued"), "running"))).toEqual({ tone: "busy", label: "Extracting" })
  })
  it("failed install -> red 'Install Failed' while the MID is not installed", () => {
    expect(statusView(withJob("error", J("install", "extract", "failed")))).toEqual({ tone: "failed", label: "Install Failed" })
    expect(statusView(withJob("installing", J("clone", "extract", "failed")))).toEqual({ tone: "failed", label: "Install Failed" })
  })
  it("cancel_install: running -> Removing, failed -> Uninstall Failed", () => {
    expect(statusView(withJob("installing", J("cancel_install", "stop", "running")))).toEqual({ tone: "busy", label: "Removing" })
    expect(statusView(withJob("error", J("cancel_install", "stop", "failed")))).toEqual({ tone: "failed", label: "Uninstall Failed" })
  })
  it("failed removal -> red 'Uninstall Failed'", () => {
    expect(statusView(withJob("error", J("uninstall", "archive", "failed")))).toEqual({ tone: "failed", label: "Uninstall Failed" })
  })
  it("an old failed job does not hide a healthy installed MID", () => {
    expect(statusView(withJob("installed", J("install", "extract", "failed"), "running"))).toEqual({ tone: "running", label: "Running" })
  })
  it("succeeded/cancelled jobs and a null job fall back to the service state", () => {
    expect(statusView(withJob("installed", J("install", "markRemoved", "succeeded"), "running"))).toEqual({ tone: "running", label: "Running" })
    expect(statusView(withJob("installed", J("install", "extract", "cancelled"), "stopped"))).toEqual({ tone: "stopped", label: "Stopped" })
    expect(statusView({ ...mid("installed", "stopped"), job: null })).toEqual({ tone: "stopped", label: "Stopped" })
  })
})

describe("jobIsActive / failedJobShown", () => {
  it("detects an active job", () => {
    expect(jobIsActive(withJob("installing", J("install", "extract", "running")))).toBe(true)
    expect(jobIsActive(withJob("installed", J("install", "extract", "failed")))).toBe(false)
    expect(jobIsActive(mid("installed", "running"))).toBe(false)
  })
  it("shows a failed job only while the MID is not healthy", () => {
    expect(failedJobShown(withJob("error", J("install", "extract", "failed")))).toBe(true)
    expect(failedJobShown(withJob("installed", J("install", "extract", "failed")))).toBe(false)
    expect(failedJobShown(withJob("error", J("install", "extract", "succeeded")))).toBe(false)
  })
})

describe("resumableUninstall", () => {
  it("true for queued/running/failed uninstall jobs only", () => {
    for (const s of ["queued", "running", "failed"]) expect(resumableUninstall(withJob("uninstalling", J("uninstall", "stop", s)))).toBe(true)
    expect(resumableUninstall(withJob("installed", J("uninstall", "stop", "failed")))).toBe(false) // revived/re-imported since
    expect(resumableUninstall(withJob("error", J("uninstall", "stop", "failed")))).toBe(false)
    expect(resumableUninstall(withJob("uninstalling", J("uninstall", "stop", "succeeded")))).toBe(false)
    expect(resumableUninstall(withJob("uninstalling", J("uninstall", "stop", "cancelled")))).toBe(false)
    expect(resumableUninstall(withJob("installing", J("install", "extract", "running")))).toBe(false)
    expect(resumableUninstall(mid("installed", "running"))).toBe(false)
  })
})

describe("quotaView", () => {
  it("full at 4/4", () => expect(quotaView(4, 4)).toEqual({ text: "Running 4/4", full: true }))
  it("not full at 2/4", () => expect(quotaView(2, 4)).toEqual({ text: "Running 2/4", full: false }))
})

describe("formatJobTime", () => {
  it("renders Asia/Bangkok time and tolerates bad input", () => {
    expect(formatJobTime("2026-11-18T17:30:00Z")).toMatch(/00:30/) // UTC+7 crosses midnight
    expect(formatJobTime(undefined)).toBe("-")
    expect(formatJobTime("nope")).toBe("-")
  })
})

describe("formatters", () => {
  it("bytes", () => {
    expect(formatBytes(null)).toBe("-")
    expect(formatBytes(1536 * 1024 * 1024)).toBe("1.5 GB")
    expect(formatBytes(300 * 1024 * 1024)).toBe("300 MB")
  })
  it("uptime", () => {
    const now = Date.parse("2026-11-18T12:00:00Z")
    expect(formatUptime(null, now)).toBe("-")
    expect(formatUptime("2026-11-18T11:59:30Z", now)).toBe("น้อยกว่า 1 นาที")
    expect(formatUptime("2026-11-18T10:30:00Z", now)).toBe("1 ชม. 30 นาที")
    expect(formatUptime("2026-11-15T09:00:00Z", now)).toBe("3 วัน 3 ชม.")
  })
})

describe("listDetail", () => {
  const base = { state: "installed", job: null } as const
  const now = Date.parse("2026-12-21T12:00:00Z")
  it("running: uptime and memory, each left out when unknown", () => {
    const m = { ...base, status: { state: "running" as const, pid: 1, memoryBytes: 512 * 1024 ** 2, since: "2026-12-21T09:30:00Z" } }
    expect(listDetail(m, undefined, now)).toEqual({ detail: "2 ชม. 30 นาที · 512 MB", progress: null })
    expect(listDetail({ ...m, status: { ...m.status, since: null } }, undefined, now).detail).toBe("512 MB")
    expect(listDetail({ ...m, status: { ...m.status, since: null, memoryBytes: null } }, undefined, now).detail).toBeNull()
  })
  it("an active job shows its step and progress; without step/steps nothing", () => {
    const status = { state: "stopped" as const, pid: null, memoryBytes: null, since: null }
    const job = { id: "j", kind: "install", stage: "fetchPackage", status: "running", step: 2, steps: 8 }
    expect(listDetail({ state: "installing", status, job }, undefined, now)).toEqual({ detail: "2/8", progress: 0.25 })
    expect(listDetail({ state: "installing", status, job: { ...job, step: undefined, steps: undefined } }, undefined, now)).toEqual({ detail: null, progress: null })
  })
  it("stopped/failed/unknown: no detail", () => {
    for (const state of ["stopped", "failed", "unknown"] as const) {
      expect(listDetail({ ...base, status: { state, pid: null, memoryBytes: 1, since: "2026-12-21T09:00:00Z" } }, undefined, now))
        .toEqual({ detail: null, progress: null })
    }
  })
})
