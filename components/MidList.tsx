import { IconAgentAccess } from "@/components/icons"
import { STATUS_TEXT, StatusDot } from "@/components/StatusPill"
import { groupMids, instanceLabel, type MidRow, type MidView } from "@/lib/ui/status-view"

type Props = { mids: MidView[]; selected: string | null; onSelect: (name: string) => void }

/** The dashboard's MID list, one list per state (lib/ui/status-view groupMids decides groups and row texts). */
export function MidList({ mids, selected, onSelect }: Props) {
  return (
    <div className="space-y-1.5">
      {groupMids(mids).map((g) => (
        <section key={g.id}>
          <h2 id={`mid-group-${g.id}`} className={`flex items-center gap-1.5 px-2.5 pb-1 pt-1.5 text-xs font-semibold ${STATUS_TEXT[g.tone]}`}>
            <StatusDot tone={g.tone} />
            <span>{g.title} <span className="font-medium text-gray-600">{g.rows.length}</span></span>
          </h2>
          <ul aria-labelledby={`mid-group-${g.id}`} className="space-y-0.5">
            {g.rows.map((r) => <Row key={r.mid.name} row={r} active={r.mid.name === selected} onSelect={onSelect} />)}
          </ul>
        </section>
      ))}
    </div>
  )
}

function Row({ row: { mid, view, value, detail, detailTitle, progress }, active, onSelect }: { row: MidRow; active: boolean; onSelect: Props["onSelect"] }) {
  const instance = instanceLabel(mid.instanceUrl)
  return (
    <li>
      <button type="button" onClick={() => onSelect(mid.name)} aria-current={active ? "true" : undefined}
        className={`block w-full rounded-lg px-2.5 py-2 text-left text-xs text-gray-600 ${active ? "bg-blue-50 ring-1 ring-inset ring-blue-300" : "hover:bg-gray-50"}`}>
        {/* Wraps, so a long status ("Waiting for Instance") goes under the name instead of cutting it off. */}
        <span className="flex flex-wrap items-center gap-x-2.5">
          <span className="flex min-w-0 max-w-full items-center gap-1.5">
            <span title={mid.name} className={`truncate font-mono text-[13px] font-semibold ${active ? "text-brand-navy dark:text-blue-300" : "text-gray-900"}`}>{mid.name}</span>
            {mid.agentAccess && <IconAgentAccess className="size-3.5 shrink-0 text-blue-700" />}
          </span>
          {value && <span className={`ml-auto whitespace-nowrap font-semibold ${view.tone === "running" ? "text-gray-900" : STATUS_TEXT[view.tone]}`}>{value}</span>}
        </span>
        <span className="mt-0.5 flex items-center gap-2.5">
          <span title={instance.host ?? undefined} className="min-w-0 flex-1 truncate">{instance.short}</span>
          {detail && <span title={detailTitle ?? undefined} className="shrink-0">{detail}</span>}
        </span>
        {progress !== null && (
          <span aria-hidden className="mt-1.5 block h-1 overflow-hidden rounded-full bg-blue-100">
            <span className="block h-full rounded-full bg-blue-600" style={{ width: `${Math.round(progress * 100)}%` }} />
          </span>
        )}
      </button>
    </li>
  )
}
