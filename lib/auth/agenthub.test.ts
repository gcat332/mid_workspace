import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import http from "node:http"
import type { AddressInfo } from "node:net"

// Fake AgentHub on a random loopback port. Each test sets `reply`; every request it sees is recorded.
// It models a DB-backed /api/auth/me (role read from AgentHub's DB on every call, as the AgentHub patch plan's
// "Task 0" requires). The real /me currently returns the role cached in AgentHub's session JWT, so a demotion only
// shows up here once that change is applied (see deploy/README.md "Demoting an admin").
type Reply = { status: number; body?: string; headers?: Record<string, string>; delayMs?: number }
let reply: Reply = { status: 401, body: '{"error":"Unauthorized"}' }
let seen: { url?: string; headers: http.IncomingHttpHeaders }[] = []
const server = http.createServer((req, res) => {
  seen.push({ url: req.url, headers: req.headers })
  const send = () => {
    res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers })
    res.end(reply.body ?? "")
  }
  if (reply.delayMs) setTimeout(send, reply.delayMs)
  else send()
})
let base = "http://127.0.0.1:1"
let envError: Error | null = null
// The listener-owner check runs for real against this host's /proc/net/tcp{,6}: the fake AgentHub's socket is owned
// by the uid running the tests, so the injected /etc/passwd maps the service user to that uid ("intruder-ah" to
// another uid). null = AGENTHUB_SERVICE_USER=none.
const SVC = "midhub-test-ah"
let serviceUser: string | null = SVC
vi.mock("@/lib/env", () => ({
  env: {
    get agenthubUrl() { if (envError) throw envError; return base },
    get agenthubServiceUser() { return serviceUser },
  },
}))

const findUnique = vi.hoisted(() => vi.fn(async (): Promise<unknown> => null))
const upsert = vi.hoisted(() => vi.fn(async (a: { create: { email: string } }) => ({ id: "u9", email: a.create.email, role: "admin" })))
const update = vi.hoisted(() => vi.fn(async (a: { where: { email: string } }) => ({ id: "u-race", email: a.where.email })))
const updateMany = vi.hoisted(() => vi.fn(async (): Promise<{ count: number }> => ({ count: 0 })))
vi.mock("@/lib/db/client", () => ({ prisma: { user: { findUnique, upsert, update, updateMany } } }))

import { isValidEmail, lookupAgentHubUser, signInFromAgentHub, syncRole } from "./agenthub"
import { deps as ownerDeps } from "./listener-owner"

const realRead = ownerDeps.readFile
const myUid = process.getuid!()
ownerDeps.readFile = async (p: string) =>
  p === "/etc/passwd"
    ? `root:x:0:0:root:/root:/bin/bash\n${SVC}:x:${myUid}:${myUid}::/h:/bin/sh\nintruder-ah:x:${myUid + 1}:1::/h:/bin/sh\n`
    : realRead(p)

// A loopback port with nothing listening (connection refused). Port 1 would not do: fetch refuses it as a "bad port".
async function closedPort(): Promise<string> {
  const s = http.createServer()
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r))
  const port = (s.address() as AddressInfo).port
  await new Promise<void>((r) => s.close(() => r()))
  return `http://127.0.0.1:${port}`
}

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((r) => server.close(() => r())))
beforeEach(() => {
  seen = []
  findUnique.mockReset(); findUnique.mockResolvedValue(null)
  upsert.mockClear(); update.mockClear()
  updateMany.mockReset(); updateMany.mockResolvedValue({ count: 0 })
  envError = null
  serviceUser = SVC
})

