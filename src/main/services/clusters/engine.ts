/**
 * Outlet cluster engine (pure functions, no database): cuts the outlets of a territory into small,
 * compact groups of nearby outlets ("clusters" or "beats") with an even number of outlets each.
 *
 *  1. Count: k = ceil(outlets / target size). Every cluster gets floor(n/k) or ceil(n/k) outlets,
 *     so no cluster is bigger than the target and sizes differ by at most one.
 *  2. Centres: k-means++ seeds with a fixed seed (deterministic), then a few plain k-means rounds.
 *  3. Size-limited assignment: outlets that lose most by not getting their nearest centre choose
 *     first; a full cluster takes no more. Repeated with updated centres until stable.
 *  4. Clean-up: clusters below the minimum size take the cheapest outlets from neighbours; then
 *     outlets are moved or swapped between neighbouring clusters while that makes the clusters
 *     tighter (sum of squared straight-line distances to the cluster middle).
 *  5. Order: clusters are numbered along a nearest-neighbour chain of their middles, so
 *     consecutive numbers are next to each other. Outlets inside a cluster are put in a short
 *     straight-line visiting order (nearest-first + 2-opt, from the route engine).
 *
 * Distances are STRAIGHT-LINE distances on a local flat projection (fine within a territory).
 */
import { haversineKm, routeKm, sequenceStops, type LatLng } from '../routes/engine'

export interface ClusterPoint extends LatLng {
  id: number
}

