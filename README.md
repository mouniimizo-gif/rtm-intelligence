# RTM Intelligence

Internal **Route to Market** desktop application for Windows 10/11: customer outlets,
territories, beat planning, route planning and coverage analytics.

- No login, no accounts, no cloud: everything is stored in a **local SQLite database**.
- Electron + React + Vite + TypeScript, secure IPC (see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)).

## Status

| Module | Status |
|---|---|
| App shell, sidebar navigation | ✅ Built |
| Local database, migrations, backups (engine) | ✅ Built |
| Dashboard (shows labelled **demo data** until customers exist) | ✅ Built |
| Customers: list, search, filters, add/edit, customer types | ✅ Built |
| Excel Import / Export: template, preview, validation, duplicates, error report, export | ✅ Built |
| Geographic Explorer: map of customers, clusters, colour by type/class/status, shared filters, details, boundary import, tile settings | ✅ Built |
| Territory Management: draw / edit territories, salesman, colours, versioned plans (draft / active / archived), point-in-polygon assignment, overlaps, manual pins, assignment history | ✅ Built |
| Route Planning: journey plans per salesman – visit frequency by class, day-of-week beats over 4 weeks, workload balance, visit order and km by road (straight-line until roads are downloaded), manual moves, versions, Excel export | ✅ Built |
| Coverage Analytics: coverage by territory / governorate / district / type / class, reason for every uncovered outlet, potential gap, Excel export | ✅ Built |
| Settings & Backup: backup list, manual backups, safe restore, automatic daily backup, database information and check, customer types, map background | ✅ Built |
| Auto Allocation: split outlets into balanced, compact territories (by visit workload, outlet count or potential), salesmen and key-account pins kept from the active plan, saved as a draft to review | ✅ Built |
| Route Planning option: keep each outlet cluster on the same day (too-big clusters split over consecutive days) | ✅ Built |
| Outlet Clusters: cut a territory into small groups of nearby outlets (any size, e.g. 6–7), automatically or by hand on the map / list, move / remove / rename / colour / lock, copy to the next territory plan version, Excel export | ✅ Built |
| Outlet colours on the map: click a legend colour in the Geographic Explorer to change it | ✅ Built |

---

## 1. One-time setup on Windows

You need two free programs.

1. **Node.js LTS** (22.12 or newer; 22, 24 and 26 are tested) – download the *Windows Installer (.msi)*
   from <https://nodejs.org> and install with the default options.
2. **Git** – download from <https://git-scm.com/download/win> and install with the defaults.
3. **VS Code** (recommended) – <https://code.visualstudio.com>.

Check they work. Open **PowerShell** (Start menu → type `PowerShell` → Enter) and run:

```powershell
node -v    # should print v22.12 or newer
npm -v
git --version
```

> If PowerShell says *"running scripts is disabled on this system"* when you run `npm`,
> run this once, then close and reopen PowerShell:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

## 2. Get the code and install dependencies

In PowerShell:

```powershell
cd D:\MTM
git clone https://github.com/mouniimizo-gif/rtm-intelligence.git RTM-Intelligence
cd RTM-Intelligence
npm install
```

(If you already have the folder `D:\MTM\RTM-Intelligence`, just `cd` into it and run `npm install`.)

`npm install` downloads the libraries. Electron itself (about 100 MB) is downloaded
automatically, once, the first time you run `npm run dev`, `npm test` or `npm run build`
(the environment check does this). To download it right away instead, run `npm run check-env`.

No Visual Studio / C++ build tools are needed: the SQLite module ships ready-made Windows
binaries. The project's `.npmrc` turns off package install scripts so npm never tries to
compile it (newer npm versions otherwise attempt this and fail without Visual Studio).

### Troubleshooting `npm install`

