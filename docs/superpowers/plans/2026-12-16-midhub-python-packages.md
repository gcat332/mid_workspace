# Shared Python for MID Servers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One Python environment at `/opt/midhub/python` that every MID uses as `python3`, with a "Python Packages" page where admins install, upgrade, uninstall and restore libraries.

**Architecture:** `deploy/install.sh` creates account `midpy` (own group), the environment (`venv --system-site-packages`) and a systemd prefix drop-in that puts it first on every MID's `PATH`. The root helper gets three ops (`pipRun`, `pipStatus`, `pipCleanup`). `pipRun` starts `pip` as `midpy` in a **transient systemd unit** (`systemd-run`, sandboxed, 1 GB memory, 30 min limit, output to a log file), so pip runs outside the helper's 256 MB cgroup, survives a helper restart and never blocks start/stop of MIDs. The app keeps one `PythonChange` row per change, advances it when the page polls, and reads the package list straight from the environment's `*.dist-info` folders, so it never runs the environment's Python as `bsmmidhub`.

**Tech Stack:** Next.js 16 app router, Prisma 7 + SQLite, vitest, Node root helper over a unix socket, systemd 255, Python 3.12 venv + pip.

**Spec:** `docs/superpowers/specs/2026-12-16-midhub-python-packages-design.md`

**Builder calls the spec leaves open, decided here:**
- pip runs via `systemd-run --uid=midpy` from the helper (the spec's `setpriv` line was illustrative; `setpriv` would run pip inside the helper's 256 MB cgroup and serial queue).
- The page lives at `/python`, with a **Python** tab in the main nav for everyone (members are redirected away from `/admin/*`, and the spec wants them to see the list). Admin controls are hidden for members.
- Python changes do not use the MID job engine (its rows and locks are keyed by MID name). A small `PythonChange` model plus 2-second polling gives progress, the live log and survival across a reload.
- Snapshot retention: the newest 20 `PythonChange` rows are kept; helper keeps the newest 100 run logs.
- Audit also gets `python.upgrade` (the spec lists install/uninstall/restore; upgrade is its own button).

## Global Constraints

- Paths derive from `MIDHUB_ROOT` (default `/opt/midhub`): environment `<root>/python`, pip cache/HOME `<root>/python-cache`, run files `<root>/pyjobs`.
- `midpy`: `useradd -r -U -s /usr/sbin/nologin -d /nonexistent -M midpy`; **not** in group `midhub`.
- `<root>/python` `midpy:midpy` dirs 0755; `<root>/python-cache` `midpy:midpy` 0700; `<root>/pyjobs` `root:<APP_USER>` 0750.
- Environment created with `/usr/bin/python3 -m venv --system-site-packages`; install.sh never deletes it.
- Drop-in `/etc/systemd/system/midhub-mid-.service.d/10-python.conf`:
  `Environment=PATH=<root>/python/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` and `Environment=VIRTUAL_ENV=<root>/python`.
- pip index: `https://pypi.org/simple` only. pip always runs as `midpy`, never root or `bsmmidhub`. No shell anywhere: argv arrays only.
- Package list/snapshots show only packages inside the environment (system `dist-packages` never listed, never uninstalled).
- `pip` itself cannot be uninstalled (protected).
- Install never passes `--upgrade`; Upgrade is a separate action.
- Requirements text ≤ 65536 bytes.
- Members: read (list, change status). Admins: every change. Enforced by `requireAdmin()` and `app/api/access-matrix.test.ts`.
- UI: English Title Case labels, Thai sentences (house style). Errors use the `{ code, message, detail? }` shape via `MidError`.
- Release: `appVersion` `0.6.0`; changelog line `v0.6 — Python`, `v0.6.0 — Shared Python`.

## Review Focus

1. A `requirements.txt` saved on Windows (CRLF, UTF-8 BOM) must parse like the same file with LF — Task 2 test.
2. Two admins (or a double-click) starting changes at once: exactly one pip run; the other gets `python_busy` (409) — Task 6 test, plus the helper's own busy check in Task 3.
3. Helper restarted or host rebooted during a run (unit gone): the change becomes `failed` with a Thai "run was lost" message instead of staying `running` forever — Task 6 test.
4. Name spelling variants (`PyYAML`/`pyyaml`, `typing_extensions`/`typing-extensions`, `Pip`) must compare equal in restore plans and the protected-name check — Tasks 2 and 5 tests.
5. Environment not set up yet (install.sh not rerun after deploy): page shows "not set up", changes refused with `python_env_missing` (503), never a 500 — Tasks 5 and 6 tests.

---

### Task 1: Spike — does a MID pass its unit `PATH` to child processes?

Read-only check on the running MID `bsmkb`; nothing is restarted. Needs `sudo` (ask the user before running it).

**Files:**
- Modify: `docs/spike-mid-linux.md` (append a section "Python PATH (2026-12-16)")

- [ ] **Step 1: Find the MID's JVM and check that systemd's environment reaches it**

Run:
```bash
U=midhub-mid-bsmkb.service
PIDS=$(systemctl show -p ControlGroup --value $U | xargs -I{} cat /sys/fs/cgroup{}/cgroup.procs)
for p in $PIDS; do echo "$p $(sudo cat /proc/$p/comm)"; sudo tr '\0' '\n' < /proc/$p/environ | grep -E '^(INVOCATION_ID|PATH)='; done
```
Expected: the `java` process shows `INVOCATION_ID=` (set by systemd on the unit) — so unit environment reaches the JVM, and commands the MID runs inherit it.

