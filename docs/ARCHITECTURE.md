# RTM Intelligence – Architecture

## Process model

```
┌────────────────────────── Electron main process (Node.js) ──────────────────────────┐
│  src/main/index.ts       app lifecycle, single-instance lock, window creation       │
│  src/main/security.ts    CSP, navigation/new-window blocking, sender verification   │
│  src/main/ipc/           typed IPC handlers (zod-validated, uniform result envelope) │
│  src/main/db/            SQLite connection, migrations, repositories                │
│  src/main/services/      backup (VACUUM INTO)                                       │
└───────────────▲─────────────────────────────────────────────────────────────────────┘
                │ ipcRenderer.invoke(channel, payload)  →  { ok, data } | { ok:false, error }
┌───────────────┴───────────── preload (sandboxed) ───────────────────────────────────┐
│  src/preload/index.ts    contextBridge.exposeInMainWorld('rtm', fixed typed API)    │
└───────────────▲─────────────────────────────────────────────────────────────────────┘
                │ window.rtm.dashboard.getSummary() …
┌───────────────┴───────────── renderer (React, no Node access) ──────────────────────┐
│  src/renderer/src/       layout (sidebar shell), pages, components, styles          │
└─────────────────────────────────────────────────────────────────────────────────────┘
          src/shared/  – IPC contract, types and constants imported by all three
```

## Security decisions

| Control | Setting |
|---|---|
| `contextIsolation` | `true` |
| `nodeIntegration` | `false` |
| `sandbox` | `true` (preload is bundled to one CommonJS file that only requires `electron`) |
| Database access | Main process only |
| IPC input | Validated with zod; unknown fields rejected (`.strict()`) |
| IPC sender | Only the app's own `index.html` (or the dev server in development) |
| IPC errors | Details logged in main; UI gets a generic message |
| CSP (packaged app) | `script-src 'self'`; images may load from `https:` for map tiles |
| Navigation / popups | Blocked; external http(s) links open in the default browser |
| Permissions | All permission requests (camera, geolocation, …) denied |

## Data

- File: `%APPDATA%\RTM Intelligence\data\rtm.db` (SQLite, WAL mode, foreign keys on).
- Backups: `%APPDATA%\RTM Intelligence\backups\rtm-backup-<timestamp>-<label>.db`.
- The uninstaller does **not** delete the database or backups.

### Schema (v1)

| Table | Purpose |
|---|---|
| `schema_migrations` | Which migrations have been applied |
| `settings` | Key / JSON value app settings (tile provider, routing service) |
| `customer_types` | Configurable types, seeded with the 8 defaults |
| `customers` | Outlets: `uid` (internal UUID), unique `customer_code`, type, A/B/C, potential 0–100, status, address, lat/lng, governorate, district |
| `territory_plans` | Versioned plans (`draft` / `active` / `archived`); max one active |
| `territories` | Territories in a plan; boundary as GeoJSON text (validated JSON) |
| `customer_territory_assignments` | Assignment **history**; rows are closed with `unassigned_at`, never overwritten |
| `v_customer_current_territory` | View: current territory of each customer in the active plan |

Coordinates are stored as indexed `REAL` latitude/longitude columns (fast bounding-box
queries for 10,000+ markers) rather than GeoJSON points. Territory polygons are GeoJSON
(`[lng, lat]`, WGS84), ready for Turf.js point-in-polygon.

### Schema v2 (Customer Management)

| Change | Purpose |
|---|---|
| `customers.search_text` | Normalised search key (lower-case, Latin digits, Arabic variants أإآ→ا, ة→ه, ى→ي folded). Written by the app on every insert/update; filled for older rows at start-up |
| `idx_customers_name` | Sorting by name |
| `trg_customers_updated_at` (replaced) | `updated_at` now changes only when customer data columns change |
| `import_batches` | One row per Excel import: file, counts, duplicate mode and the pre-import backup file |

### Schema v3 (Geographic Explorer)

