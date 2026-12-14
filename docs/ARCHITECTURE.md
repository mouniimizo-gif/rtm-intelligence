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

### Migrations

- Embedded in `src/main/db/migrations/index.ts`, applied in order at startup, one transaction each.
- Before migrating an **existing** database, a backup labelled `pre-migration-vN` is taken.
- A database created by a newer app version is refused, untouched.
- The database must pass `PRAGMA quick_check` before any migration runs.
- Shipped migrations are never edited; changes always come as a new migration.

## Maps, geocoding and routing (honesty rules)

- The tile provider is a setting. The default public OpenStreetMap server has a fair-use
  policy and is not for heavy production use; configure your own provider for regular use.
- No bulk geocoding against public servers. Coordinates come from your data (Excel import).
- Route planning will use **straight-line** distances, labelled as such, until a routing
  service URL is configured in settings.

## Dashboard demo data

When the database has no customers, the dashboard shows invented figures from
`src/renderer/src/lib/demoData.ts` with a banner and "Demo" tags on every card.
Demo data is never written to the database.
