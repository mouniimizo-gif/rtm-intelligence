/**
 * Automatic Territory Allocation: generated plans are always saved as a NEW DRAFT.
 *
 * An allocator proposes territories; it never changes the active plan. Its suggestion is
 * saved as a NEW DRAFT plan (source = 'auto') that people review, edit with the normal
 * territory tools and activate like any other draft. That keeps one review path and the
 * same history rules for hand-drawn and generated plans.
 */
import type Database from 'better-sqlite3'
import { TERRITORY_COLORS } from '@shared/constants'
import type { AllocationInfo, AllocatedTerritorySummary, AutoAllocationResult, TerritoryGeometry, TerritoryPlanSummary } from '@shared/types'
import type { AutoAllocationSettings } from '@shared/allocationSchema'
import { classKey, DEFAULT_ROUTE_SETTINGS, routeSettingsSchema } from '@shared/routeSchema'
import { createPlan, createTerritory, getPlan, listTerritories } from '../../db/repositories/territories'
import { UserFacingError } from '../../errors'
import { Delaunay } from 'd3-delaunay'
import { AllocationInputError, autoAllocate, type AllocationPoint } from './autoAllocate'
import { haversineKm } from '../routes/engine'

export interface AllocationCustomer {
  id: number
  lat: number
  lng: number
  classification: 'A' | 'B' | 'C' | null
  potentialScore: number | null
}

export interface AllocationRequest {
  customers: AllocationCustomer[]
  territoryCount: number
  /** What to balance: number of outlets, total potential, or estimated visit workload. */
  balanceBy: 'outlets' | 'potential' | 'workload'
}

export interface SuggestedTerritory {
  code: string
  name: string
  geometry: TerritoryGeometry
  ownerName?: string | null
  notes?: string | null
}

export interface AllocationSuggestion {
  planName: string
  notes: string
  territories: SuggestedTerritory[]
}

/** For other allocation strategies (the built-in one is `generateAutoPlan`). */
export interface TerritoryAllocator {
  readonly id: string
  readonly label: string
  suggest(request: AllocationRequest): Promise<AllocationSuggestion>
}

/** Stores a suggestion as a new draft plan marked source = 'auto'. */
export function saveSuggestionAsDraft(db: Database.Database, suggestion: AllocationSuggestion): TerritoryPlanSummary {
  return db.transaction(() => {
    const plan = createPlan(db, { name: suggestion.planName, notes: suggestion.notes })
    db.prepare(`UPDATE territory_plans SET source = 'auto' WHERE id = ?`).run(plan.id)
    suggestion.territories.forEach((t, i) =>
      createTerritory(db, {
        planId: plan.id,
        code: t.code,
        name: t.name,
        ownerName: t.ownerName ?? null,
        color: TERRITORY_COLORS[i % TERRITORY_COLORS.length],
        notes: t.notes ?? null,
        geometry: t.geometry
      })
    )
    return getPlan(db, plan.id)
  })()
}

// ------------------------------------------------------------------ built-in allocator

interface ScopeCustomer {
  id: number
  lat: number
  lng: number
  status: string
  classification: string | null
  potential: number | null
}

function scopeCustomers(db: Database.Database): ScopeCustomer[] {
  // Same scope as territory assignment: with coordinates and not closed.
  return db
    .prepare(
      `SELECT id, latitude AS lat, longitude AS lng, status, classification, potential_score AS potential
       FROM customers WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND status <> 'closed' ORDER BY id`
    )
    .all() as ScopeCustomer[]
}

function activePlanRow(db: Database.Database) {
  return db.prepare(`SELECT id, name, version FROM territory_plans WHERE status = 'active'`).get() as
    | { id: number; name: string; version: number }
    | undefined
}