- [ ] **Step 2: Check the wrapper does not override PATH**

Run: `sudo grep -nE '^\s*set\.(PATH|default\.PATH)' /opt/midhub/mids/bsmkb/agent/conf/wrapper.conf /opt/midhub/mids/bsmkb/agent/conf/wrapper-override.conf`
Expected: no output.

- [ ] **Step 3: Record the result and decide**

Write both outputs (PIDs/comm and which variables were present) into the new section. If Step 1 shows no `INVOCATION_ID` on `java`, or Step 2 finds a `set.PATH`, **stop and report to the user**: the spec's fallback (per-MID `set.PATH=` in `wrapper-override.conf`) replaces Task 4's drop-in and needs re-planning.

- [ ] **Step 4: Commit**

```bash
git add docs/spike-mid-linux.md
git commit -m "docs(spike): MID passes unit environment to the JVM"
```

---

### Task 2: Requirements parser (shared by app and helper)

**Files:**
- Create: `lib/python/requirements.ts` (pure; relative imports only, no Next/Prisma/env — the helper compiles it)
- Test: `lib/python/requirements.test.ts`

**Interfaces:**
- Produces:
  - `MAX_REQUIREMENTS_BYTES = 65536`
  - `PROTECTED_PACKAGES: readonly string[] = ["pip"]`
  - `normalizeName(name: string): string` — PEP 503: lowercase, runs of `-_.` → `-`.
  - `isPackageName(s: string): boolean` — `/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/`, ≤ 100 chars.
  - `isProtected(name: string): boolean` — normalized name in `PROTECTED_PACKAGES`.
  - `type ParseResult = { ok: true; lines: string[] } | { ok: false; lineNo: number; line: string; reason: string }`
  - `parseRequirements(text: string): ParseResult` — `lines` are cleaned logical lines, ready to write to a requirements file.

