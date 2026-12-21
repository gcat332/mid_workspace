import { NextResponse } from "next/server"
import { requireAdmin, requireUser } from "@/lib/auth/helpers"
import { recordAudit } from "@/lib/audit"
import { handleRouteError, readJsonObject } from "@/lib/http/route"
import { kindStageNames } from "@/lib/jobs/engine"
import { parseCreateBody, startInstall } from "@/lib/jobs/lifecycle"
import { jobStep } from "@/lib/mids/job-step"
import { MidError } from "@/lib/mids/names"
import { listMids } from "@/lib/mids/registry"

export async function GET() {
  try {
    await requireUser()
    const mids = await listMids()
    // The list shows an install's progress ("3/7"); the job's own stage list lives with its registered kind.
    return NextResponse.json(mids.map((m) => {
      const s = m.job ? jobStep(m.job.stage, kindStageNames(m.job.kind)) : null
      return s && m.job ? { ...m, job: { ...m.job, ...s } } : m
    }))
  } catch (e) {
    return handleRouteError(e)
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireAdmin()
    const body = await readJsonObject(req)
    if (!body) throw new MidError("invalid_request")
    const input = parseCreateBody(body)
    const { job, kind } = await startInstall(user, input)
    await recordAudit(user, "job.create", input.name, { kind, snName: input.snName, ...(input.cloneFrom ? { cloneFrom: input.cloneFrom } : {}) })
    return NextResponse.json({ jobId: job.id }, { status: 202 })
  } catch (e) {
    return handleRouteError(e)
  }
}
