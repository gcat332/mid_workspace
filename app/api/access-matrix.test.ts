import fs from "node:fs"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"
import { FORBIDDEN_MESSAGE } from "@/lib/auth/helpers"

// Members must be refused (403) on every admin route and let through on every member route, and every route method must be classified here so a new
// route cannot ship without someone deciding who may call it. Mirrors the "Access table" in
// docs/superpowers/specs/2026-11-27-midhub-member-access-design.md.
// Excluded: app/api/agent/ (server-to-server auth of its own) and app/api/auth/ (sign-in, sign-out, me).

const MEMBER = { userId: "m1", email: "m@x.com", role: "member" as const, ahAt: 0 }

// The real assertAdmin / requireAdmin logic (and FORBIDDEN_MESSAGE); only the session lookup is faked.
vi.mock("@/lib/auth/helpers", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/helpers")>("@/lib/auth/helpers")
  return {
    ...actual,
    requireUser: async () => MEMBER,
    requireAdmin: async () => {
      actual.assertAdmin(MEMBER)
      return MEMBER
    },
    userFromToken: async () => MEMBER,
    getSessionUser: async () => MEMBER,
  }
})
vi.mock("@/lib/db/client", () => ({
  get prisma(): never {
    throw new Error("db reached before the admin guard")
  },
}))
vi.mock("@/lib/helper/client", () => ({
  callHelper: () => {
    throw new Error("helper reached before the admin guard")
  },
}))

type Access = "member" | "admin"
const ACCESS: Record<string, Access> = {
  "admin/audit GET": "admin",
  "admin/ip-allowlist GET": "admin",
  "admin/ip-allowlist POST": "admin",
  "admin/ip-allowlist DELETE": "admin",
  "admin/users GET": "admin",
  "admin/users/[id] PATCH": "admin",
  "admin/users/[id] POST": "admin",
  "host GET": "member",
  "instances GET": "admin",
  "instances POST": "admin",
  "instances/test POST": "admin",
  "instances/[id] PATCH": "admin",
  "instances/[id] POST": "admin",
  "instances/[id] DELETE": "admin",
  "jobs/[id] GET": "member",
  "jobs/[id]/events GET": "member",
  "jobs/[id]/cancel POST": "admin",
  "jobs/[id]/retry POST": "admin",
  "mids GET": "member",
  "mids POST": "admin",
  "mids/import POST": "admin",
  "mids/name-check GET": "admin",
  "mids/[name] GET": "member",
  "mids/[name] PATCH": "admin",
  "mids/[name] POST": "admin",
  "mids/[name] DELETE": "admin",
  // fixOwnership inside this route is admin-only; covered in actions/route.test.ts
  "mids/[name]/actions POST": "member",
  "mids/[name]/logs GET": "member",
  "mids/[name]/files GET": "member",
  "mids/[name]/files PUT": "member",
  "mids/[name]/files POST": "member",
  "mids/[name]/files DELETE": "member",
  "mids/[name]/files/download GET": "member",
  "mids/[name]/files/zip GET": "member",
  "mids/[name]/files/zip HEAD": "member",
  "mids/[name]/config GET": "member",
  "mids/[name]/config PUT": "admin",
  "mids/[name]/config/backups GET": "admin",
  "mids/[name]/config/backups/[id] GET": "admin",
  "mids/[name]/config/backups/[id] POST": "admin",
  "packages GET": "admin",
  "python GET": "member",
  "python/changes POST": "admin",
  "python/changes/[id] GET": "member",
  "python/restore-preview GET": "admin",
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const
const API_DIR = __dirname
const SKIP = ["agent", "auth"]

function routeDirs(dir: string, rel = ""): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (rel === "" && SKIP.includes(e.name)) continue
      out.push(...routeDirs(path.join(dir, e.name), rel ? `${rel}/${e.name}` : e.name))
    } else if (e.name === "route.ts") out.push(rel)
  }
  return out
}

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>

async function collect(): Promise<Map<string, Handler>> {
  const found = new Map<string, Handler>()
  for (const rel of routeDirs(API_DIR)) {
    const mod = (await import(/* @vite-ignore */ path.join(API_DIR, rel, "route.ts"))) as Record<string, unknown>
    for (const m of METHODS) if (typeof mod[m] === "function") found.set(`${rel} ${m}`, mod[m] as Handler)
  }
  return found
}

describe("API access matrix", () => {
  it("every route method is classified", async () => {
    const found = [...(await collect()).keys()].sort()
    const known = Object.keys(ACCESS).sort()
    expect({
      unclassified: found.filter((k) => !known.includes(k)),
      stale: known.filter((k) => !found.includes(k)),
    }).toEqual({ unclassified: [], stale: [] })
  })

  const call = async (handler: Handler, method: string): Promise<Response> =>
    handler(
      new Request("http://x/", { method, body: method === "GET" || method === "HEAD" ? undefined : "{}" }),
      { params: Promise.resolve({ name: "m1", id: "x" }) },
    )

  it("members get 403 on admin routes, with the guard's own message", async () => {
    const found = await collect()
    const adminKeys = Object.keys(ACCESS).filter((k) => ACCESS[k] === "admin")
    expect(adminKeys.length).toBeGreaterThan(0)
    const failures: string[] = []
    for (const key of adminKeys) {
      const res = await call(found.get(key)!, key.split(" ")[1])
      const body = res.status === 403 ? ((await res.json()) as { code?: string; message?: string }) : {}
      if (res.status !== 403 || body.code !== "forbidden" || body.message !== FORBIDDEN_MESSAGE) failures.push(`${key} -> ${res.status}`)
    }
    expect(failures).toEqual([])
  })

  // The db / helper mocks throw, so a member route answers 500 (or a 4xx from input checks) once past its guard:
  // anything but 403 proves the guard let the member through.
  it("members are not refused on member routes", async () => {
    const found = await collect()
    const memberKeys = Object.keys(ACCESS).filter((k) => ACCESS[k] === "member")
    expect(memberKeys.length).toBeGreaterThan(0)
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
    const failures: string[] = []
    try {
      for (const key of memberKeys) {
        let status: number | string
        try {
          status = (await call(found.get(key)!, key.split(" ")[1])).status
        } catch (e) {
          status = e instanceof Response ? e.status : "threw"
        }
        if (status === 403) failures.push(`${key} -> 403`)
      }
    } finally {
      quiet.mockRestore()
    }
    expect(failures).toEqual([])
  })
})
