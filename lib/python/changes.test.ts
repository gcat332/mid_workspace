import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { HelperRequest, PipStatus } from "@/lib/helper/protocol"

const dir = mkdtempSync(path.join(tmpdir(), "midhub-pychange-"))
const dbUrl = `file:${path.join(dir, "t.db")}`
const root = path.join(dir, "root")
process.env.DATABASE_URL = dbUrl
process.env.MIDHUB_ROOT = root
process.env.JWT_SECRET = "x".repeat(40)
process.env.MIDHUB_VAULT_KEY = "k"

const h = vi.hoisted(() => ({
  calls: [] as HelperRequest[],
  pip: { state: "running", exitCode: null, result: "" } as PipStatus,
  runError: null as Error | null,
}))
vi.mock("@/lib/helper/client", () => ({
  callHelper: vi.fn(async (req: HelperRequest) => {
    h.calls.push(req)
    if (req.op === "pipRun" && h.runError) throw h.runError
    return req.op === "pipStatus" ? { ok: true, pip: h.pip } : { ok: true }
  }),
}))
vi.mock("@/lib/audit", () => ({ recordAudit: vi.fn(async () => {}) }))

type Mod = typeof import("./changes")
let ch: Mod
let prisma: typeof import("@/lib/db/client").prisma
let recordAudit: ReturnType<typeof vi.fn>
let MidError: typeof import("@/lib/mids/names").MidError

const admin = { userId: "admin1", email: "a@x.com", role: "admin" as const, ahAt: 0 }
const inst = { action: "install" as const, requirements: "requests==2.32.3" }
const venv = path.join(root, "python")
const site = path.join(venv, "lib/python3.12/site-packages")
const runs = path.join(root, "pyjobs")

function setPackages(pkgs: Record<string, string>) {
  rmSync(site, { recursive: true, force: true })
  for (const [name, version] of Object.entries(pkgs)) {
    const d = path.join(site, `${name}-${version}.dist-info`)
    mkdirSync(d, { recursive: true })
    writeFileSync(path.join(d, "METADATA"), `Metadata-Version: 2.1\nName: ${name}\nVersion: ${version}\n`)
  }
}

const succeed = () => (h.pip = { state: "succeeded", exitCode: 0, result: "success" })
const runIds = () => h.calls.filter((c) => c.op === "pipRun")

/** Runs a change to success (pip "succeeds" for every step) and applies `after` as the new package set. */
async function finish(id: string, after: Record<string, string>) {
  succeed()
  for (let i = 0; i < 10; i++) {
    const v = await ch.advanceChange(id)
    if (v.status !== "running") {
      setPackages(after)
      return v
    }
  }
  throw new Error("did not finish")
}

beforeAll(async () => {
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: dbUrl }, stdio: "pipe" })
  ;({ prisma } = await import("@/lib/db/client"))
  ch = await import("./changes")
  recordAudit = (await import("@/lib/audit")).recordAudit as unknown as ReturnType<typeof vi.fn>
  ;({ MidError } = await import("@/lib/mids/names"))
}, 60000)

