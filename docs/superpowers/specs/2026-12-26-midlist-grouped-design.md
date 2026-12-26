# MID list grouped by state: design (short)

Date: 2026-12-26. Size: a small change (one component, one view-model helper, their tests).
Mockup: board "B · Grouped by state" on the canvas "MID list panel: design options"
(https://claude.ai/artifact/WBWCJDxQaDHDKvPMJkxHZP#artboard-OptionB).

## Intent

The MID list in the dashboard's left column "does not quite fit together" [user 2026-12-26]. What was
found in the v0.6.3 list [designer]: three lines per row in three type sizes beside a solid 28px tile
that reads as a Play/Stop button; the state said twice in a row (tile and word); the line
"Running · 12 วัน 3 ชม. · 1.4 GB" is cut off at the 224px column; the "AgentHub" pill takes room from
the name.

## Goals, non-goals

- Goal: a MID that needs attention is the first thing seen; every row fits the 224px column without
  cutting off its name or its state.
- Non-goals: the detail panel, the toolbar, `/api/mids`, polling, how a MID is selected, and the
  phone layout (list above panel) stay as they are.
- Anti-goal: a state that can be told only by colour.

## Approaches

- A, quiet rows: two-line rows with a status dot, order unchanged. Smallest change.
- **B, grouped by state: picked [user 2026-12-26].** Problems come first; costs a heading per state
  and rows that move when their state changes.
- C, cards above a full-width panel: more room for Files and Logs, but leaves AgentHub's
  list-on-the-left layout and wraps past five or six MIDs.

## Design

Everything below is the designer's call unless marked.

- **Groups**, in this order, each shown only when it has a MID: Needs Attention (tones `failed` and
  `unknown`), Working (`busy`), Running, Stopped. Inside a group the MIDs keep the order the API
  gives. The tone is `statusView`'s, so nothing new decides a state.
- **Group heading**: a dot in the group's colour, the group's name, the count. It is a real heading
  and labels its list. The "MID Servers · N" line goes: the groups carry the counts.
- **Row**, two lines:
  - line 1 left: the name (mono, semibold), then a small AgentHub icon when `agentAccess` is on
    (accessible name and tooltip "AgentHub access on"; replaces the text pill)
  - line 1 right: Running → memory; Working → the status label (Installing, Starting, Upgrading…);
    Needs Attention → the status label (Failed, Install Failed, Uninstall Failed, Unknown);
    Stopped → nothing
  - line 2 left: the instance. A host that ends in `.service-now.com` shows without that ending
    (`acmeprod`); any other host shows whole; none shows "No Instance". The tooltip has the whole host.
  - line 2 right: Running → uptime in its largest unit ("12 วัน"), the whole uptime in the tooltip;
    Working → "Step 3 of 7" when the job's step is known
  - a job with a known step keeps its progress bar, under the row
- **Selected row**: the blue-50 fill plus an inset blue-300 ring, the name in brand navy;
  `aria-current` as now.
- **Colour is never alone**: the heading names the state in words, so the 28px status tile
  (`StatusTile`) is no longer used by the list and is removed if nothing else uses it.
- Dark mode uses the tokens the list uses now.
- Accepted cost: a row changes group when its state changes (a poll can move it). The selection
  follows the MID, not the position.

## For the builder

- The grouping and each row's two right-hand values are a pure function in `lib/ui/status-view.ts`
  with unit tests; `components/MidList.tsx` only renders it. `listDetail` goes if nothing else uses it.
- `components/MidList.test.tsx` is rewritten for the new markup (group order, hidden empty groups,
  short instance, icon in place of the pill, `aria-current`, the progress bar's width).
- Ships in v0.6.4 together with the new typefaces (nothing of v0.6.4 is committed yet): the
  changelog entry gains the list's lines and the release name covers both.
