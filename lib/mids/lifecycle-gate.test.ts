import { afterEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ row: { state: "installed" } as { state: string } | null, job: null as { stage: string } | null }))
vi.mock("@/lib/db/client", () => ({
  prisma: {
    midServer: { findUnique: vi.fn(async () => db.row) },
    job: { findFirst: vi.fn(async () => db.job) },
  },
}))

import { assertNotSelfUpgrading, assertSettled, gateDeps, lifecycleBusy, SELF_UPGRADE_REASON } from "./lifecycle-gate"

const real = gateDeps.readSelfUpgrade
afterEach(() => {
  gateDeps.readSelfUpgrade = real
  db.row = { state: "installed" }
  db.job = null
})

describe("ServiceNow self-upgrade gate", () => {
  it("lifecycleBusy gives the upgrade reason; an active MidHub job still comes first", () => {
    expect(lifecycleBusy({ state: "installed", activeJob: null, selfUpgrading: true })).toBe(SELF_UPGRADE_REASON)
    expect(lifecycleBusy({ state: "installed", activeJob: "extract", selfUpgrading: true })).not.toBe(SELF_UPGRADE_REASON)
    expect(lifecycleBusy({ state: "installed", activeJob: null, selfUpgrading: false })).toBeNull()
  })

  it("assertSettled refuses (409 job_active) while upgrading and passes otherwise", async () => {
    gateDeps.readSelfUpgrade = async () => true
    await expect(assertSettled("m1")).rejects.toMatchObject({ code: "job_active", status: 409, message: SELF_UPGRADE_REASON })
    gateDeps.readSelfUpgrade = async () => false
    await expect(assertSettled("m1")).resolves.toBeUndefined()
  })

  it("a failed upgrade check does not block (the MID is treated as not upgrading)", async () => {
    gateDeps.readSelfUpgrade = async () => { throw new Error("EACCES") }
    await expect(assertSettled("m1")).resolves.toBeUndefined()
    await expect(assertNotSelfUpgrading("m1")).resolves.toBeUndefined()
  })

  it("assertNotSelfUpgrading refuses only while upgrading", async () => {
    gateDeps.readSelfUpgrade = async () => true
    await expect(assertNotSelfUpgrading("m1")).rejects.toMatchObject({ code: "job_active", status: 409 })
    gateDeps.readSelfUpgrade = async () => false
    await expect(assertNotSelfUpgrading("m1")).resolves.toBeUndefined()
  })
})