afterAll(async () => {
  await prisma.$disconnect()
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(async () => {
  await prisma.pythonChange.deleteMany()
  rmSync(root, { recursive: true, force: true })
  mkdirSync(path.join(venv, "bin"), { recursive: true })
  writeFileSync(path.join(venv, "bin/pip"), "")
  mkdirSync(runs, { recursive: true })
  setPackages({ pip: "24.0", requests: "2.31.0", idna: "3.6" })
  h.calls = []
  h.pip = { state: "running", exitCode: null, result: "" }
  h.runError = null
  recordAudit.mockClear()
})

describe("startChange", () => {
  it("starts an install: snapshot, one step, pipRun with runId <id>-0", async () => {
    const v = await ch.startChange(admin, { action: "install", requirements: "requests==2.32.3\nidna" })
    expect(h.calls[0]).toEqual({ op: "pipRun", runId: `${v.id}-0`, action: "install", requirements: "requests==2.32.3\nidna" })
    expect(v).toMatchObject({ action: "install", status: "running", step: 0, steps: 1, email: "a@x.com", error: null, finishedAt: null, request: "requests==2.32.3\nidna" })
    const row = await prisma.pythonChange.findUniqueOrThrow({ where: { id: v.id } })
    expect(row.snapshot).toBe("idna==3.6\npip==24.0\nrequests==2.31.0\n")
    expect(row.request).toBe("requests==2.32.3\nidna")
    expect(JSON.parse(row.steps)).toEqual([{ action: "install", requirements: "requests==2.32.3\nidna" }])
  })

  it("builds upgrade and uninstall steps", async () => {
    const up = await ch.startChange(admin, { action: "upgrade", name: "requests" })
    expect(runIds()[0]).toEqual({ op: "pipRun", runId: `${up.id}-0`, action: "upgrade", requirements: "requests" })
    await finish(up.id, { pip: "24.0", requests: "2.32.3", idna: "3.6" })
    const un = await ch.startChange(admin, { action: "uninstall", names: ["idna", "requests"] })
    expect(runIds()[1]).toEqual({ op: "pipRun", runId: `${un.id}-0`, action: "uninstall", names: ["idna", "requests"] })
    expect((await prisma.pythonChange.findUniqueOrThrow({ where: { id: un.id } })).request).toBe('["idna","requests"]')
  })

  it("refuses a second change while one runs (python_busy) and calls pipRun once", async () => {
    h.pip = { state: "running", exitCode: null, result: "" }
    const results = await Promise.allSettled([ch.startChange(admin, inst), ch.startChange(admin, inst)])
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(["python_busy"])
    expect(runIds()).toHaveLength(1)
    expect(await prisma.pythonChange.count()).toBe(1)
  })

  it("refuses when the environment is not set up", async () => {
    rmSync(path.join(venv, "bin/pip"))
    await expect(ch.startChange(admin, inst)).rejects.toMatchObject({ code: "python_env_missing", status: 503 })
    expect(await prisma.pythonChange.count()).toBe(0)
    expect(h.calls).toEqual([])
  })

  it("maps the helper's not_found (environment gone) to python_env_missing", async () => {
    h.runError = new MidError("not_found", undefined, undefined, "python environment not set up")
    await expect(ch.startChange(admin, inst)).rejects.toMatchObject({ code: "python_env_missing", status: 503 })
    const row = await prisma.pythonChange.findFirstOrThrow()
    expect(row.status).toBe("failed")
    expect(row.error).toContain("Python environment")
    expect(row.error).not.toContain("MID")
  })

  it("maps not_found on a later restore step to python_env_missing too", async () => {
    const first = await ch.startChange(admin, inst)
    await finish(first.id, { pip: "24.0", requests: "2.32.3", idna: "3.6", urllib3: "2.2.0" })
    h.pip = { state: "running", exitCode: null, result: "" }
    const r = await ch.startChange(admin, { action: "restore" })
    expect(r.steps).toBe(2)
    succeed()
    h.runError = new MidError("not_found", undefined, undefined, "python environment not set up")
    const v = await ch.advanceChange(r.id)
    expect(v.status).toBe("failed")
    expect(v.error).toContain("Python environment")
  })

  it("marks the row failed, audits and rethrows when the helper refuses", async () => {
    h.runError = new MidError("busy", undefined, undefined, "another pip run is in progress")
    await expect(ch.startChange(admin, inst)).rejects.toMatchObject({ code: "busy" })
    const row = await prisma.pythonChange.findFirstOrThrow()
    expect(row).toMatchObject({ status: "failed" })
    expect(row.error).toContain("another pip run is in progress")
    expect(row.finishedAt).not.toBeNull()
    expect(recordAudit).toHaveBeenCalledTimes(1)
    expect(recordAudit).toHaveBeenCalledWith(
      { userId: "admin1", email: "a@x.com", role: "admin", ahAt: 0 },
      "python.install",
      undefined,
      expect.objectContaining({ request: "requests==2.32.3", status: "failed" }),
    )
  })

  it("keeps only the newest 20 changes", async () => {
    const base = Date.now() - 100_000
    for (let i = 0; i < 25; i++) {
      await prisma.pythonChange.create({
        data: { action: "install", request: `p${i}`, steps: "[]", status: "succeeded", snapshot: "", userId: "u", email: "e", createdAt: new Date(base + i * 1000), finishedAt: new Date(base + i * 1000) },
      })
    }
    const v = await ch.startChange(admin, inst)
    const left = await prisma.pythonChange.findMany({ orderBy: { createdAt: "desc" } })
    expect(left).toHaveLength(20)
    expect(left[0].id).toBe(v.id)
    expect(left.map((r) => r.request)).not.toContain("p5")
    expect(left.map((r) => r.request)).toContain("p6")
  })
})

describe("advanceChange", () => {
  it("stays running while pip runs, then succeeds, cleans up and audits once", async () => {
    const v = await ch.startChange(admin, inst)
    expect((await ch.advanceChange(v.id)).status).toBe("running")
    succeed()
    const done = await ch.advanceChange(v.id)
    expect(done).toMatchObject({ status: "succeeded", step: 0, steps: 1, error: null })
    expect(done.finishedAt).not.toBeNull()
    expect(h.calls.filter((c) => c.op === "pipCleanup")).toEqual([{ op: "pipCleanup", runId: `${v.id}-0` }])
    expect(recordAudit).toHaveBeenCalledTimes(1)
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ userId: "admin1" }), "python.install", undefined, {
      request: "requests==2.32.3",
      status: "succeeded",
      error: null,
    })
    // Finished: views are returned as is, no more helper calls.
    const n = h.calls.length
    expect((await ch.advanceChange(v.id)).status).toBe("succeeded")
    expect(h.calls.length).toBe(n)
    expect(recordAudit).toHaveBeenCalledTimes(1)
  })

  it("marks a failed pip run with its exit code", async () => {
    const v = await ch.startChange(admin, inst)
    h.pip = { state: "failed", exitCode: 1, result: "exit-code" }
    const f = await ch.advanceChange(v.id)
    expect(f).toMatchObject({ status: "failed", error: "pip จบด้วยรหัส 1 (exit-code)" })
    expect(h.calls.filter((c) => c.op === "pipCleanup")).toHaveLength(1)
    expect(recordAudit).toHaveBeenCalledTimes(1)
  })

  it("audits a failed change with the tail of the failing step's log", async () => {
    const v = await ch.startChange(admin, inst)
    writeFileSync(path.join(runs, `${v.id}-0.log`), "x".repeat(5000) + "ERROR: No matching distribution found for requests==9.9\n")
    h.pip = { state: "failed", exitCode: 1, result: "exit-code" }
    await ch.advanceChange(v.id)
    expect(recordAudit).toHaveBeenCalledTimes(1)
    const detail = recordAudit.mock.calls[0][3] as { status: string; logTail: string }
    expect(detail.status).toBe("failed")
    expect(detail.logTail).toContain("ERROR: No matching distribution found for requests==9.9")
    expect(Buffer.byteLength(detail.logTail)).toBeLessThanOrEqual(1000)
  })

  it("marks a lost run failed with the Thai message", async () => {
    const started = await ch.startChange(admin, inst)
    h.pip = { state: "missing", exitCode: null, result: "" }
    const v = await ch.advanceChange(started.id)
    expect(v.status).toBe("failed")
    expect(v.error).toContain("การรัน pip หายไป")
    expect(h.calls.filter((c) => c.op === "pipCleanup")).toHaveLength(0)
  })

  it("throws python_change_not_found for an unknown id", async () => {
    await expect(ch.advanceChange("nope")).rejects.toMatchObject({ code: "python_change_not_found", status: 404 })
  })

  it("shows the logs of steps 0..step, missing files as empty, capped at 64 KiB", async () => {
    setPackages({ pip: "24.0", requests: "2.32.3", urllib3: "2.2.0" })
    const first = await ch.startChange(admin, inst)
    await finish(first.id, { pip: "24.0", requests: "2.31.0", idna: "3.6" })
    h.pip = { state: "running", exitCode: null, result: "" }
    const r = await ch.startChange(admin, { action: "restore" })
    expect(r.steps).toBe(2)
    expect(r.log).toBe("")
    writeFileSync(path.join(runs, `${r.id}-0.log`), "installing\n")
    expect((await ch.advanceChange(r.id)).log).toBe("installing\n")
    succeed()
    const v = await ch.advanceChange(r.id) // step 0 done -> step 1 started
    expect(v).toMatchObject({ status: "running", step: 1 })
    writeFileSync(path.join(runs, `${r.id}-1.log`), "x".repeat(70 * 1024) + "end\n")
    h.pip = { state: "running", exitCode: null, result: "" }
    const big = await ch.advanceChange(r.id)
    expect(Buffer.byteLength(big.log)).toBe(64 * 1024)
    expect(big.log.endsWith("end\n")).toBe(true)
  })
})

