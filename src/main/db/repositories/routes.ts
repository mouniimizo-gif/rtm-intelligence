/**
 * Journey plans (route plans): one per territory of the active territory plan; the territory
 * owner is the salesman. Versioned like territory plans:
 *  - DRAFT: settings can change, visits are (re)generated and can be moved between days.
 *  - ACTIVE: at most one per territory; settings and visits are fixed (make a new version).
 *  - ARCHIVED: read-only history.
 * Database triggers (migration v5) enforce the same rules underneath.
 */
import type Database from 'better-sqlite3'
import { ROUTE_CYCLE_WEEKS, ROUTE_LIMITS, TERRITORY_COLORS, type Classification, type CustomerStatus, type PlanStatus } from '@shared/constants'
import { classKey, DEFAULT_ROUTE_SETTINGS, routeSettingsSchema, type RouteSettings } from '@shared/routeSchema'
import type {
  RouteCustomer,
  RouteDayStats,
  RouteOverview,
  RoutePlanDetail,
  RoutePlanSummary,
  RouteSummaryStats,
  RouteTerritoryRow,
  RouteVisit
} from '@shared/types'
import { UserFacingError } from '../../errors'
import { buildJourney, routeKm, sequenceStops } from '../../services/routes/engine'
import { getTerritory } from './territories'

const now = (): string => new Date().toISOString()

// ------------------------------------------------------------------ rows / mapping

interface RoutePlanRow {
  id: number
  territory_id: number
  territory_code: string
  territory_name: string
  owner_name: string | null
  territory_color: string | null
  territory_plan_id: number
  territory_plan_name: string
  territory_plan_version: number
  territory_plan_status: PlanStatus
  version: number
  status: PlanStatus
  based_on_id: number | null
  notes: string | null
  created_at: string
  generated_at: string | null
  activated_at: string | null
  archived_at: string | null
  customer_count: number
  visit_count: number
}

const ROUTE_SELECT = `SELECT r.id, r.territory_id, t.code AS territory_code, t.name AS territory_name, t.owner_name, t.color AS territory_color,
  t.plan_id AS territory_plan_id, p.name AS territory_plan_name, p.version AS territory_plan_version, p.status AS territory_plan_status,
  r.version, r.status, r.based_on_id, r.notes, r.created_at, r.generated_at, r.activated_at, r.archived_at,
  (SELECT COUNT(DISTINCT v.customer_id) FROM route_plan_visits v WHERE v.route_plan_id = r.id) AS customer_count,
  (SELECT COUNT(*) FROM route_plan_visits v WHERE v.route_plan_id = r.id) AS visit_count
  FROM route_plans r JOIN territories t ON t.id = r.territory_id JOIN territory_plans p ON p.id = t.plan_id`

function toSummary(r: RoutePlanRow): RoutePlanSummary {
  return {
    id: r.id,
    territoryId: r.territory_id,
    territoryCode: r.territory_code,
    territoryName: r.territory_name,
    ownerName: r.owner_name,
    territoryColor: r.territory_color ?? TERRITORY_COLORS[0],
    territoryPlanId: r.territory_plan_id,
    territoryPlanName: r.territory_plan_name,
    territoryPlanVersion: r.territory_plan_version,
    territoryPlanStatus: r.territory_plan_status,
    version: r.version,
    status: r.status,
    basedOnId: r.based_on_id,
    notes: r.notes,
    createdAt: r.created_at,
    generatedAt: r.generated_at,
    activatedAt: r.activated_at,
    archivedAt: r.archived_at,
    customerCount: r.customer_count,
    visitCount: r.visit_count
  }
}

export function getRoutePlan(db: Database.Database, id: number): RoutePlanSummary {
  const row = db.prepare(`${ROUTE_SELECT} WHERE r.id = ?`).get(id) as RoutePlanRow | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Journey plan not found.')
  return toSummary(row)
}

/** Settings stored with a plan; values that no longer validate fall back to the defaults. */
function readSettings(db: Database.Database, id: number): RouteSettings {
  const row = db.prepare('SELECT settings_json FROM route_plans WHERE id = ?').get(id) as { settings_json: string } | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Journey plan not found.')
  try {
    const parsed = routeSettingsSchema.safeParse(JSON.parse(row.settings_json))
    if (parsed.success) return parsed.data
  } catch {
    // fall through
  }
  return structuredClone(DEFAULT_ROUTE_SETTINGS)
}

