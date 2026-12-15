/** Database facts for Settings & Backup: where it is, how big, which version, what it holds. Read-only. */
import fs from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import type { CountItem, DatabaseInfo } from '@shared/types'
import { getSchemaVersion } from '../migrate'
import { listBackups } from '../../services/backup'
import { readPendingRestore } from '../../services/restore'

const COUNTS: [label: string, sql: string][] = [
  ['Customers', 'SELECT COUNT(*) AS n FROM customers'],
  ['Customer types', 'SELECT COUNT(*) AS n FROM customer_types'],
  ['Excel imports', 'SELECT COUNT(*) AS n FROM import_batches'],
  ['Boundary layers', 'SELECT COUNT(*) AS n FROM boundary_layers'],
  ['Territory plans', 'SELECT COUNT(*) AS n FROM territory_plans'],
  ['Territories', 'SELECT COUNT(*) AS n FROM territories'],
  ['Assignment history rows', 'SELECT COUNT(*) AS n FROM customer_territory_assignments'],
  ['Journey plans', 'SELECT COUNT(*) AS n FROM route_plans'],
  ['Planned visits (all journey plans)', 'SELECT COUNT(*) AS n FROM route_plan_visits']
]

const fileSize = (p: string): number => {
  try {
    return fs.statSync(p).size
  } catch {
    return 0
  }
}

export function getDatabaseInfo(
  db: Database.Database,
  ctx: { dbPath: string; backupDir: string; appVersion: string; electronVersion: string }
): DatabaseInfo {
  const counts: CountItem[] = COUNTS.map(([label, sql]) => ({ label, count: (db.prepare(sql).get() as { n: number }).n }))
  const backups = listBackups(ctx.backupDir)
  return {
    databasePath: ctx.dbPath,
    dataDirectory: path.dirname(ctx.dbPath),
    backupDirectory: ctx.backupDir,
    sizeBytes: ctx.dbPath === ':memory:' ? 0 : fileSize(ctx.dbPath) + fileSize(`${ctx.dbPath}-wal`),
    schemaVersion: getSchemaVersion(db),
    appVersion: ctx.appVersion,
    electronVersion: ctx.electronVersion,
    counts,
    backupCount: backups.length,
    backupBytes: backups.reduce((s, b) => s + b.sizeBytes, 0),
    lastBackupAt: backups.reduce<string | null>((m, b) => (m === null || b.createdAt > m ? b.createdAt : m), null),
    pendingRestore: readPendingRestore(ctx.dbPath)
  }
}

/** SQLite's full integrity check plus foreign keys. Read-only. */
export function checkDatabase(db: Database.Database): { ok: boolean; message: string } {
  const integrity = db.pragma('integrity_check', { simple: true })
  const fk = db.pragma('foreign_key_check') as unknown[]
  if (integrity !== 'ok') return { ok: false, message: `Integrity check reported: ${String(integrity)}. Restore a recent backup.` }
  if (fk.length > 0) return { ok: false, message: `${fk.length} broken links between records were found. Restore a recent backup.` }
  return { ok: true, message: 'The database passed the integrity and link checks.' }
}
