/**
 * Territory plans, territories and customer assignments.
 *
 * Rules (also enforced by database triggers, migration v4):
 *  - Only DRAFT plans can change shape: add, reshape, re-code or delete territories.
 *  - The ACTIVE plan keeps its shapes; names, owners, colours and notes can still be edited,
 *    and assignments are kept up to date ("Update assignments", manual pins).
 *  - ARCHIVED plans are read-only.
 *  - Assignment rows are never overwritten or deleted (except in drafts): a change closes the
 *    old row (unassigned_at + end_reason) and adds a new one, so the history is preserved.
 */
import type Database from 'better-sqlite3'
import { TERRITORY_COLORS, TERRITORY_LIMITS, type PlanStatus } from '@shared/constants'
import type {
  AssignmentHistoryEntry,
  AssignmentState,
  AssignmentUpdateResult,
  PlanAnalysis,
  PlanSource,
  Territory,
  TerritoryGeometry,
  TerritoryPlanDetail,
  TerritoryPlanSummary,
  TerritoryStats
} from '@shared/types'
import type { TerritoryAttributes } from '@shared/territorySchema'
import { UserFacingError } from '../../errors'
import { findOverlaps, placePoints, type Placement } from '../../services/territories/assign'

// ------------------------------------------------------------------ rows / mapping

interface PlanRow {
  id: number
  name: string
  version: number
  status: PlanStatus
  source: PlanSource
  based_on_plan_id: number | null
  notes: string | null
  created_at: string
  activated_at: string | null
  archived_at: string | null
  territory_count: number
}

const PLAN_SELECT = `SELECT p.id, p.name, p.version, p.status, p.source, p.based_on_plan_id, p.notes, p.created_at,
  p.activated_at, p.archived_at, (SELECT COUNT(*) FROM territories t WHERE t.plan_id = p.id) AS territory_count
  FROM territory_plans p`

function toPlan(r: PlanRow): TerritoryPlanSummary {
  return {
    id: r.id,
    name: r.name,
    version: r.version,
    status: r.status,
    source: r.source,
    basedOnPlanId: r.based_on_plan_id,
    notes: r.notes,
    createdAt: r.created_at,
    activatedAt: r.activated_at,
    archivedAt: r.archived_at,
    territoryCount: r.territory_count
  }
}

interface TerritoryRow {
  id: number
  plan_id: number
  code: string
  name: string
  owner_name: string | null
  color: string | null
  notes: string | null
  boundary_geojson: string | null
  copied_from_id: number | null
  created_at: string
  updated_at: string
}

const TERRITORY_COLUMNS = 'id, plan_id, code, name, owner_name, color, notes, boundary_geojson, copied_from_id, created_at, updated_at'

