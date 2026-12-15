import { describe, expect, it } from 'vitest'
import type { Polygon } from 'geojson'
import { activatePlan, createPlan, createTerritory } from '../../src/main/db/repositories/territories'
import { activateRoutePlan, createRoutePlan } from '../../src/main/db/repositories/routes'
import { computeCoverage, getCoverageReport, toReport } from '../../src/main/db/repositories/coverage'
import { buildCoverage, coverageStage, type CoverageOutlet, type CoverageTerritory } from '../../src/main/services/coverage/engine'
import { buildCoverageWorkbook } from '../../src/main/services/coverage/excel'
import { COVERAGE_LIMITS } from '../../src/shared/constants'
import { DEFAULT_ROUTE_SETTINGS } from '../../src/shared/routeSchema'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { freshDb, insertCustomer } from './helpers'

const square = (lng: number, lat: number, d = 0.1): Polygon => ({
  type: 'Polygon',
  coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]
})
const attrs = (code: string, ownerName: string | null = null) => ({ code, name: `Territory ${code}`, ownerName, color: '#257de0', notes: null })

const outlet = (over: Partial<CoverageOutlet> = {}): CoverageOutlet => ({
  id: 1, code: 'C1', name: 'Outlet', typeId: 1, typeName: 'Kiosk', classification: 'B', potential: 50, status: 'active',
  governorate: 'Cairo', district: 'Nasr City', hasCoordinates: true, territoryId: 10, containing: [], visits: 2, ...over
})
const T: CoverageTerritory[] = [
  { id: 10, code: 'W', name: 'West', ownerName: 'Ahmed', hasJourneyPlan: true },
  { id: 11, code: 'E', name: 'East', ownerName: null, hasJourneyPlan: false }
]
const tMap = new Map(T.map((t) => [t.id, t]))

describe('coverage engine', () => {
  it('gives each outlet the first stage that applies', () => {
    expect(coverageStage(outlet({ hasCoordinates: false }), true, tMap)).toBe('no_coordinates')
    expect(coverageStage(outlet(), false, tMap)).toBe('no_territory_plan')
    expect(coverageStage(outlet({ territoryId: null }), true, tMap)).toBe('outside')
    expect(coverageStage(outlet({ territoryId: null, containing: [10, 11] }), true, tMap)).toBe('overlap')
    expect(coverageStage(outlet({ territoryId: null, containing: [10] }), true, tMap)).toBe('pending_assignment')
    expect(coverageStage(outlet({ territoryId: 11 }), true, tMap)).toBe('no_journey_plan')
    expect(coverageStage(outlet({ visits: 0 }), true, tMap)).toBe('not_in_journey_plan')
    expect(coverageStage(outlet(), true, tMap)).toBe('covered')
  })

  it('adds up figures by every breakdown and ranks gaps by potential', () => {
    const outlets = [
      outlet({ id: 1, code: 'A1', classification: 'A', potential: 90 }),
      outlet({ id: 2, code: 'A2', classification: 'A', potential: 80, visits: 0 }),
      outlet({ id: 3, code: 'B1', potential: 30, territoryId: 11, governorate: ' Giza ', district: null }),
      outlet({ id: 4, code: 'N1', classification: null, potential: null, territoryId: null, hasCoordinates: false, governorate: null })
    ]
    const r = buildCoverage(outlets, T, true)
    expect(r.totals).toMatchObject({ outlets: 4, withCoordinates: 3, assigned: 3, covered: 1, visitsPerCycle: 2, classA: 2, classACovered: 1, potentialTotal: 200, potentialCovered: 90, unscored: 1 })
    expect(r.stages).toMatchObject({ covered: 1, not_in_journey_plan: 1, no_journey_plan: 1, no_coordinates: 1, outside: 0 })
    expect(r.gaps.map((g) => g.code)).toEqual(['A2', 'B1', 'N1'])
    expect(r.gaps[0]).toMatchObject({ territoryCodes: ['W'], ownerName: 'Ahmed', stage: 'not_in_journey_plan' })

    const byTerritory = new Map(r.dimensions.territory.map((x) => [x.label, x]))
    expect(byTerritory.get('W – West')).toMatchObject({ outlets: 2, covered: 1, detail: 'Ahmed' })
    expect(byTerritory.get('E – East')).toMatchObject({ outlets: 1, covered: 0 })
    expect(byTerritory.get('Not assigned')).toMatchObject({ outlets: 1 })
    // Governorate names are trimmed; empty ones are grouped as Unspecified.
    expect(r.dimensions.governorate.map((x) => x.label).sort()).toEqual(['Cairo', 'Giza', 'Unspecified'])
    expect(r.dimensions.district.find((x) => x.detail === 'Giza')?.label).toBe('Unspecified')
    expect(r.dimensions.classification.map((x) => x.key)).toEqual(['A', 'B', 'C', 'none'])
    expect(r.dimensions.classification[2].outlets).toBe(0)
  })

  it('lists every territory of the plan, even one without outlets', () => {
    const r = buildCoverage([], T, true)
    expect(r.dimensions.territory).toHaveLength(2)
    expect(r.totals.outlets).toBe(0)
  })
})

