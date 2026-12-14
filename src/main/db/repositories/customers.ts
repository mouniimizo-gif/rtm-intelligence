import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { CustomerValues } from '@shared/customerSchema'
import { normalizeForSearch } from '@shared/text'
import type {
  Customer,
  CustomerFacets,
  CustomerFilter,
  CustomerListQuery,
  CustomerListResult,
  CustomerSortField
} from '@shared/types'
import { UserFacingError } from '../../errors'

export const DEFAULT_PAGE_SIZE = 100

interface CustomerRow {
  id: number
  uid: string
  customer_code: string
  name: string
  customer_type_id: number
  customer_type_name: string
  classification: Customer['classification']
  potential_score: number | null
  status: Customer['status']
  address: string | null
  governorate: string | null
  district: string | null
  latitude: number | null
  longitude: number | null
  phone: string | null
  notes: string | null
  territory_name: string | null
  created_at: string
  updated_at: string
}

const SELECT_COLUMNS = `
  c.id, c.uid, c.customer_code, c.name, c.customer_type_id, ct.name AS customer_type_name,
  c.classification, c.potential_score, c.status, c.address, c.governorate, c.district,
  c.latitude, c.longitude, c.phone, c.notes, vt.territory_name, c.created_at, c.updated_at`

const FROM = `
  FROM customers c
  JOIN customer_types ct ON ct.id = c.customer_type_id
  LEFT JOIN v_customer_current_territory vt ON vt.customer_id = c.id`

// Whitelist: user input never reaches ORDER BY directly.
const SORT_SQL: Record<CustomerSortField, string> = {
  customerCode: 'c.customer_code',
  name: 'c.name',
  customerType: 'ct.name',
  classification: "COALESCE(c.classification, 'Z')",
  potentialScore: 'c.potential_score',
  status: 'c.status',
  governorate: 'c.governorate',
  district: 'c.district',
  updatedAt: 'c.updated_at'
}