Grammar (per logical line, after: strip a leading BOM, `\r\n`→`\n`, join lines ending in `\` with the next, drop text from a `#` that is at line start or preceded by whitespace, trim, skip empty):
1. Remove every token matching `/\s+--hash=sha256:[0-9a-fA-F]{64}/` (keep them for the output line).
2. What remains must have no token starting with `-` (blocks `-r`, `-e`, `--index-url`, `--config-settings`, …) and must match:
   `NAME ( \[ NAME (, NAME)* \] )? ( SPEC (, SPEC)* )? ( ; MARKER )?`
   where `SPEC = (===|==|!=|~=|>=|<=|<|>) \s* [A-Za-z0-9.*+!_-]+`, `MARKER = [A-Za-z0-9_.\s'"<>=!~(),-]+`, whitespace allowed around tokens.
   Anything with `@`, `/`, `:`, `$`, `{`, non-ASCII → reject.
3. Output line = requirement part trimmed + `" --hash=sha256:<hex>"` for each removed hash, in order.
Also: total `Buffer.byteLength(text) > MAX_REQUIREMENTS_BYTES` → `{ ok:false, lineNo:0, line:"", reason:"too_large" }`; zero lines → `{ ok:false, lineNo:0, line:"", reason:"empty" }`. `lineNo` is the 1-based physical line where the bad logical line starts. `reason` values: `"too_large" | "empty" | "option" | "syntax"`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from "vitest"
import { isPackageName, isProtected, normalizeName, parseRequirements } from "./requirements"

const H = "a".repeat(64)
describe("parseRequirements", () => {
  it.each([
    ["requests", "requests"],
    ["pandas==2.2.3", "pandas==2.2.3"],
    ["numpy >= 2, <3", "numpy >= 2, <3"],
    ["requests[socks,security]~=2.31", "requests[socks,security]~=2.31"],
    ["django==4.*", "django==4.*"],
    ['tomli; python_version < "3.11"', 'tomli; python_version < "3.11"'],
  ])("accepts %s", (input, out) => expect(parseRequirements(input)).toEqual({ ok: true, lines: [out] }))

  it("keeps hashes and joins continuations (pip-compile output)", () => {
    const text = `certifi==2024.8.30 \\\n    --hash=sha256:${H} \\\n    --hash=sha256:${"b".repeat(64)}\n    # via requests\n`
    expect(parseRequirements(text)).toEqual({ ok: true, lines: [`certifi==2024.8.30 --hash=sha256:${H} --hash=sha256:${"b".repeat(64)}`] })
  })
  it("handles CRLF and a BOM", () => {
    expect(parseRequirements("﻿requests==2.31.0\r\n# c\r\nidna\r\n")).toEqual({ ok: true, lines: ["requests==2.31.0", "idna"] })
  })
  it.each([
    ["-r other.txt", "option"],
    ["--index-url https://evil/simple", "option"],
    ["-e git+https://x/y.git", "option"],
    ['pkg; python_version > "3" --config-settings=x', "option"],
    ["pkg @ https://x/pkg.whl", "syntax"],
    ["./local/path", "syntax"],
    ["pkg==${VERSION}", "syntax"],
    ["pkg==1.0 --hash=md5:abc", "option"],
  ])("refuses %s (%s)", (line, reason) => {
    expect(parseRequirements(`ok\n${line}\n`)).toEqual({ ok: false, lineNo: 2, line, reason })
  })
  it("refuses empty and oversized input", () => {
    expect(parseRequirements("# only a comment\n")).toMatchObject({ ok: false, reason: "empty" })
    expect(parseRequirements("a\n".repeat(40000))).toMatchObject({ ok: false, reason: "too_large" })
  })
})

describe("names", () => {
  it("normalizes per PEP 503", () => {
    expect(normalizeName("PyYAML")).toBe("pyyaml")
    expect(normalizeName("typing__Extensions.x")).toBe("typing-extensions-x")
  })
  it("protects pip in any spelling", () => {
    expect(isProtected("Pip")).toBe(true)
    expect(isProtected("pipx")).toBe(false)
  })
  it("validates names", () => {
    expect(isPackageName("zope.interface")).toBe(true)
    expect(isPackageName("-rfoo")).toBe(false)
    expect(isPackageName("a/b")).toBe(false)
  })
})
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run lib/python/requirements.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `lib/python/requirements.ts` with the interfaces above**

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run lib/python/requirements.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/python/requirements.ts lib/python/requirements.test.ts
git commit -m "feat(python): strict requirements parser shared by app and helper"
```

---

### Task 3: Helper ops `pipRun`, `pipStatus`, `pipCleanup`

**Files:**
- Create: `lib/python/paths.ts` (pure, relative imports only)
- Create: `helper/pip.ts`
- Test: `helper/pip.test.ts`
- Modify: `lib/helper/protocol.ts` (request/response types, `HELPER_OPS`, `MAX_REQUEST_BYTES`, new constants)
- Modify: `helper/handler.ts` (per-op allowed keys, dispatch to `helper/pip.ts`)
- Modify: `helper/handler.test.ts` (unknown keys refused for the new ops)
- Modify: `lib/helper/client.ts` (`parse` keeps `pip`; `callHelper` returns the ok response)
- Modify: `lib/helper/client.test.ts`

**Interfaces:**
- Consumes: `parseRequirements`, `isPackageName`, `isProtected` (Task 2).
- Produces:
  - `lib/python/paths.ts`: `pythonPaths(root: string): { venv: string; cache: string; runs: string; pip: string; log(runId: string): string; req(runId: string): string }` — `venv=<root>/python`, `cache=<root>/python-cache`, `runs=<root>/pyjobs`, `pip=<venv>/bin/pip`, `log(id)=<runs>/<id>.log`, `req(id)=<runs>/<id>.req`.
  - `lib/helper/protocol.ts`:
    ```ts
    export type PipAction = "install" | "upgrade" | "uninstall"
    export type PipState = "running" | "succeeded" | "failed" | "missing"
    export type PipStatus = { state: PipState; exitCode: number | null; result: string }
    // added to HelperRequest:
    | { op: "pipRun"; runId: string; action: PipAction; requirements?: string; names?: string[] }
    | { op: "pipStatus" | "pipCleanup"; runId: string }
    export type HelperResponse = { ok: true; pip?: PipStatus } | { ok: false; code: HelperErrorCode; message: string }
    export const RUN_ID_RE = /^[a-z0-9]{10,40}-\d{1,2}$/
    export const MAX_REQUEST_BYTES = 160 * 1024
    export const PIP_INDEX_URL = "https://pypi.org/simple"
    ```
    `HELPER_OPS` gains the three ops; `HelperErrorCode` and `HELPER_ERROR_CODES` gain `"pip_invalid"`. (`busy` already exists.)
  - `lib/helper/client.ts`: `callHelper(req): Promise<{ ok: true; pip?: PipStatus }>`; the client maps `pip_invalid` like other known codes (raw message to `detail`).
  - `helper/pip.ts`:
    - `SYSTEMD_RUN = "/usr/bin/systemd-run"`, `pipUnit(runId: string): string` → `midhub-pip-<runId>.service`
    - `buildRunArgs(p: { runId: string; action: PipAction; names?: string[]; paths: ReturnType<typeof pythonPaths> }): string[]`
    - `parseShow(stdout: string): PipStatus`
    - `pipRun(req, deps)`, `pipStatus(runId, deps)`, `pipCleanup(runId, deps)`: `Promise<HelperResponse>`; `deps` is `HandlerDeps`.

`buildRunArgs` result (exact order; `<…>` from `paths`; `StandardInput` line only for install/upgrade, `--upgrade` only for upgrade):
```
--unit=midhub-pip-<runId> --uid=midpy --gid=midpy --service-type=oneshot --no-block
--property=RemainAfterExit=yes --property=NoNewPrivileges=yes --property=PrivateTmp=yes
--property=ProtectSystem=strict --property=ProtectHome=yes
--property=ReadWritePaths=<venv> <cache>
--property=MemoryMax=1G --property=TimeoutStartSec=30min
--property=StandardInput=file:<req(runId)>
--property=StandardOutput=append:<log(runId)> --property=StandardError=append:<log(runId)>
--setenv=HOME=<cache> --setenv=PIP_CACHE_DIR=<cache>/pip --setenv=PYTHONUNBUFFERED=1
--setenv=PIP_NO_INPUT=1 --setenv=PIP_DISABLE_PIP_VERSION_CHECK=1
--
install:   <pip> install --index-url https://pypi.org/simple --progress-bar off [--upgrade] -r /dev/stdin
uninstall: <pip> uninstall -y <names...>
```
(`ReadWritePaths=<venv> <cache>` is one argv element containing a space.)

`pipRun` flow: validate `runId` (RUN_ID_RE), action; install/upgrade need `requirements` (no `names`) that `parseRequirements` accepts — upgrade additionally exactly one line that `isPackageName`; uninstall needs 1–200 `names`, each `isPackageName` and not `isProtected` (no `requirements`). Any failure → `pip_invalid`. `<venv>/bin/pip` missing → `not_found` "python environment not set up". Busy: `systemctl list-units --all --plain --no-legend --state=activating midhub-pip-*` has any line → `busy`. Write `req(runId)` (mode 0600, the cleaned lines joined with `\n` + `\n`; uninstall writes nothing), create empty `log(runId)` mode 0644, prune `<runs>/*.log` beyond the newest 100 (by mtime) with their `.req`, then `exec(SYSTEMD_RUN, buildRunArgs(...))`; non-zero → `systemctl_failed` with output tail.

`parseShow` reads `systemctl show <unit> --property=LoadState,ActiveState,Result,ExecMainStatus` lines `Key=Value`:
`LoadState=not-found` → `missing`; `ActiveState=activating` → `running`; `active` → `succeeded`; `failed` or `inactive` → `failed`. `exitCode` = `ExecMainStatus` as number (null when absent), `result` = `Result`.

`pipCleanup`: `systemctl stop <unit>` and `systemctl reset-failed <unit>` (exit codes ignored), `rm -f req(runId)`; keeps the log; returns `{ ok: true }`.

- [ ] **Step 1: Write the failing tests in `helper/pip.test.ts`**

Use a fake `Exec`/`Systemctl` that records calls (same style as `helper/handler.test.ts`) and a temp `midhubRoot` with `python/bin/pip` touched and `pyjobs/` created.
```ts
it("builds the exact systemd-run argv for install, upgrade and uninstall", () => {
  const paths = pythonPaths("/opt/midhub")
  const inst = buildRunArgs({ runId: "ckabcdefghij-0", action: "install", paths })
  expect(inst.slice(0, 5)).toEqual(["--unit=midhub-pip-ckabcdefghij-0", "--uid=midpy", "--gid=midpy", "--service-type=oneshot", "--no-block"])
  expect(inst).toContain("--property=ReadWritePaths=/opt/midhub/python /opt/midhub/python-cache")
  expect(inst).toContain("--property=StandardInput=file:/opt/midhub/pyjobs/ckabcdefghij-0.req")
  expect(inst.slice(inst.indexOf("--") + 1)).toEqual(["/opt/midhub/python/bin/pip", "install", "--index-url", "https://pypi.org/simple", "--progress-bar", "off", "-r", "/dev/stdin"])
  const up = buildRunArgs({ runId: "ckabcdefghij-0", action: "upgrade", paths })
  expect(up.slice(up.indexOf("--") + 1)).toContain("--upgrade")
  const un = buildRunArgs({ runId: "ckabcdefghij-1", action: "uninstall", names: ["requests", "idna"], paths })
  expect(un.some((a) => a.startsWith("--property=StandardInput"))).toBe(false)
  expect(un.slice(un.indexOf("--") + 1)).toEqual(["/opt/midhub/python/bin/pip", "uninstall", "-y", "requests", "idna"])
})
it.each([
  [{ runId: "BAD", action: "install", requirements: "x" }],
  [{ runId: "ckabcdefghij-0", action: "install", requirements: "-r /etc/passwd" }],
  [{ runId: "ckabcdefghij-0", action: "upgrade", requirements: "a\nb" }],
  [{ runId: "ckabcdefghij-0", action: "uninstall", names: ["pip"] }],
  [{ runId: "ckabcdefghij-0", action: "uninstall", names: ["--yes"] }],
  [{ runId: "ckabcdefghij-0", action: "install", requirements: "x", names: ["y"] }],
])("refuses %j with pip_invalid and runs nothing", async (req) => {
  expect(await pipRun({ op: "pipRun", ...req } as never, deps)).toMatchObject({ ok: false, code: "pip_invalid" })
  expect(execCalls).toEqual([])
})
it("refuses busy while another pip unit is activating", async () => { /* list-units returns one line → code "busy", no systemd-run call */ })
it("refuses when the environment is missing", async () => { /* no python/bin/pip → code "not_found" */ })
it("writes the cleaned requirements and an empty log before starting", async () => { /* req file content "requests==2.31.0\nidna\n", mode 0600; log exists */ })
it.each([
  ["LoadState=not-found\nActiveState=inactive\n", { state: "missing", exitCode: null, result: "" }],
  ["LoadState=loaded\nActiveState=activating\nResult=success\nExecMainStatus=0\n", { state: "running", exitCode: 0, result: "success" }],
  ["LoadState=loaded\nActiveState=active\nResult=success\nExecMainStatus=0\n", { state: "succeeded", exitCode: 0, result: "success" }],
  ["LoadState=loaded\nActiveState=failed\nResult=exit-code\nExecMainStatus=1\n", { state: "failed", exitCode: 1, result: "exit-code" }],
  ["LoadState=loaded\nActiveState=failed\nResult=oom-kill\nExecMainStatus=9\n", { state: "failed", exitCode: 9, result: "oom-kill" }],
])("parseShow %#", (out, want) => expect(parseShow(out)).toEqual(want))
it("cleanup stops, resets and removes the req file but keeps the log", async () => { /* ... */ })
```
Add to `helper/handler.test.ts`: `{ op: "pipStatus", runId: "ckabcdefghij-0", extra: 1 }` → `invalid_request` "unexpected fields". Add to `lib/helper/client.test.ts`: a reply `{"ok":true,"pip":{"state":"running","exitCode":null,"result":""}}` resolves with that `pip` object.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run helper/ lib/helper/`
Expected: FAIL on the new tests only.

