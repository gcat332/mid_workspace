import { beforeEach, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { MidError } from "@/lib/mids/names"
import { verifyToken } from "@/lib/auth/jwt"

type Lookup = { ok: true; email: string; role: "admin" | "member" } | { ok: false; reason: "signed_out" | "not_admin" | "unreachable" }
const lookupAgentHubUser = vi.hoisted(() => vi.fn<(c: string | undefined) => Promise<Lookup>>(async () => ({ ok: false, reason: "signed_out" })))
const signInFromAgentHub = vi.hoisted(() => vi.fn(async (email: string, role: "admin" | "member") => {
  const now = Math.floor(Date.now() / 1000)
  return { userId: "u1", email, role, authAt: now, ahAt: now }
}))
vi.mock("@/lib/auth/agenthub", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/agenthub")>()),
  lookupAgentHubUser,
  signInFromAgentHub,
}))
const recordAudit = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("@/lib/audit", () => ({ recordAudit }))
const auditDenied = vi.hoisted(() => vi.fn(async () => {}))
vi.mock("@/lib/auth/denial-audit", () => ({ auditDenied }))

import { GET } from "./route"

const AH = "ah-cookie-value-123"
const req = (qs = "", cookie: string | null = `session=${AH}`) =>
  new NextRequest(`http://localhost:3100/midhub/api/auth/agenthub${qs}`, {
    headers: cookie ? { cookie, "x-forwarded-for": "10.0.0.7" } : { "x-forwarded-for": "10.0.0.7" },
    nextConfig: { basePath: "/midhub" },
  } as ConstructorParameters<typeof NextRequest>[1])

beforeEach(() => {
  lookupAgentHubUser.mockReset()
  signInFromAgentHub.mockClear()
  recordAudit.mockClear(); auditDenied.mockClear()
})

const sessionFrom = (res: Response) => /midhub_session=([^;]*)/.exec(res.headers.get("set-cookie") ?? "")?.[1]

it("admin: sets midhub_session (with ahAt), audits auth.login via agenthub, 303 to next", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  const res = await GET(req("?next=" + encodeURIComponent("/mids/abc?tab=logs")))
  expect(lookupAgentHubUser).toHaveBeenCalledWith(AH)
  expect(signInFromAgentHub).toHaveBeenCalledWith("boss@x.com", "admin")
  expect(res.status).toBe(303)
  expect(res.headers.get("location")).toBe("/midhub/mids/abc?tab=logs")
  const tok = sessionFrom(res)
  expect(tok).toBeTruthy()
  const p = await verifyToken(tok!)
  expect(p).toMatchObject({ userId: "u1", email: "boss@x.com", role: "admin" })
  expect(typeof p!.ahAt).toBe("number")
  expect(res.headers.get("set-cookie")).toContain("Path=/midhub")
  expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ email: "boss@x.com" }), "auth.login", undefined, { via: "agenthub", role: "admin" })
})

it("member: signs in with role member, audits it, 303 to the app", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "u@x.com", role: "member" })
  const res = await GET(req())
  expect(signInFromAgentHub).toHaveBeenCalledWith("u@x.com", "member")
  expect(res.status).toBe(303)
  expect(res.headers.get("location")).toBe("/midhub")
  expect(await verifyToken(sessionFrom(res)!)).toMatchObject({ email: "u@x.com", role: "member" })
  expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ email: "u@x.com" }), "auth.login", undefined, { via: "agenthub", role: "member" })
})

it("no next / next = '/' -> the app root /midhub", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  expect((await GET(req())).headers.get("location")).toBe("/midhub")
  expect((await GET(req("?next=%2F"))).headers.get("location")).toBe("/midhub")
})

it.each(["//evil.com", "/\\evil.com", "https://evil.com", "evil", "/a/../../x", "/a\r\nSet-Cookie:x", "/a\u0000b"])(
  "an unsafe next (%s) falls back to /midhub", async (n) => {
    lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
    const res = await GET(req("?next=" + encodeURIComponent(n)))
    expect(res.headers.get("location")).toBe("/midhub")
  })

it.each([
  ["%2e%2e (percent-encoded dot segment)", "/%2e%2e/login"],
  ["%2E%2E upper case", "/mids/%2E%2E/%2E%2E/login"],
  [".. plain", "/mids/../../login"],
  ["single dot segment", "/./login"],
  ["CRLF", "/mids\r\nSet-Cookie: x=1"],
  ["encoded CRLF", "/mids%0d%0aSet-Cookie:%20x=1"],
  ["NUL", "/a%00b"],
  ["bad percent escape", "/mids/%zz"],
])("next with %s falls back to /midhub", async (_l, n) => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  const res = await GET(req("?next=" + encodeURIComponent(n)))
  expect(res.status).toBe(303)
  expect(res.headers.get("location")).toBe("/midhub")
})