describe("restore", () => {
  it("advances a restore through install then uninstall and audits once", async () => {
    const first = await ch.startChange(admin, inst)
    await finish(first.id, { pip: "24.0", requests: "2.32.3", idna: "3.6", urllib3: "2.2.0" })
    expect(await ch.restorePreview()).toEqual({ install: ["requests==2.31.0"], uninstall: ["urllib3"] })
    h.calls = []
    recordAudit.mockClear()
    h.pip = { state: "running", exitCode: null, result: "" }
    const r = await ch.startChange(admin, { action: "restore" })
    expect(r).toMatchObject({ action: "restore", status: "running", step: 0, steps: 2 })
    expect(h.calls.at(-1)).toEqual({ op: "pipRun", runId: `${r.id}-0`, action: "install", requirements: "requests==2.31.0" })
    succeed()
    const mid = await ch.advanceChange(r.id)
    expect(mid).toMatchObject({ status: "running", step: 1 })
    expect(h.calls.slice(-2)).toEqual([
      { op: "pipCleanup", runId: `${r.id}-0` },
      { op: "pipRun", runId: `${r.id}-1`, action: "uninstall", names: ["urllib3"] },
    ])
    expect(recordAudit).not.toHaveBeenCalled()
    const done = await ch.advanceChange(r.id)
    expect(done).toMatchObject({ status: "succeeded", step: 1 })
    expect(recordAudit).toHaveBeenCalledTimes(1)
    expect(recordAudit.mock.calls[0][1]).toBe("python.restore")
  })

  it("restore twice switches back (the restore took its own snapshot)", async () => {
    const first = await ch.startChange(admin, inst)
    await finish(first.id, { pip: "24.0", requests: "2.32.3", idna: "3.6", urllib3: "2.2.0" })
    h.pip = { state: "running", exitCode: null, result: "" }
    const r1 = await ch.startChange(admin, { action: "restore" })
    await finish(r1.id, { pip: "24.0", requests: "2.31.0", idna: "3.6" })
    expect(await ch.restorePreview()).toEqual({ install: ["requests==2.32.3", "urllib3==2.2.0"], uninstall: [] })
    h.calls = []
    h.pip = { state: "running", exitCode: null, result: "" }
    const r2 = await ch.startChange(admin, { action: "restore" })
    expect(r2.steps).toBe(1)
    expect(h.calls.at(-1)).toEqual({ op: "pipRun", runId: `${r2.id}-0`, action: "install", requirements: "requests==2.32.3\nurllib3==2.2.0" })
  })

  it("skips a later change that altered nothing (failed install) and restores the useful snapshot", async () => {
    const a = await ch.startChange(admin, { action: "install", requirements: "six" })
    await finish(a.id, { pip: "24.0", requests: "2.31.0", idna: "3.6", six: "1.16.0" })
    h.pip = { state: "running", exitCode: null, result: "" }
    const b = await ch.startChange(admin, { action: "install", requirements: "nosuchpkg" })
    h.pip = { state: "failed", exitCode: 1, result: "exit-code" }
    expect((await ch.advanceChange(b.id)).status).toBe("failed") // packages unchanged
    expect(await ch.restorePreview()).toEqual({ install: [], uninstall: ["six"] })
    h.calls = []
    h.pip = { state: "running", exitCode: null, result: "" }
    const r1 = await ch.startChange(admin, { action: "restore" })
    expect(h.calls.at(-1)).toEqual({ op: "pipRun", runId: `${r1.id}-0`, action: "uninstall", names: ["six"] })
    await finish(r1.id, { pip: "24.0", requests: "2.31.0", idna: "3.6" })
    // Restore twice still switches back: the restore's own snapshot differs from the state it produced.
    expect(await ch.restorePreview()).toEqual({ install: ["six==1.16.0"], uninstall: [] })
    h.pip = { state: "running", exitCode: null, result: "" }
    const r2 = await ch.startChange(admin, { action: "restore" })
    expect(h.calls.at(-1)).toEqual({ op: "pipRun", runId: `${r2.id}-0`, action: "install", requirements: "six==1.16.0" })
  })

  it("refuses with python_nothing_to_restore without a previous change or when nothing differs", async () => {
    await expect(ch.startChange(admin, { action: "restore" })).rejects.toMatchObject({ code: "python_nothing_to_restore" })
    expect(await ch.restorePreview()).toEqual({ install: [], uninstall: [] })
    const first = await ch.startChange(admin, inst)
    await finish(first.id, { pip: "24.0", requests: "2.31.0", idna: "3.6" }) // pip changed nothing
    await expect(ch.startChange(admin, { action: "restore" })).rejects.toMatchObject({ code: "python_nothing_to_restore" })
    expect(await prisma.pythonChange.count()).toBe(1)
  })

  it("never plans 'uninstall everything' from an empty or garbled snapshot", async () => {
    for (const snapshot of ["", "garbage\nnot a pin\n"]) {
      await prisma.pythonChange.deleteMany()
      await prisma.pythonChange.create({
        data: { action: "install", request: "x", steps: "[]", status: "succeeded", snapshot, userId: "u", email: "e", finishedAt: new Date() },
      })
      expect(await ch.restorePreview()).toEqual({ install: [], uninstall: [] })
      await expect(ch.startChange(admin, { action: "restore" })).rejects.toMatchObject({ code: "python_nothing_to_restore" })
    }
    expect(runIds()).toHaveLength(0)
  })
})