| Change | Purpose |
|---|---|
| `boundary_layers` | User-imported boundary layers: name, kind (governorate/district/other), **source/licence note** (required), file name, detected name property, feature count, bbox and the GeoJSON FeatureCollection (polygons only, WGS84) |

Settings gain `basemapEnabled` (key/value row, default `true`; no migration needed).

### Schema v4 (Territory Management)

| Change | Purpose |
|---|---|
| `territories.owner_name`, `notes`, `copied_from_id` | Salesman / owner, free notes, and lineage to the territory it was copied from in the previous version |
| `customer_territory_assignments.end_reason` | Why an assignment ended (plan archived, reassigned manually, boundaries changed, customer closed…) |
| `idx_assignment_customer`, `idx_assignment_plan_open` | History per customer; open rows per plan |
| `trg_territories_updated_at` | `updated_at` on territory changes |
| History triggers | Database-level safety net: active/archived plans, their territories and assignment rows cannot be deleted; active-plan shapes and codes cannot change; archived territories cannot change; a closed assignment row can never change and an open row can only be closed |

### Schema v5 (Route Planning)

| Change | Purpose |
|---|---|
| `route_plans` | Journey plans: territory, version (unique per territory), status `draft`/`active`/`archived` (unique partial index: one active per territory), `based_on_id`, settings JSON (working days, frequency and minutes by class, limits, start point), notes, timestamps |
| `route_plan_visits` | One row per visit in the 4-week cycle: plan, customer, week 1–4, weekday 0–6 (0 = Sunday), sequence, `manual` (moved by a person) |
| History triggers | Active/archived journey plans cannot be deleted; archived ones cannot change; active ones keep their settings, territory and version; visits change only in drafts |

### Schema v6 (Outlet Clusters)

| Change | Purpose |
|---|---|
| `outlet_clusters` | Clusters of one territory: code (unique per territory, C01…), optional name, optional colour (`#rrggbb`, NULL = automatic), source `auto`/`manual`, `locked` (kept when the automatic split is redone), notes, timestamps |
| `outlet_cluster_members` | Cluster ↔ customer, with a copy of the territory id so that a unique index allows one cluster per outlet per territory |
| Triggers | Members must match their cluster's territory; member rows are never updated; clusters are created and changed only for territories of the active plan; clusters of archived plans cannot change or be deleted |

Settings gain `categoryColors` (key/value row, default `{}`): outlet colours chosen in the
Geographic Explorer legend, keyed `type:<id>`, `classification:<A|B|C|none>` or `status:<status>`.

### Migrations

- Embedded in `src/main/db/migrations/index.ts`, applied in order at startup, one transaction each.
- Before migrating an **existing** database, a backup labelled `pre-migration-vN` is taken.
- A database created by a newer app version is refused, untouched.
- The database must pass `PRAGMA quick_check` before any migration runs.
- Shipped migrations are never edited; changes always come as a new migration.

## Customers and Excel

- Validation rules live once in `src/shared/customerSchema.ts` (zod) and are used by the
  form (renderer), the IPC layer and the Excel importer, so they cannot drift apart.
- Excel files are read and written **only in the main process** (ExcelJS). The UI asks main
  to show the Open/Save dialog; file paths never come from the renderer.
- Import is two-step: `import:preview` parses and validates (read-only), keeps the parsed
  rows in memory under a random token (max 3, 1 hour), and returns counts, issues and a
  sample. `import:commit` takes a `pre-import` backup, then writes all valid rows in ONE
  transaction, re-checking existing codes inside it. Each preview can be committed once.
- Errors meant for people are thrown as `UserFacingError` and passed to the UI; any other
  error is logged and replaced by a generic message.
- Files are written to a temporary name and renamed, so a failed export never leaves a
  half-written file.
- ExcelJS 4.4.0 is pinned with npm `overrides` for `uuid` 11.1.1 and `unzipper` 0.12.5
  (security fixes). `npm audit` still reports a moderate advisory in `glob` (via
  `archiver`); it concerns glob `ignore` patterns, which this app never uses.

