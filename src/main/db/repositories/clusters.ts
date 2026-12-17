/**
 * Outlet clusters: small groups of nearby outlets inside one territory of the active territory
 * plan ("beats"), made by the automatic split or by hand, and edited by hand afterwards.
 *
 * Scope of a territory = outlets with an open assignment to it in the active plan, with
 * coordinates, status active or prospect. Outlets that leave the scope stay in their cluster
 * (flagged) until a person removes them, so nothing disappears silently.
 * Database triggers (migration v6) keep clusters of archived territory plans unchanged.
 */
import type Database from 'better-sqlite3'
import { CLUSTER_LIMITS, TERRITORY_COLORS, type Classification, type CustomerStatus, type PlanStatus } from '@shared/constants'
import type { ClusterAutoInput } from '@shared/clusterSchema'
import type { ClusterCustomer, ClusterDetail, ClusterOverview, ClusterTerritoryRow, OutletCluster } from '@shared/types'
import { UserFacingError } from '../../errors'
import { clusterPathKm, clusterRadiusKm, splitIntoClusters } from '../../services/clusters/engine'
import { getTerritory } from './territories'

// ------------------------------------------------------------------ helpers

interface TerritoryPlanRow {
  id: number
  name: string
  version: number
  status: PlanStatus
}

function planOfTerritory(db: Database.Database, territoryId: number): TerritoryPlanRow {
  const row = db
    .prepare('SELECT p.id, p.name, p.version, p.status FROM territories t JOIN territory_plans p ON p.id = t.plan_id WHERE t.id = ?')
    .get(territoryId) as TerritoryPlanRow | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Territory not found.')
  return row
}

function assertLive(db: Database.Database, territoryId: number): void {
  if (planOfTerritory(db, territoryId).status !== 'active') {
    throw new UserFacingError('CONFLICT', 'Clusters are made for territories of the active territory plan. This territory plan is not active, so its clusters are read-only.')
  }
}

interface CustomerRow {
  id: number
  code: string
  name: string
  classification: Classification | null
  status: CustomerStatus
  type_name: string
  address: string | null
  district: string | null
  lat: number | null
  lng: number | null
}

const CUSTOMER_COLUMNS = `c.id, c.customer_code AS code, c.name, c.classification, c.status, ct.name AS type_name, c.address, c.district,
  c.latitude AS lat, c.longitude AS lng`

/** Outlets of the territory that can be clustered now (active + prospects, with coordinates). */
function scopeCustomers(db: Database.Database, territoryId: number): CustomerRow[] {
  return db
    .prepare(
      `SELECT ${CUSTOMER_COLUMNS}
       FROM customer_territory_assignments a
       JOIN territory_plans p ON p.id = a.plan_id AND p.status = 'active'
       JOIN customers c ON c.id = a.customer_id
       JOIN customer_types ct ON ct.id = c.customer_type_id
       WHERE a.territory_id = ? AND a.unassigned_at IS NULL AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL
         AND c.status IN ('active', 'prospect')
       ORDER BY c.id`
    )
    .all(territoryId) as CustomerRow[]
}

interface MemberRow {
  cluster_id: number
  customer_id: number
}

function membersOfTerritory(db: Database.Database, territoryId: number): MemberRow[] {
  return db
    .prepare('SELECT m.cluster_id, m.customer_id FROM outlet_cluster_members m WHERE m.territory_id = ? ORDER BY m.cluster_id, m.rowid')
    .all(territoryId) as MemberRow[]
}

interface ClusterRow {
  id: number
  code: string
  name: string | null
  color: string | null
  source: 'auto' | 'manual'
  locked: number
  notes: string | null
  created_at: string
  updated_at: string
}

function clusterRows(db: Database.Database, territoryId: number): ClusterRow[] {
  return db
    .prepare('SELECT id, code, name, color, source, locked, notes, created_at, updated_at FROM outlet_clusters WHERE territory_id = ?')
    .all(territoryId) as ClusterRow[]
}

/** Codes C01, C02, … sorted by number (other codes after, alphabetically). */
function codeNumber(code: string): number | null {
  const m = /^C(\d+)$/.exec(code)
  return m ? Number(m[1]) : null
}

