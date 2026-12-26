import type { StatusView } from "@/lib/ui/status-view"

type Tone = StatusView["tone"]

// Running is green (healthy), not the brand blue, so it reads apart from busy/working at a glance.
const PILL: Record<Tone, string> = {
  running: "bg-green-100 text-emerald-700",
  busy: "bg-blue-50 text-blue-700",
  stopped: "bg-gray-100 text-gray-600",
  unknown: "bg-gray-100 text-gray-600",
  failed: "bg-red-50 text-red-700",
}

const DOT: Record<Tone, string> = {
  running: "bg-green-600 dark:bg-emerald-600",
  busy: "bg-[#2F5FA6] dark:bg-blue-300 motion-safe:animate-pulse",
  stopped: "bg-gray-500",
  unknown: "border border-gray-400 bg-transparent",
  failed: "bg-red-600",
}

/** The status dot alone (the label lives elsewhere). */
export function StatusDot({ tone }: { tone: Tone }) {
  return <span aria-hidden data-tone={tone} className={`inline-block size-1.5 shrink-0 rounded-full ${DOT[tone]}`} />
}

/** Status word colour in the MID list (>= 4.5:1 on white and on the dark surface). */
export const STATUS_TEXT: Record<Tone, string> = {
  running: "text-emerald-700",
  busy: "text-blue-700",
  stopped: "text-gray-600",
  failed: "text-red-700",
  unknown: "text-gray-600",
}

export function StatusPill({ view }: { view: StatusView }) {
  return (
    <span data-tone={view.tone} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${PILL[view.tone]}`}>
      <StatusDot tone={view.tone} />
      {view.label}
    </span>
  )
}