function toTerritory(r: TerritoryRow, index = 0): Territory {
  return {
    id: r.id,
    planId: r.plan_id,
    code: r.code,
    name: r.name,
    ownerName: r.owner_name,
    color: r.color ?? TERRITORY_COLORS[index % TERRITORY_COLORS.length],
    notes: r.notes,
    geometry: r.boundary_geojson ? (JSON.parse(r.boundary_geojson) as TerritoryGeometry) : null,
    copiedFromId: r.copied_from_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

const now = (): string => new Date().toISOString()

// ------------------------------------------------------------------ plans

export function listPlans(db: Database.Database): TerritoryPlanSummary[] {
  const rows = db
    .prepare(`${PLAN_SELECT} ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, p.name COLLATE NOCASE, p.version DESC`)
    .all() as PlanRow[]
  return rows.map(toPlan)
}

export function getPlan(db: Database.Database, id: number): TerritoryPlanSummary {
  const row = db.prepare(`${PLAN_SELECT} WHERE p.id = ?`).get(id) as PlanRow | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Territory plan not found.')
  return toPlan(row)
}

export function listTerritories(db: Database.Database, planId: number): Territory[] {
  const rows = db.prepare(`SELECT ${TERRITORY_COLUMNS} FROM territories WHERE plan_id = ? ORDER BY code`).all(planId) as TerritoryRow[]
  return rows.map(toTerritory)
}

export function getPlanDetail(db: Database.Database, id: number): TerritoryPlanDetail {
  return { plan: getPlan(db, id), territories: listTerritories(db, id) }
}

export function createPlan(db: Database.Database, input: { name: string; notes: string | null }): TerritoryPlanSummary {
  if (db.prepare('SELECT 1 FROM territory_plans WHERE name = ? COLLATE NOCASE').get(input.name)) {
    throw new UserFacingError('CONFLICT', `A plan named "${input.name}" already exists. Create a new version of it instead, or choose another name.`)
  }
  const info = db.prepare(`INSERT INTO territory_plans (name, version, status, source, notes) VALUES (?, 1, 'draft', 'manual', ?)`).run(input.name, input.notes)
  return getPlan(db, Number(info.lastInsertRowid))
}

/** A new draft version of a plan: a copy of its territories and of its manual pins. */
export function createPlanVersion(db: Database.Database, fromPlanId: number): TerritoryPlanSummary {
  const source = getPlan(db, fromPlanId)
  const tx = db.transaction(() => {
    const next = (db.prepare('SELECT MAX(version) AS v FROM territory_plans WHERE name = ? COLLATE NOCASE').get(source.name) as { v: number }).v + 1
    const info = db
      .prepare(`INSERT INTO territory_plans (name, version, status, source, based_on_plan_id, notes) VALUES (?, ?, 'draft', ?, ?, ?)`)
      .run(source.name, next, source.source, source.id, source.notes)
    const planId = Number(info.lastInsertRowid)

    const idMap = new Map<number, number>()
    const insert = db.prepare(
      `INSERT INTO territories (plan_id, code, name, owner_name, color, notes, boundary_geojson, copied_from_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const rows = db.prepare(`SELECT ${TERRITORY_COLUMNS} FROM territories WHERE plan_id = ? ORDER BY code`).all(source.id) as TerritoryRow[]
    rows.forEach((t, i) => {
      const color = t.color ?? TERRITORY_COLORS[i % TERRITORY_COLORS.length]
      const r = insert.run(planId, t.code, t.name, t.owner_name, color, t.notes, t.boundary_geojson, t.id)
      idMap.set(t.id, Number(r.lastInsertRowid))
    })

    // Manual pins carry over (a person decided them); geometry-based assignments are recomputed.
    const pins = db
      .prepare(`SELECT customer_id, territory_id, reason FROM customer_territory_assignments WHERE plan_id = ? AND method = 'manual' AND unassigned_at IS NULL`)
      .all(source.id) as { customer_id: number; territory_id: number; reason: string | null }[]
    const addPin = db.prepare(
      `INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method, reason, assigned_at) VALUES (?, ?, ?, 'manual', ?, ?)`
    )
    const at = now()
    for (const p of pins) {
      const territoryId = idMap.get(p.territory_id)
      if (territoryId) addPin.run(p.customer_id, planId, territoryId, p.reason ?? `Pinned in version ${source.version}`, at)
    }
    return planId
  })
  return getPlan(db, tx())
}

export function updatePlan(db: Database.Database, input: { id: number; name?: string; notes?: string | null }): TerritoryPlanSummary {
  const plan = getPlan(db, input.id)
  if (plan.status === 'archived') throw new UserFacingError('CONFLICT', 'Archived plans cannot be changed.')
  if (input.name !== undefined && input.name !== plan.name) {
    if (plan.status !== 'draft' || plan.version !== 1) {
      throw new UserFacingError('CONFLICT', 'Only a new plan (version 1, draft) can be renamed; later versions keep the plan name.')
    }
    if (db.prepare('SELECT 1 FROM territory_plans WHERE name = ? COLLATE NOCASE AND id <> ?').get(input.name, plan.id)) {
      throw new UserFacingError('CONFLICT', `A plan named "${input.name}" already exists.`)
    }
    db.prepare('UPDATE territory_plans SET name = ? WHERE id = ?').run(input.name, plan.id)
  }
  if (input.notes !== undefined) db.prepare('UPDATE territory_plans SET notes = ? WHERE id = ?').run(input.notes, plan.id)
  return getPlan(db, plan.id)
}

/** Deletes a draft plan with its territories and pins. The caller takes a backup first. */
export function deleteDraftPlan(db: Database.Database, id: number): void {
  const plan = getPlan(db, id)
  if (plan.status !== 'draft') throw new UserFacingError('CONFLICT', 'Only draft plans can be deleted. Active and archived plans are kept as history.')
  db.prepare('DELETE FROM territory_plans WHERE id = ?').run(id)
}

export interface ActivationOutcome {
  plan: TerritoryPlanSummary
  previousPlanId: number | null
  assignments: AssignmentUpdateResult
}

/** Checks that a draft can be activated (call before taking the backup). */
export function assertActivatable(db: Database.Database, id: number): void {
  const plan = getPlan(db, id)
  if (plan.status !== 'draft') throw new UserFacingError('CONFLICT', 'Only a draft plan can be activated.')
  const shapes = (db.prepare('SELECT COUNT(*) AS n FROM territories WHERE plan_id = ? AND boundary_geojson IS NOT NULL').get(id) as { n: number }).n
  if (shapes === 0) throw new UserFacingError('VALIDATION_ERROR', 'Draw at least one territory before activating the plan.')
}

/**
 * Makes a draft the active plan in ONE transaction: the previous active plan is archived
 * (its open assignments are closed, not deleted) and the draft's assignments are written.
 */
export function activatePlan(db: Database.Database, id: number): ActivationOutcome {
  assertActivatable(db, id)
  const tx = db.transaction((): ActivationOutcome => {
    const at = now()
    const previous = db.prepare(`SELECT id FROM territory_plans WHERE status = 'active'`).get() as { id: number } | undefined
    if (previous) {
      db.prepare(
        `UPDATE customer_territory_assignments SET unassigned_at = ?, end_reason = 'Plan archived' WHERE plan_id = ? AND unassigned_at IS NULL`
      ).run(at, previous.id)
      db.prepare(`UPDATE territory_plans SET status = 'archived', archived_at = ? WHERE id = ?`).run(at, previous.id)
    }
    db.prepare(`UPDATE territory_plans SET status = 'active', activated_at = ? WHERE id = ?`).run(at, id)
    const assignments = applyAssignments(db, id, at)
    return { plan: getPlan(db, id), previousPlanId: previous?.id ?? null, assignments }
  })
  return tx()
}

// ------------------------------------------------------------------ territories

function assertDraft(plan: TerritoryPlanSummary, action: string): void {
  if (plan.status === 'archived') throw new UserFacingError('CONFLICT', 'Archived plans are read-only.')
  if (plan.status !== 'draft') {
    throw new UserFacingError('CONFLICT', `${action} is only possible in a draft. Create a new version of the active plan to change its territories.`)
  }
}

export function getTerritory(db: Database.Database, id: number): Territory {
  const row = db.prepare(`SELECT ${TERRITORY_COLUMNS} FROM territories WHERE id = ?`).get(id) as TerritoryRow | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Territory not found.')
  return toTerritory(row)
}

function assertCodeFree(db: Database.Database, planId: number, code: string, exceptId = 0): void {
  if (db.prepare('SELECT 1 FROM territories WHERE plan_id = ? AND code = ? AND id <> ?').get(planId, code, exceptId)) {
    throw new UserFacingError('CONFLICT', `Territory code "${code}" is already used in this plan.`)
  }
}

export function createTerritory(
  db: Database.Database,
  input: TerritoryAttributes & { planId: number; geometry: TerritoryGeometry }
): Territory {
  const plan = getPlan(db, input.planId)
  assertDraft(plan, 'Adding a territory')
  if (plan.territoryCount >= TERRITORY_LIMITS.maxPerPlan) {
    throw new UserFacingError('CONFLICT', `A plan can have at most ${TERRITORY_LIMITS.maxPerPlan} territories.`)
  }
  assertCodeFree(db, plan.id, input.code)
  const info = db
    .prepare(`INSERT INTO territories (plan_id, code, name, owner_name, color, notes, boundary_geojson) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(plan.id, input.code, input.name, input.ownerName, input.color, input.notes, JSON.stringify(input.geometry))
  return getTerritory(db, Number(info.lastInsertRowid))
}

export function updateTerritory(
  db: Database.Database,
  input: { id: number; values?: Partial<TerritoryAttributes>; geometry?: TerritoryGeometry }
): Territory {
  const current = getTerritory(db, input.id)
  const plan = getPlan(db, current.planId)
  if (plan.status === 'archived') throw new UserFacingError('CONFLICT', 'Archived plans are read-only.')
  const v = input.values ?? {}
  if (plan.status === 'active') {
    if (input.geometry) assertDraft(plan, 'Changing a territory shape')
    if (v.code !== undefined && v.code !== current.code) assertDraft(plan, 'Changing a territory code')
  }
  if (v.code !== undefined) assertCodeFree(db, plan.id, v.code, current.id)

  const sets: string[] = []
  const params: unknown[] = []
  const set = (col: string, val: unknown) => {
    sets.push(`${col} = ?`)
    params.push(val)
  }
  if (v.code !== undefined && v.code !== current.code) set('code', v.code)
  if (v.name !== undefined) set('name', v.name)
  if (v.ownerName !== undefined) set('owner_name', v.ownerName)
  if (v.color !== undefined) set('color', v.color)
  if (v.notes !== undefined) set('notes', v.notes)
  if (input.geometry) set('boundary_geojson', JSON.stringify(input.geometry))
  if (sets.length > 0) db.prepare(`UPDATE territories SET ${sets.join(', ')} WHERE id = ?`).run(...params, current.id)
  return getTerritory(db, current.id)
}

export function deleteTerritory(db: Database.Database, id: number): void {
  const t = getTerritory(db, id)
  assertDraft(getPlan(db, t.planId), 'Deleting a territory')
  db.prepare('DELETE FROM territories WHERE id = ?').run(id)
}

// ------------------------------------------------------------------ assignment engine

interface EligibleCustomer {
  id: number
  lat: number
  lng: number
  status: string
  classification: string | null
  potential: number | null
}

/** Customers that can be placed in a territory: with coordinates and not closed. */
function eligibleCustomers(db: Database.Database): EligibleCustomer[] {
  return db
    .prepare(
      `SELECT id, latitude AS lat, longitude AS lng, status, classification, potential_score AS potential
       FROM customers WHERE latitude IS NOT NULL AND status <> 'closed' ORDER BY id`
    )
    .all() as EligibleCustomer[]
}

interface OpenRow {
  id: number
  customer_id: number
  territory_id: number
  method: 'manual' | 'auto' | 'import'
}

function openRows(db: Database.Database, planId: number): OpenRow[] {
  return db
    .prepare('SELECT id, customer_id, territory_id, method FROM customer_territory_assignments WHERE plan_id = ? AND unassigned_at IS NULL')
    .all(planId) as OpenRow[]
}

function shapesOf(db: Database.Database, planId: number) {
  return listTerritories(db, planId).map((t) => ({ id: t.id, geometry: t.geometry }))
}

function placeForPlan(db: Database.Database, planId: number, customers: EligibleCustomer[], rows: OpenRow[]): Map<number, Placement> {
  const pins = new Map(rows.filter((r) => r.method === 'manual').map((r) => [r.customer_id, r.territory_id]))
  return placePoints(shapesOf(db, planId), customers, pins)
}

function endReasonFor(p: Placement | undefined): string {
  if (!p) return 'Customer closed or coordinates removed'
  if (p.state === 'overlap') return 'Now inside overlapping territories'
  if (p.state === 'outside') return 'No longer inside a territory'
  return 'Territory boundaries changed'
}

/**
 * Brings the stored assignments of a plan in line with its territory shapes and pins.
 * Unchanged rows stay; changed rows are closed and a new row is added. Nothing is deleted.
 * When `onlyCustomerIds` is given, only those customers are updated.
 */
export function applyAssignments(db: Database.Database, planId: number, at = now(), onlyCustomerIds?: Set<number>): AssignmentUpdateResult {
  const customers = eligibleCustomers(db)
  const rows = openRows(db, planId)
  const placement = placeForPlan(db, planId, customers, rows)
  const close = db.prepare('UPDATE customer_territory_assignments SET unassigned_at = ?, end_reason = ? WHERE id = ?')
  const add = db.prepare(
    `INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method, reason, assigned_at) VALUES (?, ?, ?, 'auto', 'Inside territory boundary', ?)`
  )
  const res: AssignmentUpdateResult = { added: 0, closed: 0, unchanged: 0, assigned: 0, unassigned: 0, inOverlap: 0 }
  const covered = new Set<number>()

  for (const r of rows) {
    if (onlyCustomerIds && !onlyCustomerIds.has(r.customer_id)) continue
    const p = placement.get(r.customer_id)
    if (p && p.territoryId === r.territory_id) {
      covered.add(r.customer_id)
      res.unchanged++
    } else {
      close.run(at, endReasonFor(p), r.id)
      res.closed++
    }
  }
  for (const c of customers) {
    if (onlyCustomerIds && !onlyCustomerIds.has(c.id)) continue
    const p = placement.get(c.id)!
    if (p.territoryId !== null) {
      res.assigned++
      if (!covered.has(c.id)) {
        add.run(c.id, planId, p.territoryId, at)
        res.added++
      }
    } else {
      res.unassigned++
      if (p.state === 'overlap') res.inOverlap++
    }
  }
  return res
}

export function updateAssignments(db: Database.Database, planId: number): AssignmentUpdateResult {
  const plan = getPlan(db, planId)
  if (plan.status !== 'active') throw new UserFacingError('CONFLICT', 'Assignments are stored for the active plan only. Drafts are calculated live.')
  return db.transaction(() => applyAssignments(db, planId))()
}

export function analyzePlan(db: Database.Database, planId: number): PlanAnalysis {
  const plan = getPlan(db, planId)
  const territories = listTerritories(db, planId)
  const customers = eligibleCustomers(db)
  const withoutCoordinates = (db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE latitude IS NULL AND status <> 'closed'`).get() as { n: number }).n

  const customerIds: number[] = []
  const territoryIds: (number | null)[] = []
  const states: AssignmentState[] = []
  let pendingChanges = 0

  if (plan.status === 'archived') {
    // As it was when the plan was archived.
    const stored = db
      .prepare(`SELECT customer_id, territory_id, method FROM customer_territory_assignments WHERE plan_id = ? AND unassigned_at = ?`)
      .all(planId, plan.archivedAt) as { customer_id: number; territory_id: number; method: string }[]
    const byCustomer = new Map(stored.map((s) => [s.customer_id, s]))
    for (const c of customers) {
      const s = byCustomer.get(c.id)
      customerIds.push(c.id)
      territoryIds.push(s?.territory_id ?? null)
      states.push(s ? (s.method === 'manual' ? 'manual' : 'inside') : 'outside')
    }
  } else {
    const rows = openRows(db, planId)
    const placement = placeForPlan(db, planId, customers, rows)
    if (plan.status === 'draft') {
      for (const c of customers) {
        const p = placement.get(c.id)!
        customerIds.push(c.id)
        territoryIds.push(p.territoryId)
        states.push(p.state)
      }
    } else {
      const stored = new Map(rows.map((r) => [r.customer_id, r]))
      const eligible = new Set(customers.map((c) => c.id))
      for (const r of rows) if (!eligible.has(r.customer_id)) pendingChanges++
      for (const c of customers) {
        const p = placement.get(c.id)!
        const s = stored.get(c.id)
        customerIds.push(c.id)
        territoryIds.push(s?.territory_id ?? null)
        if (s && s.method === 'manual') states.push('manual')
        else if (s && s.territory_id === p.territoryId) states.push('inside')
        else if (p.territoryId !== null || s) {
          states.push('pending')
          pendingChanges++
        } else states.push(p.state)
      }
    }
  }

  const stats = new Map<number, TerritoryStats>(
    territories.map((t) => [t.id, { territoryId: t.id, customers: 0, activeCustomers: 0, classA: 0, classB: 0, classC: 0, potentialSum: 0 }])
  )
  let assigned = 0, unassigned = 0, inOverlap = 0, manualPins = 0
  customers.forEach((c, i) => {
    const tid = territoryIds[i]
    if (states[i] === 'overlap') inOverlap++
    if (states[i] === 'manual') manualPins++
    const s = tid !== null ? stats.get(tid) : undefined
    if (!s) {
      unassigned++
      return
    }
    assigned++
    s.customers++
    if (c.status === 'active') s.activeCustomers++
    if (c.classification === 'A') s.classA++
    else if (c.classification === 'B') s.classB++
    else if (c.classification === 'C') s.classC++
    s.potentialSum += c.potential ?? 0
  })

  return {
    planId,
    status: plan.status,
    assignment: { customerIds, territoryIds, states },
    territories: [...stats.values()],
    assigned,
    unassigned,
    inOverlap,
    manualPins,
    withoutCoordinates,
    pendingChanges,
    overlaps: findOverlaps(territories.map((t) => ({ id: t.id, geometry: t.geometry })))
  }
}

// ------------------------------------------------------------------ manual pins & history

export function pinCustomer(
  db: Database.Database,
  input: { planId: number; customerId: number; territoryId: number | null; reason?: string }
): void {
  const plan = getPlan(db, input.planId)
  if (plan.status === 'archived') throw new UserFacingError('CONFLICT', 'Archived plans are read-only.')
  const customer = db.prepare('SELECT id, status, latitude FROM customers WHERE id = ?').get(input.customerId) as
    | { id: number; status: string; latitude: number | null }
    | undefined
  if (!customer) throw new UserFacingError('NOT_FOUND', 'Customer not found.')
  if (customer.status === 'closed') throw new UserFacingError('VALIDATION_ERROR', 'Closed customers are not assigned to territories.')
  if (customer.latitude === null) throw new UserFacingError('VALIDATION_ERROR', 'Add coordinates to this customer before assigning it to a territory.')
  if (input.territoryId !== null) {
    const t = getTerritory(db, input.territoryId)
    if (t.planId !== plan.id) throw new UserFacingError('VALIDATION_ERROR', 'That territory belongs to another plan.')
  }

  db.transaction(() => {
    const at = now()
    const open = db
      .prepare('SELECT id, territory_id, method FROM customer_territory_assignments WHERE plan_id = ? AND customer_id = ? AND unassigned_at IS NULL')
      .get(plan.id, customer.id) as { id: number; territory_id: number; method: string } | undefined
    const close = db.prepare('UPDATE customer_territory_assignments SET unassigned_at = ?, end_reason = ? WHERE id = ?')

    if (input.territoryId === null) {
      if (!open || open.method !== 'manual') return // nothing pinned
      close.run(at, 'Manual pin removed', open.id)
      if (plan.status === 'active') applyAssignments(db, plan.id, at, new Set([customer.id]))
      return
    }
    if (open && open.method === 'manual' && open.territory_id === input.territoryId) return // already pinned there
    if (open) close.run(at, 'Reassigned manually', open.id)
    db.prepare(
      `INSERT INTO customer_territory_assignments (customer_id, plan_id, territory_id, method, reason, assigned_at) VALUES (?, ?, ?, 'manual', ?, ?)`
    ).run(customer.id, plan.id, input.territoryId, input.reason?.trim() || 'Assigned manually', at)
  })()
}

export function customerAssignmentHistory(db: Database.Database, customerId: number): AssignmentHistoryEntry[] {
  if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId)) throw new UserFacingError('NOT_FOUND', 'Customer not found.')
  const rows = db
    .prepare(
      `SELECT a.id, a.plan_id, p.name AS plan_name, p.version AS plan_version, p.status AS plan_status, a.territory_id,
              t.code AS territory_code, t.name AS territory_name, a.method, a.reason, a.assigned_at, a.unassigned_at, a.end_reason
       FROM customer_territory_assignments a
       JOIN territory_plans p ON p.id = a.plan_id
       JOIN territories t ON t.id = a.territory_id
       WHERE a.customer_id = ?
       ORDER BY a.assigned_at DESC, a.id DESC LIMIT 200`
    )
    .all(customerId) as {
    id: number
    plan_id: number
    plan_name: string
    plan_version: number
    plan_status: PlanStatus
    territory_id: number
    territory_code: string
    territory_name: string
    method: 'manual' | 'auto' | 'import'
    reason: string | null
    assigned_at: string
    unassigned_at: string | null
    end_reason: string | null
  }[]
  return rows.map((r) => ({
    id: r.id,
    planId: r.plan_id,
    planName: r.plan_name,
    planVersion: r.plan_version,
    planStatus: r.plan_status,
    territoryId: r.territory_id,
    territoryCode: r.territory_code,
    territoryName: r.territory_name,
    method: r.method,
    reason: r.reason,
    assignedAt: r.assigned_at,
    unassignedAt: r.unassigned_at,
    endReason: r.end_reason
  }))
}
