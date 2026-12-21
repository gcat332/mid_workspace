/** JSON shape of GET /api/mids as the browser sees it (Date -> ISO string). */
import { isActiveJobStatus, isRemovalKind, runningJobLabel } from "./stages"

/** `step`/`steps`: the stage's 1-based place in its kind's stage list (GET /api/mids), absent when unknown. */
export type MidJobView = { id: string; kind: string; stage: string; status: string; createdAt?: string; step?: number; steps?: number }

export type MidView = {
  name: string
  instanceUrl: string | null
  midName: string | null
  heapMb: number
  version: string | null
  state: string
  agentAccess?: boolean
  /** ServiceNow is upgrading the MID by itself (GET /api/mids). */
  selfUpgrading?: boolean
  /** Latest job of this MID (GET /api/mids). */
  job?: MidJobView | null
  status: {
    state: "running" | "stopped" | "failed" | "starting" | "unknown"
    pid: number | null
    memoryBytes: number | null
    since: string | null
  }
}

export type HostView = {
  totalBytes: number
  availableBytes: number
  running: number
  quotaUsed: number
  maxRunning: number
  disk?: { freeBytes: number | null; totalBytes: number | null; usage: { mids: number; packages: number; archive: number } | null }
}

export type StatusTone = "running" | "stopped" | "busy" | "failed" | "unknown"
export type StatusView = { tone: StatusTone; label: string }

/** Status wording. The UI is English; the AgentHub API (/api/agent/mids) keeps its Thai `status` strings. */
const LABELS = {
  en: { working: "Working", installFailed: "Install Failed", uninstallFailed: "Uninstall Failed", failed: "Failed", running: "Running", stopped: "Stopped", starting: "Starting", upgrading: "Upgrading", unknown: "Unknown" },
  th: { working: "กำลังทำงาน", installFailed: "ติดตั้งไม่สำเร็จ", uninstallFailed: "ลบไม่สำเร็จ", failed: "ล่ม", running: "กำลังรัน", stopped: "หยุด", starting: "กำลังทำงาน", upgrading: "กำลังอัปเกรด", unknown: "ไม่ทราบสถานะ" },
} as const

type JobPick = Pick<MidView, "state" | "status" | "job" | "selfUpgrading">

export function jobIsActive(m: Pick<MidView, "job">): boolean {
  return !!m.job && isActiveJobStatus(m.job.status)
}

/** A failed job still matters while the MID is not in a healthy installed state (a stale failure must not hide it). */
export function failedJobShown(m: Pick<MidView, "state" | "job">): boolean {
  return m.job?.status === "failed" && (m.state === "installing" || m.state === "error" || m.state === "uninstalling")
}

/** An uninstall job that is still running or failed: the dashboard resumes its dialog (progress, retry, record link). */
export function resumableUninstall(m: Pick<MidView, "job" | "state">): boolean {
  // A failed uninstall only counts while the MID is still "uninstalling" (not re-imported or revived since).
  return m.job?.kind === "uninstall" && (isActiveJobStatus(m.job.status) || (m.job.status === "failed" && m.state === "uninstalling"))
}

export function statusView(m: JobPick, locale: "en" | "th" = "en"): StatusView {
  const L = LABELS[locale]
  const busy: StatusView = { tone: "busy", label: L.working }
  if (m.job && jobIsActive(m)) return { tone: "busy", label: runningJobLabel(m.job, locale) }
  if (m.job && failedJobShown(m)) return { tone: "failed", label: isRemovalKind(m.job.kind) ? L.uninstallFailed : L.installFailed }
  if (m.state === "installing" || m.state === "upgrading" || m.state === "uninstalling") return busy
  if (m.state === "error") return { tone: "failed", label: L.failed }
  // systemd still says running (the unit stays active), so this has to win over the service state.
  if (m.selfUpgrading) return { tone: "busy", label: L.upgrading }
  switch (m.status.state) {
    case "running": return { tone: "running", label: L.running }
    case "stopped": return { tone: "stopped", label: L.stopped }
    case "starting": return { tone: "busy", label: locale === "th" ? L.working : L.starting }
    case "failed": return { tone: "failed", label: L.failed }
    default: return { tone: "unknown", label: L.unknown }
  }
}

/**
 * What the MID list shows after the status word: uptime and memory while running, the step ("3/7") of an
 * active job with its fraction for the progress bar. Null parts are left out.
 */
export function listDetail(m: JobPick, sv: StatusView = statusView(m), now: number = Date.now()): { detail: string | null; progress: number | null } {
  if (m.job && jobIsActive(m)) {
    const { step, steps } = m.job
    if (!step || !steps) return { detail: null, progress: null }
    return { detail: `${step}/${steps}`, progress: Math.min(1, Math.max(0, step / steps)) }
  }
  if (sv.tone !== "running") return { detail: null, progress: null }
  const parts = [m.status.since ? formatUptime(m.status.since, now) : null, m.status.memoryBytes !== null ? formatBytes(m.status.memoryBytes) : null]
    .filter((p): p is string => p !== null && p !== "-")
  return { detail: parts.length ? parts.join(" · ") : null, progress: null }
}

/** `used` is the helper's quotaUsed (slots held), not just processes that are currently running. */
export function quotaView(used: number, max: number): { text: string; full: boolean } {
  return { text: `Running ${used}/${max}`, full: used >= max }
}

export function formatBytes(b: number | null): string {
  if (b === null) return "-"
  const gb = b / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(1)} GB`
  return `${Math.round(b / 1024 ** 2)} MB`
}

export function formatUptime(since: string | null, now: number = Date.now()): string {
  if (!since) return "-"
  const t = Date.parse(since)
  if (Number.isNaN(t)) return "-"
  const mins = Math.floor((now - t) / 60000)
  if (mins < 1) return "น้อยกว่า 1 นาที"
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  if (days > 0) return `${days} วัน ${hours} ชม.`
  if (hours > 0) return `${hours} ชม. ${mins % 60} นาที`
  return `${mins} นาที`
}

/** "18 พ.ย. 2569 12:00" style timestamp in Bangkok time (the host and users run on Asia/Bangkok). */
export function formatJobTime(iso: string | undefined): string {
  if (!iso) return "-"
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return "-"
  return new Date(t).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short" })
}
