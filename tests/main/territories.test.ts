import { describe, expect, it } from 'vitest'
import type { Polygon } from 'geojson'
import {
  activatePlan,
  analyzePlan,
  createPlan,
  createPlanVersion,
  createTerritory,
  customerAssignmentHistory,
  deleteDraftPlan,
  deleteTerritory,
  getPlan,
  listPlans,
  listTerritories,
  pinCustomer,
  updateAssignments,
  updatePlan,
  updateTerritory
} from '../../src/main/db/repositories/territories'
import { findOverlaps, placePoints } from '../../src/main/services/territories/assign'
import { saveSuggestionAsDraft } from '../../src/main/services/territories/allocation'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { territoryGeometrySchema } from '../../src/shared/territorySchema'
import { freshDb, insertCustomer } from './helpers'

/** Square of d degrees with its south-west corner at (lng, lat). */
const square = (lng: number, lat: number, d = 0.1): Polygon => ({
  type: 'Polygon',
  coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]
})
const attrs = (code: string) => ({ code, name: `Territory ${code}`, ownerName: null, color: '#257de0', notes: null })

/** West (31.0–31.1) and East (31.1–31.2) squares side by side at latitude 30.0–30.1. */
function setup() {
  const db = freshDb()
  const plan = createPlan(db, { name: 'Cairo 2027', notes: null })
  const west = createTerritory(db, { planId: plan.id, ...attrs('W'), geometry: square(31.0, 30.0) })
  const east = createTerritory(db, { planId: plan.id, ...attrs('E'), geometry: square(31.1, 30.0) })
  const inWest = insertCustomer(db, { code: 'IN-W', lat: 30.05, lng: 31.05, classification: 'A' })
  const inEast = insertCustomer(db, { code: 'IN-E', lat: 30.05, lng: 31.15 })
  const outside = insertCustomer(db, { code: 'OUT', lat: 30.5, lng: 31.5 })
  const noGps = insertCustomer(db, { code: 'NOGPS', lat: null, lng: null })
  const closed = insertCustomer(db, { code: 'CLOSED', lat: 30.05, lng: 31.05, status: 'closed' })
  return { db, plan, west, east, inWest, inEast, outside, noGps, closed }
}

const stateOf = (a: ReturnType<typeof analyzePlan>, customerId: number) => {
  const i = a.assignment.customerIds.indexOf(customerId)
  return i < 0 ? undefined : { territoryId: a.assignment.territoryIds[i], state: a.assignment.states[i] }
}

const openRows = (db: ReturnType<typeof freshDb>, planId: number) =>
  db.prepare('SELECT customer_id, territory_id, method FROM customer_territory_assignments WHERE plan_id = ? AND unassigned_at IS NULL ORDER BY customer_id').all(planId)

