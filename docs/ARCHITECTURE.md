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

## Maps, geocoding and routing (honesty rules)

- The tile provider is a setting (Geographic Explorer → Map background). The default public
  OpenStreetMap server has a fair-use policy and is not for heavy production use; the map
  shows a notice while it is used. The background can be switched off (fully offline).
- No boundary dataset is bundled; users import one they are licensed to use.
- No bulk geocoding against public servers. Coordinates come from your data (Excel import).
- Route planning will use **straight-line** distances, labelled as such, until a routing
  service URL is configured in settings.

## Dashboard demo data

When the database has no customers, the dashboard shows invented figures from
`src/renderer/src/lib/demoData.ts` with a banner and "Demo" tags on every card.
Demo data is never written to the database.
