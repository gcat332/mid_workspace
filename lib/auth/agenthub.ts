// Sign-in through BSM AgentHub (spec 2026-11-19): AgentHub admins and users may use MidHub (admin -> MidHub admin, user -> MidHub member). MidHub never verifies
// AgentHub's JWT or holds its secret; it asks AgentHub over loopback who the browser's `session` cookie belongs to.
// The cookie value is a credential: it is sent only to env.agenthubUrl and never logged, audited or returned.
import { prisma } from "@/lib/db/client"
import { env } from "@/lib/env"
import { isLocked } from "@/lib/auth/lockout"
import { listenerOwnerProblem } from "@/lib/auth/listener-owner"
import { MidError } from "@/lib/mids/names"
import type { SessionPayload } from "@/lib/auth/jwt"

/** AgentHub's session cookie (httpOnly, Path=/), sent by the browser with /midhub requests on the same site. */
export const AGENTHUB_SESSION_COOKIE = "session"
/** A MidHub session is re-checked with AgentHub once its ahAt is older than this. */
export const REVERIFY_SECONDS = 300
const TIMEOUT_MS = 5000

export type AgentHubDenial = "signed_out" | "not_admin" | "unreachable"
/** MidHub role derived from the AgentHub role: AgentHub "admin" -> "admin", AgentHub "user" -> "member". */
export type MidHubRole = "admin" | "member"
export type AgentHubLookup = { ok: true; email: string; role: MidHubRole } | { ok: false; reason: AgentHubDenial }