| Problem | Fix |
|---|---|
| `gyp ERR! find VS` / `Could not find any Visual Studio installation` | Your copy is missing the `.npmrc` file. Get the latest code (see below), delete `node_modules`, run `npm install` again |
| `EPERM: operation not permitted, rmdir ...node_modules...` | A program is holding files open. Close VS Code terminals, the app and any running `npm run dev`, then delete `node_modules` and retry |
| `Error: Electron uninstall` | The Electron runtime was not downloaded yet. Run `npm run check-env` (or `npx install-electron`), then `npm run dev` |
| `[RTM Intelligence] Environment check failed` | Follow the message it prints (Node version too old, dependencies missing, or Electron download failed) |

To start clean in PowerShell:

```powershell
cd D:\MTM\RTM-Intelligence
Remove-Item -Recurse -Force node_modules
npm install
```

## 3. Run the app in development mode

```powershell
npm run dev
```

The app window opens. Code changes in `src/renderer` refresh the window automatically;
changes in `src/main` restart the app. Stop with `Ctrl + C` in PowerShell.

Tip: in VS Code use **File → Open Folder → D:\MTM\RTM-Intelligence**, then
**Terminal → New Terminal** and run the same commands there.

## 4. Run the tests

| Command | What it checks |
|---|---|
| `npm run typecheck` | TypeScript types in main, preload and UI |
| `npm test` | Unit tests: database schema, migrations and upgrade, backups, customers, Excel import/export (incl. a 10,000-row file), IPC security, UI components |
| `npm run build` | Production build into `out/` |
| `npm run test:e2e` | Starts the built app with a temporary empty database and checks the window, security settings, IPC, dashboard, adding a customer, an Excel import (250 rows) and export. Saves screenshots to `test-results/` |
| `node tests/e2e/roads.mjs` | Road distances with the real engine and a small sample map (after `npm run build` and `npm run roads:engine`) |
| `npm run test:all` | All of the above in order |

The tests never touch your real database.

## 5. Build the Windows installer

This also fetches the road engine (OSRM, about 18 MB, checked against a fixed fingerprint) into
`resources\road-engine`. To use road distances with `npm run dev`, fetch it once yourself with
`npm run roads:engine`.

