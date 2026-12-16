# MidHub — shared Python for MID servers

Date: 2026-12-16 · Status: approved by the user (option B: one shared environment, admin page; system libraries stay visible)

## Intent

The user wants scripts run by the MID servers that MidHub manages to be able to use Python **and any library**,
and to add libraries when they need them, without a code change and redeploy each time. Today the host has
Python 3.12 (`/usr/bin/python3`, `python3-venv`, `python3-pip`), but MIDs cannot install libraries: they run as
`midsvc` (system account, no login, no home, so no `pip install --user`), and Ubuntu 24.04 refuses `pip install`
into the system Python (PEP 668, "externally-managed-environment").

The user chose one shared environment for every MID because it is less to maintain (one environment to update,
one list to check, libraries stored once), accepting that every MID gets the same library versions.

## Goals

- One Python virtual environment at `/opt/midhub/python`, used by every MID.
- Inside a MID, `python3`, `python` and `pip` resolve to that environment without scripts naming its path.
- An admin page **Python Packages** to:
  - list installed packages and versions (`pip list`),
  - install a package, with an optional version (`requests`, `pandas==2.2.3`, `numpy>=2`),
  - install from an uploaded `requirements.txt`,
  - uninstall a package,
  - restore the package set as it was before the last change.
- Every change runs in the background with live progress, and is in the audit log.
- Members can see the package list; only admins can change it.

## Non-goals

- No per-MID environments (option A). A MID that ever needs different versions is a later change.
- No changes from the AgentHub agent (`/api/agent/*`); the agent cannot install or list packages for now.
- No private package index, proxy or offline wheel upload; the host reaches `https://pypi.org` directly
  (checked 2026-12-16: `GET https://pypi.org/simple/requests/` = 200 from the host, no proxy env).
- No choice of Python version: the environment uses the host's `python3` (3.12 on Ubuntu 24.04).
- No apt / system packages (e.g. `libpq-dev`, compilers). Libraries that need system build deps are out of scope;
  the install error is shown as is.

## Anti-goals

- Package install code (`setup.py`, build backends, `.pth` files) running as **root** or as the **web app account
  `bsmmidhub`**, which can read `.env.local` (`JWT_SECRET`, `MIDHUB_VAULT_KEY`). A malicious or hijacked package
  must not get MidHub's secrets.
- A MID script, running as `midsvc`, being able to change the shared environment for every other MID.
- A member installing or removing packages through a direct API call because only the button was hidden.
- A shell ever seeing user input (package names go to `pip` as argv, never through a shell).

## Approaches considered

1. **Per-MID environment, Python tab on each MID (A).** Isolated versions, a bad change hits one MID. More to
   build and to maintain, disk per MID. Not chosen: the user prefers less maintenance.
2. **One shared environment, admin page (B) — chosen.** Least maintenance; all MIDs share versions, and a bad
   change affects all of them (mitigated by "Restore previous").
3. **Requirements file in the repo, installed by `deploy/install.sh` (C).** Safest (reviewed in git) but every new
   library needs a commit and redeploy, which contradicts "any library". Not chosen.

## Design

### Accounts and ownership

- New system account **`midpy`** with its **own group `midpy`** (no login, no home;
  `useradd -r -U -s /usr/sbin/nologin -d /nonexistent -M midpy`), created by `deploy/install.sh`. It is deliberately
  **not** in group `midhub`: that group can write `/opt/midhub/mids` (config.xml, MID launch scripts), and code a
  package runs at install time must not be able to touch the MIDs. It owns the environment and is the only account that runs `pip` against it.
- `/opt/midhub/python` is `midpy:midpy`, directories 0755, files 0644/0755 (readable and executable by `midsvc`;
  no secrets in it). Neither `midsvc` nor `bsmmidhub` can write it.
- `install.sh` creates the environment if missing:
  `runuser -u midpy -- /usr/bin/python3 -m venv --system-site-packages /opt/midhub/python` then upgrades `pip` in
  it. Idempotent; it never deletes an existing environment.
