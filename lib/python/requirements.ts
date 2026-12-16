// Shared by the app and the root helper. Must stay free of Next/Prisma/env imports and use relative imports only.
export const MAX_REQUIREMENTS_BYTES = 65536
export const PROTECTED_PACKAGES: readonly string[] = ["pip"]

export type ParseResult = { ok: true; lines: string[] } | { ok: false; lineNo: number; line: string; reason: string }

const NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/
const NAME = "[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?"
const SPEC = "(?:===|==|!=|~=|>=|<=|<|>)[ \\t]*[A-Za-z0-9.*+!_-]+"
const MARKER = "[A-Za-z0-9_. \\t'\"<>=!~(),-]+"
const REQ_RE = new RegExp(`^${NAME}(?:[ \\t]*\\[[ \\t]*${NAME}(?:[ \\t]*,[ \\t]*${NAME})*[ \\t]*\\])?(?:[ \\t]*${SPEC}(?:[ \\t]*,[ \\t]*${SPEC})*)?(?:[ \\t]*;[ \\t]*${MARKER})?$`)
const HASH_RE = /[ \t]+--hash=sha256:([0-9a-fA-F]{64})(?=[ \t]|$)/g

export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, "-")
}

export function isPackageName(s: string): boolean {
  return s.length <= 100 && NAME_RE.test(s)
}

export function isProtected(name: string): boolean {
  return PROTECTED_PACKAGES.includes(normalizeName(name))
}

function stripComment(line: string): string {
  const m = /(^|[ \t])#/.exec(line)
  return m ? line.slice(0, m.index) : line
}

export function parseRequirements(text: string): ParseResult {
  if (Buffer.byteLength(text) > MAX_REQUIREMENTS_BYTES) return { ok: false, lineNo: 0, line: "", reason: "too_large" }
  const physical = text.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n")

  const lines: string[] = []
  for (let i = 0; i < physical.length; i++) {
    const lineNo = i + 1
    let logical = physical[i]
    while (logical.endsWith("\\") && i + 1 < physical.length) {
      logical = logical.slice(0, -1) + " " + physical[++i]
    }
    const cleaned = stripComment(logical).replace(/^[ \t]+|[ \t]+$/g, "")
    if (/[^\x20-\x7E\t]/.test(cleaned)) return { ok: false, lineNo, line: cleaned, reason: "syntax" }
    if (!cleaned) continue

    const hashes: string[] = []
    const rest = cleaned.replace(HASH_RE, (_m, hex: string) => {
      hashes.push(hex)
      return ""
    }).trim()

    if (rest.split(/[ \t]+/).some((t) => t.startsWith("-"))) return { ok: false, lineNo, line: cleaned, reason: "option" }
    if (!REQ_RE.test(rest)) return { ok: false, lineNo, line: cleaned, reason: "syntax" }
    lines.push(rest + hashes.map((h) => ` --hash=sha256:${h}`).join(""))
  }

  if (lines.length === 0) return { ok: false, lineNo: 0, line: "", reason: "empty" }
  return { ok: true, lines }
}