describe('point-in-polygon placement (Turf)', () => {
  it('places points inside one shape, flags overlaps and points outside, and lets pins win', () => {
    const shapes = [{ id: 1, geometry: square(31, 30) }, { id: 2, geometry: square(31.05, 30) }, { id: 3, geometry: null }]
    const res = placePoints(shapes, [
      { id: 10, lat: 30.05, lng: 31.02 }, // only 1
      { id: 11, lat: 30.05, lng: 31.07 }, // 1 and 2
      { id: 12, lat: 31, lng: 32 }, // none
      { id: 13, lat: 31, lng: 32 } // none, but pinned to 2
    ], new Map([[13, 2]]))
    expect(res.get(10)).toMatchObject({ territoryId: 1, state: 'inside' })
    expect(res.get(11)).toMatchObject({ territoryId: null, state: 'overlap', containing: [1, 2] })
    expect(res.get(12)).toMatchObject({ territoryId: null, state: 'outside' })
    expect(res.get(13)).toMatchObject({ territoryId: 2, state: 'manual' })
  })

  it('handles multipolygons and holes', () => {
    const donut: Polygon = {
      type: 'Polygon',
      coordinates: [square(31, 30, 1).coordinates[0], [[31.4, 30.4], [31.4, 30.6], [31.6, 30.6], [31.6, 30.4], [31.4, 30.4]]]
    }
    const multi = { type: 'MultiPolygon' as const, coordinates: [square(33, 30).coordinates, square(34, 30).coordinates] }
    const res = placePoints([{ id: 1, geometry: donut }, { id: 2, geometry: multi }], [
      { id: 1, lat: 30.2, lng: 31.2 },
      { id: 2, lat: 30.5, lng: 31.5 }, // in the hole
      { id: 3, lat: 30.05, lng: 34.05 } // second part of the multipolygon
    ])
    expect(res.get(1)?.territoryId).toBe(1)
    expect(res.get(2)?.state).toBe('outside')
    expect(res.get(3)?.territoryId).toBe(2)
  })

  it('finds overlapping territories but ignores shapes that only share a border', () => {
    const overlaps = findOverlaps([
      { id: 1, geometry: square(31, 30) },
      { id: 2, geometry: square(31.1, 30) }, // touches 1
      { id: 3, geometry: square(31.15, 30) } // overlaps 2 by half
    ])
    expect(overlaps).toHaveLength(1)
    expect(overlaps[0]).toMatchObject({ territoryAId: 2, territoryBId: 3 })
    expect(overlaps[0].areaKm2).toBeGreaterThan(50)
  })

  it('places 10,000 customers in 100 territories quickly', () => {
    const shapes = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, geometry: square(30 + (i % 10) * 0.1, 29 + Math.floor(i / 10) * 0.1) }))
    const points = Array.from({ length: 10_000 }, (_, i) => ({ id: i, lat: 29 + (i % 100) / 100 + 0.001, lng: 30 + Math.floor(i / 100) / 100 + 0.001 }))
    const t0 = performance.now()
    const res = placePoints(shapes, points)
    expect(performance.now() - t0).toBeLessThan(2000)
    expect([...res.values()].filter((p) => p.territoryId !== null).length).toBeGreaterThan(9000)
  })
})