If this PC cannot reach github.com, get the file
`node_osrm-v26.10.0-8-win32-x64-Release.tar.gz` from the
[OSRM v26.10.0 release](https://github.com/Project-OSRM/osrm-backend/releases/tag/v26.10.0) on another
device, copy it to this PC, and point to it (it is checked against the same fingerprint):

```powershell
$env:RTM_ROAD_ENGINE_FILE = "D:\Downloads\node_osrm-v26.10.0-8-win32-x64-Release.tar.gz"
npm run roads:engine
```

```powershell
npm run dist:win
```

The installer is created at `release\0.2.0\RTM-Intelligence-Setup-0.2.0.exe`.
Double-click it to install. Windows SmartScreen may warn because the installer is not
code-signed (normal for internal tools): click **More info → Run anyway**.

**Alternative without building locally:** every push to `main` runs the GitHub Actions
workflow (`.github/workflows/ci.yml`) on a Windows machine. Open the repository on GitHub →
**Actions** → latest run → **Artifacts** → download `RTM-Intelligence-installer`.

## Using Customers and Excel import

**Customers** (sidebar → Master Data → Customers)
- Search box finds code, name, address, governorate, district or phone. Arabic spelling
  variants are matched (e.g. `مكتبه الامل` finds `مكتبة الأمل`), Arabic digits too.
- Filter by type, class (A/B/C or not classified), status, governorate and whether
  coordinates are present. Click a column header to sort. 50/100/250 rows per page.
- Click a row to edit. **Add customer** opens an empty form. Paste `30.0444, 31.2357` from
  Google Maps into Latitude and both fields are filled.
- **Customer types**: rename, add, deactivate. Types are never deleted, so existing
  customers keep their type; deactivated types can't be chosen for new customers or imports.
- Customers are not deleted in this version. Set the status to *closed* instead.

**Excel Import / Export** (sidebar → Master Data → Excel Import / Export)
1. **Download template** – sheet *Customers* (required columns marked `*`, drop-down lists),
   plus *Instructions* and *Lists*.
2. **Choose Excel file** (.xlsx only, up to 50,000 rows). The file is checked and a preview
   shows new rows, rows whose code already exists, errors and warnings. **Nothing is saved yet.**
3. Choose what to do with existing codes: **Skip** (default, app data unchanged) or **Update**
   (file values win, but empty cells never erase existing data).
4. **Import**. A `pre-import` backup is made first; all valid rows are saved in one step
   (all or nothing). Rows with errors are never imported.
5. **Download error report** – its first sheet holds only the rejected rows plus an
   *Import Errors* column. Fix them in that file and import it directly.

Checks: required code/name/type, known and active type, A/B/C, score 0–100, known status,
latitude/longitude both or neither and in range, same code twice in one file (all copies
rejected). Warnings (still imported): location outside Egypt, latitude/longitude look
swapped, same name and location as another outlet with a different code, phone number
that lost its leading 0 in Excel (restored).

**Export** writes the customers that match the current filters (or all) to .xlsx with the
same columns as the template, plus territory, internal ID and dates. It can be edited and
imported again.

## Using the Geographic Explorer

Sidebar → Master Data → **Geographic Explorer**.

- Every customer **with coordinates** is shown. Nearby customers are grouped into numbered
  circles (clusters); click one to zoom in. From zoom level 16 every outlet is its own dot.
  Untick *Group nearby customers* to see every dot at all zoom levels.
- **Filters are shared with the Customers screen**: a filter set on one screen is still
  applied on the other (until you clear it or close the app).
- **Colour by** customer type, classification or status. Untick a legend entry to hide that
  group. Types use 8 fixed colours in type order; the 9th type onwards is grey.
- **Click a dot** for the customer's details and *Edit customer*. If several customers share
  exactly the same location, all of them are listed.
- **On the map** card: how many are shown, how many matching customers have **no
  coordinates** (with a link to list them) and how many lie **outside Egypt** (usually
  swapped or mistyped latitude/longitude).
- **Map background**: set the tile provider (https URL with `{z}/{x}/{y}`, attribution, max
  zoom) or switch the background off. With the background off the map works fully offline
  (dots and boundaries on a plain background). If tiles cannot load (no internet, firewall,
  provider down) the app says so and keeps working.
- **Boundaries → Import**: load governorate / district / other areas from a **GeoJSON** file
  in WGS84 (EPSG:4326) degrees. **The app ships no boundary data**: use a dataset you are
  licensed to use (company GIS team, or an open dataset whose licence allows internal use)
  and enter its source; it is shown in the map attribution. Shapefiles must be converted
  first (QGIS → right-click layer → Export → Save Features As → GeoJSON, CRS EPSG:4326).
  Points and lines in the file are skipped; files over 60 MB or 20,000 areas are refused
  (simplify them in QGIS). Click an area to see how many of the shown customers are inside it.
  Removing a layer asks for confirmation and takes a `pre-boundary-remove` backup first.

## Using Territory Management

Sidebar → Territories → **Territory Management**.

**Plans and versions.** A *plan* is a set of territories. Every plan has versions:

| Status | What you can do |
|---|---|
| **Draft** | Everything: draw, reshape, re-code and delete territories. Nothing is live yet; customer counts are calculated from the current shapes. |
| **Active** (only one) | Shapes and codes are locked. Names, salesman / owner, colours and notes can be edited. Customers are assigned and the assignments are stored. |
| **Archived** | Read-only. Shows how customers were assigned when the plan was replaced. |

1. **New plan** creates an empty draft (version 1). **New version** copies any plan
   (territories and manual pins) into a new draft, e.g. v2.
2. In a draft, **Draw territory**: click corners on the map, then click the first corner again
   (or **Finish**). Corners snap to nearby territory and boundary edges, so neighbouring
   territories can share borders without gaps. Self-crossing shapes are refused.
   **From boundary areas**: choose *Reference boundaries* (an imported district or governorate
   layer), click one or more areas, then **Create territory** – the territory gets their shape.
3. Enter the **code** (e.g. T01), **name**, **salesman / owner**, **colour** and notes.
   Select a territory to **Edit details**, **Edit shape** (drag corners, drag a middle point to
   add one, right-click a corner to remove it) or **Delete** it (drafts only).
4. **Activate plan**: confirms the numbers first, takes a `pre-plan-activation` backup, makes
   the draft active and archives the previous active plan.

**How customers are assigned (Turf.js point-in-polygon).** Customers with coordinates that are
not *closed* are placed by their location:

- inside exactly one territory → assigned to it;
- inside **two or more** (overlapping shapes) → shown in black and **left unassigned** until you
  fix the shapes or pin the customer; overlapping territory pairs are listed with their area;
- inside none → grey, *not in any territory*;
- **pinned** manually (click the customer → *Assign manually*) → stays in that territory even
  when boundaries change, e.g. a key account served by another salesman. Pins carry over to new
  versions. *Remove pin* lets the boundaries decide again.

Customers **without coordinates** cannot be placed; their number is shown with a link.
In the active plan, new, moved or closed customers are listed as *need updating*:
**Update assignments** applies the boundaries to them.

**History.** Assignments are never overwritten: a change ends the old record (with the date and
reason, e.g. *Plan archived*, *Reassigned manually*, *Territory boundaries changed*) and adds a
new one. Click a customer to see its assignment history across plan versions. Active and
archived plans cannot be deleted; deleting a draft asks for confirmation and takes a
`pre-plan-delete` backup first. The Customers list, the Excel export and the Dashboard show the
territory from the active plan.

## Using Auto Allocation

Auto Allocation draws the territories for you. Open **Auto Allocation** in the sidebar (or
**Auto allocate** in Territory Management):

1. Enter the **number of territories** (usually one per salesman) and a name for the new plan.
2. Choose what to **balance**:
   - *Visit workload* (recommended): visits per 4-week cycle × minutes per visit, by class
     (A/B/C/not classified). The values of your latest journey plan are suggested.
   - *Travel distance*: each salesman drives about the same **estimated straight-line km**
     between outlets per 4 weeks (visits by class × distance to the nearest other outlet).
     Territories in sparse areas get fewer outlets than city ones. It is an estimate, not road km.
   - *Number of outlets*, or *Total potential score*.
   Active outlets always count; prospects only if you tick the box; inactive outlets are placed
   in a territory but do not count. The *allowed difference* (default ±5 %) sets how even the
   territories must be: smaller is more even, but shapes can become less compact.
3. Keep **Keep salesmen and key-account pins from the active plan** ticked to limit disruption:
   each new territory takes the salesman of the current territory it shares the most outlets
   with, and the manual pins of that territory move with it.
4. Click **Create draft plan**. A table shows each territory's outlets, workload, difference from
   the average, estimated straight-line km per 4 weeks and straight-line spread (average and largest km from its centre).

The result is a **new draft plan** (marked *auto*). Nothing else changes: the active plan and
your other drafts are not touched, and nothing is activated. Review it on the map, adjust shapes,
names and salesmen with the normal tools, then **Activate plan** (a backup is taken first). If
you don't like it, run Auto Allocation again with other settings, or delete the draft.

How it works: outlets are grouped into compact clusters of about equal load (balanced k-means on
straight-line distance), each cluster is made one connected area, and its shape is drawn around
its own outlets (Voronoi cells), so every outlet lies inside its territory and territories share
borders without gaps or overlaps. Outlets at the same coordinates always stay together. Shapes
cover the area of your outlets plus a small margin; outlets added later outside it show as
*outside* until you extend a territory. Roads, rivers and travel time are **not** considered.

## Using Route Planning (journey plans)

Sidebar → Execution → **Route Planning**. (Beat planning and route planning are one module.)

A **journey plan** says which outlets one salesman visits on which day of a **4-week cycle**,
and in what order. There is one journey plan per territory of the **active territory plan**;
the territory's *salesman / owner* is the salesman. Activate a territory plan first.

1. Pick a territory in the list at the top (it shows the salesman, outlets and plan status), then **Create journey plan**. Choose the settings:
   - **Working days** (default Saturday – Thursday). Each working day gets its own area of the
     territory (a *beat*).
   - **Visit frequency by class** – A, B, C and not classified: *weekly*, *every 2 weeks*,
     *every 4 weeks*, *twice a week*, *3 times a week* or *not visited*. Defaults: A weekly,
     B every 2 weeks, C and unclassified every 4 weeks.
   - **Minutes per visit** by class, **max visits per day** and **visit time per day**
     (time at outlets only – travel time is not estimated).
   - **Keep each outlet cluster on the same day** (off by default): uses the clusters made in
     *Outlet Clusters* as day blocks. A cluster too big for one day (more visits than *max visits
     per day* or more minutes than *visit time per day*, on an average week) is split into the
     fewest parts that fit, on consecutive days. Outlets not in a cluster are planned as usual.
     Each visit shows its cluster (also in the Excel export), and the plan lists clusters that
     ended up on more than one day.
   - Optional **start point** (home or depot, as `latitude, longitude`) and whether the way back
     counts in the day's distance. Optionally include **prospects** (active outlets are always
     planned; inactive and closed ones never).
