# Changelog — BSM MIDHub

Type tags: `[feature]` new capability · `[bug]` fix · `[style]` UI/visual only ·
`[security]` security/hardening · `[chore]` tooling/release. Newest first; versions
nest as major › minor › patch on the `/changelog` page.

## Release names

Friendly titles for each major/minor line, shown next to the version on the
`/changelog` page. Add a line here (`- v0.X.Y — Name`) when starting a new minor.

- v0.1 — Foundation
- v0.1.0 — MID Server Manager
- v0.2 — AgentHub Bridge
- v0.2.0 — Agent API
- v0.2.1 — AgentHub Sign-in
- v0.2.2 — Behind AgentHub Proxy
- v0.3 — Polish
- v0.4 — File Explorer
- v0.4.0 — Explorer-style Files
- v0.4.1 — RAM Limit
- v0.4.2 — Copy & Paste
- v0.5 — Shared Access
- v0.5.0 — Member Role
- v0.5.1 — Agent for Users
- v0.6 — Python
- v0.6.0 — Shared Python
- v0.6.1 — Clearer MID List
- v0.6.2 — Upgrade Aware
- v0.6.3 — Clean Upgrade Restart
- v0.6.4 — Grouped MID List

## v0.6.4 — `[style]`

**The MID list is grouped by state, and MidHub has new typefaces.**

- The groups are Needs Attention (Failed or Unknown), Working, Running and Stopped, each with its count; a MID moves to another group when its state changes
- Each row is two lines: name and memory (or what it is doing), then instance and uptime. Point at the uptime or the instance to see it in full
- A small icon after the name replaces the AgentHub label
- Text is set in Sarabun, and MID names, paths, versions and logs in Geist Mono
- Before, MidHub loaded no font and everyone saw their own system's
- The fonts come from MidHub itself, so nothing is fetched from another site
- The "BSM MIDHub" wordmark is as before

## v0.6.3 — `[bug]`

**A MID keeps running after ServiceNow upgrades it.**

- Before, systemd killed the upgraded MID about 90 seconds after the upgrade and started it again; MidHub showed Running meanwhile
- Applies to every MID, including ones already running, without a restart

## v0.6.2 — `[bug]`

**A MID that ServiceNow is upgrading now shows Upgrading, and cannot be started, stopped or restarted until it is done.**

- MidHub notices when ServiceNow upgrades a MID by itself; before, the MID kept showing Running the whole time
- While it upgrades, Start, Stop, Restart, Repair Permissions and config or file changes are turned off, with the reason shown
- AgentHub sees the MID as not ready until the upgrade ends

## v0.6.1 — `[feature]`

**The MID list shows each MID's status at a glance.**

- Each MID has a status icon whose colour and shape tell the state: Running (green ▶), Stopped (grey ■), Failed (red !), Starting or Installing (blue spinner), Unknown (dashed ?)
- The status word is always shown, with uptime and memory while running
- An install or uninstall shows its step (for example 3/7) with a progress bar
- Running is green in the MID header too
- Selecting a MID in the list opens it right away instead of waiting for the server

## v0.6.0 — `[feature]`

**MIDs can use Python with any library.**

- A shared Python environment is available to every MID as `python3` after a MID restart
- Admins install, upgrade, uninstall and restore packages on the Python page; members can see the list
- System libraries (Ubuntu) stay available to MIDs

## v0.5.1 — `[feature]`

**AgentHub users can use MIDs through the AgentHub agent too.**

- The agent of an AgentHub user (not only an admin) can list MIDs, read logs, manage files and restart a MID, as a member
- A MID still needs AgentHub Access turned on by an admin before any agent can use it

## v0.5.0 — `[feature]`

**AgentHub users can sign in as members.**

- Members can see the MID list, start, stop and restart a MID, read logs, use the Files tab and view the config (passwords stay masked, read-only)
- Create, import and uninstall MID, saving config, backups and rollback, Repair Permissions, AgentHub Access, Instances and the Admin pages stay admin-only, and those controls are hidden or disabled for members
- An AgentHub role change applies at the next re-verify, within 5 minutes

## v0.4.2 — `[feature]`

**Copy paths and paste files to upload.**

- Cmd/Ctrl+C copies the selected files' paths (one per line); the ⋯ menu has Copy Path on every row
- Cmd/Ctrl+V uploads files copied in Finder or Explorer into the selected folder (folders are skipped with a note)
- Existing files in MID system folders such as `agent/security` can be replaced by upload again; new names are still refused
- When some files are refused and an upload also fails, both messages are shown
- Ctrl+C and Ctrl+A work with the Thai keyboard layout

## v0.4.1 — `[feature]`

**RAM (heap) is capped at 2048 MB.**

- Heap accepts 256–2048 MB in the wizard, the Configuration tab and raw `wrapper.java.maxmemory` edits
- The note about rewriting the systemd unit under the Heap field is removed

## v0.4.0 — `[feature]`

**The Files tab works like a desktop file explorer.**

- Drag files and folders onto another folder to move them; a name clash asks Replace or Skip
- Drag a file out onto the desktop to download it (Chrome/Edge)
- Ctrl/Shift+click to select several files, then delete them or download them as one .zip
- Download a whole folder as .zip (config.xml is never included)
- Shortcuts: Del (Cmd+Backspace on Mac), F2, Enter, Ctrl/Cmd+A, Esc
- MID system and config files (`agent/conf`, `agent/properties`, `agent/security`, scripts, `agent/logs` …) cannot be moved, renamed or deleted, also through the agent API
- Moves are recorded in the audit log as Move File

## v0.3.0 — `[style]`

**UI polish to match AgentHub.**

- Header and navigation match AgentHub; pages use the full screen width
- English Title Case labels across the UI (sentences stay Thai)
- Dark, syntax-highlighted log view showing the latest 150 lines
- File browser with a folder tree, context menu, drag-and-drop upload and a full-screen editor
- Footer with the app version, and this changelog page

## v0.2.3 — `[bug]`

**Saves work through the corporate F5 WAF.**

- The WAF rejects `PATCH`, so saves are now sent as `POST`
- An HTML reply from the proxy is shown as an error instead of being parsed as data

## v0.2.2 — `[feature]`

**Works behind AgentHub's `/midhub` proxy.**

- Served on the domain path through AgentHub's `/midhub` route
- Redirects are relative, so they keep the proxy prefix
- CSRF checks use `X-Forwarded-Host`; refusals are logged with the forwarded host headers
- The agent API refuses forwarded requests

## v0.2.1 — `[feature]`

**Sign in with AgentHub.**

- Only AgentHub admins can sign in; the local login is removed
- The actor on agent calls must be an AgentHub admin, and agent-created users are audited

## v0.2.0 — `[feature]`

**Agent API for AgentHub.**

- น้อง Java can read and edit MID files, read logs and restart a MID through server-to-server endpoints
- Per-MID AgentHub Access switch and checklist
- Agent routes need loopback access and a signed server-to-server token

## v0.1.0 — `[feature]`

**MID Server Manager.**

- Create, import, start, stop, restart and uninstall MID servers, with live job progress
- Configuration, Files and Logs tabs for each MID
- Admin pages: users, instances, IP allowlist and audit log
- Root helper service for privileged operations
- Build, deploy and go-live scripts with health gates
