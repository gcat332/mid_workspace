# MidHub Member Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let AgentHub role `user` sign in to MidHub as `member` (logs, files, start/stop/restart, read-only config) while every other action stays admin-only at the API.

**Architecture:** The AgentHub lookup returns a role; sign-in and the proxy's 5-minute re-verify write it to the `User` row. Admin-only routes call `requireAdmin()` (reads the role live from the DB). An access-matrix test classifies every route + method so an unclassified route fails the build. UI hides or disables admin controls for members.

**Tech Stack:** Next.js (App Router, basePath `/midhub`), Prisma + SQLite, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-27-midhub-member-access-design.md`

## Global Constraints

- Role mapping from AgentHub `/api/auth/me`: `"admin"` → `admin`, `"user"` → `member`, any other string → refused with reason `not_admin`; non-string role → `unreachable` (unchanged).
- Members see every MID; no assignment table, no schema migration.
- `/api/agent/*` keeps its behaviour: the actor is treated as an AgentHub admin.
- Forbidden responses use the existing `{ code: "forbidden", message: FORBIDDEN_MESSAGE }`, status 403.
- UI copy is Thai for messages, English for button/label text (existing convention).
- Run the full suite with `npm test` (vitest run); typecheck with `npx tsc --noEmit`.

## Review Focus

1. A member calling an admin-only API directly (curl, devtools) → 403 and nothing changes — Task 3 matrix test.
2. An AgentHub admin is demoted to `user` while signed in → admin APIs refused after the next re-verify (≤ 300 s) — Task 2 test.
3. AgentHub reports an unexpected role (e.g. `"viewer"`) → refused, never silently a member — Task 1 test.
4. A member sends `{ action: "fixOwnership" }` → 403, while `start` on the same MID works — Task 3 test.
5. A member opens the Config tab → no request to `/config/backups` (which would 403 and show an error banner), no Save button — Task 4 test.

---

### Task 1: Role-aware AgentHub lookup and sign-in

**Files:**
- Modify: `lib/auth/agenthub.ts` (lookup + `signInFromAgentHub` + new `syncRole`)
- Modify: `app/api/auth/agenthub/route.ts`
- Modify: `lib/agent/auth.ts:128` (pass `"admin"`)
- Modify: `app/login/page.tsx` (copy)
- Test: `lib/auth/agenthub.test.ts`, `app/api/auth/agenthub/route.test.ts`, `lib/agent/auth.test.ts` (mock signature only)

**Interfaces:**
- Produces:
  - `export type MidHubRole = "admin" | "member"`
  - `export type AgentHubLookup = { ok: true; email: string; role: MidHubRole } | { ok: false; reason: AgentHubDenial }`
  - `export async function lookupAgentHubUser(sessionCookie: string | undefined): Promise<AgentHubLookup>` (replaces `lookupAgentHubAdmin`; update every import)
  - `export async function signInFromAgentHub(email: string, role: MidHubRole, opts?: { recordLogin?: boolean; onCreated?: … }): Promise<SessionPayload>` — writes `role` on create and update; the no-write fast path applies only when `existing.role === role && !recordLogin`; returned payload carries `role`.
  - `export async function syncRole(userId: string, role: MidHubRole): Promise<void>` — `prisma.user.update({ where: { id }, data: { role } })`.

- [ ] **Step 1: Write failing tests in `lib/auth/agenthub.test.ts`**
  - `lookupAgentHubUser`: `200 { email, role: "admin" }` → `{ ok: true, email, role: "admin" }`; `role: "user"` → `role: "member"`; `role: "viewer"` → `{ ok: false, reason: "not_admin" }`; no role → `unreachable` (existing case, renamed function).
  - `signInFromAgentHub("a@x.com", "member")` on a new email → upsert `create.role === "member"`, payload `role === "member"`.
  - Existing admin row + `signInFromAgentHub(email, "member")` → `update.role === "member"`.
  - Existing member row + `signInFromAgentHub(email, "admin", { recordLogin: false })` → writes `role: "admin"` (does not take the fast path).
  - `syncRole("u1", "member")` → `prisma.user.update` called with `{ where: { id: "u1" }, data: { role: "member" } }`.
- [ ] **Step 2: Run** `npx vitest run lib/auth/agenthub.test.ts` — Expected: FAIL (`lookupAgentHubUser` not exported).
- [ ] **Step 3: Implement** the interfaces above in `lib/auth/agenthub.ts`; update the file-top and JSDoc comments ("only AgentHub admins" → admins and users).
- [ ] **Step 4: Update `app/api/auth/agenthub/route.ts`**: call `lookupAgentHubUser`, then `signInFromAgentHub(lookup.email, lookup.role)`; audit `auth.login` detail `{ via: "agenthub", role: session.role }`. In `route.test.ts`, rename the mock, add `role` to the ok lookups, and add: lookup `{ ok: true, email: "u@x.com", role: "member" }` → `signInFromAgentHub` called with `("u@x.com", "member")` and a 303 to the app.
- [ ] **Step 5: Update `lib/agent/auth.ts`**: `signInFromAgentHub(email, "admin", { recordLogin: false, onCreated })`; fix its test mock if it asserts arguments.
- [ ] **Step 6: Update `app/login/page.tsx` copy**:
  - `not_admin`: title `"No MidHub Access"`, body `"บัญชี AgentHub ที่เข้าสู่ระบบอยู่ไม่มีสิทธิ์ใช้ MidHub (MidHub เปิดให้ admin และ user ของ AgentHub) หากต้องใช้ MidHub ให้ติดต่อ admin ของ AgentHub"`
  - `locked` body: drop `"(แม้ยังเป็น admin ของ AgentHub)"`.
  - `GENERIC` body: `"MidHub ใช้บัญชีเดียวกับ AgentHub และเข้าสู่ระบบผ่าน AgentHub เท่านั้น"`.
- [ ] **Step 7: Run** `npx vitest run lib/auth app/api/auth lib/agent app/login` and `npx tsc --noEmit` — Expected: PASS (proxy.ts will not compile until Task 2 if it still imports the old name: rename the import there in this task, behaviour change comes in Task 2).
- [ ] **Step 8: Commit** `feat(auth): AgentHub users sign in as MidHub members`

### Task 2: Re-verify keeps the role in sync

**Files:**
- Modify: `proxy.ts:158-172` (re-verify block)
- Test: `proxy.test.ts`

**Interfaces:**
- Consumes: `lookupAgentHubUser`, `syncRole`, `MidHubRole` from Task 1.

- [ ] **Step 1: Write failing tests in `proxy.test.ts`** (re-verify path, token with `ahAt` older than `REVERIFY_SECONDS`, same email):
  - JWT role `admin`, lookup role `member` → `syncRole(userId, "member")` called once; the refreshed session cookie decodes to `role: "member"`; an `auth.role_changed` audit row with detail `{ from: "admin", to: "member" }`.
  - JWT role `member`, lookup role `admin` → `syncRole(userId, "admin")`, cookie role `admin`.
  - Same role → `syncRole` not called.
- [ ] **Step 2: Run** `npx vitest run proxy.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**: after the email check, if `lookup.role !== payload.role`, `await syncRole(payload.userId, lookup.role)`, `await recordAudit({ ...payload, role: lookup.role }, "auth.role_changed", undefined, { from: payload.role, to: lookup.role })`, and pass `{ ...payload, role: lookup.role, ahAt: now }` to `setSession`. Update the proxy's header comment ("AgentHub admin" → AgentHub user/admin).
- [ ] **Step 4: Run** `npx vitest run proxy.test.ts proxy.redirects.test.ts` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): re-verify syncs the AgentHub role`

### Task 3: Admin-only API guards and the access matrix

**Files:**
- Modify: `lib/auth/helpers.ts` (add `assertAdmin`)
- Modify (switch `requireUser()` → `requireAdmin()`): `app/api/mids/route.ts` (POST only), `app/api/mids/import/route.ts`, `app/api/mids/name-check/route.ts`, `app/api/mids/[name]/route.ts` (PATCH; POST is its alias), `app/api/mids/[name]/config/route.ts` (PUT only), `app/api/mids/[name]/config/backups/route.ts`, `app/api/mids/[name]/config/backups/[id]/route.ts` (GET and POST), `app/api/jobs/[id]/cancel/route.ts`, `app/api/jobs/[id]/retry/route.ts`, `app/api/instances/route.ts` (GET and POST), `app/api/instances/test/route.ts`, `app/api/packages/route.ts`
- Modify: `app/api/mids/[name]/actions/route.ts` (fixOwnership)
- Create: `app/api/access-matrix.test.ts`
- Modify tests whose `vi.mock("@/lib/auth/helpers")` lacks `requireAdmin` for the routes above (e.g. `app/api/mids/route.test.ts`, `app/api/mids/[name]/actions/route.test.ts`, instances/config/jobs/packages tests).

**Interfaces:**
- Produces: `export function assertAdmin(user: SessionPayload): void` — throws the same 403 Response as `requireAdmin`; `requireAdmin` becomes `requireUser()` + `assertAdmin`.

- [ ] **Step 1: Write the failing matrix test `app/api/access-matrix.test.ts`**
  - Walk `app/api/**/route.ts` with `fs`, skipping `app/api/agent/` and `app/api/auth/` (own authentication; say so in a comment). For each file import the module and collect exported keys among `GET HEAD POST PUT PATCH DELETE`.
  - `ACCESS: Record<string, "member" | "admin">` keyed `"<dir relative to app/api> <METHOD>"`, exactly the spec's table, e.g. `"mids GET": "member"`, `"mids POST": "admin"`, `"mids/[name] POST": "admin"`, `"mids/[name]/actions POST": "member"`, `"mids/[name]/files/zip HEAD": "member"`, `"host GET": "member"`, `"admin/users/[id] PATCH": "admin"`.
  - Test "every route method is classified": the collected set equals `Object.keys(ACCESS)` (missing and stale entries both fail, listing them).
  - Test "members get 403 on admin routes": mock `@/lib/auth/helpers` so `requireUser` resolves `{ userId: "m1", email: "m@x.com", role: "member", ahAt: 0 }` and `requireAdmin`/`assertAdmin` use the real 403 logic against that user; for every `admin` entry call the handler with `new Request("http://x/", { method, body: m === "GET" || m === "HEAD" ? undefined : "{}" })` and `{ params: Promise.resolve({ name: "m1", id: "x" }) }`; expect status 403 and `json().code === "forbidden"`. Mock `@/lib/db/client` and `@/lib/helper/client` with functions that throw, so a handler that reaches them before the guard fails loudly.
- [ ] **Step 2: Run** `npx vitest run app/api/access-matrix.test.ts` — Expected: FAIL (admin entries currently answer non-403).
- [ ] **Step 3: Add the actions-route test** in `app/api/mids/[name]/actions/route.test.ts`: member + `{ action: "fixOwnership" }` → 403 `forbidden`, helper not called; member + `{ action: "start" }` → proceeds as today. Run it — Expected: FAIL.
- [ ] **Step 4: Implement** `assertAdmin`, switch the listed routes to `requireAdmin()`, and in the actions route call `assertAdmin(user)` when `action === "fixOwnership"` (after body validation, before `assertSettled`).
- [ ] **Step 5: Fix the helper mocks** in the existing route tests so they export `requireAdmin` (admin user) alongside `requireUser`.
- [ ] **Step 6: Run** `npm test` and `npx tsc --noEmit` — Expected: PASS.
- [ ] **Step 7: Commit** `feat(api): admin-only guards for member access, with an access-matrix test`

### Task 4: Member UI and release notes

**Files:**
- Modify: `components/DashboardToolbar.tsx`, `components/Dashboard.tsx`, `components/MidPanel.tsx`, `components/OverviewTab.tsx`, `components/ConfigTab.tsx`
- Create: `lib/ui/messages.ts` (move `NEED_ADMIN = "ต้องเป็น Admin"` out of `MidPanel.tsx`)
- Modify: `CHANGELOG.md`
- Test: `components/DashboardToolbar.test.tsx`, `components/MidPanel.test.tsx`, `components/OverviewTab.test.tsx`, create `components/ConfigTab.test.tsx`

**Interfaces:**
- Consumes: member/admin API split from Task 3.
- Already in place, no change: `NavLinks` hides "Admin" for members and every admin page calls `adminPageUser()` (`lib/auth/page.ts`), which redirects a member to `/?notice=forbidden`; Uninstall is already disabled with `NEED_ADMIN`.
- Produces (props): `DashboardToolbar({ …, canManage: boolean })`; `OverviewTab({ …, isAdmin: boolean })`; `ConfigTab({ …, readOnly: boolean })`.

- [ ] **Step 1: Write failing component tests**
  - DashboardToolbar `canManage={false}`: no "Import MID Server" and no create button; `true`: both present.
  - MidPanel `isAdmin={false}`: actions menu has no "Repair Permissions"; Start/Stop/Restart still enabled for an installed MID; `isAdmin={true}`: "Repair Permissions" present.
  - OverviewTab `isAdmin={false}`: AgentHub Access switch disabled with reason `"ต้องเป็น Admin"`.
  - ConfigTab `readOnly`: `apiFetch` called for `/mids/<name>/config` and never for a URL containing `/backups`; no "Save" button; form inputs disabled; text `"อ่านได้อย่างเดียว — แก้ config ได้เฉพาะ admin"` visible. `readOnly={false}`: Save present, backups fetched (current behaviour).
- [ ] **Step 2: Run** `npx vitest run components` — Expected: FAIL.
- [ ] **Step 3: Implement**: Dashboard passes `canManage={isAdmin}`; MidPanel drops the Repair Permissions item when `!isAdmin` and passes `isAdmin` / `readOnly={!isAdmin}` down; OverviewTab uses `disabledReason={!isAdmin ? NEED_ADMIN : busyReason}`; ConfigTab with `readOnly` skips the backups load and section, disables inputs, renders the raw editor with Monaco `readOnly: true`, hides Save buttons, shows the note.
- [ ] **Step 4: Add CHANGELOG entry** in the existing style: release name `v0.5 — Shared Access` / `v0.5.0 — Member Role` in the names list, and a section: AgentHub users can sign in as members (logs, files, start/stop/restart, read-only config); create/import/uninstall, config save, backups, Repair Permissions, AgentHub Access, Instances and Admin pages stay admin-only; AgentHub role changes apply within 5 minutes.
- [ ] **Step 5: Run** `npm test`, `npx tsc --noEmit`, `npx eslint .` — Expected: PASS.
- [ ] **Step 6: Commit** `feat(ui): member view hides admin controls; config tab read-only` and `chore(release): v0.5.0 changelog (member access)`
