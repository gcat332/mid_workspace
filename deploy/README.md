# MidHub deployment runbook

Layout on the host: web app `bsm-midhub.service` (user `bsmmidhub`, 127.0.0.1:3100, basePath `/midhub`),
root helper `bsm-midhub-helper.service` (socket `/run/midhub/helper.sock`, 0660 root:bsmmidhub).
Two ways in: `https://10.4.150.142/midhub` through Caddy (section 4), and `https://dev-agenthub.mfec.co.th/midhub`
through the corporate F5 and AgentHub's /midhub proxy route, which does NOT pass through Caddy (section 10). The installer renders unit templates with the real repo path (`APP_DIR`, default =
the repo root containing `deploy/`; override: `sudo APP_DIR=/path deploy/install.sh` or pass as arg 1).
`install.sh` never touches `bsm-agenthub` or Caddy.

## Deploy

`scripts/deploy.sh` is the one-command pipeline (same shape as AgentHub's): run it as root from the checkout.
It runs the app steps as `bsmmidhub` (`sudo -u bsmmidhub -H`) from `APP_DIR` (default `/home/bsmmidhub/midhub`):
`git pull --ff-only` -> `npm ci` (keeps devDependencies; `.npmrc` carries legacy-peer-deps) -> `npx prisma generate`
-> `npm run build` (= `scripts/build.sh`: `next build` + `npm run helper:build`)
-> `deploy/install.sh` (root-owned helper copy, rendered units; it prints `midhub-install: changed=0|1` and
restarts `bsm-midhub-helper` itself only when the helper copy or a unit changed) -> `systemctl restart bsm-midhub`
(the unit's `ExecStartPre` runs `prisma migrate deploy` with the app stopped; running it beside the live app
fails with "database is locked") -> 60 s health check on `/midhub/login`. It never touches Caddy or `bsm-agenthub`.

**First deploy** (new host): do sections 1-2 once by hand (clone as `bsmmidhub`, create `.env.local`; `/opt/midhub/db`
must exist before the first migrate - create it as `bsmmidhub` 0750 or run `sudo deploy/install.sh` once after a
build), then add the Caddy block (section 4) and verify (section 5). `deploy.sh` needs the checkout and
`.env.local` to exist and aborts otherwise.

**Updates**: just re-run it.

    sudo APP_DIR=/home/bsmmidhub/midhub /home/bsmmidhub/midhub/scripts/deploy.sh

Then run the go-live gates (PASS/FAIL/MANUAL, exit 1 on any FAIL; never prints secrets):

    sudo APP_DIR=/home/bsmmidhub/midhub deploy/golive-gates.sh

It checks: both services active, helper socket `root:bsmmidhub 0660`, helper code root-owned and not group/world
writable, `fs.protected_hardlinks=1`, SQLite `journal_mode=wal`, `better-sqlite3` under the service Node,
`/midhub/login` on loopback, `/midhub` + `/midhub/login` via both Caddy sites (`https://10.4.150.142` with
`-k`, and Caddy's `http://dev-agenthub.mfec.co.th` site resolved to loopback; real domain traffic does not use that
site any more, see section 10), `/midhub/api/agent/mids` (also `%61gent`) = 404 via Caddy, loopback agent API
without the secret refused, AgentHub `/` still 200/307, `MIDHUB_AGENT_SECRET` absent or >= 32 chars, `.env.local`
mode 0600, AgentHub's listener owner, and (Gate 14) the domain path straight at AgentHub's :3000 with
`Host: dev-agenthub.mfec.co.th`: `/midhub/login` = 200 and every agent-path variant of section 10 refused (404, or 401/403 from MidHub; MANUAL
"AgentHub proxy not deployed yet" while login and all variants are 404; FAIL on any 2xx, or on a redirect whose final
status is 2xx). MANUAL: an AgentHub admin can open /midhub on both entries and save something,
SSE streams through the domain, Python in a MID and the Python page end to end (section 11), spike MID validated in the instance.

## 1. Build (as bsmmidhub, in APP_DIR)

Deploy from a checkout OWNED BY bsmmidhub, e.g. as bsmmidhub:
`git clone <repo> /home/bsmmidhub/midhub && cd /home/bsmmidhub/midhub` and build there. (The
`mid_workspace` directory is a dev checkout owned by another user; `install.sh` refuses to install if
bsmmidhub cannot read the repo, write `.next`, or execute node/prisma.)

    npm ci --legacy-peer-deps      # or plain `npm ci` if .npmrc carries legacy-peer-deps
    npx prisma generate            # no postinstall hook; deploy.sh does this too
    npm run build                  # scripts/build.sh: next build + helper build (helper/dist/helper/main.js)
    # migrations are applied by the unit's ExecStartPre; to pre-check: npx prisma migrate deploy

## 2. Create .env.local (APP_DIR/.env.local, mode 600)

systemd's EnvironmentFile does NOT support inline comments: keep comments on their own lines.
The SQLite DB lives outside the repo, in `/opt/midhub/db` (created by install.sh as bsmmidhub 0750;
if you want to run `prisma migrate deploy` before install.sh, create it yourself first).

    cat > .env.local <<ENV
    DATABASE_URL=file:/opt/midhub/db/midhub.db
    JWT_SECRET=$(openssl rand -base64 48)
    MIDHUB_VAULT_KEY=$(openssl rand -base64 32)
    MIDHUB_ROOT=/opt/midhub
    MIDHUB_MAX_RUNNING=4
    AGENTHUB_URL=http://127.0.0.1:3000
    AGENTHUB_SERVICE_USER=bsmagenthub
    ENV
    chmod 600 .env.local

An absolute `file:` path resolves identically for the app and for `prisma migrate`. `JWT_SECRET` must
be >= 32 chars; `MIDHUB_VAULT_KEY` is base64 of exactly 32 bytes (losing it makes stored instance
passwords unrecoverable - back it up). `AGENTHUB_URL` (default `http://127.0.0.1:3000`) is where MidHub asks
AgentHub who is signed in; it must be a loopback `http://` URL with a port. Anything else is logged at start
(`[boot] env failed: ...` in `journalctl -u bsm-midhub`) and every sign-in then fails with a 500 carrying that message.
`AGENTHUB_SERVICE_USER` (default `bsmagenthub`) is the account AgentHub runs as. Port 3000 is unprivileged, so
while AgentHub is down any local account could listen there, answer "admin" and collect the forwarded AgentHub
cookies. Before every lookup MidHub therefore reads `/proc/net/tcp` and `/proc/net/tcp6` and requires that every
TCP listener on AgentHub's port (on the URL's loopback address or a wildcard such as `*:3000`) is owned by this
account, and that there is at least one. Otherwise it does not send the cookie, logs
`[agenthub] not asking AgentHub (treated as unreachable): listener on :3000 not owned by bsmagenthub (...)` and shows
"AgentHub unreachable". A name that is not in `/etc/passwd` is a configuration error (logged at start as
`[boot] AGENTHUB_SERVICE_USER failed: ...`; sign-ins then fail with a 500). `AGENTHUB_SERVICE_USER=none` turns the
check off: for development only, never in production. Check by hand: `ss -ltnpe 'sport = :3000'` (the `uid:` field)
or golive gate 13.
`ADMIN_EMAIL`, `ADMIN_PASSWORD` and `PUBLIC_URL` are no longer used; if an older `.env.local` still has them they
are ignored (remove them when convenient).

