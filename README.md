# UTKGrantDashboard++

**Download both Oracle reports directly from the dashboard.** In
[Tova Holmes's original UTKGrantDashboard](https://github.com/trholmes/UTKGrantDashboard),
you open the Oracle PI Dashboard, enter the project principal investigator
(PI), and manually export the FDI Project Summary as a CSV. UTKGrantDashboard++
requests the **RPT3 financial summary** directly and keeps FDI as a fallback.

Sign in to Oracle in your browser, then use **Get fresh data**.

1. **Download summary CSV** requests RPT3 for the project PI you enter,
   including Active and Expired contracts.
   Oracle may return additional rows. Before saving the summary, the dashboard
   checks the project PI on each raw row and keeps only matches.
2. **Download detail report CSV** uses the same **RPT007** transaction report
   as Tova's version. This fork requests a CSV export for the selected projects
   and dates by default. You can still open the report viewer for a manual export.

If the dashboard can't detect a download, use **Choose summary CSV** or
**Choose detail CSV** to import the file. [Jump to quick start](#quick-start).

## What changed in this fork?

Both versions let UTK PIs review grant balances, look up charges, and model
staffing changes locally. This fork also reconciles payroll by grant and
shows when each grant is projected to run short.

| Area | [Tova's original version](https://github.com/trholmes/UTKGrantDashboard/tree/5322c7d1391c617de2ba46e54e07fd639bca9845) | UTKGrantDashboard++ |
| --- | --- | --- |
| Summary download | Manually export the FDI Project Summary in Oracle. | Request the RPT3 CSV directly and filter by project PI on import. |
| Transaction download | Builds an RPT007 link with projects and dates in viewer mode (`_xpt=0`). | Uses CSV export mode (`_xpt=1`) by default and keeps the viewer as a fallback. |
| Payroll | Groups payroll charges by name. | Matches employees by ID, flags missing IDs, and compares salary and fringe totals from the summary with RPT007 transactions for each grant. |
| Cost history | Estimates historical fringe and indirect costs using rates. | Compare posted and incurred costs by employee. See salary, fringe, estimated overhead, tuition and student fees, plus projected annual payroll and grant coverage. |
| Forecasts | Draws from a shared balance, starting with the earliest-ending grant. | Tracks each grant's assigned costs and first funding gap, even when the overall balance is positive. Shows who is included and why. |
| Budget plans | Shows current grant budgets and spending. | [Budget vs. Actual](#budget-vs-actual) compares an optional original budget with Oracle spending, grant-year activity and estimated costs at grant end. |
| Review | Shows grant cards and spending alerts on one page. | Adds a [Ledger Reconciliation](#ledger-reconciliation) checklist with local history, a **Needs attention** panel, and checks for report age and coverage by grant. |
| Code updates | Restart the server manually after changing Python files. | [Detects local code changes](#apply-a-code-update) and offers a restart or page reload. |
| macOS | Starts manually in Terminal. | Adds optional [background startup at login](#start-at-login-on-macos). |

## Quick start

[Download the ZIP](https://github.com/lplatter/UTKGrantDashboardplusplus/archive/refs/heads/main.zip)
and extract it, or clone the repository with Git. Both use the default
`main` branch.

```sh
git clone https://github.com/lplatter/UTKGrantDashboardplusplus.git
cd UTKGrantDashboardplusplus
```

1. **Start the dashboard.** Python 3.9+ is required. On macOS, double-click
   `Start Dashboard.command` or [enable background startup at login](#start-at-login-on-macos).
   On Windows, use `Start Dashboard.bat`.
   From a terminal, run `python3 dashboard.py` (or `py -3 dashboard.py`
   on Windows). Manual startup opens `http://127.0.0.1:8787` in your browser.
2. **Import the summary.** Open **Get fresh data**. Under **Download summary —
   budgets and spending**, enter the exact project PI name and click
   **Download summary CSV**. Sign into Oracle in that browser as needed.
   Select the downloaded RPT3 file using **Choose summary CSV**. If Downloads
   is readable, the app can also discover a newly completed summary after
   you start a download.
3. **Import transactions.** Under **Expenditure detail report**, choose
   projects and a date window, then click **Download detail report CSV**.
   For a first import, use **Everything**. Once downloaded, use **Choose
   detail CSV** in that section. Large reports take time to download,
   upload to the local server, and parse.
4. **Check confirmation.** The summary selector reports row count, project
   count, and ownership check. The detail selector reports **Imported** or
   **Already imported**. Successful imports refresh the dashboard; its header
   shows summary dates and transaction coverage.

Both selectors work without server access to Downloads. A file appearing in
browser download history does not by itself confirm a dashboard import.
For raw Oracle summaries, leave the **already-cleaned CSV** checkbox unchecked.
Use it only for a deliberately cleaned file without `PROJ_PI`; it records
manual ownership confirmation and never bypasses filtering on raw reports.

## What the dashboard shows

![Grants tab comparing three fictional projects, with category budgets, remaining balances, monthly spending charts, and forecasts](docs/screenshot.png)

*Stellar Dynamics is $1,020 over its travel budget even though the grant
still has funds remaining overall. All projects, people, and amounts shown
are fictional.*

To explore a separate sample dataset, run `python3 demo/make_demo_data.py`,
then `python3 dashboard.py --data demo/data --no-inbox --port 8790`.

- **Views:** use the Overview, Grants, People, Forecast, Budget vs. Actual, Ledger Reconciliation,
  Payroll Reconciliation, Transactions, and Data & imports tabs. Switching tabs
  preserves in-page filters and edits. Links such as `/#people` and
  `/?pi=Holmes#forecast` open a view directly. Reload and browser Back/Forward
  retain that navigation.
  Arrow keys, Home, and End navigate the tab strip. An empty workspace opens
  Data & imports by default, and **Get fresh data** opens that tab directly.
- **Overview and Forecast:** Overview shows balances across all grants,
  Needs attention, and data freshness; Forecast holds the selected planning scenario. Deselecting a grant
  does not hide its balance card in Grants.
  **Forecast membership** lists included, scheduled, excluded, and on-hold
  people, with reasons, last paid month, salary/fringe/fee assumptions,
  support shares, expected end dates, and scheduled pay changes.
- **Grant balances:** budget, spending, and remaining amounts by category;
  transaction history and spending averages where detail is available.
- **Needs attention:** links to grants nearing or past their reported end,
  forecast funding gaps, excluded people, reconciliation differences,
  unidentified payroll, and stale, missing, or undated reports. It also includes
  rule-based review prompts such as category overspending.
  These are screening heuristics, not confirmation of sponsor policy or
  permission to rebudget.
- **People** shows [cost by person](#cost-by-person), payroll history and support
  splits. Edit planning assumptions for hires, departures and pay changes separately.
- **[Ledger Reconciliation](#ledger-reconciliation)** groups charges by accounting
  period and tracks your monthly review checklist, notes and approval history.
- **Payroll Reconciliation** compares salary and fringe totals by grant and
  shows employee attribution, unidentified charges, credits and monthly breakdowns.
- **Charge lookup:** dated and undated transactions, expenditure types,
  descriptions, vendors, and transaction numbers from loaded detail exports.

RPT3 does **not** provide project status. Projects remain visible as **Unknown**,
with an explicit confirmation control for including them in active projections.
Past-end balances are budget less spending, not confirmed available funding.

Without transaction detail, payroll is labeled **not loaded**. A lifetime
spending average is not a twelve-month trend or funded-through forecast.
Forecasts require completed-month history for every selected grant, coverage
through the previous month, no recent coverage gaps, and named personnel where
payroll costs are present. These checks do not establish that every historical
salary charge has an identified recipient.

### Cost by person

In **People**, select an employee, a grant or **All grants**, and a calendar
year or **All years**. The summary shows the latest month with net payroll
activity in that selection, total estimated payroll by grant, tuition and
student fees. The chart stacks salary, fringe and estimated overhead. Tuition
and student fees each have a separate bar when present. Credits reduce the
totals. The table below shows the amounts by month and grant.

- **Posted** (default) uses the RPT007 accounting date. Use it to compare
  with **Ledger Reconciliation**, which always uses accounting periods.
- **Incurred** uses the expenditure date. Use it to understand when costs
  arose. A December salary correction posted in March appears in March under
  **Posted** and in December under **Incurred**. Notes below each affected
  row show the amount and the other month. These amounts are already included.

The year filter follows the chosen date. A charge missing that date is
excluded from that view. Charges without an employee ID stay out of both
views. Check **Data & imports** for coverage before interpreting a quiet month.

**Estimated payroll cost** adds recorded salary and fringe to estimated
overhead on both. For example, **$1,000** in salary and **$100** in fringe at a
50% sponsor rate give **$550** in estimated overhead and **$1,650** in payroll
cost. The dashboard uses the current RPT3 sponsor rate, falling back to a
consistent RPT007 sponsor rate. Historical rates may differ. A reported 0%
is valid. Missing rates leave the affected estimates blank (—). The dashboard
rounds amounts by accounting month and carries the same cents into the
incurred view. The grant ledger counts actual indirect charges once.

**Tuition** and **Student fees** stay separate from payroll and from each
other. Only charges identified as such in the report appear in those columns.
A dash means there was no matching charge. A zero can reflect offsetting credits.

#### Projected annual payroll and funding

The estimate covers the current month and the following 11 months, even
when you select a past year. It uses the same selected grants, support
shares, salary, fringe, F&A, seasonal pay months, scheduled changes, August
raises and employment dates as **Forecast**. A grant filter narrows the
estimate to that grant's share. The separate fee allowance uses the editable
annual fees assumption. It does not classify student fees as tuition.

The annual figure includes planned payroll beyond a grant's end so you can
see the cost of continuing support. Each grant's estimated coverage stops
at its planned end, the employee's planned end or the month before the first
funding gap, whichever comes first. Coverage accounts for everyone on that
grant, other spending, commitments and scenario adjustments. Another grant's
surplus cannot extend it automatically. This is a planning estimate. Check
**Forecast** for excluded grants, missing evidence or payroll exclusions.
Changing the history view leaves planning assumptions and ledger reviews intact.

### Charges by purpose

Expand a grant in **Ledger Reconciliation** to see net salary, fringe benefits
and student fees separately for each person in that accounting month. Expand
a total to see the underlying charges and credits. Salary here means the amount
charged to that grant, not the employee’s full salary or take-home pay.

In **Transactions**, select grants and an expenditure date range, then filter
by name or employee ID. For example, type `salary Alex` to see just Alex's
salary lines. Totals follow the filter and stay separate by grant, employee
ID and charge type. Unverified names and undated lines are labeled separately.
A late posting can appear in different months in these two views.

<a id="monthly-review"></a>

## Budget vs. Actual

Open **Budget vs. Actual** (`/#budget`) to compare a grant's original plan
with its current Oracle budget and spending. Plans are optional per grant.
Leaving a grant without a plan creates no alerts and has no effect on
imports, reconciliation, or forecasts.

1. Select a grant and click **Add budget plan**.
2. Choose a saved **UTK Budget** workbook (`.xlsx`, up to 8 MB) or enter
   amounts manually. **Grant total by category** starts with the current
   Oracle budget. **Enter yearly budgets** starts with zeroes and uses
   anniversaries of the grant start date, including a shorter final year.
3. Review the dates, category totals and differences from Oracle. Confirm
   the grant yourself, since the same dates can apply to several grants.
   Click **Save budget plan** to keep the comparison locally.
4. Use **Manage plan** to edit a manual plan, replace a plan after review
   or remove it. Each grant has one saved plan. Refreshing Oracle data or
   editing a forecast leaves that plan intact.

The workbook importer supports the UTK template with a **UTK Budget**
sheet, up to five annual columns L–P and totals in Q. It checks the project
dates, row labels, annual totals and category totals. Supplies are split
out of the other direct cost subtotal to avoid counting them twice.
The importer reads saved cell values without running Excel formulas.
Recalculate and save in Excel before import. Use manual entry for other
layouts, unavailable formula results or changed project dates.

### Reading the comparison

- **Full grant** shows the original plan alongside the current RPT3
  budget and spending (or FDI when selected). **Plan less actual**
  measures unspent plan dollars. Negative amounts indicate an overrun.
  This difference excludes commitments and does not establish available funds.
- **Grant years** use RPT007 accounting dates and include credits.
  Select a year in **Period** for category details. Compare the full
  year's plan with spending through the displayed date. Missing coverage,
  gaps or undated postings can leave actuals blank. Check **Data & imports**
  before drawing conclusions. Postings outside the plan dates can make the
  yearly total differ from the summary.
- **Projected at end** appears for a grant in an active Forecast. It
  replaces current-month expenses with the modeled full month, then uses
  the scenario's staffing, fringe, overhead, fees and other spending through
  its end date. The category split for other spending estimates direct costs
  from the last 12 completed months and applies the grant's F&A rate.
  With no usable mix, this amount appears as **Unallocated trend**.
  Check the Forecast tab for exclusions. Workbook rates are for reference.
- **Graduate support** shows workbook assumptions and identifiable detail
  charges. Each employee ID with positive net graduate salary in an
  expenditure month counts once, even for partial support. Those counts
  can differ from budgeted person-months. Tuition includes differential
  tuition and stays separate from student fees. A dash means a matching charge or sufficient detail
  is unavailable. These rows are already part of the category totals.

The dashboard stores plan figures in `.budget-plans.json` inside the active
workspace's data folder. It does not copy the workbook. The plan file is
excluded from Git.

## Ledger Reconciliation

Use **Ledger Reconciliation** (`/#monthly-review`) to prepare for a monthly
project ledger approval in DASH. Use **Payroll Reconciliation** (`/#reconciliation`)
to compare salary and fringe totals across the loaded reports.

Use **Set DASH approval link** once to save a reusable HTTPS bookmark for
**Ledger Reconciliation and Approval** after signing in to DASH. Use the
Oracle or UT page address without sign-in codes or tokens. The link stays
in this browser for this workspace. **Open DASH approval** opens a new tab.
Use **Edit link** to replace or remove it. Approval still happens in DASH.

1. Refresh the summary and RPT007 detail under **Data & imports**. Choose
   **Everything** if you need to check older periods outside the top-up window.
2. Select the same month as in DASH. The default is the last completed month.
   July is Period 01, August is Period 02 and June is Period 12. The list
   includes every project in the selected summary, even if excluded from a forecast.
3. Expand a grant. Compare **Through** figures to the cumulative DASH ledger
   and the highlighted **activity** column to that month's postings. Open a
   category or employee to inspect transaction numbers, dates, amounts and
   descriptions. Check **Needs attention** for retroactive charges, credits,
   missing employee IDs and date problems. A posting can appear in several
   groups and contributes to monthly activity only once.
4. Compare against the supporting documents in DASH. Use **Save draft** to
   keep notes, checklist progress or an open question for the business manager.
   The question stays local. Resolve it and complete all five checks to
   **Mark reviewed**.
5. Approve in DASH. Afterwards, **Record DASH approval** saves your own
   confirmation locally. The dashboard never submits, retrieves or verifies
   an official approval. **Reopen review** resets the checklist and keeps
   notes and the local activity log.
6. **Review history** shows the last 12 completed months and saved periods.
   **Reload review** reads the latest local files and review records. If
   transaction details through a saved period change, even at the same net
   total, or coverage becomes incomplete, inspect the flagged months and
   repeat the checklist. For the selected month, the alert lists affected
   transaction numbers. A later month's ordinary spending leaves earlier
   reviews intact.

### How to read the figures

- The review uses RPT007 accounting dates (`L_ACCT_DATE` and `NL_ACCT_DATE`).
  The charts and transaction lookup still use expenditure dates. For example,
  June travel posted in July counts in July's **Retroactive** amount, which
  is already included in July's expenses.
- The opening and closing totals come from transaction history. **Current
  budget** uses the selected summary. **Remaining** subtracts cumulative
  spending from that budget. Historical budget revisions and commitments are
  unavailable, so verify them in DASH.
- A missing or conflicting accounting date leaves that charge unassigned.
  An open month, unresolved posting dates or missing verified coverage for
  the period blocks completion. Drafts remain available. A gap earlier in
  the grant hides cumulative figures until full history is available.
  Check the latest export date too. A covered period can still receive corrections.
- Records are saved per project and month in `.monthly-reviews.json` inside
  the active data folder. This private file contains notes, status changes,
  transaction references and fingerprints for detecting edits. Include it in
  local backups. Keep it out of Git and shared folders.

For a fictional example, generate the demo data above, open **July 2026 ·
Period 01** and expand the Physics Foundation grant to inspect a June travel
charge posted in July.

## Summary reports: RPT3 or FDI

### Oracle RPT3 — preferred workflow

The download requests the RPT3 layout and Active and Expired contract statuses.
Raw rows are filtered by exact, whitespace- and case-normalized `PROJ_PI`.
The requested PI parameter and award PI do not establish project ownership.

Only validated PI-specific rows are stored in `data/.rpt3-summary.json`.
The selector does not copy the raw summary into `data/`. Merely putting an
RPT3 CSV there does not activate it: use **Choose summary CSV** to import it.
When a validated RPT3 summary is active, raw CSVs in the folder appear under
**Other local summary files** in Data & imports, without a warning banner.
They are not automatically compared with the saved summary for freshness.
Manual summary selection accepts up to **1,500,000 bytes**; larger summaries
require the download watcher.

Each accepted summary replaces the previous snapshot atomically, without
adding earlier summaries or mixing RPT3 and FDI budgets. Invalid exports leave
the saved snapshot intact. Checks include required values, duplicate categories,
conflicting metadata, stale report/file dates, and projects or categories
missing from the saved snapshot. Nonzero commitments or transfers are rejected
pending reconciliation.

Oracle run dates with AM/PM and `EST`/`EDT` are supported. Report date and import
time are separate: importing today does not make an old report current.
See [RPT3 behavior and validation limits](docs/RPT3.md).

### FDI Project Summary — alternative

Expand **Alternative: FDI summary**, open the PI Dashboard, select **Project
Summary**, enter the project PI, and export **Data → CSV**. Do not use Award
Summary or an Excel export.

When Downloads is readable, the file appears with an **Import** button and
may import automatically while the watcher is active. Otherwise, copy the
FDI CSV into the active data folder and click **Reread local files**.
If RPT3 is selected, use **Use FDI fallback** to switch sources;
**Use saved RPT3 summary** switches back. For multiple FDI exports, the newest
file wins per project.

## Expenditure detail reports

RPT007 supplies posted labor, fringe, and non-labor history. It supports
payroll estimates; it does not establish current appointments or commitments.

**Choose detail CSV** accepts files up to **256 MB**, including supported
UTF-8/UTF-16 exports and title rows. The file streams to the loopback server
and is checked for detail-report columns, complete rows, and valid project
numbers. If the folder has a summary, every uploaded project must belong to
that summary's project set.

After validation, a copy is saved in the active data folder with owner-only
file permissions. The original remains unchanged. Identical content is
reported as **Already imported**, even under a different filename. Different
content with the same filename is saved under a numbered name. Overlapping
transactions are deduplicated when parsed.

The optional Downloads watcher runs for ten minutes after starting a detail
download. It waits for the file to settle and imports new recognized exports
when **Import new exports automatically** is enabled. If access is denied,
the page reports **Download discovery unavailable**; use the selector instead.
You can also copy a detail CSV into `data/` and click **Reread local files**.
Directly copied files bypass the selector's upload validation.

If Oracle opens a viewer or nothing downloads, expand **Nothing downloaded,
or using Safari?** for the manual viewer, raw URL, bookmarklet, and layout
setting. Download links use `_xpt=1`; the manual viewer uses `_xpt=0`.
A viewer opening does not by itself prove that the layout has changed.

### Refreshing and topping up

Refresh the summary for new balances and import another detail report for
new transactions. Choose **Just what's new** for a top-up or **Everything**
for full history. Saved window choices are retained; the choice does not
necessarily switch to top-up after your first import.

Top-ups normally start three months before existing coverage ends. Gaps or
projects without history can move that date earlier. Read the window
explanation before downloading. Overlap helps capture late postings but
cannot guarantee that every retroactive adjustment is included.

Oracle exports a cartesian product of labor and non-labor rows. The parser
deduplicates each side separately, both within files and across files.
Transaction identity includes project, transaction number, date, type, person
identifiers where available, amount to the cent, and descriptive fields.
Payroll reconciliation compares deduplicated labor totals with the selected
RPT3 or FDI summary. It does not connect to an independent payroll system or
establish that report periods are equivalent.

Imports refresh the page automatically. **Reread local files** only reads
files already on disk; it does not download reports. Detail parsing is cached
until files change, and the header displays progress.

## People, salary attribution, and planning limits

Project numbers tie charges to grants. Historical salary totals are net of
credits and reversals. Employee numbers are retained as strings, including
leading zeros, and used throughout people matching, grant histories, charts,
support splits, and charge lookup. Different IDs with the same name stay
separate; names attached to one ID remain aliases of the same person.
Name-only records stay separate and explicitly unverified; a matching name
alone never attaches their charges to an employee ID.

Payroll reconciliation displays summary, detail, difference, and amounts
without employee IDs for salary and fringe on every grant. Expand a grant
for employee totals, aliases, date ranges, sources, credits, and monthly
history. Missing detail or summary categories appear as unavailable, not zero.
Matching totals are assessed to the cent using decimal aggregation; compare
report dates and coverage before interpreting a difference.

Historical rows such as **UT Conversion Costs** may lack both names and
employee IDs. They remain in grant spending but cannot be assigned to named
people. Resolving them requires a historical payroll breakdown; do not infer
recipients from matching amounts or grants. A populated People table does
not establish complete salary attribution.

The default support split reflects the person's **latest month with net salary
activity**, not their complete historical grant list or current appointment.
The initial salary estimate averages the last three nonzero salary months.
Monthly net amounts of $1 or less are omitted from the person-history display.
Fringe and fee estimates are planning inputs from the loaded records, not
independently verified rates.

People values are editable and saved locally; existing saved values are not
automatically overwritten when a refreshed report changes an estimate.
Legacy name-based settings migrate to an employee key only when the name or
alias has exactly one match; values and hidden-person choices are preserved.
Ambiguous or missing identities remain flagged for review and excluded from
forecasts. Manual scenario people are not automatically merged with payroll.
Use **change split**, expected end dates, and scheduled pay changes for
scenarios. Removing a payroll person keeps them hidden until restored.
These edits affect forecasts, not historical charges.

Recent salary rows without employee IDs block the selected scenario forecast,
even when other employees on the grant are identified. Older unidentified
conversion charges remain visible without being treated as current payroll.
A latest-month net credit or negative grant share requires a reviewed planning
split rather than automatically supplying a misleading allocation.

Planning uses salary, fringe, support shares, fees, and each award's F&A rate.
Selected RPT3 summaries supply the sponsor F&A rate, including zero; otherwise
the app uses detail metadata or a budget-derived estimate. Escalation assumptions
are editable. Historical expenses already include posted indirect costs;
F&A is not added to them again.

Forecasts keep a separate balance for each selected grant. Each grant pays only
its assigned personnel costs and its own other-spending trend. Surplus funds
on another grant never automatically cover a shortage. The forecast table shows
each grant's planned end, first funding gap, balance at that end, and unfunded
costs through the modeled horizon (the latest selected grant end). Grant-card
projections use the same calculations. The combined balance chart can stay
positive even when an individual grant has a funding gap.

Planned personnel costs continue after an earlier grant end and are shown as
unfunded, until the person's planned end or the overall horizon. The grant's
other-spending trend stops at its end. End dates are modeled by month, including
the final month, rather than prorating partial months. The current month is
modeled in full: its posted costs are added back to the opening balance first.
Negative balances are preserved. Expected additional funding is a scenario
assumption applied immediately to that grant only; it is not confirmed funding.

### Data freshness

Overview shows a compact freshness summary; **Data & imports** lists each
grant's export date, accounting coverage, latest posted charge, local file
modification date, and source files. A report is recent when its run date is
within 30 days of the dashboard's analysis date. Transactions additionally need
coverage through the previous month's end with no known coverage gaps; a
requested window extending beyond the report's run date does not prove current
coverage. Refreshing one grant does not refresh another grant's status.

RPT007 run dates are retained separately for each project and source export.
Missing, invalid, or inconsistent run dates remain unknown. RPT3 import time
and local file modification dates are displayed separately and never substitute
for report dates; FDI report freshness remains unknown when its run date is not
available. A quiet grant can have an old latest charge and a recent export.
Reload recalculates freshness but does not fetch new Oracle data. Recent exports
do not establish completeness, and top-ups do not revalidate all older history.
Forecasts retain their existing evidence gates and additionally warn about
stale or unknown source dates; a visible scenario is not proof of fresh inputs.

Historical person bars in grant and forecast charts use recorded salary, fringe, and employee-ID-
linked fees for each grant and month. Changing planning salary, fringe, fees,
or F&A assumptions does not change historical bar values; removing a person
from the forecast does not remove their past charges. Grant-level indirect
costs, unidentified payroll, unlinked fees, and other charges remain in
**Other / unassigned grant costs**. Net credits are drawn below zero and included
in monthly net totals. Undated charges remain in reconciliation/charge lookup
but are not assigned to a chart month. Lighter bars show modeled future costs.

The membership panel uses the same eligibility decisions as the cost model.
It exposes the two-month recency rule, seasonal faculty salary months, manual
support overrides, future starts, departures, and hidden people. Eligible
people show **On hold** when data checks prevent a forecast. Historical charts
do not depend on these membership decisions. Changing grant selection does
change which grants the overview aggregates.

Review forecast membership for people without recent payments, especially
seasonal faculty salary. A funded-through estimate depends on coverage,
named payroll, settings, and modeled costs; it is not a funding guarantee.

## Local storage and security

- The server binds to **127.0.0.1** and checks supplied Host and Origin headers
  for loopback hosts. It is intended for personal local use, not public
  deployment or use as a shared authenticated server.
- Analysis makes no outbound requests and loads no CDN assets or analytics.
  Oracle links open in your browser using its sign-in and send report
  parameters to Oracle. Local analysis works offline; downloads need a network.
- Selected files go only to the local server. Detail/FDI exports, the sanitized
  RPT3 snapshot, and scenarios live under `data/` or the selected PI subfolder.
  `--data` can choose a different storage root.
- `--no-inbox` disables the Downloads watcher without disabling selectors.
  Original selected/downloaded files are not moved or deleted by import.
- Financial files and settings under the repository's `data/` are git-ignored.
  Do not force-add them or put private exports in tracked folders. Repository
  updates do not contain your local financial data.

## Running and updating

The launchers require an existing Python installation; do not assume Python
is bundled with macOS. The Windows launcher checks `py -3` and `python`, and
shows installation instructions if neither is available. Application code
uses Python's standard library. Comparisons involving older, timezone-less
summary dates also require `America/New_York` timezone data available to
Python's `zoneinfo`; this repository does not bundle that database.

```sh
python3 dashboard.py --no-browser --port 8787
python3 dashboard.py --data /path/to/exports
python3 dashboard.py --downloads /path/to/downloads
python3 dashboard.py --no-inbox
```

For manual startup, keep the launcher or terminal open and stop with Ctrl-C.

Command-line detail links are also available:

```sh
python3 spn_reports.py SPN107048 SPN107049 --from 2025-01-01 --open
python3 spn_reports.py --from-data data --top-up --open
python3 spn_reports.py --from-data data --installer install.html
```

CLI `--from-data` project discovery reads FDI Project Summary CSVs, not the
native RPT3 snapshot. For RPT3-only folders, use the dashboard or pass project
numbers explicitly. `report_source.json` overrides detail-report host,
catalog path, layout, and parameters. The RPT3 URL is configured separately
in `rpt3.py`.

### Apply a code update

Run `git pull --ff-only` in the dashboard folder. If you use ZIP downloads,
update the code in the same folder and preserve the entire `data/` folder,
including the hidden `.rpt3-summary.json` and scenario settings in `config.json`.

The dashboard checks local files when you open or return to the tab and every
30 seconds while it is visible. It never checks GitHub or pulls updates for
you. Once the update has finished, use the button in the header.

| Button | When it appears | What it does |
| --- | --- | --- |
| **Restart dashboard** | The running Python code has changed on disk. | Restarts the local server on the same port with your existing data and download settings, then reloads your current workspace and tab. |
| **Reload page** | Only the browser files changed, or another tab already restarted the server. | Refreshes this tab without restarting the server. |

The button saves pending scenario edits in this tab first. Finish any imports
and save changes in other tabs before restarting. A server restart affects
all open workspaces. Updating reports or editing settings does not trigger
the banner. **Reread local files** refreshes grant data only.

**Upgrading from a version without these buttons?** Restart once using your
usual launcher and refresh the page. For macOS login startup, double-click
**Enable Dashboard at Login.command** again. Use the same steps if the page
does not reconnect after an update.

### Start at login on macOS

This is optional. Cloning the repository or running the normal launcher leaves
your login settings unchanged. Install Python 3.9+ and put the dashboard in
a folder you plan to keep. Each Mac account can enable one copy at a time.

1. If you started the dashboard manually, press **Control-C** in its Terminal
   window to free port 8787.
2. Double-click **Enable Dashboard at Login.command** in the dashboard folder.
   Wait for the running message, then close Terminal.
3. Open and bookmark [your dashboard](http://127.0.0.1:8787/). The service
   starts immediately and at each login without opening a browser or Terminal.
   Use the bookmark instead of starting another copy.

To stop the service and remove it from login startup, double-click
**Disable Dashboard at Login.command**. Your reports and settings stay in
`data/`. If you change Python installations, run **Enable** again to update
the interpreter path. Before moving or replacing the dashboard
folder, disable the service, preserve `data/`, then enable it in the new folder.

You can also run any of these commands from the dashboard folder in Terminal
as your own user, without `sudo`.

| Action | Command |
| --- | --- |
| Enable or restart | `python3 macos_login.py enable` |
| Check status | `python3 macos_login.py status` |
| Stop and disable | `python3 macos_login.py disable` |

The installer creates `~/Library/LaunchAgents/local.utkgrantdashboard.plist`
using your Python and dashboard paths. macOS restarts the service if it
crashes. It listens only on `127.0.0.1:8787`. Other users on the same Mac
may be able to reach the dashboard while it runs. It uses the existing local
data and does not sign in to Oracle or schedule report downloads.

If the page is unavailable, run the status command, check macOS **Login Items**
and make sure port 8787 is free before enabling again. If macOS restricts
Downloads access, use the CSV selectors in **Data & imports**.

## Several PIs on one machine

The **Workspace** dropdown is always available. **My grants** opens the main
data folder. **Other PI** asks for a name and creates a separate workspace;
cancelling leaves the current workspace unchanged. Existing workspaces appear
as **Other PI: Name**. Each has its own summary, exports, People settings, and
scenarios. You can also make a subfolder such as `data/Holmes/`; its URL includes
`?pi=Holmes`. Switching workspaces does not download data or grant report access.

Switch folders before importing. RPT3 validates the confirmed PI. Detail file
selection checks against the folder's summary projects when available.
Downloads suggestions use PI names or sampled project numbers; they are not
complete ownership audits. Manually copying files bypasses upload checks.

`data/report_source.json` applies to all PI folders; a PI-folder file overrides
it there. Parsed data is cached for the three most recently viewed folders.

## Development and validation

```sh
python3 -m unittest discover tests
node --check static/app.js
node --check static/summary.js
node --check static/payroll.js
node --check static/updates.js
```

Tests cover summary ownership filtering and atomic replacement, dates,
malformed exports, large manual detail uploads, duplicate imports, discovery,
PI isolation, transactions, charge lookup, caching, and forecast evidence.
HTTP tests bind a loopback socket. Frontend behavior tests need Node and are
skipped without it; Node is not needed to run the dashboard.

Synthetic tests do not establish that an export is complete or its charges
are correct. Reconcile salary and fringe by project against a same-period
summary, then review employee IDs, missing identities, adjustments, and
person–grant–month totals. See [the RPT3 guide](docs/RPT3.md) for validation limits.

## Related tools

[`salary_reconciliation/`](salary_reconciliation/README.md) is a separate
business-office tool for reconciling Labor Distribution with General Ledger
DetailBalances and examining Fund Line Items. It does not run automatically
as part of the dashboard.

For another institution, see the repository's
[dashboard-building skill](.claude/skills/build-pi-budget-dashboard/SKILL.md).
Colleagues should obtain their own exports; private reports and scenarios
should not travel with the repository.
