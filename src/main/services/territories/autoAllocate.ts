/**
 * Automatic territory allocation engine (pure functions, no database).
 *
 * Splits outlets into `k` territories of about equal load (outlets, potential or visit
 * workload) that are geographically compact and connected, and draws a shape for each:
 *
 *  1. Outlets at exactly the same coordinates are one "site" (they always stay together).
 *  2. Sites are projected to a flat km grid. Their Delaunay triangulation gives the neighbours
 *     of each site (two sites are neighbours when their Voronoi cells touch).
 *  3. Seeds: weighted k-means++ with a fixed random seed (deterministic).
 *  4. Rounds of capacity-limited nearest-centre assignment (the sites that lose most by not
 *     getting their nearest centre choose first) and centre updates — balanced k-means.
 *  5. Connectivity: a territory split into separate pieces keeps its biggest piece; the other
 *     pieces join the neighbouring territory they share the longest border with.
 *  6. Balance refinement: border sites move from heavier to lighter neighbouring territories
 *     (cheapest move for compactness first) while that reduces the gap, without ever cutting
 *     a territory in two.
 *  7. Shapes: each site's Voronoi cell (clipped to the outlets' area plus a margin) is joined
 *     per territory by cancelling shared edges. Every outlet therefore lies inside its own
 *     territory, and neighbouring territories share borders exactly (no gaps, no overlaps).
 *
 * Distances are STRAIGHT-LINE km. Nothing here estimates road distance or travel time.
 */
import { Delaunay } from 'd3-delaunay'
import type { Position } from 'geojson'
import type { TerritoryGeometry } from '@shared/types'
import { haversineKm } from '../routes/engine'

export interface AllocationPoint {
  id: number
  lat: number
  lng: number
  /** What is balanced (1 per outlet, potential score, or minutes per cycle). May be 0. */
  load: number
}

export interface AutoAllocateOptions {
  territoryCount: number
  /** Allowed deviation from the average load before refinement stops (0.05 = ±5 %). */
  tolerance?: number
}

export interface AllocationCluster {
  customerIds: number[]
  load: number
  /** Load-weighted centre. */
  centre: { lat: number; lng: number }
  /** Average and largest straight-line km from the centre to the outlets. */
  meanKm: number
  maxKm: number
  geometry: TerritoryGeometry
}

export interface AutoAllocateResult {
  /** Ordered west → east by centre, then south → north (stable territory numbering). */
  clusters: AllocationCluster[]
  totalLoad: number
  targetLoad: number
}

export class AllocationInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AllocationInputError'
  }
}

interface Site {
  lat: number
  lng: number
  x: number
  y: number
  load: number
  ids: number[]
}

const EPS_LOAD = 1e-6

type XY = [number, number]

// ------------------------------------------------------------------ helpers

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

const weightOf = (s: Site) => (s.load > 0 ? s.load : EPS_LOAD)

function centresOf(sites: Site[], label: Int32Array, k: number, previous?: { x: number; y: number }[]) {
  const sx = new Float64Array(k), sy = new Float64Array(k), sw = new Float64Array(k)
  sites.forEach((s, i) => {
    const w = weightOf(s)
    sx[label[i]] += s.x * w
    sy[label[i]] += s.y * w
    sw[label[i]] += w
  })
  return Array.from({ length: k }, (_, c) => (sw[c] > 0 ? { x: sx[c] / sw[c], y: sy[c] / sw[c] } : (previous?.[c] ?? { x: 0, y: 0 })))
}

function loadsOf(sites: Site[], label: Int32Array, k: number): Float64Array {
  const loads = new Float64Array(k)
  sites.forEach((s, i) => (loads[label[i]] += s.load))
  return loads
}

/** Weighted k-means++ seeding with a fixed seed. */
function seedCentres(sites: Site[], k: number): { x: number; y: number }[] {
  const rand = mulberry32(20261215)
  const n = sites.length
  const d2 = new Float64Array(n).fill(Infinity)
  const chosen = new Set<number>()
  const pick = (weights: (i: number) => number): number => {
    let total = 0
    for (let i = 0; i < n; i++) if (!chosen.has(i)) total += weights(i)
    if (!(total > 0)) {
      for (let i = 0; i < n; i++) if (!chosen.has(i)) return i
    }
    let r = rand() * total
    for (let i = 0; i < n; i++) {
      if (chosen.has(i)) continue
      r -= weights(i)
      if (r <= 0) return i
    }
    for (let i = n - 1; i >= 0; i--) if (!chosen.has(i)) return i
    return 0
  }
  const centres: { x: number; y: number }[] = []
  let next = pick((i) => weightOf(sites[i]))
  while (centres.length < k) {
    chosen.add(next)
    const c = { x: sites[next].x, y: sites[next].y }
    centres.push(c)
    for (let i = 0; i < n; i++) d2[i] = Math.min(d2[i], (sites[i].x - c.x) ** 2 + (sites[i].y - c.y) ** 2)
    if (centres.length < k) next = pick((i) => weightOf(sites[i]) * d2[i])
  }
  return centres
}

