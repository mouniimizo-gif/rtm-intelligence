import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/db/connection'
import { bootstrapDatabase } from '../../src/main/db/bootstrap'
import { createBackup, listBackups } from '../../src/main/services/backup'
import { LATEST_SCHEMA_VERSION } from '../../src/main/db/migrations'
import { insertCustomer, tempDir } from './helpers'

describe('backup', () => {
  it('creates a readable copy containing the data', () => {
    const dir = tempDir()
    const { db } = bootstrapDatabase(path.join(dir, 'data', 'rtm.db'), path.join(dir, 'backups'))
    insertCustomer(db, { code: 'BK-1', name: 'كشك السلام' })

    const info = createBackup(db, path.join(dir, 'backups'), 'test')
    expect(fs.existsSync(info.fullPath)).toBe(true)
    expect(info.fileName).toMatch(/^rtm-backup-\d{8}-\d{6}-\d{3}-test\.db$/)

    const copy = openDatabase(info.fullPath)
    const row = copy.prepare("SELECT name FROM customers WHERE customer_code = 'BK-1'").get()
    expect(row).toEqual({ name: 'كشك السلام' })
    copy.close()
    db.close()
  })

  it('sanitises the label and lists newest first', async () => {
    const dir = tempDir()
    const { db } = bootstrapDatabase(path.join(dir, 'rtm.db'), path.join(dir, 'backups'))
    createBackup(db, path.join(dir, 'backups'), 'first')
    await new Promise((r) => setTimeout(r, 5))
    const second = createBackup(db, path.join(dir, 'backups'), '../../evil name')
    expect(second.fileName).not.toContain('/')
    expect(second.fileName).toContain('evilname')
    const list = listBackups(path.join(dir, 'backups'))
    expect(list.map((b) => b.fileName)).toEqual([second.fileName, expect.stringContaining('first')])
    db.close()
  })

  it('returns an empty list when the backup folder does not exist', () => {
    expect(listBackups(path.join(tempDir(), 'missing'))).toEqual([])
  })
})

describe('bootstrap', () => {
  it('creates a new database without taking a backup', () => {
    const dir = tempDir()
    const r = bootstrapDatabase(path.join(dir, 'data', 'rtm.db'), path.join(dir, 'backups'))
    expect(r.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(r.preMigrationBackup).toBeNull()
    expect(r.db.pragma('journal_mode', { simple: true })).toBe('wal')
    expect(r.db.pragma('foreign_keys', { simple: true })).toBe(1)
    r.db.close()
  })

  it('reopens an existing database and preserves its data', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'rtm.db')
    const first = bootstrapDatabase(dbPath, path.join(dir, 'backups'))
    insertCustomer(first.db, { code: 'KEEP-1' })
    first.db.close()

    const second = bootstrapDatabase(dbPath, path.join(dir, 'backups'))
    expect(second.preMigrationBackup).toBeNull() // nothing to migrate
    expect(second.db.prepare("SELECT COUNT(*) AS n FROM customers WHERE customer_code = 'KEEP-1'").get()).toEqual({ n: 1 })
    second.db.close()
  })

  it('takes a backup before migrating an existing older database', () => {
    const dir = tempDir()
    const dbPath = path.join(dir, 'rtm.db')
    const first = bootstrapDatabase(dbPath, path.join(dir, 'backups'))
    insertCustomer(first.db, { code: 'OLD-1' })
    // Simulate an older schema by forgetting the latest migration record.
    first.db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(LATEST_SCHEMA_VERSION)
    first.db.close()

    // Re-running the latest migration on a DB that already has its changes fails, which
    // proves the backup is taken BEFORE any change is attempted.
    expect(() => bootstrapDatabase(dbPath, path.join(dir, 'backups'))).toThrow(new RegExp(`Migration ${LATEST_SCHEMA_VERSION}`))
    const backups = listBackups(path.join(dir, 'backups'))
    expect(backups).toHaveLength(1)
    expect(backups[0].fileName).toContain('pre-migration')
    const copy = openDatabase(backups[0].fullPath)
    expect(copy.prepare("SELECT COUNT(*) AS n FROM customers WHERE customer_code = 'OLD-1'").get()).toEqual({ n: 1 })
    copy.close()
  })
})