describe("runningChange / lastFinishedChange", () => {
  it("returns the running change (advanced) and the last finished one", async () => {
    expect(await ch.runningChange()).toBeNull()
    expect(await ch.lastFinishedChange()).toBeNull()
    const v = await ch.startChange(admin, inst)
    expect((await ch.runningChange())?.id).toBe(v.id)
    succeed()
    expect(await ch.runningChange()).toBeNull()
    expect(await ch.lastFinishedChange()).toMatchObject({ id: v.id, status: "succeeded" })
  })
})

describe("runningChangeStale", () => {
  it("reads the running row without calling the helper", async () => {
    expect(await ch.runningChangeStale()).toBeNull()
    const v = await ch.startChange(admin, inst)
    h.calls.length = 0
    expect(await ch.runningChangeStale()).toMatchObject({ id: v.id, status: "running" })
    expect(h.calls).toHaveLength(0)
    succeed()
    await ch.advanceChange(v.id)
    expect(await ch.runningChangeStale()).toBeNull()
  })
})

describe("parseChangeInput", () => {
  it("parseChangeInput refuses pip uninstall and bad lines with the line number", () => {
    expect(() => ch.parseChangeInput({ action: "uninstall", names: ["PIP"] })).toThrow(expect.objectContaining({ code: "python_invalid" }))
    expect(() => ch.parseChangeInput({ action: "install", requirements: "ok\n-r x" })).toThrow(expect.objectContaining({ detail: "บรรทัด 2: -r x" }))
  })

  it("accepts the four valid shapes", () => {
    expect(ch.parseChangeInput({ action: "install", requirements: "requests\n" })).toEqual({ action: "install", requirements: "requests\n" })
    expect(ch.parseChangeInput({ action: "upgrade", name: "requests" })).toEqual({ action: "upgrade", name: "requests" })
    expect(ch.parseChangeInput({ action: "uninstall", names: ["a", "b"] })).toEqual({ action: "uninstall", names: ["a", "b"] })
    expect(ch.parseChangeInput({ action: "restore" })).toEqual({ action: "restore" })
  })

  it.each([
    [{}],
    [{ action: "nuke" }],
    [{ action: "install" }],
    [{ action: "install", requirements: "# nothing\n" }],
    [{ action: "install", requirements: 5 }],
    [{ action: "upgrade", name: "requests==2.0" }],
    [{ action: "upgrade" }],
    [{ action: "uninstall", names: [] }],
    [{ action: "uninstall", names: "requests" }],
    [{ action: "uninstall", names: ["ok", "bad name"] }],
    [{ action: "uninstall", names: Array.from({ length: 201 }, (_, i) => `p${i}`) }],
    [{ action: "restore", names: ["x"] }],
  ])("refuses %j with python_invalid", (body) => {
    expect(() => ch.parseChangeInput(body as Record<string, unknown>)).toThrow(expect.objectContaining({ code: "python_invalid", status: 400 }))
  })
})
