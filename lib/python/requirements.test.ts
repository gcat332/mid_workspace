import { describe, expect, it } from "vitest"
import { isPackageName, isProtected, normalizeName, parseRequirements } from "./requirements"

const H = "a".repeat(64)
describe("parseRequirements", () => {
  it.each([
    ["requests", "requests"],
    ["pandas==2.2.3", "pandas==2.2.3"],
    ["numpy >= 2, <3", "numpy >= 2, <3"],
    ["requests[socks,security]~=2.31", "requests[socks,security]~=2.31"],
    ["django==4.*", "django==4.*"],
    ['tomli; python_version < "3.11"', 'tomli; python_version < "3.11"'],
  ])("accepts %s", (input, out) => expect(parseRequirements(input)).toEqual({ ok: true, lines: [out] }))

  it("keeps hashes and joins continuations (pip-compile output)", () => {
    const text = `certifi==2024.8.30 \\\n    --hash=sha256:${H} \\\n    --hash=sha256:${"b".repeat(64)}\n    # via requests\n`
    expect(parseRequirements(text)).toEqual({ ok: true, lines: [`certifi==2024.8.30 --hash=sha256:${H} --hash=sha256:${"b".repeat(64)}`] })
  })
  it("handles CRLF and a BOM", () => {
    expect(parseRequirements("﻿requests==2.31.0\r\n# c\r\nidna\r\n")).toEqual({ ok: true, lines: ["requests==2.31.0", "idna"] })
  })
  it("reports the physical line where a continued logical line starts", () => {
    expect(parseRequirements("ok\nbad\\\n@ x\n")).toEqual({ ok: false, lineNo: 2, line: "bad @ x", reason: "syntax" })
  })
  it.each([
    ["-r other.txt", "option"],
    ["--index-url https://evil/simple", "option"],
    ["-e git+https://x/y.git", "option"],
    ['pkg; python_version > "3" --config-settings=x', "option"],
    ["pkg @ https://x/pkg.whl", "syntax"],
    ["./local/path", "syntax"],
    ["pkg==${VERSION}", "syntax"],
    ["pkg==1.0 --hash=md5:abc", "option"],
  ])("refuses %s (%s)", (line, reason) => {
    expect(parseRequirements(`ok\n${line}\n`)).toEqual({ ok: false, lineNo: 2, line, reason })
  })
  it.each([["U+00A0", "pkg;\u00A0python_version < '3'"], ["U+2028", "pkg\u2028other"], ["lone CR", "pkg; a\rb"]])("refuses %s as syntax", (_n, line) => {
    expect(parseRequirements(`ok\n${line}\n`)).toMatchObject({ ok: false, lineNo: 2, reason: "syntax" })
  })
  it("ignores non-ASCII and CR inside comments", () => {
    expect(parseRequirements("requests  # ใช้กับ MID")).toEqual({ ok: true, lines: ["requests"] })
    expect(parseRequirements("ok\n# a\rb\n")).toEqual({ ok: true, lines: ["ok"] })
  })
  it("does not treat a no-break space before # as a comment", () => {
    expect(parseRequirements("pkg\u00A0# x")).toMatchObject({ ok: false, reason: "syntax" })
  })
  it("refuses a hash with more than 64 hex digits", () => {
    expect(parseRequirements(`pkg --hash=sha256:${H}a`)).toMatchObject({ ok: false, reason: "option" })
    expect(parseRequirements(`pkg --hash=sha256:${H}==1.0`)).toMatchObject({ ok: false, reason: "option" })
  })
  it("refuses empty and oversized input", () => {
    expect(parseRequirements("# only a comment\n")).toMatchObject({ ok: false, reason: "empty" })
    expect(parseRequirements("a\n".repeat(40000))).toMatchObject({ ok: false, reason: "too_large" })
  })
})

describe("names", () => {
  it("normalizes per PEP 503", () => {
    expect(normalizeName("PyYAML")).toBe("pyyaml")
    expect(normalizeName("typing__Extensions.x")).toBe("typing-extensions-x")
  })
  it("protects pip in any spelling", () => {
    expect(isProtected("Pip")).toBe(true)
    expect(isProtected("pipx")).toBe(false)
  })
  it("validates names", () => {
    expect(isPackageName("zope.interface")).toBe(true)
    expect(isPackageName("-rfoo")).toBe(false)
    expect(isPackageName("a/b")).toBe(false)
  })
})