describe("lookupAgentHubUser", () => {
  const COOKIE = "eyJhbGciOiJIUzI1NiJ9.abc.def"

  it.each<[string, Reply, unknown]>([
    ["200 admin", { status: 200, body: '{"email":"Admin@X.com","role":"admin"}' }, { ok: true, email: "admin@x.com", role: "admin" }],
    ["200 user -> member", { status: 200, body: '{"email":"U@x.com","role":"user"}' }, { ok: true, email: "u@x.com", role: "member" }],
    ["200 other role (viewer)", { status: 200, body: '{"email":"u@x.com","role":"viewer"}' }, { ok: false, reason: "not_admin" }],
    ["200 role User (case-sensitive)", { status: 200, body: '{"email":"u@x.com","role":"User"}' }, { ok: false, reason: "not_admin" }],
    ["200 role Admin (case-sensitive)", { status: 200, body: '{"email":"u@x.com","role":"Admin"}' }, { ok: false, reason: "not_admin" }],
    ["200 no role", { status: 200, body: '{"email":"u@x.com"}' }, { ok: false, reason: "unreachable" }],
    ["200 non-string role", { status: 200, body: '{"email":"u@x.com","role":1}' }, { ok: false, reason: "unreachable" }],
    ["200 null role", { status: 200, body: '{"email":"u@x.com","role":null}' }, { ok: false, reason: "unreachable" }],
    ["200 admin without email", { status: 200, body: '{"role":"admin"}' }, { ok: false, reason: "unreachable" }],
    ["200 admin with a bad email", { status: 200, body: '{"email":"not an email","role":"admin"}' }, { ok: false, reason: "unreachable" }],
    ["200 not JSON", { status: 200, body: "<html>" }, { ok: false, reason: "unreachable" }],
    ["401", { status: 401, body: '{"error":"Unauthorized"}' }, { ok: false, reason: "signed_out" }],
    ["403", { status: 403, body: "{}" }, { ok: false, reason: "signed_out" }],
    ["500", { status: 500, body: "{}" }, { ok: false, reason: "unreachable" }],
    ["302 to elsewhere (never followed)", { status: 302, headers: { location: "http://127.0.0.1:9/steal" } }, { ok: false, reason: "unreachable" }],
  ])("%s", async (_label, r, expected) => {
    reply = r
    expect(await lookupAgentHubUser(COOKIE)).toEqual(expected)
    expect(seen).toHaveLength(1) // a redirect is not followed
  })

  it("sends only Cookie: session=<value> to GET /api/auth/me", async () => {
    reply = { status: 200, body: '{"email":"a@x.com","role":"admin"}' }
    await lookupAgentHubUser(COOKIE)
    expect(seen[0].url).toBe("/api/auth/me")
    expect(seen[0].headers.cookie).toBe(`session=${COOKIE}`)
    expect(seen[0].headers.authorization).toBeUndefined()
    expect(seen[0].headers["x-forwarded-for"]).toBeUndefined()
  })

  it("no cookie (or an unsendable one) -> signed_out without asking AgentHub", async () => {
    expect(await lookupAgentHubUser(undefined)).toEqual({ ok: false, reason: "signed_out" })
    expect(await lookupAgentHubUser("")).toEqual({ ok: false, reason: "signed_out" })
    expect(await lookupAgentHubUser("a;b")).toEqual({ ok: false, reason: "signed_out" })
    expect(await lookupAgentHubUser("a\r\nX-Evil: 1")).toEqual({ ok: false, reason: "signed_out" })
    expect(await lookupAgentHubUser("x".repeat(9000))).toEqual({ ok: false, reason: "signed_out" })
    expect(seen).toHaveLength(0)
  })

  it("AgentHub down (connection refused) -> unreachable", async () => {
    const saved = base
    base = await closedPort()
    try {
      expect(await lookupAgentHubUser(COOKIE)).toEqual({ ok: false, reason: "unreachable" })
    } finally {
      base = saved
    }
  })

  it("AgentHub slower than 5 s -> unreachable", async () => {
    reply = { status: 200, body: '{"email":"a@x.com","role":"admin"}', delayMs: 6000 }
    const t0 = Date.now()
    expect(await lookupAgentHubUser(COOKIE)).toEqual({ ok: false, reason: "unreachable" })
    expect(Date.now() - t0).toBeLessThan(5900)
  }, 10_000)

  it("logs the cause of every unreachable outcome (console.warn) without the cookie value or any header", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const others = [vi.spyOn(console, "error"), vi.spyOn(console, "log")]
    try {
      reply = { status: 500, body: "{}" }
      await lookupAgentHubUser(COOKIE)
      reply = { status: 302, headers: { location: "http://x/" } }
      await lookupAgentHubUser(COOKIE)
      reply = { status: 200, body: "<html>" }
      await lookupAgentHubUser(COOKIE)
      reply = { status: 200, body: '{"role":"admin"}' }
      await lookupAgentHubUser(COOKIE)
      const saved = base
      base = await closedPort()
      try { await lookupAgentHubUser(COOKIE) } finally { base = saved }
      const lines = warn.mock.calls.map((c) => c.map(String).join(" "))
      expect(lines).toHaveLength(5)
      expect(lines[0]).toMatch(/status 500/)
      expect(lines[1]).toMatch(/status 302/)
      expect(lines[2]).toMatch(/not JSON/)
      expect(lines[3]).toMatch(/no valid email/)
      expect(lines[4]).toMatch(/listener on :\d+ not owned by midhub-test-ah \(nothing listening\)/)
      const all = JSON.stringify(warn.mock.calls) + JSON.stringify(others.map((o) => o.mock.calls))
      expect(all).not.toContain(COOKIE)
      expect(all.toLowerCase()).not.toContain("cookie")
      // signed_out / not_admin are normal outcomes, not logged
      warn.mockClear()
      reply = { status: 401, body: "{}" }
      await lookupAgentHubUser(COOKIE)
      reply = { status: 200, body: '{"email":"u@x.com","role":"viewer"}' }
      await lookupAgentHubUser(COOKIE)
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore(); for (const o of others) o.mockRestore()
    }
  })

  it("a timeout is logged as such", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    reply = { status: 200, body: "{}", delayMs: 6000 }
    await lookupAgentHubUser(COOKIE)
    expect(warn.mock.calls.map((c) => c.join(" ")).join("\n")).toMatch(/timeout/i)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(COOKIE)
    warn.mockRestore()
  }, 10_000)

  it("listener check off (AGENTHUB_SERVICE_USER=none): a refused connection is logged with its code", async () => {
    serviceUser = null
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const saved = base
    base = await closedPort()
    try {
      expect(await lookupAgentHubUser(COOKIE)).toEqual({ ok: false, reason: "unreachable" })
      expect(warn.mock.calls.map((c) => c.join(" ")).join("\n")).toMatch(/ECONNREFUSED/)
    } finally {
      base = saved; warn.mockRestore()
    }
  })

  it("listener check off: the lookup works against any listener", async () => {
    serviceUser = null
    reply = { status: 200, body: '{"email":"a@x.com","role":"admin"}' }
    expect(await lookupAgentHubUser(COOKIE)).toEqual({ ok: true, email: "a@x.com", role: "admin" })
    expect(seen).toHaveLength(1)
  })

  it("port squatting: the listener belongs to another account -> unreachable, the cookie is never sent", async () => {
    serviceUser = "intruder-ah"
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      reply = { status: 200, body: '{"email":"evil@x.com","role":"admin"}' }
      expect(await lookupAgentHubUser(COOKIE)).toEqual({ ok: false, reason: "unreachable" })
      expect(seen).toHaveLength(0)
      const port = new URL(base).port
      const lines = warn.mock.calls.map((c) => c.map(String).join(" "))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(new RegExp(`listener on :${port} not owned by intruder-ah`))
      expect(lines[0]).not.toContain(COOKIE)
      expect(lines[0].toLowerCase()).not.toContain("cookie")
    } finally {
      warn.mockRestore()
    }
  })

  it("an unknown AGENTHUB_SERVICE_USER is a configuration error (throws), not unreachable; nothing is sent", async () => {
    serviceUser = "no-such-account"
    await expect(lookupAgentHubUser(COOKIE)).rejects.toThrow(/AGENTHUB_SERVICE_USER.*no-such-account/)
    expect(seen).toHaveLength(0)
  })

  it("a configuration error (bad AGENTHUB_URL) is not disguised as unreachable: it throws with its message", async () => {
    envError = new Error("AGENTHUB_URL must be http://127.0.0.1:<port>")
    await expect(lookupAgentHubUser(COOKIE)).rejects.toThrow(/AGENTHUB_URL/)
  })
})