// ------------------------------------------------------------------ overview

function activeTerritoryPlan(db: Database.Database): { id: number; name: string; version: number } | null {
  return (db.prepare(`SELECT id, name, version FROM territory_plans WHERE status = 'active'`).get() as { id: number; name: string; version: number } | undefined) ?? null
}

export function getRouteOverview(db: Database.Database): RouteOverview {
  const tp = activeTerritoryPlan(db)
  const all = (db.prepare(`${ROUTE_SELECT} ORDER BY t.code, r.version DESC`).all() as RoutePlanRow[]).map(toSummary)
  const outdated = all.filter((r) => r.territoryPlanStatus !== 'active' && r.status !== 'archived')
  if (!tp) return { territoryPlan: null, territories: [], outdated }

  const counts = new Map(
    (
      db
        .prepare(
          `SELECT a.territory_id, SUM(c.status = 'active') AS active, SUM(c.status = 'prospect') AS prospects
           FROM customer_territory_assignments a JOIN customers c ON c.id = a.customer_id
           WHERE a.plan_id = ? AND a.unassigned_at IS NULL AND c.latitude IS NOT NULL GROUP BY a.territory_id`
        )
        .all(tp.id) as { territory_id: number; active: number; prospects: number }[]
    ).map((c) => [c.territory_id, c])
  )
  const territories = db
    .prepare('SELECT id, code, name, owner_name, color FROM territories WHERE plan_id = ? ORDER BY code')
    .all(tp.id) as { id: number; code: string; name: string; owner_name: string | null; color: string | null }[]
  const rows: RouteTerritoryRow[] = territories.map((t, i) => ({
    territoryId: t.id,
    code: t.code,
    name: t.name,
    ownerName: t.owner_name,
    color: t.color ?? TERRITORY_COLORS[i % TERRITORY_COLORS.length],
    activeCustomers: counts.get(t.id)?.active ?? 0,
    prospects: counts.get(t.id)?.prospects ?? 0,
    plans: all.filter((r) => r.territoryId === t.id)
  }))
  return { territoryPlan: tp, territories: rows, outdated }
}

// ------------------------------------------------------------------ customers of a territory

interface CustomerRow {
  id: number
  code: string
  name: string
  classification: Classification | null
  status: CustomerStatus
  type_name: string
  address: string | null
  district: string | null
  lat: number
  lng: number
}

const CUSTOMER_COLUMNS = `c.id, c.customer_code AS code, c.name, c.classification, c.status, ct.name AS type_name, c.address, c.district,
  c.latitude AS lat, c.longitude AS lng`

/** Customers a journey plan of this territory covers now: assigned in the active plan, with coordinates, active (+ prospects). */
function eligibleCustomers(db: Database.Database, territoryId: number, settings: RouteSettings): CustomerRow[] {
  const statuses = settings.includeProspects ? `('active', 'prospect')` : `('active')`
  return db
    .prepare(
      `SELECT ${CUSTOMER_COLUMNS}
       FROM customer_territory_assignments a
       JOIN territory_plans p ON p.id = a.plan_id AND p.status = 'active'
       JOIN customers c ON c.id = a.customer_id
       JOIN customer_types ct ON ct.id = c.customer_type_id
       WHERE a.territory_id = ? AND a.unassigned_at IS NULL AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL AND c.status IN ${statuses}
       ORDER BY c.id`
    )
    .all(territoryId) as CustomerRow[]
}

function customersById(db: Database.Database, ids: number[]): CustomerRow[] {
  if (ids.length === 0) return []
  return db
    .prepare(
      `SELECT ${CUSTOMER_COLUMNS} FROM customers c JOIN customer_types ct ON ct.id = c.customer_type_id
       WHERE c.id IN (SELECT value FROM json_each(?)) ORDER BY c.id`
    )
    .all(JSON.stringify(ids)) as CustomerRow[]
}

function toRouteCustomer(c: CustomerRow, settings: RouteSettings): RouteCustomer {
  const key = classKey(c.classification)
  return {
    id: c.id,
    code: c.code,
    name: c.name,
    classification: c.classification,
    status: c.status,
    typeName: c.type_name,
    address: c.address,
    district: c.district,
    lat: c.lat,
    lng: c.lng,
    frequency: settings.frequency[key],
    visitMinutes: settings.visitMinutes[key],
    clusterCode: null
  }
}

