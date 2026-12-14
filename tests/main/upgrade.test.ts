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
    expect(boot.preMigrationBackup).toContain('pre-migration-v2')
    expect(listBackups(backupDir)).toHaveLength(1)

    // Same rows, and updated_at was NOT bumped by the search backfill.
    expect(boot.db.prepare('SELECT customer_code, name, updated_at FROM customers ORDER BY id').all()).toEqual(before)
    expect(listCustomers(boot.db, { search: 'مكتبه الامل' }).rows.map((c) => c.customerCode)).toEqual(['OLD-1'])
    expect(listCustomers(boot.db, { search: 'riche' }).total).toBe(1)
    boot.db.close()
  })
})