2. The plan is generated as a **draft**:
   - the territory is split into one area per working day with about the same workload;
   - weekly outlets are visited every week on their day; *every 2 weeks* outlets are split into
     weeks 1 + 3 and 2 + 4, *every 4 weeks* outlets into weeks 1–4, so every week has about the
     same work; *twice / 3 times a week* outlets get extra days spread over the week;
   - each day's visits are put in a short order (nearest first, then improved).
3. Check the **4-week calendar**: visits and **km** per day (road km once roads
   are downloaded, see *Road distances*; straight-line km before that). Green days are balanced,
   yellow days are at 90% or more of the visit or time limit, and days over the limits are red; a warning appears when the frequencies need more visits than the days
   allow. Click a day to see its route on the map (numbered stops), its figures and the
   ordered list next to the calendar. The dashed line shows the visiting order, not the roads driven.
4. In a draft, click an outlet → **Move to another day** (all weeks; both days are re-ordered).
   **Settings** → *Save and regenerate* or **Regenerate** rebuilds the whole draft (moves made by
   hand are planned again).
5. **Activate** makes the draft the salesman's journey plan (a `pre-route-activation` backup is
   taken; the previous one is archived, never deleted). Active plans are fixed: use
   **New version** to change one. **Export to Excel** gives one row per visit (week, day, order,
   outlet, address, coordinates, km from the previous stop) for the field team.

