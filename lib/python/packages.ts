import { access, readFile, readdir } from "node:fs/promises"
import path from "node:path"
import { isProtected, normalizeName } from "./requirements"

export type InstalledPackage = { name: string; version: string }

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

async function exists(p: string): Promise<boolean> {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

async function readPython(venv: string): Promise<string | null> {
  let text: string
  try {
    text = await readFile(path.join(venv, "pyvenv.cfg"), "utf8")
  } catch {
    return null
  }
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
  let text: string
  try {
    text = await readFile(file, "utf8")
  } catch {
    return null
  }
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
  let libs: string[] = []
  try {
    libs = (await readdir(path.join(venv, "lib"))).filter((d) => d.startsWith("python3"))
  } catch {}
  for (const lib of libs) {
    const site = path.join(venv, "lib", lib, "site-packages")
    let entries: string[] = []
    try {
      entries = await readdir(site)
    } catch {
      continue
    }
    for (const e of entries.filter((x) => x.endsWith(".dist-info"))) {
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