/** One round of capacity-limited nearest-centre assignment. Returns true when a label changed. */
function capacityAssign(sites: Site[], centres: { x: number; y: number }[], capacity: number, label: Int32Array): boolean {
  const n = sites.length
  const k = centres.length
  const m = Math.min(k, 16)
  const near: Int32Array[] = new Array(n)
  const regret = new Float64Array(n)
  const dist = new Float64Array(k)
  for (let i = 0; i < n; i++) {
    const s = sites[i]
    for (let c = 0; c < k; c++) dist[c] = Math.hypot(s.x - centres[c].x, s.y - centres[c].y)
    // m nearest centres (insertion into a short sorted list; ties by index).
    const best: number[] = []
    for (let c = 0; c < k; c++) {
      if (best.length === m && dist[c] >= dist[best[m - 1]]) continue
      let j = best.length < m ? best.length : m - 1
      if (best.length < m) best.push(c)
      while (j > 0 && dist[best[j - 1]] > dist[c]) {
        best[j] = best[j - 1]
        j--
      }
      best[j] = c
    }
    near[i] = Int32Array.from(best)
    regret[i] = best.length > 1 ? dist[best[1]] - dist[best[0]] : 0
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => regret[b] - regret[a] || a - b)
  const loads = new Float64Array(k)
  let changed = false
  for (const i of order) {
    const s = sites[i]
    let choice = -1
    for (const c of near[i]) {
      if (loads[c] + s.load <= capacity) {
        choice = c
        break
      }
    }
    if (choice < 0) {
      choice = 0
      for (let c = 1; c < k; c++) if (loads[c] < loads[choice]) choice = c
    }
    loads[choice] += s.load
    if (label[i] !== choice) {
      label[i] = choice
      changed = true
    }
  }
  return changed
}

const qkm = (v: number) => Math.round(v * 1e6) / 1e6 // 1 mm in km
const vkey = (p: XY) => `${qkm(p[0])},${qkm(p[1])}`

/**
 * Neighbours: sites whose clipped Voronoi cells share a border of positive length. (Delaunay
 * neighbours can touch only at a point, or outside the clipped area, which would not make a
 * territory one connected shape.)
 */
function adjacency(cells: (XY[] | null)[]): number[][] {
  const owner = new Map<string, number>()
  const adj: Set<number>[] = cells.map(() => new Set<number>())
  cells.forEach((cell, i) => {
    if (!cell) return
    for (let j = 0; j < cell.length - 1; j++) {
      const a = vkey(cell[j])
      const b = vkey(cell[j + 1])
      if (a === b) continue
      const edge = a < b ? `${a}|${b}` : `${b}|${a}`
      const other = owner.get(edge)
      if (other === undefined) owner.set(edge, i)
      else if (other !== i) {
        adj[i].add(other)
        adj[other].add(i)
      }
    }
  })
  return adj.map((s) => [...s].sort((a, b) => a - b))
}

/** Connected pieces of one territory (over Delaunay neighbours), each a list of site indexes. */
function components(members: number[], label: Int32Array, adj: number[][], c: number): number[][] {
  const seen = new Set<number>()
  const out: number[][] = []
  for (const start of members) {
    if (seen.has(start)) continue
    const comp: number[] = []
    const stack = [start]
    seen.add(start)
    while (stack.length) {
      const i = stack.pop()!
      comp.push(i)
      for (const j of adj[i]) {
        if (label[j] === c && !seen.has(j)) {
          seen.add(j)
          stack.push(j)
        }
      }
    }
    out.push(comp)
  }
  return out
}

function membersByCluster(label: Int32Array, k: number): number[][] {
  const m: number[][] = Array.from({ length: k }, () => [])
  label.forEach((c, i) => m[c].push(i))
  return m
}