The page warns when outlets joined or left the territory since the plan was made. When a new
territory plan is activated, the old journey plans are listed under *From replaced territory
plans* in the territory list; **New version** moves the plan (and its settings) to the same territory in the new
territory plan.

## Using Outlet Clusters

Sidebar → Territories → **Outlet Clusters**. A *cluster* (or beat) is a small group of nearby
outlets inside one territory of the **active territory plan**, for example 6–7 outlets that one
salesman or Brand Ambassador visits together.

1. Pick a territory on the left. Its active outlets and prospects with coordinates are shown on
   the map (coloured by cluster; white = not in a cluster) and in the list.
2. **Split automatically**: type the number of outlets per cluster (**any number from 2 to 500**,
   e.g. 6, 7 or 10; you can split again later with another number). Sizes are kept as even as
   possible and never above that number (40 outlets with 7 → 6 clusters of 6–7). Choose:
   - *Only outlets that are not in a cluster yet* – existing clusters do not change; or
   - *Redo the split* – the clusters that are **not locked** are replaced (you confirm, and a
     `pre-cluster-redo` backup is taken first); locked clusters and their outlets stay.
   Optionally include prospects. Clusters are compact (straight-line distance) and numbered
   C01, C02, … so consecutive numbers are next to each other.
3. **By hand**: click outlets on the map, use **Box select** (then drag a box on the map), or tick
   them in the list. Then **New cluster**, **Move to cluster…** or **Remove from cluster**.
   Clusters you make by hand are **locked** (the automatic split keeps them).
