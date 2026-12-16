import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { pythonPaths } from "../lib/python/paths"
import type { HandlerDeps } from "./handler"
import { buildRunArgs, parseShow, pipCleanup, pipRun, pipStatus, pipUnit, SYSTEMD_RUN } from "./pip"

let tmp: string
let root: string
let calls: string[][]
let execCalls: { file: string; args: string[] }[]
let runResult: (args: string[]) => { code: number; stdout: string }
let execResult: { code: number; stdout: string }
let deps: HandlerDeps

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pip-"))
  root = path.join(tmp, "root")
  fs.mkdirSync(path.join(root, "python", "bin"), { recursive: true })
  fs.writeFileSync(path.join(root, "python", "bin", "pip"), "")
  fs.mkdirSync(path.join(root, "pyjobs"))
  calls = []
  execCalls = []
  runResult = () => ({ code: 0, stdout: "" })
  execResult = { code: 0, stdout: "Running as unit: midhub-pip-x.service" }
  deps = {
    systemctl: {
      async run(args) {
        calls.push(args)
        return runResult(args)
      },
      activeMidUnits: async () => [],
      enabledMidUnits: async () => [],
    },
    exec: async (file, args) => {
      execCalls.push({ file, args })
      return execResult
    },
    maxRunning: 4,
    midhubRoot: root,
  }
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const runs = () => path.join(root, "pyjobs")

describe("pythonPaths", () => {
  it("derives every path from the root", () => {
    const p = pythonPaths("/opt/midhub")
    expect(p).toMatchObject({ venv: "/opt/midhub/python", cache: "/opt/midhub/python-cache", runs: "/opt/midhub/pyjobs", pip: "/opt/midhub/python/bin/pip" })
    expect(p.log("ckabcdefghij-0")).toBe("/opt/midhub/pyjobs/ckabcdefghij-0.log")
    expect(p.req("ckabcdefghij-0")).toBe("/opt/midhub/pyjobs/ckabcdefghij-0.req")
  })
})

describe("buildRunArgs", () => {
  it("builds the exact systemd-run argv for install, upgrade and uninstall", () => {
    const paths = pythonPaths("/opt/midhub")
    const inst = buildRunArgs({ runId: "ckabcdefghij-0", action: "install", paths })
    expect(inst.slice(0, 5)).toEqual(["--unit=midhub-pip-ckabcdefghij-0", "--uid=midpy", "--gid=midpy", "--service-type=oneshot", "--no-block"])
    expect(inst).toContain("--property=ReadWritePaths=/opt/midhub/python /opt/midhub/python-cache")
    expect(inst).toContain("--property=StandardInput=file:/opt/midhub/pyjobs/ckabcdefghij-0.req")
    expect(inst.slice(inst.indexOf("--") + 1)).toEqual(["/opt/midhub/python/bin/pip", "install", "--index-url", "https://pypi.org/simple", "--progress-bar", "off", "-r", "/dev/stdin"])
    const up = buildRunArgs({ runId: "ckabcdefghij-0", action: "upgrade", paths })
    expect(up.slice(up.indexOf("--") + 1)).toContain("--upgrade")
    const un = buildRunArgs({ runId: "ckabcdefghij-1", action: "uninstall", names: ["requests", "idna"], paths })
    expect(un.some((a) => a.startsWith("--property=StandardInput"))).toBe(false)
    expect(un.slice(un.indexOf("--") + 1)).toEqual(["/opt/midhub/python/bin/pip", "uninstall", "-y", "requests", "idna"])
  })
  it("matches the full option list verbatim", () => {
    const paths = pythonPaths("/opt/midhub")
    expect(buildRunArgs({ runId: "ckabcdefghij-0", action: "upgrade", paths })).toEqual([
      "--unit=midhub-pip-ckabcdefghij-0",
      "--uid=midpy",
      "--gid=midpy",
      "--service-type=oneshot",
      "--no-block",
      "--property=RemainAfterExit=yes",
      "--property=NoNewPrivileges=yes",
      "--property=PrivateTmp=yes",
      "--property=ProtectSystem=strict",
      "--property=ProtectHome=yes",
      "--property=ReadWritePaths=/opt/midhub/python /opt/midhub/python-cache",
      "--property=MemoryMax=1G",
      "--property=TimeoutStartSec=30min",
      "--property=StandardInput=file:/opt/midhub/pyjobs/ckabcdefghij-0.req",
      "--property=StandardOutput=append:/opt/midhub/pyjobs/ckabcdefghij-0.log",
      "--property=StandardError=append:/opt/midhub/pyjobs/ckabcdefghij-0.log",
      "--setenv=HOME=/opt/midhub/python-cache",
      "--setenv=PIP_CACHE_DIR=/opt/midhub/python-cache/pip",
      "--setenv=PYTHONUNBUFFERED=1",
      "--setenv=PIP_NO_INPUT=1",
      "--setenv=PIP_DISABLE_PIP_VERSION_CHECK=1",
      "--",
      "/opt/midhub/python/bin/pip",
      "install",
      "--index-url",
      "https://pypi.org/simple",
      "--progress-bar",
      "off",
      "--upgrade",
      "-r",
      "/dev/stdin",
    ])
    expect(pipUnit("ckabcdefghij-0")).toBe("midhub-pip-ckabcdefghij-0.service")
  })
})