- [ ] **Step 3: Implement `lib/python/paths.ts`, the protocol changes, `helper/pip.ts`, the handler dispatch and the client parse**

In `handler.ts`, the `name` check and `validateMidName` apply only to the MID ops; the pip ops check their own keys: `pipRun` `["op","runId","action","requirements","names"]`, `pipStatus`/`pipCleanup` `["op","runId"]`. They still go through the existing one-at-a-time queue (each returns in well under a second). `realExec`'s 1 MB `maxBuffer` is enough for `systemctl show`.

- [ ] **Step 4: Run them to see them pass, and build the helper**

Run: `npx vitest run helper/ lib/helper/ && npm run helper:build`
Expected: PASS; build writes `helper/dist/helper/main.js` with no errors (proves `lib/python/*` has no app-only imports).

- [ ] **Step 5: Commit**

```bash
git add lib/python/paths.ts lib/helper helper
git commit -m "feat(helper): run pip as midpy in a transient systemd unit"
```

---

### Task 4: Host setup — account, environment, MID drop-in, gates, runbook

**Files:**
- Modify: `deploy/install.sh` (after the `mids/` block)
- Modify: `deploy/golive-gates.sh` (new Gate 15)
- Modify: `deploy/README.md` (new section "Python for MIDs")

- [ ] **Step 1: Add to `install.sh`**

