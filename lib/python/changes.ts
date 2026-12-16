import { constants } from "node:fs"
import { open } from "node:fs/promises"
import type { PythonChange } from "@prisma/client"
import { recordAudit } from "@/lib/audit"
import type { SessionPayload } from "@/lib/auth/jwt"
import { prisma } from "@/lib/db/client"
import { env } from "@/lib/env"
import { callHelper } from "@/lib/helper/client"
import type { PipAction } from "@/lib/helper/protocol"
import { MidError } from "@/lib/mids/names"
import { freeze, listInstalled, restorePlan, type InstalledPackage } from "./packages"
import { pythonPaths } from "./paths"
import { isPackageName, isProtected, parseRequirements } from "./requirements"

export type PipStep = { action: PipAction; requirements?: string; names?: string[] }
export type ChangeInput =
  | { action: "install"; requirements: string }
  | { action: "upgrade"; name: string }
  | { action: "uninstall"; names: string[] }
  | { action: "restore" }
export type ChangeView = {
  id: string
  action: string
  /** What was asked: install = the requirements text, upgrade = the name, uninstall/restore = JSON. */
  request: string
  status: "running" | "succeeded" | "failed"
  error: string | null
  step: number
  steps: number
  email: string
  createdAt: string
  finishedAt: string | null
  log: string
}

const KEEP_CHANGES = 20
const LOG_BYTES = 64 * 1024
/** How much of the failing step's log goes into the audit detail. */
const AUDIT_LOG_BYTES = 1000
/** The helper accepts at most this many names per uninstall run. */
const MAX_NAMES = 200
const LOST_MESSAGE = "การรัน pip หายไป (เครื่องหรือ helper อาจรีสตาร์ต) ตรวจรายการแพ็กเกจแล้วลองใหม่"
const FINISHED = ["succeeded", "failed"]
const NEWEST_FIRST = [{ createdAt: "desc" as const }, { id: "desc" as const }]

const paths = () => pythonPaths(env.midhubRoot)
const invalid = (detail: string) => new MidError("python_invalid", undefined, undefined, detail)

// ---- input ----------------------------------------------------------------------------------------------------

const FIELDS: Record<ChangeInput["action"], string[]> = {
  install: ["action", "requirements"],
  upgrade: ["action", "name"],
  uninstall: ["action", "names"],
  restore: ["action"],
}

function checkRequirements(text: string): void {
  const r = parseRequirements(text)
  if (r.ok) return
  if (r.reason === "empty") throw invalid("ไม่มีรายการแพ็กเกจ (ทุกบรรทัดว่างหรือเป็นคอมเมนต์)")
  if (r.reason === "too_large") throw invalid("รายการยาวเกิน 64 KB")
  throw invalid(`บรรทัด ${r.lineNo}: ${r.line}`)
}

function checkNames(names: string[]): void {
  for (const n of names) {
    if (!isPackageName(n)) throw invalid(`ชื่อแพ็กเกจไม่ถูกต้อง: ${n}`)
    if (isProtected(n)) throw invalid(`ลบ ${n} ไม่ได้ (environment ต้องใช้)`)
  }
}

/** Validates a POST body into a ChangeInput; throws MidError("python_invalid") with the reason in `detail`. */
export function parseChangeInput(body: Record<string, unknown>): ChangeInput {
  const action = body.action
  if (typeof action !== "string" || !Object.hasOwn(FIELDS, action)) throw invalid("action ต้องเป็น install, upgrade, uninstall หรือ restore")
  const extra = Object.keys(body).filter((k) => !FIELDS[action as ChangeInput["action"]].includes(k))
  if (extra.length) throw invalid(`ช่องที่ไม่รู้จักสำหรับ ${action}: ${extra.join(", ")}`)

  if (action === "install") {
    if (typeof body.requirements !== "string") throw invalid("requirements ต้องเป็นข้อความ")
    checkRequirements(body.requirements)
    return { action, requirements: body.requirements }
  }
  if (action === "upgrade") {
    if (typeof body.name !== "string" || !isPackageName(body.name)) throw invalid(`ชื่อแพ็กเกจไม่ถูกต้อง: ${String(body.name)}`)
    return { action, name: body.name }
  }
  if (action === "uninstall") {
    const names = body.names
    if (!Array.isArray(names) || names.length < 1 || names.length > MAX_NAMES) throw invalid(`ต้องระบุชื่อแพ็กเกจ 1-${MAX_NAMES} ชื่อ`)
    if (!names.every((n): n is string => typeof n === "string")) throw invalid("ชื่อแพ็กเกจต้องเป็นข้อความ")
    checkNames(names)
    return { action, names }
  }
  return { action: "restore" }
}

// ---- lock -----------------------------------------------------------------------------------------------------