/** Outlet cluster of each customer in the territory (Outlet Clusters module). */
function clusterMembership(db: Database.Database, territoryId: number): Map<number, { id: number; code: string }> {
  const rows = db
    .prepare(
      `SELECT m.customer_id, k.id, k.code FROM outlet_cluster_members m JOIN outlet_clusters k ON k.id = m.cluster_id
       WHERE m.territory_id = ?`
    )
    .all(territoryId) as { customer_id: number; id: number; code: string }[]
  return new Map(rows.map((r) => [r.customer_id, { id: r.id, code: r.code }]))
}

// ------------------------------------------------------------------ visits

interface VisitRow {
  customer_id: number
  week: number
  weekday: number
  sequence: number
  manual: number
}

function readVisits(db: Database.Database, planId: number): RouteVisit[] {
  return (
    db
      .prepare('SELECT customer_id, week, weekday, sequence, manual FROM route_plan_visits WHERE route_plan_id = ? ORDER BY week, weekday, sequence')
      .all(planId) as VisitRow[]
  ).map((v) => ({ customerId: v.customer_id, week: v.week, weekday: v.weekday, sequence: v.sequence, manual: v.manual === 1 }))
}

/** Replaces all visits of a draft with a freshly generated plan. */
function writeGenerated(db: Database.Database, planId: number, territoryId: number, settings: RouteSettings): void {
  const customers = eligibleCustomers(db, territoryId, settings)
  if (customers.length > ROUTE_LIMITS.maxCustomers) {
    throw new UserFacingError('VALIDATION_ERROR', `This territory has ${customers.length} customers; a journey plan can have at most ${ROUTE_LIMITS.maxCustomers}. Split the territory first.`)
  }
  const clusterOf = settings.keepClustersTogether ? clusterMembership(db, territoryId) : new Map<number, { id: number; code: string }>()
  const visits = buildJourney(
    customers.map((c) => {
      const key = classKey(c.classification)
      return { id: c.id, lat: c.lat, lng: c.lng, frequency: settings.frequency[key], minutes: settings.visitMinutes[key], group: clusterOf.get(c.id)?.id ?? null }
    }),
    {
      workingDays: settings.workingDays,
      start: settings.start,
      returnToStart: settings.returnToStart,
      keepGroupsTogether: settings.keepClustersTogether,
      dayLimits: { maxVisits: settings.maxVisitsPerDay, maxMinutes: settings.dayMinutes }
    }
  )
  db.prepare('DELETE FROM route_plan_visits WHERE route_plan_id = ?').run(planId)
  const insert = db.prepare('INSERT INTO route_plan_visits (route_plan_id, customer_id, week, weekday, sequence, manual) VALUES (?, ?, ?, ?, ?, 0)')
  for (const v of visits) insert.run(planId, v.customerId, v.week, v.weekday, v.sequence)
  db.prepare('UPDATE route_plans SET generated_at = ? WHERE id = ?').run(now(), planId)
}

/** Re-orders the visits of one day (after a move). */
function resequenceDay(db: Database.Database, planId: number, week: number, weekday: number, settings: RouteSettings): void {
  const rows = db
    .prepare(
      `SELECT v.id, c.latitude AS lat, c.longitude AS lng FROM route_plan_visits v JOIN customers c ON c.id = v.customer_id
       WHERE v.route_plan_id = ? AND v.week = ? AND v.weekday = ? ORDER BY v.sequence, v.id`
    )
    .all(planId, week, weekday) as { id: number; lat: number | null; lng: number | null }[]
  const located = rows.filter((r) => r.lat !== null && r.lng !== null) as { id: number; lat: number; lng: number }[]
  const order = sequenceStops(located, settings.start, settings.returnToStart).map((i) => located[i].id)
  const rest = rows.filter((r) => r.lat === null || r.lng === null).map((r) => r.id)
  const update = db.prepare('UPDATE route_plan_visits SET sequence = ? WHERE id = ?')
  ;[...order, ...rest].forEach((id, i) => update.run(i + 1, id))
}

export interface DayStops {
  week: number
  weekday: number
  stops: { visitId: number; customerId: number; lat: number; lng: number }[]
}