Exactly these effects, idempotent, with `changed=1` when the drop-in content changes or `midpy` is created:
1. `id midpy` or `useradd -r -U -s /usr/sbin/nologin -d /nonexistent -M midpy`.
2. `install -d -m 0755 -o midpy -g midpy "$ROOT_DIR/python"`; `install -d -m 0700 -o midpy -g midpy "$ROOT_DIR/python-cache"`; `install -d -m 0750 -o root -g "$APP_USER" "$ROOT_DIR/pyjobs"` (plus explicit chown/chmod like the existing dirs).
3. If `$ROOT_DIR/python/bin/python3` is missing: `runuser -u midpy -- /usr/bin/python3 -m venv --system-site-packages "$ROOT_DIR/python"` then `runuser -u midpy -- env HOME="$ROOT_DIR/python-cache" "$ROOT_DIR/python/bin/pip" install --index-url https://pypi.org/simple --upgrade pip` (a failed pip upgrade prints a warning and does not abort).
4. Render the drop-in (Global Constraints text) to a temp file, `cmp` against `/etc/systemd/system/midhub-mid-.service.d/10-python.conf`, install 0644 root:root when different (dir 0755). The existing `systemctl daemon-reload` runs after it.
5. Fail early with a clear message if `/usr/bin/python3`, `/usr/bin/systemd-run` or the `venv` module is missing (`/usr/bin/python3 -c 'import venv, ensurepip'`; hint `apt install python3-venv`).

- [ ] **Step 2: Add Gate 15 to `golive-gates.sh`**, in the file's PASS/FAIL style:
- `$ROOT_DIR/python/bin/python3 -c 'import sys; print(sys.prefix)'` (run as `midsvc` via `runuser`) prints `$ROOT_DIR/python`;
- `$ROOT_DIR/python` owned by `midpy`, and `runuser -u midsvc -- test -w` and `runuser -u $APP_USER -- test -w` on it both fail;
- `id -nG midpy` does not contain `midhub`;
- `systemctl show -p DropInPaths midhub-mid-<any installed>.service` lists `10-python.conf` (MANUAL when no MID is installed).
- MANUAL: after restarting a MID, a MID command `python3 -c "import sys; print(sys.prefix)"` prints `$ROOT_DIR/python`.

- [ ] **Step 3: Write `deploy/README.md` "Python for MIDs"**: what `install.sh` creates (account, three dirs, drop-in), that running MIDs pick up Python at their next restart, that system libraries stay importable and are updated by Ubuntu, that changes come from PyPI only, and that a deploy which restarts the helper does not stop a running pip (it is its own unit).

- [ ] **Step 4: Verify the scripts parse**

Run: `bash -n deploy/install.sh && bash -n deploy/golive-gates.sh && echo ok`
Expected: `ok`.

- [ ] **Step 5: Commit**

```bash
git add deploy
git commit -m "feat(deploy): midpy account, shared Python environment and MID PATH drop-in"
```

---

### Task 5: Read the installed packages and plan a restore

**Files:**
- Create: `lib/python/packages.ts`
- Test: `lib/python/packages.test.ts`

**Interfaces:**
- Consumes: `normalizeName`, `isProtected` (Task 2).
- Produces:
  - `type InstalledPackage = { name: string; version: string }`
  - `listInstalled(venv: string): Promise<{ ready: boolean; python: string | null; packages: InstalledPackage[] }>` — `ready` = `<venv>/bin/pip` exists. `python` from `<venv>/pyvenv.cfg` key `version_info`, else `version`. Packages from `<venv>/lib/python3*/site-packages/*.dist-info/METADATA` headers `Name:` and `Version:` (stop at the first blank line); skip unreadable/incomplete ones; sort by `normalizeName`. Never executes anything.
  - `freeze(pkgs: InstalledPackage[]): string` — `name==version` lines, sorted by normalized name, trailing `\n`.
  - `restorePlan(snapshot: string, current: InstalledPackage[]): { install: string[]; uninstall: string[] }` — `install`: snapshot lines whose package is missing or at another version (as `name==version`); `uninstall`: current names whose normalized name is not in the snapshot, excluding `isProtected`. Both sorted.