describe("pipRun", () => {
  it.each([
    [{ runId: "BAD", action: "install", requirements: "x" }],
    [{ runId: "ckabcdefghij-0", action: "install", requirements: "-r /etc/passwd" }],
    [{ runId: "ckabcdefghij-0", action: "upgrade", requirements: "a\nb" }],
    [{ runId: "ckabcdefghij-0", action: "uninstall", names: ["pip"] }],
    [{ runId: "ckabcdefghij-0", action: "uninstall", names: ["--yes"] }],
    [{ runId: "ckabcdefghij-0", action: "install", requirements: "x", names: ["y"] }],
    [{ runId: "ckabcdefghij-0", action: "upgrade", requirements: "requests==2.31.0" }],
    [{ runId: "ckabcdefghij-0", action: "uninstall", names: [] }],
    [{ runId: "ckabcdefghij-0", action: "uninstall", names: Array.from({ length: 201 }, (_, i) => `p${i}`) }],
    [{ runId: "ckabcdefghij-0", action: "uninstall", names: ["a"], requirements: "a" }],
    [{ runId: "ckabcdefghij-0", action: "uninstall", names: "requests" }],
    [{ runId: "ckabcdefghij-0", action: "install" }],
    [{ runId: "ckabcdefghij-0", action: "install", requirements: 5 }],
    [{ runId: "ckabcdefghij-0", action: "remove", names: ["a"] }],
    [{ runId: 7, action: "install", requirements: "x" }],
    [{ runId: "ckabcdefghij-0/../x", action: "install", requirements: "x" }],
  ])("refuses %j with pip_invalid and runs nothing", async (req) => {
    expect(await pipRun({ op: "pipRun", ...req } as never, deps)).toMatchObject({ ok: false, code: "pip_invalid" })
    expect(execCalls).toEqual([])
    expect(calls).toEqual([])
    expect(fs.readdirSync(runs())).toEqual([])
  })
  it("refuses busy while another pip unit is activating", async () => {
    runResult = (a) => (a[0] === "list-units" ? { code: 0, stdout: "midhub-pip-ckzzzzzzzzzz-0.service loaded activating start pip\n" } : { code: 0, stdout: "" })
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements: "requests" }, deps)).toMatchObject({ ok: false, code: "busy" })
    expect(calls).toEqual([["list-units", "--all", "--plain", "--no-legend", "--state=activating", "midhub-pip-*"]])
    expect(execCalls).toEqual([])
    expect(fs.readdirSync(runs())).toEqual([])
  })
  it("treats list-units exit 1 with no output as not busy", async () => {
    runResult = () => ({ code: 1, stdout: "" })
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements: "requests" }, deps)).toEqual({ ok: true })
  })
  it("refuses when the environment is missing", async () => {
    fs.rmSync(path.join(root, "python", "bin", "pip"))
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements: "requests" }, deps)).toEqual({
      ok: false,
      code: "not_found",
      message: "python environment not set up",
    })
    expect(execCalls).toEqual([])
  })
  it("writes the cleaned requirements and an empty log before starting", async () => {
    const requirements = "# pinned\nrequests==2.31.0  # http\n\nidna\n"
    const r = await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements }, deps)
    expect(r).toEqual({ ok: true })
    const req = path.join(runs(), "ckabcdefghij-0.req")
    const log = path.join(runs(), "ckabcdefghij-0.log")
    expect(fs.readFileSync(req, "utf8")).toBe("requests==2.31.0\nidna\n")
    // 0644: systemd opens StandardInput as root, but pip (midpy) reopens /dev/stdin, which re-checks the mode.
    expect(fs.statSync(req).mode & 0o777).toBe(0o644)
    expect(fs.readFileSync(log, "utf8")).toBe("")
    expect(fs.statSync(log).mode & 0o777).toBe(0o644)
    expect(execCalls).toEqual([{ file: SYSTEMD_RUN, args: buildRunArgs({ runId: "ckabcdefghij-0", action: "install", paths: pythonPaths(root) }) }])
  })
  it("replaces a leftover req symlink instead of writing through it", async () => {
    const target = path.join(tmp, "target")
    fs.writeFileSync(target, "keep")
    fs.symlinkSync(target, path.join(runs(), "ckabcdefghij-0.req"))
    fs.symlinkSync(target, path.join(runs(), "ckabcdefghij-0.log"))
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements: "idna" }, deps)).toEqual({ ok: true })
    expect(fs.readFileSync(target, "utf8")).toBe("keep")
    expect(fs.lstatSync(path.join(runs(), "ckabcdefghij-0.req")).isFile()).toBe(true)
  })
  it("upgrade passes one package name; uninstall writes no req file", async () => {
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "upgrade", requirements: "requests" }, deps)).toEqual({ ok: true })
    expect(fs.readFileSync(path.join(runs(), "ckabcdefghij-0.req"), "utf8")).toBe("requests\n")
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-1", action: "uninstall", names: ["requests", "idna"] }, deps)).toEqual({ ok: true })
    expect(fs.existsSync(path.join(runs(), "ckabcdefghij-1.req"))).toBe(false)
    expect(fs.existsSync(path.join(runs(), "ckabcdefghij-1.log"))).toBe(true)
    expect(execCalls[1].args.slice(-5)).toEqual([pythonPaths(root).pip, "uninstall", "-y", "requests", "idna"])
  })
  it("keeps only the newest 100 logs and removes the pruned runs' req files", async () => {
    const base = Date.now() / 1000 - 10_000
    for (let i = 0; i < 101; i++) {
      const id = `ckold${String(i).padStart(7, "0")}-0`
      fs.writeFileSync(path.join(runs(), `${id}.log`), "")
      fs.writeFileSync(path.join(runs(), `${id}.req`), "")
      fs.utimesSync(path.join(runs(), `${id}.log`), base + i, base + i)
    }
    expect(await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements: "idna" }, deps)).toEqual({ ok: true })
    const left = fs.readdirSync(runs())
    expect(left.filter((f) => f.endsWith(".log"))).toHaveLength(100)
    for (const gone of ["ckold0000000-0", "ckold0000001-0"]) {
      expect(left).not.toContain(`${gone}.log`)
      expect(left).not.toContain(`${gone}.req`)
    }
    expect(left).toContain("ckold0000002-0.log")
    expect(left).toContain("ckabcdefghij-0.log")
    expect(left).toContain("ckabcdefghij-0.req")
  })
  it("reports a systemd-run failure as systemctl_failed with the output tail", async () => {
    execResult = { code: 1, stdout: "x".repeat(2000) + "Unit midhub-pip-ckabcdefghij-0.service already exists." }
    const r = await pipRun({ op: "pipRun", runId: "ckabcdefghij-0", action: "install", requirements: "idna" }, deps)
    expect(r).toMatchObject({ ok: false, code: "systemctl_failed" })
    const msg = (r as { message: string }).message
    expect(msg).toContain("already exists.")
    expect(msg.length).toBeLessThanOrEqual(600)
  })
})

