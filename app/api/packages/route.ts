import { NextResponse } from "next/server"
import { requireAdmin } from "@/lib/auth/helpers"
import { handleRouteError } from "@/lib/http/route"
import { listPackages } from "@/lib/mids/packages"

export async function GET() {
  try {
    await requireAdmin()
    return NextResponse.json(await listPackages())
  } catch (e) {
    return handleRouteError(e)
  }
}