- [ ] **Step 1: Write the failing tests** (temp dir fixtures)
```ts
it("lists only the environment's own packages with the Python version", async () => {
  // fixture: pyvenv.cfg "version = 3.12.3"; lib/python3.12/site-packages with METADATA for requests 2.32.3 and PyYAML 6.0.2, plus a dist-info without METADATA
  expect(await listInstalled(venv)).toEqual({ ready: true, python: "3.12.3", packages: [{ name: "PyYAML", version: "6.0.2" }, { name: "requests", version: "2.32.3" }] })
})
it("reports not ready when the environment is missing", async () => {
  expect(await listInstalled("/nonexistent/python")).toEqual({ ready: false, python: null, packages: [] })
})
it("freezes in normalized order", () => {
  expect(freeze([{ name: "requests", version: "2.32.3" }, { name: "PyYAML", version: "6.0.2" }])).toBe("PyYAML==6.0.2\nrequests==2.32.3\n")
})
it("plans a restore across spelling variants and never removes pip", () => {
  const snap = "pyyaml==6.0.1\ntyping_extensions==4.12.2\npip==24.0\n"
  const cur = [{ name: "PyYAML", version: "6.0.2" }, { name: "typing-extensions", version: "4.12.2" }, { name: "pip", version: "24.3" }, { name: "pandas", version: "2.2.3" }]
  expect(restorePlan(snap, cur)).toEqual({ install: ["pip==24.0", "pyyaml==6.0.1"], uninstall: ["pandas"] })
})
```

- [ ] **Step 2: Run them to see them fail** — `npx vitest run lib/python/packages.test.ts` → FAIL.
- [ ] **Step 3: Implement `lib/python/packages.ts`.**
- [ ] **Step 4: Run them to see them pass** — same command → PASS.
- [ ] **Step 5: Commit**

```bash
git add lib/python/packages.ts lib/python/packages.test.ts
git commit -m "feat(python): read installed packages from dist-info and plan restores"
```

---

### Task 6: `PythonChange` model and the change service

**Files:**
- Modify: `prisma/schema.prisma`
- Create: `prisma/migrations/20261216090000_python_change/migration.sql` (generate with `npx prisma migrate dev --name python_change --create-only`, then rename the folder to this timestamp)
- Modify: `lib/mids/names.ts` (`ERRORS`)
- Create: `lib/python/changes.ts`
- Test: `lib/python/changes.test.ts` (real SQLite via `prisma migrate deploy` into a temp DB, as `lib/jobs/engine.test.ts` does; `vi.mock("@/lib/helper/client")`; `listInstalled` pointed at a temp venv via `MIDHUB_ROOT`)

**Interfaces:**
- Consumes: `callHelper` + `PipStatus` (Task 3), `pythonPaths` (Task 3), `parseRequirements`/`isPackageName`/`isProtected` (Task 2), `listInstalled`/`freeze`/`restorePlan` (Task 5), `recordAudit`, `env.midhubRoot`.
- Produces:
  ```prisma
  model PythonChange {
    id         String    @id @default(cuid())
    action     String    // install | upgrade | uninstall | restore
    request    String    // what the admin asked for: requirements text, the name, or JSON names
    steps      String    // JSON PipStep[]
    step       Int       @default(0)
    status     String    // running | succeeded | failed
    error      String?
    snapshot   String    // freeze() before the change
    userId     String
    email      String
    createdAt  DateTime  @default(now())
    finishedAt DateTime?
    @@index([status])
  }
  ```
  ```ts
  export type PipStep = { action: PipAction; requirements?: string; names?: string[] }
  export type ChangeInput =
    | { action: "install"; requirements: string }
    | { action: "upgrade"; name: string }
    | { action: "uninstall"; names: string[] }
    | { action: "restore" }
  export type ChangeView = { id: string; action: string; status: "running" | "succeeded" | "failed"; error: string | null;
    step: number; steps: number; email: string; createdAt: string; finishedAt: string | null; log: string }
  export function parseChangeInput(body: Record<string, unknown>): ChangeInput   // throws MidError("python_invalid") with detail
  export async function startChange(user: SessionPayload, input: ChangeInput): Promise<ChangeView>
  export async function advanceChange(id: string): Promise<ChangeView>            // throws MidError("python_change_not_found")
  export async function runningChange(): Promise<ChangeView | null>               // advances it first
  export async function lastFinishedChange(): Promise<ChangeView | null>
  export async function restorePreview(): Promise<{ install: string[]; uninstall: string[] }>
  ```
- New `ERRORS` entries (status, Thai message):
  - `python_invalid: [400, "รายการแพ็กเกจไม่ถูกต้อง ดูบรรทัดที่ระบุในรายละเอียด แก้แล้วลองใหม่"]`
  - `python_busy: [409, "มีการติดตั้งหรือลบแพ็กเกจ Python ค้างอยู่ รอให้เสร็จก่อนแล้วลองใหม่"]`
  - `python_env_missing: [503, "ยังไม่ได้ติดตั้ง Python environment บนเครื่อง ให้ Admin รัน sudo deploy/install.sh"]`
  - `python_nothing_to_restore: [400, "ไม่มีสถานะก่อนหน้าให้กู้คืน หรือแพ็กเกจตรงกับสถานะก่อนหน้าอยู่แล้ว"]`
  - `python_change_not_found: [404, "ไม่พบรายการเปลี่ยนแปลงนี้ รีเฟรชหน้าแล้วลองใหม่"]`