describe('territory plans', () => {
  it('analyses a draft live without storing assignments', () => {
    const { db, plan, west, east, inWest, inEast, outside, noGps, closed } = setup()
    const a = analyzePlan(db, plan.id)
    expect(stateOf(a, inWest)).toEqual({ territoryId: west.id, state: 'inside' })
    expect(stateOf(a, inEast)).toEqual({ territoryId: east.id, state: 'inside' })
    expect(stateOf(a, outside)).toEqual({ territoryId: null, state: 'outside' })
    expect(stateOf(a, noGps)).toBeUndefined()
    expect(stateOf(a, closed)).toBeUndefined()
    expect(a).toMatchObject({ assigned: 2, unassigned: 1, withoutCoordinates: 1, inOverlap: 0, pendingChanges: 0 })
    expect(a.territories.find((t) => t.territoryId === west.id)).toMatchObject({ customers: 1, classA: 1 })
    expect(openRows(db, plan.id)).toEqual([])
  })

  it('refuses duplicate plan names and duplicate codes in a plan', () => {
    const { db, plan } = setup()
    expect(() => createPlan(db, { name: 'cairo 2027', notes: null })).toThrow('already exists')
    expect(() => createTerritory(db, { planId: plan.id, ...attrs('W'), geometry: square(32, 30) })).toThrow('already used')
  })

  it('activates a draft: writes assignments, archives the previous plan and keeps its history', () => {
    const { db, plan, west, inWest, outside } = setup()
    const first = activatePlan(db, plan.id)
    expect(first.previousPlanId).toBeNull()
    expect(first.assignments).toMatchObject({ added: 2, assigned: 2, unassigned: 1 })
    expect(getPlan(db, plan.id).status).toBe('active')
    expect(openRows(db, plan.id)).toHaveLength(2)

    // New version: West grows to include the "outside" customer.
    const v2 = createPlanVersion(db, plan.id)
    expect(v2).toMatchObject({ name: 'Cairo 2027', version: 2, status: 'draft', basedOnPlanId: plan.id, territoryCount: 2 })
    const westV2 = listTerritories(db, v2.id).find((t) => t.code === 'W')!
    expect(westV2.copiedFromId).toBe(west.id)
    updateTerritory(db, { id: westV2.id, geometry: square(31.0, 30.0, 1) })
    const second = activatePlan(db, v2.id)
    expect(second.previousPlanId).toBe(plan.id)
    expect(getPlan(db, plan.id).status).toBe('archived')
    expect(openRows(db, plan.id)).toEqual([])

    const history = customerAssignmentHistory(db, inWest)
    expect(history.map((h) => [h.planVersion, h.territoryCode, h.endReason])).toEqual([
      [2, 'W', null],
      [1, 'W', 'Plan archived']
    ])
    expect(customerAssignmentHistory(db, outside).map((h) => h.planVersion)).toEqual([2])

    // The archived plan still shows how customers were assigned.
    const archived = analyzePlan(db, plan.id)
    expect(stateOf(archived, inWest)).toEqual({ territoryId: west.id, state: 'inside' })
    expect(stateOf(archived, outside)?.territoryId).toBeNull()
  })

  it('refuses to activate an empty plan or an active one', () => {
    const db = freshDb()
    const plan = createPlan(db, { name: 'Empty', notes: null })
    expect(() => activatePlan(db, plan.id)).toThrow('at least one territory')
    createTerritory(db, { planId: plan.id, ...attrs('T1'), geometry: square(31, 30) })
    activatePlan(db, plan.id)
    expect(() => activatePlan(db, plan.id)).toThrow('Only a draft')
  })

  it('locks shapes and codes of the active plan, and everything in archived plans', () => {
    const { db, plan, west } = setup()
    activatePlan(db, plan.id)
    expect(() => updateTerritory(db, { id: west.id, geometry: square(32, 30) })).toThrow('new version')
    expect(() => updateTerritory(db, { id: west.id, values: { code: 'X' } })).toThrow('new version')
    expect(() => deleteTerritory(db, west.id)).toThrow('draft')
    expect(() => createTerritory(db, { planId: plan.id, ...attrs('N'), geometry: square(33, 30) })).toThrow('draft')
    // Owner (salesman) changes are allowed in the active plan.
    expect(updateTerritory(db, { id: west.id, values: { ownerName: 'أحمد علي' } }).ownerName).toBe('أحمد علي')

    const v2 = createPlanVersion(db, plan.id)
    activatePlan(db, v2.id)
    expect(() => updateTerritory(db, { id: west.id, values: { name: 'x' } })).toThrow('read-only')
    expect(() => pinCustomer(db, { planId: plan.id, customerId: 1, territoryId: west.id })).toThrow('read-only')
  })

  it('database triggers protect history even if the application rules are bypassed', () => {
    const { db, plan, west } = setup()
    activatePlan(db, plan.id)
    expect(() => db.prepare('DELETE FROM territory_plans WHERE id = ?').run(plan.id)).toThrow('Only draft')
    expect(() => db.prepare('DELETE FROM territories WHERE id = ?').run(west.id)).toThrow('cannot be deleted')
    expect(() => db.prepare('DELETE FROM customer_territory_assignments').run()).toThrow('cannot be deleted')
    expect(() => db.prepare(`UPDATE territories SET boundary_geojson = '{}' WHERE id = ?`).run(west.id)).toThrow('cannot be changed')
    const row = db.prepare('SELECT id FROM customer_territory_assignments LIMIT 1').get() as { id: number }
    expect(() => db.prepare('UPDATE customer_territory_assignments SET territory_id = territory_id + 1 WHERE id = ?').run(row.id)).toThrow('cannot be changed')
    db.prepare(`UPDATE customer_territory_assignments SET unassigned_at = 'x' WHERE id = ?`).run(row.id)
    expect(() => db.prepare(`UPDATE customer_territory_assignments SET unassigned_at = 'y' WHERE id = ?`).run(row.id)).toThrow('cannot be changed')
  })

  it('deletes drafts and draft territories only', () => {
    const { db, plan, west } = setup()
    deleteTerritory(db, west.id)
    expect(listTerritories(db, plan.id)).toHaveLength(1)
    deleteDraftPlan(db, plan.id)
    expect(listPlans(db)).toEqual([])
  })

  it('renames only a new draft', () => {
    const { db, plan } = setup()
    expect(updatePlan(db, { id: plan.id, name: 'Cairo North', notes: 'Pilot' })).toMatchObject({ name: 'Cairo North', notes: 'Pilot' })
    activatePlan(db, plan.id)
    expect(() => updatePlan(db, { id: plan.id, name: 'Other' })).toThrow('renamed')
    expect(updatePlan(db, { id: plan.id, notes: 'Live' }).notes).toBe('Live')
  })
})

