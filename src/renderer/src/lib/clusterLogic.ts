/** Small helpers for the Outlet Clusters screen (no React, easy to test). */
import type { ClusterCustomer, ClusterDetail, OutletCluster } from '@shared/types'

export interface LatLng {
  lat: number
  lng: number
}

/** Convex hull of points (monotone chain), counter-clockwise, without repeating the first point. */
export function convexHull<T extends LatLng>(points: T[]): T[] {
  const pts = [...points].sort((a, b) => a.lng - b.lng || a.lat - b.lat)
  if (pts.length < 3) return pts
  const cross = (o: LatLng, a: LatLng, b: LatLng) => (a.lng - o.lng) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lng - o.lng)
  const lower: T[] = []
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop()
    lower.push(p)
  }
  const upper: T[] = []
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop()
    upper.push(p)
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

/** Number of clusters and the sizes the automatic split will make for `n` outlets. */
export function splitPreview(n: number, size: number): { clusters: number; smallest: number; largest: number } {
  if (n <= 0 || size < 1) return { clusters: 0, smallest: 0, largest: 0 }
  const k = Math.ceil(n / size)
  return { clusters: k, smallest: Math.floor(n / k), largest: Math.ceil(n / k) }
}

export interface ClusterStats {
  clusters: number
  inScope: number
  clustered: number
  unclustered: number
  /** Outlets in a cluster that are no longer in the territory. */
  leftTerritory: number
  smallest: number
  largest: number
  average: number
}

export function clusterStats(detail: ClusterDetail): ClusterStats {
  const inScope = detail.customers.filter((c) => c.inScope)
  const sizes = detail.clusters.map((c) => c.outletCount)
  return {
    clusters: detail.clusters.length,
    inScope: inScope.length,
    clustered: inScope.filter((c) => c.clusterId !== null).length,
    unclustered: inScope.filter((c) => c.clusterId === null).length,
    leftTerritory: detail.customers.filter((c) => !c.inScope).length,
    smallest: sizes.length ? Math.min(...sizes) : 0,
    largest: sizes.length ? Math.max(...sizes) : 0,
    average: sizes.length ? Math.round((sizes.reduce((s, v) => s + v, 0) / sizes.length) * 10) / 10 : 0
  }
}

/** Display name of a cluster: "C03 · Downtown" or "C03". */
export function clusterLabel(c: Pick<OutletCluster, 'code' | 'name'>): string {
  return c.name ? `${c.code} · ${c.name}` : c.code
}

/** Customers inside a latitude/longitude box. */
export function customersInBox(customers: ClusterCustomer[], south: number, west: number, north: number, east: number): number[] {
  return customers.filter((c) => c.lat >= south && c.lat <= north && c.lng >= west && c.lng <= east).map((c) => c.id)
}

/** What the selection buttons should say about the selected outlets. */
export function selectionSummary(selected: Set<number>, customers: ClusterCustomer[]): { total: number; inClusters: number; outsideScope: number } {
  let inClusters = 0
  let outsideScope = 0
  for (const c of customers) {
    if (!selected.has(c.id)) continue
    if (c.clusterId !== null) inClusters++
    if (!c.inScope) outsideScope++
  }
  return { total: selected.size, inClusters, outsideScope }
}
