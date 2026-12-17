import { describe, expect, it } from 'vitest'
import type { Polygon } from 'geojson'
import { activatePlan, createPlan, createPlanVersion, createTerritory, listTerritories } from '../../src/main/db/repositories/territories'
import {
  activateRoutePlan,
  createRoutePlan,
  createRouteVersion,
  deleteDraftRoutePlan,
  generateRoutePlan,
  getRouteOverview,
  getRoutePlan,
  getRoutePlanDetail,
  moveCustomerDay,
  updateRoutePlan
} from '../../src/main/db/repositories/routes'
import { buildJourney, haversineKm, routeKm, sequenceStops, visitDays, type EngineCustomer } from '../../src/main/services/routes/engine'
import { buildRouteWorkbook } from '../../src/main/services/routes/excel'
import { DEFAULT_ROUTE_SETTINGS, routeSettingsSchema, type RouteSettings } from '../../src/shared/routeSchema'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { freshDb, insertCustomer } from './helpers'

const square = (lng: number, lat: number, d = 0.1): Polygon => ({
  type: 'Polygon',
  coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]
})
const attrs = (code: string, ownerName: string | null = null) => ({ code, name: `Territory ${code}`, ownerName, color: '#257de0', notes: null })

/** Deterministic pseudo-random numbers (tests must not depend on Math.random). */
function rng(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

function randomCustomers(n: number, seed = 1, freq: (i: number) => number = (i) => [4, 2, 1][i % 3]): EngineCustomer[] {
  const r = rng(seed)
  return Array.from({ length: n }, (_, i) => ({ id: i + 1, lat: 30 + r() * 0.1, lng: 31 + r() * 0.1, frequency: freq(i), minutes: 20 }))
}

const SAT_THU = [6, 0, 1, 2, 3, 4]

function settings(patch: Partial<RouteSettings> = {}): RouteSettings {
  return routeSettingsSchema.parse({ ...DEFAULT_ROUTE_SETTINGS, ...patch })
}

/** An active territory plan with territory W (salesman Ahmed) holding `n` customers, and an empty territory E. */
function setup(n = 60) {
  const db = freshDb()
  const r = rng(7)
  const ids: number[] = []
  for (let i = 0; i < n; i++) {
    ids.push(insertCustomer(db, { code: `R${i + 1}`, lat: 30 + r() * 0.1, lng: 31 + r() * 0.1, classification: ['A', 'B', 'C'][i % 3] }))
  }
  const plan = createPlan(db, { name: 'Cairo 2027', notes: null })
  const west = createTerritory(db, { planId: plan.id, ...attrs('W', 'Ahmed'), geometry: square(31.0, 30.0) })
  const east = createTerritory(db, { planId: plan.id, ...attrs('E'), geometry: square(31.1, 30.0) })
  activatePlan(db, plan.id)
  return { db, plan, west, east, ids }
}

describe('route engine', () => {
  it('measures straight-line distances', () => {
    // Cairo – Alexandria is about 180 km in a straight line.
    expect(haversineKm({ lat: 30.0444, lng: 31.2357 }, { lat: 31.2001, lng: 29.9187 })).toBeGreaterThan(175)
    expect(haversineKm({ lat: 30.0444, lng: 31.2357 }, { lat: 31.2001, lng: 29.9187 })).toBeLessThan(185)
    const stops = [{ lat: 30, lng: 31 }, { lat: 30, lng: 31.01 }]
    expect(routeKm(stops, null, false)).toBeCloseTo(haversineKm(stops[0], stops[1]), 6)
    expect(routeKm(stops, { lat: 30, lng: 30.99 }, true)).toBeCloseTo(haversineKm(stops[0], stops[1]) * 4, 3)
  })

  it('spreads extra weekly visits across the week', () => {
    expect(visitDays(0, 1, 6)).toEqual([0])
    expect(visitDays(0, 2, 6)).toEqual([0, 3])
    expect(visitDays(4, 2, 6)).toEqual([4, 1])
    expect(visitDays(1, 3, 6)).toEqual([1, 3, 5])
  })

  it('gives each customer exactly its frequency, on working days, with ordered days', () => {
    const customers = randomCustomers(90, 3, (i) => [4, 2, 1, 8, 0][i % 5])
    const visits = buildJourney(customers, { workingDays: SAT_THU, start: null, returnToStart: false })
    const count = new Map<number, number>()
    for (const v of visits) count.set(v.customerId, (count.get(v.customerId) ?? 0) + 1)
    for (const c of customers) expect(count.get(c.id) ?? 0).toBe(c.frequency)
    expect(visits.every((v) => SAT_THU.includes(v.weekday) && v.week >= 1 && v.week <= 4)).toBe(true)
    // Weekly customers are visited on the same weekday every week; every-2-weeks customers 2 weeks apart.
    const weekly = customers.find((c) => c.frequency === 4)!
    const wv = visits.filter((v) => v.customerId === weekly.id)
    expect(new Set(wv.map((v) => v.weekday)).size).toBe(1)
    const fort = customers.find((c) => c.frequency === 2)!
    const fv = visits.filter((v) => v.customerId === fort.id).map((v) => v.week).sort()
    expect(fv[1] - fv[0]).toBe(2)
    // Sequences are 1..n within each day.
    const days = new Map<string, number[]>()
    for (const v of visits) days.set(`${v.week}:${v.weekday}`, [...(days.get(`${v.week}:${v.weekday}`) ?? []), v.sequence])
    for (const seqs of days.values()) expect(seqs.sort((a, b) => a - b)).toEqual(seqs.map((_, i) => i + 1))
  })

  it('balances the workload between days and weeks', () => {
    const customers = randomCustomers(300, 11)
    const visits = buildJourney(customers, { workingDays: SAT_THU, start: null, returnToStart: false })
    const perDay = new Map<string, number>()
    for (const v of visits) perDay.set(`${v.week}:${v.weekday}`, (perDay.get(`${v.week}:${v.weekday}`) ?? 0) + 1)
    const counts = [...perDay.values()]
    expect(counts).toHaveLength(24)
    const avg = visits.length / 24
    expect(Math.max(...counts)).toBeLessThanOrEqual(Math.ceil(avg * 1.25))
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(Math.floor(avg * 0.75))
  })

  it('keeps each day compact (beats are geographic areas)', () => {
    // Two far-apart towns, 2 working days: each day should be one town.
    const town = (lng: number, base: number) => Array.from({ length: 20 }, (_, i) => ({ id: base + i, lat: 30 + (i % 5) * 0.002, lng: lng + Math.floor(i / 5) * 0.002, frequency: 4, minutes: 20 }))
    const visits = buildJourney([...town(31, 1), ...town(32, 100)], { workingDays: [0, 1], start: null, returnToStart: false })
    const week1 = visits.filter((v) => v.week === 1)
    for (const day of [0, 1]) {
      const ids = week1.filter((v) => v.weekday === day).map((v) => v.customerId)
      expect(ids).toHaveLength(20)
      expect(ids.every((id) => id < 100) || ids.every((id) => id >= 100)).toBe(true)
    }
  })

  it('orders stops into a short route (2-opt beats a bad order) and starts at the start point', () => {
    const grid = Array.from({ length: 25 }, (_, i) => ({ lat: 30 + (i % 5) * 0.01, lng: 31 + Math.floor(i / 5) * 0.01 }))
    const shuffled = [...grid].sort((a, b) => Math.sin(a.lat * 977 + a.lng * 131) - Math.sin(b.lat * 977 + b.lng * 131))
    const order = sequenceStops(shuffled, null, false)
    expect([...order].sort((a, b) => a - b)).toEqual(shuffled.map((_, i) => i))
    const optimised = routeKm(order.map((i) => shuffled[i]), null, false)
    expect(optimised).toBeLessThan(routeKm(shuffled, null, false) * 0.6)
    // A 5x5 grid with 1.1 km spacing: the best open path is 24 steps.
    expect(optimised).toBeLessThan(24 * 1.12 * 1.15)

    const start = { lat: 29.99, lng: 31.04 }
    const fromStart = sequenceStops(grid, start, false)
    const firstStop = grid[fromStart[0]]
    const nearest = Math.min(...grid.map((g) => haversineKm(start, g)))
    expect(haversineKm(start, firstStop)).toBeCloseTo(nearest, 6)
  })

  it('handles 3,000 customers quickly', () => {
    const customers = randomCustomers(3000, 5)
    const t0 = performance.now()
    const visits = buildJourney(customers, { workingDays: SAT_THU, start: { lat: 30.05, lng: 31.05 }, returnToStart: true })
    expect(visits.length).toBe(customers.reduce((s, c) => s + c.frequency, 0))
    expect(performance.now() - t0).toBeLessThan(15000)
  })
})

describe('route settings validation', () => {
  it('accepts the defaults and sorts working days Saturday first', () => {
    const s = routeSettingsSchema.parse({ ...DEFAULT_ROUTE_SETTINGS, workingDays: [1, 6, 0] })
    expect(s.workingDays).toEqual([6, 0, 1])
  })

  it('rejects bad frequencies, duplicate days and too few days for twice-a-week visits', () => {
    expect(routeSettingsSchema.safeParse({ ...DEFAULT_ROUTE_SETTINGS, frequency: { A: 3, B: 2, C: 1, none: 1 } }).success).toBe(false)
    expect(routeSettingsSchema.safeParse({ ...DEFAULT_ROUTE_SETTINGS, workingDays: [1, 1] }).success).toBe(false)
    const res = routeSettingsSchema.safeParse({ ...DEFAULT_ROUTE_SETTINGS, workingDays: [1], frequency: { A: 8, B: 2, C: 1, none: 1 } })
    expect(res.success).toBe(false)
    expect(res.error?.issues[0].message).toMatch(/at least 2 working days/)
  })

  it('validates IPC requests strictly', () => {
    expect(ipcRequestSchemas[IPC_CHANNELS.routesCreate].safeParse({ territoryId: 1 }).success).toBe(true)
    expect(ipcRequestSchemas[IPC_CHANNELS.routesCreate].safeParse({ territoryId: 1, extra: true }).success).toBe(false)
    expect(ipcRequestSchemas[IPC_CHANNELS.routesMoveCustomer].safeParse({ id: 1, customerId: 2, fromWeekday: 0, toWeekday: 7 }).success).toBe(false)
  })
})

describe('journey plans (database)', () => {
  it('lists the territories of the active territory plan with their customers', () => {
    const { db, west } = setup(30)
    insertCustomer(db, { code: 'P1', lat: 30.05, lng: 31.05, status: 'prospect' })
    const o = getRouteOverview(db)
    expect(o.territoryPlan?.name).toBe('Cairo 2027')
    const row = o.territories.find((t) => t.territoryId === west.id)!
    expect(row.ownerName).toBe('Ahmed')
    // The prospect was added after activation: not assigned yet until "Update assignments".
    expect(row.activeCustomers).toBe(30)
  })

  it('creates a generated draft, reports the workload and the changes since generation', () => {
    const { db, west, ids } = setup(60)
    const plan = createRoutePlan(db, { territoryId: west.id })
    expect(plan.status).toBe('draft')
    expect(plan.version).toBe(1)
    // 20 A (weekly = 4) + 20 B (every 2 weeks = 2) + 20 C (every 4 weeks = 1) = 140 visits.
    expect(plan.visitCount).toBe(140)
    expect(plan.customerCount).toBe(60)

    const d = getRoutePlanDetail(db, plan.id)
    expect(d.days).toHaveLength(24)
    expect(d.summary.visitsPerCycle).toBe(140)
    expect(d.summary.requiredVisits).toBe(140)
    expect(d.summary.capacityVisits).toBe(25 * 6 * 4)
    expect(d.changes).toEqual({ missing: [], extra: [] })
    expect(d.routingServiceConfigured).toBe(false)
    expect(d.days.every((x) => x.straightKm >= 0)).toBe(true)

    // A customer closes: it is reported as no longer eligible.
    db.prepare(`UPDATE customers SET status = 'closed' WHERE id = ?`).run(ids[0])
    expect(getRoutePlanDetail(db, plan.id).changes?.extra).toEqual([ids[0]])
    generateRoutePlan(db, plan.id)
    expect(getRoutePlanDetail(db, plan.id).changes?.extra).toEqual([])
  })

  it('needs an active territory plan', () => {
    const db = freshDb()
    const tp = createPlan(db, { name: 'Draft only', notes: null })
    const t = createTerritory(db, { planId: tp.id, ...attrs('X'), geometry: square(31, 30) })
    expect(() => createRoutePlan(db, { territoryId: t.id })).toThrow(/active territory plan/)
  })

  it('regenerates when settings change, and moves a customer to another day', () => {
    const { db, west, ids } = setup(30)
    const plan = createRoutePlan(db, { territoryId: west.id })
    updateRoutePlan(db, { id: plan.id, settings: settings({ frequency: { A: 4, B: 4, C: 4, none: 4 }, workingDays: [0, 1, 2] }) })
    const d = getRoutePlanDetail(db, plan.id)
    expect(d.summary.visitsPerCycle).toBe(120)
    expect(d.days).toHaveLength(12)

    const c = ids[1]
    const from = d.visits.find((v) => v.customerId === c)!.weekday
    const to = [0, 1, 2].find((x) => x !== from)!
    moveCustomerDay(db, { id: plan.id, customerId: c, fromWeekday: from, toWeekday: to })
    const after = getRoutePlanDetail(db, plan.id)
    const moved = after.visits.filter((v) => v.customerId === c)
    expect(moved).toHaveLength(4)
    expect(moved.every((v) => v.weekday === to && v.manual)).toBe(true)
    // Each day is still numbered 1..n.
    for (const w of [1, 2, 3, 4]) {
      for (const day of [0, 1, 2]) {
        const seqs = after.visits.filter((v) => v.week === w && v.weekday === day).map((v) => v.sequence).sort((a, b) => a - b)
        expect(seqs).toEqual(seqs.map((_, i) => i + 1))
      }
    }
    expect(() => moveCustomerDay(db, { id: plan.id, customerId: c, fromWeekday: to, toWeekday: 5 })).toThrow(/working days/)
  })

  it('activates, archives the previous plan, and protects active and archived plans', () => {
    const { db, west } = setup(30)
    const v1 = createRoutePlan(db, { territoryId: west.id })
    expect(activateRoutePlan(db, v1.id).archivedIds).toEqual([])
    expect(() => updateRoutePlan(db, { id: v1.id, settings: settings() })).toThrow(/new version/)
    expect(() => generateRoutePlan(db, v1.id)).toThrow(/new version/)
    expect(() => deleteDraftRoutePlan(db, v1.id)).toThrow(/Only draft/)
    // Database safety net.
    expect(() => db.prepare('DELETE FROM route_plan_visits WHERE route_plan_id = ?').run(v1.id)).toThrow(/cannot be changed/)
    expect(() => db.prepare('UPDATE route_plans SET settings_json = ? WHERE id = ?').run('{}', v1.id)).toThrow(/cannot be changed/)
    expect(() => db.prepare('DELETE FROM route_plans WHERE id = ?').run(v1.id)).toThrow(/Only draft/)

    // New version copies the visits; activating it archives v1.
    const v2 = createRouteVersion(db, v1.id)
    expect(v2.version).toBe(2)
    expect(v2.visitCount).toBe(v1.visitCount)
    expect(v2.basedOnId).toBe(v1.id)
    expect(activateRoutePlan(db, v2.id).archivedIds).toEqual([v1.id])
    expect(getRoutePlan(db, v1.id).status).toBe('archived')
    expect(() => db.prepare(`UPDATE route_plans SET notes = 'x' WHERE id = ?`).run(v1.id)).toThrow(/cannot be changed/)
    // Notes can still change on the active plan.
    expect(updateRoutePlan(db, { id: v2.id, notes: 'Ramadan hours' }).notes).toBe('Ramadan hours')
  })

  it('deletes drafts only', () => {
    const { db, west } = setup(10)
    const d = createRoutePlan(db, { territoryId: west.id })
    deleteDraftRoutePlan(db, d.id)
    expect(() => getRoutePlan(db, d.id)).toThrow(/not found/)
    expect(db.prepare('SELECT COUNT(*) AS n FROM route_plan_visits').get()).toEqual({ n: 0 })
  })

  it('follows the territory into a new territory plan version', () => {
    const { db, plan, west } = setup(20)
    const r1 = createRoutePlan(db, { territoryId: west.id, settings: settings({ maxVisitsPerDay: 12 }) })
    activateRoutePlan(db, r1.id)
    const tp2 = createPlanVersion(db, plan.id)
    activatePlan(db, tp2.id)
    const newWest = listTerritories(db, tp2.id).find((t) => t.code === 'W')!

    const overview = getRouteOverview(db)
    expect(overview.outdated.map((r) => r.id)).toEqual([r1.id])
    expect(getRoutePlanDetail(db, r1.id).changes).toBeNull()
    expect(() => generateRoutePlan(db, r1.id)).toThrow()

    const r2 = createRouteVersion(db, r1.id)
    expect(r2.territoryId).toBe(newWest.id)
    expect(r2.version).toBe(1)
    expect(getRoutePlanDetail(db, r2.id).settings.maxVisitsPerDay).toBe(12)
    expect(activateRoutePlan(db, r2.id).archivedIds).toEqual([r1.id])
    // A brand-new plan for the new territory inherits the settings of its latest plan.
    expect(getRoutePlanDetail(db, createRoutePlan(db, { territoryId: newWest.id }).id).settings.maxVisitsPerDay).toBe(12)
  })

  it('exports the journey plan to Excel with the straight-line note', () => {
    const { db, west } = setup(12)
    const plan = createRoutePlan(db, { territoryId: west.id, settings: settings({ start: { lat: 30.05, lng: 31.05, label: 'Depot' } }) })
    const wb = buildRouteWorkbook(getRoutePlanDetail(db, plan.id))
    const ws = wb.getWorksheet('Journey plan')!
    expect(ws.rowCount).toBe(1 + plan.visitCount)
    expect(ws.getRow(2).getCell(14).value).toEqual(expect.any(Number))
    const about = wb.getWorksheet('About')!
    let text = ''
    about.eachRow((r) => (text += `${r.getCell(1).value} ${r.getCell(2).value}\n`))
    expect(text).toMatch(/STRAIGHT-LINE/)
    expect(text).toMatch(/Ahmed/)
  })
})

describe('keeping outlet clusters together', () => {
  const daysOf = (visits: { customerId: number; weekday: number }[], ids: number[]) => new Set(visits.filter((v) => ids.includes(v.customerId)).map((v) => v.weekday))

  it('changes nothing when the option is off (existing plans regenerate the same)', () => {
    const customers = randomCustomers(90, 4).map((c, i) => ({ ...c, group: Math.floor(i / 7) }))
    const plain = buildJourney(randomCustomers(90, 4), { workingDays: SAT_THU, start: null, returnToStart: false })
    expect(buildJourney(customers, { workingDays: SAT_THU, start: null, returnToStart: false })).toEqual(plain)
    expect(buildJourney(customers, { workingDays: SAT_THU, start: null, returnToStart: false, keepGroupsTogether: false })).toEqual(plain)
  })

  it('puts every cluster on one weekday', () => {
    // Clusters of 7 neighbouring outlets (sorted by longitude so groups are compact).
    const sorted = randomCustomers(120, 6).sort((a, b) => a.lng - b.lng || a.id - b.id)
    const customers = sorted.map((c, i) => ({ ...c, group: Math.floor(i / 7) }))
    const visits = buildJourney(customers, { workingDays: SAT_THU, start: null, returnToStart: false, keepGroupsTogether: true, dayLimits: { maxVisits: 25, maxMinutes: 420 } })
    for (let g = 0; g <= Math.floor(119 / 7); g++) {
      const ids = customers.filter((c) => c.group === g).map((c) => c.id)
      expect(daysOf(visits, ids).size).toBe(1)
    }
    // Every customer is still planned with its frequency.
    for (const c of customers) expect(visits.filter((v) => v.customerId === c.id)).toHaveLength(c.frequency)
  })

  it('splits a cluster that is too big for one day across consecutive days', () => {
    const r = rng(3)
    // One big weekly cluster of 30 outlets (30 visits a week on its day) and 60 single outlets.
    const big = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, lat: 30.05 + r() * 0.01, lng: 31.05 + r() * 0.01, frequency: 4, minutes: 10, group: 1 }))
    const rest = randomCustomers(60, 8).map((c) => ({ ...c, id: c.id + 100, frequency: 1 }))
    const visits = buildJourney([...big, ...rest], { workingDays: SAT_THU, start: null, returnToStart: false, keepGroupsTogether: true, dayLimits: { maxVisits: 12, maxMinutes: 420 } })
    const days = [...daysOf(visits, big.map((c) => c.id))].map((d) => SAT_THU.indexOf(d)).sort((a, b) => a - b)
    expect(days).toHaveLength(3) // 30 visits / 12 per day → 3 parts
    expect(days[2] - days[0]).toBe(2) // consecutive
  })

  it('uses the territory clusters when the setting is on, and reports clusters on several days', async () => {
    const { autoSplit } = await import('../../src/main/db/repositories/clusters')
    const { db, west } = setup(60)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const plan = createRoutePlan(db, { territoryId: west.id, settings: settings({ keepClustersTogether: true }) })
    const d = getRoutePlanDetail(db, plan.id)
    expect(d.clusterCount).toBe(9)
    expect(d.customers.every((c) => c.clusterCode !== null)).toBe(true)
    expect(d.clustersOnSeveralDays).toEqual([])
    // Off: clusters are spread like before and reported only as information.
    const off = createRoutePlan(db, { territoryId: west.id, settings: settings({ keepClustersTogether: false }) })
    expect(getRoutePlanDetail(db, off.id).settings.keepClustersTogether).toBe(false)
    // Excel has the cluster of each visit.
    const ws = buildRouteWorkbook(d).getWorksheet('Journey plan')!
    expect(ws.getRow(1).getCell(15).value).toBe('Cluster')
    expect(String(ws.getRow(2).getCell(15).value)).toMatch(/^C\d+$/)
  })

  it('reads plans saved before this option as "off"', () => {
    const { keepClustersTogether: _k, ...old } = DEFAULT_ROUTE_SETTINGS
    expect(routeSettingsSchema.parse(old).keepClustersTogether).toBe(false)
  })
})
