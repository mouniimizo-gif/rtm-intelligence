/**
 * Restoring a backup, in two safe steps:
 *
 *  1. requestRestore() (while the app runs): checks the backup file, takes a `pre-restore`
 *     backup of the current database and writes a small "restore pending" note next to it.
 *  2. applyPendingRestore() (at the next start, BEFORE the database is opened): checks the
 *     backup again, copies it to a temporary file and renames it over the database.
 *
 * The live database is never overwritten while it is open, and the data it held is always
 * kept in the `pre-restore` backup, so a restore can itself be undone.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { RestoreOutcome, PendingRestore } from '@shared/types'
import { BACKUP_FILE_PATTERN } from '@shared/constants'
import { LATEST_SCHEMA_VERSION } from '../db/migrations'
import { UserFacingError } from '../errors'
import { createBackup, listBackups } from './backup'

const MARKER = 'restore-pending.json'

export interface BackupContents {
  schemaVersion: number
  customers: number
}

const markerPath = (dbPath: string): string => path.join(path.dirname(dbPath), MARKER)

/** Opens a backup read-only and checks it can be restored by this app version. Throws a UserFacingError if not. */
export function inspectBackup(filePath: string): BackupContents {
  let db: Database.Database
  try {
    db = new Database(filePath, { readonly: true, fileMustExist: true })
  } catch {
    throw new UserFacingError('NOT_FOUND', 'The backup file could not be opened.')
  }
  try {
    let ok = false
    try {
      ok = db.pragma('quick_check', { simple: true }) === 'ok'
    } catch {
      ok = false
    }
    if (!ok) throw new UserFacingError('VALIDATION_ERROR', 'The backup file is damaged (database check failed). Choose another backup.')
    const hasTable = (name: string) =>
      Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
    if (!hasTable('schema_migrations') || !hasTable('customers')) {
      throw new UserFacingError('VALIDATION_ERROR', 'This file is not an RTM Intelligence database.')
    }
    const schemaVersion = (db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }).v ?? 0
    if (schemaVersion < 1) throw new UserFacingError('VALIDATION_ERROR', 'This file is not an RTM Intelligence database.')
    if (schemaVersion > LATEST_SCHEMA_VERSION) {
      throw new UserFacingError(
        'VALIDATION_ERROR',
        `This backup was made by a newer version of the app (schema v${schemaVersion}; this app supports up to v${LATEST_SCHEMA_VERSION}). Update the app first.`
      )
    }
    const customers = (db.prepare('SELECT COUNT(*) AS n FROM customers').get() as { n: number }).n
    return { schemaVersion, customers }
  } finally {
    db.close()
  }
}

/** Finds a backup by file name in the backup folder (never a path from the UI). */
function backupPath(backupDir: string, fileName: string): string {
  if (!BACKUP_FILE_PATTERN.test(fileName) || !listBackups(backupDir).some((b) => b.fileName === fileName)) {
    throw new UserFacingError('NOT_FOUND', 'That backup no longer exists.')
  }
  return path.join(backupDir, fileName)
}

export function readPendingRestore(dbPath: string): PendingRestore | null {
  try {
    const raw = JSON.parse(fs.readFileSync(markerPath(dbPath), 'utf8')) as Partial<PendingRestore>
    if (typeof raw.fileName === 'string' && typeof raw.requestedAt === 'string' && typeof raw.preRestoreBackup === 'string') {
      return { fileName: raw.fileName, requestedAt: raw.requestedAt, preRestoreBackup: raw.preRestoreBackup }
    }
  } catch {
    // no note, or unreadable
  }
  return null
}

/** Step 1: checks the backup, saves the current data as `pre-restore` and notes the restore for the next start. */
export function requestRestore(db: Database.Database, dbPath: string, backupDir: string, fileName: string): PendingRestore & BackupContents {
  const source = backupPath(backupDir, fileName)
  const contents = inspectBackup(source)
  const safety = createBackup(db, backupDir, 'pre-restore')
  const pending: PendingRestore = { fileName, requestedAt: new Date().toISOString(), preRestoreBackup: safety.fileName }
  const tmp = `${markerPath(dbPath)}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(pending, null, 2))
  fs.renameSync(tmp, markerPath(dbPath))
  return { ...pending, ...contents }
}

/** Removes the restore note (the `pre-restore` backup stays). */
export function cancelRestore(dbPath: string): void {
  fs.rmSync(markerPath(dbPath), { force: true })
}

/**
 * Step 2, at start-up before the database is opened. Returns what happened, or null when no
 * restore was pending. On any problem the current database is left as it is.
 */
export function applyPendingRestore(dbPath: string, backupDir: string): RestoreOutcome | null {
  if (!fs.existsSync(markerPath(dbPath))) return null
  const pending = readPendingRestore(dbPath)
  cancelRestore(dbPath) // the note is used once, whatever happens
  if (!pending) return { ok: false, fileName: null, preRestoreBackup: null, message: 'The restore note was unreadable. Your data was not changed.' }
  const tmp = `${dbPath}.restoring`
  try {
    const source = backupPath(backupDir, pending.fileName)
    inspectBackup(source)
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    fs.copyFileSync(source, tmp)
    // The old database was closed cleanly and is saved in the pre-restore backup. Its WAL side
    // files must go, or SQLite would apply them to the restored file.
    for (const ext of ['-wal', '-shm']) fs.rmSync(`${dbPath}${ext}`, { force: true })
    fs.renameSync(tmp, dbPath)
    return { ok: true, fileName: pending.fileName, preRestoreBackup: pending.preRestoreBackup, message: `Restored the backup ${pending.fileName}.` }
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    const reason = err instanceof UserFacingError ? err.message : (err as Error).message
    return { ok: false, fileName: pending.fileName, preRestoreBackup: pending.preRestoreBackup, message: `The restore failed and your data was not changed: ${reason}` }
  }
}

/** Takes an `auto-daily` backup when automatic backups are on, the database has data and the newest backup is older than a day. */
export function autoDailyBackup(db: Database.Database, backupDir: string, now = Date.now()): string | null {
  const hasData = (db.prepare('SELECT EXISTS (SELECT 1 FROM customers) AS x').get() as { x: number }).x === 1
  if (!hasData) return null
  const newest = listBackups(backupDir).reduce((m, b) => Math.max(m, Date.parse(b.createdAt)), 0)
  if (now - newest < 24 * 60 * 60 * 1000) return null
  return createBackup(db, backupDir, 'auto-daily').fileName
}