/** The located stops of every day, in visit order (for ordering by road distance). */
export function readDayStops(db: Database.Database, planId: number): { start: RouteSettings['start']; returnToStart: boolean; days: DayStops[] } {
  const settings = readSettings(db, planId)
  const rows = db
    .prepare(
      `SELECT v.id AS visitId, v.customer_id AS customerId, v.week, v.weekday, c.latitude AS lat, c.longitude AS lng
       FROM route_plan_visits v JOIN customers c ON c.id = v.customer_id
       WHERE v.route_plan_id = ? AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL ORDER BY v.week, v.weekday, v.sequence, v.id`
    )
    .all(planId) as (DayStops['stops'][number] & { week: number; weekday: number })[]
  const days: DayStops[] = []
  for (const { week, weekday, ...stop } of rows) {
    const last = days[days.length - 1]
    if (last && last.week === week && last.weekday === weekday) last.stops.push(stop)
    else days.push({ week, weekday, stops: [stop] })
  }
  return { start: settings.start, returnToStart: settings.returnToStart, days }
}

/**
 * Saves a new visit order for one day of a draft. Does nothing if the plan changed since the
 * stops were read (asking the road engine takes a moment).
 */
export function writeDayOrder(db: Database.Database, planId: number, day: DayStops, order: number[]): void {
  db.transaction(() => {
    if (getRoutePlan(db, planId).status !== 'draft') return
    const now = db
      .prepare('SELECT id, customer_id FROM route_plan_visits WHERE route_plan_id = ? AND week = ? AND weekday = ? ORDER BY sequence, id')
      .all(planId, day.week, day.weekday) as { id: number; customer_id: number }[]
    const customerOf = new Map(now.map((r) => [r.id, r.customer_id]))
    if (!day.stops.every((s) => customerOf.get(s.visitId) === s.customerId)) return
    const ordered = order.map((i) => day.stops[i].visitId)
    const done = new Set(ordered)
    const update = db.prepare('UPDATE route_plan_visits SET sequence = ? WHERE id = ?')
    ;[...ordered, ...now.map((r) => r.id).filter((id) => !done.has(id))].forEach((id, i) => update.run(i + 1, id))
  })()
}

// ------------------------------------------------------------------ detail

