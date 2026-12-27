import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Polygon } from 'geojson'
import { activatePlan, createPlan, createTerritory } from '../../src/main/db/repositories/territories'
import { activateRoutePlan, createRoutePlan, getRoutePlanDetail } from '../../src/main/db/repositories/routes'
import { haversineKm, sequenceByMatrix, sequenceStops, type LatLng } from '../../src/main/services/routes/engine'
import { orderByRoads, withRoadKm } from '../../src/main/services/roads/journey'
import { roadsFolder, RoadService, type RoadDistances } from '../../src/main/services/roads/service'
import { exeName } from '../../src/main/services/roads/server'
import { buildRouteWorkbook } from '../../src/main/services/routes/excel'
import { freshDb, insertCustomer, tempDir } from './helpers'

/** Pretend roads: `factor` × straight line, slower one way, and nothing reaches `island`. */
function fakeRoads(over: Partial<RoadDistances> & { island?: LatLng } = {}): RoadDistances {
  const same = (a: LatLng, b?: LatLng) => b !== undefined && a.lat === b.lat && a.lng === b.lng
  const km = (a: LatLng, b: LatLng) => (same(a, over.island) || same(b, over.island) ? null : haversineKm(a, b) * (b.lng > a.lng ? 1.5 : 2))
  return {
    isReady: () => true,
    dataDate: () => '2026-12-23T04:00:58.000Z',
    legs: async (p) => p.slice(1).map((b, i) => km(p[i], b)),
    matrix: async (p) => p.map((a) => p.map((b) => (a === b ? 0 : km(a, b)))),
    ...over
  }
}

function setup(n = 30) {
  const db = freshDb()
  const points: LatLng[] = []
  let s = 5
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < n; i++) {
    const p = { lat: 30.01 + r() * 0.08, lng: 31.01 + r() * 0.08 }
    points.push(p)
    insertCustomer(db, { code: `P${i}`, ...p, classification: 'A' })
  }
  const geometry: Polygon = { type: 'Polygon', coordinates: [[[31, 30], [31.1, 30], [31.1, 30.1], [31, 30.1], [31, 30]]] }
  const plan = createPlan(db, { name: 'P', notes: null })
  const t = createTerritory(db, { planId: plan.id, code: 'W', name: 'West', ownerName: null, color: '#257de0', notes: null, geometry })
  activatePlan(db, plan.id)
  return { db, points, route: createRoutePlan(db, { territoryId: t.id }) }
}

afterEach(() => vi.restoreAllMocks())

describe('sequenceByMatrix', () => {
  const total = (d: number[][], order: number[], closed: boolean) => {
    const t = [0, ...order.map((i) => i + 1)]
    return t.slice(1).reduce((sum, x, i) => sum + d[t[i]][x], 0) + (closed ? d[t[t.length - 1]][0] : 0)
  }

  it('finds the best order on small one-way tables (checked against every order)', () => {
    let s = 11
    const r = () => (s = (s * 16807) % 2147483647) / 2147483647
    const perms = (a: number[]): number[][] => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((p) => [x, ...p])))
    const all = perms([0, 1, 2, 3, 4])
    let extra = 0
    for (let round = 0; round < 40; round++) {
      const d = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => (i === j ? 0 : 1 + r() * 9)))
      const closed = round % 2 === 0
      const order = sequenceByMatrix(d, true, closed)
      expect([...order].sort()).toEqual([0, 1, 2, 3, 4])
      const best = Math.min(...all.map((p) => total(d, p, closed)))
      const got = total(d, order, closed)
      expect(got).toBeLessThanOrEqual(total(d, [0, 1, 2, 3, 4], closed) + 1e-9) // never worse than the given order
      extra += got / best - 1
    }
    expect(extra / 40).toBeLessThan(0.05)
  })

  it('handles empty, single and no-start tables', () => {
    expect(sequenceByMatrix([], false, false)).toEqual([])
    expect(sequenceByMatrix([[0]], true, false)).toEqual([])
    expect(sequenceByMatrix([[0, 1], [1, 0]], true, true)).toEqual([0])
    expect(sequenceByMatrix([[0, 9, 1], [9, 0, 1], [1, 1, 0]], false, false)).toHaveLength(3)
  })
})