## Geographic Explorer

- `map:points` returns the customers matching the shared customer filter (same `buildWhere`
  as the list) in a **column layout** (`ids[]`, `lat[]`, `lng[]`, …) so 10,000+ points cross
  IPC in one small message. Capped at 250,000 points (`truncated` flag). Also returns the
  number of matching customers without coordinates and outside the Egypt bounding box.
- The renderer draws points on **one Leaflet canvas** (no DOM element per outlet) and groups
  them with **supercluster** (clusters up to zoom 15). Only what is in view is drawn after
  each pan/zoom. Clusters are DOM markers (only tens are visible at once).
- Boundary polygons are drawn on the same canvas, below the points, so clicking a point
  always selects the customer. Clicking an area counts shown customers inside it with
  **Turf** (`@turf/boolean-point-in-polygon`, bbox pre-check). Turf `bbox` is used in main
  when importing a layer. No other Turf use yet.
- Boundary import (`boundaries:import`): the UI collects name, kind and source/licence (plus a
  confirmation); main shows the Open dialog, checks size (≤ 60 MB, ≤ 20,000 features), parses
  and validates the GeoJSON (closed rings, numeric WGS84 ranges, rejects declared non-WGS84
  CRS), keeps only Polygon/MultiPolygon features, warns if the layer does not overlap Egypt.
- Attribution text from settings and boundary source notes is **escaped** before Leaflet
  inserts it as HTML.
- Filters are shared between Customers and the map through a small in-memory store
  (`src/renderer/src/lib/customerFilters.ts`).
- Colours: fixed categorical order (blue, orange, aqua, yellow, magenta, green, violet, red),
  assigned by type order (never by count, so a filter does not repaint); 9th+ type, "not
  classified" and "closed" use a light neutral grey. Classes A/B/C and status use the first
  three slots, which stay distinguishable for colour-blind users.

## Territory Management

- **Plans** (`territory_plans`): `draft` → `active` → `archived`; at most one active (unique
  partial index). *New version* copies a plan's territories (with `copied_from_id`) and its
  open manual pins into a new draft, same name, version + 1.
- **Assignment engine** (`src/main/services/territories/assign.ts`, pure functions): Turf
  `boolean-point-in-polygon` with a bounding-box pre-check per territory. A manual pin always
  wins; one containing territory = assigned; two or more = *overlap* (unassigned, reported);
  none = *outside*. Territory–territory overlaps: Turf `intersect` + `area` on bbox-overlapping
  pairs, ignoring < 100 m² (shared borders are not overlaps). Customers that are `closed` or have
  no coordinates are not placed. 10,000 customers × 100 territories place in well under a second.
- **Drafts are computed live** (`plans:analyze`); only manual pins are stored for drafts.
  **Activation** (one transaction, after a `pre-plan-activation` backup): close the old active
  plan's open rows (`end_reason = 'Plan archived'`, `unassigned_at = archived_at`), archive it,
  activate the draft, write its assignments. **Active plan**: `plans:update-assignments` diffs the
  stored open rows against the engine; unchanged rows stay, changed rows are closed and a new row
  added. Nothing is deleted, so `customer_territory_assignments` is the full history.
  An archived plan is shown from the rows closed at its archive time.
- The renderer gets assignments in a column layout (`customerIds[]`, `territoryIds[]`,
  `states[]`) and joins them with `map:points`. Customer points are drawn on one custom canvas
  layer (no Leaflet object per outlet); territories are SVG polygons.
- **Drawing / editing**: Leaflet-Geoman (free, MIT) — polygon drawing, vertex editing, snapping
  to territory and boundary edges, self-intersection refused. Geoman is a classic script that
  extends the global `L`, so `lib/leafletDraw.ts` puts Leaflet on `window.L` first.
  Shapes are validated again in main (zod: Polygon/MultiPolygon, closed rings, WGS84 range,
  ≤ 100,000 corners). "From boundary areas" combines picked areas into a MultiPolygon.
