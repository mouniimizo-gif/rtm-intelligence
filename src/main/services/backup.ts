import fs from 'node:fs'
import path from 'node:path'
import type Database from 'better-sqlite3'
import type { BackupInfo } from '@shared/types'

const BACKUP_PREFIX = 'rtm-backup-'

function timestamp(d = new Date()): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

/**
 * Creates a consistent, compacted copy of the live database using SQLite's VACUUM INTO.
 * Safe to run while the app is using the database. Never overwrites an existing file.
 */
export function createBackup(db: Database.Database, backupDir: string, label?: string): BackupInfo {
  fs.mkdirSync(backupDir, { recursive: true })
  const safeLabel = (label ?? 'manual').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 30) || 'manual'
  const fileName = `${BACKUP_PREFIX}${timestamp()}-${safeLabel}.db`
  const fullPath = path.join(backupDir, fileName)
  if (fs.existsSync(fullPath)) throw new Error(`Backup file already exists: ${fileName}`)

  db.prepare('VACUUM INTO ?').run(fullPath)
  const stat = fs.statSync(fullPath)
  return { fileName, fullPath, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() }
}

export function listBackups(backupDir: string): BackupInfo[] {
  if (!fs.existsSync(backupDir)) return []
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.startsWith(BACKUP_PREFIX) && f.endsWith('.db'))
    .map((fileName) => {
      const fullPath = path.join(backupDir, fileName)
      const stat = fs.statSync(fullPath)
      return { fileName, fullPath, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() }
    })
    .sort((a, b) => b.fileName.localeCompare(a.fileName))
}
