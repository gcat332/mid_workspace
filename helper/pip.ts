import fs from "node:fs/promises"
import path from "node:path"
import { PIP_INDEX_URL, RUN_ID_RE, type HelperResponse, type PipAction, type PipStatus } from "../lib/helper/protocol"
import { pythonPaths } from "../lib/python/paths"
import { isPackageName, isProtected, parseRequirements } from "../lib/python/requirements"
import type { HandlerDeps } from "./handler"

// pip runs as midpy in a transient, sandboxed oneshot unit; never as root, never through a shell.
export const SYSTEMD_RUN = "/usr/bin/systemd-run"
export const pipUnit = (runId: string): string => `midhub-pip-${runId}.service`

const ACTIONS: readonly PipAction[] = ["install", "upgrade", "uninstall"]
const MAX_NAMES = 200
const KEEP_LOGS = 100
const BUSY_ARGS = ["list-units", "--all", "--plain", "--no-legend", "--state=activating", "midhub-pip-*"]
const SHOW_PROPS = "--property=LoadState,ActiveState,Result,ExecMainStatus,Job"

const fail = (code: Extract<HelperResponse, { ok: false }>["code"], message: string): HelperResponse => ({ ok: false, code, message })
const tail = (s: string, n = 500) => {
  const t = s.trim()
  return t.length > n ? "..." + t.slice(-n) : t
}

export function buildRunArgs(p: { runId: string; action: PipAction; names?: string[]; paths: ReturnType<typeof pythonPaths> }): string[] {
  const { runId, action, paths } = p
  const log = paths.log(runId)
  const cmd =
    action === "uninstall"
      ? [paths.pip, "uninstall", "-y", ...(p.names ?? [])]
      : [paths.pip, "install", "--index-url", PIP_INDEX_URL, "--progress-bar", "off", ...(action === "upgrade" ? ["--upgrade"] : []), "-r", "/dev/stdin"]
  return [
    `--unit=midhub-pip-${runId}`,
    "--uid=midpy",
    "--gid=midpy",
    "--service-type=oneshot",
    "--no-block",
    "--property=RemainAfterExit=yes",
    "--property=NoNewPrivileges=yes",
    "--property=PrivateTmp=yes",
    "--property=ProtectSystem=strict",
    "--property=ProtectHome=yes",
    `--property=ReadWritePaths=${paths.venv} ${paths.cache}`,
    "--property=MemoryMax=1G",
    "--property=TimeoutStartSec=30min",
    ...(action === "uninstall" ? [] : [`--property=StandardInput=file:${paths.req(runId)}`]),
    `--property=StandardOutput=append:${log}`,
    `--property=StandardError=append:${log}`,
    `--setenv=HOME=${paths.cache}`,
    `--setenv=PIP_CACHE_DIR=${paths.cache}/pip`,
    "--setenv=PYTHONUNBUFFERED=1",
    "--setenv=PIP_NO_INPUT=1",
    "--setenv=PIP_DISABLE_PIP_VERSION_CHECK=1",
    "--",
    ...cmd,
  ]
}

/** Parses `systemctl show <unit> --property=LoadState,ActiveState,Result,ExecMainStatus,Job` (Key=Value lines). */
export function parseShow(stdout: string): PipStatus {
  const kv = new Map<string, string>()
  for (const line of stdout.split("\n")) {
    const i = line.indexOf("=")
    if (i > 0) kv.set(line.slice(0, i).trim(), line.slice(i + 1).trim())
  }
  const status = kv.get("ExecMainStatus")
  const exitCode = status !== undefined && /^\d+$/.test(status) ? Number(status) : null
  const result = kv.get("Result") ?? ""
  const active = kv.get("ActiveState")
  const load = kv.get("LoadState")
  const job = kv.get("Job") ?? ""
  // Under --no-block the start job may still be queued: inactive with a pending job is not finished.
  const queued = job !== "" && job !== "0"
  const state: PipStatus["state"] =
    load === "not-found" || !active ? "missing"
    : active === "active" ? "succeeded"
    : active === "failed" ? "failed"
    : active === "inactive" ? (queued ? "running" : "failed")
    : "running" // activating, deactivating, reloading: not finished yet
  return { state, exitCode, result }
}

type Validated = { runId: string; action: PipAction; lines?: string[]; names?: string[] }