// One Node process serves the app: this async mutex makes "busy check, insert, pipRun" and every advance atomic.
// Kept on globalThis so several bundled copies of this module still share one lock. The helper's own busy check
// is the second line of defence.
const LOCK_KEY = "__midhubPythonChangeLock"
type LockHolder = { [LOCK_KEY]?: { tail: Promise<unknown> } }

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as LockHolder
  const lock = (g[LOCK_KEY] ??= { tail: Promise.resolve() })
  const run = lock.tail.then(fn)
  lock.tail = run.catch(() => {})
  return run
}

// ---- views ----------------------------------------------------------------------------------------------------

function parseSteps(json: string): PipStep[] {
  try {
    const v = JSON.parse(json)
    return Array.isArray(v) ? (v as PipStep[]) : []
  } catch {
    return []
  }
}

/** Last `bytes` of one run log; a missing or unreadable file reads as empty. */
async function tailFile(file: string, bytes = LOG_BYTES): Promise<Buffer> {
  let fh
  try {
    fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const st = await fh.stat()
    if (!st.isFile()) return Buffer.alloc(0)
    const len = Math.min(st.size, bytes)
    const buf = Buffer.alloc(len)
    const { bytesRead } = await fh.read(buf, 0, len, st.size - len)
    return buf.subarray(0, bytesRead)
  } catch {
    return Buffer.alloc(0)
  } finally {
    await fh?.close().catch(() => {})
  }
}

async function readLog(id: string, step: number): Promise<string> {
  const parts: Buffer[] = []
  for (let n = 0; n <= step; n++) parts.push(await tailFile(paths().log(`${id}-${n}`)))
  const all = Buffer.concat(parts)
  return all.subarray(Math.max(0, all.length - LOG_BYTES)).toString("utf8")
}

async function toView(row: PythonChange): Promise<ChangeView> {
  return {
    id: row.id,
    action: row.action,
    request: row.request,
    status: row.status as ChangeView["status"],
    error: row.error,
    step: row.step,
    steps: parseSteps(row.steps).length,
    email: row.email,
    createdAt: row.createdAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    log: await readLog(row.id, row.step),
  }
}

// ---- running a change -----------------------------------------------------------------------------------------

async function runStep(id: string, n: number, step: PipStep): Promise<void> {
  try {
    await callHelper({ op: "pipRun", runId: `${id}-${n}`, ...step })
  } catch (e) {
    // The helper's not_found here means the environment is gone; its generic text talks about MIDs.
    if (e instanceof MidError && e.code === "not_found") throw new MidError("python_env_missing", undefined, undefined, e.detail)
    throw e
  }
}

const errorText = (e: unknown): string =>
  e instanceof MidError ? (e.detail ? `${e.message} (${e.detail})` : e.message) : e instanceof Error ? e.message : String(e)

async function finish(row: PythonChange, status: "succeeded" | "failed", error: string | null): Promise<ChangeView> {
  const done = await prisma.pythonChange.update({ where: { id: row.id }, data: { status, error, finishedAt: new Date() } })
  const detail: Record<string, unknown> = { request: row.request, status, error }
  if (status === "failed") {
    const logTail = (await tailFile(paths().log(`${row.id}-${row.step}`), AUDIT_LOG_BYTES)).toString("utf8").trim()
    if (logTail) detail.logTail = logTail
  }
  await recordAudit({ userId: row.userId, email: row.email, role: "admin", ahAt: 0 }, `python.${row.action}`, undefined, detail)
  return toView(done)
}

async function advanceLocked(id: string): Promise<ChangeView> {
  const row = await prisma.pythonChange.findUnique({ where: { id } })
  if (!row) throw new MidError("python_change_not_found")
  if (row.status !== "running") return toView(row)

  const runId = `${row.id}-${row.step}`
  const { pip } = await callHelper({ op: "pipStatus", runId })
  if (!pip) throw new MidError("internal", undefined, undefined, "pipStatus returned no status")
  if (pip.state === "running") return toView(row)
  if (pip.state === "missing") return finish(row, "failed", LOST_MESSAGE)

  await callHelper({ op: "pipCleanup", runId })
  if (pip.state === "failed") return finish(row, "failed", `pip จบด้วยรหัส ${pip.exitCode ?? "?"} (${pip.result})`)

  const steps = parseSteps(row.steps)
  const next = row.step + 1
  if (next >= steps.length) return finish(row, "succeeded", null)
  // Record the step first: if the process dies after pipRun, the next poll then asks about the right run.
  const moved = await prisma.pythonChange.update({ where: { id }, data: { step: next } })
  try {
    await runStep(id, next, steps[next])
  } catch (e) {
    return finish(moved, "failed", errorText(e))
  }
  return toView(moved)
}

async function runningLocked(): Promise<ChangeView | null> {
  const row = await prisma.pythonChange.findFirst({ where: { status: "running" }, orderBy: NEWEST_FIRST })
  if (!row) return null
  const v = await advanceLocked(row.id)
  return v.status === "running" ? v : null
}

