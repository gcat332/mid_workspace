import { NextResponse } from "next/server"
import { requireUser } from "@/lib/auth/helpers"
import { env } from "@/lib/env"
import { handleRouteError } from "@/lib/http/route"
import { lastFinishedChange, runningChange, runningChangeStale, type ChangeView } from "@/lib/python/changes"
import { listInstalled } from "@/lib/python/packages"
import { pythonPaths } from "@/lib/python/paths"

/** The advanced running change; when the helper is down, the stored row, so the page still loads. */
async function currentRunning(): Promise<ChangeView | null> {
  try {
    return await runningChange()
  } catch (e) {
    console.warn("[python] runningChange failed, using stored row:", e)
    return runningChangeStale()
  }
}

export async function GET() {
  try {
    await requireUser()
    const venv = pythonPaths(env.midhubRoot).venv
    const [installed, running, last] = await Promise.all([listInstalled(venv), currentRunning(), lastFinishedChange()])
    return NextResponse.json({
      ready: installed.ready,
      python: installed.python,
      venv,
      packages: installed.packages,
      running,
      last,
      canRestore: last !== null && running === null,
    })
  } catch (e) {
    return handleRouteError(e)
  }
}