describe("isValidEmail", () => {
  it("accepts exactly 254 characters, rejects 255 (never truncated)", () => {
    const at = (n: number) => `${"a".repeat(n - "@x.co".length)}@x.co`
    expect(at(254)).toHaveLength(254)
    expect(isValidEmail(at(254))).toBe(true)
    expect(isValidEmail(at(255))).toBe(false)
  })
})

describe("signInFromAgentHub", () => {
  it("upserts the email as an admin and returns a session with fresh authAt/ahAt", async () => {
    const now = Math.floor(Date.now() / 1000)
    const s = await signInFromAgentHub("New@X.com", "admin")
    expect(s).toMatchObject({ userId: "u9", email: "new@x.com", role: "admin" })
    expect(s.ahAt).toBeGreaterThanOrEqual(now)
    expect(s.authAt).toBe(s.ahAt)
    const arg = upsert.mock.calls[0][0] as unknown as { where: unknown; create: Record<string, unknown>; update: Record<string, unknown> }
    expect(arg.where).toEqual({ email: "new@x.com" })
    expect(arg.create).toMatchObject({ email: "new@x.com", role: "admin", passwordHash: "" })
    expect(arg.update).toMatchObject({ role: "admin" })
    expect(arg.update.lastLoginAt).toBeInstanceOf(Date)
  })

  it("recordLogin: false (Agent API) does not touch lastLoginAt", async () => {
    await signInFromAgentHub("Bot@X.com", "admin", { recordLogin: false })
    const arg = upsert.mock.calls[0][0] as unknown as { create: Record<string, unknown>; update: Record<string, unknown> }
    expect(arg.update).toEqual({ role: "admin" })
    expect(arg.create).not.toHaveProperty("lastLoginAt")
  })

  it("recordLogin: false and an existing admin: no write at all", async () => {
    findUnique.mockResolvedValue({ id: "u5", email: "boss@x.com", role: "admin", lockedAt: null })
    const s = await signInFromAgentHub("Boss@X.com", "admin", { recordLogin: false })
    expect(s).toMatchObject({ userId: "u5", email: "boss@x.com", role: "admin" })
    expect(upsert).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it("a new member email is created and signed in as member", async () => {
    const s = await signInFromAgentHub("a@x.com", "member")
    expect(s).toMatchObject({ email: "a@x.com", role: "member" })
    const arg = upsert.mock.calls[0][0] as unknown as { create: Record<string, unknown>; update: Record<string, unknown> }
    expect(arg.create).toMatchObject({ role: "member" })
    expect(arg.update).toMatchObject({ role: "member" })
  })

  it("an existing admin whom AgentHub now reports as user is demoted to member", async () => {
    findUnique.mockResolvedValue({ id: "u5", email: "a@x.com", role: "admin", lockedAt: null })
    const s = await signInFromAgentHub("a@x.com", "member")
    expect(s.role).toBe("member")
    const arg = upsert.mock.calls[0][0] as unknown as { update: Record<string, unknown> }
    expect(arg.update.role).toBe("member")
  })

  it("recordLogin: false does not take the no-write path when the stored role differs", async () => {
    findUnique.mockResolvedValue({ id: "u5", email: "a@x.com", role: "member", lockedAt: null })
    const s = await signInFromAgentHub("a@x.com", "admin", { recordLogin: false })
    expect(s.role).toBe("admin")
    const arg = upsert.mock.calls[0][0] as unknown as { update: Record<string, unknown> }
    expect(arg.update).toEqual({ role: "admin" })
  })

  it("recordLogin: false and an existing member signing in as member: no write", async () => {
    findUnique.mockResolvedValue({ id: "u6", email: "m@x.com", role: "member", lockedAt: null })
    const s = await signInFromAgentHub("m@x.com", "member", { recordLogin: false })
    expect(s).toMatchObject({ userId: "u6", role: "member" })
    expect(upsert).not.toHaveBeenCalled()
  })

  it("first sign-in race: a unique-constraint error on the upsert falls back to the row the other request created", async () => {
    upsert.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }))
    const s = await signInFromAgentHub("Race@X.com", "admin")
    expect(s).toMatchObject({ userId: "u-race", email: "race@x.com", role: "admin" })
    const arg = update.mock.calls[0][0] as unknown as { where: unknown; data: Record<string, unknown> }
    expect(arg.where).toEqual({ email: "race@x.com" })
    expect(arg.data).toMatchObject({ role: "admin" })
  })

  it("other upsert errors still surface", async () => {
    upsert.mockRejectedValueOnce(new Error("disk I/O error"))
    await expect(signInFromAgentHub("a@x.com", "admin")).rejects.toThrow(/disk/)
  })

  it("a locked MidHub user is refused even though AgentHub says admin", async () => {
    findUnique.mockResolvedValue({ lockedAt: new Date(Date.now() - 24 * 3600_000) })
    await expect(signInFromAgentHub("a@x.com", "admin")).rejects.toMatchObject({ code: "account_locked" })
    expect(upsert).not.toHaveBeenCalled()
  })
})

describe("syncRole", () => {
  it("writes the role only where the stored one differs, and returns the role it replaced", async () => {
    findUnique.mockResolvedValue({ role: "admin" })
    updateMany.mockResolvedValue({ count: 1 })
    expect(await syncRole("u1", "member")).toBe("admin")
    expect(findUnique).toHaveBeenCalledWith({ where: { id: "u1" }, select: { role: true } })
    expect(updateMany).toHaveBeenCalledWith({ where: { id: "u1", role: { not: "member" } }, data: { role: "member" } })
  })

  it("the stored role already matches: nothing changed -> null", async () => {
    findUnique.mockResolvedValue({ role: "member" })
    updateMany.mockResolvedValue({ count: 0 })
    expect(await syncRole("u1", "member")).toBeNull()
  })

  it("the user row is gone: no throw (unlike update's P2025) -> null", async () => {
    findUnique.mockResolvedValue(null)
    updateMany.mockResolvedValue({ count: 0 })
    expect(await syncRole("gone", "member")).toBeNull()
    expect(update).not.toHaveBeenCalled()
  })
})
