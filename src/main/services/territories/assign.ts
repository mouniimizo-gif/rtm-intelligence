/**
 * Pure geographic logic for territories (no database): which territory contains each
 * customer (Turf point-in-polygon with a bounding-box pre-check) and which territories
 * overlap each other (Turf intersect + area).
 */
import bbox from '@turf/bbox'
import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import intersect from '@turf/intersect'
import area from '@turf/area'
import { feature, featureCollection } from '@turf/helpers'
import { TERRITORY_LIMITS } from '@shared/constants'
import type { AssignmentState, TerritoryGeometry, TerritoryOverlap } from '@shared/types'

export interface ShapeInput {
  id: number
  geometry: TerritoryGeometry | null
}

export interface PointInput {
  id: number
  lat: number
  lng: number
}

export interface Placement {
  territoryId: number | null
  state: Exclude<AssignmentState, 'pending'>
  /** Every territory whose shape contains the point (2+ means an overlap). */
  containing: number[]
}

type Box = [number, number, number, number]

interface PreparedShape {
  id: number
  box: Box
  geometry: TerritoryGeometry
}

function prepare(shapes: ShapeInput[]): PreparedShape[] {
  return shapes
    .filter((s): s is { id: number; geometry: TerritoryGeometry } => s.geometry !== null)
    .map((s) => ({ id: s.id, geometry: s.geometry, box: bbox(s.geometry) as Box }))
}

/**
 * Places every point. A manual pin always wins (even if the point is outside that territory,
 * e.g. a key account served by another salesman). Otherwise: exactly one containing
 * territory = assigned; two or more = overlap (left unassigned until resolved); none = outside.
 * Points on a shared border count as inside both shapes (Turf includes the boundary).
 */
export function placePoints(shapes: ShapeInput[], points: PointInput[], pins: Map<number, number> = new Map()): Map<number, Placement> {
  const prepared = prepare(shapes)
  const known = new Set(shapes.map((s) => s.id))
  const result = new Map<number, Placement>()
  for (const p of points) {
    const containing: number[] = []
    for (const s of prepared) {
      if (p.lng < s.box[0] || p.lng > s.box[2] || p.lat < s.box[1] || p.lat > s.box[3]) continue
      if (booleanPointInPolygon([p.lng, p.lat], s.geometry)) containing.push(s.id)
    }
    const pin = pins.get(p.id)
    if (pin !== undefined && known.has(pin)) result.set(p.id, { territoryId: pin, state: 'manual', containing })
    else if (containing.length === 1) result.set(p.id, { territoryId: containing[0], state: 'inside', containing })
    else if (containing.length > 1) result.set(p.id, { territoryId: null, state: 'overlap', containing })
    else result.set(p.id, { territoryId: null, state: 'outside', containing })
  }
  return result
}

/** Pairs of territories whose shapes overlap by more than TERRITORY_LIMITS.minOverlapM2. */
export function findOverlaps(shapes: ShapeInput[], minAreaM2: number = TERRITORY_LIMITS.minOverlapM2): TerritoryOverlap[] {
  const prepared = prepare(shapes)
  const out: TerritoryOverlap[] = []
  for (let i = 0; i < prepared.length; i++) {
    for (let j = i + 1; j < prepared.length; j++) {
      const a = prepared[i], b = prepared[j]
      if (a.box[0] > b.box[2] || b.box[0] > a.box[2] || a.box[1] > b.box[3] || b.box[1] > a.box[3]) continue
      let overlapArea = 0
      try {
        const shared = intersect(featureCollection([feature(a.geometry), feature(b.geometry)]))
        overlapArea = shared ? area(shared) : 0
      } catch {
        // Invalid geometry (e.g. a self-intersecting ring) cannot be clipped; it is still
        // checked point by point in placePoints, so the overlap shows up as customers.
        continue
      }
      if (overlapArea > minAreaM2) out.push({ territoryAId: a.id, territoryBId: b.id, areaKm2: Math.round(overlapArea / 10_000) / 100 })
    }
  }
  return out
}
