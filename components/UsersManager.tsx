"use client"

import { useEffect, useState } from "react"
import { ConfirmDialog } from "./ConfirmDialog"
import { ErrorNotice, readApiError, type ApiError } from "./ErrorNotice"
import { apiFetch } from "@/lib/ui/api"
import { tableCardCls, theadCls, trHoverCls } from "@/lib/ui/classes"
import { isLocked } from "@/lib/auth/lockout"

// Read-only list of who has signed in (AgentHub admins, created on first sign-in). The only action is lock/unlock:
// a lock keeps that person out of MidHub even while AgentHub still says admin.
type User = { id: string; email: string; lockedAt: string | null; lastLoginAt: string | null }
type Pending = { user: User; lock: boolean }

const fmt = (s: string | null) => (s ? new Date(s).toLocaleString("th-TH") : "—")
const NET: ApiError = { message: "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองใหม่" }

export function UsersManager({ myId }: { myId: string }) {
  const [users, setUsers] = useState<User[]>([])
  const [err, setErr] = useState<ApiError | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    apiFetch("/admin/users")
      .then(async (r) => (r.ok ? setUsers((await r.json()) as User[]) : setErr(await readApiError(r))))
      .catch(() => setErr(NET))
  }, [reload])

  async function apply({ user, lock }: Pending) {
    setErr(null); setBusy(true)
    try {
      const res = await apiFetch(`/admin/users/${encodeURIComponent(user.id)}`, {
        method: "POST", // not PATCH: the F5 WAF rejects it
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lock ? { lock: true } : { unlock: true }),
      })
      if (!res.ok) setErr(await readApiError(res))
      else setReload((n) => n + 1)
    } catch {
      setErr(NET)
    } finally {
      setBusy(false)
      setPending(null)
    }
  }

  return (
    <section>
      <h1 className="mb-2 text-lg font-semibold text-gray-900">Users</h1>
      <p className="mb-4 text-sm text-gray-600">
        MidHub ใช้ได้ทั้ง admin (เป็น Admin) และ user (เป็น Member) ของ AgentHub โดยเข้าสู่ระบบผ่าน AgentHub รายชื่อนี้คือผู้ที่เคยเข้า MidHub แล้ว
        จัดการบัญชีและสิทธิ์ได้ที่ AgentHub ส่วนที่นี่ทำได้เพียงล็อกไม่ให้เข้า MidHub
      </p>
      {err && <div className="mb-2"><ErrorNotice error={err} /></div>}
      <div className={tableCardCls}>
        <table className="w-full text-sm">
          <thead className={theadCls}>
            <tr>
              <th className="px-4 py-2 font-medium">Email</th><th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Last Sign-in</th><th className="px-4 py-2 font-medium"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {users.map((u) => {
              const locked = isLocked(u.lockedAt)
              const self = u.id === myId
              return (
                <tr key={u.id} className={trHoverCls}>
                  <td className="whitespace-nowrap px-4 py-2 text-gray-900">{u.email}{self && <span className="text-gray-400"> (You)</span>}</td>
                  <td className="whitespace-nowrap px-4 py-2">
                    {locked ? <span className="text-red-600">Locked</span> : <span className="text-gray-500">Active</span>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2 font-mono text-xs text-gray-500">{fmt(u.lastLoginAt)}</td>
                  <td className="whitespace-nowrap px-4 py-2 text-right">
                    {locked ? (
                      <button type="button" disabled={busy} className="text-blue-600 dark:text-blue-400 hover:underline"
                        onClick={() => setPending({ user: u, lock: false })}>Unlock</button>
                    ) : self ? (
                      <span className="text-xs text-gray-400">ล็อกบัญชีตัวเองไม่ได้</span>
                    ) : (
                      <button type="button" disabled={busy} className="text-red-600 hover:underline"
                        onClick={() => setPending({ user: u, lock: true })}>Lock</button>
                    )}
                  </td>
                </tr>
              )
            })}
            {users.length === 0 && (
              <tr><td colSpan={4} className="px-4 py-6 text-center text-gray-400">ยังไม่มีผู้ใช้</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {pending && (
        <ConfirmDialog
          title={pending.lock ? `Lock ${pending.user.email}?` : `Unlock ${pending.user.email}?`}
          confirmLabel={pending.lock ? "Lock" : "Unlock"}
          danger={pending.lock} busy={busy}
          onCancel={() => setPending(null)}
          onConfirm={() => void apply(pending)}>
          {pending.lock
            ? "ผู้ใช้นี้จะเข้า MidHub ไม่ได้ทันที (แม้ยังมีบัญชีใน AgentHub) จนกว่าจะมี admin มาปลดล็อก"
            : "ผู้ใช้นี้จะเข้า MidHub ได้อีกครั้ง ถ้ายังเป็น admin หรือ user ของ AgentHub"}
        </ConfirmDialog>
      )}
    </section>
  )
}
