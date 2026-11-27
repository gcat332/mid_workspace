import fs from "node:fs"
import path from "node:path"
import { describe, expect, it, vi } from "vitest"

// Members must be refused (403) on every admin route, and every route method must be classified here so a new
// route cannot ship without someone deciding who may call it. Mirrors the "Access table" in
// docs/superpowers/specs/2026-11-27-midhub-member-access-design.md.
// Excluded: app/api/agent/ (server-to-server auth of its own) and app/api/auth/ (sign-in, sign-out, me).

const MEMBER = { userId: "m1", email: "m@x.com", role: "member" as const, ahAt: 0 }

vi.mock("@/lib/auth/helpers", async () => {
  const forbidden = () =>
    new Response(JSON.stringify({ code: "forbidden", message: "forbidden" }), { status: 403, headers: { "content-type": "application/json" } })
  const assertAdmin = (user: { role: string }) => {
    if (user.role !== "admin") throw forbidden()
  }
  return {
    requireUser: async () => MEMBER,
    requireAdmin: async () => {
      assertAdmin(MEMBER)
      return MEMBER
    },
    assertAdmin,
    userFromToken: async () => MEMBER,
    responseOrRethrow: (e: unknown) => {
      if (e instanceof Response) return e
      throw e
    },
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

  it("members get 403 on admin routes", async () => {
    const found = await collect()
    const adminKeys = Object.keys(ACCESS).filter((k) => ACCESS[k] === "admin")
    expect(adminKeys.length).toBeGreaterThan(0)
    const failures: string[] = []
    for (const key of adminKeys) {
      const method = key.split(" ")[1]
      const res = await found.get(key)!(
        new Request("http://x/", { method, body: method === "GET" || method === "HEAD" ? undefined : "{}" }),
        { params: Promise.resolve({ name: "m1", id: "x" }) },
      )
      const code = res.status === 403 ? ((await res.json()) as { code?: string }).code : undefined
      if (res.status !== 403 || code !== "forbidden") failures.push(`${key} -> ${res.status}`)
    }
    expect(failures).toEqual([])
  })
})