### Who can sign in

**AgentHub admins** (MidHub role admin) and **AgentHub users** (MidHub role member: MID list, logs, files,
start/stop/restart, read-only config), through their AgentHub session; any other AgentHub role is refused. MidHub
has no login form, passwords, SSO or user management of its own. Opening `/midhub` without a MidHub session sends the browser to
`/midhub/api/auth/agenthub`, which asks AgentHub (`GET $AGENTHUB_URL/api/auth/me` with the browser's AgentHub
`session` cookie, over loopback) and either signs the person in with that role (the user row is created on first sign-in) or shows
the access page `/midhub/login` with the reason (not signed in to AgentHub / no MidHub access for that AgentHub role /
AgentHub unreachable / locked in MidHub) and a link to AgentHub's `/login`. Every 5 minutes a session is re-checked with
AgentHub: someone who signed out of AgentHub loses MidHub on the next request, and a role changed in AgentHub
(admin <-> user) is written to MidHub at that check. If AgentHub is down, MidHub cannot
be used (fail closed). Logging out of MidHub clears only MidHub's cookie.

**Demoting an admin - current limitation.** Until the AgentHub change "Task 0: `/api/auth/me` reflects the DB"
(`docs/superpowers/plans/2026-11-18-agenthub-midhub-patch.md`) is applied, AgentHub's `/api/auth/me` reports the role
stored in the person's AgentHub session, not the database. Demoting (or deleting/locking) an AgentHub admin then
removes MidHub access only when their AgentHub session ends: up to 4 h after their last AgentHub activity, and longer
while they keep using AgentHub. **To cut access immediately, also lock them on MidHub's Users page** (Admin ->
ผู้ใช้). Once that AgentHub change is in, the 5-minute re-check is effective.

