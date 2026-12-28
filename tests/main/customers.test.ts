import { describe, expect, it } from 'vitest'
import { customerInputSchema, type CustomerInput } from '../../src/shared/customerSchema'
import {
  createCustomer,
  getCustomerFacets,
  insertCustomerRow,
  listCustomers,
  updateCustomer
} from '../../src/main/db/repositories/customers'
import { createCustomerType, listCustomerTypes, updateCustomerType } from '../../src/main/db/repositories/customerTypes'
import { UserFacingError } from '../../src/main/errors'
import { freshDb } from './helpers'
import type Database from 'better-sqlite3'

function typeId(db: Database.Database, code = 'KIOSK'): number {
  return (db.prepare('SELECT id FROM customer_types WHERE code = ?').get(code) as { id: number }).id
}

function values(db: Database.Database, over: Partial<CustomerInput> = {}) {
  return customerInputSchema.parse({
    customerCode: 'C-1',
    name: 'Outlet',
    customerTypeId: typeId(db),
    classification: null,
    potentialScore: null,
    status: 'active',
    latitude: null,
    longitude: null,
    ...over
  })
}

describe('customers repository', () => {
  it('creates a customer with a UUID and returns it with its type name', () => {
    const db = freshDb()
    const c = createCustomer(db, values(db, { name: 'كشك السلام', classification: 'A', latitude: 30.05, longitude: 31.24 }))
    expect(c.uid).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.customerTypeName).toBe('Kiosk')
    expect(c.name).toBe('كشك السلام')
    expect(c.territoryName).toBeNull()
  })

  it('rejects a duplicate code (ignoring case) with a clear message', () => {
    const db = freshDb()
    createCustomer(db, values(db, { customerCode: 'CAI-1' }))
    expect(() => createCustomer(db, values(db, { customerCode: 'cai-1' }))).toThrow(UserFacingError)
    expect(() => createCustomer(db, values(db, { customerCode: 'cai-1' }))).toThrow(/already used/)
  })

  it('updates a customer, keeps its uid, and allows keeping its own code', () => {
    const db = freshDb()
    const c = createCustomer(db, values(db))
    const other = createCustomer(db, values(db, { customerCode: 'C-2' }))
    const u = updateCustomer(db, c.id, values(db, { name: 'Renamed', status: 'closed' }))
    expect(u.uid).toBe(c.uid)
    expect(u.name).toBe('Renamed')
    expect(u.status).toBe('closed')
    expect(() => updateCustomer(db, c.id, values(db, { customerCode: other.customerCode }))).toThrow(/already used/)
    expect(() => updateCustomer(db, 9999, values(db))).toThrow(/not found/)
  })

  it('does not allow new customers on a deactivated type, but existing ones keep it', () => {
    const db = freshDb()
    const c = createCustomer(db, values(db, { customerTypeId: typeId(db, 'CAFE') }))
    updateCustomerType(db, { id: typeId(db, 'CAFE'), isActive: false })
    expect(() => createCustomer(db, values(db, { customerCode: 'X', customerTypeId: typeId(db, 'CAFE') }))).toThrow(/deactivated/)
    expect(updateCustomer(db, c.id, values(db, { customerTypeId: typeId(db, 'CAFE'), name: 'Still a cafe' })).name).toBe('Still a cafe')
  })

  it('searches code, name, address and area, folding Arabic spelling variants', () => {
    const db = freshDb()
    createCustomer(db, values(db, { customerCode: 'A1', name: 'مكتبة الأمل', address: 'شارع التحرير', district: 'الدقي' }))
    createCustomer(db, values(db, { customerCode: 'B2', name: 'Cairo Mart', governorate: 'Giza' }))
    expect(listCustomers(db, { search: 'مكتبه الامل' }).rows.map((r) => r.customerCode)).toEqual(['A1'])
    expect(listCustomers(db, { search: 'التحرير' }).total).toBe(1)
    expect(listCustomers(db, { search: 'cairo giza' }).rows.map((r) => r.customerCode)).toEqual(['B2'])
    expect(listCustomers(db, { search: 'b2' }).total).toBe(1)
    // LIKE wildcards in user input are treated literally.
    expect(listCustomers(db, { search: '%' }).total).toBe(0)
  })

  it('filters by type, class (including unclassified), status, governorate and coordinates', () => {
    const db = freshDb()
    createCustomer(db, values(db, { customerCode: '1', classification: 'A', governorate: 'Cairo', latitude: 30, longitude: 31 }))
    createCustomer(db, values(db, { customerCode: '2', classification: null, status: 'inactive', customerTypeId: typeId(db, 'CAFE') }))
    createCustomer(db, values(db, { customerCode: '3', classification: 'B', governorate: 'cairo' }))
    const codes = (q: Parameters<typeof listCustomers>[1]) => listCustomers(db, q).rows.map((r) => r.customerCode)
    expect(codes({ classifications: ['none'] })).toEqual(['2'])
    expect(codes({ classifications: ['A', 'none'] })).toEqual(['1', '2'])
    expect(codes({ statuses: ['inactive'] })).toEqual(['2'])
    expect(codes({ customerTypeIds: [typeId(db, 'CAFE')] })).toEqual(['2'])
    expect(codes({ governorate: 'CAIRO' })).toEqual(['1', '3'])
    expect(codes({ coordinates: 'with' })).toEqual(['1'])
    expect(codes({ coordinates: 'without' })).toEqual(['2', '3'])
  })

  it('sorts (nulls last) and paginates', () => {
    const db = freshDb()
    for (const [code, score] of [['a', 50], ['b', null], ['c', 90]] as const) {
      createCustomer(db, values(db, { customerCode: code, potentialScore: score }))
    }
    expect(listCustomers(db, { sortBy: 'potentialScore', sortDir: 'desc' }).rows.map((r) => r.customerCode)).toEqual(['c', 'a', 'b'])
    expect(listCustomers(db, { sortBy: 'potentialScore', sortDir: 'asc' }).rows.map((r) => r.customerCode)).toEqual(['a', 'c', 'b'])
    const page2 = listCustomers(db, { offset: 2, limit: 2 })
    expect(page2).toMatchObject({ total: 3, offset: 2, limit: 2 })
    expect(page2.rows.map((r) => r.customerCode)).toEqual(['c'])
  })

  // The 5 s default timeout also covers inserting the 12,000 seed rows, which can take
  // longer on slower PCs when all test files run in parallel. Speed of the queries
  // themselves is still enforced by the 1.5 s assertion below.
  it('lists, searches and counts 12,000 customers quickly', { timeout: 30_000 }, () => {
    const db = freshDb()
    const kiosk = typeId(db)
    db.transaction(() => {
      for (let i = 0; i < 12_000; i++) {
        insertCustomerRow(db, values(db, {
          customerCode: `CAI-${String(i).padStart(5, '0')}`,
          name: i % 3 ? `Outlet ${i}` : `سوبر ماركت ${i}`,
          customerTypeId: kiosk,
          governorate: i % 2 ? 'Cairo' : 'Giza',
          latitude: 30 + (i % 100) / 1000,
          longitude: 31 + (i % 50) / 1000
        }))
      }
    })()
    const t0 = performance.now()
    const page = listCustomers(db, { limit: 100, sortBy: 'name' })
    const search = listCustomers(db, { search: 'سوبر', governorate: 'Giza', limit: 100 })
    const last = listCustomers(db, { offset: 11_900, limit: 100 })
    const ms = performance.now() - t0
    expect(page.total).toBe(12_000)
    expect(search.total).toBe(2_000)
    expect(last.rows).toHaveLength(100)
    expect(ms).toBeLessThan(1500)
  })

  it('returns governorate and district facets', () => {
    const db = freshDb()
    createCustomer(db, values(db, { customerCode: '1', governorate: 'Giza', district: 'Dokki' }))
    createCustomer(db, values(db, { customerCode: '2', governorate: 'Cairo', district: 'Maadi' }))
    const f = getCustomerFacets(db)
    expect(f.governorates).toEqual(['Cairo', 'Giza'])
    expect(f.districts).toEqual([{ governorate: 'Giza', district: 'Dokki' }, { governorate: 'Cairo', district: 'Maadi' }])
  })
})

describe('customer types', () => {
  it('adds a type with a generated unique code', () => {
    const db = freshDb()
    const t = createCustomerType(db, '  Pharmacy   Chain ')
    expect(t).toMatchObject({ name: 'Pharmacy Chain', code: 'PHARMACY_CHAIN', isActive: true })
    expect(createCustomerType(db, 'Pharmacy-Chain').code).toBe('PHARMACY_CHAIN_2')
    expect(() => createCustomerType(db, 'pharmacy chain')).toThrow(/already exists/)
  })

  it('renames and deactivates, but keeps at least one active type', () => {
    const db = freshDb()
    const types = listCustomerTypes(db)
    expect(updateCustomerType(db, { id: types[0].id, name: 'Kiosk / Stall' }).name).toBe('Kiosk / Stall')
    expect(() => updateCustomerType(db, { id: types[1].id, name: 'kiosk / stall' })).toThrow(/already exists/)
    for (const t of types.slice(1)) updateCustomerType(db, { id: t.id, isActive: false })
    expect(() => updateCustomerType(db, { id: types[0].id, isActive: false })).toThrow(/At least one/)
  })
})
