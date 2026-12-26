// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import type { MidView } from "@/lib/ui/status-view"
import { MidList } from "./MidList"

afterEach(cleanup)

const mk = (over: Partial<MidView> = {}): MidView => ({
  name: "m1", instanceUrl: "https://dev123.service-now.com/path", midName: "sn1", heapMb: 1024, version: null, state: "installed",
  status: { state: "running", pid: 1, memoryBytes: null, since: null }, job: null, ...over,
})
const st = (state: MidView["status"]["state"], memoryBytes: number | null = null): MidView["status"] => ({ state, pid: null, memoryBytes, since: null })

describe("MidList", () => {
  it("one labelled list per state that has a MID, problems first, each heading with its count", () => {
    render(<MidList selected={null} onSelect={() => {}} mids={[
      mk({ name: "up1" }), mk({ name: "down", status: st("stopped") }), mk({ name: "bad", status: st("failed") }), mk({ name: "up2" }),
    ]} />)
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Needs Attention 1", "Running 2", "Stopped 1"])
    expect(screen.getAllByRole("list")).toHaveLength(3)
    const running = screen.getByRole("list", { name: "Running 2" })
    expect(within(running).getAllByRole("button").map((b) => b.querySelector(".font-mono")!.textContent)).toEqual(["up1", "up2"])
  })

  it("a row has the mono name, the short instance with the whole host in its tooltip, and the AgentHub icon", () => {
    render(<MidList mids={[mk(), mk({ name: "m2", instanceUrl: null, agentAccess: true })]} selected="m1" onSelect={() => {}} />)
    expect(screen.getByText("m1").className).toContain("font-mono")
    expect(screen.getByText("dev123").getAttribute("title")).toBe("dev123.service-now.com")
    expect(screen.getByText("No Instance")).toBeTruthy()
    const icons = screen.getAllByRole("img", { name: "AgentHub access on" })
    expect(icons).toHaveLength(1)
    expect(screen.getByRole("button", { name: /^m2/ }).contains(icons[0])).toBe(true)
  })

  it("marks the selected MID, also after it moves to another group, and reports a click", () => {
    const onSelect = vi.fn()
    const { rerender } = render(<MidList mids={[mk(), mk({ name: "m2" })]} selected="m1" onSelect={onSelect} />)
    const current = () => screen.getAllByRole("button").filter((b) => b.getAttribute("aria-current") === "true").map((b) => b.querySelector(".font-mono")!.textContent)
    expect(current()).toEqual(["m1"])
    fireEvent.click(screen.getByRole("button", { name: /^m2/ }))
    expect(onSelect).toHaveBeenCalledWith("m2")
    rerender(<MidList mids={[mk({ status: st("failed") }), mk({ name: "m2" })]} selected="m1" onSelect={onSelect} />)
    expect(current()).toEqual(["m1"])
    expect(within(screen.getByRole("list", { name: "Needs Attention 1" })).getByText("m1")).toBeTruthy()
  })

  it("shows memory while running, and the step with a progress bar for an active job", () => {
    render(<MidList selected={null} onSelect={() => {}} mids={[
      mk({ name: "up", status: st("running", 600 * 1024 ** 2) }),
      mk({ name: "inst", state: "installing", status: st("unknown"),
        job: { id: "j", kind: "install", stage: "extract", status: "running", step: 3, steps: 6 } }),
    ]} />)
    expect(screen.getByRole("button", { name: /^up/ }).textContent).toContain("600 MB")
    const inst = screen.getByRole("button", { name: /^inst/ })
    expect(inst.textContent).toContain("Extracting")
    expect(inst.textContent).toContain("Step 3 of 6")
    expect(document.querySelectorAll('[style*="width: 50%"]')).toHaveLength(1)
  })
})
