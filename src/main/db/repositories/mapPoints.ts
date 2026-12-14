import type Database from 'better-sqlite3'
import { EGYPT_BOUNDS, MAP_POINT_LIMIT, type Classification, type CustomerStatus } from '@shared/constants'
import type { CustomerFilter, MapPoints, MapPointsResult } from '@shared/types'
import { buildWhere } from './customers'

interface PointRow {
  id: number
  customer_code: string
  name: string
  latitude: number
  longitude: number
  customer_type_id: number
  classification: Classification | null
  status: CustomerStatus
}

export function isOutsideEgypt(lat: number, lng: number): boolean {
  return lat < EGYPT_BOUNDS.minLat || lat > EGYPT_BOUNDS.maxLat || lng < EGYPT_BOUNDS.minLng || lng > EGYPT_BOUNDS.maxLng
}

/**
 * Customers matching the (shared) customer filter, for the map. Uses the same WHERE builder
 * as the customer list, so the map and the list always agree on what a filter means.
 */
export function getMapPoints(db: Database.Database, filter: Omit<CustomerFilter, 'coordinates'> = {}, limit = MAP_POINT_LIMIT): MapPointsResult {
  const all = buildWhere({ ...filter, coordinates: 'any' })
  const counts = db
    .prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(c.latitude IS NULL), 0) AS missing FROM customers c ${all.sql}`)
    .get(...all.params) as { total: number; missing: number }

  const located = buildWhere({ ...filter, coordinates: 'with' })
  const stmt = db.prepare(
    `SELECT c.id, c.customer_code, c.name, c.latitude, c.longitude, c.customer_type_id, c.classification, c.status
     FROM customers c ${located.sql} ORDER BY c.id LIMIT ?`
  )

  const points: MapPoints = { ids: [], codes: [], names: [], lat: [], lng: [], typeIds: [], classifications: [], statuses: [] }
  let outOfBounds = 0
  for (const r of stmt.iterate(...located.params, limit + 1) as Iterable<PointRow>) {
    if (points.ids.length === limit) {
      return finish(true)
    }
    points.ids.push(r.id)
    points.codes.push(r.customer_code)
    points.names.push(r.name)
    points.lat.push(r.latitude)
    points.lng.push(r.longitude)
    points.typeIds.push(r.customer_type_id)
    points.classifications.push(r.classification)
    points.statuses.push(r.status)
    if (isOutsideEgypt(r.latitude, r.longitude)) outOfBounds++
  }
  return finish(false)

  function finish(truncated: boolean): MapPointsResult {
    return { points, totalMatching: counts.total, withoutCoordinates: counts.missing, outOfBounds, truncated }
  }
}