- **Auto Allocation hook** (`src/main/services/territories/allocation.ts`): a
  `TerritoryAllocator` interface and `saveSuggestionAsDraft()`, which stores a suggestion as a new
  draft plan with `source = 'auto'`. Generated plans are reviewed and activated like any draft.

## Auto Allocation

- **No schema change.** `allocation:info` (read-only scope counts, active plan, suggested visit
  settings from the latest journey plan) and `allocation:generate` (settings validated by
  `src/shared/allocationSchema.ts`). Generation only **adds** a new draft plan (`source = 'auto'`,
  `saveSuggestionAsDraft`), so no backup is taken; nothing is activated or overwritten, and a
  duplicate plan name is refused.
- **Scope** = territory-assignment scope: not closed, with coordinates. **Load** per outlet:
  `outlets` = 1, `potential` = score, `workload` = visits per cycle × minutes by class,
  `distance` = visits per cycle × the outlet's share of the straight-line km to the nearest other
  outlet location (`travelShareKm`: Delaunay neighbours + haversine; outlets at one spot share it).
  Summed over a territory this estimates the km driven between outlets per cycle (a short route ≈
  the sum of nearest-neighbour hops), and it is additive, so the same engine balances it. Every
  result reports this `travelKm` estimate per territory. Only active
  outlets (and prospects when chosen) count; the rest weigh 0 but are still placed.
- **Engine** (`src/main/services/territories/autoAllocate.ts`, pure, deterministic): outlets at the
  same coordinates form one *site*; sites are projected to a local km grid (affine in lat/lng, so
  straight edges stay straight). d3-delaunay (ISC) gives the Voronoi cells, clipped to the bbox +
  max(2 km, 3 % of the span); two sites are neighbours when their clipped cells share an edge.
  Weighted k-means++ seeds (fixed seed), up to 40 rounds of capacity-limited nearest-centre
  assignment (regret order, capacity = target × (1 + tolerance/2) or target + biggest site),
  then: split territories keep their heaviest piece and other pieces join the neighbour with the
  longest shared border; border sites move from heavier to lighter neighbours (cheapest
  compactness cost first, only if the source stays connected and the pair gap shrinks) until all
  loads are within the tolerance; connectivity is enforced again. Shapes = union of the cluster's
  cells by cancelling shared edges (vertices quantised to 1 mm), rings traced with a left-most
  turn rule, collinear points dropped, holes attached to their outer ring; Polygon or
  MultiPolygon, rounded to 1e-8°. Every outlet is strictly inside its own cell, so point-in-polygon
  reproduces the clusters and territories share borders exactly. 10,000 outlets / 40 territories
  run in about a second.
- **Continuity** (`keepFromActivePlan`): new clusters are matched one-to-one to active-plan
  territories by shared open assignments (greedy, largest overlap first). A matched territory
  passes on its owner (salesman) and its open manual pins (re-created as draft pins); pins of
  unmatched territories, closed outlets or outlets without coordinates are dropped and counted.
  Reported figures are after pins.
- **Build:** d3-delaunay and its dependencies are ES-module-only, so they are bundled into the main
  process (`externalizeDepsPlugin({ exclude })` in `electron.vite.config.ts`).
- **UI:** `components/territories/AutoAllocationDialog.tsx` (settings → result table); the sidebar
  item opens Territory Management with the dialog open. The new draft is selected afterwards.

## Outlet Clusters

- **Scope** per territory = open assignment in the active plan, with coordinates, status active or
  prospect. Members that leave the scope stay in their cluster (`inScope: false`) until removed.
