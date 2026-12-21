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

// The MID list's status tile: colour AND shape tell the state (play, square, !, spinner, ?), so it reads without colour.
const TILE: Record<Tone, string> = {
  running: "bg-success-solid text-white",
  busy: "bg-blue-600 text-white",
  stopped: "bg-gray-400 text-white dark:bg-neutral-600 dark:text-neutral-200",
  failed: "bg-danger text-white",
  unknown: "border-[1.5px] border-dashed border-gray-400 bg-white text-gray-600 dark:bg-transparent",
}

/** Status word colour next to the tile (>= 4.5:1 on white and on the dark surface). */
export const STATUS_TEXT: Record<Tone, string> = {
  running: "text-emerald-700",
  busy: "text-blue-700",
  stopped: "text-gray-600",
  failed: "text-red-700",
  unknown: "text-gray-600",
}

function TileGlyph({ tone }: { tone: Tone }) {
  const svg = { viewBox: "0 0 14 14", className: "size-3.5", "aria-hidden": true } as const
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" } as const
  switch (tone) {
    case "running": return <svg {...svg}><path d="M4.5 2.8v8.4l6.5-4.2z" fill="currentColor" /></svg>
    case "stopped": return <svg {...svg}><rect x="3.4" y="3.4" width="7.2" height="7.2" rx="1.2" fill="currentColor" /></svg>
    case "failed": return <svg {...svg} {...line}><path d="M7 3v5M7 11h.01" /></svg>
    case "busy": return <svg {...svg} {...line} className="size-3.5 motion-safe:animate-spin"><path d="M7 1.5a5.5 5.5 0 1 1-5.5 5.5" /></svg>
    default: return <svg {...svg} {...line} strokeWidth={1.6}><path d="M5 5.2a2 2 0 1 1 2.8 1.8c-.5.3-.8.7-.8 1.3v.3M7 11h.01" /></svg>
  }
}

/** 28px status tile for the MID list (the label lives next to it). */
export function StatusTile({ tone, className = "" }: { tone: Tone; className?: string }) {
  return (
    <span aria-hidden data-tone={tone} className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${TILE[tone]} ${className}`}>
      <TileGlyph tone={tone} />
    </span>
  )
}

export function StatusPill({ view }: { view: StatusView }) {
  return (
    <span data-tone={view.tone} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${PILL[view.tone]}`}>
      <StatusDot tone={view.tone} />
      {view.label}
    </span>
  )
}
