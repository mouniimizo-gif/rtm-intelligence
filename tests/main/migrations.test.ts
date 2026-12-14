import { describe, expect, it } from 'vitest'
import { openDatabase } from '../../src/main/db/connection'
import { getSchemaVersion, runMigrations, SchemaTooNewError } from '../../src/main/db/migrate'
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '../../src/main/db/migrations'
import { DEFAULT_CUSTOMER_TYPES } from '../../src/shared/constants'

describe('migrations', () => {
  it('migrates an empty database to the latest version', () => {
    const db = openDatabase(':memory:')
    const result = runMigrations(db)
    expect(result.fromVersion).toBe(0)
    expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(result.applied).toHaveLength(MIGRATIONS.length)
  })

  it('is idempotent: running twice applies nothing the second time', () => {
    const db = openDatabase(':memory:')
    runMigrations(db)
    const second = runMigrations(db)
    expect(second.applied).toHaveLength(0)
    expect(getSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION)
  })

  it('seeds the 8 default customer types', () => {
    const db = openDatabase(':memory:')
    runMigrations(db)
    const names = (db.prepare('SELECT name FROM customer_types ORDER BY sort_order').all() as { name: string }[]).map((r) => r.name)
    expect(names).toEqual(DEFAULT_CUSTOMER_TYPES.map((t) => t.name))
  })

  it('rolls back a failing migration completely', () => {
    const db = openDatabase(':memory:')
    runMigrations(db)
    const bad = [
      ...MIGRATIONS,
      { version: LATEST_SCHEMA_VERSION + 1, name: 'broken', sql: 'CREATE TABLE half_done (id INTEGER); SELECT * FROM no_such_table;' }
    ]
    expect(() => runMigrations(db, bad)).toThrow(/Migration .* failed/)
    expect(getSchemaVersion(db)).toBe(LATEST_SCHEMA_VERSION)
    const table = db.prepare("SELECT name FROM sqlite_master WHERE name = 'half_done'").get()
    expect(table).toBeUndefined()
  })

  it('refuses to open a database created by a newer app version', () => {
    const db = openDatabase(':memory:')
    runMigrations(db)
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(999, 'future')
    expect(() => runMigrations(db)).toThrow(SchemaTooNewError)
  })

  it('rejects migrations that are not in increasing order', () => {
    const db = openDatabase(':memory:')
    const unordered = [
      { version: 2, name: 'b', sql: '' },
      { version: 1, name: 'a', sql: '' }
    ]
    expect(() => runMigrations(db, unordered)).toThrow(/strictly increasing/)
  })
})
