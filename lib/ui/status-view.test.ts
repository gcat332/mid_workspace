import { describe, expect, it } from "vitest"
import { resumableUninstall, failedJobShown, formatBytes, formatJobTime, formatUptime, groupMids, instanceLabel, jobIsActive, quotaView, shortUptime, statusView, type MidView } from "./status-view"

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

describe("shortUptime", () => {
  const now = Date.parse("2026-12-21T12:00:00Z")
  it("keeps the largest unit only", () => {
    expect(shortUptime("2026-12-09T09:00:00Z", now)).toBe("12 วัน")
    expect(shortUptime("2026-12-21T08:40:00Z", now)).toBe("3 ชม.")
    expect(shortUptime("2026-12-21T11:40:00Z", now)).toBe("20 นาที")
    expect(shortUptime("2026-12-21T11:59:30Z", now)).toBe("น้อยกว่า 1 นาที")
  })
  it("unknown or unreadable: null", () => {
    expect(shortUptime(null, now)).toBeNull()
    expect(shortUptime("nope", now)).toBeNull()
  })
})

describe("instanceLabel", () => {
  it.each([
    ["https://acmeprod.service-now.com/nav_to.do", "acmeprod", "acmeprod.service-now.com"],
    ["acmeprod.service-now.com/x", "acmeprod", "acmeprod.service-now.com"],
    ["https://snow.acme.co.th:8443/", "snow.acme.co.th:8443", "snow.acme.co.th:8443"],
    ["https://acme.service-now.com.example.org", "acme.service-now.com.example.org", "acme.service-now.com.example.org"],
  ])("%s", (url, short, host) => {
    expect(instanceLabel(url)).toEqual({ short, host })
  })
  it("none", () => expect(instanceLabel(null)).toEqual({ short: "No Instance", host: null }))
})

describe("groupMids", () => {
  const now = Date.parse("2026-12-21T12:00:00Z")
  const mk = (name: string, state: MidView["status"]["state"], over: Partial<MidView> = {}): MidView => ({
    ...mid("installed", state), name, job: null, ...over,
  })
  const job = { id: "j", kind: "install", stage: "extract", status: "running", step: 3, steps: 6 }

  it("orders the groups, keeps the API's order inside one, and leaves empty groups out", () => {
    const groups = groupMids([mk("s", "stopped"), mk("r2", "running"), mk("u", "unknown"), mk("r1", "running"), mk("b", "starting"), mk("f", "failed")], now)
    expect(groups.map((g) => [g.title, g.rows.map((r) => r.mid.name)])).toEqual([
      ["Needs Attention", ["u", "f"]], ["Working", ["b"]], ["Running", ["r2", "r1"]], ["Stopped", ["s"]],
    ])
    expect(groupMids([mk("s", "stopped")], now).map((g) => g.title)).toEqual(["Stopped"])
    expect(groupMids([], now)).toEqual([])
  })

  it("running: memory, then the short uptime with the whole one beside it; unknown parts are null", () => {
    const status = { state: "running" as const, pid: 1, memoryBytes: 512 * 1024 ** 2, since: "2026-12-09T09:00:00Z" }
    expect(groupMids([mk("r", "running", { status })], now)[0].rows[0])
      .toMatchObject({ value: "512 MB", detail: "12 วัน", detailTitle: "12 วัน 3 ชม.", progress: null })
    expect(groupMids([mk("r", "running")], now)[0].rows[0]).toMatchObject({ value: null, detail: null, detailTitle: null })
  })

  it("working: the job's label, step and progress; no step when it is unknown", () => {
    const row = (j: MidView["job"]) => groupMids([mk("i", "unknown", { state: "installing", job: j })], now)[0].rows[0]
    expect(row(job)).toMatchObject({ value: "Extracting", detail: "Step 3 of 6", progress: 0.5 })
    expect(row({ ...job, step: undefined, steps: undefined })).toMatchObject({ value: "Extracting", detail: null, progress: null })
    expect(groupMids([mk("u", "running", { selfUpgrading: true })], now)[0]).toMatchObject({ title: "Working", rows: [{ value: "Upgrading", detail: null }] })
  })

  it("needs attention names the state; stopped adds nothing, even with stale memory and uptime", () => {
    const stale = { pid: null, memoryBytes: 1, since: "2026-12-21T09:00:00Z" }
    const failedInstall = { ...job, status: "failed" }
    expect(groupMids([
      mk("f", "failed", { status: { state: "failed", ...stale } }), mk("u", "unknown"),
      mk("i", "stopped", { state: "error", job: failedInstall }),
    ], now)[0].rows.map((r) => [r.value, r.detail, r.progress])).toEqual([["Failed", null, null], ["Unknown", null, null], ["Install Failed", null, null]])
    expect(groupMids([mk("s", "stopped", { status: { state: "stopped", ...stale } })], now)[0].rows[0])
      .toMatchObject({ value: null, detail: null, progress: null })
  })
})
