import { describe, expect, it } from "vitest"
import { jobStep } from "./job-step"

describe("jobStep", () => {
  it("1-based place of the stage in its kind's list", () => {
    expect(jobStep("precheck", ["precheck", "fetchPackage", "extract"])).toEqual({ step: 1, steps: 3 })
    expect(jobStep("extract", ["precheck", "fetchPackage", "extract"])).toEqual({ step: 3, steps: 3 })
  })
  it("null for an unregistered kind or an unknown stage", () => {
    expect(jobStep("extract", [])).toBeNull()
    expect(jobStep("gone", ["precheck"])).toBeNull()
  })
})