describe("parseShow", () => {
  it.each([
    ["LoadState=not-found\nActiveState=inactive\n", { state: "missing", exitCode: null, result: "" }],
    ["LoadState=loaded\nActiveState=activating\nResult=success\nExecMainStatus=0\n", { state: "running", exitCode: 0, result: "success" }],
    ["LoadState=loaded\nActiveState=active\nResult=success\nExecMainStatus=0\n", { state: "succeeded", exitCode: 0, result: "success" }],
    ["LoadState=loaded\nActiveState=failed\nResult=exit-code\nExecMainStatus=1\n", { state: "failed", exitCode: 1, result: "exit-code" }],
    ["LoadState=loaded\nActiveState=failed\nResult=oom-kill\nExecMainStatus=9\n", { state: "failed", exitCode: 9, result: "oom-kill" }],
    ["LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\n", { state: "failed", exitCode: 0, result: "success" }],
    ["LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nJob=\n", { state: "failed", exitCode: 0, result: "success" }],
    ["LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nJob=0\n", { state: "failed", exitCode: 0, result: "success" }],
    // --no-block: the start job is queued but the unit has not begun activating yet
    ["LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nJob=4242\n", { state: "running", exitCode: 0, result: "success" }],
  ])("parseShow %#", (out, want) => expect(parseShow(out)).toEqual(want))
})

