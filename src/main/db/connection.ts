import Database from 'better-sqlite3'

/**
 * Opens the SQLite database with safe defaults.
 * Pass ':memory:' for tests.
 */
export function openDatabase(filePath: string): Database.Database {
  const db = new Database(filePath)
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  if (filePath !== ':memory:') {
    // WAL = better crash safety and concurrent reads. NORMAL sync is safe with WAL.
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
  }
  return db
}

export function checkIntegrity(db: Database.Database): boolean {
  const result = db.pragma('quick_check', { simple: true })
  return result === 'ok'
}