- **System libraries stay visible (the user's choice).** The host's apt-installed Python libraries (today e.g.
  `requests` 2.31, `boto3`, `yaml`, `jinja2` 3.1, `cryptography` 41 in `/usr/lib/python3/dist-packages`) remain
  importable, so existing MID scripts keep working after the switch. A package installed in the environment
  shadows the system copy for MIDs. Consequences:
  - `pip list` and `pip freeze` always run with `--local`: the page shows, snapshots store and Restore compares only
    packages installed in the environment. System libraries are never uninstalled by MidHub.
  - The page notes that system libraries are also available and are updated by Ubuntu, not by MidHub (the builder
    may show them in a separate read-only list).

### Running pip (root helper)

The web app cannot run code as `midpy` by itself, so pip runs through the root helper, which already drops
privileges with `setpriv` for `fixOwnership`.

- New helper op(s) covering: install specs, install from requirements text, uninstall names, list, freeze.
  The helper builds the argv itself; the app sends only data. It runs
  `setpriv --reuid=midpy --regid=midpy --clear-groups /opt/midhub/python/bin/pip …` with `HOME` and caches set to
  a `midpy`-owned directory (e.g. `/opt/midhub/python-cache`), `PIP_DISABLE_PIP_VERSION_CHECK=1`,
  `--no-input`, and `--index-url https://pypi.org/simple`.
- Inputs are validated on both sides (app and helper) against a strict pattern: a package name
  (PEP 508 name: letters, digits, `.`, `_`, `-`), optional extras `[a,b]`, optional version specifiers
  (`==`, `>=`, `<=`, `~=`, `!=`, `<`, `>`, with version strings) — **no** URLs, paths, `-` options, `@ url`
  references, `--index-url`/`--extra-index-url`, `-e` or `-r` lines. A requirements file is parsed into such specs
  line by line (comments and blank lines dropped); any other line refuses the whole file with the line shown.
- pip installs can take minutes (large wheels). The current helper limits (`EXEC_TIMEOUT_MS` 120 s, client
  150 s, `MAX_REQUEST_BYTES` 4096) are too small for this op: the builder picks how to allow a longer run
  (e.g. a separate timeout for the pip ops, or a start/poll pair) and a larger request size for requirements text.
- One pip operation at a time (a second request while one runs is refused as busy).
- **Install does not upgrade** (no `--upgrade`): installing a name that is already there reports "already
  satisfied" and changes nothing. Each package row has an **Upgrade** button (`pip install --upgrade <name>`), with
  a confirm that says it affects every MID. *(Builder-check call.)*
- **Requirements files** also accept, per line: environment markers (`; python_version >= "3.9"`), wildcard
  versions (`==2.*`), and `--hash=sha256:<64 hex>` options, including `\` line continuations, as written by
  pip-compile or poetry export. Hashes are passed to pip unchanged (pip then checks hashes for the whole file).
  Everything else in the refusal list above still refuses the file. *(Builder-check call.)*

### MID side: PATH

- `install.sh` writes a systemd drop-in that applies to every MID unit, existing and new:
  `/etc/systemd/system/midhub-mid-.service.d/10-python.conf` (prefix drop-in, systemd 255 on the host) with
  `Environment=PATH=/opt/midhub/python/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin` and
  `Environment=VIRTUAL_ENV=/opt/midhub/python`, then `systemctl daemon-reload`. `renderUnit` is not changed.
- Running MIDs pick it up at their next restart. The page says so.
- **To verify in the first task (spike):** that the Tanuki wrapper and the MID's command execution pass this
  `PATH` through to child processes (e.g. a MID command `python3 -c "import sys; print(sys.prefix)"` prints
  `/opt/midhub/python`). If the wrapper resets `PATH`, fall back to setting it in `agent/conf/wrapper-override.conf`
  (`set.PATH=…`) per MID, and say so in the plan.

### Admin page and API

- Page `/admin/python` titled **Python Packages** (English Title Case labels, Thai sentences, as elsewhere),
  linked from the admin navigation. Members can open it read-only (or see it elsewhere; builder's call) with the
  install/uninstall/restore controls hidden.
- Shows: Python version, environment path, package table (name, version), last change (who, when, what).
- Actions (admin only): Install (one spec per line, or a single spec), Upload `requirements.txt`, Uninstall
  (per row, with confirm), Restore Previous (with confirm, showing what will change).
- Every change runs as a background job with live log output, reusing the existing job UI where it fits.
  The current job engine is keyed by MID name (`Job.midName` is required, `createJob` validates a MID name); the
  builder decides whether to extend it with a non-MID target or run Python jobs separately, as long as the user
  sees progress and the log, and the job survives a page reload.
- API routes are added to the access table in `app/api/access-matrix.test.ts`: list = member, every change = admin
  (`requireAdmin()`).

### Restore Previous

- Before each change, MidHub stores `pip freeze` output (who, when, the change requested) in a new table.
- Restore Previous installs the stored set (`pip install` of the pinned list) and uninstalls packages that are not
  in it. It restores only the latest snapshot (one step back); older snapshots are kept for reference, the builder
  picks the retention (e.g. last 20).
- A restore is itself a change, so it also takes a snapshot first: clicking Restore Previous twice undoes the
  restore (undo/redo between the last two states). The confirm dialog lists exactly what will be installed,
  changed and removed. *(Builder-check call.)*

### Audit

Actions `python.install`, `python.uninstall`, `python.restore`, with the requested specs and the outcome
(succeeded / failed + error tail). No MID name.

### Release

New minor line `v0.6 — Python` (`v0.6.0 — Shared Python`) in `CHANGELOG.md`; `deploy/README.md` documents the
`midpy` account, the environment, the drop-in and "restart MIDs to pick up Python"; `deploy/golive-gates.sh`
gains checks that `/opt/midhub/python/bin/python3` runs, is owned by `midpy`, is not writable by `midsvc` or
`bsmmidhub`, and the drop-in exists.

## Left to the builder

- Exact helper op shape, timeouts and request size for pip (within the rules above).
- Job engine extension vs. a separate runner for Python jobs.
- Table/model names, snapshot retention, page layout and wording.
- Where members see the list (the admin page read-only, or a section elsewhere).
