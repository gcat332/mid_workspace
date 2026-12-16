import { NextResponse } from "next/server"
import { requireUser } from "@/lib/auth/helpers"
import { handleRouteError } from "@/lib/http/route"
import { advanceChange } from "@/lib/python/changes"

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireUser()
    return NextResponse.json(await advanceChange((await ctx.params).id))
  } catch (e) {
    return handleRouteError(e)
  }
}
