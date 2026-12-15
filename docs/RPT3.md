# Oracle RPT3 summary refresh

Run `python3 dashboard.py` (or double-click **Start Dashboard.command**).
The server binds to `127.0.0.1` and makes no outbound requests. No dependencies
are added. The browser opens Oracle only when you click a download link.

## Import or refresh

1. Open **Get fresh data** and enter the exact **project** PI name for this folder.
2. Sign into Oracle in your browser. Click **Download summary CSV** to request
   the RPT3 template, CSV format, and both Active and Expired contract statuses.
3. The app watches for a file created or changed after this action. It requires
   an unchanged size and modification time across polls, plus three seconds
   without changes. It stops after ten minutes. If several CSVs arrive, select
   the intended one manually instead of guessing.
4. If Downloads is unavailable, or you already have a file, use **Choose summary
   CSV**. The file goes only to the loopback server. UTF-8 and UTF-16 exports,
   BOMs, supported delimiters and report title rows are handled.
5. A cleaned CSV without `PROJ_PI` is accepted only with the ownership checkbox.
   It remains labeled as manually supplied; ownership cannot be independently
   verified from it. Raw exports always require an exact normalized `PROJ_PI`
   match, even if the checkbox is checked. Neither `P_PROJ_PI` nor `AWD_PI`
   establishes project ownership.
6. Use the separate detail-download button for RPT007 transactions. Download
   links use Oracle's export mode (`_xpt=1`); the manual-viewer fallback uses
   `_xpt=0`. The project, date and RPT07 layout parameters are preserved.
   Select an already-downloaded export with **Choose detail CSV** in that
   section. Files up to 256 MB stream to the local server without requiring
   Downloads-folder access. The importer checks the entire CSV and, when a
   summary exists, requires every project to belong to that folder's summary.
   Identical files are reported as already imported; changed exports are kept
   alongside earlier ones and transaction deduplication handles overlap.
   Import status appears below the selector and the dashboard refreshes.
   Use **Use FDI fallback** to switch back to existing
   FDI files; **Use saved RPT3 summary** restores the native snapshot.

## Snapshot and validation behavior

Only the selected PI's category rows are retained. Personnel identifiers and
unrelated rows are omitted before caching, storing or rendering. The original
CSV is not modified or copied into `data/`. Raw RPT3 files dropped into `data/`
are recognized but not parsed or imported by the legacy FDI/RPT007 importer.

The current snapshot is stored in `data/.rpt3-summary.json` (or that PI's
folder), excluded by `.gitignore` and written with owner-only permissions.
Writes use a temporary sanitized file, flush it, and atomically replace the
snapshot. Reimporting the same content is a no-op unless selecting RPT3 again
from the FDI fallback. Successive RPT3 summaries are never combined, and RPT3
does not mix with older FDI budgets. Detail transactions retain the original
deduplication behavior.

Required amounts, dates, rates and metadata must be present. Duplicate
project/category rows, repeated categories across funding sources, conflicting
project metadata, nonfinite amounts, malformed rows, and nonzero commitments
or transfers are rejected. Missing projects or categories compared with the
saved snapshot are rejected for manual reconciliation. A legitimate removal
therefore also requires review, rather than silently replacing the snapshot.

Report run dates, when present, and file modification times, when available,
are checked against the current snapshot. Files already present when a
download starts are not imported by the watcher. Without a report run date,
file timestamps cannot independently establish the accounting period or
freshness. A syntactically complete but incomplete first export cannot be
proven complete without an independent project inventory.

Amounts remain Decimal values through project aggregation and are converted
to numbers only for the display/API. Category order keeps leading zeros.
Funding source, both F&A rates, report run date (if supplied), import time and
ownership method are retained. A zero sponsor F&A rate remains zero. Historical
indirect spending is included exactly once; F&A is not added to past expenses.

The UI reports status as **Unknown**, shows all RPT3 projects by default, and
excludes them from active projections until the user explicitly verifies their
status. Dates and contract status do not establish project status. Past-end
projects are marked, and the summary labels balances as budget less spending,
not available funds. The existing active-project override remains a scenario
setting, not verification by Oracle.

## Verification

```sh
python3 -m unittest discover tests
node --check static/app.js
node --check static/summary.js
```

Synthetic tests cover PI filtering and privacy, quoted commas, BOM/UTF-16/tab
formats, blank grouping rows, duplicates, multiple sources, zero rates,
fractional cents, malformed and stale exports, atomic failure, idempotence,
source selection, download completion, and preservation of legacy imports.
HTTP tests require permission to bind a loopback socket.

The cleaned baseline is useful for checking totals and dates, but does not
prove inclusion, ownership, or equivalence to FDI. Before considering the
authenticated workflow validated, download a fresh raw RPT3 through SSO/Duo,
compare a same-period FDI Project Summary and RPT3 PDF, and check RPT007 detail
and payroll projections. Nonzero commitments and transfers remain disabled
until their meaning and signs are reconciled. No unattended scheduling or API
authentication is implemented.

## Reading the interface

The overview totals cover all grants. The selected scenario is a separate
subset: deselecting a grant removes it from planning calculations without
hiding its balance card. Closed-grant visibility has its own control.

Without transaction detail, payroll is labeled **not loaded**, rather than
zero people or zero cost. A lifetime spending average includes all costs and
is not presented as a twelve-month trend. A scenario forecast is withheld
until every selected grant has completed-month transaction history, coverage
through the previous month, and no gaps in its recent coverage. Manual people
entries remain available, but do not establish actual payroll. With usable
detail, projections remain estimates based on observed payments and scenario
assumptions, not promises about future funding or employment.

RPT007's `PROJ_NUMBER`, `L_PER_NUM`, `L_PER_NAME`, expenditure dates and
transaction numbers support tracing posted salary charges to grants. The
importer preserves employee IDs through people matching, grant histories,
charts, support splits, and charge lookup. Shared names with different IDs
stay separate, while one ID's name variants remain aliases. Missing-ID rows
are not attached to an ID by name alone. Payroll reconciliation compares
salary/fringe detail totals with the selected summary and exposes unidentified
records, credits, monthly totals, and coverage. These checks do not replace
verification against an independent payroll source.
RPT3 summary rows cannot supply those identities or future commitments.

Historical chart bars use posted salary, fringe, and employee-ID-linked fees,
not planning-rate estimates. Posted indirect costs and unidentified amounts
remain in Other / unassigned grant costs. Net credits are plotted below zero.
Forecast membership separately explains who is modeled, excluded, scheduled,
or on hold and shows the saved assumptions used; planning edits do not rewrite
historical person costs.

Historical conversion entries can have neither an employee name nor an ID.
Their amounts remain in grant spending, but they are absent from named
people's salary histories. Matching total salary and fringe to RPT3 therefore
does not establish complete person-level attribution. A historical payroll
breakdown is needed to resolve these entries; do not infer their recipients.
The People table's default support split reflects the latest paid month,
not all grants that have historically paid the person.
