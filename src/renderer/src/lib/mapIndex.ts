import Supercluster, { type AnyProps } from 'supercluster'
import booleanPointInPolygon from '@turf/boolean-point-in-polygon'
import bbox from '@turf/bbox'
import type { Feature, MultiPolygon, Polygon } from 'geojson'
import type { MapPoints } from '@shared/types'

/** Points beyond this zoom are never clustered, so every outlet can be clicked. */
export const CLUSTER_MAX_ZOOM = 15

export interface PointProps {
  /** Index into the MapPoints arrays. */
  i: number
}

export type PointIndex = Supercluster<PointProps, AnyProps>

/** Indices of the points whose category is visible (legend toggles). */
export function visibleIndices(keys: string[], hidden: ReadonlySet<string>): number[] {
  const out: number[] = []
  for (let i = 0; i < keys.length; i++) if (!hidden.has(keys[i])) out.push(i)
  return out
}

/** Builds a spatial cluster index (supercluster) over the given points; ~50 ms for 10,000 points. */
export function buildClusterIndex(points: MapPoints, indices: number[]): PointIndex {
  const index: PointIndex = new Supercluster({ radius: 60, maxZoom: CLUSTER_MAX_ZOOM, minPoints: 3 })
  index.load(
    indices.map((i) => ({
      type: 'Feature' as const,
      properties: { i },
      geometry: { type: 'Point' as const, coordinates: [points.lng[i], points.lat[i]] }
    }))
  )
  return index
}

/** All points at exactly the same location as point i (shared shop fronts, duplicates). */
export function pointsAtSameLocation(points: MapPoints, i: number): number[] {
  const out: number[] = []
  for (let j = 0; j < points.ids.length; j++) if (points.lat[j] === points.lat[i] && points.lng[j] === points.lng[i]) out.push(j)
  return out
}

/**
 * Counts the given points inside a boundary polygon (Turf point-in-polygon, with a bounding-box
 * pre-check so 10,000+ points stay fast). Boundary edges count as inside.
 */
export function countPointsInFeature(points: MapPoints, indices: number[], feature: Feature<Polygon | MultiPolygon>): number {
  const [minLng, minLat, maxLng, maxLat] = bbox(feature)
  let n = 0
  for (const i of indices) {
    const lat = points.lat[i]
    const lng = points.lng[i]
    if (lng < minLng || lng > maxLng || lat < minLat || lat > maxLat) continue
    if (booleanPointInPolygon([lng, lat], feature)) n++
  }
  return n
}
