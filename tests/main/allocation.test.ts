import { describe, expect, it } from 'vitest'
import type { Polygon } from 'geojson'
import { activatePlan, analyzePlan, createPlan, createTerritory, listPlans, listTerritories, pinCustomer } from '../../src/main/db/repositories/territories'
import { allocationLoad, generateAutoPlan, getAllocationInfo, travelShareKm } from '../../src/main/services/territories/allocation'
import { autoAllocationSchema, DEFAULT_ALLOCATION_SETTINGS, type AutoAllocationSettings } from '../../src/shared/allocationSchema'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { freshDb, insertCustomer } from './helpers'

const square = (lng: number, lat: number, d: number): Polygon => ({
  type: 'Polygon',
  coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]
})

const settings = (over: Partial<AutoAllocationSettings> = {}): AutoAllocationSettings => ({
  ...structuredClone(DEFAULT_ALLOCATION_SETTINGS),
  planName: 'Auto 1',
  territoryCount: 2,
  ...over
})

/** 60 outlets west (lng 31.0–31.1) and 60 east (31.3–31.4), Cairo latitude. */
function seed() {
  const db = freshDb()
  const west: number[] = []
  const east: number[] = []
  for (let i = 0; i < 60; i++) {
    const lat = 30 + (i % 10) * 0.01
    const off = Math.floor(i / 10) * 0.015
    west.push(insertCustomer(db, { code: `W${i}`, lat, lng: 31.0 + off, classification: i % 3 === 0 ? 'A' : 'B' }))
    east.push(insertCustomer(db, { code: `E${i}`, lat, lng: 31.3 + off, classification: i % 3 === 0 ? 'A' : 'C' }))
  }
  insertCustomer(db, { code: 'NOGPS', lat: null, lng: null })
  insertCustomer(db, { code: 'CLOSED', lat: 30.02, lng: 31.02, status: 'closed' })
  return { db, west, east }
}