function compareCodes(a: string, b: string): number {
  const na = codeNumber(a)
  const nb = codeNumber(b)
  if (na !== null && nb !== null) return na - nb
  if (na !== null) return -1
  if (nb !== null) return 1
  return a.localeCompare(b)
}

function codeMaker(db: Database.Database, territoryId: number): () => string {
  let next = clusterRows(db, territoryId).reduce((m, r) => Math.max(m, codeNumber(r.code) ?? 0), 0) + 1
  return () => `C${String(next++).padStart(2, '0')}`
}

function getClusterRow(db: Database.Database, id: number): ClusterRow & { territory_id: number } {
  const row = db
    .prepare('SELECT id, territory_id, code, name, color, source, locked, notes, created_at, updated_at FROM outlet_clusters WHERE id = ?')
    .get(id) as (ClusterRow & { territory_id: number }) | undefined
  if (!row) throw new UserFacingError('NOT_FOUND', 'Cluster not found.')
  return row
}

/** Checks that every outlet belongs to the territory now. */
function assertInScope(db: Database.Database, territoryId: number, customerIds: number[]): void {
  const scope = new Set(scopeCustomers(db, territoryId).map((c) => c.id))
  const outside = customerIds.filter((id) => !scope.has(id))
  if (outside.length > 0) {
    throw new UserFacingError(
      'VALIDATION_ERROR',
      `${outside.length === 1 ? 'One outlet is' : `${outside.length} outlets are`} not in this territory now (or closed, inactive or without coordinates), so ${outside.length === 1 ? 'it' : 'they'} cannot be put in a cluster.`
    )
  }
}

/** Puts outlets into a cluster, taking them out of any other cluster of the same territory. */
function placeInCluster(db: Database.Database, clusterId: number, territoryId: number, customerIds: number[]): void {
  const remove = db.prepare('DELETE FROM outlet_cluster_members WHERE territory_id = ? AND customer_id = ? AND cluster_id <> ?')
  const insert = db.prepare('INSERT OR IGNORE INTO outlet_cluster_members (cluster_id, customer_id, territory_id) VALUES (?, ?, ?)')
  for (const cid of customerIds) {
    remove.run(territoryId, cid, clusterId)
    insert.run(clusterId, cid, territoryId)
  }
}

/**
 * Removes clusters that a manual change left without outlets, unless they are locked (a person
 * may want to fill a locked cluster again). Only the empty cluster row goes; no outlet changes.
 */
function dropEmptyUnlocked(db: Database.Database, territoryId: number): number {
  return db
    .prepare(
      `DELETE FROM outlet_clusters WHERE territory_id = ? AND locked = 0
       AND NOT EXISTS (SELECT 1 FROM outlet_cluster_members m WHERE m.cluster_id = outlet_clusters.id)`
    )
    .run(territoryId).changes
}

// ------------------------------------------------------------------ overview / detail

export function getClusterOverview(db: Database.Database): ClusterOverview {
  const tp = db.prepare(`SELECT id, name, version FROM territory_plans WHERE status = 'active'`).get() as
    | { id: number; name: string; version: number }
    | undefined
  if (!tp) return { territoryPlan: null, territories: [] }
  const counts = new Map(
    (
      db
        .prepare(
          `SELECT a.territory_id, SUM(c.status = 'active') AS active, SUM(c.status = 'prospect') AS prospects,
             SUM(EXISTS (SELECT 1 FROM outlet_cluster_members m WHERE m.territory_id = a.territory_id AND m.customer_id = c.id)) AS clustered
           FROM customer_territory_assignments a JOIN customers c ON c.id = a.customer_id
           WHERE a.plan_id = ? AND a.unassigned_at IS NULL AND c.latitude IS NOT NULL AND c.longitude IS NOT NULL
             AND c.status IN ('active', 'prospect')
           GROUP BY a.territory_id`
        )
        .all(tp.id) as { territory_id: number; active: number; prospects: number; clustered: number }[]
    ).map((c) => [c.territory_id, c])
  )
  const clusterCounts = new Map(
    (
      db
        .prepare('SELECT k.territory_id, COUNT(*) AS n FROM outlet_clusters k JOIN territories t ON t.id = k.territory_id WHERE t.plan_id = ? GROUP BY k.territory_id')
        .all(tp.id) as { territory_id: number; n: number }[]
    ).map((r) => [r.territory_id, r.n])
  )
  const territories = db
    .prepare('SELECT id, code, name, owner_name, color FROM territories WHERE plan_id = ? ORDER BY code')
    .all(tp.id) as { id: number; code: string; name: string; owner_name: string | null; color: string | null }[]
  const rows: ClusterTerritoryRow[] = territories.map((t, i) => ({
    territoryId: t.id,
    code: t.code,
    name: t.name,
    ownerName: t.owner_name,
    color: t.color ?? TERRITORY_COLORS[i % TERRITORY_COLORS.length],
    activeCustomers: counts.get(t.id)?.active ?? 0,
    prospects: counts.get(t.id)?.prospects ?? 0,
    clusterCount: clusterCounts.get(t.id) ?? 0,
    clusteredCustomers: counts.get(t.id)?.clustered ?? 0
  }))
  return { territoryPlan: tp, territories: rows }
}