**4 h idle.** MidHub's checks do not extend the AgentHub session (its cookie lasts 4 h from the last AgentHub
request). An admin who works only in MidHub must use AgentHub at least every 4 h, or MidHub will ask them to sign
in again ("ยังไม่ได้เข้าสู่ระบบ AgentHub").

## 3. Install units (root)

    sudo deploy/install.sh

Aborts if `fs.protected_hardlinks != 1`, `/usr/bin/unzip`, `/usr/bin/zipinfo` or `/usr/bin/tar` is missing (Phase 2 jobs need them), or the helper build / `.next` / `.env.local` is missing.
Creates group `midhub`, system user `midsvc`, adds `bsmmidhub` to `midhub`, `/opt/midhub/{mids,packages,archive,db,jobs}` (`jobs` = install/clone/uninstall journals, bsmmidhub 0750),
copies the helper build (`helper/dist`, regular `.js` files only) to `/usr/local/lib/midhub-helper` owned by
root:root (dirs 0755, files 0644) - the root helper unit runs ONLY that copy, never the app-writable checkout -
installs both units, `daemon-reload`, `enable --now`. If a unit file or the helper copy changed, or `bsmmidhub`
was newly added to `midhub`, it runs `systemctl try-restart` on both services.

The web app unit can write only `APP_DIR/.next` and `/opt/midhub` (`ReadWritePaths`); the rest of the
checkout is read-only to the running app.

Note: the `phase2_jobs` migration redefines the `Job` table and needs it empty (Phase 1 never wrote jobs); a dev DB with job rows must be reset.

## 4. Caddy

Back up and edit `/etc/caddy/Caddyfile` by hand. Add the `@midhub path /midhub /midhub/*` + `handle @midhub` block from
`deploy/Caddyfile.midhub` to every Caddy site block that proxies AgentHub: `https://10.4.150.142`, and the
`http://dev-agenthub.mfec.co.th` block while it is still in the Caddyfile (`/midhub` itself is the canonical URL,
so the matcher lists both). Browsers on `https://dev-agenthub.mfec.co.th` do not reach Caddy at all: the F5 sends
them straight to AgentHub on :3000 (section 10). Because AgentHub's sites use a site-level `reverse_proxy`, the `handle` blocks take
precedence for /midhub; AgentHub's own traffic is unchanged.

The block also contains `@midhubAgent path /midhub/api/agent /midhub/api/agent/*` + `respond @midhubAgent 404` as the
FIRST lines inside `handle @midhub`. This is mandatory (see section 9): never expose the AgentHub API through Caddy, and
keep it inside the handle (a top-level `respond` is ordered after the sibling `handle` and would never run).

Body limits are enforced by Caddy before the app sees (and authenticates) a request: only the upload
endpoint `^/midhub/api/mids/<name>/files$` may send up to 51 MiB; everything else under /midhub is capped at
1 MiB (config files are edited as JSON, so a config file close to the app's 1 MB save limit can hit this cap
first - real config.xml files are far smaller). Sizes are written in MiB on purpose: Caddy reads `MB` as
10^6 bytes. The app itself accepts one upload at a time and runs with `MemoryMax=1G`.

Upload limit, two options:

- (b) DEFAULT: leave AgentHub untouched. Its site-level `request_body { max_size 50MB }` (10^6 bytes) runs
  before `handle`, so the effective MidHub upload limit is about 47.6 MiB (Caddy returns 413 for larger
  bodies). The UI says "ไม่เกิน 50 MB".
