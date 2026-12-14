import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { openDatabase } from '../../src/main/db/connection'
import { runMigrations } from '../../src/main/db/migrate'

export function freshDb(): Database.Database {
  const db = openDatabase(':memory:')
  runMigrations(db)
  return db
}

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rtm-test-'))
}

let codeSeq = 0
export function insertCustomer(
  db: Database.Database,
  overrides: Partial<{ code: string; name: string; typeCode: string; classification: string | null; status: string; lat: number | null; lng: number | null; governorate: string | null }> = {}
): number {
  const typeId = (db.prepare('SELECT id FROM customer_types WHERE code = ?').get(overrides.typeCode ?? 'KIOSK') as { id: number }).id
  const info = db
    .prepare(
      `INSERT INTO customers (uid, customer_code, name, customer_type_id, classification, status, latitude, longitude, governorate)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      randomUUID(),
      overrides.code ?? `C${++codeSeq}`,
      overrides.name ?? 'Test outlet',
      typeId,
      overrides.classification === undefined ? 'B' : overrides.classification,
      overrides.status ?? 'active',
      overrides.lat === undefined ? 30.05 : overrides.lat,
      overrides.lng === undefined ? 31.24 : overrides.lng,
      overrides.governorate === undefined ? 'Cairo' : overrides.governorate
    )
  return Number(info.lastInsertRowid)
}
