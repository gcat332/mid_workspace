import { NextResponse } from "next/server"
import { requireAdmin } from "@/lib/auth/helpers"
import { handleRouteError } from "@/lib/http/route"
import { restorePreview } from "@/lib/python/changes"

export async function GET() {
  try {
    await requireAdmin()
    return NextResponse.json(await restorePreview())
  } catch (e) {
    return handleRouteError(e)
  }
}
