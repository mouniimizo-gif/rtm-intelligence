import type Database from 'better-sqlite3'
import type { CustomerType } from '@shared/types'
import { UserFacingError } from '../../errors'

interface TypeRow { id: number; code: string; name: string; sort_order: number; is_active: number }

const toType = (r: TypeRow): CustomerType => ({ id: r.id, code: r.code, name: r.name, sortOrder: r.sort_order, isActive: r.is_active === 1 })

export function listCustomerTypes(db: Database.Database): CustomerType[] {
  const rows = db.prepare('SELECT id, code, name, sort_order, is_active FROM customer_types ORDER BY sort_order, name').all() as TypeRow[]
  return rows.map(toType)
}

function getType(db: Database.Database, id: number): CustomerType {
  const r = db.prepare('SELECT id, code, name, sort_order, is_active FROM customer_types WHERE id = ?').get(id) as TypeRow | undefined
  if (!r) throw new UserFacingError('NOT_FOUND', 'Customer type not found.')
  return toType(r)
}

function assertNameFree(db: Database.Database, name: string, exceptId?: number): void {
  const r = db.prepare('SELECT id FROM customer_types WHERE name = ? COLLATE NOCASE').get(name) as { id: number } | undefined
  if (r && r.id !== exceptId) throw new UserFacingError('CONFLICT', `A customer type named "${name}" already exists.`)
}

/** Derives a stable code from the name: "Pharmacy Chain" → PHARMACY_CHAIN (made unique if needed). */
function makeCode(db: Database.Database, name: string): string {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'TYPE'
  const exists = db.prepare('SELECT 1 FROM customer_types WHERE code = ?')
  let code = base
  for (let i = 2; exists.get(code); i++) code = `${base}_${i}`
  return code
}

export function createCustomerType(db: Database.Database, name: string): CustomerType {
  const clean = name.replace(/\s+/g, ' ').trim()
  assertNameFree(db, clean)
  const maxOrder = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM customer_types').get() as { m: number }).m
  const info = db
    .prepare('INSERT INTO customer_types (code, name, sort_order) VALUES (?, ?, ?)')
    .run(makeCode(db, clean), clean, maxOrder + 10)
  return getType(db, Number(info.lastInsertRowid))
}

/** Types are renamed or deactivated, never deleted, so existing customers keep their type. */
export function updateCustomerType(
  db: Database.Database,
  patch: { id: number; name?: string; isActive?: boolean; sortOrder?: number }
): CustomerType {
  const current = getType(db, patch.id)
  const name = patch.name === undefined ? current.name : patch.name.replace(/\s+/g, ' ').trim()
  if (name !== current.name) assertNameFree(db, name, patch.id)
  if (patch.isActive === false && current.isActive) {
    const active = (db.prepare('SELECT COUNT(*) AS n FROM customer_types WHERE is_active = 1').get() as { n: number }).n
    if (active <= 1) throw new UserFacingError('VALIDATION_ERROR', 'At least one customer type must stay active.')
  }
  db.prepare('UPDATE customer_types SET name = ?, is_active = ?, sort_order = ? WHERE id = ?').run(
    name,
    (patch.isActive ?? current.isActive) ? 1 : 0,
    patch.sortOrder ?? current.sortOrder,
    patch.id
  )
  return getType(db, patch.id)
}