/** Makes every territory one connected piece. */
function enforceContiguity(sites: Site[], label: Int32Array, adj: number[][], k: number): void {
  for (let iter = 0; iter < 20; iter++) {
    let changed = false
    const members = membersByCluster(label, k)
    for (let c = 0; c < k; c++) {
      const comps = components(members[c], label, adj, c)
      if (comps.length <= 1) continue
      const loadOf = (comp: number[]) => comp.reduce((s, i) => s + sites[i].load, 0)
      comps.sort((a, b) => loadOf(b) - loadOf(a) || b.length - a.length || Math.min(...a) - Math.min(...b))
      const loads = loadsOf(sites, label, k)
      for (const comp of comps.slice(1)) {
        const borders = new Map<number, number>()
        for (const i of comp) for (const j of adj[i]) if (label[j] !== c) borders.set(label[j], (borders.get(label[j]) ?? 0) + 1)
        if (borders.size === 0) continue
        let target = -1
        for (const [d, count] of borders) {
          if (target < 0 || count > borders.get(target)! || (count === borders.get(target)! && (loads[d] < loads[target] || (loads[d] === loads[target] && d < target)))) {
            target = d
          }
        }
        for (const i of comp) label[i] = target
        changed = true
      }
    }
    if (!changed) return
  }
}

/** True when removing site `i` from territory `c` leaves the rest of `c` connected. */
function staysConnected(i: number, c: number, size: number, label: Int32Array, adj: number[][]): boolean {
  const same = adj[i].filter((j) => label[j] === c)
  if (same.length <= 1) return true
  const seen = new Set<number>([i, same[0]])
  const stack = [same[0]]
  let reached = 1
  while (stack.length) {
    const a = stack.pop()!
    for (const b of adj[a]) {
      if (label[b] === c && !seen.has(b)) {
        seen.add(b)
        reached++
        stack.push(b)
      }
    }
  }
  return reached === size - 1
}

/** Moves border sites from heavier to lighter neighbouring territories while it helps. */
function refineBalance(sites: Site[], label: Int32Array, adj: number[][], k: number, target: number, tolerance: number): void {
  const hi = target * (1 + tolerance)
  const lo = target * (1 - tolerance)
  for (let pass = 0; pass < 200; pass++) {
    const loads = loadsOf(sites, label, k)
    let worst = 0
    for (let c = 0; c < k; c++) worst = Math.max(worst, Math.abs(loads[c] - target))
    if (worst <= target * tolerance) return
    const sizes = new Int32Array(k)
    label.forEach((c) => sizes[c]++)
    const centres = centresOf(sites, label, k)
    const moves: { i: number; to: number; cost: number }[] = []
    for (let i = 0; i < sites.length; i++) {
      const from = label[i]
      const seen = new Set<number>()
      for (const j of adj[i]) {
        const to = label[j]
        if (to === from || seen.has(to)) continue
        seen.add(to)
        if (!(loads[from] > hi || loads[to] < lo)) continue
        if (!(loads[from] - loads[to] > sites[i].load) || sites[i].load <= 0) continue
        const s = sites[i]
        const cost = Math.hypot(s.x - centres[to].x, s.y - centres[to].y) - Math.hypot(s.x - centres[from].x, s.y - centres[from].y)
        moves.push({ i, to, cost })
      }
    }
    if (moves.length === 0) return
    moves.sort((a, b) => a.cost - b.cost || a.i - b.i || a.to - b.to)
    let moved = 0
    const touched = new Set<number>()
    for (const mv of moves) {
      const from = label[mv.i]
      if (touched.has(mv.i)) continue
      if (!(loads[from] > hi || loads[mv.to] < lo)) continue
      if (!(loads[from] - loads[mv.to] > sites[mv.i].load)) continue
      if (!adj[mv.i].some((j) => label[j] === mv.to)) continue
      if (sizes[from] <= 1 || !staysConnected(mv.i, from, sizes[from], label, adj)) continue
      label[mv.i] = mv.to
      loads[from] -= sites[mv.i].load
      loads[mv.to] += sites[mv.i].load
      sizes[from]--
      sizes[mv.to]++
      touched.add(mv.i)
      moved++
      // Limit moves per pass so centres stay meaningful.
      if (moved >= Math.max(10, Math.ceil(sites.length / 20))) break
    }
    if (moved === 0) return
  }
}

// ------------------------------------------------------------------ shapes

function signedArea(ring: XY[]): number {
  let a = 0
  for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
  return a / 2
}

function pointInRing(p: XY, ring: XY[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** Removes vertices that lie on a straight line between their neighbours. Ring is closed. */
function dropCollinear(ring: XY[]): XY[] {
  const open = ring.slice(0, -1)
  if (open.length <= 3) return ring
  const out: XY[] = []
  for (let i = 0; i < open.length; i++) {
    const a = open[(i - 1 + open.length) % open.length]
    const b = open[i]
    const c = open[(i + 1) % open.length]
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    const scale = Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1])
    if (Math.abs(cross) > 1e-12 * Math.max(scale, 1e-18)) out.push(b)
  }
  if (out.length < 3) return ring
  return [...out, out[0]]
}

