import fs from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import { openDatabase, checkIntegrity } from './connection'
import { getPendingMigrations, runMigrations } from './migrate'
import { createBackup } from '../services/backup'
import { backfillSearchText } from './repositories/customers'

export interface BootstrapResult {
  db: Database.Database
  schemaVersion: number
  /** Path of the safety backup taken before migrating an existing database, if any. */
  preMigrationBackup: string | null
}

/**
 * Opens (or creates) the database and brings its schema up to date.
 * If an EXISTING database needs migrating, a backup is taken first, so user data is
 * never changed without a restore point.
 */
export function bootstrapDatabase(dbPath: string, backupDir: string): BootstrapResult {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = openDatabase(dbPath)
  try {
    if (!checkIntegrity(db)) {
      throw new Error('The database failed its integrity check. It was not modified. Restore from a backup.')
    }
    const pending = getPendingMigrations(db)
    let preMigrationBackup: string | null = null
    if (pending.length > 0 && hasExistingTables(db)) {
      preMigrationBackup = createBackup(db, backupDir, `pre-migration-v${pending[pending.length - 1].version}`).fullPath
    }
    const result = runMigrations(db)
    backfillSearchText(db)
    return { db, schemaVersion: result.toVersion, preMigrationBackup }
  } catch (err) {
    db.close()
    throw err
  }
}

/** True if the file already contains any tables besides the migration log (i.e. it is not brand new). */
function hasExistingTables(db: Database.Database): boolean {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'")
    .get() as { n: number }
  return row.n > 0
}
