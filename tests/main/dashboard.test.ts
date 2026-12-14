import { describe, expect, it } from 'vitest'
import { getDashboardSummary } from '../../src/main/db/repositories/dashboard'
import { freshDb, insertCustomer } from './helpers'

describe('dashboard summary', () => {
  it('returns zeros on an empty database', () => {
    const s = getDashboardSummary(freshDb())
    expect(s.totalCustomers).toBe(0)
    expect(s.activePlan).toBeNull()
    expect(s.customersByClassification).toEqual([
      { classification: 'A', count: 0 },
      { classification: 'B', count: 0 },
      { classification: 'C', count: 0 }
    ])
  })

  it('aggregates customers, coordinates, types and governorates', () => {
    const db = freshDb()
    insertCustomer(db, { typeCode: 'KIOSK', classification: 'A', governorate: 'Cairo' })
    insertCustomer(db, { typeCode: 'KIOSK', classification: 'B', governorate: 'Giza', status: 'inactive' })
    insertCustomer(db, { typeCode: 'CAFE', classification: null, governorate: null, lat: null, lng: null })

    const s = getDashboardSummary(db)
    expect(s.totalCustomers).toBe(3)
    expect(s.activeCustomers).toBe(2)
    expect(s.customersWithCoordinates).toBe(2)
    expect(s.customersByType[0]).toEqual({ label: 'Kiosk', count: 2 })
    expect(s.customersByType.find((t) => t.label === 'Cafe')?.count).toBe(1)
    expect(s.customersByClassification.find((c) => c.classification === 'A')?.count).toBe(1)
    expect(s.topGovernorates).toContainEqual({ label: 'Unspecified', count: 1 })
  })

  it('counts coverage only for active customers in the active plan', () => {
    const db = freshDb()
    const active = insertCustomer(db)
    const inactive = insertCustomer(db, { status: 'inactive' })
    insertCustomer(db) // active, unassigned
    const planId = Number(db.prepare("INSERT INTO territory_plans (name, version, status) VALUES ('Plan', 1, 'active')").run().lastInsertRowid)
    const tId = Number(db.prepare("INSERT INTO territories (plan_id, code, name) VALUES (?, 'T1', 'T1')").run(planId).lastInsertRowid)
    const assign = db.prepare("INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method) VALUES (?, ?, ?, 'manual')")
    assign.run(active, planId, tId)
    assign.run(inactive, planId, tId)

    const s = getDashboardSummary(db)
    expect(s.activePlan).toEqual({ id: planId, name: 'Plan', version: 1 })
    expect(s.territoriesInActivePlan).toBe(1)
    expect(s.activeCustomers).toBe(2)
    expect(s.assignedActiveCustomers).toBe(1)
  })
})
