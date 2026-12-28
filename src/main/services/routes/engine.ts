/**
 * Journey plan engine (pure functions, no database): builds a 4-week visit plan for one
 * salesman from the customers of a territory.
 *
 *  1. Beats: customers are split into one geographic area per working day ("beat"), with
 *     about the same workload each (visit minutes × visits per week). A sweep around the centre
 *     gives the first split; a few rounds of capacity-limited nearest-centre moves make the
 *     areas compact. Neighbouring beats get neighbouring days.
 *  2. Weeks: weekly customers are visited every week on their beat day. Customers visited every
 *     2 weeks are split into two equal-workload halves of the beat (weeks 1+3, weeks 2+4), and
 *     customers visited every 4 weeks into four quarters (one per week), so every week of a day
 *     has about the same work and each week's route stays compact.
 *     Customers visited 2–3 times a week also get visits on days spread across the week.
 *  3. Order: each day's visits are ordered nearest-first from the start point (or from the edge of
 *     the day's area), then improved with 2-opt (reversing parts of the route while that shortens it).
 *
 * Distances here are STRAIGHT-LINE (great-circle) distances; only sequenceByMatrix() uses road km,
 * from the table services/roads passes in. Nothing here says anything about travel time.
 */
import { ROUTE_CYCLE_WEEKS } from '@shared/constants'

export interface LatLng {
  lat: number
  lng: number
}

export interface EngineCustomer extends LatLng {
  id: number
  /** Visits per 4-week cycle: 0, 1, 2, 4, 8 or 12. */
  frequency: number
  /** Minutes per visit. */
  minutes: number
  /** Outlet cluster the customer belongs to (used when `keepGroupsTogether` is set). */
  group?: number | null
}

export interface EngineOptions {
  /** Working days in week order (JavaScript day numbers). */
  workingDays: number[]
  start: LatLng | null
  returnToStart: boolean
  /**
   * Keep customers with the same `group` on one beat day. A group bigger than one day's limits
   * is cut into parts that go to consecutive days.
   */
  keepGroupsTogether?: boolean
  /** Limits of one day, used to decide when a group is too big: visits and visit minutes. */
  dayLimits?: { maxVisits: number; maxMinutes: number }
}

export interface PlannedVisit {
  customerId: number
  week: number
  weekday: number
  sequence: number
}

const EARTH_RADIUS_KM = 6371.0088

