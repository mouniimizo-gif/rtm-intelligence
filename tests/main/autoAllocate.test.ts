import { describe, expect, it } from 'vitest'
import { autoAllocate, type AllocationPoint } from '../../src/main/services/territories/autoAllocate'
import { findOverlaps, placePoints } from '../../src/main/services/territories/assign'
import { territoryGeometrySchema } from '../../src/shared/territorySchema'

/** Deterministic pseudo-random numbers for test data. */
function rng(seed: number) {
  let a = seed
  return () => {
    a = (a * 1664525 + 1013904223) % 4294967296
    return a / 4294967296
  }
}

/** Outlets around a few town centres (Greater Cairo–like spread), ids from 1. */
function towns(count: number, seed = 1, centres = [[30.05, 31.24], [30.0, 31.4], [30.12, 31.33], [29.98, 31.15], [30.2, 31.2]]): AllocationPoint[] {
  const r = rng(seed)
  return Array.from({ length: count }, (_, i) => {
    const [lat, lng] = centres[i % centres.length]
    return { id: i + 1, lat: lat + (r() - 0.5) * 0.12, lng: lng + (r() - 0.5) * 0.12, load: 1 }
  })
}

function check(points: AllocationPoint[], k: number, tolerance = 0.05) {
  const res = autoAllocate(points, { territoryCount: k, tolerance })
  expect(res.clusters).toHaveLength(k)
  // Every outlet in exactly one cluster.
  const all = res.clusters.flatMap((c) => c.customerIds).sort((a, b) => a - b)
  expect(all).toEqual(points.map((p) => p.id).sort((a, b) => a - b))
  // Shapes are valid and every outlet falls inside its own territory, with no overlaps.
  const shapes = res.clusters.map((c, i) => ({ id: i + 1, geometry: c.geometry }))
  for (const s of shapes) expect(territoryGeometrySchema.safeParse(s.geometry).success).toBe(true)
  const placement = placePoints(shapes, points, new Map())
  const owner = new Map<number, number>()
  res.clusters.forEach((c, i) => c.customerIds.forEach((id) => owner.set(id, i + 1)))
  for (const p of points) {
    const pl = placement.get(p.id)!
    expect(pl.state, `outlet ${p.id}`).toBe('inside')
    expect(pl.territoryId).toBe(owner.get(p.id))
  }
  expect(findOverlaps(shapes)).toEqual([])
  return res
}

describe('auto allocation engine', () => {
  it('splits outlets into balanced, connected territories whose shapes contain their own outlets', () => {
    const points = towns(1500)
    const res = check(points, 8)
    const loads = res.clusters.map((c) => c.load)
    expect(Math.max(...loads)).toBeLessThanOrEqual(res.targetLoad * 1.06)
    expect(Math.min(...loads)).toBeGreaterThanOrEqual(res.targetLoad * 0.94)
    // One connected area each.
    for (const c of res.clusters) expect(c.geometry.type).toBe('Polygon')
  })

  it('balances by workload, keeps outlets at the same location together and is deterministic', () => {
    const points = towns(900, 7).map((p, i) => ({ ...p, load: i % 10 === 0 ? 120 : i % 3 === 0 ? 40 : 15 }))
    // Ten outlets in one building.
    for (let i = 0; i < 10; i++) points.push({ id: 5000 + i, lat: 30.05, lng: 31.24, load: 15 })
    const a = check(points, 6, 0.08)
    const b = autoAllocate(points, { territoryCount: 6, tolerance: 0.08 })
    expect(b.clusters.map((c) => c.customerIds)).toEqual(a.clusters.map((c) => c.customerIds))
    const together = a.clusters.filter((c) => c.customerIds.includes(5000))
    expect(together).toHaveLength(1)
    for (let i = 0; i < 10; i++) expect(together[0].customerIds).toContain(5000 + i)
    const loads = a.clusters.map((c) => c.load)
    expect(Math.max(...loads) / Math.min(...loads)).toBeLessThan(1.25)
  })

  it('handles grids (co-circular points), a single territory and tiny inputs', () => {
    const grid: AllocationPoint[] = []
    for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) grid.push({ id: i * 20 + j + 1, lat: 30 + i * 0.01, lng: 31 + j * 0.01, load: 1 })
    const res = check(grid, 4)
    for (const c of res.clusters) expect(c.customerIds).toHaveLength(100)
    check(grid, 1)
    check([{ id: 1, lat: 30, lng: 31, load: 1 }, { id: 2, lat: 30.1, lng: 31.1, load: 1 }], 2)
    check([{ id: 1, lat: 30, lng: 31, load: 1 }, { id: 2, lat: 30, lng: 31.1, load: 1 }, { id: 3, lat: 30, lng: 31.2, load: 1 }], 3)
  })

  it('refuses more territories than locations and inputs with nothing to balance', () => {
    expect(() => autoAllocate([{ id: 1, lat: 30, lng: 31, load: 1 }, { id: 2, lat: 30, lng: 31, load: 1 }], { territoryCount: 2 })).toThrow('fewer than')
    expect(() => autoAllocate(towns(10).map((p) => ({ ...p, load: 0 })), { territoryCount: 2 })).toThrow('Nothing to balance')
  })

  it('reports straight-line spread and allocates 10,000 outlets quickly', () => {
    const points = towns(10_000, 3, [[30.05, 31.24], [31.2, 29.92], [27.18, 31.18], [30.6, 32.27], [29.3, 30.84]])
    const t0 = performance.now()
    const res = autoAllocate(points, { territoryCount: 40 })
    const ms = performance.now() - t0
    expect(ms).toBeLessThan(15_000)
    const loads = res.clusters.map((c) => c.load)
    expect(Math.max(...loads)).toBeLessThanOrEqual(res.targetLoad * 1.06)
    for (const c of res.clusters) {
      expect(c.meanKm).toBeGreaterThan(0)
      expect(c.maxKm).toBeGreaterThanOrEqual(c.meanKm)
    }
    console.log(`10k outlets / 40 territories: ${Math.round(ms)} ms`)
  }, 30_000)
})