/** Joins Voronoi cells of one territory into rings (outer rings counter-clockwise, holes clockwise). */
function ringsFromCells(cells: XY[][]): XY[][] {
  const q = qkm
  const key = (p: XY) => `${p[0]},${p[1]}`
  const edges = new Map<string, { a: XY; b: XY }>()
  for (const cell of cells) {
    let ring = cell.map((p) => [q(p[0]), q(p[1])] as XY)
    if (signedArea(ring) < 0) ring = ring.reverse()
    for (let j = 0; j < ring.length - 1; j++) {
      const a = ring[j]
      const b = ring[j + 1]
      const ka = key(a)
      const kb = key(b)
      if (ka === kb) continue
      const reverse = `${kb}>${ka}`
      if (edges.has(reverse)) edges.delete(reverse)
      else edges.set(`${ka}>${kb}`, { a, b })
    }
  }
  const outgoing = new Map<string, { k: string; a: XY; b: XY }[]>()
  for (const [k, e] of edges) {
    const ka = key(e.a)
    const list = outgoing.get(ka)
    if (list) list.push({ k, ...e })
    else outgoing.set(ka, [{ k, ...e }])
  }
  const used = new Set<string>()
  const rings: XY[][] = []
  for (const [k0, e0] of edges) {
    if (used.has(k0)) continue
    used.add(k0)
    const startKey = key(e0.a)
    const ring: XY[] = [e0.a]
    let cur = e0
    for (let guard = 0; guard <= edges.size; guard++) {
      ring.push(cur.b)
      const kb = key(cur.b)
      if (kb === startKey) break
      const options = (outgoing.get(kb) ?? []).filter((o) => !used.has(o.k))
      if (options.length === 0) break
      let next = options[0]
      if (options.length > 1) {
        // Interior is on the left: take the left-most turn so touching pieces stay separate rings.
        const dx = cur.b[0] - cur.a[0]
        const dy = cur.b[1] - cur.a[1]
        let bestTurn = -Infinity
        for (const o of options) {
          const ox = o.b[0] - o.a[0]
          const oy = o.b[1] - o.a[1]
          const turn = Math.atan2(dx * oy - dy * ox, dx * ox + dy * oy)
          if (turn > bestTurn) {
            bestTurn = turn
            next = o
          }
        }
      }
      used.add(next.k)
      cur = next
    }
    if (ring.length >= 4 && key(ring[ring.length - 1]) === startKey) rings.push(dropCollinear(ring))
  }
  return rings
}

function toGeometry(rings: XY[][], unproject: (p: XY) => Position): TerritoryGeometry {
  const outers = rings.filter((r) => signedArea(r) > 0).sort((a, b) => signedArea(b) - signedArea(a))
  const holes = rings.filter((r) => signedArea(r) < 0)
  const polys: XY[][][] = outers.map((o) => [o])
  for (const h of holes) {
    // A point just to the right of the hole's first edge lies inside the hole, so inside its outer ring.
    const [a, b] = h
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    const probe: XY = [(a[0] + b[0]) / 2 + ((b[1] - a[1]) / len) * 1e-4, (a[1] + b[1]) / 2 - ((b[0] - a[0]) / len) * 1e-4]
    let owner = -1
    for (let i = 0; i < outers.length; i++) {
      if (pointInRing(probe, outers[i]) && (owner < 0 || signedArea(outers[i]) < signedArea(outers[owner]))) owner = i
    }
    if (owner >= 0) polys[owner].push(h)
  }
  const coords = polys.map((p) => p.map((r) => r.map(unproject)))
  return coords.length === 1 ? { type: 'Polygon', coordinates: coords[0] } : { type: 'MultiPolygon', coordinates: coords }
}

// ------------------------------------------------------------------ main entry