it("a non-Latin-1 next (Thai) is percent-encoded instead of crashing the route", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  const res = await GET(req("?next=" + encodeURIComponent("/mids/ก?q=ข ค")))
  expect(res.status).toBe(303)
  const loc = res.headers.get("location")!
  expect(loc).toMatch(/^[\x21-\x7e]+$/)
  const u = new URL(loc, "http://x")
  expect(u.pathname).toBe("/midhub/mids/%E0%B8%81")
  expect(u.searchParams.get("q")).toBe("ข ค")
  expect(sessionFrom(res)).toBeTruthy()
})

it("an existing percent-encoding in next is kept as is (not double-encoded)", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  const res = await GET(req("?next=" + encodeURIComponent("/mids/a%20b?x=%2F")))
  expect(res.headers.get("location")).toBe("/midhub/mids/a%20b?x=%2F")
})

it.each(["signed_out", "not_admin", "unreachable"] as const)("%s -> 303 to the access page with that reason, no session", async (reason) => {
  lookupAgentHubUser.mockResolvedValue({ ok: false, reason })
  const res = await GET(req("?next=%2Fmids"))
  expect(res.status).toBe(303)
  expect(res.headers.get("location")).toBe(`/midhub/login?reason=${reason}`)
  expect(sessionFrom(res) ?? "").toBe("") // nothing issued (a stale one is cleared)
  expect(signInFromAgentHub).not.toHaveBeenCalled()
  expect(auditDenied).toHaveBeenCalledWith(reason, expect.objectContaining({ ip: "10.0.0.7" }))
  expect(recordAudit).not.toHaveBeenCalled()
})

it("no AgentHub cookie: the lookup gets undefined (signed_out)", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: false, reason: "signed_out" })
  const res = await GET(req("", null))
  expect(lookupAgentHubUser).toHaveBeenCalledWith(undefined)
  expect(res.headers.get("location")).toBe("/midhub/login?reason=signed_out")
})

it("locked MidHub user -> access page reason=locked, no session", async () => {
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  signInFromAgentHub.mockRejectedValueOnce(new MidError("account_locked"))
  const res = await GET(req())
  expect(res.headers.get("location")).toBe("/midhub/login?reason=locked")
  expect(sessionFrom(res) ?? "").toBe("")
  expect(auditDenied).toHaveBeenCalledWith("locked", expect.objectContaining({ email: "boss@x.com" }))
})

it("never echoes the AgentHub cookie value", async () => {
  for (const r of [{ ok: true as const, email: "boss@x.com", role: "admin" as const }, { ok: false as const, reason: "unreachable" as const }]) {
    lookupAgentHubUser.mockResolvedValue(r)
    const res = await GET(req())
    const all = JSON.stringify([...res.headers.entries()]) + (await res.text())
    expect(all).not.toContain(AH)
  }
  expect(JSON.stringify(auditDenied.mock.calls) + JSON.stringify(recordAudit.mock.calls)).not.toContain(AH)
})

it("behind AgentHub's rewrite (Host 127.0.0.1:3100, no X-Forwarded-Proto) every Location is relative", async () => {
  const rewritten = new NextRequest("http://127.0.0.1:3100/midhub/api/auth/agenthub?next=" + encodeURIComponent("/mids?x=1"), {
    headers: { cookie: `session=${AH}`, host: "127.0.0.1:3100", "x-forwarded-host": "dev-agenthub.mfec.co.th", "x-forwarded-for": "10.20.30.40" },
    nextConfig: { basePath: "/midhub" },
  } as ConstructorParameters<typeof NextRequest>[1])
  const relative = (res: Response) => {
    const loc = res.headers.get("location") ?? ""
    expect(loc).toMatch(/^\/midhub(?:[/?]|$)/)
    expect(loc).not.toMatch(/^\/\/|:\/\//)
    return loc
  }
  lookupAgentHubUser.mockResolvedValue({ ok: true, email: "boss@x.com", role: "admin" })
  expect(relative(await GET(rewritten))).toBe("/midhub/mids?x=1")
  lookupAgentHubUser.mockResolvedValue({ ok: false, reason: "unreachable" })
  expect(relative(await GET(rewritten))).toBe("/midhub/login?reason=unreachable")
})