export function getClusterDetail(db: Database.Database, territoryId: number): ClusterDetail {
  const territory = getTerritory(db, territoryId)
  const plan = planOfTerritory(db, territoryId)
  const scope = plan.status === 'active' ? scopeCustomers(db, territoryId) : []
  const members = membersOfTerritory(db, territoryId)
  const clusterOf = new Map(members.map((m) => [m.customer_id, m.cluster_id]))
  const scopeIds = new Set(scope.map((c) => c.id))
  const extraIds = members.map((m) => m.customer_id).filter((id) => !scopeIds.has(id))
  const extra =
    extraIds.length === 0
      ? []
      : (db
          .prepare(
            `SELECT ${CUSTOMER_COLUMNS} FROM customers c JOIN customer_types ct ON ct.id = c.customer_type_id
             WHERE c.id IN (SELECT value FROM json_each(?)) ORDER BY c.id`
          )
          .all(JSON.stringify(extraIds)) as CustomerRow[])

  const customers: ClusterCustomer[] = [...scope, ...extra]
    .filter((c) => c.lat !== null && c.lng !== null)
    .sort((a, b) => a.id - b.id)
    .map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      classification: c.classification,
      status: c.status,
      typeName: c.type_name,
      address: c.address,
      district: c.district,
      lat: c.lat as number,
      lng: c.lng as number,
      clusterId: clusterOf.get(c.id) ?? null,
      inScope: scopeIds.has(c.id)
    }))
  const byId = new Map(customers.map((c) => [c.id, c]))

  const rows = clusterRows(db, territoryId).sort((a, b) => compareCodes(a.code, b.code))
  const membersByCluster = new Map<number, ClusterCustomer[]>()
  for (const m of members) {
    const c = byId.get(m.customer_id)
    if (!c) continue
    const list = membersByCluster.get(m.cluster_id)
    if (list) list.push(c)
    else membersByCluster.set(m.cluster_id, [c])
  }
  const clusters: OutletCluster[] = rows.map((r, i) => {
    const list = membersByCluster.get(r.id) ?? []
    const classCounts = { A: 0, B: 0, C: 0, none: 0 }
    for (const c of list) classCounts[c.classification ?? 'none']++
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      source: r.source,
      locked: r.locked === 1,
      notes: r.notes,
      color: r.color ?? TERRITORY_COLORS[i % TERRITORY_COLORS.length],
      customColor: r.color !== null,
      outletCount: list.length,
      classCounts,
      straightKm: Math.round(clusterPathKm(list) * 10) / 10,
      radiusKm: Math.round(clusterRadiusKm(list) * 100) / 100,
      createdAt: r.created_at,
      updatedAt: r.updated_at
    }
  })

  let previousClusters = 0
  if (plan.status === 'active' && rows.length === 0 && territory.copiedFromId !== null) {
    previousClusters = (db.prepare('SELECT COUNT(*) AS n FROM outlet_clusters WHERE territory_id = ?').get(territory.copiedFromId) as { n: number }).n
  }

  return {
    territory,
    territoryPlan: plan,
    editable: plan.status === 'active',
    clusters,
    customers,
    previousClusters
  }
}