export function autoAllocate(points: AllocationPoint[], options: AutoAllocateOptions): AutoAllocateResult {
  const k = Math.floor(options.territoryCount)
  const tolerance = options.tolerance ?? 0.05
  if (!(k >= 1)) throw new AllocationInputError('Choose at least one territory.')

  // 1. Sites: one per distinct location.
  const byKey = new Map<string, Site>()
  for (const p of [...points].sort((a, b) => a.id - b.id)) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue
    const keyStr = `${p.lat},${p.lng}`
    let s = byKey.get(keyStr)
    if (!s) {
      s = { lat: p.lat, lng: p.lng, x: 0, y: 0, load: 0, ids: [] }
      byKey.set(keyStr, s)
    }
    s.ids.push(p.id)
    s.load += Math.max(0, p.load)
  }
  const sites = [...byKey.values()]
  const n = sites.length
  if (n < k) {
    throw new AllocationInputError(
      `There are ${n.toLocaleString('en-US')} distinct outlet locations, fewer than the ${k} territories asked for. Choose fewer territories.`
    )
  }
  const totalLoad = sites.reduce((s, x) => s + x.load, 0)
  if (!(totalLoad > 0)) throw new AllocationInputError('Nothing to balance: every outlet in scope has a load of 0. Choose another balance option.')
  const target = totalLoad / k

  // 2. Projection to a flat km grid (affine in lat/lng, so straight edges stay straight).
  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity
  for (const s of sites) {
    minLat = Math.min(minLat, s.lat)
    maxLat = Math.max(maxLat, s.lat)
    minLng = Math.min(minLng, s.lng)
    maxLng = Math.max(maxLng, s.lng)
  }
  const ref = { lat: (minLat + maxLat) / 2, lng: (minLng + maxLng) / 2 }
  const kx = 111.32 * Math.cos((ref.lat * Math.PI) / 180)
  const ky = 110.57
  for (const s of sites) {
    s.x = (s.lng - ref.lng) * kx
    s.y = (s.lat - ref.lat) * ky
  }
  const round8 = (v: number) => Math.round(v * 1e8) / 1e8
  const unproject = (p: XY): Position => [round8(p[0] / kx + ref.lng), round8(p[1] / ky + ref.lat)]

  // Voronoi cells, clipped to the outlets' area plus a margin.
  const delaunay = Delaunay.from(sites, (s) => s.x, (s) => s.y)
  const spanX = (maxLng - minLng) * kx
  const spanY = (maxLat - minLat) * ky
  const margin = Math.max(2, 0.03 * Math.max(spanX, spanY))
  const bounds: [number, number, number, number] = [-spanX / 2 - margin, -spanY / 2 - margin, spanX / 2 + margin, spanY / 2 + margin]
  const voronoi = delaunay.voronoi(bounds)
  const cells: (XY[] | null)[] = sites.map((_, i) => (voronoi.cellPolygon(i) as XY[] | null) ?? null)
  const adj = adjacency(cells)

  const label = new Int32Array(n)
  if (k > 1) {
    // 3–4. Balanced k-means.
    const biggest = sites.reduce((m, s) => Math.max(m, s.load), 0)
    const capacity = Math.max(target * (1 + tolerance / 2), target + biggest)
    let centres = seedCentres(sites, k)
    for (let round = 0; round < 40; round++) {
      const changed = capacityAssign(sites, centres, capacity, label)
      centres = centresOf(sites, label, k, centres)
      if (!changed && round > 0) break
    }
    // 5–6. Connected, then balanced again; connectivity is re-checked at the end.
    enforceContiguity(sites, label, adj, k)
    refineBalance(sites, label, adj, k, target, tolerance)
    enforceContiguity(sites, label, adj, k)
  }

  // 7. Shapes.
  const cellsByCluster: XY[][][] = Array.from({ length: k }, () => [])
  cells.forEach((cell, i) => {
    if (cell) cellsByCluster[label[i]].push(cell)
  })

  const members = membersByCluster(label, k)
  const clusters: AllocationCluster[] = members.map((idx, c) => {
    let w = 0, lat = 0, lng = 0, load = 0
    const ids: number[] = []
    for (const i of idx) {
      const s = sites[i]
      const wt = weightOf(s)
      lat += s.lat * wt
      lng += s.lng * wt
      w += wt
      load += s.load
      ids.push(...s.ids)
    }
    const centre = w > 0 ? { lat: lat / w, lng: lng / w } : { lat: ref.lat, lng: ref.lng }
    let sum = 0, max = 0, count = 0
    for (const i of idx) {
      const d = haversineKm(centre, sites[i])
      sum += d * sites[i].ids.length
      count += sites[i].ids.length
      max = Math.max(max, d)
    }
    return {
      customerIds: ids.sort((a, b) => a - b),
      load,
      centre,
      meanKm: count ? sum / count : 0,
      maxKm: max,
      geometry: toGeometry(ringsFromCells(cellsByCluster[c]), unproject)
    }
  })

  clusters.sort((a, b) => a.centre.lng - b.centre.lng || a.centre.lat - b.centre.lat)
  return { clusters, totalLoad, targetLoad: target }
}
