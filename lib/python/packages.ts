import { constants } from "node:fs"
import { lstat, open, readdir } from "node:fs/promises"
import path from "node:path"
import { isProtected, normalizeName } from "./requirements"

export type InstalledPackage = { name: string; version: string }

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

async function exists(p: string): Promise<boolean> {
  try {
    await lstat(p)
    return true
  } catch {
    return false
  }
}

const MAX_FILE_BYTES = 1024 * 1024
const READ_BYTES = 64 * 1024

// The venv is untrusted: never follow symlinks, never block on FIFOs, never read unbounded data.
async function safeRead(file: string): Promise<string | null> {
  let fh
  try {
    fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const st = await fh.stat()
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return null
    const buf = Buffer.alloc(Math.min(st.size, READ_BYTES))
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    return buf.subarray(0, bytesRead).toString("utf8")
  } catch {
    return null
  } finally {
    await fh?.close().catch(() => {})
  }
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
  } catch {
    return []
  }
}

async function readPython(venv: string): Promise<string | null> {
  const text = await safeRead(path.join(venv, "pyvenv.cfg"))
  if (text === null) return null
  let version: string | null = null
  let versionInfo: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=")
    if (i < 0) continue
    const key = line.slice(0, i).trim()
    const value = line.slice(i + 1).trim()
    if (key === "version_info" && value) versionInfo = value
    else if (key === "version" && value) version = value
  }
  return versionInfo ?? version
}

async function readMetadata(file: string): Promise<InstalledPackage | null> {
  const text = await safeRead(file)
  if (text === null) return null
  let name: string | null = null
  let version: string | null = null
  for (const line of text.split(/\r?\n/)) {
    if (line === "") break
    if (name === null && line.startsWith("Name:")) name = line.slice(5).trim()
    else if (version === null && line.startsWith("Version:")) version = line.slice(8).trim()
  }
  return name && version ? { name, version } : null
}

export async function listInstalled(venv: string): Promise<{ ready: boolean; python: string | null; packages: InstalledPackage[] }> {
  const ready = await exists(path.join(venv, "bin", "pip"))
  const python = await readPython(venv)
  const packages: InstalledPackage[] = []
  if (!(await subdirs(venv)).includes("lib")) return { ready, python, packages }
  for (const lib of (await subdirs(path.join(venv, "lib"))).filter((d) => d.startsWith("python3"))) {
    const libDir = path.join(venv, "lib", lib)
    if (!(await subdirs(libDir)).includes("site-packages")) continue
    const site = path.join(libDir, "site-packages")
    for (const e of (await subdirs(site)).filter((x) => x.endsWith(".dist-info"))) {
      const pkg = await readMetadata(path.join(site, e, "METADATA"))
      if (pkg) packages.push(pkg)
    }
  }
  packages.sort((a, b) => byName(normalizeName(a.name), normalizeName(b.name)))
  return { ready, python, packages }
}

export function freeze(pkgs: InstalledPackage[]): string {
  return [...pkgs]
    .sort((a, b) => byName(normalizeName(a.name), normalizeName(b.name)))
    .map((p) => `${p.name}==${p.version}\n`)
    .join("")
}

export function restorePlan(snapshot: string, current: InstalledPackage[]): { install: string[]; uninstall: string[] } {
  const wanted = new Map<string, { line: string; version: string }>()
  for (const raw of snapshot.split(/\r?\n/)) {
    const line = raw.trim()
    const i = line.indexOf("==")
    if (!line || i < 0) continue
    wanted.set(normalizeName(line.slice(0, i)), { line, version: line.slice(i + 2) })
  }
  const have = new Map(current.map((p) => [normalizeName(p.name), p.version]))
  const install = [...wanted].filter(([n, w]) => have.get(n) !== w.version).sort(([a], [b]) => byName(a, b)).map(([, w]) => w.line)
  const uninstall = current.filter((p) => !wanted.has(normalizeName(p.name)) && !isProtected(p.name)).map((p) => p.name).sort((a, b) => byName(normalizeName(a), normalizeName(b)))
  return { install, uninstall }
}
