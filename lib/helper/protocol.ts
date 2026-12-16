// Shared by the app client and the root helper. Must stay free of Next/Prisma/env imports and use relative imports only.
export type HelperRequest =
  | { op: "start" | "stop" | "restart"; name: string }
  | { op: "installUnit"; name: string; heapMb: number }
  | { op: "removeUnit" | "fixOwnership"; name: string }
  | { op: "pipRun"; runId: string; action: PipAction; requirements?: string; names?: string[] }
  | { op: "pipStatus" | "pipCleanup"; runId: string }

export type PipAction = "install" | "upgrade" | "uninstall"
export type PipState = "running" | "succeeded" | "failed" | "missing"
export type PipStatus = { state: PipState; exitCode: number | null; result: string }

export type HelperErrorCode = "invalid_name" | "invalid_request" | "quota_full" | "not_found" | "systemctl_failed" | "fix_ownership_failed" | "busy" | "pip_invalid" | "internal"

export type HelperResponse = { ok: true; pip?: PipStatus } | { ok: false; code: HelperErrorCode; message: string }

export const HELPER_OPS = ["start", "stop", "restart", "installUnit", "removeUnit", "fixOwnership", "pipRun", "pipStatus", "pipCleanup"] as const
export const MIN_HEAP_MB = 256
export const MAX_HEAP_MB = 2048
// Room for a pipRun carrying MAX_REQUIREMENTS_BYTES of requirements (JSON escaping can double it).
export const MAX_REQUEST_BYTES = 160 * 1024
export const HELPER_ERROR_CODES: readonly HelperErrorCode[] = ["invalid_name", "invalid_request", "quota_full", "not_found", "systemctl_failed", "fix_ownership_failed", "busy", "pip_invalid", "internal"]
export const RUN_ID_RE = /^[a-z0-9]{10,40}-\d{1,2}$/
export const PIP_INDEX_URL = "https://pypi.org/simple"
export const READ_DEADLINE_MS = 10_000
export const EXEC_TIMEOUT_MS = 120_000
export const CLIENT_TIMEOUT_MS = 150_000