function validate(req: Record<string, unknown>): Validated | string {
  const { runId, action, requirements, names } = req
  if (typeof runId !== "string" || !RUN_ID_RE.test(runId)) return "invalid runId"
  if (typeof action !== "string" || !(ACTIONS as readonly string[]).includes(action)) return "invalid action"
  if (action === "uninstall") {
    if (requirements !== undefined) return "uninstall takes names, not requirements"
    if (!Array.isArray(names) || names.length < 1 || names.length > MAX_NAMES) return `uninstall needs 1-${MAX_NAMES} names`
    for (const n of names) {
      if (typeof n !== "string" || !isPackageName(n)) return "invalid package name"
      if (isProtected(n)) return `${n} is protected`
    }
    return { runId, action, names: names as string[] }
  }
  if (names !== undefined) return `${action} takes requirements, not names`
  if (typeof requirements !== "string") return "requirements must be a string"
  const parsed = parseRequirements(requirements)
  if (!parsed.ok) return `requirements rejected (${parsed.reason}${parsed.lineNo ? ` at line ${parsed.lineNo}` : ""})`
  if (action === "upgrade" && (parsed.lines.length !== 1 || !isPackageName(parsed.lines[0]))) return "upgrade needs exactly one package name"
  return { runId, action: action as PipAction, lines: parsed.lines }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p)
    return true
  } catch {
    return false
  }
}

/** Fresh file: any leftover entry (even a symlink) is removed first and O_EXCL never follows a link. */
async function writeFresh(file: string, content: string, mode: number): Promise<void> {
  await fs.rm(file, { force: true })
  await fs.writeFile(file, content, { mode, flag: "wx" })
  await fs.chmod(file, mode)
}

/** Keeps the newest KEEP_LOGS run logs (by mtime); a pruned run's .req goes with its log. */
async function prune(runs: string): Promise<void> {
  const logs: { name: string; mtime: number }[] = []
  for (const name of await fs.readdir(runs)) {
    if (!name.endsWith(".log")) continue
    try {
      logs.push({ name, mtime: (await fs.lstat(path.join(runs, name))).mtimeMs })
    } catch {}
  }
  logs.sort((a, b) => b.mtime - a.mtime)
  for (const { name } of logs.slice(KEEP_LOGS)) {
    await fs.rm(path.join(runs, name), { force: true })
    await fs.rm(path.join(runs, `${name.slice(0, -".log".length)}.req`), { force: true })
  }
}

export async function pipRun(req: Record<string, unknown>, deps: HandlerDeps): Promise<HelperResponse> {
  const v = validate(req)
  if (typeof v === "string") return fail("pip_invalid", v)
  const paths = pythonPaths(deps.midhubRoot)
  if (!(await exists(paths.pip))) return fail("not_found", "python environment not set up")

  const list = await deps.systemctl.run(BUSY_ARGS)
  // list-units exits 1 with no output when nothing matches; anything else unexpected is a failure, not "free".
  if (list.code !== 0 && !(list.code === 1 && list.stdout.trim() === "")) {
    return fail("systemctl_failed", `systemctl list-units failed (code ${list.code}): ${tail(list.stdout)}`)
  }
  if (list.stdout.split("\n").some((l) => l.trim() !== "")) return fail("busy", "another pip run is in progress")

  // 0644, not 0600: systemd opens StandardInput= as root, but pip (midpy) reopens /dev/stdin via
  // /proc/self/fd/0, which re-checks the file mode for midpy. The content is not secret.
  if (v.lines) await writeFresh(paths.req(v.runId), v.lines.join("\n") + "\n", 0o644)
  await writeFresh(paths.log(v.runId), "", 0o644)
  await prune(paths.runs)

  const r = await deps.exec(SYSTEMD_RUN, buildRunArgs({ runId: v.runId, action: v.action, names: v.names, paths }))
  if (r.code !== 0) return fail("systemctl_failed", `systemd-run failed (code ${r.code}): ${tail(r.stdout)}`)
  return { ok: true }
}

export async function pipStatus(runId: string, deps: HandlerDeps): Promise<HelperResponse> {
  if (typeof runId !== "string" || !RUN_ID_RE.test(runId)) return fail("pip_invalid", "invalid runId")
  const r = await deps.systemctl.run(["show", pipUnit(runId), SHOW_PROPS])
  if (r.code !== 0) return fail("systemctl_failed", `systemctl show failed (code ${r.code}): ${tail(r.stdout)}`)
  return { ok: true, pip: parseShow(r.stdout) }
}

export async function pipCleanup(runId: string, deps: HandlerDeps): Promise<HelperResponse> {
  if (typeof runId !== "string" || !RUN_ID_RE.test(runId)) return fail("pip_invalid", "invalid runId")
  const unit = pipUnit(runId)
  // Exit codes ignored: the unit may already be gone or never have failed.
  await deps.systemctl.run(["stop", unit])
  await deps.systemctl.run(["reset-failed", unit])
  await fs.rm(pythonPaths(deps.midhubRoot).req(runId), { force: true })
  return { ok: true }
}