- **Engine** (`src/main/services/clusters/engine.ts`, pure, deterministic): k = ceil(n / size); every
  cluster gets floor(n/k) or ceil(n/k) outlets. Seeded k-means++ (fixed seed) + 8 plain k-means
  rounds for centres, then up to 20 rounds of size-limited nearest-centre assignment (regret order,
  12 nearest centres, full scan fallback), a fill step for clusters below the minimum, and local
  search (moves and swaps with the 8 nearest clusters while the sum of squared distances to the
  cluster middle falls). Clusters are numbered along a nearest-neighbour chain of their middles;
  outlets in a cluster are ordered with the route engine's `sequenceStops` (nearest-first + 2-opt).
  3,000 outlets / size 7 ≈ 0.5 s; 5,000 outlets / size 2 (worst case) ≈ 2 s.
- **Repository** (`src/main/db/repositories/clusters.ts`): auto split *unclustered* (adds only) or
  *redo* (deletes unlocked clusters first; the handler takes a `pre-cluster-redo` backup when any
  exist). Manual create (locked, source manual) / move / remove check that the outlets are in scope;
  clusters a manual change leaves empty are removed unless locked. Delete takes a
  `pre-cluster-delete` backup. *Copy previous* copies the clusters of `territories.copied_from_id`
  (codes, names, colours, lock, notes) with the outlets still in scope.
- **UI** (`pages/ClustersPage.tsx`, `components/clusters/*`): plain Leaflet on a canvas renderer
  (one circle marker per outlet; territories have thousands at most), convex-hull outline and code
  label per cluster, click to toggle selection, box selection with capture-phase DOM listeners
  (native drag start is cancelled). Colour pickers save after 400 ms of no change.
- **Export**: ExcelJS in main (*Clusters*, *Summary*, *About*), temp file + rename.
- Route Planning reads clusters when the journey plan setting `keepClustersTogether` is on (see below).

## Route Planning (journey plans)

- **Scope:** one journey plan per territory of the active territory plan; the territory owner is
  the salesman. Eligible outlets: open assignment to the territory in the active plan, with
  coordinates, status `active` (+ `prospect` if chosen). Settings are validated by one zod schema
  (`src/shared/routeSchema.ts`) in the form and in IPC.
- **Engine** (`src/main/services/routes/engine.ts`, pure functions): customers are projected to a
  local km grid; a **sweep** around the centre (starting after the widest empty angle) cuts them
  into one beat per working day by equal weekly load (minutes × visits per week), then up to 12
  rounds of **capacity-limited nearest-centre** reassignment (regret order, capacity 106 %) make
  the beats compact. Beats are ordered by angle so neighbouring areas fall on neighbouring days.
  Inside a beat, *every 2 weeks* customers are split by load into two sweep halves (weeks 1+3 /
  2+4) and *every 4 weeks* customers into four quarters, so weeks are balanced and compact.
  2–3 visits a week add days spread evenly across the week. Each day is ordered **nearest
  neighbour + 2-opt** (open path, or a loop back to the start point). Deterministic (ties by id).
  3,000 customers generate in well under a second.
- **Clusters as day blocks** (`keepClustersTogether`, optional in the settings JSON, missing =
  false so older plans regenerate exactly as before): each outlet cluster becomes one unit at its
  load-weighted middle with the summed load; outlets without a cluster stay single units. A cluster
  whose average day would exceed `maxVisitsPerDay` (weekly visits) or `dayMinutes` (weekly load) is
  cut by sweep into the fewest equal-load parts that fit; the parts share the cluster's position
  (consecutive in the sweep) and are *fixed* to the group the sweep gives them, so they land on
  consecutive days. Weeks and visit order inside a day are unchanged. The detail lists clusters
  visited on more than one weekday (`clustersOnSeveralDays`; 2–3-times-a-week outlets ignored) and
  each customer's `clusterCode`; the Excel export has a *Cluster* column.
- **Distances** in the engine are haversine (straight-line) km. When a road map is available, the days
  are re-ordered and measured by road afterwards (see *Road distances*). No travel time is estimated.
  `routingServiceUrl` in settings is not used.
