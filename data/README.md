# data/

Put your CSV exports here:

* the **PI Dashboard** export (budget vs. actuals by project and category)
* one or more **expenditure detail report** CSV exports

For **RPT3 summaries**, use **Choose summary CSV** in the dashboard. The app
saves validated PI-specific rows in the hidden `.rpt3-summary.json` snapshot;
putting a raw RPT3 CSV here does not import it. Preserve that snapshot when
moving or backing up this folder.

The dashboard's **Get fresh data** section offers **Choose detail CSV** to
import a downloaded report into this folder. Automatic discovery also works
when the dashboard can read Downloads. Any `report_source.json` you
put here overrides where that download points (host, catalog path, report
layout name).

Looking after several PIs? Make a folder in here per PI (`Holmes/`,
`Doe, Jane/` — the dashboard's **+ New PI folder** button does it) and keep
each PI's exports in their own folder; the page header then has a menu to
switch between them, and each folder gets its own saved scenarios.

Everything in this folder except this README is git-ignored (subfolders
included). Do not force-add financial files to Git. Saved
scenarios live here too (`config.json`).