describe("pipStatus and pipCleanup", () => {
  it("status runs systemctl show for the unit and returns the parsed state", async () => {
    runResult = () => ({ code: 0, stdout: "LoadState=loaded\nActiveState=activating\nResult=success\nExecMainStatus=0\n" })
    expect(await pipStatus("ckabcdefghij-0", deps)).toEqual({ ok: true, pip: { state: "running", exitCode: 0, result: "success" } })
    expect(calls).toEqual([["show", "midhub-pip-ckabcdefghij-0.service", "--property=LoadState,ActiveState,Result,ExecMainStatus,Job"]])
  })
  it("status and cleanup refuse a bad runId", async () => {
    expect(await pipStatus("../x", deps)).toMatchObject({ ok: false, code: "pip_invalid" })
    expect(await pipCleanup("../x", deps)).toMatchObject({ ok: false, code: "pip_invalid" })
    expect(calls).toEqual([])
  })
  it("status reports a failing systemctl show", async () => {
    runResult = () => ({ code: 1, stdout: "Access denied" })
    expect(await pipStatus("ckabcdefghij-0", deps)).toMatchObject({ ok: false, code: "systemctl_failed" })
  })
  it("cleanup stops, resets and removes the req file but keeps the log", async () => {
    fs.writeFileSync(path.join(runs(), "ckabcdefghij-0.req"), "idna\n")
    fs.writeFileSync(path.join(runs(), "ckabcdefghij-0.log"), "done\n")
    runResult = () => ({ code: 5, stdout: "Unit not loaded." })
    expect(await pipCleanup("ckabcdefghij-0", deps)).toEqual({ ok: true })
    expect(calls).toEqual([
      ["stop", "midhub-pip-ckabcdefghij-0.service"],
      ["reset-failed", "midhub-pip-ckabcdefghij-0.service"],
    ])
    expect(fs.existsSync(path.join(runs(), "ckabcdefghij-0.req"))).toBe(false)
    expect(fs.readFileSync(path.join(runs(), "ckabcdefghij-0.log"), "utf8")).toBe("done\n")
    expect(await pipCleanup("ckabcdefghij-0", deps)).toEqual({ ok: true }) // idempotent
  })
})