/** Visit settings of the most recent journey plan, else the defaults. */
function suggestedVisitSettings(db: Database.Database) {
  const row = db.prepare('SELECT settings_json FROM route_plans ORDER BY id DESC LIMIT 1').get() as { settings_json: string } | undefined
  if (row) {
    try {
      const parsed = routeSettingsSchema.safeParse(JSON.parse(row.settings_json))
      if (parsed.success) return { frequency: parsed.data.frequency, visitMinutes: parsed.data.visitMinutes }
    } catch {
      // fall through to defaults
    }
  }
  return { frequency: { ...DEFAULT_ROUTE_SETTINGS.frequency }, visitMinutes: { ...DEFAULT_ROUTE_SETTINGS.visitMinutes } }
}

export function getAllocationInfo(db: Database.Database): AllocationInfo {
  const customers = scopeCustomers(db)
  const locations = new Set(customers.map((c) => `${c.lat},${c.lng}`)).size
  const withoutCoordinates = (
    db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE (latitude IS NULL OR longitude IS NULL) AND status <> 'closed'`).get() as { n: number }
  ).n
  const active = activePlanRow(db)
  let activePlan: AllocationInfo['activePlan'] = null
  if (active) {
    const territories = listTerritories(db, active.id)
    const pins = (
      db
        .prepare(`SELECT COUNT(*) AS n FROM customer_territory_assignments WHERE plan_id = ? AND method = 'manual' AND unassigned_at IS NULL`)
        .get(active.id) as { n: number }
    ).n
    activePlan = { ...active, territoryCount: territories.length, pins, owners: territories.filter((t) => t.ownerName).length }
  }
  const visit = suggestedVisitSettings(db)
  return {
    outlets: customers.length,
    active: customers.filter((c) => c.status === 'active').length,
    prospects: customers.filter((c) => c.status === 'prospect').length,
    inactive: customers.filter((c) => c.status === 'inactive').length,
    locations,
    withoutCoordinates,
    withPotential: customers.filter((c) => c.potential !== null).length,
    activePlan,
    suggestedFrequency: visit.frequency,
    suggestedVisitMinutes: visit.visitMinutes
  }
}

/**
 * Straight-line km to the nearest OTHER outlet location, shared by the outlets at the same spot
 * (one stop serves them all). Visits × this figure, added up over a territory, estimates the km
 * driven between outlets per cycle (a short route is roughly the sum of nearest-neighbour hops).
 */
export function travelShareKm(customers: { id: number; lat: number; lng: number }[]): Map<number, number> {
  const sites = new Map<string, { lat: number; lng: number; ids: number[] }>()
  for (const c of customers) {
    const key = `${c.lat},${c.lng}`
    const site = sites.get(key)
    if (site) site.ids.push(c.id)
    else sites.set(key, { lat: c.lat, lng: c.lng, ids: [c.id] })
  }
  const list = [...sites.values()]
  const out = new Map<number, number>()
  if (list.length < 2) {
    for (const c of customers) out.set(c.id, 0)
    return out
  }
  const kx = Math.cos((list[0].lat * Math.PI) / 180)
  const delaunay = Delaunay.from(list, (s) => s.lng * kx, (s) => s.lat)
  list.forEach((site, i) => {
    // The nearest neighbour is always a Delaunay neighbour.
    let best = Infinity
    for (const j of delaunay.neighbors(i)) best = Math.min(best, haversineKm(site, list[j]))
    if (!Number.isFinite(best)) {
      for (let j = 0; j < list.length; j++) if (j !== i) best = Math.min(best, haversineKm(site, list[j]))
    }
    for (const id of site.ids) out.set(id, best / site.ids.length)
  })
  return out
}

/** The figure balanced for one outlet. Inactive outlets (and prospects unless counted) weigh 0. */
export function allocationLoad(
  c: Pick<ScopeCustomer, 'status' | 'classification' | 'potential'>,
  s: AutoAllocationSettings,
  travelKm = 0
): number {
  const counted = c.status === 'active' || (c.status === 'prospect' && s.includeProspects)
  if (!counted) return 0
  if (s.balanceBy === 'outlets') return 1
  if (s.balanceBy === 'potential') return Math.max(0, c.potential ?? 0)
  const k = classKey(c.classification)
  if (s.balanceBy === 'distance') return s.frequency[k] * travelKm
  return s.frequency[k] * s.visitMinutes[k]
}

const pad = (n: number, width: number) => String(n).padStart(width, '0')

/**
 * Splits the outlets into balanced, compact territories and saves them as a NEW draft plan
 * (source = 'auto'). Nothing else changes: the active plan and other drafts stay as they are.
 * With `keepFromActivePlan`, each new territory takes the salesman of the active-plan territory
 * it shares most outlets with, and that territory's manual (key-account) pins move with it.
 */
export function generateAutoPlan(db: Database.Database, s: AutoAllocationSettings): AutoAllocationResult {
  const started = Date.now()
  if (db.prepare('SELECT 1 FROM territory_plans WHERE name = ? COLLATE NOCASE').get(s.planName)) {
    throw new UserFacingError('CONFLICT', `A plan named "${s.planName}" already exists. Choose another name for the new draft.`)
  }
  const customers = scopeCustomers(db)
  if (customers.length === 0) {
    throw new UserFacingError('VALIDATION_ERROR', 'No outlets with coordinates to allocate. Import customers with latitude/longitude first.')
  }
  const share = travelShareKm(customers)
  const loadOf = new Map<number, number>()
  const kmOf = new Map<number, number>()
  const points: AllocationPoint[] = customers.map((c) => {
    const load = allocationLoad(c, s, share.get(c.id) ?? 0)
    loadOf.set(c.id, load)
    kmOf.set(c.id, allocationLoad(c, { ...s, balanceBy: 'distance' }, share.get(c.id) ?? 0))
    return { id: c.id, lat: c.lat, lng: c.lng, load }
  })

  let result
  try {
    result = autoAllocate(points, { territoryCount: s.territoryCount, tolerance: s.tolerancePct / 100 })
  } catch (err) {
    if (err instanceof AllocationInputError) throw new UserFacingError('VALIDATION_ERROR', err.message)
    throw err
  }
  const clusterOf = new Map<number, number>()
  result.clusters.forEach((c, i) => c.customerIds.forEach((id) => clusterOf.set(id, i)))

  // Successors: match each new territory to the active-plan territory it shares most outlets with.
  const active = s.keepFromActivePlan ? activePlanRow(db) : undefined
  const successor = new Map<number, number>() // old territory id -> cluster index
  const predecessor = new Map<number, { code: string; name: string; ownerName: string | null }>() // cluster index -> old territory
  let pins: { customer_id: number; territory_id: number; reason: string | null }[] = []
  if (active) {
    const oldTerritories = new Map(listTerritories(db, active.id).map((t) => [t.id, t]))
    const rows = db
      .prepare('SELECT customer_id, territory_id FROM customer_territory_assignments WHERE plan_id = ? AND unassigned_at IS NULL')
      .all(active.id) as { customer_id: number; territory_id: number }[]
    const shared = new Map<string, { oldId: number; cluster: number; n: number }>()
    for (const r of rows) {
      const cluster = clusterOf.get(r.customer_id)
      if (cluster === undefined) continue
      const key = `${r.territory_id}:${cluster}`
      const e = shared.get(key)
      if (e) e.n++
      else shared.set(key, { oldId: r.territory_id, cluster, n: 1 })
    }
    for (const e of [...shared.values()].sort((a, b) => b.n - a.n || a.oldId - b.oldId || a.cluster - b.cluster)) {
      if (successor.has(e.oldId) || predecessor.has(e.cluster)) continue
      const old = oldTerritories.get(e.oldId)
      if (!old) continue
      successor.set(e.oldId, e.cluster)
      predecessor.set(e.cluster, { code: old.code, name: old.name, ownerName: old.ownerName })
    }
    pins = db
      .prepare(`SELECT customer_id, territory_id, reason FROM customer_territory_assignments WHERE plan_id = ? AND method = 'manual' AND unassigned_at IS NULL ORDER BY customer_id`)
      .all(active.id) as typeof pins
  }

  const width = Math.max(2, String(result.clusters.length).length)
  const balanceText = { workload: 'visit workload', distance: 'estimated straight-line travel km', outlets: 'outlet count', potential: 'potential' }[s.balanceBy]
  const notes =
    `Auto Allocation: ${result.clusters.length} territories from ${customers.length.toLocaleString('en-US')} outlets, ` +
    `balanced by ${balanceText} (±${s.tolerancePct} %)` +
    (active ? `; salesmen and pins taken over from ${active.name} v${active.version}` : '') +
    '. Straight-line geography only (no road distances). Review and adjust before activating.'

  const tx = db.transaction(() => {
    const plan = saveSuggestionAsDraft(db, {
      planName: s.planName,
      notes,
      territories: result.clusters.map((c, i) => {
        const prev = predecessor.get(i)
        return {
          code: `T${pad(i + 1, width)}`,
          name: `Territory ${pad(i + 1, width)}`,
          ownerName: prev?.ownerName ?? null,
          notes: prev ? `Most outlets come from ${prev.code} – ${prev.name} (${active!.name} v${active!.version}).` : null,
          geometry: c.geometry
        }
      })
    })
    const created = listTerritories(db, plan.id) // ordered by code = cluster order
    const scope = new Set(customers.map((c) => c.id))
    const addPin = db.prepare(
      `INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method, reason, assigned_at) VALUES (?, ?, ?, 'manual', ?, ?)`
    )
    const at = new Date().toISOString()
    const finalCluster = new Map(clusterOf)
    let pinsKept = 0
    let pinsDropped = 0
    for (const p of pins) {
      const cluster = successor.get(p.territory_id)
      if (cluster === undefined || !scope.has(p.customer_id)) {
        pinsDropped++
        continue
      }
      addPin.run(p.customer_id, plan.id, created[cluster].id, p.reason ?? `Pinned in ${active!.name} v${active!.version}`, at)
      finalCluster.set(p.customer_id, cluster)
      pinsKept++
    }
    return { plan: getPlan(db, plan.id), created, finalCluster, pinsKept, pinsDropped }
  })
  const { plan, created, finalCluster, pinsKept, pinsDropped } = tx()

  // Figures after pins (a pinned outlet counts in the territory it is pinned to).
  const outlets = new Array<number>(created.length).fill(0)
  const loads = new Array<number>(created.length).fill(0)
  const travel = new Array<number>(created.length).fill(0)
  for (const [id, cluster] of finalCluster) {
    outlets[cluster]++
    loads[cluster] += loadOf.get(id) ?? 0
    travel[cluster] += kmOf.get(id) ?? 0
  }
  const target = result.targetLoad
  const territories: AllocatedTerritorySummary[] = created.map((t, i) => {
    const prev = predecessor.get(i)
    return {
      territoryId: t.id,
      code: t.code,
      name: t.name,
      ownerName: t.ownerName,
      outlets: outlets[i],
      load: loads[i],
      deviationPct: target > 0 ? ((loads[i] - target) / target) * 100 : 0,
      travelKm: travel[i],
      meanKm: result.clusters[i].meanKm,
      maxKm: result.clusters[i].maxKm,
      takenOverFrom: prev ? `${prev.code} – ${prev.name}` : null
    }
  })
  return {
    plan,
    balanceBy: s.balanceBy,
    totalLoad: result.totalLoad,
    targetLoad: target,
    maxDeviationPct: territories.reduce((m, t) => Math.max(m, Math.abs(t.deviationPct)), 0),
    territories,
    outlets: customers.length,
    pinsKept,
    pinsDropped,
    durationMs: Date.now() - started
  }
}
