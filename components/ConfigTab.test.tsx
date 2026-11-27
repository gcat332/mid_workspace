// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"

const monacoOptions = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }))
vi.mock("@monaco-editor/react", () => ({
  default: (p: { options?: Record<string, unknown> }) => { monacoOptions.last = p.options ?? null; return <div data-testid="monaco" /> },
  DiffEditor: () => <div data-testid="diff" />,
}))
vi.mock("@/lib/ui/api", async (orig) => ({ ...(await orig<typeof import("@/lib/ui/api")>()), apiFetch: vi.fn() }))
vi.mock("@/lib/ui/use-is-dark", () => ({ useIsDark: () => false }))

import { apiFetch } from "@/lib/ui/api"
import { ConfigTab } from "./ConfigTab"

const NOTE = "อ่านได้อย่างเดียว — แก้ config ได้เฉพาะ admin"
const data = {
  files: { "config.xml": { content: "<xml/>", hash: "h1" }, "wrapper-override.conf": { content: "", hash: "h2" } },
  form: { url: "https://d.service-now.com", username: "u", midName: "sn1", useProxy: true, proxyHost: "p", proxyPort: "8080", proxyUser: "", heapMb: 1024 },
}
const mockFetch = vi.mocked(apiFetch)

beforeEach(() => {
  monacoOptions.last = null
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (path) =>
    String(path).includes("/backups") ? Response.json({ backups: [] }) : Response.json(data))
})
afterEach(cleanup)

const urls = () => mockFetch.mock.calls.map((c) => String(c[0]))
const tab = (readOnly: boolean) => render(<ConfigTab midName="m1" canRestart={false} onRestart={() => {}} readOnly={readOnly} />)

describe("ConfigTab readOnly", () => {
  it("fetches config but never backups; no Save; inputs disabled; note shown", async () => {
    tab(true)
    expect(await screen.findByText(NOTE)).toBeTruthy()
    expect(urls()).toEqual(["/mids/m1/config"])
    expect(urls().some((u) => u.includes("/backups"))).toBe(false)
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull()
    expect(screen.queryByText("Backup History")).toBeNull()
    const inputs = [...document.querySelectorAll("form input")] as HTMLInputElement[]
    expect(inputs.length).toBeGreaterThan(0)
    for (const i of inputs) expect(i.disabled).toBe(true)
  })

  it("raw editor is read-only with no Save", async () => {
    tab(true)
    await screen.findByText(NOTE)
    fireEvent.click(screen.getByRole("button", { name: "Raw" }))
    expect(await screen.findByTestId("monaco")).toBeTruthy()
    expect(monacoOptions.last).toMatchObject({ readOnly: true })
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull()
  })
})

describe("ConfigTab editable", () => {
  it("shows Save, fetches backups, no read-only note", async () => {
    tab(false)
    expect(await screen.findByRole("button", { name: "Save" })).toBeTruthy()
    expect(urls()).toContain("/mids/m1/config/backups")
    expect(screen.queryByText(NOTE)).toBeNull()
    expect(screen.getByText("Backup History")).toBeTruthy()
  })
})
