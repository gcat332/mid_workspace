# MidHub — member access (AgentHub users)

Date: 2026-11-27 · Status: approved by the user (per-route guards; members see all MIDs; config read-only)

## Intent

Today only AgentHub **admins** can sign in to MidHub. The user wants ordinary AgentHub users to come in too, to
work on the MID servers day to day — read logs, manage files, start/stop/restart — without being able to create
or remove MIDs or touch the system settings. A request/approve (booking) flow was considered and dropped as too
big; it is out of scope.

## Goals

- AgentHub role `user` can sign in; MidHub stores them as role `member`.
- Members see **every** MID (the user's choice; no per-MID assignment).
- Members can: view the MID list and a MID's overview, read logs, use the File Explorer (same rules as
  admins), start / stop / restart, and view the Config tab **read-only** (masked, as admins see it today).
- Everything else stays admin-only, enforced by the API (not only by hiding UI).

## Non-goals

- No request/approve, booking, time windows or per-MID ownership.
- ~~No change to the Agent API~~ Amended 2026-11-27 (v0.5.1): the Agent API (`/api/agent/*`) accepts AgentHub `user` actors as members too, with the same role mapping as sign-in.
- No festival-theme work (parked).

## Anti-goals

- A member reaching an admin action through a direct API call because only the button was hidden.
- A member seeing an unmasked credential (instance password, proxy password, vault values).
- A demoted AgentHub admin keeping admin rights in MidHub beyond the next re-verify.

## Approaches considered

1. **Per-route guards + an access-matrix test (chosen).** Admin-only routes call `requireAdmin()` (exists in
   `lib/auth/helpers.ts`, reads the role live from the DB); member routes keep `requireUser()`. A test walks
   every `app/api/**/route.ts` and every exported method and asserts it is listed in one access table and that a
   member gets 403 on the admin rows — a new route that is not classified fails the build.
2. **Central allowlist in `proxy.ts`.** Default-deny is attractive, but the proxy sees only the JWT role (stale
   after a demotion), its matcher skips some paths by design ("never rely on the proxy there"), and several
   routes mix member and admin methods. Rejected.

## Access table

| Route | Member | Admin only |
|---|---|---|
| `GET /api/mids`, `GET /api/mids/[name]` | ✓ | |
| `POST /api/mids`, `POST /api/mids/import`, `GET /api/mids/name-check` | | ✓ |
| `DELETE /api/mids/[name]` (already admin), `PATCH`/`POST /api/mids/[name]` (agentAccess) | | ✓ |
| `POST /api/mids/[name]/actions` — `start` `stop` `restart` | ✓ | |
| `POST /api/mids/[name]/actions` — `fixOwnership` | | ✓ |
| `GET /api/mids/[name]/logs` | ✓ | |
| `/api/mids/[name]/files` (GET PUT POST DELETE), `files/download`, `files/zip` (GET HEAD) | ✓ | |
| `GET /api/mids/[name]/config` (masked) | ✓ | |
| `PUT /api/mids/[name]/config` | | ✓ |
| `/api/mids/[name]/config/backups`, `backups/[id]` (GET, POST rollback) | | ✓ |
| `GET /api/host` | ✓ | |
| `GET /api/jobs/[id]`, `GET /api/jobs/[id]/events` | ✓ | |
| `POST /api/jobs/[id]/cancel`, `POST /api/jobs/[id]/retry` | | ✓ |
| `/api/instances` (all methods), `/api/instances/test`, `/api/instances/[id]` | | ✓ |
| `GET /api/packages` | | ✓ |
| `/api/admin/*` (already admin) | | ✓ |
| `/api/auth/*` | unchanged | |

Note: several rows above currently use `requireUser()` (instances POST/test, config PUT, agentAccess, jobs
cancel/retry, import, create). That was harmless while everyone was an admin; this change closes them.

## Sign-in and role sync

- `lookupAgentHubAdmin` becomes a lookup that returns `{ email, role }`: AgentHub `admin` → `admin`,
  AgentHub `user` → `member`, any other role → refused (existing `not_admin` reason; the access page text
  changes to "no MidHub access for this AgentHub role").
- `signInFromAgentHub` upserts the user with the role AgentHub reported (today it always writes `admin`).
- The proxy re-verify (every `REVERIFY_SECONDS`) writes the role back to the `User` row when it changed, so a
  promotion or demotion in AgentHub takes effect within that window; route guards read the DB role live.
- AgentHub is the only source of truth for roles; MidHub has no role editor (the Users page has none today).

## UI

- Admin-only nav items (Instances, Users, IP allowlist, Audit) hidden for members; their pages redirect a
  member to the dashboard (page-level guard in `lib/auth/page.ts`).
- Dashboard: no Create / Import buttons; MID actions menu without Delete/Uninstall and Fix ownership.
- Config tab: fields disabled, no Save, no backups/rollback section; a one-line note "read-only for members".
- AgentHub Access switch: shown as a read-only state, not toggleable.
- The client learns the role from `GET /api/auth/me` (or the server-rendered session) — builder's choice.

## Audit

Member actions are already recorded with their own email by `recordAudit(user, …)`; nothing new needed. Sign-in
audit rows should record the role.

## Testing

- Access-matrix test (above), including `fixOwnership` refused for a member while `start` is allowed.
- Sign-in: `user` → member session; `admin` → admin; other role → refused.
- Re-verify demotes admin → member and promotes member → admin in the DB.
- UI tests for hidden controls and the read-only Config tab.

## Left to the builder

- Exact shape of the role-aware lookup function and its rename.
- Whether the client reads the role from `/api/auth/me` or a server-rendered prop.
- CHANGELOG entry and version bump following the existing release style.
