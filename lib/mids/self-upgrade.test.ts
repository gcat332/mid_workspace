import { afterEach, beforeEach, describe, expect, it } from "vitest"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { readSelfUpgrade, SELF_UPGRADE_STALE_MS } from "./self-upgrade"

let root: string
const agent = () => path.join(root, "mids", "m1", "agent")
const age = (p: string, ms: number) => {
  const t = new Date(Date.now() - ms)
  fs.utimesSync(p, t, t)
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "midhub-selfup-")))
  process.env.MIDHUB_ROOT = root
  fs.mkdirSync(path.join(agent(), "work", "upgrade_temp"), { recursive: true })
  fs.mkdirSync(path.join(agent(), "package", "incoming"), { recursive: true })
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  delete process.env.MIDHUB_ROOT
})

describe("readSelfUpgrade", () => {
  it("is false when both upgrade folders are empty, missing, or the MID does not exist", async () => {
    expect(await readSelfUpgrade("m1")).toBe(false)
    fs.rmSync(path.join(agent(), "work", "upgrade_temp"), { recursive: true })
    fs.rmSync(path.join(agent(), "package"), { recursive: true })
    expect(await readSelfUpgrade("m1")).toBe(false)
    expect(await readSelfUpgrade("ghost")).toBe(false)
  })

  it("is true while a package downloads into incoming", async () => {
    fs.writeFileSync(path.join(agent(), "package", "incoming", "mid-core.zip"), "x")
    expect(await readSelfUpgrade("m1")).toBe(true)
  })

  it("is true while the runner unpacks into upgrade_temp/<id>", async () => {
    fs.mkdirSync(path.join(agent(), "work", "upgrade_temp", "6723198154907189509"))
    expect(await readSelfUpgrade("m1")).toBe(true)
  })

  it("ignores an upgrade_temp/<id> left behind by an earlier upgrade", async () => {
    const left = path.join(agent(), "work", "upgrade_temp", "16666754603558593553")
    fs.mkdirSync(left)
    age(left, SELF_UPGRADE_STALE_MS + 60_000)
    expect(await readSelfUpgrade("m1")).toBe(false)
  })
})