export function getRoutePlanDetail(db: Database.Database, id: number): RoutePlanDetail {
  const plan = getRoutePlan(db, id)
  const settings = readSettings(db, id)
  const territory = getTerritory(db, plan.territoryId)
  const visits = readVisits(db, id)
  const territoryLive = plan.territoryPlanStatus === 'active'
  const eligible = territoryLive ? eligibleCustomers(db, plan.territoryId, settings) : []

  const visitedIds = [...new Set(visits.map((v) => v.customerId))]
  const eligibleIds = new Set(eligible.map((c) => c.id))
  const extraIds = visitedIds.filter((cid) => !eligibleIds.has(cid))
  const rows = [...eligible, ...customersById(db, extraIds)].sort((a, b) => a.id - b.id)
  const clusterOf = clusterMembership(db, plan.territoryId)
  const customers = rows.map((c) => ({ ...toRouteCustomer(c, settings), clusterCode: clusterOf.get(c.id)?.code ?? null }))
  const byId = new Map(customers.map((c) => [c.id, c]))

  // Day statistics for every working day of the cycle (and any day that has visits).
  const dayKeys = new Set<string>()
  for (let w = 1; w <= ROUTE_CYCLE_WEEKS; w++) for (const d of settings.workingDays) dayKeys.add(`${w}:${d}`)
  for (const v of visits) dayKeys.add(`${v.week}:${v.weekday}`)
  const grouped = new Map<string, RouteVisit[]>()
  for (const v of visits) {
    const key = `${v.week}:${v.weekday}`
    const list = grouped.get(key)
    if (list) list.push(v)
    else grouped.set(key, [v])
  }
  const days: RouteDayStats[] = [...dayKeys].map((key) => {
    const [week, weekday] = key.split(':').map(Number)
    const list = (grouped.get(key) ?? []).sort((a, b) => a.sequence - b.sequence)
    const stops = list.map((v) => byId.get(v.customerId)).filter((c): c is RouteCustomer => Boolean(c))
    const minutes = stops.reduce((s, c) => s + c.visitMinutes, 0)
    return {
      week,
      weekday,
      visits: list.length,
      minutes,
      straightKm: Math.round(routeKm(stops, settings.start, settings.returnToStart) * 10) / 10,
      roadKm: null,
      legsWithoutRoad: 0,
      overVisits: list.length > settings.maxVisitsPerDay,
      overMinutes: minutes > settings.dayMinutes
    }
  })
  days.sort((a, b) => a.week - b.week || settings.workingDays.indexOf(a.weekday) - settings.workingDays.indexOf(b.weekday))

  const working = days.filter((d) => settings.workingDays.includes(d.weekday))
  const dayVisits = working.map((d) => d.visits)
  const requiredVisits = eligible.reduce((s, c) => s + settings.frequency[classKey(c.classification)], 0)
  const summary: RouteSummaryStats = {
    eligibleCustomers: eligible.length,
    plannedCustomers: visitedIds.length,
    notVisited: eligible.filter((c) => settings.frequency[classKey(c.classification)] === 0).length,
    visitsPerCycle: visits.length,
    workingDays: working.length,
    avgVisitsPerDay: working.length ? Math.round((visits.length / working.length) * 10) / 10 : 0,
    minDayVisits: dayVisits.length ? Math.min(...dayVisits) : 0,
    maxDayVisits: dayVisits.length ? Math.max(...dayVisits) : 0,
    requiredVisits: territoryLive ? requiredVisits : visits.length,
    capacityVisits: settings.maxVisitsPerDay * settings.workingDays.length * ROUTE_CYCLE_WEEKS,
    totalStraightKm: Math.round(days.reduce((s, d) => s + d.straightKm, 0) * 10) / 10,
    totalRoadKm: null,
    daysOverLimit: days.filter((d) => d.overVisits || d.overMinutes).length
  }

  const visitedSet = new Set(visitedIds)
  const changes = territoryLive
    ? {
        missing: eligible.filter((c) => settings.frequency[classKey(c.classification)] > 0 && !visitedSet.has(c.id)).map((c) => c.id),
        extra: extraIds
      }
    : null

  // Clusters whose outlets are visited on more than one weekday (split because too big, or moved by hand).
  // Outlets visited 2–3 times a week have extra days by design, so they are left out.
  const clusterDays = new Map<string, Set<number>>()
  for (const v of visits) {
    const c = byId.get(v.customerId)
    if (!c?.clusterCode || c.frequency > ROUTE_CYCLE_WEEKS) continue
    const set = clusterDays.get(c.clusterCode)
    if (set) set.add(v.weekday)
    else clusterDays.set(c.clusterCode, new Set([v.weekday]))
  }
  const clustersOnSeveralDays = [...clusterDays.entries()]
    .filter(([, d]) => d.size > 1)
    .map(([code, d]) => ({ code, weekdays: [...d].sort((a, b) => settings.workingDays.indexOf(a) - settings.workingDays.indexOf(b)) }))
    .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }))

  return {
    plan,
    settings,
    territory,
    clustersOnSeveralDays,
    clusterCount: new Set([...clusterOf.values()].map((k) => k.id)).size,
    customers,
    visits,
    days,
    summary,
    changes,
    roads: null // filled in by services/roads when a road map is available
  }
}

// ------------------------------------------------------------------ create / change

function assertTerritoryLive(db: Database.Database, territoryId: number): void {
  const t = getTerritory(db, territoryId)
  const status = (db.prepare('SELECT status FROM territory_plans WHERE id = ?').get(t.planId) as { status: PlanStatus }).status
  if (status !== 'active') {
    throw new UserFacingError('CONFLICT', 'Journey plans are made for territories of the active territory plan. Activate the territory plan first.')
  }
}

function assertDraft(plan: RoutePlanSummary): void {
  if (plan.status !== 'draft') {
    throw new UserFacingError(
      'CONFLICT',
      plan.status === 'archived' ? 'Archived journey plans are read-only.' : 'The active journey plan is fixed. Create a new version to change it.'
    )
  }
}

/** Settings for a new plan: those of the territory's latest plan (or its predecessor's), else the defaults. */
function inheritedSettings(db: Database.Database, territoryId: number): RouteSettings {
  const row = db
    .prepare(
      `SELECT r.id FROM route_plans r JOIN territories t ON t.id = r.territory_id
       WHERE t.id = ? OR t.id = (SELECT copied_from_id FROM territories WHERE id = ?)
       ORDER BY (t.id = ?) DESC, r.version DESC LIMIT 1`
    )
    .get(territoryId, territoryId, territoryId) as { id: number } | undefined
  return row ? readSettings(db, row.id) : structuredClone(DEFAULT_ROUTE_SETTINGS)
}

