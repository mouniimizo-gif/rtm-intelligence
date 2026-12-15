import { DEFAULT_CUSTOMER_TYPES } from '@shared/constants'

export interface Migration {
  /** Strictly increasing integer. Never change or reuse a version once released. */
  version: number
  name: string
  sql: string
}

const NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"

const seedCustomerTypes = DEFAULT_CUSTOMER_TYPES.map(
  (t, i) => `('${t.code}', '${t.name.replace(/'/g, "''")}', ${(i + 1) * 10})`
).join(',\n    ')

/**
 * Ordered list of schema migrations. Migrations are embedded in code (not loose .sql
 * files) so they are always bundled with the app and cannot go missing in an install.
 *
 * Rules:
 *  - Never edit a migration that has shipped. Add a new one instead.
 *  - Each migration runs inside a transaction; it either fully applies or not at all.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL DEFAULT ${NOW}
);

CREATE TABLE customer_types (
  id          INTEGER PRIMARY KEY,
  code        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at  TEXT NOT NULL DEFAULT ${NOW}
);

INSERT INTO customer_types (code, name, sort_order) VALUES
    ${seedCustomerTypes};

CREATE TABLE customers (
  id               INTEGER PRIMARY KEY,
  -- Stable internal identifier (UUID). Never changes, even if the customer code is edited.
  uid              TEXT NOT NULL UNIQUE,
  customer_code    TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name             TEXT NOT NULL,
  customer_type_id INTEGER NOT NULL REFERENCES customer_types(id) ON DELETE RESTRICT,
  classification   TEXT CHECK (classification IN ('A', 'B', 'C')),
  potential_score  REAL CHECK (potential_score BETWEEN 0 AND 100),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'prospect', 'closed')),
  address          TEXT,
  latitude         REAL CHECK (latitude BETWEEN -90 AND 90),
  longitude        REAL CHECK (longitude BETWEEN -180 AND 180),
  governorate      TEXT,
  district         TEXT,
  phone            TEXT,
  notes            TEXT,
  created_at       TEXT NOT NULL DEFAULT ${NOW},
  updated_at       TEXT NOT NULL DEFAULT ${NOW},
  CHECK ((latitude IS NULL) = (longitude IS NULL))
);

CREATE INDEX idx_customers_lat_lng     ON customers (latitude, longitude);
CREATE INDEX idx_customers_type        ON customers (customer_type_id);
CREATE INDEX idx_customers_status      ON customers (status);
CREATE INDEX idx_customers_governorate ON customers (governorate, district);

-- A territory plan is a versioned set of territories. Only one plan can be active.
CREATE TABLE territory_plans (
  id              INTEGER PRIMARY KEY,
  name            TEXT NOT NULL,
  version         INTEGER NOT NULL CHECK (version >= 1),
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  source          TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto', 'mixed')),
  based_on_plan_id INTEGER REFERENCES territory_plans(id) ON DELETE SET NULL,
  notes           TEXT,
  created_at      TEXT NOT NULL DEFAULT ${NOW},
  activated_at    TEXT,
  archived_at     TEXT,
  UNIQUE (name, version)
);

CREATE UNIQUE INDEX uq_territory_plans_single_active ON territory_plans (status) WHERE status = 'active';

CREATE TABLE territories (
  id               INTEGER PRIMARY KEY,
  plan_id          INTEGER NOT NULL REFERENCES territory_plans(id) ON DELETE CASCADE,
  code             TEXT NOT NULL,
  name             TEXT NOT NULL,
  color            TEXT,
  -- GeoJSON Polygon or MultiPolygon geometry (WGS84, [lng, lat] order). NULL until drawn.
  boundary_geojson TEXT CHECK (boundary_geojson IS NULL OR json_valid(boundary_geojson)),
  created_at       TEXT NOT NULL DEFAULT ${NOW},
  updated_at       TEXT NOT NULL DEFAULT ${NOW},
  UNIQUE (plan_id, code)
);

CREATE INDEX idx_territories_plan ON territories (plan_id);

-- Assignment history: rows are closed (unassigned_at set), never overwritten or deleted.
CREATE TABLE customer_territory_assignments (
  id             INTEGER PRIMARY KEY,
  customer_id    INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  plan_id        INTEGER NOT NULL REFERENCES territory_plans(id) ON DELETE CASCADE,
  territory_id   INTEGER NOT NULL REFERENCES territories(id) ON DELETE CASCADE,
  method         TEXT NOT NULL CHECK (method IN ('manual', 'auto', 'import')),
  reason         TEXT,
  assigned_at    TEXT NOT NULL DEFAULT ${NOW},
  unassigned_at  TEXT
);

CREATE UNIQUE INDEX uq_assignment_current ON customer_territory_assignments (customer_id, plan_id) WHERE unassigned_at IS NULL;
CREATE INDEX idx_assignment_territory ON customer_territory_assignments (territory_id) WHERE unassigned_at IS NULL;

-- Convenience view: each customer's current territory in the active plan (if any).
CREATE VIEW v_customer_current_territory AS
SELECT c.id AS customer_id, t.id AS territory_id, t.code AS territory_code, t.name AS territory_name, p.id AS plan_id
FROM customers c
JOIN customer_territory_assignments a ON a.customer_id = c.id AND a.unassigned_at IS NULL
JOIN territory_plans p ON p.id = a.plan_id AND p.status = 'active'
JOIN territories t ON t.id = a.territory_id;

CREATE TRIGGER trg_customers_updated_at AFTER UPDATE ON customers
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE customers SET updated_at = ${NOW} WHERE id = NEW.id;
END;
`
  },
  {
    version: 2,
    name: 'customer_search_and_import_batches',
    sql: `
-- Normalised search key (lower-case, Arabic spelling variants folded). Filled by the app
-- on every insert/update; rows from older versions are filled at start-up.
ALTER TABLE customers ADD COLUMN search_text TEXT;

CREATE INDEX idx_customers_name ON customers (name);

-- updated_at now changes only when customer data changes (not when search_text is refreshed).
DROP TRIGGER trg_customers_updated_at;
CREATE TRIGGER trg_customers_updated_at
AFTER UPDATE OF customer_code, name, customer_type_id, classification, potential_score, status, address,
  latitude, longitude, governorate, district, phone, notes ON customers
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE customers SET updated_at = ${NOW} WHERE id = NEW.id;
END;

-- One row per Excel import, for traceability (what was loaded, when, and the backup taken).
CREATE TABLE import_batches (
  id               INTEGER PRIMARY KEY,
  file_name        TEXT NOT NULL,
  imported_at      TEXT NOT NULL DEFAULT ${NOW},
  duplicate_mode   TEXT NOT NULL CHECK (duplicate_mode IN ('skip', 'update')),
  total_rows       INTEGER NOT NULL,
  inserted         INTEGER NOT NULL,
  updated          INTEGER NOT NULL,
  skipped_existing INTEGER NOT NULL,
  error_rows       INTEGER NOT NULL,
  backup_file      TEXT
);
`
  },
  {
    version: 3,
    name: 'boundary_layers',
    sql: `
-- Administrative or custom boundary layers (governorates, districts, ...) imported by the
-- user from a GeoJSON file. The app ships no boundary data: the user supplies a dataset they
-- are licensed to use and records its source / licence in source_note.
CREATE TABLE boundary_layers (
  id             INTEGER PRIMARY KEY,
  name           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  kind           TEXT NOT NULL CHECK (kind IN ('governorate', 'district', 'other')),
  source_note    TEXT NOT NULL,
  file_name      TEXT NOT NULL,
  name_property  TEXT,
  feature_count  INTEGER NOT NULL CHECK (feature_count > 0),
  -- [minLng, minLat, maxLng, maxLat]
  bbox_json      TEXT NOT NULL CHECK (json_valid(bbox_json)),
  -- GeoJSON FeatureCollection of Polygon / MultiPolygon features (WGS84, [lng, lat]).
  geojson        TEXT NOT NULL CHECK (json_valid(geojson)),
  imported_at    TEXT NOT NULL DEFAULT ${NOW}
);
`
  },
  {
    version: 4,
    name: 'territory_management',
    sql: `
-- Territory attributes: the salesman / Brand Ambassador responsible, free notes, and the
-- territory it was copied from when a new plan version was made (lineage across versions).
ALTER TABLE territories ADD COLUMN owner_name TEXT;
ALTER TABLE territories ADD COLUMN notes TEXT;
ALTER TABLE territories ADD COLUMN copied_from_id INTEGER REFERENCES territories(id) ON DELETE SET NULL;

-- Why an assignment ended (boundary changed, plan archived, customer closed, ...).
ALTER TABLE customer_territory_assignments ADD COLUMN end_reason TEXT;

CREATE INDEX idx_assignment_customer  ON customer_territory_assignments (customer_id, assigned_at);
CREATE INDEX idx_assignment_plan_open ON customer_territory_assignments (plan_id) WHERE unassigned_at IS NULL;

CREATE TRIGGER trg_territories_updated_at
AFTER UPDATE OF code, name, color, boundary_geojson, owner_name, notes ON territories
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE territories SET updated_at = ${NOW} WHERE id = NEW.id;
END;

-- Safety net below the application rules: history can never be rewritten or deleted.
-- Only draft plans (work in progress) can be deleted.
CREATE TRIGGER trg_plans_keep_history BEFORE DELETE ON territory_plans
FOR EACH ROW WHEN OLD.status IN ('active', 'archived')
BEGIN
  SELECT RAISE(ABORT, 'Only draft territory plans can be deleted');
END;

CREATE TRIGGER trg_territories_keep_history BEFORE DELETE ON territories
FOR EACH ROW WHEN (SELECT status FROM territory_plans WHERE id = OLD.plan_id) IN ('active', 'archived')
BEGIN
  SELECT RAISE(ABORT, 'Territories of an active or archived plan cannot be deleted');
END;

-- Active plan: the shape and code are fixed (make a new version to change them).
-- Archived plan: nothing changes.
CREATE TRIGGER trg_territories_lock_active BEFORE UPDATE ON territories
FOR EACH ROW WHEN (SELECT status FROM territory_plans WHERE id = OLD.plan_id) = 'active'
  AND (NEW.boundary_geojson IS NOT OLD.boundary_geojson OR NEW.code <> OLD.code OR NEW.plan_id <> OLD.plan_id)
BEGIN
  SELECT RAISE(ABORT, 'The shape and code of a territory in the active plan cannot be changed');
END;

CREATE TRIGGER trg_territories_lock_archived BEFORE UPDATE ON territories
FOR EACH ROW WHEN (SELECT status FROM territory_plans WHERE id = OLD.plan_id) = 'archived'
BEGIN
  SELECT RAISE(ABORT, 'Territories of an archived plan cannot be changed');
END;

CREATE TRIGGER trg_assignments_keep_history BEFORE DELETE ON customer_territory_assignments
FOR EACH ROW WHEN (SELECT status FROM territory_plans WHERE id = OLD.plan_id) IN ('active', 'archived')
BEGIN
  SELECT RAISE(ABORT, 'Assignment history cannot be deleted');
END;

-- An assignment row can only be closed (unassigned_at / end_reason set once).
CREATE TRIGGER trg_assignments_close_only BEFORE UPDATE ON customer_territory_assignments
FOR EACH ROW WHEN OLD.unassigned_at IS NOT NULL
  OR NEW.customer_id <> OLD.customer_id OR NEW.plan_id <> OLD.plan_id OR NEW.territory_id <> OLD.territory_id
  OR NEW.method <> OLD.method OR NEW.assigned_at <> OLD.assigned_at OR NEW.reason IS NOT OLD.reason
BEGIN
  SELECT RAISE(ABORT, 'Assignment history cannot be changed');
END;
`
  },
  {
    version: 5,
    name: 'route_planning',
    sql: `
-- Journey plans (route plans): one salesman's 4-week visit plan for one territory of the
-- active territory plan. Versioned: draft -> active -> archived; at most one active per territory.
CREATE TABLE route_plans (
  id            INTEGER PRIMARY KEY,
  territory_id  INTEGER NOT NULL REFERENCES territories(id) ON DELETE RESTRICT,
  version       INTEGER NOT NULL CHECK (version >= 1),
  status        TEXT NOT NULL CHECK (status IN ('draft', 'active', 'archived')),
  based_on_id   INTEGER REFERENCES route_plans(id) ON DELETE SET NULL,
  -- Working days, frequencies and visit minutes by class, limits, start point (validated by the app).
  settings_json TEXT NOT NULL CHECK (json_valid(settings_json)),
  notes         TEXT,
  created_at    TEXT NOT NULL DEFAULT ${NOW},
  generated_at  TEXT,
  activated_at  TEXT,
  archived_at   TEXT,
  UNIQUE (territory_id, version)
);
CREATE UNIQUE INDEX uq_route_plans_active ON route_plans (territory_id) WHERE status = 'active';

-- One row per visit in the 4-week cycle: week 1-4, weekday (0 = Sunday ... 6 = Saturday), order in the day.
CREATE TABLE route_plan_visits (
  id            INTEGER PRIMARY KEY,
  route_plan_id INTEGER NOT NULL REFERENCES route_plans(id) ON DELETE CASCADE,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  week          INTEGER NOT NULL CHECK (week BETWEEN 1 AND 4),
  weekday       INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  sequence      INTEGER NOT NULL CHECK (sequence >= 1),
  -- 1 when a person moved the visit to this day.
  manual        INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),
  UNIQUE (route_plan_id, customer_id, week, weekday)
);
CREATE INDEX idx_route_visits_day ON route_plan_visits (route_plan_id, week, weekday, sequence);
CREATE INDEX idx_route_visits_customer ON route_plan_visits (customer_id);

-- Safety net below the application rules: only drafts change; history is never deleted.
CREATE TRIGGER trg_route_plans_keep_history BEFORE DELETE ON route_plans
FOR EACH ROW WHEN OLD.status IN ('active', 'archived')
BEGIN
  SELECT RAISE(ABORT, 'Only draft journey plans can be deleted');
END;

CREATE TRIGGER trg_route_plans_lock BEFORE UPDATE ON route_plans
FOR EACH ROW WHEN OLD.status = 'archived'
  OR (OLD.status = 'active' AND (NEW.settings_json IS NOT OLD.settings_json OR NEW.territory_id <> OLD.territory_id
      OR NEW.version <> OLD.version OR NEW.status = 'draft'))
BEGIN
  SELECT RAISE(ABORT, 'Active and archived journey plans cannot be changed');
END;

CREATE TRIGGER trg_route_visits_lock_insert BEFORE INSERT ON route_plan_visits
FOR EACH ROW WHEN (SELECT status FROM route_plans WHERE id = NEW.route_plan_id) <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'Visits of an active or archived journey plan cannot be changed');
END;

CREATE TRIGGER trg_route_visits_lock_update BEFORE UPDATE ON route_plan_visits
FOR EACH ROW WHEN (SELECT status FROM route_plans WHERE id = OLD.route_plan_id) <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'Visits of an active or archived journey plan cannot be changed');
END;

CREATE TRIGGER trg_route_visits_lock_delete BEFORE DELETE ON route_plan_visits
FOR EACH ROW WHEN (SELECT status FROM route_plans WHERE id = OLD.route_plan_id) IN ('active', 'archived')
BEGIN
  SELECT RAISE(ABORT, 'Visits of an active or archived journey plan cannot be changed');
END;
`
  },
  {
    version: 6,
    name: 'outlet_clusters',
    sql: `
-- Outlet clusters ("beats"): small groups of nearby outlets inside one territory of the active
-- territory plan, made automatically or by hand. A cluster belongs to one territory; an outlet
-- is in at most one cluster per territory.
CREATE TABLE outlet_clusters (
  id           INTEGER PRIMARY KEY,
  territory_id INTEGER NOT NULL REFERENCES territories(id) ON DELETE RESTRICT,
  code         TEXT NOT NULL CHECK (length(code) BETWEEN 1 AND 20),
  name         TEXT,
  -- Map colour (#rrggbb) chosen by a person; NULL = the automatic colour.
  color        TEXT CHECK (color IS NULL OR (length(color) = 7 AND color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]')),
  -- 'auto' = made by the automatic split, 'manual' = made by a person (or copied).
  source       TEXT NOT NULL CHECK (source IN ('auto', 'manual')),
  -- 1 = kept when the automatic split is redone.
  locked       INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  notes        TEXT,
  created_at   TEXT NOT NULL DEFAULT ${NOW},
  updated_at   TEXT NOT NULL DEFAULT ${NOW},
  UNIQUE (territory_id, code)
);

CREATE TABLE outlet_cluster_members (
  cluster_id   INTEGER NOT NULL REFERENCES outlet_clusters(id) ON DELETE CASCADE,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  -- Copy of the cluster's territory, so "one cluster per outlet per territory" is a unique index.
  territory_id INTEGER NOT NULL,
  added_at     TEXT NOT NULL DEFAULT ${NOW},
  PRIMARY KEY (cluster_id, customer_id)
);
CREATE UNIQUE INDEX uq_cluster_member_territory ON outlet_cluster_members (territory_id, customer_id);
CREATE INDEX idx_cluster_member_customer ON outlet_cluster_members (customer_id);

CREATE TRIGGER trg_cluster_member_territory BEFORE INSERT ON outlet_cluster_members
FOR EACH ROW WHEN NEW.territory_id IS NOT (SELECT territory_id FROM outlet_clusters WHERE id = NEW.cluster_id)
BEGIN
  SELECT RAISE(ABORT, 'Cluster member territory does not match the cluster');
END;

CREATE TRIGGER trg_cluster_member_no_update BEFORE UPDATE ON outlet_cluster_members
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'Cluster members are added or removed, never changed');
END;

-- Clusters are made and changed only for territories of the active plan; once that plan is
-- archived they are kept unchanged as history.
CREATE TRIGGER trg_clusters_live_insert BEFORE INSERT ON outlet_clusters
FOR EACH ROW WHEN (SELECT p.status FROM territories t JOIN territory_plans p ON p.id = t.plan_id WHERE t.id = NEW.territory_id) IS NOT 'active'
BEGIN
  SELECT RAISE(ABORT, 'Clusters can only be made for territories of the active plan');
END;

CREATE TRIGGER trg_clusters_lock_update BEFORE UPDATE ON outlet_clusters
FOR EACH ROW WHEN NEW.territory_id <> OLD.territory_id
  OR (SELECT p.status FROM territories t JOIN territory_plans p ON p.id = t.plan_id WHERE t.id = OLD.territory_id) = 'archived'
BEGIN
  SELECT RAISE(ABORT, 'Clusters of an archived territory plan cannot be changed');
END;

CREATE TRIGGER trg_clusters_lock_delete BEFORE DELETE ON outlet_clusters
FOR EACH ROW WHEN (SELECT p.status FROM territories t JOIN territory_plans p ON p.id = t.plan_id WHERE t.id = OLD.territory_id) = 'archived'
BEGIN
  SELECT RAISE(ABORT, 'Clusters of an archived territory plan cannot be changed');
END;

CREATE TRIGGER trg_cluster_members_lock_insert BEFORE INSERT ON outlet_cluster_members
FOR EACH ROW WHEN (SELECT p.status FROM territories t JOIN territory_plans p ON p.id = t.plan_id WHERE t.id = NEW.territory_id) IS NOT 'active'
BEGIN
  SELECT RAISE(ABORT, 'Clusters can only be changed for territories of the active plan');
END;

CREATE TRIGGER trg_cluster_members_lock_delete BEFORE DELETE ON outlet_cluster_members
FOR EACH ROW WHEN (SELECT p.status FROM territories t JOIN territory_plans p ON p.id = t.plan_id WHERE t.id = OLD.territory_id) = 'archived'
BEGIN
  SELECT RAISE(ABORT, 'Clusters of an archived territory plan cannot be changed');
END;

CREATE TRIGGER trg_outlet_clusters_updated_at AFTER UPDATE OF code, name, color, locked, notes ON outlet_clusters
FOR EACH ROW
BEGIN
  UPDATE outlet_clusters SET updated_at = ${NOW} WHERE id = NEW.id;
END;
`
  }
]

export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version