- **Versions** mirror territory plans: drafts are generated, regenerated and edited (move a
  customer to another weekday for all weeks; both days are re-sequenced); activation (after a
  `pre-route-activation` backup) archives the previous active plan of the territory and of the
  territory it was copied from. *New version* copies visits for a live territory; for a plan whose
  territory plan was replaced it targets the successor territory (`copied_from_id`) and generates
  fresh with the same settings. New plans inherit the settings of the territory's latest plan.
- **Staleness:** the detail reports `missing` (eligible, should be visited, not planned) and
  `extra` (planned but no longer eligible) customers; null when the territory plan was replaced.
- **Export:** ExcelJS in main, written to a temp file and renamed: *Journey plan* (one row per
  visit with straight-line km from the previous stop), *Days* and *About* (settings + distance note).
- **Map:** plain Leaflet (canvas renderer): territory outline, all plan customers faint, the
  selected day's stops as numbered DOM markers (tens per day) with a dashed straight-line path.
- **Layout:** territory selector and plan actions in the toolbar, settings strip (`settingsSummary`), then calendar, day map
  and stops side by side (`.route-studio`; the calendar takes its own row below 1,340 px). Day colours (`loadLevel`) use the
  fuller of visits and time at outlets: 90 % or more of a limit is yellow, over it red.

## Road distances

- **Engine:** OSRM (BSD-2-Clause) as separate Windows programs in `resources/road-engine` (git-ignored;
  `extraResources` in the installer). `scripts/get-road-engine.mjs` fetches a pinned version and
  verifies SHA-256. The programs run as **child processes**: OSRM's Node add-on crashes in Electron.
- **`services/roads/server.ts`** starts `osrm-routed` on first use, bound to `127.0.0.1` on a free
  port, with `--mmap` (files are read as needed, so little memory). It is stopped on quit.
- **`services/roads/service.ts`** owns `<userData>/roads` (`roadsFolder`: `C:\ProgramData\RTM Intelligence\roads` when the user folder
  is not plain ASCII, which OSRM cannot open on Windows). *Update roads* downloads the Egypt extract
  (Geofabrik, then OpenStreetMap France; 60 s stall limit), runs `osrm-extract` / `-partition` /
  `-customize` in a new `map-<stamp>` folder at low priority, asks a test question and only then
  replaces `current.json` (temp file + rename). Failure or cancel keeps the old map. Leg km are cached
  in memory. The UI polls `roads:status`.
- **`services/roads/journey.ts`:** plans are generated by straight line in one transaction, then
  `orderByRoads` re-sequences each day of a **draft** from a road table (`sequenceByMatrix`: one-way
  aware 2-opt + moving 1–3 stops, never longer than the given order). `writeDayOrder` skips a day that
  changed meanwhile. `withRoadKm` adds km to the detail (also of active plans; nothing is stored, so
  km follow the newest roads). If the engine fails, everything stays straight-line.
- No road route, or a point more than 1 km from a road: straight line, counted in `legsWithoutRoad`.
- `RTM_TEST_ROADS` (`engineFolder|mapUrl`) is read only by unpackaged builds, for `tests/e2e/roads.mjs`.

## Coverage Analytics

- **Read-only.** `coverage:get` / `coverage:export` read customers, the active territory plan, its
  open assignments and the active journey plans; nothing is written. No schema change.
- **Repository** (`src/main/db/repositories/coverage.ts`) loads the data in a handful of queries.
  For outlets with coordinates but no open assignment it runs the territory engine's
  `placePoints` (Turf) against the active plan's shapes, to tell *outside*, *overlap* and
  *inside but not yet assigned* apart.
- **Engine** (`src/main/services/coverage/engine.ts`, pure): one stage per outlet — the first of
  `no_coordinates`, `no_territory_plan`, `outside`, `overlap`, `pending_assignment`,
  `no_journey_plan`, `not_in_journey_plan`, `covered` (`COVERAGE_STAGES` in `constants.ts`) —
  and figures (outlets, coordinates, assigned, covered, visits per cycle, class A, potential)
  added up for the totals and for each breakdown: territory (every territory of the plan is
  listed, plus *Not assigned*), governorate, district (within governorate), customer type, class.