4. Click a cluster to rename it, change its **colour**, lock / unlock it or delete it (its outlets
   become “not in a cluster”; a `pre-cluster-delete` backup is taken). A cluster that a manual
   change leaves empty is removed automatically unless it is locked.
5. **Export to Excel**: one row per outlet, grouped by cluster, in a short straight-line visiting
   order, plus a summary per cluster.

When outlets leave the territory (moved, closed, inactive), they stay in their cluster with a
red ring until you remove them. When a new territory plan version is activated, the old clusters
stay as read-only history; open the territory in the new plan and click **Copy clusters from
previous plan** (outlets still in the territory keep their cluster, names and colours).

**Clusters in journey plans:** in Route Planning → **Settings**, tick *Keep each outlet cluster
on the same day* and regenerate. Each cluster is then planned as one block on one weekday; a
cluster with more visits or minutes than one day allows is split across consecutive days.

**Colours:** territory colours are changed in Territory Management (edit a territory, also in the
active plan). Outlet colours on the Geographic Explorer map are changed by clicking the colour dot
next to a type, class or status in the legend (*Reset colours* returns to the defaults).

## Using Coverage Analytics

Sidebar → Execution → **Coverage Analytics**. A read-only report: it changes nothing in the
database, so you can open it as often as you like.

- **Outlets in scope** are *active* customers (tick **Include prospects** to add prospects).
  Inactive and closed customers are never counted.
- An outlet is **covered** when it has at least one visit in the **active journey plan** of its
  territory (in the active territory plan).
- **Where coverage is lost** gives every outlet in scope exactly one place, in this order:
  no coordinates → no active territory plan → outside all territories → inside two or more
  territories → inside a territory but assignments not updated → territory has no active
  journey plan → not in the territory's journey plan → covered. Each reason says what to do.
  Click a reason to list its outlets.
- **Coverage by** territory (with the salesman), governorate, district, customer type or class:
  assigned %, covered %, visits per 4 weeks, class A covered, potential covered and the
  **potential gap** (sum of the potential scores of outlets that are not covered). Click a column
  header to sort; the default puts the biggest gap first.
- **Uncovered outlets** lists them highest potential first (200 on screen). **Export to Excel**
  saves a workbook with a *Summary*, one sheet per breakdown and a *Gaps* sheet with every
  uncovered outlet, its reason and what to do.

## Using Settings & Backup

Sidebar → System → **Settings & Backup**.

- **Backups** lists every backup the app made (newest first), with the reason (manual, before an
  Excel import, before activating a plan, automatic daily, …) and size. **Back up now** makes one,
  with an optional label. **Open backups folder** opens it in File Explorer, so you can copy
  backups to a USB drive or shared folder.
- **Automatic daily backup** (on by default): when the app starts and the newest backup is more
  than a day old, it saves an `auto-daily` backup. The app never deletes backups; delete old ones
  yourself from the backups folder when you need the space.
- **Restore**: click **Restore** on a backup, tick the confirmation and **Restore and restart**.
  The app checks the backup first (database check, and that this app version can read it), saves
  your current data as a **Before a restore** backup, then restarts and puts the backup in place
  before the database opens. To undo a restore, restore the *Before a restore* backup. A restore
  that is waiting can still be cancelled. If the app cannot restart itself, close and reopen it.
  To restore a backup from another PC, copy its `rtm-backup-….db` file into the backups folder
  first (keep the file name).
- **Database**: location, size, version, record counts, **Check database** (full integrity
  check) and **Open data folder**.
