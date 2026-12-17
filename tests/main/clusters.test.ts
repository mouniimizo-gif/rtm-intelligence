import { describe, expect, it } from 'vitest'
import type { Polygon } from 'geojson'
import { activatePlan, createPlan, createPlanVersion, createTerritory, listTerritories } from '../../src/main/db/repositories/territories'
import {
  autoSplit,
  clustersRemovedByRedo,
  copyPreviousClusters,
  createCluster,
  deleteCluster,
  getClusterDetail,
  getClusterOverview,
  moveToCluster,
  removeFromClusters,
  updateCluster
} from '../../src/main/db/repositories/clusters'
import { clusterPathKm, splitIntoClusters, type ClusterPoint } from '../../src/main/services/clusters/engine'
import { buildClusterWorkbook } from '../../src/main/services/clusters/excel'
import { haversineKm } from '../../src/main/services/routes/engine'
import { ipcRequestSchemas, IPC_CHANNELS } from '../../src/shared/ipc-contract'
import { freshDb, insertCustomer } from './helpers'

const square = (lng: number, lat: number, d = 0.1): Polygon => ({
  type: 'Polygon',
  coordinates: [[[lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]]
})
const attrs = (code: string, ownerName: string | null = null) => ({ code, name: `Territory ${code}`, ownerName, color: '#257de0', notes: null })

function rng(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

function randomPoints(n: number, seed = 1): ClusterPoint[] {
  const r = rng(seed)
  return Array.from({ length: n }, (_, i) => ({ id: i + 1, lat: 30 + r() * 0.1, lng: 31 + r() * 0.1 }))
}

/** Active territory plan: territory W holds `n` active outlets (+ 2 prospects, 1 inactive), E is empty. */
function setup(n = 40) {
  const db = freshDb()
  const r = rng(7)
  const ids: number[] = []
  for (let i = 0; i < n; i++) ids.push(insertCustomer(db, { code: `K${i + 1}`, lat: 30 + r() * 0.1, lng: 31 + r() * 0.1, classification: ['A', 'B', 'C'][i % 3] }))
  const prospects = [insertCustomer(db, { code: 'P1', status: 'prospect', lat: 30.05, lng: 31.05 }), insertCustomer(db, { code: 'P2', status: 'prospect', lat: 30.06, lng: 31.06 })]
  const inactive = insertCustomer(db, { code: 'X1', status: 'inactive', lat: 30.05, lng: 31.05 })
  const plan = createPlan(db, { name: 'Cairo 2027', notes: null })
  const west = createTerritory(db, { planId: plan.id, ...attrs('W', 'Ahmed'), geometry: square(31.0, 30.0) })
  const east = createTerritory(db, { planId: plan.id, ...attrs('E'), geometry: square(31.1, 30.0) })
  activatePlan(db, plan.id)
  return { db, plan, west, east, ids, prospects, inactive }
}

describe('cluster engine', () => {
  it('makes clusters of at most the target size, as even as possible, covering every point once', () => {
    for (const [n, size] of [[40, 7], [22, 7], [100, 6], [7, 7], [8, 7], [1, 5], [300, 15], [50, 2]] as const) {
      const groups = splitIntoClusters(randomPoints(n, n), size)
      const k = Math.ceil(n / size)
      expect(groups).toHaveLength(k)
      const sizes = groups.map((g) => g.length)
      expect(Math.max(...sizes)).toBeLessThanOrEqual(size)
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1)
      const all = groups.flat().sort((a, b) => a - b)
      expect(all).toEqual(Array.from({ length: n }, (_, i) => i + 1))
    }
  })

  it('is deterministic and does not depend on input order', () => {
    const pts = randomPoints(60, 3)
    const a = splitIntoClusters(pts, 7)
    const b = splitIntoClusters([...pts].reverse(), 7)
    expect(b).toEqual(a)
  })

  it('keeps separate groups of outlets apart', () => {
    // Three tight groups of 6, 2 km apart from each other: each group must become one cluster.
    const pts: ClusterPoint[] = []
    let id = 1
    for (const [lat, lng] of [[30, 31], [30.02, 31], [30, 31.02]]) {
      for (let i = 0; i < 6; i++) pts.push({ id: id++, lat: lat + (i % 3) * 0.0005, lng: lng + Math.floor(i / 3) * 0.0005 })
    }
    const groups = splitIntoClusters(pts, 6).map((g) => [...g].sort((a, b) => a - b))
    expect(groups.sort((a, b) => a[0] - b[0])).toEqual([[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12], [13, 14, 15, 16, 17, 18]])
  })

  it('makes compact clusters (much tighter than random groups)', () => {
    const pts = randomPoints(210, 9)
    const byId = new Map(pts.map((p) => [p.id, p]))
    const km = (groups: number[][]) => groups.reduce((s, g) => s + clusterPathKm(g.map((i) => byId.get(i)!)), 0)
    const clustered = km(splitIntoClusters(pts, 7))
    const random = km(Array.from({ length: 30 }, (_, i) => pts.slice(i * 7, i * 7 + 7).map((p) => p.id)))
    expect(clustered).toBeLessThan(random * 0.4)
  })

  it('handles outlets at the same spot and runs fast on a big territory', () => {
    const same = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, lat: 30, lng: 31 }))
    expect(splitIntoClusters(same, 4).map((g) => g.length).sort()).toEqual([3, 3, 4])
    const t0 = Date.now()
    const groups = splitIntoClusters(randomPoints(3000, 5), 7)
    expect(groups).toHaveLength(Math.ceil(3000 / 7))
    expect(Date.now() - t0).toBeLessThan(8000)
  })

  it('numbers neighbouring clusters one after the other', () => {
    const pts = randomPoints(140, 11)
    const byId = new Map(pts.map((p) => [p.id, p]))
    const mid = (g: number[]) => ({ lat: g.reduce((s, i) => s + byId.get(i)!.lat, 0) / g.length, lng: g.reduce((s, i) => s + byId.get(i)!.lng, 0) / g.length })
    const groups = splitIntoClusters(pts, 7)
    const steps = groups.slice(1).map((g, i) => haversineKm(mid(groups[i]), mid(g)))
    const avg = steps.reduce((s, v) => s + v, 0) / steps.length
    // A chain of neighbours: the average step is far below the territory size (~11 km).
    expect(avg).toBeLessThan(3)
  })
})

