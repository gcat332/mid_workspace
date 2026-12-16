import { NextResponse } from "next/server"
import { requireAdmin } from "@/lib/auth/helpers"
import { handleRouteError, jsonError, readJsonObject } from "@/lib/http/route"
import { parseChangeInput, startChange } from "@/lib/python/changes"

export async function POST(req: Request) {
  try {
    const user = await requireAdmin()
    const body = await readJsonObject(req)
    if (!body) return jsonError("bad_request", "ข้อมูลที่ส่งมาไม่ถูกต้อง (ต้องเป็น JSON object)", 400)
    return NextResponse.json(await startChange(user, parseChangeInput(body)), { status: 202 })
  } catch (e) {
    return handleRouteError(e)
  }
}