/** Great-circle (straight-line) distance in km. */
export function haversineKm(a: LatLng, b: LatLng): number {
  const toRad = Math.PI / 180
  const dLat = (b.lat - a.lat) * toRad
  const dLng = (b.lng - a.lng) * toRad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toRad) * Math.cos(b.lat * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Straight-line length of a day's route in km, from/to the start point when given. */
export function routeKm(stops: LatLng[], start: LatLng | null, returnToStart: boolean): number {
  if (stops.length === 0) return 0
  let km = start ? haversineKm(start, stops[0]) : 0
  for (let i = 1; i < stops.length; i++) km += haversineKm(stops[i - 1], stops[i])
  if (start && returnToStart) km += haversineKm(stops[stops.length - 1], start)
  return km
}

// ------------------------------------------------------------------ geometry helpers

interface Pt {
  index: number
  x: number
  y: number
  load: number
  /** Stays in the group the sweep gave it (parts of a split cluster, so they stay on consecutive days). */
  fixed?: boolean
}

/** Local flat projection in km around a reference point (accurate enough within a territory). */
function project(points: LatLng[], ref: LatLng): { x: number; y: number }[] {
  const kx = 111.32 * Math.cos((ref.lat * Math.PI) / 180)
  return points.map((p) => ({ x: (p.lng - ref.lng) * kx, y: (p.lat - ref.lat) * 110.57 }))
}

function centroid(pts: Pt[]): { x: number; y: number } {
  let x = 0, y = 0, w = 0
  for (const p of pts) {
    const weight = p.load > 0 ? p.load : 1
    x += p.x * weight
    y += p.y * weight
    w += weight
  }
  return w > 0 ? { x: x / w, y: y / w } : { x: 0, y: 0 }
}

/**
 * Sorts points by angle around a centre, starting after the widest empty angle so a sector
 * never cuts through the middle of a group of outlets. Ties are broken by index (deterministic).
 */
function sweepOrder(pts: Pt[], centre: { x: number; y: number }): Pt[] {
  const withAngle = pts
    .map((p) => ({ p, a: Math.atan2(p.y - centre.y, p.x - centre.x) }))
    .sort((u, v) => u.a - v.a || u.p.index - v.p.index)
  if (withAngle.length < 3) return withAngle.map((w) => w.p)
  let gapAt = 0
  let gap = withAngle[0].a + 2 * Math.PI - withAngle[withAngle.length - 1].a
  for (let i = 1; i < withAngle.length; i++) {
    const g = withAngle[i].a - withAngle[i - 1].a
    if (g > gap) {
      gap = g
      gapAt = i
    }
  }
  return [...withAngle.slice(gapAt), ...withAngle.slice(0, gapAt)].map((w) => w.p)
}

/** Cuts an ordered list into `k` consecutive groups of about equal load. */
function splitByLoad(ordered: Pt[], k: number): Pt[][] {
  const groups: Pt[][] = Array.from({ length: k }, () => [])
  const total = ordered.reduce((s, p) => s + p.load, 0)
  let acc = 0
  for (const p of ordered) {
    // Put the point in the group its load midpoint falls into.
    const g = total > 0 ? Math.min(k - 1, Math.floor(((acc + p.load / 2) / total) * k)) : 0
    groups[g].push(p)
    acc += p.load
  }
  return groups
}

const dist2 = (a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2

/**
 * Splits points into k compact groups of about equal load: sweep first, then capacity-limited
 * nearest-centre rounds. Groups are returned in angular order around the centre.
 */
export function balancedClusters(pts: Pt[], k: number, centre: { x: number; y: number }): Pt[][] {
  if (k <= 1 || pts.length === 0) return [pts, ...Array.from({ length: Math.max(0, k - 1) }, () => [] as Pt[])]
  let groups = splitByLoad(sweepOrder(pts, centre), k)
  const total = pts.reduce((s, p) => s + p.load, 0)
  const biggest = pts.reduce((m, p) => Math.max(m, p.load), 0)
  const capacity = Math.max((total / k) * 1.06, total / k + biggest)

  for (let round = 0; round < 12; round++) {
    const centres = groups.map((g, i) => (g.length ? centroid(g) : centroid(groups[(i + 1) % k].length ? groups[(i + 1) % k] : pts)))
    const current = new Map<number, number>()
    groups.forEach((g, gi) => g.forEach((p) => current.set(p.index, gi)))
    // Points that lose most by not getting their nearest centre choose first.
    const prefs = pts.map((p) => {
      const order = centres.map((c, gi) => ({ gi, d: dist2(p, c) })).sort((u, v) => u.d - v.d || u.gi - v.gi)
      const regret = order.length > 1 ? order[1].d - order[0].d : 0
      return { p, order, regret }
    })
    // Fixed points keep their group and are placed first; the rest choose by regret.
    prefs.sort((u, v) => Number(Boolean(v.p.fixed)) - Number(Boolean(u.p.fixed)) || v.regret - u.regret || u.p.index - v.p.index)
    const loads = new Array<number>(k).fill(0)
    const next: Pt[][] = Array.from({ length: k }, () => [])
    let changed = false
    for (const { p, order } of prefs) {
      const choice = p.fixed
        ? { gi: current.get(p.index)!, d: 0 }
        : order.find((o) => loads[o.gi] + p.load <= capacity) ?? order.reduce((best, o) => (loads[o.gi] < loads[best.gi] ? o : best))
      next[choice.gi].push(p)
      loads[choice.gi] += p.load
      if (current.get(p.index) !== choice.gi) changed = true
    }
    groups = next
    if (!changed) break
  }

  // Neighbouring areas on neighbouring days: order the groups by the angle of their centre,
  // measured from where the sweep starts (after the widest empty angle).
  const first = sweepOrder(pts, centre)[0]
  const base = Math.atan2(first.y - centre.y, first.x - centre.x)
  const angle = (c: { x: number; y: number }) => {
    let a = Math.atan2(c.y - centre.y, c.x - centre.x) - base
    while (a < 0) a += 2 * Math.PI
    return a
  }
  return groups
    .map((g, i) => ({ g, i, a: g.length ? angle(centroid(g)) : Infinity }))
    .sort((u, v) => u.a - v.a || u.i - v.i)
    .map((x) => x.g.sort((a, b) => a.index - b.index))
}

// ------------------------------------------------------------------ clusters as day blocks

/** Weekly visits on the beat day (2–3 visits a week count once here, like the load). */
const weeklyVisits = (c: EngineCustomer) => Math.min(c.frequency, ROUTE_CYCLE_WEEKS) / ROUTE_CYCLE_WEEKS

/**
 * Beats when groups (outlet clusters) are kept together: each group becomes one unit at its
 * middle; customers without a group are units of their own. A group whose average day would
 * exceed the day limits is cut into the fewest equal parts that fit; the parts sit at the same
 * spot, one after the other in the sweep, and are fixed there, so they land on consecutive days.
 */
function groupedBeats(pts: Pt[], visited: EngineCustomer[], days: number, centre: { x: number; y: number }, limits: { maxVisits: number; maxMinutes: number }): Pt[][] {
  const byGroup = new Map<number, Pt[]>()
  const units: { pt: Pt; members: Pt[] }[] = []
  for (const p of pts) {
    const g = visited[p.index].group
    if (g === null || g === undefined) units.push({ pt: { ...p }, members: [p] })
    else {
      const list = byGroup.get(g)
      if (list) list.push(p)
      else byGroup.set(g, [p])
    }
  }
  for (const g of [...byGroup.keys()].sort((a, b) => a - b)) {
    const members = byGroup.get(g)!
    const mid = centroid(members)
    const load = members.reduce((s, p) => s + p.load, 0)
    const visits = members.reduce((s, p) => s + weeklyVisits(visited[p.index]), 0)
    const parts = Math.max(1, Math.ceil(Math.max(load / Math.max(1, limits.maxMinutes), visits / Math.max(1, limits.maxVisits)) - 1e-9))
    const pieces = parts === 1 ? [members] : splitByLoad(sweepOrder(members, mid), parts).filter((x) => x.length > 0)
    for (const piece of pieces) {
      units.push({ pt: { index: 0, x: mid.x, y: mid.y, load: piece.reduce((s, p) => s + p.load, 0), fixed: pieces.length > 1 }, members: piece })
    }
  }
  // Unit indexes in a stable order (ties in the sweep keep the parts of a group together, in order).
  units.forEach((u, i) => (u.pt.index = i))
  const beats = balancedClusters(units.map((u) => u.pt), days, centre)
  return beats.map((beat) => beat.flatMap((u) => units[u.index].members).sort((a, b) => a.index - b.index))
}

// ------------------------------------------------------------------ sequencing

/**
 * Orders stops into a short route (indexes into `stops`): nearest-first, then 2-opt.
 * With a start point the route begins there (and returns there if `returnToStart`);
 * without one it begins at the stop farthest from the middle of the day's area.
 */
export function sequenceStops(stops: LatLng[], start: LatLng | null, returnToStart: boolean): number[] {
  const n = stops.length
  if (n <= 1) return stops.map((_, i) => i)
  // Node 0 = start point (when given); stops follow.
  const nodes: LatLng[] = start ? [start, ...stops] : stops
  const offset = start ? 1 : 0
  const m = nodes.length
  const d = new Float64Array(m * m)
  for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) d[i * m + j] = d[j * m + i] = haversineKm(nodes[i], nodes[j])
  const dist = (a: number, b: number) => (a < 0 || b < 0 ? 0 : d[a * m + b])

  // Nearest neighbour.
  let first: number
  if (start) first = 0
  else {
    const c = { lat: stops.reduce((s, p) => s + p.lat, 0) / n, lng: stops.reduce((s, p) => s + p.lng, 0) / n }
    first = 0
    let far = -1
    stops.forEach((p, i) => {
      const k = haversineKm(c, p)
      if (k > far + 1e-12) {
        far = k
        first = i
      }
    })
  }
  const used = new Uint8Array(m)
  const tour = [first]
  used[first] = 1
  while (tour.length < m) {
    const last = tour[tour.length - 1]
    let best = -1
    let bestD = Infinity
    for (let j = 0; j < m; j++) {
      if (!used[j] && d[last * m + j] < bestD - 1e-12) {
        bestD = d[last * m + j]
        best = j
      }
    }
    used[best] = 1
    tour.push(best)
  }

  // 2-opt. The start point (position 0) never moves; without a start point both ends are free.
  const closed = Boolean(start && returnToStart)
  const from = start ? 1 : 0
  let improved = true
  for (let pass = 0; improved && pass < 60; pass++) {
    improved = false
    for (let i = from; i < m - 1; i++) {
      for (let j = i + 1; j < m; j++) {
        const prev = i > 0 ? tour[i - 1] : -1
        const next = j < m - 1 ? tour[j + 1] : closed ? 0 : -1
        const delta = dist(prev, tour[j]) + dist(tour[i], next) - dist(prev, tour[i]) - dist(tour[j], next)
        if (delta < -1e-9) {
          for (let a = i, b = j; a < b; a++, b--) [tour[a], tour[b]] = [tour[b], tour[a]]
          improved = true
        }
      }
    }
  }
  return tour.filter((t) => t >= offset).map((t) => t - offset)
}

/**
 * Orders stops using a full distance table (road km), where A→B may differ from B→A.
 * With `hasStart`, row/column 0 is the start point. Returns indexes of the stops (start excluded).
 * Improves both the given order and a nearest-first order (reversing or moving parts of the
 * route) and keeps the shorter, so the result is never longer than the given order.
 */
export function sequenceByMatrix(d: number[][], hasStart: boolean, returnToStart: boolean): number[] {
  const m = d.length
  const from = hasStart ? 1 : 0
  if (m - from <= 1) return Array.from({ length: Math.max(0, m - from) }, (_, i) => i)
  const closed = hasStart && returnToStart
  const length = (t: number[]): number => {
    let s = closed ? d[t[m - 1]][t[0]] : 0
    for (let i = 1; i < m; i++) s += d[t[i - 1]][t[i]]
    return s
  }

  const nearestFirst = (first: number): number[] => {
    const left = new Set(Array.from({ length: m }, (_, i) => i))
    const tour = [first]
    left.delete(first)
    while (left.size) {
      const row = d[tour[tour.length - 1]]
      let best = -1
      for (const j of left) if (best < 0 || row[j] < row[best]) best = j
      tour.push(best)
      left.delete(best)
    }
    return tour
  }

  const improve = (tour: number[]): number[] => {
    const edge = (a: number, b: number): number => (a < 0 || b < 0 ? 0 : d[a][b])
    const at = (t: number[], i: number): number => (i < 0 ? -1 : i < m ? t[i] : closed ? t[0] : -1)
    let t = tour
    for (let pass = 0; pass < 60; pass++) {
      let improved = false
      // Reverse a part: the legs inside it are driven the other way.
      for (let i = from; i < m - 1; i++) {
        let forward = 0
        let backward = 0
        for (let j = i + 1; j < m; j++) {
          forward += d[t[j - 1]][t[j]]
          backward += d[t[j]][t[j - 1]]
          const before = edge(at(t, i - 1), t[i]) + forward + edge(t[j], at(t, j + 1))
          const after = edge(at(t, i - 1), t[j]) + backward + edge(t[i], at(t, j + 1))
          if (after < before - 1e-9) {
            t = [...t.slice(0, i), ...t.slice(i, j + 1).reverse(), ...t.slice(j + 1)]
            improved = true
            forward = 0
            backward = 0
            for (let k = i + 1; k <= j; k++) {
              forward += d[t[k - 1]][t[k]]
              backward += d[t[k]][t[k - 1]]
            }
          }
        }
      }
      // Move 1–3 neighbouring stops elsewhere, same direction.
      for (let size = 1; size <= 3; size++) {
        for (let i = from; i + size <= m; i++) {
          const last = i + size - 1
          const prev = at(t, i - 1)
          const next = at(t, last + 1)
          const gain = edge(prev, t[i]) + edge(t[last], next) - edge(prev, next)
          for (let k = from - 1; k < m; k++) {
            if (k >= i - 1 && k <= last) continue
            const a = at(t, k)
            const b = at(t, k + 1)
            if (edge(a, t[i]) + edge(t[last], b) - edge(a, b) < gain - 1e-9) {
              const part = t.slice(i, i + size)
              const rest = [...t.slice(0, i), ...t.slice(i + size)]
              const pos = k < i ? k + 1 : k + 1 - size
              t = [...rest.slice(0, pos), ...part, ...rest.slice(pos)]
              improved = true
              break
            }
          }
        }
      }
      if (!improved) break
    }
    return t
  }

  const given = Array.from({ length: m }, (_, i) => i)
  const a = improve(given)
  const b = improve(nearestFirst(0))
  return (length(b) < length(a) - 1e-9 ? b : a).filter((x) => x >= from).map((x) => x - from)
}

// ------------------------------------------------------------------ the journey plan

/** Days (indexes into workingDays) for a customer visited `perWeek` times a week whose beat is `primary`. */
export function visitDays(primary: number, perWeek: number, dayCount: number): number[] {
  const out = [primary]
  for (let j = 1; j < perWeek; j++) {
    const dIndex = (primary + Math.round((j * dayCount) / perWeek)) % dayCount
    if (!out.includes(dIndex)) out.push(dIndex)
  }
  return out
}

/** Builds the 4-week journey plan. Customers with frequency 0 get no visits. */
export function buildJourney(customers: EngineCustomer[], options: EngineOptions): PlannedVisit[] {
  const days = options.workingDays
  const D = days.length
  const visited = customers.filter((c) => c.frequency > 0)
  if (visited.length === 0 || D === 0) return []

  const ref = options.start ?? {
    lat: visited.reduce((s, c) => s + c.lat, 0) / visited.length,
    lng: visited.reduce((s, c) => s + c.lng, 0) / visited.length
  }
  const xy = project(visited, ref)
  const pts: Pt[] = visited.map((c, i) => ({
    index: i,
    x: xy[i].x,
    y: xy[i].y,
    // Weekly workload on the beat day (2–3 visits a week count once here; their extra days are spread).
    load: c.minutes * (Math.min(c.frequency, ROUTE_CYCLE_WEEKS) / ROUTE_CYCLE_WEEKS)
  }))
  const centre = options.start ? { x: 0, y: 0 } : centroid(pts)
  const grouped = options.keepGroupsTogether && visited.some((c) => c.group !== null && c.group !== undefined)
  const beats = grouped
    ? groupedBeats(pts, visited, D, centre, options.dayLimits ?? { maxVisits: Infinity, maxMinutes: Infinity })
    : balancedClusters(pts, D, centre)

  // (week, dayIndex) → customer indexes
  const slots = new Map<string, number[]>()
  const add = (week: number, dayIndex: number, ci: number) => {
    const key = `${week}:${dayIndex}`
    const list = slots.get(key)
    if (list) list.push(ci)
    else slots.set(key, [ci])
  }

  beats.forEach((beat, dayIndex) => {
    if (beat.length === 0) return
    const beatCentre = centroid(beat)
    const ordered = sweepOrder(beat, beatCentre)
    const weekly = ordered.filter((p) => visited[p.index].frequency >= 4)
    const fortnightly = ordered.filter((p) => visited[p.index].frequency === 2)
    const monthly = ordered.filter((p) => visited[p.index].frequency === 1)

    for (const p of weekly) {
      const perWeek = visited[p.index].frequency / 4
      for (const di of visitDays(dayIndex, perWeek, D)) for (let w = 1; w <= 4; w++) add(w, di, p.index)
    }
    // Halves: weeks 1 + 3 and weeks 2 + 4. Quarters: q0, q1 (same side as half 0) → weeks 1, 3; q2, q3 → weeks 2, 4.
    splitByLoad(fortnightly, 2).forEach((half, h) => half.forEach((p) => { add(1 + h, dayIndex, p.index); add(3 + h, dayIndex, p.index) }))
    const QUARTER_WEEK = [1, 3, 2, 4]
    splitByLoad(monthly, 4).forEach((q, qi) => q.forEach((p) => add(QUARTER_WEEK[qi], dayIndex, p.index)))
  })

  const visits: PlannedVisit[] = []
  const keys = [...slots.keys()].sort((a, b) => {
    const [wa, da] = a.split(':').map(Number)
    const [wb, db] = b.split(':').map(Number)
    return wa - wb || da - db
  })
  for (const key of keys) {
    const [week, dayIndex] = key.split(':').map(Number)
    const list = slots.get(key)!
    const order = sequenceStops(list.map((ci) => visited[ci]), options.start, options.returnToStart)
    order.forEach((k, s) => visits.push({ customerId: visited[list[k]].id, week, weekday: days[dayIndex], sequence: s + 1 }))
  }
  return visits
}