describe('assignments in the active plan', () => {
  it('"Update assignments" adds new customers and closes rows of customers that moved or closed', () => {
    const { db, plan, east, inWest } = setup()
    activatePlan(db, plan.id)
    const newcomer = insertCustomer(db, { code: 'NEW', lat: 30.02, lng: 31.12 })
    db.prepare(`UPDATE customers SET latitude = 30.05, longitude = 31.15 WHERE id = ?`).run(inWest) // moved to East
    const a = analyzePlan(db, plan.id)
    expect(stateOf(a, newcomer)).toEqual({ territoryId: null, state: 'pending' })
    expect(a.pendingChanges).toBe(2)

    const res = updateAssignments(db, plan.id)
    expect(res).toMatchObject({ added: 2, closed: 1, unchanged: 1 })
    expect(analyzePlan(db, plan.id).pendingChanges).toBe(0)
    expect(customerAssignmentHistory(db, inWest).map((h) => [h.territoryId === east.id, h.endReason])).toEqual([
      [true, null],
      [false, 'Territory boundaries changed']
    ])

    db.prepare(`UPDATE customers SET status = 'closed' WHERE id = ?`).run(newcomer)
    expect(updateAssignments(db, plan.id)).toMatchObject({ closed: 1, added: 0 })
    expect(customerAssignmentHistory(db, newcomer)[0].endReason).toBe('Customer closed or coordinates removed')
  })

  it('manual pins win over the boundaries, survive updates and carry into new versions', () => {
    const { db, plan, west, east, inWest, outside } = setup()
    activatePlan(db, plan.id)
    pinCustomer(db, { planId: plan.id, customerId: outside, territoryId: east.id, reason: 'Key account served by East' })
    pinCustomer(db, { planId: plan.id, customerId: inWest, territoryId: east.id })
    expect(updateAssignments(db, plan.id)).toMatchObject({ added: 0, closed: 0 })
    const a = analyzePlan(db, plan.id)
    expect(stateOf(a, outside)).toEqual({ territoryId: east.id, state: 'manual' })
    expect(a.manualPins).toBe(2)

    const v2 = createPlanVersion(db, plan.id)
    const eastV2 = listTerritories(db, v2.id).find((t) => t.code === 'E')!
    expect(stateOf(analyzePlan(db, v2.id), outside)).toEqual({ territoryId: eastV2.id, state: 'manual' })

    // Removing the pin in the active plan lets the boundaries decide again, immediately.
    pinCustomer(db, { planId: plan.id, customerId: inWest, territoryId: null })
    expect(stateOf(analyzePlan(db, plan.id), inWest)).toEqual({ territoryId: west.id, state: 'inside' })
    expect(customerAssignmentHistory(db, inWest).filter((h) => h.planId === plan.id).map((h) => [h.method, h.endReason])).toEqual([
      ['auto', null],
      ['manual', 'Manual pin removed'],
      ['auto', 'Reassigned manually']
    ])
  })

  it('leaves customers in overlapping territories unassigned until resolved', () => {
    const { db, plan, inWest } = setup()
    const overlap = createTerritory(db, { planId: plan.id, ...attrs('O'), geometry: square(31.0, 30.0, 0.06) })
    const a = analyzePlan(db, plan.id)
    expect(stateOf(a, inWest)).toEqual({ territoryId: null, state: 'overlap' })
    expect(a.inOverlap).toBe(1)
    expect(a.overlaps.flatMap((o) => [o.territoryAId, o.territoryBId])).toContain(overlap.id)
    pinCustomer(db, { planId: plan.id, customerId: inWest, territoryId: overlap.id })
    expect(stateOf(analyzePlan(db, plan.id), inWest)?.state).toBe('manual')
  })

  it('refuses pins for closed customers, customers without coordinates and foreign territories', () => {
    const { db, plan, west, noGps, closed, inWest } = setup()
    const other = createPlan(db, { name: 'Other', notes: null })
    const foreign = createTerritory(db, { planId: other.id, ...attrs('F'), geometry: square(31, 30) })
    expect(() => pinCustomer(db, { planId: plan.id, customerId: noGps, territoryId: west.id })).toThrow('coordinates')
    expect(() => pinCustomer(db, { planId: plan.id, customerId: closed, territoryId: west.id })).toThrow('Closed')
    expect(() => pinCustomer(db, { planId: plan.id, customerId: inWest, territoryId: foreign.id })).toThrow('another plan')
  })
})