function nextVersion(db: Database.Database, territoryId: number): number {
  return (db.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS v FROM route_plans WHERE territory_id = ?').get(territoryId) as { v: number }).v
}

/** A new draft journey plan for a territory, generated straight away. */
export function createRoutePlan(
  db: Database.Database,
  input: { territoryId: number; settings?: RouteSettings; notes?: string | null }
): RoutePlanSummary {
  assertTerritoryLive(db, input.territoryId)
  const settings = input.settings ?? inheritedSettings(db, input.territoryId)
  const id = db.transaction(() => {
    const info = db
      .prepare(`INSERT INTO route_plans (territory_id, version, status, settings_json, notes) VALUES (?, ?, 'draft', ?, ?)`)
      .run(input.territoryId, nextVersion(db, input.territoryId), JSON.stringify(settings), input.notes ?? null)
    const planId = Number(info.lastInsertRowid)
    writeGenerated(db, planId, input.territoryId, settings)
    return planId
  })()
  return getRoutePlan(db, id)
}

/** Changes settings and/or notes of a draft. New settings regenerate the visits (manual moves are replaced). */
export function updateRoutePlan(
  db: Database.Database,
  input: { id: number; settings?: RouteSettings; notes?: string | null }
): RoutePlanSummary {
  const plan = getRoutePlan(db, input.id)
  if (plan.status === 'archived') throw new UserFacingError('CONFLICT', 'Archived journey plans are read-only.')
  if (input.settings) {
    assertDraft(plan)
    assertTerritoryLive(db, plan.territoryId)
  }
  db.transaction(() => {
    if (input.notes !== undefined) db.prepare('UPDATE route_plans SET notes = ? WHERE id = ?').run(input.notes, plan.id)
    if (input.settings) {
      db.prepare('UPDATE route_plans SET settings_json = ? WHERE id = ?').run(JSON.stringify(input.settings), plan.id)
      writeGenerated(db, plan.id, plan.territoryId, input.settings)
    }
  })()
  return getRoutePlan(db, plan.id)
}

/** Regenerates a draft from the territory's current customers (manual moves are replaced). */
export function generateRoutePlan(db: Database.Database, id: number): RoutePlanSummary {
  const plan = getRoutePlan(db, id)
  assertDraft(plan)
  assertTerritoryLive(db, plan.territoryId)
  const settings = readSettings(db, id)
  db.transaction(() => writeGenerated(db, id, plan.territoryId, settings))()
  return getRoutePlan(db, id)
}

/** Moves a customer's visits from one weekday to another (all weeks), in a draft. Both days are re-ordered. */
export function moveCustomerDay(
  db: Database.Database,
  input: { id: number; customerId: number; fromWeekday: number; toWeekday: number }
): RoutePlanSummary {
  const plan = getRoutePlan(db, input.id)
  assertDraft(plan)
  const settings = readSettings(db, input.id)
  if (!settings.workingDays.includes(input.toWeekday)) throw new UserFacingError('VALIDATION_ERROR', 'Choose one of the plan’s working days.')
  if (input.fromWeekday === input.toWeekday) return plan
  const rows = db
    .prepare('SELECT id, week FROM route_plan_visits WHERE route_plan_id = ? AND customer_id = ? AND weekday = ?')
    .all(input.id, input.customerId, input.fromWeekday) as { id: number; week: number }[]
  if (rows.length === 0) throw new UserFacingError('NOT_FOUND', 'This customer has no visit on that day.')
  const clash = db
    .prepare('SELECT 1 FROM route_plan_visits WHERE route_plan_id = ? AND customer_id = ? AND weekday = ? LIMIT 1')
    .get(input.id, input.customerId, input.toWeekday)
  if (clash) throw new UserFacingError('CONFLICT', 'This customer is already visited on that day.')

  db.transaction(() => {
    const move = db.prepare('UPDATE route_plan_visits SET weekday = ?, sequence = ?, manual = 1 WHERE id = ?')
    for (const r of rows) {
      const last = (db.prepare('SELECT COALESCE(MAX(sequence), 0) AS s FROM route_plan_visits WHERE route_plan_id = ? AND week = ? AND weekday = ?')
        .get(input.id, r.week, input.toWeekday) as { s: number }).s
      move.run(input.toWeekday, last + 1, r.id)
    }
    for (const week of new Set(rows.map((r) => r.week))) {
      resequenceDay(db, input.id, week, input.fromWeekday, settings)
      resequenceDay(db, input.id, week, input.toWeekday, settings)
    }
  })()
  return getRoutePlan(db, input.id)
}

/**
 * A new draft version. For a plan of a territory that is still in the active territory plan,
 * the visits are copied (manual moves kept). For an outdated plan, the draft is made for the
 * territory that replaced it (same lineage) and generated fresh with the same settings.
 */
export function createRouteVersion(db: Database.Database, fromId: number): RoutePlanSummary {
  const source = getRoutePlan(db, fromId)
  const settings = readSettings(db, fromId)
  let territoryId = source.territoryId
  const live = source.territoryPlanStatus === 'active'
  if (!live) {
    const successor = db
      .prepare(
        `SELECT t.id FROM territories t JOIN territory_plans p ON p.id = t.plan_id AND p.status = 'active'
         WHERE t.copied_from_id = ? ORDER BY t.id LIMIT 1`
      )
      .get(source.territoryId) as { id: number } | undefined
    if (!successor) {
      throw new UserFacingError('CONFLICT', `Territory ${source.territoryCode} is not in the active territory plan. Create a new journey plan for one of its territories instead.`)
    }
    territoryId = successor.id
  }
  const id = db.transaction(() => {
    const info = db
      .prepare(`INSERT INTO route_plans (territory_id, version, status, based_on_id, settings_json, notes) VALUES (?, ?, 'draft', ?, ?, ?)`)
      .run(territoryId, nextVersion(db, territoryId), source.id, JSON.stringify(settings), source.notes)
    const planId = Number(info.lastInsertRowid)
    if (live) {
      db.prepare(
        `INSERT INTO route_plan_visits (route_plan_id, customer_id, week, weekday, sequence, manual)
         SELECT ?, customer_id, week, weekday, sequence, manual FROM route_plan_visits WHERE route_plan_id = ?`
      ).run(planId, source.id)
      db.prepare('UPDATE route_plans SET generated_at = (SELECT generated_at FROM route_plans WHERE id = ?) WHERE id = ?').run(source.id, planId)
    } else {
      writeGenerated(db, planId, territoryId, settings)
    }
    return planId
  })()
  return getRoutePlan(db, id)
}

/** Checks that a draft can be activated (call before taking the backup). */
export function assertRouteActivatable(db: Database.Database, id: number): void {
  const plan = getRoutePlan(db, id)
  if (plan.status !== 'draft') throw new UserFacingError('CONFLICT', 'Only a draft journey plan can be activated.')
  assertTerritoryLive(db, plan.territoryId)
  if (plan.visitCount === 0) throw new UserFacingError('VALIDATION_ERROR', 'This journey plan has no visits. Check the territory’s customers and the visit frequencies.')
}

/**
 * Makes a draft the salesman's active journey plan, in one transaction. The previous active plan
 * of the territory (and of the territory it was copied from, if the territory plan was replaced)
 * is archived, never deleted.
 */
export function activateRoutePlan(db: Database.Database, id: number): { plan: RoutePlanSummary; archivedIds: number[] } {
  assertRouteActivatable(db, id)
  const plan = getRoutePlan(db, id)
  return db.transaction(() => {
    const at = now()
    const previous = db
      .prepare(
        `SELECT id FROM route_plans WHERE status = 'active'
         AND (territory_id = ? OR territory_id = (SELECT copied_from_id FROM territories WHERE id = ?))`
      )
      .all(plan.territoryId, plan.territoryId) as { id: number }[]
    const archive = db.prepare(`UPDATE route_plans SET status = 'archived', archived_at = ? WHERE id = ?`)
    for (const p of previous) archive.run(at, p.id)
    db.prepare(`UPDATE route_plans SET status = 'active', activated_at = ? WHERE id = ?`).run(at, id)
    return { plan: getRoutePlan(db, id), archivedIds: previous.map((p) => p.id) }
  })()
}

/** Deletes a draft journey plan and its visits. The caller takes a backup first. */
export function deleteDraftRoutePlan(db: Database.Database, id: number): void {
  const plan = getRoutePlan(db, id)
  if (plan.status !== 'draft') throw new UserFacingError('CONFLICT', 'Only draft journey plans can be deleted. Active and archived plans are kept as history.')
  db.prepare('DELETE FROM route_plans WHERE id = ?').run(id)
}
