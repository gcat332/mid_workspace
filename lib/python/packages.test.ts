import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { freeze, listInstalled, restorePlan } from "./packages"

let venv: string
beforeEach(async () => {
  venv = await mkdtemp(path.join(tmpdir(), "venv-"))
})
afterEach(async () => {
  await rm(venv, { recursive: true, force: true })
})

async function dist(dir: string, name: string, meta: string | null) {
  const d = path.join(venv, "lib/python3.12/site-packages", dir)
  await mkdir(d, { recursive: true })
  if (meta !== null) await writeFile(path.join(d, "METADATA"), meta)
}

describe("packages", () => {
  it("lists only the environment's own packages with the Python version", async () => {
    await mkdir(path.join(venv, "bin"), { recursive: true })
    await writeFile(path.join(venv, "bin/pip"), "")
    await writeFile(path.join(venv, "pyvenv.cfg"), "home = /usr/bin\nversion = 3.12.3\n")
    await dist("requests-2.32.3.dist-info", "", "Metadata-Version: 2.1\nName: requests\nVersion: 2.32.3\n\nName: bogus\nVersion: 9\n")
    await dist("PyYAML-6.0.2.dist-info", "", "Name: PyYAML\nVersion: 6.0.2\n")
    await dist("broken-1.0.dist-info", "", null)
    expect(await listInstalled(venv)).toEqual({ ready: true, python: "3.12.3", packages: [{ name: "PyYAML", version: "6.0.2" }, { name: "requests", version: "2.32.3" }] })
  })
  it("prefers version_info over version", async () => {
    await writeFile(path.join(venv, "pyvenv.cfg"), "version_info = 3.12.3.final.0\nversion = 3.1\n")
    expect((await listInstalled(venv)).python).toBe("3.12.3.final.0")
  })
  it("reports not ready when the environment is missing", async () => {
    expect(await listInstalled("/nonexistent/python")).toEqual({ ready: false, python: null, packages: [] })
  })
  it("freezes in normalized order", () => {
    expect(freeze([{ name: "requests", version: "2.32.3" }, { name: "PyYAML", version: "6.0.2" }])).toBe("PyYAML==6.0.2\nrequests==2.32.3\n")
  })
  it("plans a restore across spelling variants and never removes pip", () => {
    const snap = "pyyaml==6.0.1\ntyping_extensions==4.12.2\npip==24.0\n"
    const cur = [{ name: "PyYAML", version: "6.0.2" }, { name: "typing-extensions", version: "4.12.2" }, { name: "pip", version: "24.3" }, { name: "pandas", version: "2.2.3" }]
    expect(restorePlan(snap, cur)).toEqual({ install: ["pip==24.0", "pyyaml==6.0.1"], uninstall: ["pandas"] })
  })
})
