import type Database from 'better-sqlite3'
import { MIGRATIONS, type Migration } from './migrations'

export interface MigrationResult {
  fromVersion: number
  toVersion: number
  applied: { version: number; name: string }[]
}

export class SchemaTooNewError extends Error {
  constructor(dbVersion: number, appVersion: number) {
    super(
      `This database was created by a newer version of RTM Intelligence (schema v${dbVersion}; this app supports up to v${appVersion}). ` +
        'Please update the application. The database was not modified.'
    )
    this.name = 'SchemaTooNewError'
  }
}

function ensureMigrationsTable(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  )`)
}

export function getSchemaVersion(db: Database.Database): number {
  ensureMigrationsTable(db)
  const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null }
  return row.v ?? 0
}

export function getPendingMigrations(db: Database.Database, migrations: Migration[] = MIGRATIONS): Migration[] {
  const current = getSchemaVersion(db)
  const latest = migrations.length ? migrations[migrations.length - 1].version : 0
  if (current > latest) throw new SchemaTooNewError(current, latest)
  return migrations.filter((m) => m.version > current)
}

/**
 * Applies all pending migrations, each in its own transaction.
 * If a migration fails, its transaction is rolled back and the error is re-thrown;
 * earlier successful migrations stay applied.
 */
export function runMigrations(db: Database.Database, migrations: Migration[] = MIGRATIONS): MigrationResult {
  assertOrdered(migrations)
  const fromVersion = getSchemaVersion(db)
  const pending = getPendingMigrations(db, migrations)
  const record = db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)')

  for (const m of pending) {
    const apply = db.transaction(() => {
      db.exec(m.sql)
      record.run(m.version, m.name)
    })
    try {
      apply()
    } catch (err) {
      throw new Error(`Migration ${m.version} (${m.name}) failed: ${(err as Error).message}`, { cause: err })
    }
  }

  return {
    fromVersion,
    toVersion: getSchemaVersion(db),
    applied: pending.map((m) => ({ version: m.version, name: m.name }))
  }
}

function assertOrdered(migrations: Migration[]): void {
  for (let i = 1; i < migrations.length; i++) {
    if (migrations[i].version <= migrations[i - 1].version) {
      throw new Error(`Migrations must have strictly increasing versions (problem at version ${migrations[i].version})`)
    }
  }
}