describe('Auto Allocation (database)', () => {
  it('creates a NEW draft plan whose territories contain every outlet, without touching other plans', () => {
    const { db, west, east } = seed()
    const other = createPlan(db, { name: 'Hand drawn', notes: null })
    createTerritory(db, { planId: other.id, code: 'H1', name: 'H1', ownerName: null, color: '#257de0', notes: null, geometry: square(30.9, 29.9, 0.6) })
    const before = JSON.stringify(listTerritories(db, other.id))

    const res = generateAutoPlan(db, settings({ balanceBy: 'outlets' }))
    expect(res.plan).toMatchObject({ status: 'draft', source: 'auto', name: 'Auto 1', territoryCount: 2 })
    expect(res.outlets).toBe(120)
    expect(res.territories.map((t) => t.outlets).sort()).toEqual([60, 60])
    expect(JSON.stringify(listTerritories(db, other.id))).toBe(before)
    expect(listPlans(db)).toHaveLength(2)

    const a = analyzePlan(db, res.plan.id)
    expect(a.assigned).toBe(120)
    expect(a.unassigned).toBe(0)
    expect(a.overlaps).toEqual([])
    // East and west each end up together.
    const tOf = (id: number) => a.assignment.territoryIds[a.assignment.customerIds.indexOf(id)]
    expect(new Set(west.map(tOf)).size).toBe(1)
    expect(new Set(east.map(tOf)).size).toBe(1)
    expect(tOf(west[0])).not.toBe(tOf(east[0]))
    expect(res.plan.notes).toContain('Straight-line')
  })

  it('balances workload by class and refuses duplicate names and impossible counts', () => {
    const { db } = seed()
    const s = settings()
    expect(allocationLoad({ status: 'active', classification: 'A', potential: null }, s)).toBe(4 * 30)
    expect(allocationLoad({ status: 'active', classification: 'B', potential: null }, s)).toBe(2 * 20)
    expect(allocationLoad({ status: 'prospect', classification: 'A', potential: null }, s)).toBe(0)
    expect(allocationLoad({ status: 'prospect', classification: 'A', potential: null }, { ...s, includeProspects: true })).toBe(120)
    expect(allocationLoad({ status: 'inactive', classification: 'A', potential: 50 }, { ...s, balanceBy: 'potential' })).toBe(0)
    expect(allocationLoad({ status: 'active', classification: 'A', potential: 50 }, { ...s, balanceBy: 'potential' })).toBe(50)

    const res = generateAutoPlan(db, s)
    expect(res.maxDeviationPct).toBeLessThan(10)
    expect(() => generateAutoPlan(db, s)).toThrow('already exists')
    expect(() => generateAutoPlan(db, settings({ planName: 'Too many', territoryCount: 150 }))).toThrow('fewer than')
    expect(() => generateAutoPlan(db, settings({ planName: 'No potential', balanceBy: 'potential' }))).toThrow('Nothing to balance')
  })

  it('takes salesmen and key-account pins over from the active plan', () => {
    const { db, west, east } = seed()
    const plan = createPlan(db, { name: 'Current', notes: null })
    const w = createTerritory(db, { planId: plan.id, code: 'WEST', name: 'West', ownerName: 'Ahmed', color: '#257de0', notes: null, geometry: square(30.95, 29.95, 0.2) })
    createTerritory(db, { planId: plan.id, code: 'EAST', name: 'East', ownerName: 'Mona', color: '#f47230', notes: null, geometry: square(31.25, 29.95, 0.2) })
    activatePlan(db, plan.id)
    // A key account in the east that Ahmed (west) serves.
    pinCustomer(db, { planId: plan.id, customerId: east[5], territoryId: w.id, reason: 'Key account' })

    const info = getAllocationInfo(db)
    expect(info).toMatchObject({ outlets: 120, withoutCoordinates: 1, activePlan: { name: 'Current', territoryCount: 2, pins: 1, owners: 2 } })

    const res = generateAutoPlan(db, settings({ planName: 'Auto 2', balanceBy: 'outlets' }))
    expect(res.pinsKept).toBe(1)
    expect(res.pinsDropped).toBe(0)
    const byOwner = new Map(res.territories.map((t) => [t.ownerName, t]))
    expect(byOwner.get('Ahmed')?.takenOverFrom).toBe('WEST – West')
    expect(byOwner.get('Mona')?.takenOverFrom).toBe('EAST – East')
    expect(byOwner.get('Ahmed')?.outlets).toBe(61)

    const a = analyzePlan(db, res.plan.id)
    const i = a.assignment.customerIds.indexOf(east[5])
    expect(a.assignment.states[i]).toBe('manual')
    expect(a.assignment.territoryIds[i]).toBe(byOwner.get('Ahmed')!.territoryId)
    expect(west.length).toBe(60)
    // The active plan is untouched.
    expect(listPlans(db).find((p) => p.id === plan.id)?.status).toBe('active')

    const plain = generateAutoPlan(db, settings({ planName: 'Auto 3', keepFromActivePlan: false }))
    expect(plain.pinsKept).toBe(0)
    expect(plain.territories.every((t) => t.ownerName === null)).toBe(true)
  })

  it('balances estimated travel km: sparse areas get fewer outlets', () => {
    const db = freshDb()
    // Dense town: 80 outlets ~0.3 km apart. Rural spread: 20 outlets ~3 km apart.
    for (let i = 0; i < 80; i++) insertCustomer(db, { code: `D${i}`, lat: 30 + (i % 10) * 0.003, lng: 31 + Math.floor(i / 10) * 0.003, classification: 'B' })
    for (let i = 0; i < 20; i++) insertCustomer(db, { code: `R${i}`, lat: 30.5 + (i % 5) * 0.03, lng: 31.5 + Math.floor(i / 5) * 0.03, classification: 'B' })
    const byOutlets = generateAutoPlan(db, settings({ planName: 'By outlets', balanceBy: 'outlets' }))
    const byKm = generateAutoPlan(db, settings({ planName: 'By km', balanceBy: 'distance', tolerancePct: 10 }))
    for (const t of byOutlets.territories) expect(Math.abs(t.outlets - 50)).toBeLessThanOrEqual(3)
    const kms = byKm.territories.map((t) => t.travelKm)
    expect(Math.max(...kms) / Math.min(...kms)).toBeLessThan(1.25)
    for (const t of byKm.territories) expect(t.load).toBeCloseTo(t.travelKm, 6)
    // The rural territory has far fewer outlets than the town one.
    expect(Math.min(...byKm.territories.map((t) => t.outlets))).toBeLessThan(40)
    expect(byKm.plan.notes).toContain('travel km')
    // Every mode reports the estimate.
    expect(byOutlets.territories.every((t) => t.travelKm > 0)).toBe(true)
  })

  it('shares travel km between outlets at the same spot', () => {
    const km = travelShareKm([
      { id: 1, lat: 30, lng: 31 },
      { id: 2, lat: 30, lng: 31 },
      { id: 3, lat: 30, lng: 31.01 }
    ])
    expect(km.get(1)).toBeCloseTo(km.get(3)! / 2, 6)
    expect(km.get(3)).toBeGreaterThan(0.9)
    expect(km.get(3)).toBeLessThan(1)
    expect(allocationLoad({ status: 'active', classification: 'A', potential: null }, settings({ balanceBy: 'distance' }), 2)).toBe(8)
  })

  it('validates the IPC request', () => {
    const schema = ipcRequestSchemas[IPC_CHANNELS.allocationGenerate]
    expect(schema).toBe(autoAllocationSchema)
    expect(schema.safeParse({ ...settings(), planName: '  Auto  ' }).success).toBe(true)
    expect(schema.safeParse({ ...settings(), territoryCount: 1 }).success).toBe(false)
    expect(schema.safeParse({ ...settings(), territoryCount: 2.5 }).success).toBe(false)
    expect(schema.safeParse({ ...settings(), tolerancePct: 50 }).success).toBe(false)
    expect(schema.safeParse({ ...settings(), balanceBy: 'revenue' }).success).toBe(false)
    expect(schema.safeParse({ ...settings(), frequency: { A: 3, B: 2, C: 1, none: 1 } }).success).toBe(false)
    expect(schema.safeParse({ ...settings(), extra: true }).success).toBe(false)
  })
})
