import { STATUS_TEXT, StatusTile } from "@/components/StatusPill"
import { listDetail, statusView, type MidView } from "@/lib/ui/status-view"

type Props = { mids: MidView[]; selected: string | null; onSelect: (name: string) => void }

/** "https://dev.service-now.com/x" -> "dev.service-now.com" (the list shows the host only). */
function hostOnly(url: string): string {
  try { return new URL(url).host }
  catch { return url.replace(/^[a-z]+:\/\//i, "").replace(/[/?#].*$/, "") }
}

export function MidList({ mids, selected, onSelect }: Props) {
  return (
    <div>
      <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-gray-600">MID Servers · {mids.length}</div>
      <ul aria-label="MID List" className="space-y-0.5">
        {mids.map((m) => {
          const sv = statusView(m)
          const { detail, progress } = listDetail(m, sv)
          const active = m.name === selected
          return (
            <li key={m.name}>
              <button type="button" onClick={() => onSelect(m.name)} aria-current={active ? "true" : undefined}
                className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left ${active ? "bg-blue-50" : "hover:bg-gray-50"}`}>
                <StatusTile tone={sv.tone} className="mt-0.5" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-[13px]">
                    <span className={`truncate font-mono ${active ? "font-semibold text-brand-navy dark:text-blue-300" : "font-medium text-gray-900"}`}>{m.name}</span>
                    {m.agentAccess && (
                      <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-blue-700 ${active ? "bg-white ring-1 ring-blue-300 dark:bg-neutral-900" : "bg-blue-50"}`}>AgentHub</span>
                    )}
                  </span>
                  <span data-testid="mid-status" className="mt-0.5 block truncate text-xs text-gray-600">
                    <span className={`font-semibold ${STATUS_TEXT[sv.tone]}`}>{sv.label}</span>
                    {detail && <> · {detail}</>}
                  </span>
                  {progress !== null && (
                    <span aria-hidden className="mt-1 block h-1 overflow-hidden rounded-full bg-blue-100">
                      <span className="block h-full rounded-full bg-blue-600" style={{ width: `${Math.round(progress * 100)}%` }} />
                    </span>
                  )}
                  <span className="mt-0.5 block truncate text-[11px] text-gray-600">{m.instanceUrl ? hostOnly(m.instanceUrl) : "No Instance"}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