- (a) OPTIONAL, to allow a full 50 MiB file: wrap AgentHub's proxying in a trailing `handle { }`
  (back up first, then `caddy validate`):

        https://10.4.150.142 {
            tls internal
            @midhub path /midhub /midhub/*
            handle @midhub {
                @midhubAgent path /midhub/api/agent /midhub/api/agent/*
                respond @midhubAgent 404
                @midhubUpload path_regexp ^/midhub/api/mids/[^/]+/files$
                @midhubOther not path_regexp ^/midhub/api/mids/[^/]+/files$
                request_body @midhubUpload {
                    max_size 51MiB
                }
                request_body @midhubOther {
                    max_size 1MiB
                }
                reverse_proxy 127.0.0.1:3100 {
                    header_up X-Forwarded-For {client_ip}
                    flush_interval -1
                }
            }
            handle {
                reverse_proxy 127.0.0.1:3000 {
                    header_up X-Forwarded-For {client_ip}
                }
                request_body {
                    max_size 50MB
                }
            }
            encode gzip
            log
        }

Then:

    caddy validate --config /etc/caddy/Caddyfile
    sudo systemctl reload caddy

`flush_interval -1` keeps the live log tail (SSE) unbuffered.

## 5. Verify

- `systemctl is-active bsm-midhub bsm-midhub-helper` -> `active active`
- `https://<host>/midhub` signed out of AgentHub shows the access page ("ยังไม่ได้เข้าสู่ระบบ AgentHub")
- Sign in to AgentHub at `https://<host>/login` as an admin, then open `/midhub`: you are in (no second login).
  A non-admin AgentHub account gets "ไม่ใช่ admin ของ AgentHub" instead
- Import `spike1`; Stop -> Start -> Restart work
- Starting a 5th MID is refused
- Config edit + rollback works
- Upload into `agent/extlib` works; into `agent/bin` is refused
- Log tab streams. Also check SSE through Caddy (with `encode gzip` in the site, events must arrive
  incrementally, not in one burst at the end):
  `curl -sN -H "Cookie: midhub_session=<token>" "https://<host>/midhub/api/mids/<name>/logs?file=main"`
  (`file=wrapper` for the wrapper log; take `<token>` from the browser's `midhub_session` cookie); lines
  should appear as the log grows.
- `journalctl -u bsm-midhub -u bsm-midhub-helper -n 50` is clean

### Locked out?

There are no passwords to get wrong. An admin can lock a user under Admin -> ผู้ใช้ (that person then cannot use
MidHub even while still an AgentHub admin or user) and unlock them there; a lock lasts until unlocked. Admins cannot lock
themselves. Break-glass if every admin is locked, as `bsmmidhub` in APP_DIR:
`echo 'UPDATE "User" SET "lockedAt" = NULL;' | DATABASE_URL=file:/opt/midhub/db/midhub.db npx prisma db execute --stdin`. To take someone's access away for good, lock them here and remove or downgrade their account in AgentHub (see the limitation under "Who can sign in").

## 6. Sign-in via AgentHub

Nothing to configure beyond `AGENTHUB_URL`. The upgrade from the old local login (migration
`agenthub_sso_clear_password_locks`) clears old password locks once; existing MidHub sessions become invalid and
users simply open `/midhub` again while signed in to AgentHub. Stored passwords are no longer used. The old SSO
settings (IdP), including the client secret the old page stored in plaintext, are deleted by migration
`agenthub_sso_delete_idp_config`; if an IdP client was ever configured for MidHub, also delete or rotate it in the IdP.

## 7. Updating

    git pull && npm ci --legacy-peer-deps && npm run build && npm run helper:build
    sudo deploy/install.sh        # re-copies the helper build to /usr/local/lib/midhub-helper (root-owned)
    sudo systemctl restart bsm-midhub
Always re-run `install.sh` after `npm run helper:build`: restarting `bsm-midhub-helper` alone keeps running the
old root-owned copy (on purpose - the helper never runs code from the app checkout). `install.sh` restarts the
helper itself when the copy changed. Restarting the helper does not stop running MIDs (they are their own units).

### Phase 2 upgrade notes (Phase 1 -> Phase 2 lifecycle jobs)

- Re-run `scripts/deploy.sh`: `install.sh` now also requires `/usr/bin/unzip`, `/usr/bin/zipinfo`, `/usr/bin/tar` and creates
  `/opt/midhub/jobs` (job journals, bsmmidhub 0750) and `/opt/midhub/staging` (private extraction area, bsmmidhub 0700; must be
  on the same filesystem as `/opt/midhub/mids`, otherwise extract fails with EXDEV).
- The `phase2_jobs` migration needs an empty `Job` table (see section 3).
- Installs download the MID package (~488 MB) from `install.service-now.com:443` into `/opt/midhub/packages`; keep ~3 GB
  free per install. The instance credentials must be able to read `sys_properties` `glide.war` for the buildstamp; if they
  cannot, set the buildstamp by hand in Admin > Instances.
- Set MID user/password on instances created by an import (they have none) before installing.
- Package cache GC keeps the package of a MID that has no `version` (imported MIDs) via the cached `Instance.buildstamp` of its
  instance. Keep the instance's buildstamp set (Admin > Instances) or its package is re-downloaded on the next install.
- MID units now use `Restart=always` + `RestartSec=10` (and `StartLimitBurst=5` in 10 min), so the MID's own restart after the
  instance's first property sync (the wrapper exits 0) no longer leaves it stopped. An explicit Stop (`systemctl stop`) is still
  respected. **Existing MID units keep the old `Restart=on-failure` until re-rendered.** Re-rendering happens on the next heap
  change saved in `wrapper-override.conf` (config-service calls `installUnit`) or when the MID is reinstalled. To re-render
  one now without touching the MID's data: in the MID's config editor, save `wrapper-override.conf` with a changed
  `wrapper.java.maxmemory` and then restore the value (two saves; the second restart is yours to choose), or install a fresh
  MID. No migration touches running MIDs; `systemctl daemon-reload` is done by the helper. Until then a new/old MID that
  stops itself after its first connect needs one manual Start.
- ServiceNow auto-upgrade (`ExitType=cgroup`): when the instance upgrades a MID, the old wrapper (the unit's main process) exits 0
  and the upgraded MID runs on as a daemon in the same cgroup. With systemd's default `ExitType=main` the unit then sat in
  `deactivating (stop-sigterm)` for 90 s and SIGKILLed the new MID before restarting it. `deploy/install.sh` installs the drop-in
  `/etc/systemd/system/midhub-mid-.service.d/20-exit-type.conf` (`ExitType=cgroup`, needs systemd 250+): the unit stays active
  until its last process exits, then `Restart=always` applies; `systemctl stop` still kills every process. It applies to running
  MIDs at the daemon-reload, no restart. Check: `systemctl show -p ExitType midhub-mid-<name>` prints `ExitType=cgroup`
  (also gate 15 of `deploy/golive-gates.sh`). While the upgraded MID runs as that daemon, `MainPID` is 0, so MidHub shows no PID.
- Start limit (`start-limit-hit`): `StartLimitBurst=5` / `StartLimitIntervalSec=600` stop systemd's automatic restarts when a MID
  crashes 5 times in 10 minutes (crash loop); the unit is then `failed` with `Result: start-limit-hit`. The helper runs
  `systemctl reset-failed <unit>` before every Start/Restart (UI, AgentHub, install job) and in `removeUnit`, so manual and
  AgentHub starts never count against the limit. If a MID shows as failed with this result: read its log (Log tab, or
  `journalctl -u midhub-mid-<name> -n 100`), fix the cause, then press Start once in MidHub (or AgentHub calls `restart` once).
  The UI/API message for this case says the MID is in a crash loop. By hand: `sudo systemctl reset-failed midhub-mid-<name>`
  followed by a Start in MidHub.
- Known limitation (log retention): MidHub writes `com.service_now.mid.logging.MIDLogFileHandler.count` (and `SecurityLogFileHandler.count`)
  into `agent/properties/glide.properties`, but the instance's MID Server properties override them on first connect (the MID logs
  `Changed properties saved to MID glide.properties file: [...MIDLogFileHandler.count=10]`). To keep 3 files, set the MID Server
  property for that setting (`com.service_now.mid.logging.MIDLogFileHandler.count`, plus the `mid.log.file.count` property if your
  instance uses it) in the instance. `wrapper.logfile.maxfiles` and the security log count are not overridden.

### Cloning a MID and `agent/extlib`

On every start, ServiceNow's `FileSync:ecc_agent_jar` deletes each jar in `agent/extlib` that is not registered in the instance as a
MID Server JAR File (`ecc_agent_jar`). Jars copied by a MID clone, or uploaded through the Files tab or AgentHub, vanish at the next
start unless they are registered there.

## 8. Rollback / uninstall

    sudo systemctl disable --now bsm-midhub bsm-midhub-helper
    sudo rm /etc/systemd/system/bsm-midhub.service /etc/systemd/system/bsm-midhub-helper.service
    sudo rm -rf /usr/local/lib/midhub-helper
    sudo systemctl daemon-reload
    # remove the handle /midhub/* block from /etc/caddy/Caddyfile (restore backup), validate, reload caddy
    # MID units: sudo systemctl disable --now 'midhub-mid-*' ; rm /etc/systemd/system/midhub-mid-*.service
    # Data (only if intended): /opt/midhub, the SQLite DB, then `userdel midsvc; groupdel midhub`

`deploy/midhub-mid.service.example` shows what the helper generates per MID (values confirmed by the Phase 0 spike, see
`docs/spike-mid-linux.md`).

Heap changes rewrite the unit: saving a new RAM (heap) value in the config tab makes the helper regenerate
`/etc/systemd/system/midhub-mid-<name>.service` from MidHub's template (`helper/unit-template.ts`). A unit you
hand-edited on the host (e.g. during the spike) is overwritten - port such edits into the template first.

Note: `/opt/midhub/mids` is `2770 midsvc:midhub` (no access for others; config.xml holds a plaintext password until the MID first starts). Hosts installed earlier need `sudo chmod 2770 /opt/midhub/mids`.

## 9. AgentHub integration (optional)

Lets BSM AgentHub (same host, port 3000) call `/midhub/api/agent/*` server-to-server over loopback so the Java agent
can edit MID files from a session. API reference: `docs/agent-api.md`.

1. Generate one secret and use the SAME value on both sides (never print it into logs, prompts or chat):

        openssl rand -base64 48

2. MidHub: add `MIDHUB_AGENT_SECRET=<secret>` to `APP_DIR/.env.local` (>= 32 chars; unset = the API answers 404, feature off),
   then `sudo systemctl restart bsm-midhub`.
3. AgentHub (server env, never in `agentEnv()`): `MIDHUB_AGENT_SECRET=<same secret>` and
   `MIDHUB_URL=http://127.0.0.1:3100/midhub`, then restart AgentHub (done by its owner, not by this runbook).
4. The 404 for `/midhub/api/agent` and `/midhub/api/agent/*` is MANDATORY on every way in: `@midhubAgent` +
   `respond @midhubAgent 404` from `deploy/Caddyfile.midhub` in every Caddy site that carries `handle @midhub`
   (section 4), and AgentHub's own 404 in its `/midhub` proxy route (section 10). The secret + loopback checks in
   the app are defense in depth only.
5. Host must not be rewritten to loopback: AgentHub calls `127.0.0.1:3100` directly so `Host` is genuinely loopback.
   Do not route this call through Caddy or AgentHub's /midhub proxy and do not add a `header_up Host 127.0.0.1` to make it
   pass; MidHub answers 403 `agent_auth` to any request whose Host or X-Forwarded-For/X-Real-IP/Forwarded is not
   loopback, or whose `X-Forwarded-Host` differs from `Host` (AgentHub's patch route must not send that header).
6. Per MID, a user switches "อนุญาตให้ AgentHub" on in the overview tab (default off).

Check from the host. Replace the email with **your own AgentHub admin email**: this call creates that email as a
MidHub admin if it is new (audit `user.created`) or keeps it one, and MidHub users cannot be deleted afterwards (only
locked), so never use a placeholder or someone else's address. Expect 200 JSON from the first command, 403 from the
second (same call plus a forwarding header), and 404 from the third:

    curl -s -H "X-MidHub-Agent-Secret: $MIDHUB_AGENT_SECRET" -H "X-MidHub-Actor-Email: <your-agenthub-admin-email>" \
      -H 'X-MidHub-Actor-Role: admin' -H "X-MidHub-Session-Id: check-1" http://127.0.0.1:3100/midhub/api/agent/mids
    curl -s -o /dev/null -w '%{http_code}\n' -H "X-MidHub-Agent-Secret: $MIDHUB_AGENT_SECRET" \
      -H "X-MidHub-Actor-Email: <your-agenthub-admin-email>" -H 'X-MidHub-Actor-Role: admin' \
      -H "X-MidHub-Session-Id: check-1" -H 'X-Forwarded-For: 1.2.3.4' http://127.0.0.1:3100/midhub/api/agent/mids
    curl -s -o /dev/null -w '%{http_code}\n' https://<host>/midhub/api/agent/mids      # must be 404 via Caddy

## 10. Domain path via AgentHub's /midhub proxy

`https://dev-agenthub.mfec.co.th/midhub` does not go through Caddy. Request flow:

    browser --https--> corporate F5 (TLS ends here; X-Forwarded-For, no X-Forwarded-Proto)
            --http--> AgentHub's Next server :3000   (firewalled to the F5 and localhost)
            --node:http--> MidHub 127.0.0.1:3100/midhub   (loopback only)

AgentHub serves `/midhub` with a hand-written route, not a `next.config` rewrite: `app/midhub/[[...path]]/route.ts` and
`lib/midhub/ui-proxy.ts` in its repo (read-only reference for this runbook; its owner maintains it). What it does, and
so what MidHub sees:

- **Host is the browser's, unchanged** (`dev-agenthub.mfec.co.th`), not 127.0.0.1:3100.
- Client headers pass through, including a client-sent `X-Forwarded-Host`, `X-Forwarded-For`, `X-Real-IP` and
  `Forwarded`; only hop-by-hop headers and **every `x-midhub-*` header are stripped**. Next's server also fills in any of
  `X-Forwarded-Host` (= Host), `X-Forwarded-For` (= the socket peer, i.e. the F5) and `X-Forwarded-Proto` that are missing.
- **`/midhub/api/agent` and `/midhub/api/agent/*` get a 404 in AgentHub**, decided on the decoded path segments
  (case-insensitive; empty and dot segments refused) and the upstream path is rebuilt from exactly those segments.
  `/midhub/api/agent%2Fmids` is a different single segment, is forwarded, and MidHub does not route it to the agent API.
- Bodies and SSE stream through; an absolute `Location` for the public host or the upstream is made relative.

What MidHub does with that shape:

- CSRF: unsafe API methods compare `Origin` with the first `X-Forwarded-Host` value, else `Host`. Here both are the
  browser's host, so `Origin: https://dev-agenthub.mfec.co.th` passes and any other origin is refused (`proxy.ts`). A
  browser cannot add `X-Forwarded-Host` to a cross-origin request without a CORS preflight, which MidHub never grants.
- Redirects are relative (`/midhub/...`, no scheme or host), so the browser stays on `https://dev-agenthub.mfec.co.th`
  although the F5 sends no `X-Forwarded-Proto` (`proxy.redirects.test.ts`). This relies on the unit's
  `next start -H 127.0.0.1 -p 3100` (`deploy/bsm-midhub.service`), which makes Next's request URL absolute.
- `midhub_session` is `Secure` in production from `NODE_ENV`, never from the request's scheme; `Path=/midhub`,
  host-only, so it is a separate cookie per entry (IP and domain).
- IP allowlist: MidHub checks the left-most `X-Forwarded-For` entry, which here is whatever the F5 delivers.
  **The allowlist therefore trusts the F5's `X-Forwarded-For`** and holds only if the F5 overwrites (not appends to) a
  client-sent value. See the MANUAL check in the gates (below).

**What protects the agent API on the domain path** (all four hold together; any one of the first, second and fourth
already closes the browser route):

1. AgentHub refuses `api/agent` (404, decoded segments).
2. AgentHub strips `x-midhub-*`, so the agent secret cannot be passed through the domain; MidHub then answers 401.
3. MidHub itself needs the secret AND an all-loopback `X-Forwarded-For` (plus loopback Host, `X-Real-IP`, `Forwarded`).
4. Port 3000 is firewalled to the F5 and localhost, so nobody can skip the F5.

MidHub's rule "refuse when `X-Forwarded-Host` differs from `Host`" (`lib/agent/auth.ts`) is defense in depth for a
real Next `rewrites()` only, where Host would become 127.0.0.1:3100 and `X-Forwarded-Host` the browser's host. It adds
nothing against the deployed proxy, which passes Host through (a client can send `Host: 127.0.0.1:3100` and get a
matching copy). MidHub's CSRF and agent checks also hold if AgentHub ever switches to a real rewrite.

AgentHub's side (its repo, its owner; MidHub's deploy never touches it): keep its `proxy.ts` matcher off `/midhub`
(MidHub does its own auth, CSRF and IP checks; AgentHub's gate would redirect MidHub pages to `/login` or buffer
uploads), and keep the `api/agent` refusal and the `x-midhub-*` stripping. The proxy sets no timeout, so SSE (log tail,
job progress; `: ping` every 15 s, `Cache-Control: no-transform`) stays open.

Variants Gate 14 probes (`curl --path-as-is -H 'Host: dev-agenthub.mfec.co.th' http://127.0.0.1:3000<path>`):

    /midhub/api/agent
    /midhub/api/agent/mids
    /midhub/api/%61gent/mids
    /midhub/api/Agent/mids
    //midhub/api/agent/mids
    /midhub//api/agent/mids
    /midhub/api/agent%2Fmids

Each must be refused: 404 (AgentHub's refusal), or 401/403 (reached MidHub, which has no agent route at that path or no
session), or a redirect (Next's 308 for a doubled slash) whose final status is one of those. Any 2xx fails. Check by hand:

    for p in /midhub/login /midhub/api/agent /midhub/api/agent/mids /midhub/api/%61gent/mids /midhub/api/Agent/mids \
             //midhub/api/agent/mids /midhub//api/agent/mids /midhub/api/agent%2Fmids; do
      printf '%-28s %s\n' "$p" "$(curl -s -o /dev/null --path-as-is -w '%{http_code}' -H 'Host: dev-agenthub.mfec.co.th' "http://127.0.0.1:3000$p")"
    done

Expected: `/midhub/login` 200 (MidHub's access page); the first six spellings 404 (308 for the doubled slashes);
`agent%2Fmids` 404, 401 or 403.

MANUAL (F5 `X-Forwarded-For`): from outside, send `X-Forwarded-For: 127.0.0.1` through the domain with a non-empty
MidHub IP allowlist; it must be blocked. If it isn't, the F5 appends instead of replacing; ask network to make it
overwrite.


## 11. Python for MIDs

MidHub gives every MID one shared Python environment, managed from the app (Python page) and installed from PyPI only.

`deploy/install.sh` creates (idempotent, never deletes the environment):

- the account `midpy` (`useradd -r -U -s /usr/sbin/nologin -d /nonexistent -M midpy`), deliberately **not** in group `midhub`;
- `/opt/midhub/python` (`midpy:midpy`, 0755): a venv made with `--system-site-packages`;
- `/opt/midhub/python-cache` (`midpy:midpy`, 0700): pip's HOME and cache;
- `/opt/midhub/pyjobs` (`root:<app user>`, 0750): run files and logs of pip jobs;
- the systemd drop-in `/etc/systemd/system/midhub-mid-.service.d/10-python.conf`, which puts `/opt/midhub/python/bin` first on
  `PATH` (keeping `/snap/bin`) and sets `VIRTUAL_ENV` for every `midhub-mid-<name>.service`.

Notes:

- Running MIDs pick Python up at their **next restart** (the drop-in is read when the unit starts).
- System libraries stay importable (`--system-site-packages`) and are updated by Ubuntu; MidHub lists and changes only packages inside the environment.
- Packages come from `https://pypi.org/simple` only. pip always runs as `midpy`, in its own transient systemd unit.
- A deploy that restarts the helper does **not** stop a running pip: it is a separate unit.
- `install.sh` needs `python3-venv` (`apt install python3-venv`) and fails early if it is missing.
- Gate 15 in `deploy/golive-gates.sh` checks ownership, that `midsvc` and the app user cannot write the environment, and the drop-in.
  MANUAL: on the Python page install `tomli-w` (succeeded and listed), Upgrade and Uninstall it, then Restore Previous brings it
  back and Restore Previous again removes it. Use a package Ubuntu does not ship: one that is already a system library
  (e.g. `six`) reports "already satisfied", is not listed, and cannot be uninstalled.

Inspecting and cleaning a pip run (each run is a transient unit `midhub-pip-<change id>-<step>.service`):

    systemctl status 'midhub-pip-*'        # running or finished pip units, with their result
    sudo systemctl reset-failed 'midhub-pip-*'   # forget failed units (MidHub also cleans up each run it finishes)
    sudo ls -lt /opt/midhub/pyjobs         # <run>.log = pip output (newest 100 kept), <run>.req = requirements fed to pip

A unit left `activating` keeps every new change refused as busy; `sudo systemctl stop midhub-pip-<run>.service` ends it
(the change then shows as failed).