/** AgentHub role -> MidHub role (exact, case-sensitive); null for any other value (no MidHub access). */
export function midHubRoleOf(agentHubRole: unknown): MidHubRole | null {
  return agentHubRole === "admin" ? "admin" : agentHubRole === "user" ? "member" : null
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+$/
/** Shared by the browser path and the Agent API: shape check plus the 254-char limit (never truncate). */
export const isValidEmail = (v: string): boolean => v.length <= 254 && EMAIL_RE.test(v)
// RFC 6265 cookie-octets (no CTLs, whitespace, DQUOTE, comma, semicolon, backslash): anything else could not have
// come from AgentHub and must not be pasted into a header.
const COOKIE_VALUE_RE = /^[\x21\x23-\x2b\x2d-\x3a\x3c-\x5b\x5d-\x7e]{1,4096}$/

const deny = (reason: AgentHubDenial): AgentHubLookup => ({ ok: false, reason })

/**
 * Asks AgentHub (GET <AGENTHUB_URL>/api/auth/me, only `Cookie: session=<value>`, redirects not followed, 5 s
 * timeout) who the cookie belongs to. 200 with an email and role admin -> ok (admin); role user -> ok (member);
 * 200 any other role -> not_admin; 401/403 or no cookie -> signed_out; anything else (5xx, redirect, bad body, network, timeout) -> unreachable.
 * First, unless AGENTHUB_SERVICE_USER=none, the TCP listener on AgentHub's port must belong to that account
 * (lib/auth/listener-owner.ts); otherwise -> unreachable and the cookie is not sent anywhere.
 */
export async function lookupAgentHubUser(sessionCookie: string | undefined): Promise<AgentHubLookup> {
  if (!sessionCookie || !COOKIE_VALUE_RE.test(sessionCookie)) return deny("signed_out")
  // Outside the try: a configuration error (bad AGENTHUB_URL) must surface as a 500 with its own message, not be
  // reported to the user as "AgentHub unreachable".
  const url = `${env.agenthubUrl}/api/auth/me`
  const serviceUser = env.agenthubServiceUser
  if (serviceUser !== null) {
    // Throws only for a configuration error (unknown user): a 500 with its message, like a bad AGENTHUB_URL.
    const problem = await listenerOwnerProblem(env.agenthubUrl, serviceUser)
    if (problem) {
      console.warn(`[agenthub] not asking AgentHub (treated as unreachable): ${problem}`)
      return deny("unreachable")
    }
  }
  let res: Response
  try {
    res = await fetch(url, {
      method: "GET",
      headers: { cookie: `${AGENTHUB_SESSION_COOKIE}=${sessionCookie}` },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (err) {
    return unreachable(networkCause(err))
  }
  if (res.status === 401 || res.status === 403) return deny("signed_out")
  if (res.status !== 200) return unreachable(`status ${res.status}`)
  let body: unknown
  try {
    body = await res.json()
  } catch {
    return unreachable("status 200 but the body is not JSON")
  }
  const { email, role } = (typeof body === "object" && body !== null ? body : {}) as { email?: unknown; role?: unknown }
  if (typeof role !== "string") return unreachable("status 200 but no role")
  const midHubRole = midHubRoleOf(role)
  if (!midHubRole) return deny("not_admin")
  if (typeof email !== "string" || !isValidEmail(email)) return unreachable("status 200 but no valid email")
  return { ok: true, email: email.toLowerCase(), role: midHubRole }
}

// Diagnostics for ops: the cause only (status, timeout, connection error code). Never the cookie or any header.
function unreachable(cause: string): AgentHubLookup {
  console.warn(`[agenthub] GET /api/auth/me failed (AgentHub unreachable): ${cause}`)
  return deny("unreachable")
}

function networkCause(err: unknown): string {
  const e = err as { name?: unknown; cause?: { code?: unknown } }
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return `timeout after ${TIMEOUT_MS} ms`
  const code = typeof e?.cause?.code === "string" ? e.cause.code : null
  return code ? `connection error ${code}` : `connection error ${typeof e?.name === "string" ? e.name : "unknown"}`
}

/**
 * Turns a confirmed AgentHub admin or user into a MidHub session: upserts the user with `role` (AgentHub is the source
 * of truth, so a changed role overwrites the stored one; records last sign-in) and returns the payload to sign.
 * `recordLogin: false` (Agent API) leaves lastLoginAt alone and skips the write for an existing user whose stored role
 * already equals `role`; `onCreated` runs once when this call created the row. A MidHub lock still wins over AgentHub: throws MidError("account_locked").
 */
export async function signInFromAgentHub(email: string, role: MidHubRole, opts: { recordLogin?: boolean; onCreated?: (u: { userId: string; email: string }) => Promise<void> } = {}): Promise<SessionPayload> {
  const recordLogin = opts.recordLogin ?? true
  const addr = email.toLowerCase()
  const existing = await prisma.user.findUnique({ where: { email: addr }, select: { id: true, email: true, role: true, lockedAt: true } })
  if (existing && isLocked(existing.lockedAt)) throw new MidError("account_locked")
  if (existing && existing.role === role && !recordLogin) {
    const at = Math.floor(Date.now() / 1000)
    return { userId: existing.id, email: existing.email, role, authAt: at, ahAt: at }
  }
  const now = new Date()
  // Agent API calls (recordLogin: false) are not sign-ins: they must not touch lastLoginAt.
  const update = recordLogin ? { role, lastLoginAt: now } : { role }
  let user: { id: string; email: string }
  let created = !existing
  try {
    user = await prisma.user.upsert({
      where: { email: addr },
      update,
      // passwordHash is NOT NULL in the schema; "" never matches anything and there is no password login anyway.
      create: { email: addr, role, passwordHash: "", ...(recordLogin ? { lastLoginAt: now } : {}) },
      select: { id: true, email: true },
    })
  } catch (e) {
    // Two first-ever sign-ins racing: the other request created the row between our lookup and insert.
    if ((e as { code?: string }).code !== "P2002") throw e
    created = false
    user = await prisma.user.update({ where: { email: addr }, data: update, select: { id: true, email: true } })
  }
  if (created) await opts.onCreated?.({ userId: user.id, email: user.email })
  const at = Math.floor(now.getTime() / 1000)
  return { userId: user.id, email: user.email, role, authAt: at, ahAt: at }
}

/**
 * Brings the stored role in line with AgentHub's on every re-check. Compared against the DB row, not the session's
 * role: the DB can run ahead of this session (Agent API calls, a sign-in on another device), and route guards trust
 * the DB. The write is conditional (updateMany): no write when the role already matches, no throw when the row is
 * gone, and of concurrent re-checks only one sees a change. Returns the role it replaced, or null if nothing changed.
 */
export async function syncRole(userId: string, role: MidHubRole): Promise<string | null> {
  const before = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  const { count } = await prisma.user.updateMany({ where: { id: userId, role: { not: role } }, data: { role } })
  return count > 0 && before ? before.role : null
}