const lastFinishedRow = () => prisma.pythonChange.findFirst({ where: { status: { in: FINISHED } }, orderBy: NEWEST_FIRST })

/** True when the snapshot has at least one `name==version` pin (an empty or garbled one must never drive a restore). */
function hasPins(snapshot: string): boolean {
  return snapshot.split(/\r?\n/).some((raw) => {
    const line = raw.trim()
    const i = line.indexOf("==")
    return i > 0 && i + 2 < line.length && isPackageName(line.slice(0, i))
  })
}

/**
 * Restores the newest finished change whose snapshot differs from the current packages. A change that altered
 * nothing (a failed or refused install) has snapshot == current and is skipped, so it cannot hide the older useful
 * snapshot. A restore's own snapshot differs from the state it produced, so restoring twice switches back.
 */
async function planRestore(current: InstalledPackage[]): Promise<{ install: string[]; uninstall: string[] }> {
  const now = freeze(current)
  const rows = await prisma.pythonChange.findMany({ where: { status: { in: FINISHED } }, orderBy: NEWEST_FIRST, select: { snapshot: true } })
  for (const { snapshot } of rows) {
    if (snapshot === now || !hasPins(snapshot)) continue
    const plan = restorePlan(snapshot, current)
    if (plan.install.length || plan.uninstall.length) return plan
  }
  return { install: [], uninstall: [] }
}

async function buildSteps(input: ChangeInput, current: InstalledPackage[]): Promise<{ request: string; steps: PipStep[] }> {
  if (input.action === "install") {
    const r = parseRequirements(input.requirements)
    if (!r.ok) throw invalid(`บรรทัด ${r.lineNo}: ${r.line}`)
    return { request: input.requirements, steps: [{ action: "install", requirements: r.lines.join("\n") }] }
  }
  if (input.action === "upgrade") return { request: input.name, steps: [{ action: "upgrade", requirements: input.name }] }
  if (input.action === "uninstall") return { request: JSON.stringify(input.names), steps: [{ action: "uninstall", names: input.names }] }

  const plan = await planRestore(current)
  if (!plan.install.length && !plan.uninstall.length) throw new MidError("python_nothing_to_restore")
  // Snapshot lines and package names come from the (untrusted) environment: check them before anything runs, so a
  // bad entry cannot stop a restore half-way.
  const steps: PipStep[] = []
  if (plan.install.length) {
    checkRequirements(plan.install.join("\n"))
    steps.push({ action: "install", requirements: plan.install.join("\n") })
  }
  checkNames(plan.uninstall)
  for (let i = 0; i < plan.uninstall.length; i += MAX_NAMES) steps.push({ action: "uninstall", names: plan.uninstall.slice(i, i + MAX_NAMES) })
  return { request: JSON.stringify(plan), steps }
}

async function pruneOld(): Promise<void> {
  const old = await prisma.pythonChange.findMany({ orderBy: NEWEST_FIRST, skip: KEEP_CHANGES, select: { id: true } })
  if (old.length) await prisma.pythonChange.deleteMany({ where: { id: { in: old.map((r) => r.id) } } })
}

// ---- public API -----------------------------------------------------------------------------------------------

export function startChange(user: SessionPayload, input: ChangeInput): Promise<ChangeView> {
  return locked(async () => {
    if (await runningLocked()) throw new MidError("python_busy")
    const { ready, packages } = await listInstalled(paths().venv)
    if (!ready) throw new MidError("python_env_missing")
    const { request, steps } = await buildSteps(input, packages)
    const row = await prisma.pythonChange.create({
      data: { action: input.action, request, steps: JSON.stringify(steps), status: "running", snapshot: freeze(packages), userId: user.userId, email: user.email },
    })
    await pruneOld()
    try {
      await runStep(row.id, 0, steps[0])
    } catch (e) {
      await finish(row, "failed", errorText(e))
      throw e
    }
    return toView(row)
  })
}

/** Asks the helper about the current step and moves the change on (next step, or finished). */
export function advanceChange(id: string): Promise<ChangeView> {
  return locked(() => advanceLocked(id))
}

/** The running change, advanced first; null when none runs (or it just finished). */
export function runningChange(): Promise<ChangeView | null> {
  return locked(runningLocked)
}

/** The running change as stored, with no helper call and no advancing: for pages that must load while the helper is down. */
export async function runningChangeStale(): Promise<ChangeView | null> {
  const row = await prisma.pythonChange.findFirst({ where: { status: "running" }, orderBy: NEWEST_FIRST })
  return row ? toView(row) : null
}

export async function lastFinishedChange(): Promise<ChangeView | null> {
  const row = await lastFinishedRow()
  return row ? toView(row) : null
}

/** What Restore Previous would do now; empty when there is nothing (usable) to restore. */
export async function restorePreview(): Promise<{ install: string[]; uninstall: string[] }> {
  const { packages } = await listInstalled(paths().venv)
  return planRestore(packages)
}