describe('road distances in journey plans', () => {
  it('shows road km per day and per visit, and orders visits by road', async () => {
    const { db, route } = setup()
    const roads = fakeRoads()
    const before = await withRoadKm(getRoutePlanDetail(db, route.id), roads)
    expect(before.roads?.dataDate).toContain('2026-12-23')
    expect(before.summary.totalRoadKm!).toBeGreaterThan(before.summary.totalStraightKm * 1.4)
    const straightOrder = before.visits.map((v) => v.customerId)

    await orderByRoads(db, roads, route.id)
    const after = await withRoadKm(getRoutePlanDetail(db, route.id), roads)
    expect(after.summary.totalRoadKm!).toBeLessThanOrEqual(before.summary.totalRoadKm! + 0.5)
    expect([...after.visits.map((v) => v.customerId)].sort()).toEqual([...straightOrder].sort())
    for (const day of after.days) {
      const list = after.visits.filter((v) => v.week === day.week && v.weekday === day.weekday).map((v) => v.sequence)
      expect(list.sort((a, b) => a - b)).toEqual(list.map((_, i) => i + 1))
    }
  })

  it('uses and marks the straight line where no road goes', async () => {
    const { db, points, route } = setup()
    const detail = await withRoadKm(getRoutePlanDetail(db, route.id), fakeRoads({ island: points[3] }))
    expect(detail.roads!.legsWithoutRoad).toBeGreaterThan(0)
    expect(detail.visits.some((v) => v.kmByRoad === false && v.km! > 0)).toBe(true)
    const wb = buildRouteWorkbook(detail)
    expect(wb.getWorksheet('Journey plan')!.getRow(1).values).toContain('Road km from previous stop')
    expect(JSON.stringify(wb.getWorksheet('Journey plan')!.getSheetValues())).toContain('Straight line: no road found')
    expect(wb.getWorksheet('Days')!.getRow(1).values).toContain('Road km')
    expect(JSON.stringify(wb.getWorksheet('About')!.getSheetValues())).toContain('© OpenStreetMap contributors')
  })

  it('keeps the straight-line plan when the engine fails or there are no roads', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { db, route } = setup()
    const plain = getRoutePlanDetail(db, route.id)
    const broken = fakeRoads({ legs: () => Promise.reject(new Error('x')), matrix: () => Promise.reject(new Error('x')) })
    await orderByRoads(db, broken, route.id)
    expect(await withRoadKm(getRoutePlanDetail(db, route.id), broken)).toEqual(plain)
    expect(log).toHaveBeenCalledTimes(2)
    expect((await withRoadKm(plain, fakeRoads({ isReady: () => false }))).roads).toBeNull()
  })

  it('never re-orders an active plan', async () => {
    const { db, route } = setup()
    activateRoutePlan(db, route.id)
    const before = getRoutePlanDetail(db, route.id).visits
    await orderByRoads(db, fakeRoads(), route.id)
    expect(getRoutePlanDetail(db, route.id).visits).toEqual(before)
  })

  it('straight-line sequencing is unchanged', () => {
    const stops = [{ lat: 30, lng: 31.03 }, { lat: 30, lng: 31.01 }, { lat: 30, lng: 31.02 }]
    expect(sequenceStops(stops, { lat: 30, lng: 31 }, false)).toEqual([1, 2, 0])
  })
})

describe('RoadService', () => {
  function engine(): string {
    const dir = tempDir()
    for (const f of ['osrm-extract', 'osrm-partition', 'osrm-customize', 'osrm-routed']) fs.writeFileSync(path.join(dir, exeName(f)), 'not a program', { mode: 0o755 })
    fs.mkdirSync(path.join(dir, 'profiles'))
    fs.writeFileSync(path.join(dir, 'profiles', 'car.lua'), '')
    return dir
  }

  it('avoids Windows folders with Arabic letters, which the engine cannot open', () => {
    expect(roadsFolder('C:\\Users\\محمد\\AppData', 'win32', 'C:\\ProgramData')).toBe('C:\\ProgramData\\RTM Intelligence\\roads')
    expect(roadsFolder('C:\\Users\\Ali\\AppData', 'win32', 'C:\\ProgramData')).toContain('Ali')
    expect(roadsFolder('/home/محمد', 'linux')).toBe(path.join('/home/محمد', 'roads'))
  })

  it('explains a missing engine', () => {
    const s = new RoadService({ roadsDir: path.join(tempDir(), 'roads'), engineDir: tempDir() })
    expect(s.status()).toMatchObject({ engineInstalled: false, map: null, update: null })
    expect(s.isReady()).toBe(false)
    expect(() => s.startUpdate()).toThrow(/not installed/)
  })

  it('tries the second source, and a failed update leaves the folder clean and the old map in use', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const roadsDir = path.join(tempDir(), 'roads')
    fs.mkdirSync(path.join(roadsDir, 'map-1'), { recursive: true })
    fs.mkdirSync(path.join(roadsDir, 'map-2'))
    fs.mkdirSync(path.join(roadsDir, 'something-else'))
    fs.writeFileSync(path.join(roadsDir, 'map-1', 'map.osrm.cell_metrics'), '')
    fs.writeFileSync(path.join(roadsDir, 'current.json'), JSON.stringify({ dir: 'map-1', dataDate: null, source: 'x', updatedAt: '2026-01-01', sizeBytes: 1 }))
    const asked: string[] = []
    const s = new RoadService({
      roadsDir, engineDir: engine(), sources: [{ name: 'a', url: 'http://a/' }, { name: 'b', url: 'http://b/' }],
      fetch: (async (url: string) => {
        asked.push(url)
        return url === 'http://a/' ? new Response('', { status: 503 }) : new Response('broken map')
      }) as unknown as typeof fetch
    })
    expect(fs.existsSync(path.join(roadsDir, 'map-2'))).toBe(false) // left over from an interrupted update
    expect(s.startUpdate().update?.phase).toBe('download')
    await s.finished
    expect(asked).toEqual(['http://a/', 'http://b/'])
    expect(s.status().update).toBeNull()
    expect(s.status().lastError).toMatch(/previous roads/)
    expect(s.isReady()).toBe(true)
    expect(fs.readdirSync(roadsDir).sort()).toEqual(['current.json', 'map-1', 'something-else'])
  })

  it('can be cancelled', async () => {
    const roadsDir = path.join(tempDir(), 'roads')
    const s = new RoadService({
      roadsDir, engineDir: engine(), sources: [{ name: 'a', url: 'http://a/' }],
      fetch: ((_url: string, init: RequestInit) => new Promise((_ok, fail) => init.signal!.addEventListener('abort', () => fail(new Error('aborted'))))) as unknown as typeof fetch
    })
    s.startUpdate()
    s.cancelUpdate()
    await s.finished
    expect(s.status()).toMatchObject({ update: null, lastError: null, map: null })
    expect(fs.readdirSync(roadsDir)).toEqual([])
  })
})
