import { describe, expect, it } from 'vitest'
import type { Feature, Polygon } from 'geojson'
import type { CustomerType, MapPoints } from '../../src/shared/types'
import { buildLegend, CATEGORY_PALETTE, categoryKeys, NEUTRAL } from '../../src/renderer/src/lib/mapColors'
import { buildClusterIndex, countPointsInFeature, pointsAtSameLocation, visibleIndices } from '../../src/renderer/src/lib/mapIndex'
import { attributionHtml, isPublicOsmTiles } from '../../src/renderer/src/lib/mapText'

function makePoints(n: number, at: (i: number) => [number, number] = (i) => [30 + (i % 100) / 100, 31 + Math.floor(i / 100) / 100]): MapPoints {
  const p: MapPoints = { ids: [], codes: [], names: [], lat: [], lng: [], typeIds: [], classifications: [], statuses: [] }
  for (let i = 0; i < n; i++) {
    const [lat, lng] = at(i)
    p.ids.push(i + 1)
    p.codes.push(`C${i}`)
    p.names.push(`Outlet ${i}`)
    p.lat.push(lat)
    p.lng.push(lng)
    p.typeIds.push((i % 3) + 1)
    p.classifications.push(i % 4 === 3 ? null : (['A', 'B', 'C'] as const)[i % 4])
    p.statuses.push(i % 2 ? 'active' : 'prospect')
  }
  return p
}

const TYPES: CustomerType[] = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, code: `T${i}`, name: `Type ${i + 1}`, sortOrder: (i + 1) * 10, isActive: true }))

describe('map colours and legend', () => {
  it('gives types fixed palette colours by type order, and folds the 9th+ type into neutral', () => {
    const legend = buildLegend(makePoints(6), 'type', TYPES)
    expect(legend[0]).toMatchObject({ key: '1', label: 'Type 1', color: CATEGORY_PALETTE[0], count: 2 })
    expect(legend[8].color).toBe(NEUTRAL)
    expect(legend[9].color).toBe(NEUTRAL)
  })

  it('a filter does not repaint the remaining categories', () => {
    const all = buildLegend(makePoints(6), 'type', TYPES)
    const onlyType3 = makePoints(6)
    onlyType3.typeIds = onlyType3.typeIds.map(() => 3)
    const filtered = buildLegend(onlyType3, 'type', TYPES)
    expect(filtered.find((e) => e.key === '3')?.color).toBe(all.find((e) => e.key === '3')?.color)
  })

  it('classification legend has A/B/C plus "Not classified", with counts', () => {
    const legend = buildLegend(makePoints(8), 'classification', TYPES)
    expect(legend.map((e) => [e.key, e.count])).toEqual([['A', 2], ['B', 2], ['C', 2], ['none', 2]])
    expect(categoryKeys(makePoints(4), 'classification')).toEqual(['A', 'B', 'C', 'none'])
  })

  it('status legend counts every status', () => {
    const legend = buildLegend(makePoints(5), 'status', TYPES)
    expect(legend.find((e) => e.key === 'active')?.count).toBe(2)
    expect(legend.find((e) => e.key === 'prospect')?.count).toBe(3)
    expect(legend.find((e) => e.key === 'closed')?.color).toBe(NEUTRAL)
  })
})

describe('map index', () => {
  it('hides legend categories that are switched off', () => {
    expect(visibleIndices(['A', 'B', 'A', 'none'], new Set(['A']))).toEqual([1, 3])
  })

  it('clusters 10,000 points quickly and splits clusters as you zoom in', () => {
    const points = makePoints(10_000)
    const all = Array.from({ length: 10_000 }, (_, i) => i)
    const t0 = performance.now()
    const index = buildClusterIndex(points, all)
    expect(performance.now() - t0).toBeLessThan(2000)
    const world: [number, number, number, number] = [-180, -85, 180, 85]
    const atCountry = index.getClusters(world, 6)
    const total = atCountry.reduce((n, c) => n + ((c.properties as { point_count?: number }).point_count ?? 1), 0)
    expect(total).toBe(10_000)
    expect(atCountry.length).toBeLessThan(50)
    expect(index.getClusters(world, 16)).toHaveLength(10_000)
  })

  it('finds customers sharing exactly the same location', () => {
    const points = makePoints(4, (i) => (i < 3 ? [30, 31] : [30.5, 31]))
    expect(pointsAtSameLocation(points, 1)).toEqual([0, 1, 2])
    expect(pointsAtSameLocation(points, 3)).toEqual([3])
  })

  it('counts shown customers inside a boundary polygon (Turf point-in-polygon)', () => {
    const points = makePoints(4, (i) => [[30.05, 31.05], [30.5, 31.5], [30.09, 31.01], [29, 29]][i] as [number, number])
    const square: Feature<Polygon> = {
      type: 'Feature', properties: {},
      geometry: { type: 'Polygon', coordinates: [[[31, 30], [31.1, 30], [31.1, 30.1], [31, 30.1], [31, 30]]] }
    }
    expect(countPointsInFeature(points, [0, 1, 2, 3], square)).toBe(2)
    expect(countPointsInFeature(points, [1, 2, 3], square)).toBe(1)
  })
})

describe('map text helpers', () => {
  it('shows attribution as text (no HTML injection) and keeps ©', () => {
    expect(attributionHtml('&copy; OpenStreetMap contributors')).toBe('© OpenStreetMap contributors')
    expect(attributionHtml('<img src=x onerror=alert(1)>')).toBe('&lt;img src=x onerror=alert(1)&gt;')
  })

  it('recognises the public OpenStreetMap tile server', () => {
    expect(isPublicOsmTiles('https://tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true)
    expect(isPublicOsmTiles('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png')).toBe(true)
    expect(isPublicOsmTiles('https://tiles.example.com/{z}/{x}/{y}.png')).toBe(false)
  })
})