- **Gaps** are sorted by potential (highest first), then class, then code. The screen gets at
  most `COVERAGE_LIMITS.maxGaps` rows (`gapsTruncated` flag); the Excel export recomputes after
  the Save dialog closes and writes all of them (temp file + rename).
- **UI** (`pages/CoveragePage.tsx`): KPI tiles, stage list (click filters the gap list), breakdown
  table with sorting (`lib/coverageLogic.ts`), gap list (200 rows drawn, search folds Arabic
  letter variants). No demo data: an empty database shows an empty state.

## Settings & Backup

- **Restore is two-step** (`src/main/services/restore.ts`). `backup:restore` (file name only,
  matched against `BACKUP_FILE_PATTERN` and the backup folder listing — never a path from the
  UI) opens the backup read-only, runs `quick_check`, requires `schema_migrations` + `customers`
  and a schema version ≤ the app's, takes a `pre-restore` backup, and writes
  `data/restore-pending.json` (temp file + rename). Nothing else changes while the app runs.
- **At start-up**, `applyPendingRestore()` runs in `main/index.ts` **before**
  `bootstrapDatabase()`: the note is removed first (used once), the backup is checked again,
  copied to `rtm.db.restoring`, the old `-wal`/`-shm` files are removed (the database was closed
  cleanly on quit and its data is in the pre-restore backup) and the copy is renamed over
  `rtm.db`. Any failure leaves the database untouched and is reported. An older backup is then
  migrated as usual (with a `pre-migration` backup). The outcome is in `app:get-info`
  (`lastRestore`) and shown in Settings.
- `app:restart` replies, then calls `app.relaunch()` + `app.quit()` (the database closes in
  `will-quit`). `backup:cancel-restore` removes the note.
- **Automatic daily backup** (`autoDailyBackup`): after bootstrap, when the `autoBackupDaily`
  setting is on (default), the database has customers and the newest backup is older than 24 h.
  Failures are logged and never stop the app. Backups are never deleted by the app.
- `database:info` (size of db + WAL, schema version, record counts, backups, pending restore) and
  `database:check` (`integrity_check` + `foreign_key_check`) are read-only.
- `system:open-folder` takes only `'data' | 'backups'`; main resolves the path and calls
  `shell.openPath`.

## Maps, geocoding and routing (honesty rules)

- The tile provider is a setting (Geographic Explorer → Map background). The default public
  OpenStreetMap server has a fair-use policy and is not for heavy production use; the map
  shows a notice while it is used. The background can be switched off (fully offline).
- No boundary dataset is bundled; users import one they are licensed to use.
- No bulk geocoding against public servers. Coordinates come from your data (Excel import).
- Route planning shows road km from the local OSRM engine when a road map is prepared, otherwise
  **straight-line** km. Each is labelled as what it is, and legs without a road route are marked.
  Travel times are not shown.

## Look and fonts

- Colours, radius and fonts are CSS variables at the top of `src/renderer/src/styles/global.css`; use them instead
  of fixed colours. Teal (`--accent`) is for actions and selection.
- Colours that identify data (`CATEGORY_PALETTE`, territory and cluster colours) are separate and are not part of the
  theme: people choose them, and they are saved.
- Fonts (Inter, Space Grotesk, IBM Plex Sans Arabic; all OFL 1.1) are files in `src/renderer/src/assets/fonts`, declared
  in `styles/fonts.css`. Nothing is loaded from the internet. `font-family` lists Inter first, so Latin text uses Inter and
  Arabic letters fall through to IBM Plex Sans Arabic.

## Dashboard demo data

When the database has no customers, the dashboard shows invented figures from
`src/renderer/src/lib/demoData.ts` with a banner and "Demo" tags on every card.
Demo data is never written to the database.