interface XY {
  x: number
  y: number
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const d2 = (a: XY, b: XY) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2

function project(points: LatLng[]): XY[] {
  const lat0 = points.reduce((s, p) => s + p.lat, 0) / points.length
  const lng0 = points.reduce((s, p) => s + p.lng, 0) / points.length
  const kx = 111.32 * Math.cos((lat0 * Math.PI) / 180)
  return points.map((p) => ({ x: (p.lng - lng0) * kx, y: (p.lat - lat0) * 110.57 }))
}

function centresOf(xy: XY[], assign: Int32Array, k: number, previous: XY[]): XY[] {
  const sx = new Float64Array(k)
  const sy = new Float64Array(k)
  const n = new Int32Array(k)
  for (let i = 0; i < xy.length; i++) {
    const g = assign[i]
    sx[g] += xy[i].x
    sy[g] += xy[i].y
    n[g]++
  }
  return previous.map((c, g) => (n[g] > 0 ? { x: sx[g] / n[g], y: sy[g] / n[g] } : c))
}

/** k-means++ seeding with a fixed seed. */
function seed(xy: XY[], k: number): XY[] {
  const rand = mulberry32(20261215)
  const centres: XY[] = [xy[Math.floor(rand() * xy.length)]]
  const best = xy.map((p) => d2(p, centres[0]))
  while (centres.length < k) {
    const total = best.reduce((s, v) => s + v, 0)
    let pick = 0
    if (total > 0) {
      let r = rand() * total
      for (pick = 0; pick < xy.length - 1; pick++) {
        r -= best[pick]
        if (r <= 0) break
      }
    } else {
      pick = centres.length % xy.length // all points at one spot
    }
    const c = { ...xy[pick] }
    centres.push(c)
    for (let i = 0; i < xy.length; i++) best[i] = Math.min(best[i], d2(xy[i], c))
  }
  return centres
}

/** The `m` nearest centres of a point, nearest first (ties by index). */
function nearestCentres(p: XY, centres: XY[], m: number): { g: number[]; d: number[] } {
  const g: number[] = []
  const d: number[] = []
  for (let c = 0; c < centres.length; c++) {
    const dist = d2(p, centres[c])
    if (g.length === m && dist >= d[m - 1]) continue
    let at = g.length === m ? m - 1 : g.length
    if (g.length < m) {
      g.push(c)
      d.push(dist)
    }
    while (at > 0 && d[at - 1] > dist) {
      g[at] = g[at - 1]
      d[at] = d[at - 1]
      at--
    }
    g[at] = c
    d[at] = dist
  }
  return { g, d }
}

/** Size-limited nearest-centre assignment (regret order). */
function assignWithCapacity(xy: XY[], centres: XY[], hi: number): Int32Array {
  const k = centres.length
  const M = Math.min(k, 12)
  const prefs = xy.map((p, i) => {
    const near = nearestCentres(p, centres, M)
    return { i, order: near.g, regret: near.d.length > 1 ? near.d[1] - near.d[0] : 0 }
  })
  prefs.sort((u, v) => v.regret - u.regret || u.i - v.i)
  const size = new Int32Array(k)
  const assign = new Int32Array(xy.length)
  for (const { i, order } of prefs) {
    let g = order.find((o) => size[o] < hi) ?? -1
    if (g < 0) {
      // All nearby clusters are full: the nearest one with room.
      let best = Infinity
      for (let c = 0; c < k; c++) {
        const dist = d2(xy[i], centres[c])
        if (size[c] < hi && dist < best) {
          best = dist
          g = c
        }
      }
    }
    assign[i] = g
    size[g]++
  }
  return assign
}

/** Makes every cluster at least `lo` outlets by taking the cheapest outlets from clusters above `lo`. */
function fillSmall(xy: XY[], assign: Int32Array, centres: XY[], lo: number): void {
  const k = centres.length
  const size = new Int32Array(k)
  for (const g of assign) size[g]++
  for (;;) {
    let small = -1
    for (let g = 0; g < k; g++) if (size[g] < lo && (small < 0 || size[g] < size[small])) small = g
    if (small < 0) return
    let bestI = -1
    let bestCost = Infinity
    for (let i = 0; i < xy.length; i++) {
      const g = assign[i]
      if (g === small || size[g] <= lo) continue
      const cost = d2(xy[i], centres[small]) - d2(xy[i], centres[g])
      if (cost < bestCost - 1e-12) {
        bestCost = cost
        bestI = i
      }
    }
    if (bestI < 0) return // cannot happen when n >= k * lo
    size[assign[bestI]]--
    assign[bestI] = small
    size[small]++
  }
}

/** Moves and swaps between nearby clusters while the clusters get tighter. Sizes stay within lo..hi. */
function improve(xy: XY[], assign: Int32Array, k: number, lo: number, hi: number, startCentres: XY[]): void {
  const NEAR = Math.min(k - 1, 8)
  let centres = startCentres
  for (let pass = 0; pass < 40; pass++) {
    centres = centresOf(xy, assign, k, centres)
    const members: number[][] = Array.from({ length: k }, () => [])
    xy.forEach((_, i) => members[assign[i]].push(i))
    const near = centres.map((c, g) => nearestCentres(c, centres, NEAR + 1).g.filter((h) => h !== g).slice(0, NEAR))
    let improved = false
    for (let i = 0; i < xy.length; i++) {
      const a = assign[i]
      const p = xy[i]
      const own = d2(p, centres[a])
      for (const b of near[a]) {
        const gain = own - d2(p, centres[b])
        // Move when sizes allow.
        if (gain > 1e-9 && members[a].length > lo && members[b].length < hi) {
          members[a].splice(members[a].indexOf(i), 1)
          members[b].push(i)
          assign[i] = b
          improved = true
          break
        }
        // Otherwise the best swap with an outlet of b.
        let bestJ = -1
        let bestGain = 1e-9
        for (const j of members[b]) {
          const q = xy[j]
          const g = own + d2(q, centres[b]) - d2(p, centres[b]) - d2(q, centres[a])
          if (g > bestGain) {
            bestGain = g
            bestJ = j
          }
        }
        if (bestJ >= 0) {
          members[a][members[a].indexOf(i)] = bestJ
          members[b][members[b].indexOf(bestJ)] = i
          assign[i] = b
          assign[bestJ] = a
          improved = true
          break
        }
      }
    }
    if (!improved) return
  }
}

/** Orders the clusters along a nearest-neighbour chain of their middles (starting at the west-most one). */
function chainOrder(centres: XY[]): number[] {
  const k = centres.length
  if (k === 0) return []
  let start = 0
  for (let g = 1; g < k; g++) if (centres[g].x < centres[start].x - 1e-12) start = g
  const used = new Uint8Array(k)
  const order = [start]
  used[start] = 1
  while (order.length < k) {
    const last = centres[order[order.length - 1]]
    let best = -1
    let bestD = Infinity
    for (let g = 0; g < k; g++) {
      if (used[g]) continue
      const d = d2(last, centres[g])
      if (d < bestD - 1e-12) {
        bestD = d
        best = g
      }
    }
    used[best] = 1
    order.push(best)
  }
  return order
}

/** Puts a cluster's outlets in a short straight-line visiting order. */
export function orderWithinCluster<T extends LatLng>(points: T[]): T[] {
  return sequenceStops(points, null, false).map((i) => points[i])
}

/**
 * Splits points into clusters of at most `targetSize` (sizes as even as possible).
 * Returns the clusters as lists of point ids: clusters in chain order, ids in visiting order.
 * Deterministic: the same input always gives the same clusters.
 */
export function splitIntoClusters(points: ClusterPoint[], targetSize: number): number[][] {
  const n = points.length
  if (n === 0) return []
  const size = Math.max(1, Math.floor(targetSize))
  const k = Math.ceil(n / size)
  const sorted = [...points].sort((a, b) => a.id - b.id)
  if (k === 1) return [orderWithinCluster(sorted).map((p) => p.id)]

  const xy = project(sorted)
  const lo = Math.floor(n / k)
  const hi = Math.ceil(n / k)

  // Plain k-means for good centres, then size-limited rounds.
  let centres = seed(xy, k)
  let assign: Int32Array = new Int32Array(n)
  for (let round = 0; round < 8; round++) {
    for (let i = 0; i < n; i++) {
      let best = 0
      let bestD = Infinity
      for (let g = 0; g < k; g++) {
        const d = d2(xy[i], centres[g])
        if (d < bestD) {
          bestD = d
          best = g
        }
      }
      assign[i] = best
    }
    centres = centresOf(xy, assign, k, centres)
  }
  for (let round = 0; round < 20; round++) {
    const next = assignWithCapacity(xy, centres, hi)
    const changed = next.some((g, i) => g !== assign[i])
    assign = next
    centres = centresOf(xy, assign, k, centres)
    if (!changed) break
  }
  fillSmall(xy, assign, centres, lo)
  improve(xy, assign, k, lo, hi, centres)
  centres = centresOf(xy, assign, k, centres)

  const groups: ClusterPoint[][] = Array.from({ length: k }, () => [])
  for (let i = 0; i < n; i++) groups[assign[i]].push(sorted[i])
  return chainOrder(centres)
    .map((g) => groups[g])
    .filter((g) => g.length > 0)
    .map((g) => orderWithinCluster(g).map((p) => p.id))
}

/** Straight-line km of a short path through the points (no start point, no return). */
export function clusterPathKm(points: LatLng[]): number {
  if (points.length < 2) return 0
  return routeKm(orderWithinCluster(points), null, false)
}

/** Farthest straight-line distance from the middle of the points to one of them, in km. */
export function clusterRadiusKm(points: LatLng[]): number {
  if (points.length < 2) return 0
  const mid = { lat: points.reduce((s, p) => s + p.lat, 0) / points.length, lng: points.reduce((s, p) => s + p.lng, 0) / points.length }
  return points.reduce((m, p) => Math.max(m, haversineKm(mid, p)), 0)
}
