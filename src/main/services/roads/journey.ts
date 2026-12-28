/** Applies road distances to journey plans: visit order of each day and km per leg/day. */
import type Database from 'better-sqlite3'
import type { RoutePlanDetail, RouteVisit } from '@shared/types'
import { readDayStops, writeDayOrder } from '../../db/repositories/routes'
import { haversineKm, sequenceByMatrix, type LatLng } from '../routes/engine'
import type { RoadDistances } from './service'

/** Used only to order stops when a pair has no road route: roads are typically longer than a straight line. */
const DETOUR = 1.5

const round1 = (n: number): number => Math.round(n * 10) / 10

/**
 * Re-orders the days of a draft by road distance (optionally only some weekdays). The plan already
 * has a straight-line order, which simply stays if the road engine cannot answer.
 */
export async function orderByRoads(db: Database.Database, roads: RoadDistances, planId: number, weekdays?: number[]): Promise<void> {
  if (!roads.isReady()) return
  try {
    const { start, returnToStart, days } = readDayStops(db, planId)
    const known = new Map<string, number[]>() // weeks often repeat the same outlets
    for (const day of days) {
      if (weekdays && !weekdays.includes(day.weekday)) continue
      const stops = day.stops
      if (stops.length < 2) continue
      const key = stops.map((s) => s.customerId).join(',')
      let order = known.get(key)
      if (!order) {
        const points: LatLng[] = start ? [start, ...stops] : stops
        const km = await roads.matrix(points)
        const full = km.map((row, i) => row.map((v, j) => v ?? haversineKm(points[i], points[j]) * DETOUR))
        order = sequenceByMatrix(full, Boolean(start), returnToStart)
        known.set(key, order)
      }
      writeDayOrder(db, planId, day, order)
    }
  } catch (err) {
    console.error('[roads] visit order stays by straight-line distance', err)
  }
}

/** Adds road km to a plan's details. Without road data (or on failure) the details stay straight-line only. */
export async function withRoadKm(detail: RoutePlanDetail, roads: RoadDistances): Promise<RoutePlanDetail> {
  if (!roads.isReady()) return detail
  try {
    const { start, returnToStart } = detail.settings
    const byId = new Map(detail.customers.map((c) => [c.id, c]))
    const groups = new Map<string, RouteVisit[]>()
    for (const v of detail.visits) {
      const key = `${v.week}:${v.weekday}`
      groups.set(key, [...(groups.get(key) ?? []), v])
    }
    const visitKm = new Map<RouteVisit, { km: number; road: boolean }>()
    const days = await Promise.all(
      detail.days.map(async (day) => {
        const visits = (groups.get(`${day.week}:${day.weekday}`) ?? []).filter((v) => byId.has(v.customerId)).sort((a, b) => a.sequence - b.sequence)
        if (visits.length === 0) return { ...day, roadKm: 0, legsWithoutRoad: 0 }
        const stops: LatLng[] = visits.map((v) => byId.get(v.customerId)!)
        const points = [...(start ? [start] : []), ...stops, ...(start && returnToStart ? [start] : [])]
        const road = await roads.legs(points)
        let km = 0
        let missing = 0
        road.forEach((leg, i) => {
          const value = leg ?? haversineKm(points[i], points[i + 1])
          km += value
          if (leg === null) missing++
          const visit = visits[start ? i : i + 1]
          if (visit) visitKm.set(visit, { km: round1(value), road: leg !== null })
        })
        return { ...day, roadKm: round1(km), legsWithoutRoad: missing }
      })
    )
    return {
      ...detail,
      days,
      visits: detail.visits.map((v) => {
        const k = visitKm.get(v)
        return k ? { ...v, km: k.km, kmByRoad: k.road } : v
      }),
      summary: { ...detail.summary, totalRoadKm: round1(days.reduce((s, d) => s + d.roadKm, 0)) },
      roads: { dataDate: roads.dataDate(), legsWithoutRoad: days.reduce((s, d) => s + d.legsWithoutRoad, 0) }
    }
  } catch (err) {
    console.error('[roads] distances stay straight-line', err)
    return detail
  }
}