Behaviour:
- `parseChangeInput`: install → `parseRequirements` must be ok (detail: `บรรทัด <lineNo>: <line>`); upgrade → `isPackageName`; uninstall → 1–200 names, each `isPackageName`, none `isProtected`; restore → no other fields.
- `startChange`: everything below runs under a module-level async mutex (one Node process serves the app), so two requests cannot both pass the busy check. First `runningChange()` (advance) — still running → `python_busy`. `listInstalled` not `ready` → `python_env_missing`. Steps: install → `[{action:"install", requirements: lines.join("\n")}]`; upgrade → `[{action:"upgrade", requirements: name}]`; uninstall → `[{action:"uninstall", names}]`; restore → from `lastFinishedChange()`'s snapshot via `restorePlan`: `install` lines as one install step (if any), then `uninstall` names as one uninstall step (if any); none → `python_nothing_to_restore`. Insert the row (`status:"running"`, `snapshot: freeze(current)`), then `callHelper({ op:"pipRun", runId: \`${id}-0\`, ...steps[0] })`. Helper error → row `failed` with the error text, audit, rethrow. Delete rows beyond the newest 20 after insert. The helper's own busy check (Task 3) is the second line of defence.
- `advanceChange`: not running → view as is. Else `pipStatus` for `<id>-<step>`: `running` → view; `succeeded` → `pipCleanup`, then next step's `pipRun` (step+1) or mark `succeeded`; `failed` → `pipCleanup`, mark `failed`, `error` = `pip จบด้วยรหัส <exitCode> (<result>)`; `missing` → mark `failed`, `error` = `การรัน pip หายไป (เครื่องหรือ helper อาจรีสตาร์ต) ตรวจรายการแพ็กเกจแล้วลองใหม่`. On finish: `recordAudit({ userId, email, role: "admin", ahAt: 0 }, "python.<action>", undefined, { request, status, error })`.
- `log` in views: the run logs `<runs>/<id>-<n>.log` for steps `0..step`, concatenated, last 64 KiB; missing files read as empty.

- [ ] **Step 1: Write the failing tests**
```ts
it("starts an install: snapshot, one step, pipRun with runId <id>-0", async () => {
  const v = await startChange(admin, { action: "install", requirements: "requests==2.32.3\nidna" })
  expect(helperCalls[0]).toEqual({ op: "pipRun", runId: `${v.id}-0`, action: "install", requirements: "requests==2.32.3\nidna" })
  expect(v).toMatchObject({ status: "running", step: 0, steps: 1 })
})
it("refuses a second change while one runs (python_busy) and calls pipRun once", async () => {
  helperPip = { state: "running", exitCode: null, result: "" }
  const results = await Promise.allSettled([startChange(admin, inst), startChange(admin, inst)])
  expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.code)).toEqual(["python_busy"])
  expect(helperCalls.filter((c) => c.op === "pipRun")).toHaveLength(1)
})
it("refuses when the environment is not set up", async () => { /* remove venv/bin/pip → code python_env_missing, no row */ })
it("advances a restore through install then uninstall and audits once", async () => { /* last finished snapshot vs current; status succeeded after two pipStatus=succeeded; recordAudit python.restore called once */ })
it("marks a lost run failed with the Thai message", async () => {
  helperPip = { state: "missing", exitCode: null, result: "" }
  const v = await advanceChange(started.id)
  expect(v.status).toBe("failed")
  expect(v.error).toContain("การรัน pip หายไป")
})
it("restore twice switches back (the restore took its own snapshot)", async () => { /* ... */ })
it("parseChangeInput refuses pip uninstall and bad lines with the line number", () => {
  expect(() => parseChangeInput({ action: "uninstall", names: ["PIP"] })).toThrow(expect.objectContaining({ code: "python_invalid" }))
  expect(() => parseChangeInput({ action: "install", requirements: "ok\n-r x" })).toThrow(expect.objectContaining({ detail: "บรรทัด 2: -r x" }))
})
```

- [ ] **Step 2: Run them to see them fail** — `npx vitest run lib/python/changes.test.ts` → FAIL.
- [ ] **Step 3: Add the model and migration, the `ERRORS` entries, and implement `lib/python/changes.ts`.** Run `npx prisma generate` after the schema change.
- [ ] **Step 4: Run them to see them pass** — `npx vitest run lib/python/` → PASS.
- [ ] **Step 5: Commit**

```bash
git add prisma lib/mids/names.ts lib/python/changes.ts lib/python/changes.test.ts
git commit -m "feat(python): PythonChange model and change service with snapshots"
```

---

### Task 7: API routes and access matrix

**Files:**
- Create: `app/api/python/route.ts` — `GET` (member)
- Create: `app/api/python/changes/route.ts` — `POST` (admin)
- Create: `app/api/python/changes/[id]/route.ts` — `GET` (member)
- Create: `app/api/python/restore-preview/route.ts` — `GET` (admin)
- Test: `app/api/python/route.test.ts`
- Modify: `app/api/access-matrix.test.ts` (four new rows)

**Interfaces:**
- Consumes: Task 5 and Task 6 exports; `requireUser`, `requireAdmin`, `readJsonObject`, `handleRouteError`, `pythonPaths`, `env.midhubRoot`.
- Produces (JSON shapes the page uses):
  - `GET /api/python` → `{ ready: boolean; python: string | null; venv: string; packages: InstalledPackage[]; running: ChangeView | null; last: ChangeView | null; canRestore: boolean }` (`canRestore` = `last` exists and no `running`; the preview may still be empty)
  - `POST /api/python/changes` body `ChangeInput` → `202 ChangeView`
  - `GET /api/python/changes/[id]` → `ChangeView` (calls `advanceChange`)
  - `GET /api/python/restore-preview` → `{ install: string[]; uninstall: string[] }`
