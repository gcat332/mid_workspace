import { NextResponse } from "next/server"
import { requireAdmin } from "@/lib/auth/helpers"
import { handleRouteError, readJsonObject } from "@/lib/http/route"
import { MidError } from "@/lib/mids/names"
import { importMid } from "@/lib/mids/registry"

export async function POST(req: Request) {
  try {
    const user = await requireAdmin()
    const body = await readJsonObject(req)
    if (!body || typeof body.name !== "string") throw new MidError("invalid_name")
    return NextResponse.json(await importMid(body.name, user), { status: 201 })
  } catch (e) {
    return handleRouteError(e)
  }
}