export function toCustomer(r: CustomerRow): Customer {
  return {
    id: r.id,
    uid: r.uid,
    customerCode: r.customer_code,
    name: r.name,
    customerTypeId: r.customer_type_id,
    customerTypeName: r.customer_type_name,
    classification: r.classification,
    potentialScore: r.potential_score,
    status: r.status,
    address: r.address,
    governorate: r.governorate,
    district: r.district,
    latitude: r.latitude,
    longitude: r.longitude,
    phone: r.phone,
    notes: r.notes,
    territoryName: r.territory_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

/** Text that free-text search looks in. */
export function buildSearchText(v: Pick<CustomerValues, 'customerCode' | 'name' | 'address' | 'governorate' | 'district' | 'phone'>): string {
  return normalizeForSearch([v.customerCode, v.name, v.address, v.governorate, v.district, v.phone].filter(Boolean).join(' | '))
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`)
}

export function buildWhere(filter: CustomerFilter): { sql: string; params: unknown[] } {
  const clauses: string[] = []
  const params: unknown[] = []

  const terms = normalizeForSearch(filter.search ?? '')
    .split(' ')
    .filter(Boolean)
    .slice(0, 8)
  for (const t of terms) {
    clauses.push("c.search_text LIKE ? ESCAPE '\\'")
    params.push(`%${escapeLike(t)}%`)
  }
  if (filter.customerTypeIds?.length) {
    clauses.push(`c.customer_type_id IN (${filter.customerTypeIds.map(() => '?').join(',')})`)
    params.push(...filter.customerTypeIds)
  }
  if (filter.classifications?.length) {
    const letters = filter.classifications.filter((c) => c !== 'none')
    const parts: string[] = []
    if (letters.length) {
      parts.push(`c.classification IN (${letters.map(() => '?').join(',')})`)
      params.push(...letters)
    }
    if (filter.classifications.includes('none')) parts.push('c.classification IS NULL')
    clauses.push(`(${parts.join(' OR ')})`)
  }
  if (filter.statuses?.length) {
    clauses.push(`c.status IN (${filter.statuses.map(() => '?').join(',')})`)
    params.push(...filter.statuses)
  }
  if (filter.governorate) {
    clauses.push('c.governorate = ? COLLATE NOCASE')
    params.push(filter.governorate)
  }
  if (filter.district) {
    clauses.push('c.district = ? COLLATE NOCASE')
    params.push(filter.district)
  }
  if (filter.coordinates === 'with') clauses.push('c.latitude IS NOT NULL')
  if (filter.coordinates === 'without') clauses.push('c.latitude IS NULL')

  return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

export function listCustomers(db: Database.Database, query: CustomerListQuery = {}): CustomerListResult {
  const { sql: where, params } = buildWhere(query)
  const limit = query.limit ?? DEFAULT_PAGE_SIZE
  const offset = query.offset ?? 0
  const sortCol = SORT_SQL[query.sortBy ?? 'customerCode']
  const dir = query.sortDir === 'desc' ? 'DESC' : 'ASC'

  const total = (db.prepare(`SELECT COUNT(*) AS n FROM customers c ${where}`).get(...params) as { n: number }).n
  const rows = db
    .prepare(`SELECT ${SELECT_COLUMNS} ${FROM} ${where} ORDER BY ${sortCol} IS NULL, ${sortCol} ${dir}, c.id ${dir} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as CustomerRow[]
  return { rows: rows.map(toCustomer), total, offset, limit }
}

/** Streams every customer matching the filter (for export), ordered by code. */
export function* iterateCustomers(db: Database.Database, filter: CustomerFilter = {}): Generator<Customer> {
  const { sql: where, params } = buildWhere(filter)
  const stmt = db.prepare(`SELECT ${SELECT_COLUMNS} ${FROM} ${where} ORDER BY c.customer_code, c.id`)
  for (const r of stmt.iterate(...params) as Iterable<CustomerRow>) yield toCustomer(r)
}

export function getCustomer(db: Database.Database, id: number): Customer {
  const row = db.prepare(`SELECT ${SELECT_COLUMNS} ${FROM} WHERE c.id = ?`).get(id) as CustomerRow | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Customer not found. It may have been changed by an import; refresh the list.')
  return toCustomer(row)
}

function assertTypeExists(db: Database.Database, typeId: number, mustBeActive: boolean): void {
  const t = db.prepare('SELECT is_active FROM customer_types WHERE id = ?').get(typeId) as { is_active: number } | undefined
  if (!t) throw new UserFacingError('VALIDATION_ERROR', 'The selected customer type does not exist.')
  if (mustBeActive && t.is_active !== 1) throw new UserFacingError('VALIDATION_ERROR', 'The selected customer type is deactivated.')
}

function findIdByCode(db: Database.Database, code: string): number | null {
  const r = db.prepare('SELECT id FROM customers WHERE customer_code = ?').get(code) as { id: number } | undefined
  return r?.id ?? null
}

const INSERT_SQL = `INSERT INTO customers
  (uid, customer_code, name, customer_type_id, classification, potential_score, status, address, governorate,
   district, latitude, longitude, phone, notes, search_text)
  VALUES (@uid, @customerCode, @name, @customerTypeId, @classification, @potentialScore, @status, @address, @governorate,
   @district, @latitude, @longitude, @phone, @notes, @searchText)`

/** Inserts without duplicate checks (callers check first). Returns the new id. */
export function insertCustomerRow(db: Database.Database, v: CustomerValues): number {
  const info = db.prepare(INSERT_SQL).run({ ...v, uid: randomUUID(), searchText: buildSearchText(v) })
  return Number(info.lastInsertRowid)
}

export function createCustomer(db: Database.Database, v: CustomerValues): Customer {
  assertTypeExists(db, v.customerTypeId, true)
  if (findIdByCode(db, v.customerCode) !== null) {
    throw new UserFacingError('CONFLICT', `Customer code "${v.customerCode}" is already used by another customer.`)
  }
  return getCustomer(db, insertCustomerRow(db, v))
}

export function updateCustomer(db: Database.Database, id: number, v: CustomerValues): Customer {
  const current = getCustomer(db, id)
  // A customer may keep a type that was deactivated later, but cannot be moved to one.
  assertTypeExists(db, v.customerTypeId, v.customerTypeId !== current.customerTypeId)
  const other = findIdByCode(db, v.customerCode)
  if (other !== null && other !== id) {
    throw new UserFacingError('CONFLICT', `Customer code "${v.customerCode}" is already used by another customer.`)
  }
  db.prepare(
    `UPDATE customers SET customer_code = @customerCode, name = @name, customer_type_id = @customerTypeId,
       classification = @classification, potential_score = @potentialScore, status = @status, address = @address,
       governorate = @governorate, district = @district, latitude = @latitude, longitude = @longitude,
       phone = @phone, notes = @notes, search_text = @searchText
     WHERE id = @id`
  ).run({ ...v, id, searchText: buildSearchText(v) })
  return getCustomer(db, id)
}

export function getCustomerFacets(db: Database.Database): CustomerFacets {
  const governorates = (
    db
      .prepare(
        `SELECT DISTINCT governorate AS g FROM customers WHERE governorate IS NOT NULL AND governorate <> ''
         ORDER BY governorate COLLATE NOCASE LIMIT 1000`
      )
      .all() as { g: string }[]
  ).map((r) => r.g)
  const districts = db
    .prepare(
      `SELECT DISTINCT governorate, district FROM customers WHERE district IS NOT NULL AND district <> ''
       ORDER BY district COLLATE NOCASE LIMIT 5000`
    )
    .all() as { governorate: string | null; district: string }[]
  return { governorates, districts }
}

/** Fills search_text for rows created before schema v2 (or by other tools). Idempotent. */
export function backfillSearchText(db: Database.Database): number {
  const rows = db
    .prepare('SELECT id, customer_code, name, address, governorate, district, phone FROM customers WHERE search_text IS NULL')
    .all() as { id: number; customer_code: string; name: string; address: string | null; governorate: string | null; district: string | null; phone: string | null }[]
  if (rows.length === 0) return 0
  const upd = db.prepare('UPDATE customers SET search_text = ? WHERE id = ?')
  db.transaction(() => {
    for (const r of rows) {
      upd.run(buildSearchText({ customerCode: r.customer_code, name: r.name, address: r.address, governorate: r.governorate, district: r.district, phone: r.phone }), r.id)
    }
  })()
  return rows.length
}