- **Customer types** and **Map background** can also be changed here.

## Road distances

Settings & Backup → **Road distances** → **Update roads**. The app downloads the latest free
OpenStreetMap roads of **all Egypt** (about 200 MB) and prepares them on this PC. That takes several
minutes, needs about **6.5 GB of free memory** and 5 GB of free disk (about 3 GB stay in use).
Close other programs first; you can keep using the app. Repeat it about once a month.

- Route Planning then shows **road km** per day, per visit and in the Excel export, and new or
  regenerated drafts are put in a short visit order **by road** (one-way streets count). The split
  of outlets into days still uses straight-line geography. Active plans keep their order.
- Km are for the fastest route by car, without traffic. Travel time is not estimated.
- Where no road route exists (an island, a closed area, an outlet more than 1 km from a road, or
  wrong coordinates) the straight-line km is used and marked.
- Everything is calculated on this PC: outlet locations are not sent anywhere.
- A failed or cancelled update changes nothing; the previous roads stay in use.
- Check about 10 real trips before you rely on the numbers: roads may be missing in new areas.
- Territories, Auto Allocation and Outlet Clusters still use straight-line distance.
- Road data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL.

## Where is my data?

| What | Location |
|---|---|
| Database | `%APPDATA%\RTM Intelligence\data\rtm.db` |
| Backups | `%APPDATA%\RTM Intelligence\backups\` |
| Prepared roads (can be downloaded again) | `%APPDATA%\RTM Intelligence\roads\` (or `C:\ProgramData\RTM Intelligence\roads\` when the Windows user name has Arabic letters) |

Paste `%APPDATA%\RTM Intelligence` into the File Explorer address bar to open it.

- Uninstalling the app **does not** delete the database or backups.
- Before any database upgrade, the app automatically saves a `pre-migration` backup.
- Before every Excel import, the app automatically saves a `pre-import` backup.
- Before a boundary layer is removed, the app saves a `pre-boundary-remove` backup.
- Before a territory plan is activated or a draft plan is deleted, the app saves a
  `pre-plan-activation` / `pre-plan-delete` backup.
- Before a journey plan is activated or a draft journey plan is deleted, the app saves a
  `pre-route-activation` / `pre-route-delete` backup.
- Before a restore, the app saves a `pre-restore` backup of the data being replaced.
- Once a day (at start-up, if the newest backup is older than a day) the app saves an
  `auto-daily` backup. Switch this off in Settings & Backup.
- Only one copy of the app can run at a time (protects the database).

## Important limitations (by design)

- **Map tiles:** the default public OpenStreetMap tile server is for light use only
  ([tile usage policy](https://operations.osmfoundation.org/policies/tiles/)). For regular
  team use, configure your own or a commercial tile provider in Geographic Explorer →
  **Map background**. The app shows a notice while the public server is in use. Tiles you
  have viewed may be cached by the app, but there is no offline map download.
- **Geocoding:** no bulk address lookup against public servers. Coordinates come from your data.
- **Excel:** only .xlsx files (not old .xls or .csv). In Excel use *Save As → Excel Workbook*.
- **Coverage:** "covered" means *planned* in an active journey plan. The app does not record
  actual visits yet, so it cannot measure visit compliance.
- **Territories:** assignment is by location only (point-in-polygon), not by road access.
  Auto Allocation balances workload on straight-line geography: it does not know about roads,
  the Nile, canals or desert, so check the draft on the map before activating it.
- **Routing:** journey plan km are road distances only after **Update roads**; before that they are
  straight-line distances (labelled as such). There is no traffic or travel time.

## Project structure

```
src/main/        Electron main process: window, security, IPC handlers, database, backup
src/preload/     Secure bridge that exposes window.rtm to the UI
src/shared/      IPC contract, types and constants used by every layer
src/renderer/    React UI (layout, pages, components, styles)
tests/           Unit tests (main, shared, renderer) and the e2e smoke test
resources/       App icon
docs/            Architecture notes
```