describe('auto-allocation hook', () => {
  it('saves a suggestion as a draft plan marked as automatic', () => {
    const db = freshDb()
    const plan = saveSuggestionAsDraft(db, { planName: 'Auto 1', notes: 'Balanced by outlets', territories: [{ code: 'A1', name: 'Auto 1', geometry: square(31, 30) }] })
    expect(plan).toMatchObject({ status: 'draft', source: 'auto', territoryCount: 1 })
  })
})

describe('territory IPC validation', () => {
  it('validates shapes: closed rings, WGS84 range, enough corners', () => {
    expect(territoryGeometrySchema.safeParse(square(31, 30)).success).toBe(true)
    expect(territoryGeometrySchema.safeParse({ type: 'Polygon', coordinates: [[[31, 30], [31.1, 30], [31, 30]]] }).success).toBe(false)
    expect(territoryGeometrySchema.safeParse({ type: 'Polygon', coordinates: [[[31, 30], [31.1, 30], [31.1, 30.1], [31, 30.2]]] }).success).toBe(false)
    expect(territoryGeometrySchema.safeParse({ type: 'Polygon', coordinates: [[[310, 30], [311, 30], [311, 31], [310, 30]]] }).success).toBe(false)
    expect(territoryGeometrySchema.safeParse({ type: 'Point', coordinates: [31, 30] }).success).toBe(false)
  })

  it('cleans territory attributes and rejects unknown fields', () => {
    const schema = ipcRequestSchemas[IPC_CHANNELS.territoriesCreate]
    const ok = schema.safeParse({ planId: 1, code: ' t-01 ', name: ' منطقة  القاهرة ', ownerName: '', color: '#ABCDEF', notes: null, geometry: square(31, 30) })
    expect(ok.success && ok.data).toMatchObject({ code: 'T-01', name: 'منطقة القاهرة', ownerName: null, color: '#abcdef' })
    expect(schema.safeParse({ planId: 1, ...attrs('T 1'), geometry: square(31, 30) }).success).toBe(false)
    expect(schema.safeParse({ planId: 1, ...attrs('T1'), geometry: square(31, 30), sql: 'x' }).success).toBe(false)
    expect(ipcRequestSchemas[IPC_CHANNELS.territoriesUpdate].safeParse({ id: 1, values: { color: 'red' } }).success).toBe(false)
  })
})