/**
 * Active territory plan: W (Ahmed, with an active journey plan) and E (no journey plan).
 * Outlets: 4 inside W (A, B, C, unclassified), 1 inside E, 1 outside both, 1 without coordinates,
 * 1 prospect inside W, 1 closed inside W.
 */
function setup() {
  const db = freshDb()
  const ids = {
    a: insertCustomer(db, { code: 'WA', classification: 'A', lat: 30.05, lng: 31.05 }),
    b: insertCustomer(db, { code: 'WB', classification: 'B', lat: 30.02, lng: 31.02 }),
    c: insertCustomer(db, { code: 'WC', classification: 'C', lat: 30.08, lng: 31.08 }),
    none: insertCustomer(db, { code: 'WN', classification: null, lat: 30.06, lng: 31.03 }),
    east: insertCustomer(db, { code: 'E1', lat: 30.05, lng: 31.15, governorate: 'Giza' }),
    outside: insertCustomer(db, { code: 'OUT', lat: 29.5, lng: 31.5 }),
    noCoords: insertCustomer(db, { code: 'NOXY', lat: null, lng: null }),
    prospect: insertCustomer(db, { code: 'PR', status: 'prospect', lat: 30.04, lng: 31.04 }),
    closed: insertCustomer(db, { code: 'CL', status: 'closed', lat: 30.03, lng: 31.03 })
  }
  db.prepare('UPDATE customers SET potential_score = 80 WHERE id = ?').run(ids.a)
  db.prepare('UPDATE customers SET potential_score = 60 WHERE id = ?').run(ids.east)
  const plan = createPlan(db, { name: 'Cairo 2027', notes: null })
  const west = createTerritory(db, { planId: plan.id, ...attrs('W', 'Ahmed'), geometry: square(31.0, 30.0) })
  const east = createTerritory(db, { planId: plan.id, ...attrs('E'), geometry: square(31.1, 30.0) })
  activatePlan(db, plan.id)
  return { db, plan, west, east, ids }
}