- Access rows: `"python GET": "member"`, `"python/changes POST": "admin"`, `"python/changes/[id] GET": "member"`, `"python/restore-preview GET": "admin"`.

- [ ] **Step 1: Write the failing tests** — the four access rows (the matrix fails as "unclassified" until routes exist and "stale" until rows exist), plus in `route.test.ts` with `@/lib/python/changes` mocked: `POST` with `{action:"install", requirements:"-r x"}` → 400 `python_invalid`; valid body → 202 and `startChange` called with the parsed input; `GET /api/python` when `listInstalled` says not ready → 200 `{ ready: false, … }` (not 500).
- [ ] **Step 2: Run them to see them fail** — `npx vitest run app/api/access-matrix.test.ts app/api/python` → FAIL.
- [ ] **Step 3: Implement the four routes** in the style of `app/api/packages/route.ts` (guard first, `try/catch` → `handleRouteError`, `POST` bodies via `readJsonObject`).
- [ ] **Step 4: Run them to see them pass** — same command → PASS.
- [ ] **Step 5: Commit**

```bash
git add app/api/python app/api/access-matrix.test.ts
git commit -m "feat(api): Python package routes, members read and admins change"
```

---

### Task 8: Python Packages page, nav tab, audit labels, release notes

**Files:**
- Create: `app/python/page.tsx` (server: `getSessionUser()`, none → `redirect("/login")`; renders `<PythonPackages isAdmin={user.role === "admin"} />` inside `AppChrome` the way `app/page.tsx` does)
- Create: `components/PythonPackages.tsx` (client)
- Test: `components/PythonPackages.test.tsx` (@testing-library/react, `fetch` mocked)
- Modify: `components/NavLinks.tsx` (`{ href: "/python", label: "Python", active: pathname.startsWith("/python") }` for everyone, after Dashboard)
- Modify: `lib/ui/audit-format.ts` (`python.install` "Install Python Package", `python.upgrade` "Upgrade Python Package", `python.uninstall` "Uninstall Python Package", `python.restore` "Restore Python Packages")
- Modify: `CHANGELOG.md`, `package.json` (`appVersion` `0.6.0`)

**Interfaces:**
- Consumes: Task 7 JSON shapes.

Page content (labels exact; sentences Thai):
- Header **Python Packages**; line: `Python <python> · <venv>`; note: `MID ใช้ Python นี้เป็น python3 หลัง Restart MID · ไลบรารีของระบบ (Ubuntu) ใช้ได้ด้วยแต่ไม่แสดงในรายการนี้`.
- Not ready → only: `ยังไม่ได้ติดตั้ง Python environment บนเครื่อง ให้ Admin รัน sudo deploy/install.sh`.
- Table **Package** / **Version** (+ admin column with **Upgrade** and **Uninstall**; none for `pip`'s Uninstall).
- Admin panel: textarea (one package per line) + **Install**; **Upload requirements.txt** (reads the file as text client-side, ≤ 64 KiB, posts it as an install); **Restore Previous** (fetches restore-preview, confirm dialog lists "Install/Change" and "Remove" lines; disabled when `canRestore` is false).
- Confirms: Uninstall and Upgrade say `มีผลกับทุก MID`.
- While a change runs: status line, dark log box with the latest output (same look as the Logs tab), poll `GET /api/python/changes/[id]` every 2 s until not `running`, then reload `GET /api/python`. On load, a `running` change resumes polling. Errors show `message` with `detail` behind a toggle (house pattern).
- Members see the list, the running/last change and the log, without the admin panel or row buttons.

- [ ] **Step 1: Write the failing tests**
```tsx
it("member sees packages but no admin controls", async () => { /* isAdmin=false → no "Install", "Uninstall", "Restore Previous" */ })
it("admin installs and polls until the change finishes", async () => { /* POST body {action:"install", requirements:"requests"}; then GET changes/[id] running → succeeded; list reloaded */ })
it("shows the not-set-up message", async () => { /* ready:false → text contains "sudo deploy/install.sh" */ })
it("resumes polling a running change on load", async () => { /* initial running → GET changes/[id] called */ })
it("never offers Uninstall for pip", async () => { /* row pip has no Uninstall button */ })
```
- [ ] **Step 2: Run them to see them fail** — `npx vitest run components/PythonPackages.test.tsx` → FAIL.
- [ ] **Step 3: Implement the page, component, nav link and audit labels; add the changelog entry** (`## v0.6.0 — \`[feature]\``, bold summary "MIDs can use Python with any library.", bullets: shared environment as `python3` after a MID restart; admins install/upgrade/uninstall/restore on the Python page, members see the list; system libraries stay available; and the release-name lines `- v0.6 — Python`, `- v0.6.0 — Shared Python`).
- [ ] **Step 4: Run the whole suite, lint and build**

Run: `npm test && npm run lint && npm run build`
Expected: all tests PASS, lint clean, build succeeds.

- [ ] **Step 5: Commit**

```bash
git add app/python components lib/ui/audit-format.ts CHANGELOG.md package.json
git commit -m "feat(ui): Python Packages page (v0.6.0)"
```
