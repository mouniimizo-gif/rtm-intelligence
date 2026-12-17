import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/db/connection'
import { runMigrations } from '../../src/main/db/migrate'
import { MIGRATIONS, LATEST_SCHEMA_VERSION } from '../../src/main/db/migrations'
import { bootstrapDatabase } from '../../src/main/db/bootstrap'
import { listBackups } from '../../src/main/services/backup'
import { listCustomers } from '../../src/main/db/repositories/customers'
import { insertCustomer, tempDir } from './helpers'

describe('upgrade from schema v1 (the version installed on 14 Dec 2026)', () => {
  it('keeps all data, takes a backup first, and makes old customers searchable', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'rtm.db')
    const backupDir = path.join(dir, 'backups')

    const v1 = openDatabase(dbPath)
    runMigrations(v1, MIGRATIONS.slice(0, 1))
    insertCustomer(v1, { code: 'OLD-1', name: 'مكتبة الأمل', governorate: 'Giza' })
    insertCustomer(v1, { code: 'OLD-2', name: 'Cafe Riche', lat: null, lng: null })
    const before = v1.prepare('SELECT customer_code, name, updated_at FROM customers ORDER BY id').all()
    v1.close()

    const boot = bootstrapDatabase(dbPath, backupDir)
    expect(boot.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(boot.preMigrationBackup).toContain(`pre-migration-v${LATEST_SCHEMA_VERSION}`)
    expect(listBackups(backupDir)).toHaveLength(1)

    // Same rows, and updated_at was NOT bumped by the search backfill.
    expect(boot.db.prepare('SELECT customer_code, name, updated_at FROM customers ORDER BY id').all()).toEqual(before)
    expect(listCustomers(boot.db, { search: 'مكتبه الامل' }).rows.map((c) => c.customerCode)).toEqual(['OLD-1'])
    expect(listCustomers(boot.db, { search: 'riche' }).total).toBe(1)
    boot.db.close()
  })
})

describe('upgrade from schema v2 (Customer Management release)', () => {
  it('adds boundary layers without touching customers or import history', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'rtm.db')
    const backupDir = path.join(dir, 'backups')

    const v2 = openDatabase(dbPath)
    runMigrations(v2, MIGRATIONS.slice(0, 2))
    insertCustomer(v2, { code: 'V2-1', name: 'كشك السلام' })
    v2.prepare(
      "INSERT INTO import_batches (file_name, duplicate_mode, total_rows, inserted, updated, skipped_existing, error_rows) VALUES ('a.xlsx', 'skip', 1, 1, 0, 0, 0)"
    ).run()
    const cols = 'SELECT id, uid, customer_code, name, classification, status, latitude, longitude, governorate, created_at, updated_at FROM customers'
    const before = v2.prepare(cols).all()
    v2.close()

    const boot = bootstrapDatabase(dbPath, backupDir)
    expect(boot.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(boot.preMigrationBackup).toContain(`pre-migration-v${LATEST_SCHEMA_VERSION}`)
    expect(boot.db.prepare(cols).all()).toEqual(before)
    expect(boot.db.prepare('SELECT COUNT(*) AS n FROM import_batches').get()).toEqual({ n: 1 })
    expect(boot.db.prepare('SELECT COUNT(*) AS n FROM boundary_layers').get()).toEqual({ n: 0 })
    boot.db.close()
  })
})

describe('upgrade from schema v3 (Geographic Explorer release)', () => {
  it('adds territory management without touching customers, boundaries or existing plans', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'rtm.db')
    const backupDir = path.join(dir, 'backups')

    const v3 = openDatabase(dbPath)
    runMigrations(v3, MIGRATIONS.slice(0, 3))
    const customerId = insertCustomer(v3, { code: 'V3-1', name: 'سوبر ماركت' })
    v3.prepare(
      `INSERT INTO boundary_layers (name, kind, source_note, file_name, feature_count, bbox_json, geojson)
       VALUES ('Gov', 'governorate', 'test', 'g.geojson', 1, '[0,0,1,1]', '{"type":"FeatureCollection","features":[]}')`
    ).run()
    v3.prepare(`INSERT INTO territory_plans (id, name, version, status) VALUES (1, 'Old plan', 1, 'active')`).run()
    v3.prepare(`INSERT INTO territories (id, plan_id, code, name) VALUES (1, 1, 'T1', 'Old territory')`).run()
    v3.prepare(`INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method) VALUES (?, 1, 1, 'manual')`).run(customerId)
    // search_text is filled at start-up for rows written without it (by design), so it is left out here.
    const tables = ['customers', 'boundary_layers', 'territory_plans', 'customer_territory_assignments']
    const read = (db: typeof v3, t: string) =>
      (db.prepare(`SELECT * FROM ${t}`).all() as Record<string, unknown>[]).map(({ search_text: _s, ...rest }) => rest)
    const before = tables.map((t) => read(v3, t))
    v3.close()

    const boot = bootstrapDatabase(dbPath, backupDir)
    expect(boot.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(boot.preMigrationBackup).toContain(`pre-migration-v${LATEST_SCHEMA_VERSION}`)
    const after = tables.map((t) => read(boot.db, t))
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3))
    // Existing assignment rows are unchanged; only the new end_reason column (empty) was added.
    expect(after[3].map(({ end_reason, ...rest }) => (expect(end_reason).toBeNull(), rest))).toEqual(before[3])
    expect(boot.db.prepare('SELECT owner_name, notes, copied_from_id FROM territories').get()).toEqual({ owner_name: null, notes: null, copied_from_id: null })
    boot.db.close()
  })
})

describe('upgrade from schema v5 (Route Planning release)', () => {
  it('adds outlet clusters without touching territories, assignments or journey plans', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'rtm.db')
    const backupDir = path.join(dir, 'backups')

    const v5 = openDatabase(dbPath)
    runMigrations(v5, MIGRATIONS.slice(0, 5))
    const customerId = insertCustomer(v5, { code: 'V5-1' })
    v5.prepare(`INSERT INTO territory_plans (id, name, version, status) VALUES (1, 'Plan', 1, 'active')`).run()
    v5.prepare(`INSERT INTO territories (id, plan_id, code, name) VALUES (1, 1, 'T1', 'Territory')`).run()
    v5.prepare(`INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method) VALUES (?, 1, 1, 'manual')`).run(customerId)
    v5.prepare(`INSERT INTO route_plans (id, territory_id, version, status, settings_json) VALUES (1, 1, 1, 'active', '{}')`).run()
    const tables = ['territory_plans', 'territories', 'customer_territory_assignments', 'route_plans']
    const before = tables.map((t) => v5.prepare(`SELECT * FROM ${t}`).all())
    v5.close()

    const boot = bootstrapDatabase(dbPath, backupDir)
    expect(boot.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(boot.preMigrationBackup).toContain(`pre-migration-v${LATEST_SCHEMA_VERSION}`)
    expect(tables.map((t) => boot.db.prepare(`SELECT * FROM ${t}`).all())).toEqual(before)
    expect(boot.db.prepare('SELECT COUNT(*) AS n FROM outlet_clusters').get()).toEqual({ n: 0 })
    boot.db.close()
  })
})