describe('coverage report (database)', () => {
  it('reports no territory plan when none is active', () => {
    const db = freshDb()
    insertCustomer(db)
    insertCustomer(db, { lat: null, lng: null })
    const r = getCoverageReport(db, false)
    expect(r.territoryPlan).toBeNull()
    expect(r.stages).toMatchObject({ no_territory_plan: 1, no_coordinates: 1, covered: 0 })
  })

  it('explains every gap and counts journey-plan coverage', () => {
    const { db, west, ids } = setup()
    // No journey plan yet: every assigned outlet lacks one.
    let r = getCoverageReport(db, false)
    expect(r.totals.outlets).toBe(7) // active only: prospect and closed are out of scope
    expect(r.stages).toMatchObject({ no_journey_plan: 5, outside: 1, no_coordinates: 1, covered: 0 })

    // Activate a journey plan for W where unclassified outlets are not visited.
    const route = createRoutePlan(db, { territoryId: west.id, settings: { ...DEFAULT_ROUTE_SETTINGS, frequency: { A: 4, B: 2, C: 1, none: 0 } } })
    activateRoutePlan(db, route.id)
    r = getCoverageReport(db, false)
    expect(r.territoriesWithJourneyPlan).toBe(1)
    expect(r.stages).toMatchObject({ covered: 3, not_in_journey_plan: 1, no_journey_plan: 1, outside: 1, no_coordinates: 1 })
    expect(r.totals.visitsPerCycle).toBe(4 + 2 + 1)
    expect(r.totals).toMatchObject({ classA: 1, classACovered: 1, potentialTotal: 140, potentialCovered: 80 })
    // Gaps: highest potential first.
    expect(r.gaps[0]).toMatchObject({ customerId: ids.east, stage: 'no_journey_plan', territoryCodes: ['E'] })
    expect(r.gaps.find((g) => g.customerId === ids.none)?.stage).toBe('not_in_journey_plan')
    const w = r.dimensions.territory.find((x) => x.key === `t${west.id}`)!
    expect(w).toMatchObject({ outlets: 4, assigned: 4, covered: 3, detail: 'Ahmed' })

    // Prospects can be included: the prospect is assigned to W but not in the journey plan.
    const withProspects = getCoverageReport(db, true)
    expect(withProspects.totals.outlets).toBe(8)
    expect(withProspects.gaps.find((g) => g.customerId === ids.prospect)?.stage).toBe('not_in_journey_plan')
  })

  it('spots outlets inside a territory whose assignments were not updated', () => {
    const { db } = setup()
    const late = insertCustomer(db, { code: 'LATE', lat: 30.07, lng: 31.07 })
    const r = getCoverageReport(db, false)
    expect(r.gaps.find((g) => g.customerId === late)).toMatchObject({ stage: 'pending_assignment', territoryCodes: ['W'] })
  })

  it('reads without writing anything', () => {
    const { db } = setup()
    const count = () => db.prepare('SELECT (SELECT COUNT(*) FROM customer_territory_assignments) + (SELECT COUNT(*) FROM route_plans) AS n').get()
    const before = count()
    getCoverageReport(db, true)
    expect(count()).toEqual(before)
  })

  it('caps the gap list on screen but exports every gap row', () => {
    const { db } = setup()
    const data = computeCoverage(db, false)
    const many = { ...data, result: { ...data.result, gaps: Array.from({ length: COVERAGE_LIMITS.maxGaps + 5 }, () => data.result.gaps[0]) } }
    const r = toReport(many)
    expect(r.gaps).toHaveLength(COVERAGE_LIMITS.maxGaps)
    expect(r.gapsTruncated).toBe(true)

    const wb = buildCoverageWorkbook(data)
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Summary', 'By territory', 'By governorate', 'By district', 'By customer type', 'By class', 'Gaps'])
    expect(wb.getWorksheet('Gaps')!.rowCount).toBe(1 + data.result.gaps.length)
    expect(wb.getWorksheet('By territory')!.getRow(1).getCell(2).value).toBe('Salesman')
  })

  it('validates IPC requests strictly', () => {
    const schema = ipcRequestSchemas[IPC_CHANNELS.coverageGet]
    expect(schema.safeParse({ includeProspects: true }).success).toBe(true)
    expect(schema.safeParse({}).success).toBe(false)
    expect(schema.safeParse({ includeProspects: true, sql: 'x' }).success).toBe(false)
    expect(ipcRequestSchemas[IPC_CHANNELS.coverageExport].safeParse({ includeProspects: 'yes' }).success).toBe(false)
  })
})
