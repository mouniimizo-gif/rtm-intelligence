import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { bootstrapDatabase } from '../../src/main/db/bootstrap'
import { createBackup, listBackups } from '../../src/main/services/backup'
import { applyPendingRestore, autoDailyBackup, cancelRestore, inspectBackup, readPendingRestore, requestRestore } from '../../src/main/services/restore'
import { checkDatabase, getDatabaseInfo } from '../../src/main/db/repositories/databaseInfo'
import { getSettings, updateSettings } from '../../src/main/db/repositories/settings'
import { LATEST_SCHEMA_VERSION } from '../../src/main/db/migrations'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { insertCustomer, tempDir } from './helpers'

function setup() {
  const dir = tempDir()
  const dbPath = path.join(dir, 'data', 'rtm.db')
  const backupDir = path.join(dir, 'backups')
  const { db } = bootstrapDatabase(dbPath, backupDir)
  return { dir, dbPath, backupDir, db }
}

const codes = (db: Database.Database) => (db.prepare('SELECT customer_code AS c FROM customers ORDER BY c').all() as { c: string }[]).map((r) => r.c)

describe('restore', () => {
  it('restores a backup at the next start and keeps the replaced data as pre-restore', () => {
    const { dbPath, backupDir, db } = setup()
    insertCustomer(db, { code: 'OLD-1' })
    const backup = createBackup(db, backupDir, 'before-change')
    insertCustomer(db, { code: 'NEW-1' })

    const pending = requestRestore(db, dbPath, backupDir, backup.fileName)
    expect(pending).toMatchObject({ fileName: backup.fileName, schemaVersion: LATEST_SCHEMA_VERSION, customers: 1 })
    expect(readPendingRestore(dbPath)?.fileName).toBe(backup.fileName)
    // Nothing changes while the app runs.
    expect(codes(db)).toEqual(['NEW-1', 'OLD-1'])
    db.close()

    const outcome = applyPendingRestore(dbPath, backupDir)
    expect(outcome).toMatchObject({ ok: true, fileName: backup.fileName, preRestoreBackup: pending.preRestoreBackup })
    expect(readPendingRestore(dbPath)).toBeNull()
    expect(fs.existsSync(`${dbPath}.restoring`)).toBe(false)
    const restored = bootstrapDatabase(dbPath, backupDir).db
    expect(codes(restored)).toEqual(['OLD-1'])
    restored.close()

    // The data that was replaced is in the pre-restore backup.
    const safety = new Database(path.join(backupDir, pending.preRestoreBackup), { readonly: true })
    expect(codes(safety)).toEqual(['NEW-1', 'OLD-1'])
    safety.close()
    // Nothing pending: the next start does nothing.
    expect(applyPendingRestore(dbPath, backupDir)).toBeNull()
  })

  it('can be cancelled before the restart', () => {
    const { dbPath, backupDir, db } = setup()
    const backup = createBackup(db, backupDir)
    requestRestore(db, dbPath, backupDir, backup.fileName)
    cancelRestore(dbPath)
    expect(readPendingRestore(dbPath)).toBeNull()
    db.close()
    expect(applyPendingRestore(dbPath, backupDir)).toBeNull()
  })

  it('refuses unknown, damaged, foreign or newer backups without touching the data', () => {
    const { dbPath, backupDir, db } = setup()
    expect(() => requestRestore(db, dbPath, backupDir, 'rtm-backup-20260101-000000-000-missing.db')).toThrow(/no longer exists/)

    fs.mkdirSync(backupDir, { recursive: true })
    const junk = path.join(backupDir, 'rtm-backup-20260101-000000-000-junk.db')
    fs.writeFileSync(junk, 'not a database at all, just text '.repeat(200))
    expect(() => requestRestore(db, dbPath, backupDir, path.basename(junk))).toThrow(/damaged|could not be opened/)

    const foreignPath = path.join(backupDir, 'rtm-backup-20260101-000000-000-foreign.db')
    const foreign = new Database(foreignPath)
    foreign.exec('CREATE TABLE things (id INTEGER)')
    foreign.close()
    expect(() => inspectBackup(foreignPath)).toThrow(/not an RTM Intelligence database/)

    const newer = createBackup(db, backupDir, 'newer')
    const n = new Database(newer.fullPath)
    n.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(LATEST_SCHEMA_VERSION + 1, 'future')
    n.close()
    expect(() => requestRestore(db, dbPath, backupDir, newer.fileName)).toThrow(/newer version/)
    expect(readPendingRestore(dbPath)).toBeNull()
    expect(listBackups(backupDir).some((b) => b.fileName.includes('pre-restore'))).toBe(false)
    db.close()
  })

  it('leaves the database as it is when the backup disappeared before the restart', () => {
    const { dbPath, backupDir, db } = setup()
    insertCustomer(db, { code: 'KEEP' })
    const backup = createBackup(db, backupDir, 'gone')
    requestRestore(db, dbPath, backupDir, backup.fileName)
    db.close()
    fs.rmSync(backup.fullPath)
    const outcome = applyPendingRestore(dbPath, backupDir)
    expect(outcome?.ok).toBe(false)
    expect(outcome?.message).toMatch(/data was not changed/)
    const again = bootstrapDatabase(dbPath, backupDir).db
    expect(codes(again)).toEqual(['KEEP'])
    again.close()
  })
})

