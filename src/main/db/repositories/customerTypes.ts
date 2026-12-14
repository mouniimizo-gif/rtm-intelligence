import type Database from 'better-sqlite3'
import type { CustomerType } from '@shared/types'

export function listCustomerTypes(db: Database.Database): CustomerType[] {
  const rows = db
    .prepare('SELECT id, code, name, sort_order, is_active FROM customer_types ORDER BY sort_order, name')
    .all() as { id: number; code: string; name: string; sort_order: number; is_active: number }[]
  return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, sortOrder: r.sort_order, isActive: r.is_active === 1 }))
}