// ------------------------------------------------------------------ automatic split

/** Number of clusters `autoSplit` would remove (redo mode) – asked before taking a backup. */
export function clustersRemovedByRedo(db: Database.Database, territoryId: number): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM outlet_clusters WHERE territory_id = ? AND locked = 0').get(territoryId) as { n: number }).n
}

/**
 * Splits outlets of a territory into clusters of at most `targetSize`.
 *  - unclustered: only outlets not yet in a cluster; existing clusters are not touched.
 *  - redo: clusters that are not locked are removed first; locked clusters and their outlets stay.
 */
export function autoSplit(db: Database.Database, input: ClusterAutoInput): { created: number; clusteredCustomers: number; removedClusters: number } {
  getTerritory(db, input.territoryId)
  assertLive(db, input.territoryId)
  const scope = scopeCustomers(db, input.territoryId).filter((c) => c.status === 'active' || input.includeProspects)
  if (scope.length > CLUSTER_LIMITS.maxOutlets) {
    throw new UserFacingError('VALIDATION_ERROR', `This territory has ${scope.length} outlets; clusters can be made for at most ${CLUSTER_LIMITS.maxOutlets}. Split the territory first.`)
  }
  return db.transaction(() => {
    let removedClusters = 0
    if (input.mode === 'redo') {
      removedClusters = db.prepare('DELETE FROM outlet_clusters WHERE territory_id = ? AND locked = 0').run(input.territoryId).changes
    }
    const taken = new Set(membersOfTerritory(db, input.territoryId).map((m) => m.customer_id))
    const free = scope.filter((c) => !taken.has(c.id))
    const groups = splitIntoClusters(
      free.map((c) => ({ id: c.id, lat: c.lat as number, lng: c.lng as number })),
      input.targetSize
    )
    const nextCode = codeMaker(db, input.territoryId)
    const insertCluster = db.prepare(`INSERT INTO outlet_clusters (territory_id, code, source, locked) VALUES (?, ?, 'auto', 0)`)
    const insertMember = db.prepare('INSERT INTO outlet_cluster_members (cluster_id, customer_id, territory_id) VALUES (?, ?, ?)')
    for (const g of groups) {
      const clusterId = Number(insertCluster.run(input.territoryId, nextCode()).lastInsertRowid)
      for (const cid of g) insertMember.run(clusterId, cid, input.territoryId)
    }
    return { created: groups.length, clusteredCustomers: free.length, removedClusters }
  })()
}

// ------------------------------------------------------------------ manual changes

/** A new cluster from selected outlets (taken out of their current cluster). Manual clusters start locked. */
export function createCluster(db: Database.Database, input: { territoryId: number; customerIds: number[]; name: string | null }): { id: number; code: string } {
  getTerritory(db, input.territoryId)
  assertLive(db, input.territoryId)
  assertInScope(db, input.territoryId, input.customerIds)
  return db.transaction(() => {
    const code = codeMaker(db, input.territoryId)()
    const id = Number(
      db.prepare(`INSERT INTO outlet_clusters (territory_id, code, name, source, locked) VALUES (?, ?, ?, 'manual', 1)`).run(input.territoryId, code, input.name).lastInsertRowid
    )
    placeInCluster(db, id, input.territoryId, input.customerIds)
    dropEmptyUnlocked(db, input.territoryId)
    return { id, code }
  })()
}

/** Moves selected outlets into an existing cluster (out of their current cluster, if any). Clusters left empty go unless locked. */
export function moveToCluster(db: Database.Database, input: { clusterId: number; customerIds: number[] }): void {
  const cluster = getClusterRow(db, input.clusterId)
  assertLive(db, cluster.territory_id)
  assertInScope(db, cluster.territory_id, input.customerIds)
  db.transaction(() => {
    placeInCluster(db, cluster.id, cluster.territory_id, input.customerIds)
    dropEmptyUnlocked(db, cluster.territory_id)
  })()
}