describe('automatic daily backup', () => {
  it('backs up only a database with data, at most once a day', () => {
    const { backupDir, db } = setup()
    expect(autoDailyBackup(db, backupDir)).toBeNull() // empty database
    insertCustomer(db)
    const first = autoDailyBackup(db, backupDir)
    expect(first).toMatch(/-auto-daily\.db$/)
    expect(autoDailyBackup(db, backupDir)).toBeNull() // newest is recent
    expect(autoDailyBackup(db, backupDir, Date.now() + 25 * 3600 * 1000)).toMatch(/-auto-daily\.db$/)
    db.close()
  })

  it('is a setting, on by default', () => {
    const { db } = setup()
    expect(getSettings(db).autoBackupDaily).toBe(true)
    expect(updateSettings(db, { autoBackupDaily: false }).autoBackupDaily).toBe(false)
    db.close()
  })
})

describe('database information', () => {
  it('reports size, version, counts, backups and a pending restore', () => {
    const { dbPath, backupDir, db } = setup()
    insertCustomer(db)
    const b = createBackup(db, backupDir)
    const info = getDatabaseInfo(db, { dbPath, backupDir, appVersion: '0.7.0', electronVersion: 'x' })
    expect(info.sizeBytes).toBeGreaterThan(0)
    expect(info.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(info.counts.find((c) => c.label === 'Customers')?.count).toBe(1)
    expect(info.backupCount).toBe(1)
    expect(info.lastBackupAt).toBe(b.createdAt)
    expect(info.pendingRestore).toBeNull()
    requestRestore(db, dbPath, backupDir, b.fileName)
    expect(getDatabaseInfo(db, { dbPath, backupDir, appVersion: '', electronVersion: '' }).pendingRestore?.fileName).toBe(b.fileName)
    expect(checkDatabase(db)).toEqual({ ok: true, message: expect.stringMatching(/passed/) })
    db.close()
  })

  it('accepts only backup file names and known folders over IPC', () => {
    const restore = ipcRequestSchemas[IPC_CHANNELS.backupRestore]
    expect(restore.safeParse({ fileName: 'rtm-backup-20261215-101010-123-manual.db' }).success).toBe(true)
    expect(restore.safeParse({ fileName: '../rtm.db' }).success).toBe(false)
    expect(restore.safeParse({ fileName: 'C:\\x\\rtm-backup-20261215-101010-123-manual.db' }).success).toBe(false)
    const open = ipcRequestSchemas[IPC_CHANNELS.systemOpenFolder]
    expect(open.safeParse({ folder: 'backups' }).success).toBe(true)
    expect(open.safeParse({ folder: 'C:\\Windows' }).success).toBe(false)
  })
})
