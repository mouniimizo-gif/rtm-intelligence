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
    expect(boot.schemaVersion).toBe(3)
    expect(boot.preMigrationBackup).toContain('pre-migration-v3')
    expect(boot.db.prepare(cols).all()).toEqual(before)
    expect(boot.db.prepare('SELECT COUNT(*) AS n FROM import_batches').get()).toEqual({ n: 1 })
    expect(boot.db.prepare('SELECT COUNT(*) AS n FROM boundary_layers').get()).toEqual({ n: 0 })
    boot.db.close()
  })
})
