"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { AppChrome } from "./AppChrome"
import { ConfirmDialog } from "./ConfirmDialog"
import { ErrorNotice, readApiError, type ApiError } from "./ErrorNotice"
import { apiFetch } from "@/lib/ui/api"
import { ghostBtnCls, inputCls, labelCls, tableCardCls, theadCls } from "@/lib/ui/classes"

type ChangeView = {
  id: string; action: string; status: "running" | "succeeded" | "failed"; error: string | null
  step: number; steps: number; email: string; createdAt: string; finishedAt: string | null; log: string
}
type PythonState = {
  ready: boolean; python: string | null; venv: string
  packages: { name: string; version: string }[]
  running: ChangeView | null; last: ChangeView | null; canRestore: boolean
}
type Confirm =
  | { kind: "upgrade"; name: string }
  | { kind: "uninstall"; name: string }
  | { kind: "restore"; install: string[]; uninstall: string[] }

const POLL_MS = 2000
const CONN_ERR: ApiError = { message: "ติดต่อเซิร์ฟเวอร์ไม่ได้ กรุณาลองใหม่อีกครั้ง" }
const MAX_UPLOAD = 64 * 1024
const rowBtn = "text-sm text-blue-700 hover:underline disabled:opacity-50"

export function PythonPackages({ email, role }: { email: string; role: "admin" | "member" }) {
  const isAdmin = role === "admin"
  const [state, setState] = useState<PythonState | null>(null)
  const [change, setChange] = useState<ChangeView | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [text, setText] = useState("")
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [busy, setBusy] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = useRef(true)

  const load = useCallback(async () => {
    const res = await apiFetch("/python")
    if (!res.ok) { setError(await readApiError(res)); return null }
    const s = (await res.json()) as PythonState
    if (!alive.current) return null
    setState(s)
    return s
  }, [])

  const poll = useCallback((firstId: string): void => {
    const start = (id: string): void => {
    if (timer.current) clearTimeout(timer.current)
    let fails = 0
    const tick = () => {
      const delay = fails === 0 ? POLL_MS : Math.min(POLL_MS * (fails + 1), 10000)
      timer.current = setTimeout(async () => {
        try {
          const res = await apiFetch(`/python/changes/${encodeURIComponent(id)}`)
          if (!alive.current) return
          if (res.status === 404) {
            const err = await readApiError(res)
            if (!alive.current) return
            setError(err)
            try {
              const s = await load()
              if (alive.current && s) {
                setChange(s.running ?? s.last)
                if (s.running) start(s.running.id)
              }
            } catch { if (alive.current) setError(CONN_ERR) }
            return
          }
          if (!res.ok) {
            const err = await readApiError(res)
            if (!alive.current) return
            fails++; setError(err); tick(); return
          }
          const c = (await res.json()) as ChangeView
          if (!alive.current) return
          fails = 0
          setError(null)
          setChange(c)
          if (c.status === "running") tick()
          else await load()
        } catch {
          if (!alive.current) return
          fails++
          setError(CONN_ERR)
          tick()
        }
      }, delay)
    }
    tick()
    }
    start(firstId)
  }, [load])

  useEffect(() => {
    alive.current = true
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load().then((s) => {
      if (!s) return
      setChange(s.running ?? s.last)
      if (s.running) poll(s.running.id)
    }).catch(() => setError(CONN_ERR))
    return () => { alive.current = false; if (timer.current) clearTimeout(timer.current) }
  }, [load, poll])

  const submit = async (body: object) => {
    setBusy(true); setError(null)
    try {
      const res = await apiFetch("/python/changes", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      })
      if (!res.ok) { setError(await readApiError(res)); setConfirm(null); return }
      const c = (await res.json()) as ChangeView
      setChange(c)
      setConfirm(null)
      setText("")
      poll(c.id)
    } catch {
      setError(CONN_ERR); setConfirm(null)
    } finally { setBusy(false) }
  }

  const openRestore = async () => {
    setError(null)
    try {
      const res = await apiFetch("/python/restore-preview")
      if (!res.ok) { setError(await readApiError(res)); return }
      const p = (await res.json()) as { install: string[]; uninstall: string[] }
      setConfirm({ kind: "restore", install: p.install, uninstall: p.uninstall })
    } catch { setError(CONN_ERR) }
  }

  const onFile = async (f: File | undefined) => {
    if (!f) return
    if (f.size > MAX_UPLOAD) { setError({ message: "ไฟล์ใหญ่เกิน 64 KiB" }); return }
    await submit({ action: "install", requirements: await f.text() })
  }

  const running = change?.status === "running"
  const confirmBusy = busy

  const body = !state ? (
    <p className="text-sm text-gray-500">Loading…</p>
  ) : !state.ready ? (
    <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
      ยังไม่ได้ติดตั้ง Python environment บนเครื่อง ให้ Admin รัน sudo deploy/install.sh
    </p>
  ) : (
    <>
      <p className="text-sm text-gray-600">Python {state.python} · {state.venv}</p>
      <p className="mt-1 text-xs text-gray-500">
        MID ใช้ Python นี้เป็น python3 หลัง Restart MID · ไลบรารีของระบบ (Ubuntu) ใช้ได้ด้วยแต่ไม่แสดงในรายการนี้
      </p>

      {isAdmin && (
        <section className="mt-4 max-w-xl">
          <label htmlFor="py-reqs" className={labelCls}>Packages</label>
          <textarea id="py-reqs" rows={4} value={text} onChange={(e) => setText(e.target.value)}
            placeholder={"requests\nnumpy==1.26.4"} className={`${inputCls} font-mono`} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button type="button" disabled={running || busy || !text.trim()}
              onClick={() => submit({ action: "install", requirements: text })}
              className="btn-primary px-4 py-2 text-sm font-medium disabled:opacity-50">Install</button>
            <label className={`${ghostBtnCls} cursor-pointer ${running || busy ? "opacity-50 pointer-events-none" : ""}`}>
              Upload requirements.txt
              <input type="file" accept=".txt,text/plain" className="sr-only" disabled={running || busy}
                onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = "" }} />
            </label>
            <button type="button" disabled={running || busy || !state.canRestore} onClick={() => void openRestore()}
              className={`${ghostBtnCls} disabled:opacity-50`}>Restore Previous</button>
          </div>
        </section>
      )}

      {change && (
        <section className="mt-4">
          <p className="text-sm text-gray-700">
            {change.status === "running"
              ? `Running: ${change.action} (${change.step}/${change.steps})`
              : change.status === "succeeded" ? `Last change succeeded: ${change.action}` : `Last change failed: ${change.action}`}
            {" "}· {change.email}
          </p>
          {change.error && <div className="mt-2"><ErrorNotice error={{ message: change.error }} /></div>}
          {change.log && (
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-neutral-700 bg-[#1e1e1e] p-3 font-mono text-[12.5px] leading-5 text-[#d4d4d4]">
              {change.log}
            </pre>
          )}
        </section>
      )}

      <div className={`${tableCardCls} mt-4`}>
        <table className="w-full text-sm">
          <thead className={theadCls}>
            <tr>
              <th className="px-4 py-2">Package</th>
              <th className="px-4 py-2">Version</th>
              {isAdmin && <th className="px-4 py-2" />}
            </tr>
          </thead>
          <tbody>
            {state.packages.map((p) => (
              <tr key={p.name} className="border-b border-gray-100 last:border-0">
                <td className="px-4 py-2 font-mono">{p.name}</td>
                <td className="px-4 py-2 font-mono">{p.version}</td>
                {isAdmin && (
                  <td className="px-4 py-2 text-right space-x-3">
                    <button type="button" disabled={running} className={rowBtn}
                      onClick={() => setConfirm({ kind: "upgrade", name: p.name })}>Upgrade</button>
                    {p.name !== "pip" && (
                      <button type="button" disabled={running} className={`${rowBtn} text-red-700`}
                        onClick={() => setConfirm({ kind: "uninstall", name: p.name })}>Uninstall</button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )

  return (
    <AppChrome user={{ email, role }}>
      <main className="px-4 md:px-8 py-4">
        <h1 className="mb-3 text-xl font-semibold text-gray-900 dark:text-neutral-100">Python Packages</h1>
        {error && <div className="mb-4"><ErrorNotice error={error} /></div>}
        {body}
      </main>
      {confirm?.kind === "upgrade" && (
        <ConfirmDialog title="Upgrade Package" confirmLabel="Upgrade" busy={confirmBusy}
          onCancel={() => setConfirm(null)} onConfirm={() => void submit({ action: "upgrade", name: confirm.name })}>
          <p>Upgrade <b>{confirm.name}</b>? มีผลกับทุก MID</p>
        </ConfirmDialog>
      )}
      {confirm?.kind === "uninstall" && (
        <ConfirmDialog title="Uninstall Package" confirmLabel="Uninstall" danger busy={confirmBusy}
          onCancel={() => setConfirm(null)} onConfirm={() => void submit({ action: "uninstall", names: [confirm.name] })}>
          <p>Uninstall <b>{confirm.name}</b>? มีผลกับทุก MID</p>
        </ConfirmDialog>
      )}
      {confirm?.kind === "restore" && (
        <ConfirmDialog title="Restore Previous" confirmLabel="Restore" busy={confirmBusy}
          onCancel={() => setConfirm(null)} onConfirm={() => void submit({ action: "restore" })}>
          <p>มีผลกับทุก MID</p>
          <ul className="mt-2 font-mono text-xs">
            {confirm.install.map((l) => <li key={`i-${l}`}>Install/Change {l}</li>)}
            {confirm.uninstall.map((l) => <li key={`u-${l}`}>Remove {l}</li>)}
          </ul>
        </ConfirmDialog>
      )}
    </AppChrome>
  )
}