/** Takes outlets out of their clusters (they become "not in a cluster"). Clusters left empty go unless locked. */
export function removeFromClusters(db: Database.Database, input: { territoryId: number; customerIds: number[] }): { removed: number } {
  getTerritory(db, input.territoryId)
  assertLive(db, input.territoryId)
  return db.transaction(() => {
    const del = db.prepare('DELETE FROM outlet_cluster_members WHERE territory_id = ? AND customer_id = ?')
    let removed = 0
    for (const cid of input.customerIds) removed += del.run(input.territoryId, cid).changes
    dropEmptyUnlocked(db, input.territoryId)
    return { removed }
  })()
}

export function updateCluster(
  db: Database.Database,
  input: { id: number; name?: string | null; color?: string | null; locked?: boolean; notes?: string | null }
): void {
  const cluster = getClusterRow(db, input.id)
  assertLive(db, cluster.territory_id)
  const sets: string[] = []
  const params: unknown[] = []
  if (input.name !== undefined) {
    sets.push('name = ?')
    params.push(input.name)
  }
  if (input.color !== undefined) {
    sets.push('color = ?')
    params.push(input.color)
  }
  if (input.locked !== undefined) {
    sets.push('locked = ?')
    params.push(input.locked ? 1 : 0)
  }
  if (input.notes !== undefined) {
    sets.push('notes = ?')
    params.push(input.notes)
  }
  if (sets.length === 0) return
  db.prepare(`UPDATE outlet_clusters SET ${sets.join(', ')} WHERE id = ?`).run(...params, cluster.id)
}

/** Checks a cluster can be deleted (call before taking the backup). */
export function assertClusterDeletable(db: Database.Database, id: number): void {
  assertLive(db, getClusterRow(db, id).territory_id)
}

/** Deletes a cluster; its outlets become "not in a cluster". The caller takes a backup first. */
export function deleteCluster(db: Database.Database, id: number): { releasedCustomers: number } {
  const cluster = getClusterRow(db, id)
  assertLive(db, cluster.territory_id)
  return db.transaction(() => {
    const releasedCustomers = db.prepare('DELETE FROM outlet_cluster_members WHERE cluster_id = ?').run(id).changes
    db.prepare('DELETE FROM outlet_clusters WHERE id = ?').run(id)
    return { releasedCustomers }
  })()
}

/**
 * Copies the clusters of the territory this one was copied from (previous territory plan
 * version): same codes, names, notes and lock, with the outlets that are still in this territory.
 * Only for a territory without clusters. Clusters left without outlets are not copied.
 */
export function copyPreviousClusters(db: Database.Database, territoryId: number): { created: number; clusteredCustomers: number; skippedClusters: number } {
  const territory = getTerritory(db, territoryId)
  assertLive(db, territoryId)
  if (territory.copiedFromId === null) throw new UserFacingError('CONFLICT', 'This territory was not copied from an earlier territory plan.')
  if (clusterRows(db, territoryId).length > 0) throw new UserFacingError('CONFLICT', 'This territory already has clusters.')
  const scope = new Set(scopeCustomers(db, territoryId).map((c) => c.id))
  const source = clusterRows(db, territory.copiedFromId).sort((a, b) => compareCodes(a.code, b.code))
  const sourceMembers = membersOfTerritory(db, territory.copiedFromId)
  return db.transaction(() => {
    const insertCluster = db.prepare('INSERT INTO outlet_clusters (territory_id, code, name, color, source, locked, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const insertMember = db.prepare('INSERT INTO outlet_cluster_members (cluster_id, customer_id, territory_id) VALUES (?, ?, ?)')
    let created = 0
    let clusteredCustomers = 0
    let skippedClusters = 0
    for (const r of source) {
      const ids = sourceMembers.filter((m) => m.cluster_id === r.id && scope.has(m.customer_id)).map((m) => m.customer_id)
      if (ids.length === 0) {
        skippedClusters++
        continue
      }
      const id = Number(insertCluster.run(territoryId, r.code, r.name, r.color, r.source, r.locked, r.notes).lastInsertRowid)
      for (const cid of ids) insertMember.run(id, cid, territoryId)
      created++
      clusteredCustomers += ids.length
    }
    return { created, clusteredCustomers, skippedClusters }
  })()
}