describe('outlet clusters', () => {
  it('lists the territories of the active plan with outlet and cluster counts', () => {
    const { db } = setup(40)
    const o = getClusterOverview(db)
    expect(o.territoryPlan?.name).toBe('Cairo 2027')
    const w = o.territories.find((t) => t.code === 'W')!
    expect(w).toMatchObject({ activeCustomers: 40, prospects: 2, clusterCount: 0, clusteredCustomers: 0 })
  })

  it('splits a territory automatically with the size the user chooses', () => {
    const { db, west } = setup(40)
    const res = autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    expect(res).toEqual({ created: 6, clusteredCustomers: 40, removedClusters: 0 })
    const d = getClusterDetail(db, west.id)
    expect(d.editable).toBe(true)
    expect(d.clusters.map((c) => c.code)).toEqual(['C01', 'C02', 'C03', 'C04', 'C05', 'C06'])
    expect(d.clusters.every((c) => c.source === 'auto' && !c.locked && c.outletCount >= 6 && c.outletCount <= 7)).toBe(true)
    // Prospects are listed but not clustered; the inactive outlet is not listed.
    expect(d.customers).toHaveLength(42)
    expect(d.customers.filter((c) => c.clusterId === null).map((c) => c.code).sort()).toEqual(['P1', 'P2'])
    expect(d.clusters[0].straightKm).toBeGreaterThan(0)

    // Another size later: 10 per cluster.
    const redo = autoSplit(db, { territoryId: west.id, targetSize: 10, mode: 'redo', includeProspects: true })
    expect(redo).toEqual({ created: 5, clusteredCustomers: 42, removedClusters: 6 })
    expect(getClusterDetail(db, west.id).clusters.map((c) => c.outletCount)).toEqual([9, 9, 8, 8, 8].map(() => expect.any(Number)))
    expect(getClusterDetail(db, west.id).clusters.every((c) => c.outletCount >= 8 && c.outletCount <= 9)).toBe(true)
    expect(getClusterOverview(db).territories.find((t) => t.code === 'W')).toMatchObject({ clusterCount: 5, clusteredCustomers: 42 })
  })

  it('fills only outlets that are not in a cluster yet, without touching existing clusters', () => {
    const { db, west, ids } = setup(40)
    const manual = createCluster(db, { territoryId: west.id, customerIds: ids.slice(0, 3), name: 'Main street' })
    expect(manual.code).toBe('C01')
    const res = autoSplit(db, { territoryId: west.id, targetSize: 6, mode: 'unclustered', includeProspects: false })
    expect(res.created).toBe(Math.ceil(37 / 6))
    const d = getClusterDetail(db, west.id)
    const first = d.clusters.find((c) => c.code === 'C01')!
    expect(first).toMatchObject({ name: 'Main street', source: 'manual', locked: true, outletCount: 3 })
    expect(d.clusters.map((c) => c.code).slice(0, 3)).toEqual(['C01', 'C02', 'C03'])
  })

  it('redo keeps locked clusters and their outlets', () => {
    const { db, west, ids } = setup(40)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const d0 = getClusterDetail(db, west.id)
    const keep = d0.clusters[2]
    updateCluster(db, { id: keep.id, locked: true, name: 'Keep me' })
    const keptIds = d0.customers.filter((c) => c.clusterId === keep.id).map((c) => c.id)
    expect(clustersRemovedByRedo(db, west.id)).toBe(5)

    const res = autoSplit(db, { territoryId: west.id, targetSize: 5, mode: 'redo', includeProspects: false })
    expect(res.removedClusters).toBe(5)
    const d = getClusterDetail(db, west.id)
    const kept = d.clusters.find((c) => c.id === keep.id)!
    expect(kept).toMatchObject({ code: keep.code, name: 'Keep me', locked: true })
    expect(d.customers.filter((c) => c.clusterId === keep.id).map((c) => c.id)).toEqual(keptIds)
    expect(d.customers.filter((c) => c.status === 'active' && c.clusterId === null)).toHaveLength(0)
    expect(new Set(d.clusters.map((c) => c.code)).size).toBe(d.clusters.length)
    expect(ids.length).toBe(40)
  })

  it('moves, removes and groups outlets by hand', () => {
    const { db, west, ids, prospects } = setup(40)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const d0 = getClusterDetail(db, west.id)
    const [a, b] = d0.clusters
    const fromA = d0.customers.filter((c) => c.clusterId === a.id).map((c) => c.id)

    moveToCluster(db, { clusterId: b.id, customerIds: [fromA[0], prospects[0]] })
    let d = getClusterDetail(db, west.id)
    expect(d.customers.find((c) => c.id === fromA[0])!.clusterId).toBe(b.id)
    expect(d.customers.find((c) => c.id === prospects[0])!.clusterId).toBe(b.id)
    expect(d.clusters.find((c) => c.id === a.id)!.outletCount).toBe(a.outletCount - 1)

    expect(removeFromClusters(db, { territoryId: west.id, customerIds: [fromA[1], fromA[1]] })).toEqual({ removed: 1 })
    d = getClusterDetail(db, west.id)
    expect(d.customers.find((c) => c.id === fromA[1])!.clusterId).toBeNull()

    const created = createCluster(db, { territoryId: west.id, customerIds: [fromA[2], fromA[3]], name: null })
    expect(created.code).toBe('C07')
    d = getClusterDetail(db, west.id)
    expect(d.clusters.find((c) => c.id === created.id)).toMatchObject({ outletCount: 2, source: 'manual', locked: true })

    // Outlets of another territory or inactive outlets cannot be grouped here.
    const elsewhere = insertCustomer(db, { code: 'E1', lat: 30.05, lng: 31.15 })
    expect(() => createCluster(db, { territoryId: west.id, customerIds: [elsewhere], name: null })).toThrow(/not in this territory/)

    // Deleting a cluster frees its outlets.
    expect(deleteCluster(db, created.id)).toEqual({ releasedCustomers: 2 })
    d = getClusterDetail(db, west.id)
    expect(d.clusters.some((c) => c.id === created.id)).toBe(false)
    expect(d.customers.filter((c) => [fromA[2], fromA[3]].includes(c.id)).every((c) => c.clusterId === null)).toBe(true)
    expect(ids).toHaveLength(40)
  })

  it('keeps outlets that left the territory in their cluster, flagged, until removed', () => {
    const { db, west } = setup(14)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const d0 = getClusterDetail(db, west.id)
    const victim = d0.customers.find((c) => c.clusterId !== null)!
    db.prepare(`UPDATE customers SET status = 'closed' WHERE id = ?`).run(victim.id)
    const d = getClusterDetail(db, west.id)
    expect(d.customers.find((c) => c.id === victim.id)).toMatchObject({ inScope: false, clusterId: victim.clusterId })
    expect(() => moveToCluster(db, { clusterId: d.clusters[1].id, customerIds: [victim.id] })).toThrow(/not in this territory/)
    expect(removeFromClusters(db, { territoryId: west.id, customerIds: [victim.id] }).removed).toBe(1)
  })

  it('keeps clusters of a replaced territory plan as read-only history and copies them into the new version', () => {
    const { db, plan, west } = setup(28)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const first = getClusterDetail(db, west.id).clusters[0]
    updateCluster(db, { id: first.id, name: 'Downtown', locked: true, color: '#123456' })

    const v2 = createPlanVersion(db, plan.id)
    activatePlan(db, v2.id)
    const newWest = listTerritories(db, v2.id).find((t) => t.code === 'W')!

    // Old territory: read-only.
    const old = getClusterDetail(db, west.id)
    expect(old.editable).toBe(false)
    expect(old.clusters).toHaveLength(4)
    expect(() => updateCluster(db, { id: first.id, name: 'x' })).toThrow(/read-only/)
    expect(() => db.prepare('DELETE FROM outlet_clusters WHERE id = ?').run(first.id)).toThrow(/archived/)
    expect(() => db.prepare('UPDATE outlet_clusters SET name = ? WHERE id = ?').run('x', first.id)).toThrow(/archived/)

    // New territory: offers the 4 previous clusters and copies them.
    const fresh = getClusterDetail(db, newWest.id)
    expect(fresh.clusters).toHaveLength(0)
    expect(fresh.previousClusters).toBe(4)
    expect(copyPreviousClusters(db, newWest.id)).toEqual({ created: 4, clusteredCustomers: 28, skippedClusters: 0 })
    const copied = getClusterDetail(db, newWest.id)
    expect(copied.clusters[0]).toMatchObject({ code: 'C01', name: 'Downtown', locked: true, color: '#123456', customColor: true })
    expect(copied.previousClusters).toBe(0)
    expect(() => copyPreviousClusters(db, newWest.id)).toThrow(/already has clusters/)
  })

  it('refuses clusters for territories outside the active plan, also at database level', () => {
    const { db, west, east } = setup(10)
    const draft = createPlan(db, { name: 'Draft', notes: null })
    const t = createTerritory(db, { planId: draft.id, ...attrs('D'), geometry: square(31.0, 30.0) })
    expect(() => autoSplit(db, { territoryId: t.id, targetSize: 5, mode: 'unclustered', includeProspects: false })).toThrow(/active territory plan/)
    expect(() => db.prepare(`INSERT INTO outlet_clusters (territory_id, code, source) VALUES (?, 'Z1', 'manual')`).run(t.id)).toThrow(/active plan/)
    // A member must belong to the cluster's territory.
    const { id } = createCluster(db, { territoryId: west.id, customerIds: [getClusterDetail(db, west.id).customers[0].id], name: null })
    expect(() => db.prepare('INSERT INTO outlet_cluster_members (cluster_id, customer_id, territory_id) VALUES (?, ?, ?)').run(id, 1, east.id)).toThrow(/does not match/)
  })

  it('exports the clusters to Excel in visiting order', () => {
    const { db, west } = setup(20)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const wb = buildClusterWorkbook(getClusterDetail(db, west.id))
    const ws = wb.getWorksheet('Clusters')!
    expect(ws.rowCount).toBe(1 + 22) // 20 clustered + 2 prospects not in a cluster
    expect(ws.getRow(2).getCell(1).value).toBe('C01')
    expect(ws.getRow(2).getCell(3).value).toBe(1)
    expect(wb.getWorksheet('Summary')!.rowCount).toBe(1 + 3)
    expect(String(wb.getWorksheet('About')!.getColumn(2).values.join(' '))).toMatch(/STRAIGHT-LINE/)
  })

  it('validates requests (any size in range, no empty selection)', () => {
    const auto = ipcRequestSchemas[IPC_CHANNELS.clustersAutoSplit]
    expect(auto.safeParse({ territoryId: 1, targetSize: 13, mode: 'redo', includeProspects: false }).success).toBe(true)
    expect(auto.safeParse({ territoryId: 1, targetSize: 1, mode: 'redo', includeProspects: false }).success).toBe(false)
    expect(auto.safeParse({ territoryId: 1, targetSize: 6.5, mode: 'redo', includeProspects: false }).success).toBe(false)
    expect(ipcRequestSchemas[IPC_CHANNELS.clustersCreate].safeParse({ territoryId: 1, customerIds: [] }).success).toBe(false)
    const upd = ipcRequestSchemas[IPC_CHANNELS.clustersUpdate].parse({ id: 1, locked: true })
    expect(upd).toEqual({ id: 1, locked: true })
  })
})

describe('empty clusters after manual changes', () => {
  it('removes clusters left without outlets unless they are locked', () => {
    const { db, west } = setup(14)
    autoSplit(db, { territoryId: west.id, targetSize: 7, mode: 'unclustered', includeProspects: false })
    const [a, b] = getClusterDetail(db, west.id).clusters
    updateCluster(db, { id: b.id, locked: true })
    const ofA = getClusterDetail(db, west.id).customers.filter((c) => c.clusterId === a.id).map((c) => c.id)
    const ofB = getClusterDetail(db, west.id).customers.filter((c) => c.clusterId === b.id).map((c) => c.id)
    // All of B into a new cluster: B is locked, so it stays (empty).
    createCluster(db, { territoryId: west.id, customerIds: ofB, name: null })
    expect(getClusterDetail(db, west.id).clusters.find((k) => k.id === b.id)?.outletCount).toBe(0)
    // All of A removed: A is not locked, so it goes.
    removeFromClusters(db, { territoryId: west.id, customerIds: ofA })
    expect(getClusterDetail(db, west.id).clusters.some((k) => k.id === a.id)).toBe(false)
  })
})
